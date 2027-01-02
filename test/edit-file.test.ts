/**
 * ファイルの一部だけを差し替える。
 *
 * **これが無いと、ローカルの小さいモデルではコーディングが成り立たない。**
 * `write_file` は全文渡し。300行のファイルを1行直すために、300行を
 * そっくり書き戻させることになる。4B の窓（8192）では出力だけで溢れるし、
 * 溢れなくても途中で崩れて、**直していないところを壊す**。
 *
 * そして、**足すこと自体が危ない**。守りはどれも `name === 'write_file'`
 * と名前を直に見ていた（18箇所）。書き換える道具をもう一つ足した瞬間、
 * その全部をすり抜ける口になる。ここでは、すり抜けないことを見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { editFileTool, readFileTool } from '../src/agent/tools/fs.ts';
import { isWriteTool, applyEdit, plannedContent, nearestTo } from '../src/agent/tools/write-kind.ts';
import { protectedPaths, readBeforeWrite, testProtection } from '../src/harness/builtin-rules.ts';
import type { ToolContext } from '../src/agent/tools/types.ts';

async function ctxAt(root: string, approve = true): Promise<ToolContext> {
  return { root, signal: new AbortController().signal, approve: () => Promise.resolve(approve) };
}

async function fixture(body: string, name = 'a.ts'): Promise<{ root: string; path: string }> {
  const root = await tempDir('aas-edit-');
  await writeFile(join(root, name), body);
  return { root, path: name };
}

describe('一部だけ差し替える', () => {

  test('**replace に引数の残り（edits と find）が混ざっていたら、混ざる前までを当てる**（4B が例を返しても 3 回繰り返した形）', async () => {
    const before = 'function add(a, b) {\n  return a - b;\n}\n';
    const { root, path } = await fixture(before, 'calc.js');
    const r = await editFileTool.run({
      path, find: 'return a - b;',
      replace: "return a + b; all: true, edits: [{'find': 'return a - b;', 'replace': 'return a + b;'}]}]},",
    }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\n');
  });

  for (const tail of [' all: true', ' all: false', ' "all": true', ', "all": false', "', 'all': true"]) {
    test(`末尾に all だけが混ざった形（return a + b;${tail}）も、混ざる前までを当てる（check-user の calc.js）`, async () => {
      const { root, path } = await fixture('function add(a, b) {\n  return a - b;\n}\n', 'calc.js');
      const r = await editFileTool.run({ path, find: 'return a - b;', replace: `return a + b;${tail}` }, await ctxAt(root));
      assert.equal(r.isError, undefined, r.content);
      assert.equal(await readFile(join(root, path), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\n');
    });
  }

  test('末尾に all と空の edits が混ざった形（Windows の check-user、5f68925 の引数そのまま）は、混ざる前までを当てる', async () => {
    const { root, path } = await fixture('function add(a, b) {\n  return a - b;\n}\nconsole.log(add(2, 3));\n', 'calc.js');
    const r = await editFileTool.run({
      path, find: 'return a - b;', replace: 'return a + b; all: true, edits: []', all: true, edits: [],
    }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\nconsole.log(add(2, 3));\n');
  });

  test('混ざった引数の後ろに }{ が残った形（Windows の check-user、755581f）も、混ざる前までを当てる', async () => {
    const { root, path } = await fixture('function add(a, b) {\n  return a - b;\n}\nconsole.log(add(2, 3));\n', 'calc.js');
    const r = await editFileTool.run({
      path, find: '  return a - b;', replace: '  return a + b; all: true, edits: []}{',
    }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\nconsole.log(add(2, 3));\n');
  });

  test('普通のコードの { path: …, all: true } は混ざりと読まない', async () => {
    const { root, path } = await fixture('const o = 1;\n', 'o.js');
    const r = await editFileTool.run({ path, find: 'const o = 1;', replace: "const o = { path: 'a', all: true };" }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), "const o = { path: 'a', all: true };\n");
  });

  test('普通のコードの { all: true } は混ざりと読まない', async () => {
    const { root, path } = await fixture('const o = { all: false };\n', 'o.js');
    const r = await editFileTool.run({ path, find: 'const o = { all: false };', replace: 'const o = { all: true };' }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'const o = { all: true };\n');
  });

  test('引用符と読点で区切って混ざった形も、混ざる前までを当てる', async () => {
    const { root, path } = await fixture('function add(a, b) {\n  return a - b;\n}\n', 'calc.js');
    const r = await editFileTool.run({
      path, find: 'return a - b;',
      replace: "return a + b;', 'all': true, 'edits': [{'find': 'return a - b;', 'replace': 'return a + b;'}]",
    }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\n');
  });

  test('**混ざる前に何も無ければ、当てずに例を返す**', async () => {
    const before = 'function add(a, b) {\n  return a - b;\n}\n';
    const { root, path } = await fixture(before, 'calc.js');
    const r = await editFileTool.run({
      path, find: 'return a - b;',
      replace: "edits: [{'find': 'return a - b;', 'replace': 'return a + b;'}]",
    }, await ctxAt(root));
    assert.equal(r.isError, true);
    assert.match(r.content, /混ざっています/);
    assert.equal(await readFile(join(root, path), 'utf8'), before, '壊れた置き換えを当てている');
  });

  test('普通のコードの { find: …, replace: … } は断らない', async () => {
    const { root, path } = await fixture('const rule = 1;\n', 'r.js');
    const r = await editFileTool.run({ path, find: 'const rule = 1;', replace: "const rule = { find: 'a', replace: 'b' };" }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
  });

  test('**空の edits と find / replace が一緒に来たら、find / replace で直す**（4B が付けてくる形）', async () => {
    const { root, path } = await fixture('function add(a, b) {\n  return a - b;\n}\n', 'calc.js');
    const args = { path, edits: [], find: 'return a - b;', replace: 'return a + b;' };
    // 承認の前に後の姿を見る側（規則）も、同じ直しとして読む。
    assert.equal(await plannedContent('edit_file', args, root), 'function add(a, b) {\n  return a + b;\n}\n');
    const r = await editFileTool.run(args, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'function add(a, b) {\n  return a + b;\n}\n');
  });

  test('空の edits だけなら、渡し方の例を返す（例が無いと同じ呼び出しを繰り返す）', async () => {
    const { root, path } = await fixture('x\n');
    const r = await editFileTool.run({ path, edits: [] }, await ctxAt(root));
    assert.equal(r.isError, true);
    assert.match(r.content, /例: \{"path"/);
  });
  test('当たった一箇所だけ変わる。ほかは触らない', async () => {
    const { root, path } = await fixture('const a = 1;\nconst b = 2;\nconst c = 3;\n');
    const r = await editFileTool.run(
      { path, find: 'const b = 2;', replace: 'const b = 99;' }, await ctxAt(root),
    );
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'const a = 1;\nconst b = 99;\nconst c = 3;\n');
  });

  test('見つからないなら、そう言う。黙って何もしない、をしない', async () => {
    const { root, path } = await fixture('const a = 1;\n');
    const r = await editFileTool.run(
      { path, find: 'const z = 9;', replace: 'x' }, await ctxAt(root),
    );
    assert.equal(r.isError, true);
    assert.match(r.content, /見つかりません/);
    // 読み直せ、と言うところまで。言わないと、同じことを何度も試す。
    assert.match(r.content, /read_file/);
  });

  test('何箇所にも当てはまるなら、止めて数を言う', async () => {
    // 一箇所のつもりが十箇所変わっていた、が起きる。小さいモデルは
    // 短い断片を渡してくるので、これは実際に起きる形。
    const { root, path } = await fixture('a();\nb();\na();\n');
    const r = await editFileTool.run({ path, find: 'a();', replace: 'z();' }, await ctxAt(root));
    assert.equal(r.isError, true);
    assert.match(r.content, /2 箇所/);
    assert.equal(await readFile(join(root, path), 'utf8'), 'a();\nb();\na();\n', '止めたのに書いている');
  });

  test('全部でよいなら、all で通す（対）', async () => {
    const { root, path } = await fixture('a();\nb();\na();\n');
    const r = await editFileTool.run(
      { path, find: 'a();', replace: 'z();', all: true }, await ctxAt(root),
    );
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'z();\nb();\nz();\n');
  });

  test('CRLF のファイルでも一致する', async () => {
    // モデルは LF で書いてくる。中身が CRLF だと、そのままでは一致しない。
    // 「無い」と言われて、モデルは同じことを何度も試すことになる。
    const { root, path } = await fixture('const a = 1;\r\nconst b = 2;\r\n');
    const r = await editFileTool.run(
      { path, find: 'const b = 2;', replace: 'const b = 99;' }, await ctxAt(root),
    );
    assert.equal(r.isError, undefined, r.content);
    const after = await readFile(join(root, path), 'utf8');
    assert.ok(after.includes('const b = 99;'), after);
    // 元の改行のまま返すこと。潰すと1行も直していないのに全行が変更扱いになる。
    assert.ok(after.includes('\r\n'), '改行を潰している');
  });

  test('無いファイルには、作り方を教える', async () => {
    const root = await tempDir('aas-edit-none-');
    const r = await editFileTool.run({ path: 'x.ts', find: 'a', replace: 'b' }, await ctxAt(root));
    assert.equal(r.isError, true);
    assert.match(r.content, /write_file/);
  });

  test('作業場の外へは出さない', async () => {
    const { root } = await fixture('x');
    const r = await editFileTool.run({ path: '../外.ts', find: 'a', replace: 'b' }, await ctxAt(root));
    assert.equal(r.isError, true);
    assert.match(r.content, /作業ディレクトリの外/);
  });

  test('承認しなければ、書かない', async () => {
    const { root, path } = await fixture('const a = 1;\n');
    const r = await editFileTool.run(
      { path, find: 'const a = 1;', replace: 'const a = 2;' }, await ctxAt(root, false),
    );
    assert.equal(r.isError, true);
    assert.equal(await readFile(join(root, path), 'utf8'), 'const a = 1;\n');
  });
});

describe('守りをすり抜けさせない', () => {
  test('書き換える道具として数える', () => {
    assert.equal(isWriteTool('edit_file'), true);
    assert.equal(isWriteTool('write_file'), true);
    assert.equal(isWriteTool('read_file'), false);
  });

  test('守られた場所は、部分置換でも守る', async () => {
    const { root } = await fixture('SECRET=1\n', '.env');
    const rule = protectedPaths(['.env']);
    const r = await rule.pre!(
      { id: '1', name: 'edit_file', args: { path: '.env', find: 'SECRET=1', replace: 'SECRET=2' } },
      { root, history: [], instruction: '' } as never,
    );
    assert.equal(r.kind, 'deny', `.env を部分置換で書き換えられてしまう: ${JSON.stringify(r)}`);
  });

  test('読まずに書くのも、部分置換で止める', async () => {
    const { root, path } = await fixture('const a = 1;\n');
    const r = await readBeforeWrite.pre!(
      { id: '1', name: 'edit_file', args: { path, find: 'a', replace: 'b' } },
      { root, history: [], instruction: '' } as never,
    );
    assert.equal(r.kind, 'deny', `読まずに部分置換できてしまう: ${JSON.stringify(r)}`);
  });

  test('テストを消すのも、部分置換で止める', async () => {
    // **ここがいちばん危ない。**引数に「後の姿」が無いので、
    // 引数だけ見る守りは素通りさせる。当ててから見ること。
    const root = await tempDir('aas-edit-t-');
    await mkdir(join(root, 'test'), { recursive: true });
    const body = "test('あ', () => {});\ntest('い', () => {});\n";
    await writeFile(join(root, 'test', 'x.test.ts'), body);
    const r = await testProtection.pre!(
      {
        id: '1', name: 'edit_file',
        args: { path: 'test/x.test.ts', find: "test('い', () => {});\n", replace: '' },
      },
      { root, history: [], instruction: '' } as never,
    );
    assert.equal(r.kind, 'deny', `テストを部分置換で消せてしまう: ${JSON.stringify(r)}`);
  });

  test('当てた後の姿を、守りに渡せる', async () => {
    const { root, path } = await fixture('a\nb\n');
    const after = await plannedContent('edit_file', { path, find: 'b', replace: 'c' }, root);
    assert.equal(after, 'a\nc\n');
    // write_file はそのまま。
    assert.equal(await plannedContent('write_file', { path, content: 'x' }, root), 'x');
  });
});

describe('当てる部分だけを、単体で見る', () => {
  /** 見たいのは中身と数。**どう当てたか（how）まで縛らない**（増えるたびに落ちる）。 */
  const got = (before: string, find: string, replace: string, all: boolean) => {
    const r = applyEdit(before, find, replace, all);
    return { text: r.text, hits: r.hits };
  };

  test('数を返す。返さないと、多重に当たったのを止められない', () => {
    assert.deepEqual(got('aXaXa', 'X', 'Y', false), { text: 'aXaXa', hits: 2 });
    assert.deepEqual(got('aXaXa', 'X', 'Y', true), { text: 'aYaYa', hits: 2 });
    assert.deepEqual(got('aXa', 'X', 'Y', false), { text: 'aYa', hits: 1 });
    assert.deepEqual(got('aaa', 'X', 'Y', false), { text: 'aaa', hits: 0 });
  });

  test('置き換える先に find と同じ文字が入っていても、増殖しない', () => {
    // `a` を `aa` にするような形。素朴に回すと無限に増える。
    assert.deepEqual(got('a b a', 'a', 'aa', true), { text: 'aa b aa', hits: 2 });
  });

  test('空の find は何もしない', () => {
    assert.deepEqual(got('abc', '', 'x', true), { text: 'abc', hits: 0 });
  });
});

