/**
 * そのモデルが、どの段で使えるか（src/runtime/coding-fitness.ts、docs/CODING.md）。
 * 段は「エージェントに使える・サブエージェントなら使える・全く使い物にならない」。測った数字だけを根拠にし、数字の無いモデルには「測っていない」と出す。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AGENT_MIN, CODING_TIER_LABEL, MEASURED, SUBAGENT_MIN, TIER_RANK, codingFitness, tierOf, type CodingMeasure,
} from '../src/runtime/coding-fitness.ts';

const root = join(import.meta.dirname, '..');
const g = (passed: number, total: number) => ({ passed, total });
const SAMPLE: CodingMeasure[] = [
  { match: /small-1b/, narrow: g(3, 27), multi: g(0, 15) },
  { match: /mid-4b/, narrow: g(25, 27), multi: g(9, 15) },
  { match: /big-9b/, narrow: g(27, 27), multi: g(14, 15) },
];

describe('段の決め方', () => {
  test('**何手も続く作業が通れば「エージェントに使える」。狭い仕事だけ通れば「サブエージェントなら使える」。狭い仕事も崩れれば「全く使い物にならない」**', () => {
    assert.equal(tierOf(g(27, 27), g(15, 15)), 'agent');
    assert.equal(tierOf(g(27, 27), g(9, 15)), 'subagent');
    assert.equal(tierOf(g(10, 27), g(0, 15)), 'useless');
    // 狭い仕事が崩れるものは、続く作業がたまたま通っていても、エージェントにしない
    assert.equal(tierOf(g(10, 27), g(15, 15)), 'useless');
  });

  test('境の数の、ちょうどの所と、その手前（対）', () => {
    assert.equal(AGENT_MIN, 0.9);
    assert.equal(SUBAGENT_MIN, 0.8);
    assert.equal(tierOf(g(10, 10), g(9, 10)), 'agent');
    assert.equal(tierOf(g(10, 10), g(8, 10)), 'subagent');
    assert.equal(tierOf(g(8, 10), g(0, 10)), 'subagent');
    assert.equal(tierOf(g(7, 10), g(0, 10)), 'useless');
  });

  test('どちらかの組を回していなければ「測っていない」', () => {
    assert.equal(tierOf(g(0, 0), g(5, 5)), 'unmeasured');
    assert.equal(tierOf(g(9, 9), g(0, 0)), 'unmeasured');
  });

  test('名前（ファイルの名前でも一覧の id でも）から引き、2 組の数字を添えて 1 行にする', () => {
    assert.equal(codingFitness('Big-9B-Q4_K_M.gguf', SAMPLE).line, 'コードの作業: エージェントに使える（狭い仕事 27/27・続く作業 14/15）');
    assert.equal(codingFitness('mid-4b', SAMPLE).line, 'コードの作業: サブエージェントなら使える（狭い仕事 25/27・続く作業 9/15）');
    assert.equal(codingFitness('small-1b.gguf', SAMPLE).line, 'コードの作業: 全く使い物にならない（狭い仕事 3/27・続く作業 0/15）');
    assert.equal(codingFitness('mid-4b', SAMPLE).tier, 'subagent');
  });

  test('**数字の無いモデルは「測っていない」**（大きさや名前から使えると言わない）', () => {
    assert.deepEqual(codingFitness('huge-70b.gguf', SAMPLE), { tier: 'unmeasured', line: 'コードの作業: 測っていない' });
    assert.equal(codingFitness('qwen3.6-coding-35b').tier, 'unmeasured');
    assert.equal(codingFitness('qwen3.6-27b').tier, 'unmeasured');
    assert.equal(CODING_TIER_LABEL.unmeasured, '測っていない');
  });

  test('段の強さ: エージェント > サブエージェント > 測っていない > 使い物にならない（分からないものを主にしない）', () => {
    assert.ok(TIER_RANK.agent > TIER_RANK.subagent && TIER_RANK.subagent > TIER_RANK.unmeasured && TIER_RANK.unmeasured > TIER_RANK.useless);
  });
});

describe('測った結果の表', () => {
  test('数字の形が正しい（通った数は回した数を超えない。回した数は、その組の課題の数の倍数）', async () => {
    const checks = (JSON.parse(await readFile(join(root, 'checks', 'code.json'), 'utf8')) as { checks: { group: string }[] }).checks;
    const count = (group: string): number => checks.filter((c) => c.group === group).length;
    for (const m of MEASURED) {
      for (const [name, c] of [['narrow', m.narrow], ['multi', m.multi]] as const) {
        assert.ok(c.total > 0 && c.passed >= 0 && c.passed <= c.total, `${m.match} ${name}`);
        assert.equal(c.total % count(name), 0, `${m.match}: ${name} の回した数（${c.total}）が、課題の数（${count(name)}）の倍数ではありません`);
      }
    }
  });

  test('**表の数字と段は、docs/CODING.md の表と同じ**（文書に無い数字を画面に出さない）', async () => {
    const doc = (await readFile(join(root, 'docs', 'CODING.md'), 'utf8')).split('\n').filter((l) => l.startsWith('|'));
    for (const m of MEASURED) {
      const n = `${m.narrow.passed}/${m.narrow.total}`;
      const k = `${m.multi.passed}/${m.multi.total}`;
      const row = doc.find((l) => m.match.test(l.toLowerCase()) && l.includes(n) && l.includes(k));
      assert.ok(row, `docs/CODING.md の表に、${m.match} の 狭い仕事 ${n}・続く作業 ${k} の行がありません`);
      assert.ok(row.includes(CODING_TIER_LABEL[tierOf(m.narrow, m.multi)]), `${m.match}: 文書の段が、数字から決まる段と違います`);
    }
  });

  test('同じモデルに 2 つの行が当たらない', () => {
    const names = ['qwen3-0.6b-q4_k_m.gguf', 'qwen3.5-2b-q4_k_m.gguf', 'qwen3.5-4b-q4_k_m.gguf', 'qwen3.5-9b-q4_k_m.gguf', 'qwen3.5-27b', 'qwen3.5-35b-a3b'];
    for (const n of names) assert.ok(MEASURED.filter((m) => m.match.test(n)).length <= 1, n);
  });
});

describe('画面', () => {
  test('モデルの一覧（置いてあるもの・取ってこられるもの）に、段の 1 行を出す', async () => {
    const server = await readFile(join(root, 'src', 'ui', 'server.ts'), 'utf8');
    const js = await readFile(join(root, 'src', 'ui', 'web', 'app.js'), 'utf8');
    assert.equal((server.match(/coding: codingFitness\(m\.ref\)\.line/g) ?? []).length, 2);
    assert.match(server, /coding: codingFitness\(m\.id\)\.line/);
    assert.match(js, /\+ \(m\.coding \? `　\$\{m\.coding\}` : ''\)/);
    assert.match(js, /\$\{m\.note\}\$\{m\.coding \? `・\$\{m\.coding\}` : ''\}/);
  });
});
