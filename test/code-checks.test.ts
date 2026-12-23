/**
 * コードを書く力の物差し（scripts/check-code.mjs）は足すだけ（CLAUDE.md「ユーザーの決めたこと」）。
 * 一度載せた id（checks/code.ids）が消えた・skip にした・絞る口が出来た、を止める。
 * 判定そのものも動かして見る: 手本（solution）を置けば通り、課題の前の形のままなら落ちる。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型の無い .mjs
import { judgeCode, prepare, putFiles, readChecks, summary, table, groupCounts, ANSWER_FILE, JUDGE_FILE } from '../scripts/code-judge.mjs';

interface Check { id: string; group: string; ask: string; setup?: { file: string; content: string }[]; judge: string; solution: { file: string; content: string }[] }

const root = join(import.meta.dirname, '..');
const text = readFileSync(join(root, 'checks', 'code.json'), 'utf8');
const list = readChecks(text) as Check[];
const ids = readFileSync(join(root, 'checks', 'code.ids'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const src = readFileSync(join(root, 'scripts', 'check-code.mjs'), 'utf8');

/**
 * ci.yml は bundle に入らない（作業場にしか無い）。在るかで決めず、bundle であること（一つ上に `.portable`）か、
 * git の clone でないことで決める（在るかで決めると、消したとき黙って飛ぶ）。
 */
const inBundle = existsSync(join(root, '..', '.portable')) || !existsSync(join(root, '.git'));
const sourceOnly = inBundle ? { skip: 'ci.yml は作業場にしか無いので、bundle では確かめられません' } : {};

describe('物差しは足すだけ', () => {
  test('一度載せた id は、全部いまの一覧にある', () => {
    const now = new Set(list.map((c) => c.id));
    assert.deepEqual(ids.filter((id) => !now.has(id)), []);
  });
  test('一覧の id は全部 checks/code.ids に記録してあり、重なりが無い', () => {
    assert.deepEqual(list.map((c) => c.id).filter((id) => !ids.includes(id)), []);
    assert.equal(new Set(list.map((c) => c.id)).size, list.length);
  });
  test('課題は 8 個以上ある', () => {
    assert.ok(list.length >= 8, `${list.length} 個`);
  });
  test('skip・無効の項目が無い', () => {
    for (const c of list) {
      for (const k of ['skip', 'disabled', 'enabled', 'only', 'todo']) assert.equal(k in c, false, `${c.id} に ${k} がある`);
    }
  });
  test('check-code に絞る・飛ばす口が無い', () => {
    for (const flag of ['--only', '--skip', '--exclude', 'skip:', 'todo:']) assert.equal(src.includes(flag), false, flag);
  });
  test('check-code は一覧の全部を回し、判定は code-judge に任せる', () => {
    assert.match(src, /checks\.map\(\(c\) => \(\{ c, run: i \+ 1 \}\)\)/);
    assert.match(src, /for \(const \{ c, run \} of todo\)/);
    assert.match(src, /judgeCode\(dir, c\)/);
  });
});