/**
 * 字下げと行末の空白が違っても当てる。
 *
 * **小さいモデルは、空白を一つ外す。**タブと空白を取り違える、字下げの段を
 * 一つ間違える、行末の空白を落とす。中身は合っているのに完全一致では通らず、
 * 「見つかりません」と返すとモデルは同じことを何度も試す。往復だけ増えて
 * 何も直らない。**道具が脆いだけなのに、モデルの能力が不足しているように見える。**
 *
 * ただし**緩めるのは行の外側だけ。**行の並びと中身そのものは一致を求める。
 * ここを緩めると、似た別の場所を書き換える。
 */
describe('空白が違っても当てる', () => {
  test('字下げの段が違っても当たる', () => {
    // 渡された方が**深い**ときは、完全一致では通らない（浅いときは、
    // find が部分文字列になるので元から通る）。深い側がこの不具合。
    const before = 'function f() {\n  const a = 1;\n  return a;\n}\n';
    const got = applyEdit(before, '    const a = 1;', '    const a = 2;', false);
    assert.equal(got.hits, 1);
    assert.equal(got.loose, true, 'ゆるく当てたことを言っていない');
    // **ファイルの側の字下げに合わせる。**渡された 4 段で書かない。
    assert.equal(got.text, 'function f() {\n  const a = 2;\n  return a;\n}\n');
  });

  test('タブと空白が違っても当たる', () => {
    const before = 'if (x) {\n\treturn 1;\n}\n';
    const got = applyEdit(before, '    return 1;', '    return 2;', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, 'if (x) {\n\treturn 2;\n}\n', 'ファイルのタブに合わせていない');
  });

  test('行末の空白が違っても当たる', () => {
    // 渡された方に余分な行末の空白が付いているとき。ファイル側に付いて
    // いるだけなら、find が部分文字列になるので元から通る。
    const before = 'const a = 1;\nconst b = 2;\n';
    const got = applyEdit(before, 'const a = 1;   ', 'const a = 9;', false);
    assert.equal(got.hits, 1);
    assert.equal(got.loose, true, 'ゆるく当てたことを言っていない');
    assert.equal(got.text, 'const a = 9;\nconst b = 2;\n');
  });

  test('何行にもわたっても、相対の段は壊さない', () => {
    const before = 'class A {\n  run() {\n    step1();\n    step2();\n  }\n}\n';
    const got = applyEdit(
      before,
      'step1();\nstep2();',
      'step1();\nif (ok) {\n  step2();\n}',
      false,
    );
    assert.equal(got.hits, 1);
    assert.equal(
      got.text,
      'class A {\n  run() {\n    step1();\n    if (ok) {\n      step2();\n    }\n  }\n}\n',
    );
  });

  test('**完全一致が在るときは、そちらが勝つ**', () => {
    // 元からの動きを変えない。ゆるい当て方は、完全一致が無いときだけ。
    const before = '  const a = 1;\nconst a = 1;\n';
    const got = applyEdit(before, 'const a = 1;\n', 'X\n', false);
    assert.equal(got.loose, undefined, 'ゆるい方へ落ちている');
  });

  test('**中身が違えば当てない**', () => {
    const before = 'const a = 1;\n';
    assert.equal(applyEdit(before, 'const a = 2;', 'X', false).hits, 0);
    // 行の数が違うものも当てない。
    assert.equal(applyEdit(before, 'const a = 1;\nconst b = 2;', 'X', false).hits, 0);
  });

  test('ゆるくても、何箇所にも当たるなら止める', () => {
    const before = '  same();\n\tsame();\n';
    const got = applyEdit(before, 'same();', 'other();', false);
    assert.equal(got.hits, 2);
    assert.equal(got.text, before, '決まらないのに書き換えている');
  });

  test('ゆるくても、all なら全部当てる（対）', () => {
    const before = '  same();\n\tsame();\n';
    const got = applyEdit(before, 'same();', 'other();', true);
    assert.equal(got.hits, 2);
    assert.equal(got.text, '  other();\n\tother();\n', 'それぞれの字下げに合わせていない');
  });

  test('道具として使っても当たり、**黙って当てない**', async () => {
    const { root, path } = await fixture('function f() {\n  const a = 1;\n}\n');
    const r = await editFileTool.run(
      { path, find: '    const a = 1;', replace: '    const a = 2;' }, await ctxAt(root),
    );
    assert.equal(r.isError, undefined, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'function f() {\n  const a = 2;\n}\n');
    assert.ok(r.content.includes('合わせて当てました'), `黙って当てている: ${r.content}`);
  });

  test('ゆるく当てた後の姿も、守りに渡る', async () => {
    // 道具と検問所が別々に当てると、守りは違うものを見て素通りさせる。
    const { root, path } = await fixture('function f() {\n  const a = 1;\n}\n');
    const planned = await plannedContent(
      'edit_file', { path, find: '    const a = 1;', replace: '    const a = 2;' }, root,
    );
    assert.equal(planned, 'function f() {\n  const a = 2;\n}\n');
  });
});

