/**
 * 文書だけの push を、そのまま出さないところ。
 *
 * ci.yml の `paths-ignore` は効かない。GitHub は `pull_request` の path 判定を
 * PR 全体の差分（head と base）で行うので、PR に一度でもコードが入っていれば、
 * そのあと文書だけを押しても当たらない。この repo は push では回さないため、
 * **開いている PR への文書だけの push は毎回 1 回ぶん枠を食う**。
 * docs/HANDOFF.md の 1 ファイルだけのコミットで run が立った（2026-09-22 JST）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { docsOnlyPush, SKIP_MARK, skippedCodePush } from '../scripts/docs-only-push.mjs';

/**
 * ci.yml は作業場にしか無い（bundle には入れない）。bundle の中では、ci.yml を読む試験を飛ばす。
 * 在るかで決めない（消したとき黙って飛ぶ）。bundle であること（一つ上に `.portable`）か、
 * git の clone でないことで決める（`test/pushed-tree.test.ts` と同じ）。
 */
const inBundle = existsSync(join(import.meta.dirname, '..', '..', '.portable'))
  || !existsSync(join(import.meta.dirname, '..', '.git'));
const sourceOnly = inBundle ? { skip: 'ci.yml は作業場にしか無いので、bundle では確かめられません' } : {};

