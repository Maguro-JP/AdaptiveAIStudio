/**
 * 清掃員（JANITOR）— 整理が必要なコードを、振る舞いを変えずに片付ける役職。
 *
 * 見ること:
 *   - 権限の形: 書けて走らせられるが、外へ出る道（network・mcp）は持たない
 *   - 使われている物を消させない: まだ呼ばれている名前の宣言を消す書き込みは、書く前に断る
 *     （「消さないでください」と頼むのではなく、配るツールの側で止める）
 *   - 外へ出している口（export・export * from・default・module.exports・Python の import）を閉じるのも、使っている所があれば断る
 *   - 作業場の全部（build・. で始まる所も）を探し、全部は探せなかったら断る
 *   - 命令は、確かめの命令と読むだけの命令だけを通す（殻の中の rm・find -delete・自分で直すツール・自分で書いた script も断る）
 *   - 整理担当（文書と記録）と持ち場が重ならない
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { editFileTool, writeFileTool } from '../src/agent/tools/fs.ts';
import { RoleRegistry, guardOnFirstRun, toolsFor } from '../src/roles/registry.ts';
import { BUILTIN_ROLES, janitor, librarian, worker } from '../src/roles/builtin.ts';
import { declarations, exportsOf, starExports, commandRewrites, commandProblem } from '../src/agent/cleanup.ts';
import type { Tool, ToolContext } from '../src/agent/tools/types.ts';
import type { Role } from '../src/roles/role.ts';

const fakeTool = (name: string, calls: string[] = []): Tool => ({
  schema: { name, description: '', parameters: {} },
  async run(args) { calls.push(String((args as { command?: unknown }).command ?? name)); return { content: 'ok' }; },
});

const ran: string[] = [];
const pool = {
  read: [fakeTool('read_file'), fakeTool('search_text')],
  write: [writeFileTool, editFileTool],
  execute: [fakeTool('run_command', ran)],
  network: [fakeTool('fetch_url')],
  mcp: [fakeTool('github__create_issue')],
};

const ctxAt = (root: string): ToolContext => ({ root, signal: new AbortController().signal, approve: () => Promise.resolve(true) });

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await tempDir('aas-janitor-');
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), body);
  }
  return root;
}

const tool = (role: Role, name: string): Tool => {
  const t = toolsFor(role, pool).find((x) => x.schema.name === name);
  assert.ok(t, `${role.id} に ${name} が渡っていない`);
  return t;
};

const A_TS = [
  'export function used(): number {',
  '  return 1;',
  '}',
  '',
  'export function unused(): number {',
  '  return 2;',
  '}',
  '',
].join('\n');
const B_TS = "import { used } from './a.ts';\n\nconsole.log(used());\n";

describe('清掃員の権限の形', () => {
  test('名簿に居て、利用者の語（清掃員）で呼ばれる', () => {
    const r = new RoleRegistry().get('janitor');
    assert.ok(r, '清掃員が名簿に居ない');
    assert.equal(r.name, '清掃員');
    assert.equal(r.codename, 'JANITOR');
    assert.ok(BUILTIN_ROLES.includes(janitor));
  });

  test('書けて走らせられるが、外へ出る道（network・mcp）は持たない', () => {
    assert.ok(janitor.access.includes('write'), '片付けられない');
    assert.ok(janitor.access.includes('execute'), '片付けの前後で試験を回せない');
    assert.ok(!janitor.access.includes('network'), '清掃員が外へ出られる');
    assert.ok(!janitor.access.includes('mcp'), '清掃員が外のツールを動かせる');
    const names = toolsFor(janitor, pool).map((t) => t.schema.name);
    assert.ok(!names.includes('fetch_url') && !names.includes('github__create_issue'), names.join(','));
  });

  test('名簿に入れても write を落とされない（外へ出る道を持たないので）', () => {
    const reg = new RoleRegistry();
    assert.deepEqual([...reg.get('janitor')!.access].sort(), ['execute', 'read', 'write']);
    assert.ok(!reg.droppedWrite.some((t) => t.startsWith('janitor')), reg.droppedWrite.join('\n'));
  });

  test('設定で network を足しても、書く手（write・execute）は落ちる', () => {
    const reg = new RoleRegistry([{ id: 'janitor', access: ['read', 'write', 'execute', 'network'] }]);
    assert.deepEqual(reg.get('janitor')!.access, ['read', 'network']);
  });

  test('何を片付けるかと、確かめ方が指示に落ちている', () => {
    for (const word of ['使われていない', '重複', '長すぎる', '古いコメント', 'lint']) {
      assert.ok(janitor.responsibility.includes(word), `担当に「${word}」が無い`);
    }
    assert.ok(janitor.instructions.some((i) => /試験を回/.test(i) && /前/.test(i)), '片付けの前に試験を回させていない');
    assert.ok(janitor.instructions.some((i) => /同じ試験を回し/.test(i)), '片付けの後に試験を回させていない');
    assert.ok(janitor.instructions.some((i) => /試験の無い所は片付けない/.test(i)));
    assert.ok(janitor.instructions.some((i) => /search_text/.test(i)), '検索で確かめさせていない');
  });

  test('整理担当と持ち場が重ならない（整理担当は文書と記録、清掃員はコード）', () => {
    assert.ok(librarian.instructions.some((i) => /清掃員/.test(i) && /触らない/.test(i)), '整理担当がコードの片付けに手を出す');
    assert.ok(janitor.instructions.some((i) => /整理担当/.test(i) && /触らない/.test(i)), '清掃員が文書の整理に手を出す');
  });
});

describe('清掃員は、使われている物を消さない', () => {
  test('**ほかのファイルで呼ばれている関数を消す edit は、書く前に断る**（ファイルは変わらない）', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: 'export function used(): number {\n  return 1;\n}\n\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /used/);
    assert.match(r.content, /src\/b\.ts:1/, '使っている所を言っていない');
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), A_TS, '断ったのに書いている');
  });

  test('どこからも呼ばれていない関数は消せる', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: '\nexport function unused(): number {\n  return 2;\n}\n', replace: '',
    }, ctxAt(root));
    assert.ok(!r.isError, r.content);
    const after = await readFile(join(root, 'src/a.ts'), 'utf8');
    assert.ok(!after.includes('unused'), after);
    assert.ok(after.includes('export function used'), after);
  });

  test('write_file で全文を書き直して消すのも同じく断る', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'write_file').run({ path: 'src/a.ts', content: 'export function unused(): number {\n  return 2;\n}\n' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), A_TS);
  });

  test('名前を変えて、呼んでいる所を直さないのも断る', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: 'export function used()', replace: 'export function usedRenamed()' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
  });

  test('宣言を残して export だけを外すのも、使っている所があれば断る', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: 'export function used()', replace: 'function used()' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /export を外す/);
  });

  test('同じファイルでまだ使っている import は消させない。使っていない import は消せる', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS, 'src/c.ts': "import { unused } from './a.ts';\n\nexport const c = 1;\n" });
    const keep = await tool(janitor, 'edit_file').run({ path: 'src/b.ts', find: "import { used } from './a.ts';\n\n", replace: '' }, ctxAt(root));
    assert.equal(keep.isError, true, keep.content);
    // 書いた後の姿では、import の 2 行が消えて console.log(used()) が 1 行目になる
    assert.match(keep.content, /used: 書いた後の src\/b\.ts の 1 行目/);
    const drop = await tool(janitor, 'edit_file').run({ path: 'src/c.ts', find: "import { unused } from './a.ts';\n\n", replace: '' }, ctxAt(root));
    assert.ok(!drop.isError, drop.content);
  });

  test('文書に名前が残っているだけでも、使われているとして消させない（消すと文書が古くなる）', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'docs/API.md': '`unused()` は 2 を返す。\n' });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: '\nexport function unused(): number {\n  return 2;\n}\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /docs\/API\.md:1/);
  });

  test('Python の def も、ほかのファイルで使われていれば消させない', async () => {
    const root = await workspace({
      'pkg/util.py': 'def helper():\n    return 1\n\n\ndef spare():\n    return 2\n',
      'pkg/main.py': 'from pkg.util import helper\n\nprint(helper())\n',
    });
    const used = await tool(janitor, 'edit_file').run({ path: 'pkg/util.py', find: 'def helper():\n    return 1\n\n\n', replace: '' }, ctxAt(root));
    assert.equal(used.isError, true, used.content);
    const spare = await tool(janitor, 'edit_file').run({ path: 'pkg/util.py', find: '\n\ndef spare():\n    return 2\n', replace: '' }, ctxAt(root));
    assert.ok(!spare.isError, spare.content);
  });

  test('守りは清掃員のツールだけに付く（作業担当の書き込みは今までどおり）', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(worker, 'edit_file').run({
      path: 'src/a.ts', find: 'export function used(): number {\n  return 1;\n}\n\n', replace: '',
    }, ctxAt(root));
    assert.ok(!r.isError, r.content);
  });

  test('清掃員を元にして設定で足した役職にも、守りが受け継がれる', async () => {
    const reg = new RoleRegistry([{ id: 'gentle-janitor', extends: 'janitor', name: '穏やかな清掃員' }]);
    const role = reg.get('gentle-janitor')!;
    assert.equal(role.removesOnlyUnused, true);
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(role, 'edit_file').run({
      path: 'src/a.ts', find: 'export function used(): number {\n  return 1;\n}\n\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
  });
});

describe('清掃員は、外へ出している口を消さない', () => {
  test('**Python の __init__.py が import で受けた名前**（ほかのファイルが `from pkg import helper` で使う）は消させない', async () => {
    const root = await workspace({
      'pkg/__init__.py': 'from .util import helper\n',
      'pkg/util.py': 'def helper():\n    return 1\n',
      'main.py': 'from pkg import helper\n\nprint(helper())\n',
    });
    const r = await tool(janitor, 'edit_file').run({ path: 'pkg/__init__.py', find: 'from .util import helper\n', replace: '' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /helper: ほかのファイルでまだ使われています（main\.py:1/);
    assert.equal(await readFile(join(root, 'pkg/__init__.py'), 'utf8'), 'from .util import helper\n');
  });

  test('Python の使われていない import は消せる（このモジュールを指していないファイルの同じ名前は数えない）', async () => {
    const root = await workspace({
      'app/tools.py': 'import os\nimport json\n\n\ndef dump():\n    return json.dumps(1)\n',
      'main.py': 'import os\n\nprint(os.getcwd())\n',
    });
    const r = await tool(janitor, 'edit_file').run({ path: 'app/tools.py', find: 'import os\n', replace: '' }, ctxAt(root));
    assert.ok(!r.isError, r.content);
    // 同じ名前でも、このモジュール（tools）を指して読んでいれば消させない
    await writeFile(join(root, 'main.py'), 'from app.tools import json\n\nprint(json.dumps(2))\n');
    const used = await tool(janitor, 'edit_file').run({ path: 'app/tools.py', find: 'import json\n', replace: '' }, ctxAt(root));
    assert.equal(used.isError, true, used.content);
  });

  test('**`export * from` を外すのも、その先の名前を使っている所があれば断る**', async () => {
    const root = await workspace({
      'src/util.ts': 'export function helper(): number {\n  return 1;\n}\n',
      'src/index.ts': "export * from './util.ts';\n",
      'src/main.ts': "import { helper } from './index.ts';\n\nconsole.log(helper());\n",
    });
    const r = await tool(janitor, 'edit_file').run({ path: 'src/index.ts', find: "export * from './util.ts';\n", replace: '' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /helper: export を外すと.*src\/main\.ts:1/);
    // 先の名前が、先のファイルのほかでは使われていなければ外せる
    await writeFile(join(root, 'src/main.ts'), 'console.log(1);\n');
    const ok = await tool(janitor, 'edit_file').run({ path: 'src/index.ts', find: "export * from './util.ts';\n", replace: '' }, ctxAt(root));
    assert.ok(!ok.isError, ok.content);
  });

  test('`export * from \'./lib\'`（フォルダの index.ts）も先を読んで確かめる', async () => {
    const root = await workspace({
      'src/lib/index.ts': 'export function helper(): number {\n  return 1;\n}\n',
      'src/index.ts': "export * from './lib';\n",
      'src/main.ts': "import { helper } from './index.ts';\n\nhelper();\n",
    });
    const used = await tool(janitor, 'edit_file').run({ path: 'src/index.ts', find: "export * from './lib';\n", replace: '' }, ctxAt(root));
    assert.equal(used.isError, true, used.content);
    assert.match(used.content, /helper: export を外すと/);
    await writeFile(join(root, 'src/main.ts'), 'console.log(1);\n');
    const unused = await tool(janitor, 'edit_file').run({ path: 'src/index.ts', find: "export * from './lib';\n", replace: '' }, ctxAt(root));
    assert.ok(!unused.isError, unused.content);
  });

  test('`export * from` の先を読めない（包み・無いファイル）なら、確かめられないので断る', async () => {
    const root = await workspace({ 'src/index.ts': "export * from 'some-package';\nexport * from './gone.ts';\n" });
    const pkg = await tool(janitor, 'edit_file').run({ path: 'src/index.ts', find: "export * from 'some-package';\n", replace: '' }, ctxAt(root));
    assert.equal(pkg.isError, true, pkg.content);
    assert.match(pkg.content, /some-package/);
    const gone = await tool(janitor, 'edit_file').run({ path: 'src/index.ts', find: "export * from './gone.ts';\n", replace: '' }, ctxAt(root));
    assert.equal(gone.isError, true, gone.content);
  });

  test('**`export default helper;` を外すのは、このファイルを読んでいる所があれば断る**（受け取る側は別の名前を付ける）', async () => {
    const root = await workspace({
      'src/a.ts': 'function helper(): number {\n  return 1;\n}\n\nexport default helper;\n',
      'src/b.ts': "import h from './a.ts';\n\nconsole.log(h());\n",
    });
    const r = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: '\nexport default helper;\n', replace: '' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /default: .*src\/b\.ts:1/);
    // 道の形でない同じ字（`'a'`）は、このファイルを指していないので数えない
    const root2 = await workspace({
      'src/a.ts': 'function helper(): number {\n  return 1;\n}\n\nexport default helper;\n',
      'src/b.ts': "console.log('a');\n",
    });
    const ok = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: '\nexport default helper;\n', replace: '' }, ctxAt(root2));
    assert.ok(!ok.isError, ok.content);
  });

  test('**`export default function helper` を消すのも断る**（helper の名前では探しても当たらない）', async () => {
    const A = 'export default function helper(): number {\n  return 1;\n}\n';
    const root = await workspace({ 'src/a.ts': A, 'src/b.ts': "import h from './a';\n\nconsole.log(h());\n" });
    const r = await tool(janitor, 'write_file').run({ path: 'src/a.ts', content: '' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /src\/b\.ts:1/);
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), A);
  });

  test('**`module.exports = { helper }` を外すのも断る**（`require(\'./a.js\').helper` で使っている）', async () => {
    const root = await workspace({
      'lib/a.js': 'function helper() {\n  return 1;\n}\n\nmodule.exports = { helper };\n',
      'lib/b.js': "console.log(require('./a.js').helper());\n",
    });
    const r = await tool(janitor, 'edit_file').run({ path: 'lib/a.js', find: '\nmodule.exports = { helper };\n', replace: '' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /helper: export を外すと.*lib\/b\.js:1/);
    // module.exports は残して、鍵を一つだけ外すのも同じ（`.helper` で使っている）
    await writeFile(join(root, 'lib/a.js'), 'function helper() {\n  return 1;\n}\n\nfunction spare() {\n  return 2;\n}\n\nmodule.exports = { helper, spare };\n');
    const one = await tool(janitor, 'edit_file').run({ path: 'lib/a.js', find: 'module.exports = { helper, spare };', replace: 'module.exports = { spare };' }, ctxAt(root));
    assert.equal(one.isError, true, one.content);
    assert.match(one.content, /helper: export を外すと.*lib\/b\.js:1/);
    // ほかの所の名前を広げて混ぜていても（`...base`）、書いてある鍵は数える
    await writeFile(join(root, 'lib/a.js'), "const base = require('./base.js');\n\nfunction helper() {\n  return 1;\n}\n\nmodule.exports = { ...base, helper };\n");
    const spread = await tool(janitor, 'edit_file').run({ path: 'lib/a.js', find: 'module.exports = { ...base, helper };', replace: 'module.exports = { ...base };' }, ctxAt(root));
    assert.equal(spread.isError, true, spread.content);
    assert.match(spread.content, /helper: export を外すと/);
  });

  test('外へ出している名前の拾い方（default・CommonJS・export * as・export * from）', () => {
    assert.deepEqual([...exportsOf('export default function a() {}\n', 'a.ts')].sort(), ['a', 'default']);
    assert.deepEqual([...exportsOf('const x = 1;\nexport { x as default };\n', 'a.ts')], ['default']);
    assert.deepEqual([...exportsOf('module.exports = {\n  a,\n  b: c,\n  d() { return { e: 1 }; },\n};\nexports.f = 1;\n', 'a.js')].sort(), ['a', 'b', 'd', 'default', 'f']);
    assert.deepEqual([...exportsOf("export * as ns from './x';\n", 'a.ts')], ['ns']);
    assert.deepEqual([...starExports("export * from './x';\nexport type * from \"./y\";\n", 'a.ts')], ['./x', './y']);
  });
});

describe('清掃員は、並べた宣言と分割代入の名前も見る', () => {
  const refused = async (files: Record<string, string>, path: string, find: string, replace: string, name: RegExp): Promise<void> => {
    const root = await workspace(files);
    const r = await tool(janitor, 'edit_file').run({ path, find, replace }, ctxAt(root));
    assert.equal(r.isError, true, `${find} を消すのを通した: ${r.content}`);
    assert.match(r.content, name);
    assert.equal(await readFile(join(root, path), 'utf8'), files[path], '断ったのに書いている');
  };

  test('**`export const { aa, bb } = obj` の行を消すのは、aa を使っている所があれば断る**', async () => {
    await refused({ 'src/a.ts': 'export const { aa, bb } = obj;\nexport const cc = 1;\n', 'src/b.ts': "import { aa } from './a.ts';\nconsole.log(aa);\n" },
      'src/a.ts', 'export const { aa, bb } = obj;\n', '', /aa: ほかのファイルでまだ使われています（src\/b\.ts:1/);
  });

  test('**`export const [first, second] = pair` の行を消すのは、second を使っている所があれば断る**', async () => {
    await refused({ 'src/a.ts': 'export const [first, second] = pair;\nexport const cc = 1;\n', 'src/b.ts': "import { second } from './a.ts';\nconsole.log(second);\n" },
      'src/a.ts', 'export const [first, second] = pair;\n', '', /second: ほかのファイルでまだ使われています/);
  });

  test('**`export const aa = 1, bb = 2` から bb を外すのは、bb を使っている所があれば断る**', async () => {
    await refused({ 'src/a.ts': 'export const aa = 1, bb = 2;\n', 'src/b.ts': "import { bb } from './a.ts';\nconsole.log(bb);\n" },
      'src/a.ts', 'export const aa = 1, bb = 2;', 'export const aa = 1;', /bb: ほかのファイルでまだ使われています（src\/b\.ts:1/);
  });

  test('**Python の `HOST, PORT = …` を消すのは、PORT を import している所があれば断る**', async () => {
    await refused({ 'pkg/__init__.py': '', 'pkg/conf.py': 'HOST, PORT = "localhost", 8080\nDEBUG = False\n', 'main.py': 'from pkg.conf import PORT\nprint(PORT)\n' },
      'pkg/conf.py', 'HOST, PORT = "localhost", 8080\n', '', /PORT: ほかのファイルでまだ使われています（main\.py:1/);
    await refused({ 'conf.py': 'A = B = 1\n', 'main.py': 'from conf import B\n' }, 'conf.py', 'A = B = 1\n', '', /B: ほかのファイルでまだ使われています/);
  });

  test('**Python の if・try の中の代入と class の属性を消すのも、使っている所があれば断る**（モジュールの名前・属性になる）', async () => {
    const conf = 'import sys\nif sys.platform == "win32":\n    DATA_DIR = "C:/data"\nelse:\n    DATA_DIR = "/var/data"\n';
    await refused({ 'conf.py': conf, 'main.py': 'from conf import DATA_DIR\n' }, 'conf.py', conf.slice(conf.indexOf('if ')), '', /DATA_DIR: ほかのファイルでまだ使われています（main\.py:1/);
    const cls = 'class Conf:\n    RETRIES = 3\n\n    def run(self):\n        return 1\n';
    await refused({ 'conf.py': cls, 'main.py': 'from conf import Conf\nprint(Conf.RETRIES)\n' }, 'conf.py', '    RETRIES = 3\n', '', /RETRIES: ほかのファイルでまだ使われています（main\.py:2/);
  });

  test('**総称のアロー関数・正規表現の後ろに並べた名前と、Python の for・with・代入式の名前を消すのも、使っている所があれば断る**', async () => {
    await refused({ 'src/a.ts': 'export const aa = <T,>(x: T) => x, bb = 2;\n', 'src/b.ts': "import { bb } from './a.ts';\nconsole.log(bb);\n" },
      'src/a.ts', ', bb = 2', '', /bb: ほかのファイルでまだ使われています（src\/b\.ts:1/);
    await refused({ 'src/a.ts': "export const aa = /'/, bb = 2;\n", 'src/b.ts': "import { bb } from './a.ts';\nconsole.log(bb);\n" },
      'src/a.ts', ', bb = 2', '', /bb: ほかのファイルでまだ使われています（src\/b\.ts:1/);
    for (const conf of ['for PORT in range(3):\n    pass\n', 'if (PORT := 8080):\n    pass\n', 'with open("x") as PORT:\n    pass\n']) {
      await refused({ 'pkg/__init__.py': '', 'pkg/conf.py': conf, 'main.py': 'from pkg.conf import PORT\nprint(PORT)\n' },
        'pkg/conf.py', conf, '', /PORT: ほかのファイルでまだ使われています（main\.py:1/);
    }
  });

  test('並べた名前のうち、使われていないものだけを外すのは通す', async () => {
    const root = await workspace({
      'src/a.ts': 'export const { aa, bb } = obj;\nexport const cc = 1, dd = 2;\n', 'src/b.ts': "import { aa, cc } from './a.ts';\nconsole.log(aa, cc);\n",
      'conf.py': 'HOST, PORT = "localhost", 8080\n', 'main.py': 'from conf import PORT\n',
    });
    const edit = tool(janitor, 'edit_file');
    for (const [path, find, replace] of [
      ['src/a.ts', '{ aa, bb }', '{ aa }'], ['src/a.ts', 'cc = 1, dd = 2', 'cc = 1'], ['conf.py', 'HOST, PORT = "localhost", 8080', 'PORT = 8080'],
    ] as const) {
      const r = await edit.run({ path, find, replace }, ctxAt(root));
      assert.ok(!r.isError, `${find} → ${replace} を断った: ${r.content}`);
    }
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), 'export const { aa } = obj;\nexport const cc = 1;\n');
  });
});

describe('清掃員は、作業場の全部を探してから消す', () => {
  test('**build/ と . で始まるフォルダだけが使っている関数も、使われているとして消させない**', async () => {
    const root = await workspace({
      'src/a.ts': A_TS.replace('unused', 'release').concat('export function story(): number {\n  return 3;\n}\n'),
      'build/release.ts': "import { release } from '../src/a.ts';\n\nrelease();\n",
      '.storybook/preview.ts': "import { story } from '../src/a.ts';\n\nstory();\n",
    });
    const r1 = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: '\nexport function release(): number {\n  return 2;\n}\n', replace: '' }, ctxAt(root));
    assert.equal(r1.isError, true, r1.content);
    assert.match(r1.content, /build\/release\.ts:1/);
    const r2 = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: 'export function story(): number {\n  return 3;\n}\n', replace: '' }, ctxAt(root));
    assert.equal(r2.isError, true, r2.content);
    assert.match(r2.content, /\.storybook\/preview\.ts:1/);
  });

  test('作業場の一覧は、決め打ちで飛ばしていた所（build・dist・. で始まる所）も含み、.gitignore に書いた所と .git・node_modules は含まない', async () => {
    const { workspaceFiles } = await import('../src/agent/tools/fs.ts');
    const root = await workspace({
      'build/a.ts': '', 'dist/b.js': '', '.storybook/c.ts': '', '.eslintrc.cjs': '', 'out/d.ts': '', 'node_modules/x/e.js': '', '.git/f': '',
      '.gitignore': 'out/\n',
    });
    const listed = await workspaceFiles(root);
    assert.equal(listed.incomplete, undefined, listed.incomplete);
    assert.deepEqual(listed.files.sort(), ['.eslintrc.cjs', '.gitignore', '.storybook/c.ts', 'build/a.ts', 'dist/b.js']);
  });

  test('**作業場を全部は探せなかったら、使われていないと確かめられないので書かない**', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/big.ts': `// ${'x'.repeat(2_000_001)}\n` });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: '\nexport function unused(): number {\n  return 2;\n}\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /作業場を全部は探せなかった/);
    assert.match(r.content, /src\/big\.ts/);
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), A_TS);
  });
});

describe('清掃員の命令', () => {
  test('ファイルを書き換える命令は断り、試験や lint の確かめは走らせる', async () => {
    const run = tool(janitor, 'run_command');
    ran.length = 0;
    const root = await workspace({ 'a.ts': '' });
    for (const command of [
      "sed -i 's/x/y/' src/a.ts", 'rm src/a.ts', 'node -e "require(\'fs\').writeFileSync(\'a.ts\', \'\')"',
      'npx eslint --fix .', 'git checkout -- src/a.ts', 'echo x > src/a.ts', 'python -c "open(\'a\',\'w\')"',
    ]) {
      const r = await run.run({ command }, ctxAt(root));
      assert.equal(r.isError, true, `${command} を通した`);
      assert.match(r.content, /edit_file/);
    }
    assert.deepEqual(ran, [], `断ったはずの命令が走った: ${ran.join(' / ')}`);
    for (const command of ['npm test', 'node --test test/a.test.ts', 'npx eslint .', 'git diff', 'npx tsc --noEmit']) {
      const r = await run.run({ command }, ctxAt(root));
      assert.ok(!r.isError, `${command} を断った: ${r.content}`);
    }
    assert.equal(ran.length, 5);
  });

  test('書き換えの形の見分け（直に）', () => {
    assert.ok(commandRewrites('prettier --write src'));
    assert.ok(commandRewrites('git stash'));
    assert.equal(commandRewrites('npm run lint'), undefined);
    assert.equal(commandRewrites('git log --oneline -5'), undefined);
  });

  test('**抜け道だった形も断る**（殻の中の命令・find -delete・xargs rm・perl -pi・cmd /c・pwsh -c・自分で直すツール）', async () => {
    const run = tool(janitor, 'run_command');
    ran.length = 0;
    const root = await workspace({ 'src/a.ts': 'export const a = 1;\n' });
    for (const command of [
      "bash -c 'rm src/a.ts'", 'sh -c "rm src/a.ts"', "find src -name '*.ts' -delete", 'ls src | xargs rm',
      "perl -pi -e 's/a/b/' src/a.ts", 'cmd /c del src\\a.ts', 'pwsh -c Remove-Item src/a.ts',
      'autoflake --in-place --remove-all-unused-imports -r .', 'black .', 'ruff format .', 'npx prettier -w src',
      'find src -exec rm {} +', 'eslint --fi\\x .', 'F=--fix; eslint $F .', 'ruff check .', 'tsc',
      // 知らないツールは、書き換えるかどうか分からないので断る（並べた形だけを通す）
      'npx jscodeshift -t transform.js src', 'make clean', 'some-fixer src',
    ]) {
      const r = await run.run({ command }, ctxAt(root));
      assert.equal(r.isError, true, `${command} を通した`);
      assert.match(r.content, /edit_file/);
    }
    assert.deepEqual(ran, [], `断ったはずの命令が走った: ${ran.join(' / ')}`);
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), 'export const a = 1;\n');
  });

  test('**自分で書いた script を走らせる道も断る**（新しいファイルは守りを通るので、走らせる側で止める）', async () => {
    const root = await workspace({ 'src/a.ts': 'export const a = 1;\n' });
    ran.length = 0;
    const w = await tool(janitor, 'write_file').run({ path: 'x.mjs', content: "import { rmSync } from 'node:fs';\nrmSync('src/a.ts');\n" }, ctxAt(root));
    assert.ok(!w.isError, w.content);
    for (const command of ['node x.mjs', 'node --test x.mjs', 'python cleanup.py', 'pytest cleanup.py', './x.mjs', 'npx tsx x.mjs']) {
      const r = await tool(janitor, 'run_command').run({ command }, ctxAt(root));
      assert.equal(r.isError, true, `${command} を通した`);
    }
    assert.deepEqual(ran, []);
  });

  test('**捨てる先（/dev/null）への書き出しは、書き換えではないので通す**', async () => {
    const run = tool(janitor, 'run_command');
    ran.length = 0;
    const root = await workspace({});
    for (const command of ['npm test 2>/dev/null', 'npm test > /dev/null 2>&1', 'npm test 2>&1 | tail -20', 'ruff check --no-fix .', 'npx prettier --check src', 'pytest tests/']) {
      const r = await run.run({ command }, ctxAt(root));
      assert.ok(!r.isError, `${command} を断った: ${r.content}`);
    }
    assert.equal(ran.length, 6);
    assert.ok((await run.run({ command: 'npm test > src/a.ts' }, ctxAt(root))).isError, '書き出し先が /dev/null でないのに通した');
  });

  test('**package.json の命令は中身（pre・post も）を読み、書き換える形があれば断る**', async () => {
    const run = tool(janitor, 'run_command');
    ran.length = 0;
    const root = await workspace({
      'package.json': JSON.stringify({
        scripts: {
          test: 'node --test && npm run lint:strict', lint: 'eslint --fix .', 'lint:strict': 'eslint .', typecheck: 'tsc --noEmit',
          pretypecheck: 'rm -rf src/generated', check: 'node scripts/check.mjs', selftest: 'node scripts/self.mjs > coverage/out.txt',
        },
      }),
    });
    const lint = await run.run({ command: 'npm run lint' }, ctxAt(root));
    assert.equal(lint.isError, true, lint.content);
    assert.match(lint.content, /package\.json の lint（eslint --fix \.）/);
    const pre = await run.run({ command: 'npm run typecheck' }, ctxAt(root));
    assert.equal(pre.isError, true, pre.content);
    assert.match(pre.content, /pretypecheck/);
    for (const command of ['npm test', 'npm run check', 'npm run selftest']) {
      const r = await run.run({ command }, ctxAt(root));
      assert.ok(!r.isError, `${command} を断った: ${r.content}`);
    }
    assert.deepEqual(ran, ['npm test', 'npm run check', 'npm run selftest']);
    await writeFile(join(root, 'package.json'), '{ 壊れている');
    assert.ok((await run.run({ command: 'npm test' }, ctxAt(root))).isError, '中身を読めない package.json の命令を通した');
  });

  test('**試験の期待値（スナップショット）を書き直す選択肢は断る**（書き直すと、片付けの前と同じ結果かを確かめられない）', async () => {
    const run = tool(janitor, 'run_command');
    ran.length = 0;
    const root = await workspace({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run', 'test:unit': 'jest -u' } }) });
    for (const command of [
      'npx jest -u', 'npx jest --ci=false --updateSnapshot', 'npx vitest -u', 'npx vitest run --update', 'npm test -- -u',
      'npm test -- --updateSnapshot', 'node --test --test-update-snapshots', 'bun test --update-snapshots', 'npx jest -ou',
      'pytest --snapshot-update', 'pytest --force-regen', 'pytest --inline-snapshot=fix', 'deno test -A -- --update',
      'INSTA_UPDATE=always cargo test', 'UPDATE_EXPECT=1 cargo test', 'NODE_OPTIONS=--test-update-snapshots npm test',
      'go test ./... -update', 'cargo insta accept', 'npm run test:unit',
      // 名前の書き方を変えた -u（mri・yargs は `--u` と `-u=true` も u と読み、update に写す）
      'npx vitest --u', 'npx vitest run -u=true', 'npx jest --u', 'npx jest --u=true', 'npm test -- --u',
    ]) {
      const r = await run.run({ command }, ctxAt(root));
      assert.equal(r.isError, true, `${command} を通した`);
      assert.match(r.content, /期待値/, `${command} を断った理由が期待値ではない: ${r.content}`);
    }
    assert.deepEqual(ran, [], `断ったはずの命令が走った: ${ran.join(' / ')}`);
    // 書き直さない形と、ほかの意味の -u（diff の形・Python の出力）は通す
    for (const command of ['npx jest', 'npx jest --ci', 'npx vitest run', 'pytest --inline-snapshot=report', 'git diff -u', 'npm test']) {
      const r = await run.run({ command }, ctxAt(root));
      assert.ok(!r.isError, `${command} を断った: ${r.content}`);
    }
  });

  test('**package.json の命令の中身では、知らないツールの --fix と、命令を並べて走らせるツールの中身も見る**', async () => {
    const problem = async (scripts: Record<string, string>, command = 'npm run lint'): Promise<string | undefined> => {
      const root = await workspace({ 'package.json': JSON.stringify({ scripts }) });
      return commandProblem(command, root);
    };
    const fix = { 'lint:fix': 'eslint --fix .', 'lint:js': 'eslint .' };
    for (const [scripts, command] of [
      [{ lint: 'next lint --fix' }], [{ lint: 'oxlint --fix' }], [{ lint: 'tslint --fix -p .' }], [{ lint: 'markdownlint-cli2 --fix "**/*.md"' }],
      [{ lint: 'run-s lint:*', ...fix }], [{ lint: 'npm-run-all lint:*', ...fix }], [{ lint: 'run-p --print-label "lint:**"', ...fix }],
      [{ lint: 'run-s "lint:js -- --fix"', ...fix }], [{ lint: 'npm-run-all --npm-path ./bin/npm lint:js', ...fix }],
      [{ lint: 'concurrently "eslint --fix ." "tsc"' }], [{ lint: "concurrently 'npm:lint:*(!js)'", ...fix }],
      [{ lint: 'concurrently --teardown "rm -rf src" "tsc --noEmit"' }], [{ lint: 'concurrently -P "jest {@}" -- -u' }],
      [{ lint: 'pnpm run "/^lint:.*/"', ...fix }], [{ lint: 'turbo run lint' }],
      // ほかの所に書いた命令を走らせるツール（中身を読んでいない）
      [{ lint: 'yarn workspaces foreach -A run lint' }], [{ lint: 'yarn workspace web run lint' }], [{ lint: 'pnpm recursive run lint' }],
      [{ lint: 'npm run lint:js -ws', 'lint:js': 'eslint .' }], [{ lint: 'lint-staged' }], [{ lint: 'npx lint-staged' }],
      [{ lint: 'pre-commit run --all-files' }], [{ lint: 'make lint' }], [{ lint: 'gulp lint' }], [{ lint: 'tox -e lint' }],
      [{ test: 'eslint --fix .' }, 'node --run test'], [{ lint: 'node --run fix', fix: 'eslint --fix .' }],
    ] as Array<[Record<string, string>, string?]>) {
      assert.ok(await problem(scripts, command), `${JSON.stringify(scripts)} の ${command ?? 'npm run lint'} を通した`);
    }
    // 書き換えない中身なら通す
    const ok = { 'lint:js': 'eslint .', 'lint:ts': 'tsc --noEmit' };
    for (const scripts of [
      { lint: 'next lint' }, { lint: 'run-s lint:*', ...ok }, { lint: 'npm-run-all --parallel lint:js lint:ts', ...ok },
      { lint: 'concurrently "eslint ." "tsc --noEmit"' }, { lint: 'concurrently -n js,ts "npm:lint:*"', ...ok },
    ] as Array<Record<string, string>>) {
      assert.equal(await problem(scripts), undefined, `${JSON.stringify(scripts)} を断った`);
    }
    assert.equal(await problem({ test: 'eslint .' }, 'node --run test'), undefined, 'node --run test を断った');
    assert.match(await problem({ lint: 'run-s lint:*', ...fix }) ?? '', /lint:fix/, '断った命令の名前を言っていない');
  });
});