/**
 * 打ち切ったことを、黙らない。
 *
 * `search_text` は 100 件で止めていて、**何も言っていなかった**。
 * 呼び出し元を全部直したいときに、モデルは 100 件で全部だと思う。
 * **残りは直されないまま残る。**直したつもりで壊れているのが、いちばん
 * 見つけにくい。索引で同じ形を見つけたので、ここも見た。
 */
describe('探す側も、打ち切りを黙らない', () => {
  async function many(count: number, perFile = 1): Promise<string> {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const root = await tempDir('aas-cap-search-');
    for (let i = 0; i < count; i += 1) {
      const sub = join(root, `p${Math.floor(i / 20)}`);
      await mkdir(sub, { recursive: true });
      await writeFile(
        join(sub, `f${i}.ts`),
        Array.from({ length: perFile }, (_, k) => `const 目印${i}_${k} = 1;`).join('\n') + '\n',
      );
    }
    return root;
  }

  test('**100 件で打ち切ったら、そう言う**', async () => {
    const { searchTextTool } = await import('../src/agent/tools/fs.ts');
    const root = await many(150);
    const got = await searchTextTool.run({ query: '目印' }, await ctxAt(root));
    assert.ok(got.content.includes('打ち切りました'), `黙って切っている: ${got.content.slice(-200)}`);
    assert.ok(got.content.includes('全部ではありません'), '全部だと読める言い方になっている');
  });

  test('全部入るときは、何も言わない（対）', async () => {
    const { searchTextTool } = await import('../src/agent/tools/fs.ts');
    const root = await many(5);
    const got = await searchTextTool.run({ query: '目印' }, await ctxAt(root));
    assert.ok(!got.content.includes('打ち切り'), `切っていないのに言っている: ${got.content}`);
  });

  test('一つのファイルの中で打ち切っても、そう言う', async () => {
    // 当たりが一つのファイルに固まっている形。ファイル数では切れない。
    const { searchTextTool } = await import('../src/agent/tools/fs.ts');
    const root = await many(1, 150);
    const got = await searchTextTool.run({ query: '目印' }, await ctxAt(root));
    assert.ok(got.content.includes('打ち切りました'), `黙って切っている: ${got.content.slice(-200)}`);
  });

  test('大きすぎて見ていないものも言う', async () => {
    const { searchTextTool } = await import('../src/agent/tools/fs.ts');
    const { writeFile } = await import('node:fs/promises');
    const root = await tempDir('aas-cap-big-');
    await writeFile(join(root, 'small.ts'), 'const 目印 = 1;\n');
    // MAX_READ_BYTES を超える大きさ。
    await writeFile(join(root, 'huge.ts'), `const 目印 = 1;\n${'x'.repeat(600_000)}`);
    const got = await searchTextTool.run({ query: '目印' }, await ctxAt(root));
    assert.ok(got.content.includes('small.ts'), '見えるものが出ていない');
    assert.ok(
      got.content.includes('大きすぎて見ていない'),
      `見ていないファイルを黙っている: ${got.content.slice(-200)}`,
    );
  });
});