describe('判定（動かした結果で見る）', () => {
  const fresh = (): Promise<string> => tempDir('aas-code-judge-');

  for (const c of list) {
    test(`${c.id}: 課題の前の形は落ち、手本を置くと通る`, async () => {
      const dir = join(await fresh(), 'w');
      prepare(dir, c);
      const before = judgeCode(dir, c);
      assert.equal(before.ok, false, `何もしていないのに通りました: ${before.why}`);
      assert.ok(before.why.length > 0);
      putFiles(dir, c.solution);
      const after = judgeCode(dir, c);
      assert.equal(after.ok, true, after.why);
      // 同じ答えなら、もう一度動かしても同じ（判定が作業場を汚さない）
      assert.equal(judgeCode(dir, c).ok, true);
      assert.equal(existsSync(join(dir, JUDGE_FILE)), false, '判定のファイルが残っています');
    });
  }

  test('課題の前に置くファイルに、判定と手本が入っていない', async () => {
    for (const c of list) {
      const dir = join(await fresh(), 'w');
      prepare(dir, c);
      assert.equal(existsSync(join(dir, JUDGE_FILE)), false);
      for (const s of c.solution) {
        const before = (c.setup ?? []).find((f) => f.file === s.file);
        assert.notEqual(before?.content, s.content, `${c.id}: ${s.file} が最初から手本と同じです`);
      }
    }
  });
  test('頼みの文に、判定の中身（assert）を書いていない', () => {
    for (const c of list) assert.equal(/assert\./.test(c.ask), false, c.id);
  });
  test('構文の壊れたコードは落とし、理由を 1 行で言う', async () => {
    const c = list.find((x) => x.id === 'code-write-slug')!;
    const dir = join(await fresh(), 'w');
    prepare(dir, c);
    writeFileSync(join(dir, 'slug.js'), 'function slugify(text) { return text.\n');
    const got = judgeCode(dir, c);
    assert.equal(got.ok, false);
    assert.match(got.why, /判定が落ちました: SyntaxError/);
    assert.equal(got.why.includes('\n'), false);
  });
  test('答えが違うときは、何が違ったか（assert の文）を言う。場所の行（node:assert:…）を理由にしない', async () => {
    const c = list.find((x) => x.id === 'code-fix-median')!;
    const dir = join(await fresh(), 'w');
    prepare(dir, c);
    const got = judgeCode(dir, c);
    assert.equal(got.ok, false);
    assert.match(got.why, /判定が落ちました: AssertionError/);
    assert.equal(/node:assert:\d+$/.test(got.why), false, got.why);
  });
  test('終わらないコードは、待たずに落とす', async () => {
    const dir = join(await fresh(), 'w');
    const c = { id: 'x', ask: 'x', setup: [{ file: 'loop.js', content: 'for (;;) {}\n' }], judge: "require('./loop.js');\n" };
    prepare(dir, c);
    const t0 = Date.now();
    const got = judgeCode(dir, c);
    assert.equal(got.ok, false);
    assert.match(got.why, /終わりませんでした/);
    assert.ok(Date.now() - t0 < 40_000);
  });
  test('数字の 1 行', () => {
    assert.equal(summary([{ ok: true }, { ok: false }, { ok: true }], 10), '== 結果: 2/10');
  });
  test('何回か回したときの表: 課題ごとに、通った回数 / 回すと決めた回数', () => {
    const rs = [{ id: 'a', ok: true }, { id: 'b', ok: false }, { id: 'a', ok: true }, { id: 'b', ok: true }, { id: 'a', ok: false }];
    assert.deepEqual(table(rs, ['a', 'b', 'c'], 3), ['== 表 a: 2/3', '== 表 b: 1/3', '== 表 c: 0/3']);
  });
  test('モデルを指名して回す口（--model-file）と、回数（--runs）が在る。モデルは 1 つだけを置いたフォルダで起こす', () => {
    assert.match(src, /opt\('--model-file'\) \?\? \(process\.env\.AAS_CODE_MODEL_FILE/);
    assert.match(src, /AAS_MODELS_DIR: modelsDir/);
    assert.match(src, /opt\('--runs'\)/);
    assert.match(src, /summary\(results, checks\.length \* runs\)/);
  });
  test('形の違う一覧は読まない', () => {
    assert.throws(() => readChecks(JSON.stringify({ checks: [{ id: 'a', ask: 'b' }] })), /課題の形/);
    assert.throws(() => readChecks(JSON.stringify({ checks: [{ id: 'a', ask: 'b', judge: 'c' }] })), /課題の組/);
    assert.equal(readChecks(JSON.stringify({ checks: [{ id: 'a', ask: 'b', judge: 'c' }] }), 'narrow')[0].group, 'narrow');
  });
});

describe('2 組（狭く切った 1 つの仕事・何手も続く作業）', () => {
  test('どの課題も、narrow か multi のどちらかに入っている。どちらの組にも 4 個以上ある', () => {
    for (const c of list) assert.ok(c.group === 'narrow' || c.group === 'multi', c.id);
    assert.ok(list.filter((c) => c.group === 'narrow').length >= 4);
    assert.ok(list.filter((c) => c.group === 'multi').length >= 4);
  });
  test('multi の課題は、前に置くファイルが在る（読む → 直す の作業）。2 つ以上のファイルにまたがるものが 3 個以上ある', () => {
    const multi = list.filter((c) => c.group === 'multi');
    for (const c of multi) assert.ok((c.setup ?? []).length >= 1, c.id);
    assert.ok(multi.filter((c) => (c.setup ?? []).length >= 2).length >= 3);
  });
  test('組ごとの通った数: 分母は、その組の課題の数 × 回すと決めた回数', () => {
    const checks = [{ id: 'a', group: 'narrow' }, { id: 'b', group: 'narrow' }, { id: 'c', group: 'multi' }];
    const rs = [{ id: 'a', ok: true }, { id: 'b', ok: false }, { id: 'c', ok: true }, { id: 'a', ok: true }];
    assert.deepEqual(groupCounts(rs, checks, 2), { narrow: { passed: 2, total: 4 }, multi: { passed: 1, total: 2 } });
  });
  test('check-code は、答えを作業場に置いてから判定し、組ごとの数と段を出す', () => {
    assert.match(src, /writeFileSync\(join\(dir, ANSWER_FILE\)/);
    assert.ok(src.indexOf('writeFileSync(join(dir, ANSWER_FILE)') < src.indexOf('judgeCode(dir, c)'));
    assert.match(src, /== 組 narrow/);
    assert.match(src, /== 組 multi/);
    assert.match(src, /== 段: \$\{CODING_TIER_LABEL\[tierOf\(counts\.narrow, counts\.multi\)\]\}/);
    assert.equal(ANSWER_FILE, 'aas-answer.txt');
  });
  test('答えの文を見る課題: 形の崩れた答え（囲み・余分な言葉）は落とす', async () => {
    const put = async (id: string, answer: string) => {
      const c = list.find((x) => x.id === id)!;
      const dir = join(await tempDir('aas-code-answer-'), 'w');
      prepare(dir, c);
      writeFileSync(join(dir, ANSWER_FILE), answer);
      return judgeCode(dir, c).ok;
    };
    assert.equal(await put('say-json', '{"name":"Aoi","age":31,"tags":["a","b"]}'), true);
    assert.equal(await put('say-json', '```json\n{"name":"Aoi","age":31,"tags":["a","b"]}\n```'), false);
    assert.equal(await put('say-json', 'こちらです: {"name":"Aoi","age":31,"tags":["a","b"]}'), false);
    assert.equal(await put('say-classify', ' Bug。'), true);
    assert.equal(await put('say-classify', 'これは bug です'), false);
    assert.equal(await put('say-summary', '小太郎は毎朝起きて鳩を追いかけます。そのあと眠ります。'), false);
  });
});

describe('CI', sourceOnly, () => {
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  test('CI の code が check-code を、setup.exe で入れた形で回す', () => {
    assert.match(ci, /^ {6}code:\n/m, '入力 code が無い');
    const job = /^ {2}code:\n([\s\S]*?)(?=^ {2}\S)/m.exec(ci)?.[1] ?? '';
    assert.match(job, /if: inputs\.code/);
    assert.match(job, /needs: user-setup/);
    assert.match(job, /runs-on: windows-latest/);
    assert.match(job, /AdaptiveAIStudio-Setup\.exe/);
    assert.match(job, /scripts\/check-code\.mjs --start "wscript\.exe/);
  });
  test('CI でモデルを指名して回せる（入力 code_model）。指名したときだけ取ってきて、そのモデル 1 つで回す。回数（code_runs）も渡す', () => {
    assert.match(ci, /^ {6}code_model:\n(?: {8}.*\n)*? {8}options: \[default, Qwen3-0\.6B, Qwen3\.5-2B, Qwen3\.5-4B, Qwen3\.5-9B\]/m);
    const job = /^ {2}code:\n([\s\S]*?)(?=^ {2}\S)/m.exec(ci)?.[1] ?? '';
    assert.match(job, /if: inputs\.code_model != 'default'/);
    assert.match(job, /AAS_CODE_MODEL_FILE=/);
    assert.match(job, /huggingface\.co\/unsloth\/\$name-GGUF\/resolve\/main\/\$name-Q4_K_M\.gguf/);
    assert.match(job, /--runs \$\{\{ inputs\.code_runs \|\| '1' \}\}/);
  });
  test('code を選んだときは、ほかのジョブを回さず、setup.exe は組む', () => {
    assert.match(ci, /inputs\.user \|\| inputs\.work \|\| inputs\.code/);
    const guards = [...ci.matchAll(/!inputs\.real && !inputs\.user[^\n)]*/g)].map((m) => m[0]);
    assert.ok(guards.length >= 3);
    for (const g of guards) assert.ok(g.includes('!inputs.code'), g);
  });
  test('ジョブの env で runner の文脈を使わない（使うとワークフロー全体が起こせなくなる）', () => {
    const bad = [...ci.matchAll(/^ {4}env:\n((?: {6}\S.*\n)+)/gm)].flatMap((m) => m[1]!.split('\n').filter((l) => /\$\{\{\s*runner\./.test(l)));
    assert.deepEqual(bad, []);
  });
});