describe('文書だけの push', () => {
  test('文書だけなら止める。通り道も言う', () => {
    const why = docsOnlyPush({ files: ['docs/HANDOFF.md'], message: '引き継ぎに書く' });
    assert.ok(why, '止めていない');
    assert.match(why, /1 ファイル/);
    assert.match(why, /まとめる/, `次の push にまとめる道を言っていない: ${why}`);
    assert.match(why, /\[skip ci\]/, `もう一つの道を言っていない: ${why}`);
  });

  test('コードが一つでも混ざっていれば、止めない', () => {
    // ここで止めると、コードの直しが確かめられずに出ることになる。
    assert.equal(
      docsOnlyPush({ files: ['docs/HANDOFF.md', 'src/core/home.ts'], message: '直す' }),
      undefined,
    );
  });

  test('題に [skip ci] が付いていれば、止めない（自分で言っている）', () => {
    assert.equal(
      docsOnlyPush({ files: ['docs/HANDOFF.md'], message: `引き継ぎに書く ${SKIP_MARK}` }),
      undefined,
    );
    // 本文に書いてあっても効く（GitHub は題も本文も見る）。
    assert.equal(
      docsOnlyPush({ files: ['README.md'], message: `直す\n\n${SKIP_MARK}` }),
      undefined,
    );
  });

  test('GitHub の文書に在る綴りの合図なら、どれでも止めない。似ているだけの文字は合図と読まない', () => {
    const at = (message: string) => docsOnlyPush({ files: ['docs/HANDOFF.md'], message });
    for (const mark of ['[skip ci]', '[ci skip]', '[no ci]', '[skip actions]', '[actions skip]']) {
      assert.equal(at(`引き継ぎ ${mark}`), undefined, `CI は起きないのに止めた: ${mark}`);
      assert.equal(at(`引き継ぎ\n\n本文 ${mark}`), undefined, `本文に在る合図を読んでいない: ${mark}`);
    }
    for (const near of ['skip ci', '[skip-ci]']) assert.ok(at(`引き継ぎ ${near}`), `合図でないのに通した: ${near}`);
  });

  test('**GitHub が飛ばすと言い切れない綴りは、通す側では合図と読まない**（文書に無い大文字、skip-checks の行）', () => {
    // 通して外れると、文書だけの push で CI が起きる。止めて外れても、綴りを直せば済む
    const at = (message: string) => docsOnlyPush({ files: ['docs/HANDOFF.md'], message });
    for (const unsure of ['引き継ぎ [SKIP CI]', '引き継ぎ [Skip Ci]', '引き継ぎ\n\n\nskip-checks: true']) {
      assert.ok(at(unsure), `言い切れない綴りで通した: ${JSON.stringify(unsure)}`);
    }
  });

  test('ci.yml が挙げている並びを、全部わかる', sourceOnly, async () => {
    /*
     * **ci.yml そのものを読む。**並びを手で写していたので、ci.yml に足しても
     * ここは古いまま通った（片方だけ直すと食い違う、と注釈にだけ書いてあった）。
     * glob ごとに見本の道を作り、文書として見ているかを確かめる。
     */
    const raw = (await readFile(join(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8'))
      .replace(/\r\n/g, '\n');
    const list = /paths-ignore:\s*\[([^\]]*)\]/.exec(raw)?.[1];
    assert.ok(list, 'ci.yml の paths-ignore が読めない');
    const globs = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    assert.ok(globs.length >= 5, `並びが短すぎる: ${globs.join(', ')}`);
    for (const glob of globs) {
      const sample = glob.replace(/\*\*/g, 'a/b').replace(/\*/g, 'x');
      assert.ok(docsOnlyPush({ files: [sample], message: '直す' }), `${glob}（${sample}）を文書として見ていない`);
    }
  });

  test('`.claude/` の下は文書と同じ扱い。製品のコードは違う（対）', () => {
    assert.ok(docsOnlyPush({ files: ['.claude/hooks/lessons.sh'], message: '直す' }));
    assert.equal(docsOnlyPush({ files: ['.claude/hooks/lessons.sh', 'src/a.ts'], message: '直す' }), undefined);
    assert.equal(docsOnlyPush({ files: ['claude/x.ts'], message: '直す' }), undefined);
  });

  test('何も変わっていない push では、何も言わない', () => {
    assert.equal(docsOnlyPush({ files: [], message: '直す' }), undefined);
    assert.equal(docsOnlyPush({ files: [''], message: '直す' }), undefined);
  });
});

/** コードのコミットの後ろに合図の付いた報告のコミットを積んで押し、チェックが 0 件のままコードが PR に載った。 */
describe('CI を飛ばす合図の付いた先頭で、コードを押す', () => {
  const both = ['docs/HANDOFF.md', 'src/core/home.ts'];

  test('コードが一つでも在り、合図がメッセージのどこかに在れば止める。何が起きるかと通り道を言う', () => {
    for (const message of ['報告 [skip ci]', '報告 [ci skip]', '報告 [SKIP CI]', '報告\n\n[skip ci]', '報告 [no ci]',
      '報告 [skip actions]', '報告 [actions skip]', '報告 [Skip Actions]',
      // 止める側は、飛ばすかもしれない物を全部読む。skip-checks は、空行が足りなくても、空白の有無が違っても読む
      '報告\n\n\nskip-checks: true', '報告\n\n\nskip-checks:true', '報告\n\nSkip-Checks: true\n']) {
      const why = skippedCodePush({ files: both, message });
      assert.ok(why, `止めていない: ${message}`);
      assert.match(why, /CI が起きず/, `何が起きるかを言っていない: ${why}`);
      assert.match(why, /src\/core\/home\.ts/, `どのコードかを言っていない: ${why}`);
      assert.match(why, /合図を外す/, `通り道を言っていない: ${why}`);
      assert.match(why, /コードのコミットを最後に/, `もう一つの通り道を言っていない: ${why}`);
    }
  });

  test('文書だけ・合図なし・差分が空・似ているだけの文字なら、止めない', () => {
    const rows: [string[], string][] = [
      [['docs/HANDOFF.md'], '報告 [skip ci]'],
      [both, '直す'],
      [[], '載せ直した [skip ci]'],
      [both, 'skip ci を書かない'],
      [both, '直す [skip-ci]'],
      [both, '直す\n\nskip-checks: false'],
      [both, 'skip-checks: true と書くと飛ぶ、という説明'],
    ];
    for (const [files, message] of rows) {
      assert.equal(skippedCodePush({ files, message }), undefined, `止めた: ${files.join(' ')} / ${message}`);
    }
  });
});
