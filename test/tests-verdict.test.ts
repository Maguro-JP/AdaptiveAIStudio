/**
 * selftest のテストの行の合否。`# fail 0` だけで決めていたので、時間切れで打ち切られた試験や、走らせ役が 1 で終えた回を「通った」と言っていた。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { testsPassed } from '../src/cli/tests-verdict.ts';

describe('テストの合否', () => {
  test('打ち切られた試験があれば、fail 0 でも通ったと言わない', () => {
    // node:test は timeout を超えた試験を fail ではなく cancelled に数え、終了コードは 1
    assert.equal(testsPassed('# pass 10\n# fail 0\n# cancelled 1\n', 1), false);
  });
  test('走らせ役が 1 で終えたら、fail 0 でも通ったと言わない', () => {
    assert.equal(testsPassed('# pass 10\n# fail 0\n# cancelled 0\n', 1), false);
  });
  test('起こせなかった（終了コードが無い）なら通ったと言わない', () => {
    assert.equal(testsPassed('spawn EPERM', null), false);
  });
  test('全部通って 0 で終えたら通った（対）', () => {
    assert.equal(testsPassed('# pass 10\n# fail 0\n# cancelled 0\n', 0), true);
  });
});

describe('走らせ役の本物の出力', () => {
  /*
   * node の試験の既定の出し方は、版で変わる（22 は `# fail 0`、24 は `ℹ fail 0`）。配る形に同梱する Node は 24 で、
   * 走らせ役が出し方を決めていなかった間は、全部通った回を、selftest が「失敗あり」と読んでいた（帳簿の B-100）。
   * 作った文字列ではなく、この Node で走らせ役を起こした出力を、読む側に渡して見る。
   */
  test('走らせ役（scripts/run-tests.mjs）が通った回を、この Node の版でも、通ったと読めて、件数も読める', { timeout: 120_000 }, () => {
    const root = join(import.meta.dirname, '..');
    // 親の試験の合図（NODE_TEST_CONTEXT）は継がない。継ぐと、子は親へ報告する形になり、自分の出力を出さない
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [join(root, 'scripts', 'run-tests.mjs'), 'node-flags.test.ts'], { cwd: root, env, encoding: 'utf8' });
    const text = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 0, text.slice(-1500));
    assert.equal(testsPassed(text, r.status), true, text.slice(-1500));
    // selftest が件数を読む行（`src/cli/selftest.ts`）
    assert.match(text, /^# pass [1-9]\d*$/m, text.slice(-1500));
  });
});