describe('宣言の拾い方', () => {
  test('関数・クラス・型・export した変数は広く、import と字下げのある変数は狭く拾う', () => {
    const d = declarations([
      "import a, { b as c, type D } from './x.ts';",
      'import {',
      '  e,',
      '  f as g,',
      "} from './y.ts';",
      "import * as ns from './z.ts';",
      "export { h, i as j } from './w.ts';",
      'export async function run(): Promise<void> {',
      '  const local = 1;',
      '}',
      'export class Box {',
      '  open(n: number): void {',
      "    describe('x', () => {",
      '  }',
      '}',
      'export type T = string;',
      'interface U { x: number }',
      'const top = 2;',
    ].join('\n'), 'm.ts');
    for (const n of ['a', 'c', 'D', 'e', 'g', 'ns', 'local']) assert.equal(d.get(n), 'local', n);
    for (const n of ['h', 'j', 'run', 'Box', 'open', 'T', 'U', 'top']) assert.equal(d.get(n), 'wide', n);
    assert.equal(d.has('describe'), false, '呼び出しを宣言として拾った');
    assert.equal(d.has('if'), false);
  });

  test('外へ出している名前', () => {
    const e = exportsOf("export function a() {}\nfunction b() {}\nexport { b as c };\nexport const d = 1;\n", 'm.ts');
    assert.deepEqual([...e].sort(), ['a', 'c', 'd']);
    assert.equal(exportsOf('def a():\n  pass\n', 'm.py').size, 0);
  });

  test('一つの文で並べた宣言と分割代入（行を越える形・型・初めの値の中の `,` も）', () => {
    const text = [
      'export const { aa, bb: renamed, cc = 1, dd: { ee }, ...ff } = obj;',
      'export const [first, , second = 2, [third], ...rest] = pair;',
      'export let m: Map<string, number> = new Map(), m2 = 3;',
      'export const fn: (a: number, b: string) => void = () => {}, fn2 = { x: [1, 2] };',
      "export const s1 = 'a,b', s2 = `x${[1, 2]}y`;",
      'export const multi =',
      '  1,',
      '  multi2 = 2;',
      'export const {',
      '  ml1,',
      '  ml2,',
      '} = source;',
      'export const asi = 1',
      'call(notA, notB)',
      'export const enum Color { Red }',
      'function f() {',
      '  const { inner1 } = x;',
      '  for (const z of list) {}',
      '}',
    ].join('\n');
    const names = ['aa', 'renamed', 'cc', 'ee', 'ff', 'first', 'second', 'third', 'rest', 'm', 'm2', 'fn', 'fn2', 's1', 's2', 'multi', 'multi2', 'ml1', 'ml2', 'asi'];
    const d = declarations(text, 'm.ts');
    for (const n of names) assert.equal(d.get(n), 'wide', n);
    assert.equal(d.get('inner1'), 'local');
    for (const n of ['bb', 'dd', 'notA', 'notB', 'string', 'number', 'enum', 'z', 'b']) assert.equal(d.has(n), false, `${n} を宣言として拾った`);
    const e = exportsOf(text, 'm.ts');
    for (const n of names) assert.ok(e.has(n), `${n} を外へ出している名前に数えていない`);
    assert.equal(e.has('inner1'), false);
  });

  test('Python の左辺を並べた代入（`HOST, PORT = …`・`a = b = 1`・括弧・行の続き）', () => {
    const d = declarations([
      'HOST, PORT = "localhost", 8080',
      'a = b = 1',
      '(x, [y, *z]) = 1, (2, 3, 4)',
      'n: dict[str, int] = {}',
      'obj.attr, w = 1, 2',
      'f = lambda q=1: q',
      'u1, \\',
      '  u2 = 1, 2',
      'v += 1',
      "s = 'k=v'",
      'def g(k=1):',
      '    local = 2',
    ].join('\n'), 'm.py');
    for (const n of ['HOST', 'PORT', 'a', 'b', 'x', 'y', 'z', 'n', 'w', 'f', 'u1', 'u2', 's', 'g']) assert.equal(d.get(n), 'wide', n);
    for (const n of ['obj', 'attr', 'q', 'k', 'local', 'v']) assert.equal(d.has(n), false, `${n} を宣言として拾った`);
  });

  test('値の中の総称のアロー関数（`<T,>`）と正規表現のリテラルの後ろに並べた名前も拾う。割り算と比較は取り違えない', () => {
    const text = [
      'export const aa = <T,>(x: T) => x, bb = 2;',
      "export const cc = /'/, dd = 2;",
      'export const ee = /[,)]/g, ff = 3;',
      'export const gg = <A, B extends Map<string, number>>(a: A, b: B) => a, hh = 4;',
      'export const ii = 10 / 2, jj = 5 / 1;',
      'export const kk = 1 < 2, ll = 3 > 1;',
    ].join('\n');
    const names = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg', 'hh', 'ii', 'jj', 'kk', 'll'];
    const d = declarations(text, 'm.ts');
    for (const n of names) assert.equal(d.get(n), 'wide', n);
    const e = exportsOf(text, 'm.ts');
    for (const n of names) assert.ok(e.has(n), `${n} を外へ出している名前に数えていない`);
    for (const n of ['T', 'x', 'A', 'B', 'a', 'b', 'g']) assert.equal(d.has(n), false, `${n} を宣言として拾った`);
  });

  test('Python の `=` を使わない名前（`for X in`・`with … as X`・代入式 `X := …`）もモジュールの名前に数える', () => {
    const d = declarations([
      'for PORT in range(3):',
      '    pass',
      'for (KEY, VAL) in pairs: pass',
      'if (LIMIT := 8080):',
      '    pass',
      'with open("x") as FH, open("y") as (G1, G2):',
      '    pass',
      'format = 1',
      'def f():',
      '    for inner in x: pass',
      '    with a as inner2: pass',
      '    if (inner3 := 1): pass',
    ].join('\n'), 'm.py');
    for (const n of ['PORT', 'KEY', 'VAL', 'LIMIT', 'FH', 'G1', 'G2', 'format']) assert.equal(d.get(n), 'wide', n);
    for (const n of ['inner', 'inner2', 'inner3', 'range', 'open', 'pairs']) assert.equal(d.has(n), false, `${n} を宣言として拾った`);
  });

  test('Python の if・try の中の代入はモジュールの名前、class の中の代入は属性、def の中の代入は拾わない', () => {
    const d = declarations([
      'import sys',
      'if sys.platform == "win32":',
      '    DEFAULT_PATH = "C:\\\\"',
      'else:',
      '    DEFAULT_PATH, SEP = "/", "/"',
      'try:',
      '\tTIMEOUT = int(env)',
      'except ValueError:',
      '\tTIMEOUT = 30',
      'if DEBUG: LEVEL = 1',
      'else: LEVEL2 = 2',
      'import os; HOST2 = "h"; PORT2 = 1',
      'class Conf:',
      '    RETRIES = 3',
      '    def run(self, opt=1):',
      '        local_x = 1',
      '        if local_x:',
      '            local_y = 2',
      '    LIMIT: int = 5',
      'def f():',
      '    inner = 1',
      '    class Inner:',
      '        ATTR = 1',
      'HELP = """',
      '    in_doc = 2',
      '"""',
      'AFTER = (1,',
      '    2)',
    ].join('\n'), 'm.py');
    for (const n of ['DEFAULT_PATH', 'SEP', 'TIMEOUT', 'LEVEL', 'LEVEL2', 'HOST2', 'PORT2', 'RETRIES', 'LIMIT', 'HELP', 'AFTER']) assert.equal(d.get(n), 'wide', n);
    for (const n of ['local_x', 'local_y', 'inner', 'ATTR', 'in_doc', 'opt', 'else', 'if', 'DEBUG']) assert.equal(d.has(n), false, `${n} を宣言として拾った`);
  });
});