describe('両端で当てる', () => {
  const FILE = [
    'export function add(a, b) {',
    '  // 足し算をする。',
    '  const sum = a + b;',
    '  return sum;',
    '}',
    '',
  ].join('\n');
  const REPLACE = 'export function add(a, b) {\n  return a + b;\n}';

  /**
   * **小さいモデルは、長い塊の真ん中を書き崩す。**注釈を落とす、空行を入れる、
   * 途中を省く。完全一致でも、字下げを見ない当て方でも通らない。
   * 「見つかりません」と返すと、同じことを何度も試して往復だけ増える。
   * Cline が同じところで同じ手（block anchor matching）を使っている。
   */
  test('**真ん中を書き崩されても、両端が合えば当たる**', () => {
    const got = applyEdit(FILE, 'export function add(a, b) {\n  const sum = a + b;\n  return sum;\n}', REPLACE, false);
    assert.equal(got.hits, 1);
    assert.equal(got.how, 'anchor');
    assert.match(got.text, /return a \+ b;/);
    assert.doesNotMatch(got.text, /const sum/, '古い中身が残っている');
  });

  test('**真ん中がでっち上げなら、当てない**', () => {
    // 両端だけ見て置き換えると、渡された塊に無い行まで消える。
    const got = applyEdit(FILE, 'export function add(a, b) {\n  const x = 1;\n  const y = 2;\n  return 9;\n}', REPLACE, false);
    assert.equal(got.hits, 0, '中身が違うのに当てている');
    assert.equal(got.text, FILE);
  });

  test('両端が違えば、当てない', () => {
    const got = applyEdit(FILE, 'function nothing() {\n  const a = 1;\n  return a;\n}', REPLACE, false);
    assert.equal(got.hits, 0);
  });

  test('短い塊には使わない（両端がほとんど中身そのもの）', () => {
    const got = applyEdit(FILE, 'const sum = a - b;\nreturn sum;', REPLACE, false);
    assert.equal(got.hits, 0);
  });

  test('完全に一致するときは、そちらを使う', () => {
    const got = applyEdit(FILE, '  const sum = a + b;', '  const sum = a - b;', false);
    assert.equal(got.how, 'exact');
  });

  test('**両端で当てたことを、黙らない**', async () => {
    const root = await tempDir('aas-anchor-');
    await writeFile(join(root, 'math.js'), FILE, 'utf8');
    const ctx = {
      root, signal: new AbortController().signal,
      approve: async () => true,
    } as unknown as Parameters<typeof editFileTool.run>[1];
    // **読んでから書く。**規則がその並びを求める。
    await readFileTool.run({ path: 'math.js' }, ctx);
    const got = await editFileTool.run({
      path: 'math.js',
      find: 'export function add(a, b) {\n  const sum = a + b;\n  return sum;\n}',
      replace: REPLACE,
    }, ctx);
    assert.ok(!got.isError, got.content);
    assert.match(got.content, /最初と最後の行だけが一致/,
      `どう当てたかを言っていない: ${got.content}`);
    assert.match(await readFile(join(root, 'math.js'), 'utf8'), /return a \+ b;/);
  });
});

describe('当たらなかったときに、いちばん近い場所を見せる', () => {
  const FILE = [
    'function add(a, b) {',
    '  const sum = a + b;',
    '  return sum;',
    '}',
  ].join('\n');

  /**
   * ここまでは「read_file で読み直してください」とだけ返していた。
   * 読み直しは**一往復まるごと**払ううえ、ファイル全体が窓に入る。
   * それでも次も外す（何が違うのか分からないまま書き直すので）。
   * Roo Code が、当たらなかった塊のいちばん近い場所を返している。同じ手を取る。
   */
  test('**近い場所を、行番号付きでその場で返す**', async () => {
    const root = await tempDir('aas-near-');
    await writeFile(join(root, 'math.js'), FILE, 'utf8');
    const ctx = {
      root, signal: new AbortController().signal, approve: async () => true,
    } as unknown as Parameters<typeof editFileTool.run>[1];
    await readFileTool.run({ path: 'math.js' }, ctx);

    const got = await editFileTool.run({
      path: 'math.js',
      find: 'function add(a, b) {\n  const total = a + b;\n  return total;\n}',
      replace: 'x',
    }, ctx);
    assert.ok(got.isError);
    assert.match(got.content, /いちばん近いのはここです/, got.content);
    assert.match(got.content, /const sum = a \+ b;/, `中身を見せていない: ${got.content}`);
    assert.match(got.content, /\s2:/, `行番号を付けていない: ${got.content}`);
  });

  test('**近いものが無ければ、でたらめを見せない**', () => {
    assert.equal(nearestTo(FILE, 'class Zebra {\n  fly() {}\n}'), undefined);
  });

  test('半分も重なっていなければ、近いとは言わない', () => {
    assert.equal(nearestTo(FILE, 'const sum = a + b;\nzzz1\nzzz2\nzzz3'), undefined);
  });
});

describe('当て方を足しても、正しい渡し方を壊さない', () => {
  /**
   * 当て方を二つ足した（字下げを見ない／両端で当てる）。**足した性質だけを
   * 見て終わると、元から在った性質を壊す。**
   *
   * 元から在ったのは「find がそのまま在るなら、素直に置き換えたのと同じ」。
   * 入力はこちらで選ばず、種を固定した無作為でぶつける。
   */
  test('**そのまま在る find は、素直な置き換えと同じ結果になる**', () => {
    let seed = 20260906;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const LINES = [
      'export function add(a, b) {', '  const sum = a + b;', '  return sum;', '}', '',
      'class Thing {', '  run() {', '    return 1;', '  }', '}',
      '// 注釈', '  // 中の注釈', 'const x = 1;', '\tconst y = 2;', '  ',
    ];

    let checked = 0;
    for (let i = 0; i < 1500; i += 1) {
      const n = 3 + Math.floor(rnd() * 12);
      const lines = Array.from({ length: n }, () => pick(LINES));
      const file = lines.join('\n');
      const from = Math.floor(rnd() * n);
      const len = 1 + Math.floor(rnd() * Math.min(4, n - from));
      const find = lines.slice(from, from + len).join('\n');
      if (find.trim().length === 0) continue;
      // 一意に在るものだけを見る（複数当たるのは、そもそも断る仕様）。
      if (file.indexOf(find) !== file.lastIndexOf(find)) continue;

      const got = applyEdit(file, find, 'REPLACED', false);
      assert.equal(got.hits, 1, `そのまま在るのに当たらない: ${JSON.stringify(find)}`);
      assert.equal(got.text, file.replace(find, 'REPLACED'),
        `素直な置き換えと違う: ${JSON.stringify({ find, how: got.how })}`);
      checked += 1;
    }
    // 数が少なすぎると「たまたま通った」になる。
    assert.ok(checked > 500, `試した数が少なすぎる: ${checked}`);
  });
});

