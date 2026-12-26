/**
 * 作業場にしか無いもの（`.github/`・`.githooks/`・`.gitattributes`・`.claude/`・`installer/`・`package-lock.json`）を開く試験は、bundle の中では飛ばす。
 *
 * bundle には CI の設定もフックも setup.exe の台本も入れない。そこを開く試験を飛ばさずに置くと、bundle の中で
 * `ENOENT` で落ちる（何も壊れていないのに赤い）。二日続けて同じ形を作った（`test/hooks.test.ts`
 * 2026-09-24、`test/docs-only-push.test.ts` 2026-09-25。どちらも `check:bundle` で見つけた）。
 * 注意書きでは防げなかったので、試験の側で見る。
 *
 * 見るのは、開く試験（か、それを囲む describe）の 2 つ目の引数が、飛ばす手（`sourceOnly` / `inBundle` の形）であること。
 * 前はファイルのどこかに `skip:` の字が在れば通していたので、禁じるフラグの一覧に `'skip:'` と書いた
 * `*-checks` の試験を見落とし、16 件が bundle の中で落ちた（帳簿の B-048）。読み方は `test/source-only.ts`。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SOURCE_ONLY, TestSource } from './source-only.ts';
import { PAYLOAD } from '../scripts/bundle.mjs';

const here = import.meta.dirname;

test('作業場にしか無いものを開く試験は、bundle の中で飛ばす手を持つ', async () => {
  const bad: string[] = [];
  for (const f of (await readdir(here)).filter((n) => n.endsWith('.test.ts')).sort()) {
    const lines = new TestSource(await readFile(join(here, f), 'utf8')).unguarded();
    bad.push(...lines.map((n) => `${f}:${n}`));
  }
  assert.deepEqual(bad, [], `作業場にしか無いものを開くのに、bundle の中で飛ばす手が無い: ${bad.join(', ')}`);
});

test('作業場にしか無いものは、配る形（PAYLOAD）に入れない（入れると、飛ばす側と食い違う）', () => {
  assert.deepEqual(SOURCE_ONLY.filter((n) => PAYLOAD.some((p: string) => p.split('/')[0] === n)), []);
});

/** 見落とした形と、止めてはいけない形。1 行目の行の番号が 1。 */
const ROOT = "const root = join(import.meta.dirname, '..');\n";
const HAND = "const inBundle = existsSync(join(root, '..', '.portable'));\nconst sourceOnly = inBundle ? { skip: 'x' } : {};\n";
const unguarded = (text: string) => new TestSource(text).unguarded();

test('飛ばす手の無い形を、どれも挙げる', () => {
  const cases: [string, number[]][] = [
    // `skip:` の字は在るが、飛ばす手ではない（B-048 の形）
    [`${ROOT}test('a', () => { for (const f of ['skip:']) f; });\ntest('b', () => { read(join(root, '.github', 'x')); });\n`, [3]],
    // 手は在るが、この試験に付けていない
    [`${ROOT}${HAND}test('a', sourceOnly, () => {});\ntest('b', () => { read(join(root, 'installer', 'x')); });\n`, [5]],
    // at('installer/…')・installRoot()・`here, '..'` の形
    [`${ROOT}const at = (rel: string) => join(root, rel);\ntest('a', () => { read(at('installer/x')); });\n`, [3]],
    ["test('a', () => { read(join(installRoot(), '.githooks', 'x')); });\n", [1]],
    ["const here = import.meta.dirname;\ntest('a', () => { read(join(here, '..', '.github', 'x')); });\n", [2]],
    // 関数と、名前を付けた道を通して開く
    [`${ROOT}const nsi = () => read(join(root, 'installer/x'));\nconst dir = join(root, 'installer');\ntest('a', () => { nsi(); });\ntest('b', () => { read(dir); });\n`, [4, 5]],
    // describe の中身ですぐ開く・ファイルの直下で開く
    [`${ROOT}describe('a', () => {\n  const ci = read(join(root, '.github', 'x'));\n});\nconst top = read(join(root, '.github', 'x'));\n`, [2, 5]],
    // いつも飛ばすのは、bundle の中で飛ばす手ではない
    [`${ROOT}test('a', { skip: 'あとで' }, () => { read(join(root, '.github', 'x')); });\n`, [2]],
  ];
  for (const [text, want] of cases) assert.deepEqual(unguarded(text), want, text);
});

test('飛ばす手の在る形・一時フォルダ・文字列の中・在るかを見るだけの形は、挙げない（対）', () => {
  for (const text of [
    `${ROOT}${HAND}test('a', sourceOnly, () => { read(join(root, '.github', 'x')); });\n`,
    `${ROOT}${HAND}describe('a', sourceOnly, () => { test('b', () => { read(join(root, '.github', 'x')); }); });\n`,
    `${ROOT}${HAND}const nsi = () => read(join(root, 'installer/x'));\ntest('a', sourceOnly, () => { nsi(); });\n`,
    `${ROOT}test('a', async () => { const root = await tempDir('x'); write(join(root, '.github', 'x')); });\n`,
    `${ROOT}test('a', () => { run("read(join(root, '.github', 'x'))"); /* join(root, 'installer') */ });\n`,
    `${ROOT}const has = existsSync(join(root, '.github'));\n`,
  ]) assert.deepEqual(unguarded(text), [], text);
});