describe('清掃員の守りは、ツールが最初に呼ばれたときに読み込む', () => {
  test('守りを読み込めないときは、ツールを走らせない（守りの無いまま通さない）。次に呼ばれたら、読み込みからやり直す', async () => {
    const calls: string[] = [];
    let loads = 0;
    const guarded = guardOnFirstRun(fakeTool('run_command', calls), () => { loads += 1; return Promise.reject(new Error('読めない')); });
    const ctx = ctxAt(await workspace({}));
    const first = await guarded.run({ command: 'rm -rf src' }, ctx);
    assert.equal(first.isError, true, '守りを読み込めないのに、走らせた');
    assert.match(first.content, /守りを読み込めない/);
    await guarded.run({ command: 'rm -rf src' }, ctx);
    assert.deepEqual(calls, [], '中のツールが呼ばれている');
    assert.equal(loads, 2, '読み込みをやり直していない');
  });

  test('読み込んだ守りは、ツールごとに 1 回だけ包み、そのあとの呼び出しでも効く', async () => {
    const calls: string[] = [];
    let wraps = 0;
    const { guardRemovals } = await import('../src/agent/cleanup.ts');
    const guarded = guardOnFirstRun(fakeTool('run_command', calls), () => Promise.resolve({ guardRemovals: (t: Tool) => { wraps += 1; return guardRemovals(t); } }));
    const ctx = ctxAt(await workspace({ 'package.json': '{}' }));
    for (let i = 0; i < 2; i += 1) {
      const refused = await guarded.run({ command: 'rm -rf src' }, ctx);
      assert.equal(refused.isError, true, `${i + 1} 回目の rm を通した`);
    }
    assert.deepEqual(calls, []);
    assert.equal(wraps, 1, '呼ばれるたびに包み直している');
  });
});