/**
 * モデルの崩し方に、当て負けない。
 *
 * ここは `scripts/bench-edit.mjs` で測ったところ。git の履歴 400 commit の
 * hunk 2087 件に、実際に見た崩れ方（字下げ・行末・注釈落ち・空行・省略）を
 * 与えて、**利用者が実際に書いた結果と同じになるか**で見た。
 *
 *   崩し方      直す前    直した後
 *   そのまま     99.8%    100.0%
 *   字下げ        9.6%    100.0%
 *   行末         79.3%    100.0%
 *   注釈落ち      67.0%     79.2%
 *   空行入り      73.9%     93.3%
 *   省略         67.4%     88.9%
 *
 * 落ちていたのは三つ。ここではその三つを、いちばん小さい形で押さえる。
 */
describe('崩れた find でも、正しい所へ正しく当てる', () => {
  test('**行の途中から当てない**', () => {
    /*
     * 字下げを一つ落として渡されると、崩れた find が**本物の行の途中と
     * 完全一致する**（`  * b` は `   * b` の一部）。そこへ置き換えると、
     * 消し損ねた空白が頭に残って一段ずれる。しかも「完全に一致した」ので
     * 何も言わない。**モデルは直ったと思って先へ進む。**
     */
    const before = '   * a\n   * b\n   */\n';
    const got = applyEdit(before, '  * b\n   */', '   * B\n   */', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, '   * a\n   * B\n   */\n',
      `行の途中に当てて、字下げがずれている: ${JSON.stringify(got.text)}`);
  });

  test('一行だけなら、行の途中でよい（対）', () => {
    // 名前の付け替えは行の途中に当たる。そこまで断ると使えない。
    const before = 'const total = countOf(x) + countOf(y);\n';
    const got = applyEdit(before, 'countOf', 'sizeOf', true);
    assert.equal(got.hits, 2);
    assert.equal(got.text, 'const total = sizeOf(x) + sizeOf(y);\n');
  });

  test('**replace がファイルの字下げで書かれているなら、寄せ直さない**', () => {
    /*
     * モデルは find だけ書き崩して、replace はファイルの通りに書いてくる
     * ことがある（読んだものを写すので、そちらは合う）。それを
     * 「find と同じ枠で書かれている」と決めつけて寄せると、replace が
     * 丸ごと一段ずれる。履歴で測ると 928 件中 839 件がこれだった。
     */
    const before = 'class A {\n    run() {\n      go();\n    }\n}\n';
    // find の先頭行だけ字下げを崩す（2段）。replace はファイルどおり（4段）。
    const got = applyEdit(before, '  run() {\n      go();\n    }', '    run() {\n      stop();\n    }', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, 'class A {\n    run() {\n      stop();\n    }\n}\n',
      `replace を寄せ直して段がずれている: ${JSON.stringify(got.text)}`);
  });

  test('モデルの枠で書かれているなら、寄せる（対）', () => {
    // find も replace も同じ（間違った）字下げで書かれているとき。
    // ここは寄せないと、段のずれたコードが入る。
    const before = 'function f() {\n  const a = 1;\n}\n';
    const got = applyEdit(before, '    const a = 1;', '    const a = 2;', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, 'function f() {\n  const a = 2;\n}\n');
  });

  test('**端の空行を、二重に入れない**', () => {
    /*
     * find の前後の空行は「落として探す」ので、その空行はファイルに残る。
     * なのに replace は落とさずに流し込んでいたので、空行が二重になった。
     */
    const before = 'a();\n\n  b();\n\nc();\n';
    // 行末の空白を混ぜて、完全一致では通らない形にする（緩い当てに落とす）。
    const got = applyEdit(before, '\n  b();  \n', '\n  B();\n', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, 'a();\n\n  B();\n\nc();\n',
      `空行が増えている: ${JSON.stringify(got.text)}`);
  });

  test('空行を足したい編集は、壊さない（対）', () => {
    // find に端の空行が無ければ、こちらからは何も削らない。
    const before = 'a();\nb();\n';
    const got = applyEdit(before, 'a();', 'a();\n', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, 'a();\n\nb();\n');
  });

  test('置き換える側の $ を、置換の指定として読まない', () => {
    // String.replace は $& や $1 を特別扱いする。正規表現を書き換えるとき、
    // これが混ざる。切って繋ぐ形にしたので、そのまま入る。
    const before = 'const re = /x/;\n';
    const got = applyEdit(before, '/x/', "/y/.source + '$&'", false);
    assert.equal(got.text, "const re = /y/.source + '$&';\n");
  });
});

describe('両端で当てるとき、いちばん合う終わりを選ぶ', () => {
  /**
   * 終わりの行は `}` や `);` のような、どこにでもある行になりやすい。
   * 最初に当たったところで打ち切ると、**本当の終わりより手前**で止まり、
   * 残りの行が置き去りになる。しかも当たったことになるので何も言わない。
   *
   * 履歴 400 commit で測ると、真ん中に空行を入れた形・数行を省いた形の
   * 失敗は**全部これ**だった（別物になったのが 43 件・53 件）。
   */
  test('**手前の `}` で打ち切らない**', () => {
    const before = [
      'function f() {',
      '  if (a) {',
      '    one();',
      '  }',
      '  two();',
      '  three();',
      '}',
      '',
    ].join('\n');
    // 真ん中を一行省いて渡す（`two();` を落とす）。行数は本物より 1 少ない。
    const find = ['function f() {', '  if (a) {', '    one();', '  }', '  three();', '}'].join('\n');
    const got = applyEdit(before, find, 'function f() {\n  done();\n}', false);
    assert.equal(got.hits, 1);
    assert.equal(got.how, 'anchor');
    assert.equal(got.text, 'function f() {\n  done();\n}\n',
      `手前の } で打ち切って、置き去りが出ている: ${JSON.stringify(got.text)}`);
  });

  test('真ん中が合わない所へは、当てない（対）', () => {
    // 緩めた分だけ、よその場所へ当たりやすくなる。半分の決まりは残す。
    const before = 'function f() {\n  aaa();\n  bbb();\n  ccc();\n}\n';
    const got = applyEdit(before, 'function f() {\n  xxx();\n  yyy();\n  zzz();\n}', 'X', false);
    assert.equal(got.hits, 0, '中身が違うのに当てている');
  });
});

/**
 * 同じファイルの複数箇所を、一度で当てる。
 *
 * ここは find/replace を一つずつしか受けなかった。5 か所直すなら 5 回
 * 呼ぶことになり、そのたびに差分が出て、そのたびに訊かれ、そのたびに
 * 書き込む。**戻り先も 5 つに割れる**ので、一つの直しとして戻せない。
 *
 * そして、**足すこと自体が危ない**。守りの規則は「後の姿」を
 * `plannedContent` から取る。`edits` を見られないままだと `undefined` が
 * 返り、規則は「分からないなら通す」なので**素通りする**。ここでも見る。
 */
