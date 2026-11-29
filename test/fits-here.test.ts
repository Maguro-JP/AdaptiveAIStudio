/**
 * この PC に合う、いちばん大きいモデルを既定にする（利用者の考え方、DECISIONS 2026-11-28）。
 * 速いメモリ（VRAM と RAM）に丸ごと入るもの（具合が「快適」か「動く（遅い）」）だけを「合う」とし、その中でいちばん大きいものを選ぶ。
 * SSD から読むもの・入らないものは既定にしない。利用者が選んだものは変えない。大きいモデルに回す先が SSD から読むなら 1 行で言う。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseModel } from '../src/runtime/inproc.ts';
import { markSuits, suitsHere } from '../src/runtime/large-model.ts';
import { NetworkProvider, ssdNote, type EscalateAnswer } from '../src/core/network-provider.ts';
import { ProviderRegistry } from '../src/core/registry.ts';
import type { ChatEvent } from '../src/core/orchestrator.ts';
import type { ChatProvider, ProviderChunk } from '../src/providers/contract.ts';

const GB = 1024 ** 3;
const models = [
  { ref: 'small.gguf', sizeBytes: 0.5 * GB },
  { ref: 'mid.gguf', sizeBytes: 5 * GB },
  { ref: 'huge.gguf', sizeBytes: 40 * GB },
];

test('合うのは「快適」と「動く（遅い）」だけ。SSD から読む・入らないは合わない', () => {
  assert.equal(suitsHere('comfortable'), true);
  assert.equal(suitsHere('slow'), true);
  assert.equal(suitsHere('ssd'), false);
  assert.equal(suitsHere('no'), false);
  assert.equal(suitsHere('slow', false), false);
  assert.equal(suitsHere(undefined), false);
});

test('勧めは、合うものの中でいちばん大きい 1 つだけ。合うものが無ければ付けない', () => {
  const rows = markSuits([
    { ref: 'a', size: 1, fit: 'comfortable' },
    { ref: 'b', size: 5, fit: 'slow' },
    { ref: 'c', size: 40, fit: 'ssd' },
  ], (r) => r.size);
  assert.deepEqual(rows.map((r) => [r.ref, r.suits, r.recommended]), [['a', true, false], ['b', true, true], ['c', false, false]]);
  const none = markSuits([{ ref: 'c', size: 40, fit: 'ssd' }], (r) => r.size);
  assert.equal(none[0]!.recommended, false);
});

test('何も選んでいなければ、速いメモリに丸ごと入るもののうちいちばん大きいもの（GPU が無くても小さい方にしない）', () => {
  const got = chooseModel(models, 64 * GB, undefined, { hasGpu: false, fast: new Set(['small.gguf', 'mid.gguf']) });
  assert.equal(got?.chosen.ref, 'mid.gguf');
  assert.equal(got?.why, 'largest-fast');
});

test('利用者が選んだものは変えない（SSD から読むものでも）', () => {
  const got = chooseModel(models, 64 * GB, 'small.gguf', { hasGpu: false, fast: new Set(['mid.gguf']) });
  assert.equal(got?.chosen.ref, 'small.gguf');
  assert.equal(got?.why, 'named');
});

test('合うものが分からない（計画が無い）ときは、今までの選び方のまま', () => {
  const got = chooseModel(models, 64 * GB, undefined, { hasGpu: false, fast: new Set() });
  assert.equal(got?.why, 'cpu-smallest');
});

function fake(id: string): ChatProvider {
  return {
    id, locality: 'local',
    async health() { return { ok: true }; },
    async listModels() { return [{ id: `${id}:m`, providerId: id, model: 'm', displayName: 'm', locality: 'local' as const }]; },
    async *chat(): AsyncIterable<ProviderChunk> { yield { type: 'text', delta: 'ok' }; yield { type: 'done', finishReason: 'stop' }; },
  };
}

test('大きいモデルに回す先が SSD から読むなら、画面（notice）と記録に 1 行出す', async () => {
  const registry = new ProviderRegistry();
  registry.register(fake('a'));
  registry.register(fake('b'));
  const logs: string[] = [];
  const answer: EscalateAnswer = { state: 'ready', candidate: 'b:m', label: 'big.gguf', fromSsd: true };
  const net = new NetworkProvider(registry, () => ['a:m'], { escalate: async () => answer, log: (_l, m) => logs.push(m) });
  const events: ChatEvent[] = [];
  const msgs = [{ role: 'user' as const, content: '直して' }, { role: 'user' as const, content: '次', nudge: true }, { role: 'user' as const, content: '次', nudge: true }];
  for await (const ev of net.relay({ candidates: ['a:m'], messages: msgs }, new AbortController().signal)) events.push(ev);
  const notes = events.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text);
  assert.deepEqual(notes, [ssdNote('big.gguf')]);
  assert.ok(logs.some((l) => l.includes(ssdNote('big.gguf'))));
});

test('SSD から読まない回す先には、その 1 行を出さない', async () => {
  const registry = new ProviderRegistry();
  registry.register(fake('a'));
  registry.register(fake('b'));
  const net = new NetworkProvider(registry, () => ['a:m'], { escalate: async () => ({ state: 'ready', candidate: 'b:m', label: 'big.gguf' }) });
  const events: ChatEvent[] = [];
  const msgs = [{ role: 'user' as const, content: '直して' }, { role: 'user' as const, content: '次', nudge: true }, { role: 'user' as const, content: '次', nudge: true }];
  for await (const ev of net.relay({ candidates: ['a:m'], messages: msgs }, new AbortController().signal)) events.push(ev);
  assert.equal(events.filter((e) => e.type === 'notice').length, 0);
});

test('指名した大きいモデル（escalate.model）は、合うかどうかに関わらず回す先になる（勧めに置き換えない）', async () => {
  const { pickLargeModel } = await import('../src/runtime/large-model.ts');
  const got = await pickLargeModel({ models, current: 'small.gguf', wanted: 'huge.gguf', canRun: async () => true });
  assert.equal(got.ref, 'huge.gguf');
});

test('指名したモデルは、速いメモリに入るもっと大きいものがあっても既定の勧めに置き換わらない', () => {
  const got = chooseModel(models, 64 * GB, 'huge.gguf', { hasGpu: true, vramBytes: 8 * GB, fast: new Set(['mid.gguf', 'small.gguf']) });
  assert.equal(got?.chosen.ref, 'huge.gguf');
});

test('指名したモデルが合わないときの 1 行は、待ちが増えることだけを言う', async () => {
  const { namedSlowNote } = await import('../src/runtime/large-model.ts');
  assert.match(namedSlowNote('huge.gguf'), /huge\.gguf.*待ちが増えます/);
});
