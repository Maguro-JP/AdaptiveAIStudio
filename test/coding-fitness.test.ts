/**
 * そのモデルで、コードの作業がまともに通るか（src/runtime/coding-fitness.ts、docs/CODING.md）。
 * 測った数字だけを根拠にする。数字の無いモデルには「測っていない」と出す。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CODING_FITNESS_LABEL, MEASURED, codingFitness, fitnessState, type CodingMeasure } from '../src/runtime/coding-fitness.ts';

const root = join(import.meta.dirname, '..');
const SAMPLE: CodingMeasure[] = [
  { match: /small-1b/, passed: 0, total: 30 },
  { match: /mid-4b/, passed: 21, total: 30 },
  { match: /big-9b/, passed: 30, total: 30 },
];

describe('線の決め方', () => {
  test('全部の回で全部の課題が通ったときだけ「まともに通る」。1 回でも落ちれば「崩れることがある」。1 回も通らなければ「通らない」', () => {
    assert.equal(fitnessState(30, 30), 'steady');
    assert.equal(fitnessState(29, 30), 'shaky');
    assert.equal(fitnessState(1, 30), 'shaky');
    assert.equal(fitnessState(0, 30), 'fails');
    assert.equal(fitnessState(0, 0), 'unmeasured');
  });

  test('名前（ファイルの名前でも一覧の id でも）から引き、数字を添えて 1 行にする', () => {
    assert.deepEqual(codingFitness('Big-9B-Q4_K_M.gguf', SAMPLE), { state: 'steady', passed: 30, total: 30, line: 'コードの作業: まともに通る（30 回中 30 回）' });
    assert.equal(codingFitness('mid-4b', SAMPLE).line, 'コードの作業: 崩れることがある（30 回中 21 回）');
    assert.equal(codingFitness('small-1b.gguf', SAMPLE).line, 'コードの作業: 通らない（30 回中 0 回）');
  });

  test('**数字の無いモデルは「測っていない」**（大きさや名前から通ると言わない）', () => {
    assert.deepEqual(codingFitness('huge-70b.gguf', SAMPLE), { state: 'unmeasured', line: 'コードの作業: 測っていない' });
    assert.equal(codingFitness('qwen3.6-coding-35b').state, 'unmeasured');
    assert.equal(codingFitness('qwen3.6-27b').state, 'unmeasured');
    assert.equal(CODING_FITNESS_LABEL.unmeasured, '測っていない');
  });
});

describe('測った結果の表', () => {
  test('数字の形が正しい（通った数は回した数を超えない。回した数は課題の数の倍数）', async () => {
    const tasks = (JSON.parse(await readFile(join(root, 'checks', 'code.json'), 'utf8')) as { checks: unknown[] }).checks.length;
    for (const m of MEASURED) {
      assert.ok(m.total > 0 && m.passed >= 0 && m.passed <= m.total, String(m.match));
      assert.equal(m.total % tasks, 0, `${m.match}: 回した数（${m.total}）が、課題の数（${tasks}）の倍数ではありません`);
    }
  });

  test('**表の数字は、docs/CODING.md の表と同じ**（文書に無い数字を画面に出さない）', async () => {
    const doc = (await readFile(join(root, 'docs', 'CODING.md'), 'utf8')).split('\n').filter((l) => l.startsWith('|'));
    for (const m of MEASURED) {
      const row = doc.find((l) => m.match.test(l.toLowerCase()) && l.includes(`${m.passed}/${m.total}`));
      assert.ok(row, `docs/CODING.md の表に、${m.match} の ${m.passed}/${m.total} の行がありません`);
      assert.ok(row.includes(CODING_FITNESS_LABEL[fitnessState(m.passed, m.total)]), `${m.match}: 文書の判定が、数字から決まる判定と違います`);
    }
  });

  test('同じモデルに 2 つの行が当たらない', () => {
    const names = ['qwen3-0.6b-q4_k_m.gguf', 'qwen3.5-2b-q4_k_m.gguf', 'qwen3.5-4b-q4_k_m.gguf', 'qwen3.5-9b-q4_k_m.gguf', 'qwen3.5-27b', 'qwen3.5-35b-a3b'];
    for (const n of names) assert.ok(MEASURED.filter((m) => m.match.test(n)).length <= 1, n);
  });
});

describe('画面', () => {
  test('モデルの一覧（置いてあるもの・取ってこられるもの）に、コードの作業の 1 行を出す', async () => {
    const server = await readFile(join(root, 'src', 'ui', 'server.ts'), 'utf8');
    const js = await readFile(join(root, 'src', 'ui', 'web', 'app.js'), 'utf8');
    assert.equal((server.match(/coding: codingFitness\(m\.ref\)\.line/g) ?? []).length, 2);
    assert.match(server, /coding: codingFitness\(m\.id\)\.line/);
    assert.match(js, /\+ \(m\.coding \? `　\$\{m\.coding\}` : ''\)/);
    assert.match(js, /\$\{m\.note\}\$\{m\.coding \? `・\$\{m\.coding\}` : ''\}/);
  });
});