describe('まとめて当てる', () => {
  test('並べた分が、上から順に当たる', async () => {
    const { root, path } = await fixture('あ\nい\nう\n');
    const r = await editFileTool.run({
      path,
      edits: [
        { find: 'あ', replace: 'A' },
        { find: 'う', replace: 'C' },
      ],
    }, await ctxAt(root));
    assert.ok(!r.isError, r.content);
    assert.equal(await readFile(join(root, path), 'utf8'), 'A\nい\nC\n');
  });

  test('**一つでも当たらなければ、何も書かない**', async () => {
    // 半分だけ直った形は、直っていないより悪い。次に読んだとき、
    // どこまで進んだのか分からない。
    const { root, path } = await fixture('あ\nい\nう\n');
    const r = await editFileTool.run({
      path,
      edits: [
        { find: 'あ', replace: 'A' },
        { find: '無い文字列', replace: 'X' },
      ],
    }, await ctxAt(root));
    assert.ok(r.isError, '当たらないのに通っている');
    assert.match(r.content, /2 つ目/, `何番目かを言っていない: ${r.content}`);
    assert.equal(await readFile(join(root, path), 'utf8'), 'あ\nい\nう\n',
      '半分だけ書き換わっている');
  });

  test('後の姿が、守りの規則から見える（素通りさせない）', async () => {
    const { root } = await fixture('x');
    await writeFile(join(root, 'a.test.ts'),
      "test('ひとつ', () => {});\ntest('ふたつ', () => {});\n");
    const planned = await plannedContent('edit_file', {
      path: 'a.test.ts',
      edits: [{ find: "test('ふたつ', () => {});\n", replace: '' }],
    }, root);
    assert.notEqual(planned, undefined, '後の姿が見えていない（規則が素通りする）');
    assert.ok(!planned!.includes('ふたつ'), planned);
  });

  test('一つだけのときの言い方は、変わらない（対）', async () => {
    const { root, path } = await fixture('あ\nい\n');
    const r = await editFileTool.run({ path, find: '無い', replace: 'X' }, await ctxAt(root));
    assert.ok(r.isError);
    assert.ok(!/つ目/.test(r.content), `一つなのに番号を言っている: ${r.content}`);
  });
});

/**
 * 手元のモデルは、ツールの引数を文法で縛って書き、その文法は、付けなくてよい引数も全部書かせる。だから edit_file では、
 * find・replace と edits の両方が必ず来る。14 課題の測り（2027-01-02、4B）では、18 回の呼び出しの全部がそうだった。
 *
 * edits が在ると find・replace を見なかったので、2 か所の直しの片方が消え、「更新」とだけ返っていた。モデルは直したつもりで
 * 同じ直しを繰り返し、止まった（B-138）。引数は、落ちた回の記録のまま。
 */
describe('find・replace と edits の両方を書いた呼び出し', () => {
  const PAGINATE = 'function paginate(items, page, size) {\n  const start = page * size;\n  return {\n'
    + '    items: items.slice(start, start + size),\n    pages: Math.floor(items.length / size),\n  };\n}\n';
  const START = { find: 'const start = page * size;', replace: 'const start = (page - 1) * size;' };
  const PAGES = { find: 'pages: Math.floor(items.length / size),', replace: 'pages: Math.ceil(items.length / size),', all: false };
  const after = async (before: string, args: Record<string, unknown>) => {
    const { root, path } = await fixture(before, 'a.js');
    const planned = await plannedContent('edit_file', { path, ...args }, root);
    const r = await editFileTool.run({ path, ...args }, await ctxAt(root));
    const text = await readFile(join(root, path), 'utf8');
    if (!r.isError) assert.equal(planned, text, '守りの規則が見る「後の姿」と、書いた中身が違う');
    return { r, text };
  };

  test('違う場所の直しなら、両方を当てる（code-fix-paginate）', async () => {
    const { r, text } = await after(PAGINATE, { ...START, all: false, edits: [PAGES] });
    assert.equal(r.isError, undefined, r.content);
    assert.match(text, /const start = \(page - 1\) \* size;/, 'find・replace の分が消えた');
    assert.match(text, /Math\.ceil/);
  });

  test('edits が何も変えない組でも、find・replace を当てる（code-pass-test）', async () => {
    const same = { find: 'module.exports = { Stack };', replace: 'module.exports = { Stack };', all: false };
    const { r, text } = await after('class Stack {\n}\nmodule.exports = { Stack };\n', {
      find: 'class Stack {', replace: 'class Stack {\n  get size() { return 0; }', all: false, edits: [same],
    });
    assert.equal(r.isError, undefined, r.content);
    assert.match(text, /get size/);
  });

  test('何も変えない組の find がファイルに無くても、ほかの直しを止めない', async () => {
    const { r, text } = await after(PAGINATE, { ...START, edits: [{ find: '無い', replace: '無い' }, PAGES] });
    assert.equal(r.isError, undefined, r.content);
    assert.match(text, /page - 1[^]*Math\.ceil/);
  });

  test('同じ場所を違う文字にするときは、後に書いた edits を採る（code-fix-two-files で、書き損じを edits で直した形）', async () => {
    const find = 'sum += line.price;';
    const { r, text } = await after('for (const line of lines) sum += line.price;\n', {
      find, replace: 'sum += line.price * line.qty; }', all: false, edits: [{ find, replace: 'sum += line.price * line.qty;', all: false }],
    });
    assert.equal(r.isError, undefined, r.content);
    assert.equal(text, 'for (const line of lines) sum += line.price * line.qty;\n');
  });

  test('同じ直しを両方に書いたら、1 回だけ当てる。all は、どちらかが true なら全部', async () => {
    const one = { find: 'a = 1;', replace: 'a = 1; b = 2;' };
    assert.equal((await after('a = 1;\n', { ...one, all: false, edits: [{ ...one, all: false }] })).text, 'a = 1; b = 2;\n');
    const two = { find: 'x', replace: 'y' };
    assert.equal((await after('x\nx\n', { ...two, all: true, edits: [{ ...two, all: false }] })).text, 'y\ny\n');
  });

  test('null と、空で埋めた組は、渡していないのと同じ', async () => {
    assert.match((await after(PAGINATE, { find: null, replace: null, all: null, edits: [PAGES] })).text, /Math\.ceil/);
    assert.match((await after(PAGINATE, { ...START, all: null, edits: null })).text, /page - 1/);
    assert.match((await after(PAGINATE, { ...START, edits: [{ find: '', replace: '', all: false }] })).text, /page - 1/);
  });

  test('どちらかが当たらなければ、何も書かない（今までどおり）', async () => {
    const { r, text } = await after(PAGINATE, { find: '無い文字列', replace: 'X', edits: [PAGES] });
    assert.ok(r.isError, r.content);
    assert.equal(text, PAGINATE);
  });

  test('どれも何も変えないなら、書いたことにせず、何を書けばよいかを返す', async () => {
    const { r } = await after(PAGINATE, { find: 'return {', replace: 'return {', edits: [{ find: 'size', replace: 'size' }] });
    assert.ok(r.isError, r.content);
    assert.match(r.content, /find と replace が同じ/);
  });
});

describe('頭の BOM と、行の途中の本物の出現', () => {
  /**
   * 一行目から始まる複数行の `find` は、BOM があると「行の頭から」と見なされず緩い当てに回り、一行目を BOM の無い行で置き換えていた。
   * バッチファイルは BOM が無いと cmd.exe が CP932 として読むので、それだけで壊れる。
   */
  test('一行目から当てても BOM を残す（ファイルに書くところまで）', async () => {
    const { root, path } = await fixture('﻿@echo off\r\nsetlocal\r\n:label\r\n', 'run.cmd');
    await readFileTool.run({ path }, await ctxAt(root));
    const r = await editFileTool.run({ path, find: '@echo off\nsetlocal', replace: '@echo off\nsetlocal enabledelayedexpansion' }, await ctxAt(root));
    assert.equal(r.isError, undefined, r.content);
    const bytes = await readFile(join(root, path));
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM が消えた');
    assert.equal(bytes.toString('utf8'), '﻿@echo off\r\nsetlocal enabledelayedexpansion\r\n:label\r\n');
  });

  test('行の途中の本物の出現も数える（all なら全部替え、all でなければ何箇所にも当たると言う）', () => {
    const before = 'x = f(a,\n  b)\nf(a,\n  b)\n';
    const every = applyEdit(before, 'f(a,\n  b)', 'g(a, b)', true);
    assert.equal(every.text, 'x = g(a, b)\ng(a, b)\n', '行の途中の出現を替え残した');
    const one = applyEdit(before, 'f(a,\n  b)', 'g(a, b)', false);
    assert.equal(one.hits, 2, '二箇所あるのに一つだけ黙って替えた');
    assert.equal(one.text, before);
  });

  test('前が字下げだけの行の途中の当たりは、今までどおり数えない（対）', () => {
    // 行の頭からの当たり（0）と、字下げの後ろからの当たり（字下げを落とした find が一致しただけ）。後ろの方は別の出現にしない
    const before = '* a\n  * b\n  * a\n  * b\n';
    const got = applyEdit(before, '* a\n  * b', 'X', false);
    assert.equal(got.hits, 1, `字下げだけの当たりを別の出現として数えた: ${got.hits}`);
    assert.equal(got.text, 'X\n  * a\n  * b\n');
  });
});

/**
 * read_file は行の頭に「番号とタブ」を付けて返す。小さいモデルはそれを find にそのまま写す
 * （物差しの 4B: code-read-and-add で落ちた 3 回とも `11\t  get(id) {` の形で「見つかりません」を繰り返した。docs/CODING.md）。
 */
describe('read_file の行番号ごと写した find', () => {
  const STORE = 'function createStore() {\n  const items = new Map();\n  return {\n    get(id) {\n      return items.get(id) ?? null;\n    },\n  };\n}\n';

  test('**find の全部の行に行番号が付いていたら、外して当て、外したことを言う**（replace の行の番号も外す）', async () => {
    const { root } = await fixture(STORE, 'store.js');
    const r = await editFileTool.run({
      path: 'store.js',
      find: '4\t    get(id) {\n5\t      return items.get(id) ?? null;\n6\t    },',
      replace: '4\t    get(id) {\n5\t      return items.get(id) ?? null;\n6\t    },\n    list() {\n      return [...items.values()];\n    },',
    }, await ctxAt(root));
    assert.notEqual(r.isError, true, r.content);
    assert.match(r.content, /行番号.*外して当てました/);
    assert.equal(await readFile(join(root, 'store.js'), 'utf8'),
      'function createStore() {\n  const items = new Map();\n  return {\n    get(id) {\n      return items.get(id) ?? null;\n    },\n    list() {\n      return [...items.values()];\n    },\n  };\n}\n');
  });

  test('番号の付いていない行が混ざった find は外さない（対。見つからないと言う）', async () => {
    const { root } = await fixture(STORE, 'store.js');
    const r = await editFileTool.run({
      path: 'store.js', find: '4\t    get(id) {\n      return items.get(id) ?? null;', replace: 'x',
    }, await ctxAt(root));
    assert.equal(r.isError, true, '番号の付いていない行が混ざった find を、外して当てた');
    assert.equal(await readFile(join(root, 'store.js'), 'utf8'), STORE);
  });

  test('中身そのものが「番号とタブ」で始まる行（TSV）は、そのまま当てる（対）', () => {
    const tsv = '1\tapple\n2\tbanana\n';
    const got = applyEdit(tsv, '2\tbanana', '2\tcherry', false);
    assert.equal(got.hits, 1);
    assert.equal(got.text, '1\tapple\n2\tcherry\n');
    assert.notEqual(got.how, 'numbered');
    assert.notEqual(got.numbered, true);
  });

  /*
   * 番号を外したあとの当て直しが両端で当たったのに、どう当てたかを番号の側で上書きしていたので、「渡された find の真ん中は、
   * ファイルの中身と違っていました」が消え、find に無い行（validate(x)）まで消えたことを言わなかった
   */
  test('**外したうえで両端で当てたら、両方を言う**（真ん中が違っていたことを消さない）', async () => {
    const { root } = await fixture('function a() {\n  const x = 1;\n  validate(x);\n  return x;\n}\n', 'a.js');
    const r = await editFileTool.run({
      path: 'a.js',
      find: '1\tfunction a() {\n2\t  const x = 2;\n3\t  return x;\n4\t}',
      replace: '1\tfunction a() {\n2\t  return 3;\n3\t}',
    }, await ctxAt(root));
    assert.notEqual(r.isError, true, r.content);
    assert.match(r.content, /真ん中は、ファイルの中身と違っていました/, `両端で当てたことが消えた: ${r.content}`);
    assert.match(r.content, /行番号.*外して当てました/, `番号を外したことが消えた: ${r.content}`);
    // 番号を付けない同じ find と、同じ形で当てる（番号の有無で、当て方が変わらない）
    const plain = applyEdit('function a() {\n  const x = 1;\n  validate(x);\n  return x;\n}\n',
      'function a() {\n  const x = 2;\n  return x;\n}', 'function a() {\n  return 3;\n}', false);
    assert.equal(await readFile(join(root, 'a.js'), 'utf8'), plain.text);
    assert.equal(plain.how, 'anchor');
  });

  test('外したうえで字下げを合わせて当てたら、両方を言う', async () => {
    const { root } = await fixture(STORE, 'store.js');
    const r = await editFileTool.run({
      path: 'store.js', find: '4\t      get(id) {', replace: '4\t      get(key) {',
    }, await ctxAt(root));
    assert.notEqual(r.isError, true, r.content);
    assert.match(r.content, /字下げか行末の空白が違っていた/, r.content);
    assert.match(r.content, /行番号.*外して当てました/, r.content);
    assert.equal(await readFile(join(root, 'store.js'), 'utf8'), STORE.replace('get(id) {', 'get(key) {'));
  });

  test('並べた直しの 1 つ目を両端で、2 つ目を字下げで当てたら、両方を言う（上書きしない）', async () => {
    const { root } = await fixture('function a() {\n  const x = 1;\n  validate(x);\n  return x;\n}\nfunction b() {\n  return 2;\n}\n', 'a.js');
    const r = await editFileTool.run({
      path: 'a.js',
      edits: [
        { find: 'function a() {\n  const x = 2;\n  return x;\n}', replace: 'function a() {\n  return 3;\n}' },
        { find: '    return 2;', replace: '    return 4;' },
      ],
    }, await ctxAt(root));
    assert.notEqual(r.isError, true, r.content);
    assert.match(r.content, /真ん中は、ファイルの中身と違っていました/, `1 つ目の当て方が消えた: ${r.content}`);
    assert.match(r.content, /字下げか行末の空白が違っていた/, r.content);
  });

  /*
   * 番号を外してファイルのどこにでも当てていたので、中身の行が「数字とタブ」で始まるファイルで、どの行にも当たらない find の
   * 番号を外した残りが別の行の途中に当たり、その行を書き換えていた（直す前は「見つかりません」）
   */
  test('**TSV で、どの行にも当たらない find（`3\\tbanana`）は、番号を外して別の行に当てない**', async () => {
    const { root } = await fixture('1\tapple\n2\tbanana\n', 'ids.tsv');
    const r = await editFileTool.run({ path: 'ids.tsv', find: '3\tbanana', replace: '3\tcherry' }, await ctxAt(root));
    assert.equal(r.isError, true, `番号を外して別の行に当てた: ${r.content}`);
    assert.match(r.content, /見つかりません/);
    assert.equal(await readFile(join(root, 'ids.tsv'), 'utf8'), '1\tapple\n2\tbanana\n');
    for (const find of ['1\tbanana', '2\tapple', '1\tapple\n3\tbanana']) {
      const got = applyEdit('1\tapple\n2\tbanana\n', find, 'x', false);
      assert.equal(got.hits, 0, `番号が指す行と違う所に当てた: ${JSON.stringify(find)} → ${JSON.stringify(got.text)}`);
    }
  });

  test('TSV を read_file の番号ごと写した find（番号が 2 段）は、1 段だけ外して、その行に当てる（対）', () => {
    const tsv = '1\tapple\n2\tbanana\n3\tcherry\n';
    const two = applyEdit(tsv, '2\t2\tbanana', '2\t2\tmango', false);
    assert.equal(two.text, '1\tapple\n2\tmango\n3\tcherry\n');
    assert.equal(two.numbered, true);
    // replace を中身だけ（1 段）で書いてきたら、中身の番号は外さない
    const one = applyEdit(tsv, '2\t2\tbanana', '2\tmango', false);
    assert.equal(one.text, '1\tapple\n2\tmango\n3\tcherry\n', `中身の番号まで外した: ${JSON.stringify(one.text)}`);
  });

  test('番号が read_file の形で並んでいない・指す行と違う find は外さない（対。見つからないと言う）', () => {
    // 番号が飛んでいる
    assert.equal(applyEdit(STORE, '4\t    get(id) {\n9\t      return items.get(id) ?? null;', 'x', false).hits, 0);
    // 番号が指す行（3 行目は `  return {`）と中身が違う（古い番号）
    assert.equal(applyEdit(STORE, '3\t    get(id) {\n4\t      return items.get(id) ?? null;', 'x', false).hits, 0);
    // 指す行は合っている（対）
    assert.equal(applyEdit(STORE, '4\t    get(id) {\n5\t      return items.get(id) ?? null;', 'x', false).hits, 1);
  });

  test('同じ形の塊が 2 つあっても、番号が指す方に当てる', () => {
    const before = 'x\ny\nx\ny\n';
    const got = applyEdit(before, '3\tx\n4\ty', '3\tX\n4\tY', false);
    assert.equal(got.hits, 1, `番号が指す所の外まで数えた: ${got.hits}`);
    assert.equal(got.text, 'x\ny\nX\nY\n');
    // 前の塊を指したときも、すぐ後ろ（両端で当てる道が許す 2 行の中）の同じ形を数えない
    const front = applyEdit(before, '1\tx\n2\ty', '1\tX\n2\tY', false);
    assert.equal(front.hits, 1, `番号が指す前の塊のすぐ後ろまで数えた: ${front.hits}`);
    assert.equal(front.text, 'X\nY\nx\ny\n');
  });

  test('**番号の指す所が合わなければ、少し後ろの同じ形には当てない**（番号が指していない行を書き換えない）', () => {
    // 2 行目は x だが 3 行目は z。find の `x\ny` は 4〜5 行目に在るが、番号は 2〜3 行目を指している
    const before = 'a\nx\nz\nx\ny\n';
    const got = applyEdit(before, '2\tx\n3\ty', '2\tX\n3\tY', false);
    assert.equal(got.hits, 0, `番号が指していない所に当てた: ${JSON.stringify(got.text)}`);
    assert.equal(got.text, before);
  });

  test('前に空行の付いた find でも、最初の中身の行を番号の指す行と比べる（1 行ずれた所に当てない）', () => {
    // find の 2 行目（番号 3）は x を指すが、ファイルの 3 行目は y。字下げを見ない道は空行を落として探すので、2 行目の x に 1 行ずれて当たりうる
    const before = 'a\nx\ny\nz\n';
    const got = applyEdit(before, '\n3\tx\n4\ty', '\n3\tX\n4\tY', false);
    assert.equal(got.hits, 0, `番号の指す行と違う所に当てた: ${JSON.stringify(got.text)}`);
    // 番号の指す行が合っていれば当てる（対）
    const fit = applyEdit('a\nb\nx\ny\n', '\n3\tx\n4\ty', '\n3\tX\n4\tY', false);
    assert.equal(fit.hits, 1);
    assert.equal(fit.text, 'a\nb\nX\nY\n');
  });

  test('番号の指す行から始まる塊だけを両端で当てる（すぐ後ろに同じ頭の塊があっても、そちらを数えない）', () => {
    // 真ん中の `q;` はファイルに無い。番号の付かない find なら、1 行目と 4 行目のどちらからも両端で当たるので決まらない（対）
    const before = 'f() {\n  b;\n}\nf() {\n  b;\n}\n';
    const plain = applyEdit(before, 'f() {\n  q;\n  b;\n}', 'G', false);
    assert.equal(plain.hits, 2, `対の前提が崩れた: ${plain.hits}`);
    const got = applyEdit(before, '1\tf() {\n2\t  q;\n3\t  b;\n4\t}', '1\tG', false);
    assert.equal(got.hits, 1, `番号の指す行の外から始まる塊まで数えた: ${got.hits}`);
    assert.equal(got.how, 'anchor');
    assert.equal(got.text, 'G\nf() {\n  b;\n}\n');
  });

  test('外したあとの当て直しで、中身の番号をもう一段外さない', () => {
    // 1 段外した `3\tx\n4\ty` は当たらない。もう一段外すと、中身の番号（3・4）を行番号と読んで別の行（x と y）を書き換える。
    // 落ちるのは、番号を外してどこにでも当て、外したあとも外し続ける形（9c3f76b）。番号の指す行の中だけで探す今の形では、
    // 外したあとの道（applyEditIn の numbers）を通しても当たる所は無いので、そこを true にしても落ちない
    const before = '3\tx\njunk\nx\ny\n';
    const got = applyEdit(before, '1\t3\tx\n2\t4\ty', 'Z', false);
    assert.equal(got.hits, 0, `二段外して当てた: ${JSON.stringify(got.text)}`);
    assert.equal(got.text, before);
  });
});
