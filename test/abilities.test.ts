/**
 * 足しの力（src/core/abilities.ts、docs/NETWORK-MODEL.md の「足しの力」）を、偽のモデルで見る。
 *   答えの形を文法で縛る: 挙げる段が JSON Schema を渡す。断られたら形なしで頼み直す。切れば渡さない。inproc は文法を作って渡す
 *   長い文の区切り読み: 長い一言を区切って読み、抜き書きに置き換えて答えさせる。切れば、そのまま渡して 1 行言う
 *   批評: 大きいモデルが直した答えを出す。大きいモデルが無ければ批評せず 1 行言う。既定は切り
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderRegistry } from '../src/core/registry.ts';
import type { ChatEvent } from '../src/core/orchestrator.ts';
import { InnerNeedLister, NEEDS_SCHEMA, NetworkProvider, type EscalateAnswer } from '../src/core/network-provider.ts';
import { ChatOrchestrator } from '../src/core/orchestrator.ts';
import type { ChatProvider, ProviderChunk, ProviderRequest } from '../src/providers/contract.ts';
import {
  ABILITY_DEFAULT, abilityOn, askHint, pickExcerpts, splitLong, stackNotes, parseCritique, LONG_READ_CHARS, LONG_READ_CHUNK,
} from '../src/core/abilities.ts';

type Reply = (req: ProviderRequest) => string | Error;
function fake(id: string, reply: Reply, seen: ProviderRequest[] = []): ChatProvider {
  return {
    id, locality: 'local',
    async health() { return { ok: true }; },
    async listModels() { return [{ id: `${id}:m`, providerId: id, model: 'm', displayName: 'm', locality: 'local' as const }]; },
    async *chat(req: ProviderRequest): AsyncIterable<ProviderChunk> {
      seen.push(req);
      const r = reply(req);
      if (r instanceof Error) throw r;
      yield { type: 'text', delta: r };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}
const sig = () => new AbortController().signal;
async function collect(it: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const ev of it) out.push(ev);
  return out;
}
const textOf = (evs: ChatEvent[]) => evs.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('');
const notices = (evs: ChatEvent[]) => evs.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text);

test('既定: 形を縛るは入り、区切り読みは入り、批評は切り', () => {
  assert.deepEqual(ABILITY_DEFAULT, { shapeAnswers: true, longRead: true, critique: false });
  assert.equal(abilityOn(undefined, 'critique'), false);
  assert.equal(abilityOn({ critique: true }, 'critique'), true);
  assert.equal(abilityOn({ shapeAnswers: false }, 'shapeAnswers'), false);
});

test('挙げる段は JSON Schema を渡す。切れば渡さない', async () => {
  for (const on of [true, false]) {
    const seen: ProviderRequest[] = [];
    const r = new ProviderRegistry();
    r.register(fake('a', () => '["zod の版"]', seen));
    const got = await new InnerNeedLister(new ChatOrchestrator(r), () => on).list({ candidates: ['a:m'], messages: [{ role: 'user', content: 'x' }] }, sig());
    assert.deepEqual(got, ['zod の版']);
    assert.deepEqual(seen[0]!.jsonSchema, on ? NEEDS_SCHEMA : undefined);
  }
});

test('形の指定を断る相手には、形なしで一度だけ頼み直す', async () => {
  const seen: ProviderRequest[] = [];
  const r = new ProviderRegistry();
  r.register(fake('a', (req) => (req.jsonSchema ? new Error('response_format is not supported') : '["a"]'), seen));
  const got = await new InnerNeedLister(new ChatOrchestrator(r)).list({ candidates: ['a:m'], messages: [{ role: 'user', content: 'x' }] }, sig());
  assert.deepEqual(got, ['a']);
  assert.ok(seen.some((q) => q.jsonSchema) && seen.some((q) => !q.jsonSchema));
});

test('区切りはどれも上限を超えず、つなぐと元に戻る', () => {
  const text = Array.from({ length: 400 }, (_, i) => `第${i}段。ここは本文です。`).join('\n');
  const parts = splitLong(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= LONG_READ_CHUNK));
  assert.equal(parts.join(''), text);
});

test('抜き書きは「なし」を積まない', () => {
  assert.equal(stackNotes('', 'なし'), '');
  assert.equal(stackNotes('- a', '- b'), '- a\n- b');
});

const longText = `次の文を読んで、キーワードを答えて。\n${'関係のない段落です。'.repeat(700)}\nキーワードは「みかん」です。\n${'関係のない段落です。'.repeat(300)}`;

test('長い一言は区切って読み、抜き書きに置き換えて答えさせる（画面と記録に 1 行）', async () => {
  assert.ok(longText.length > LONG_READ_CHARS);
  const seen: ProviderRequest[] = [];
  const r = new ProviderRegistry();
  r.register(fake('a', (req) => {
    const said = String(req.messages.at(-1)?.content ?? '');
    if (req.aux) return said.includes('みかん') ? '- キーワードは「みかん」' : 'なし';
    return said.includes('キーワードは「みかん」') && said.length < LONG_READ_CHARS ? 'みかん' : 'わかりません';
  }, seen));
  const logs: string[] = [];
  const net = new NetworkProvider(r, () => ['a:m'], { log: (_l, m) => logs.push(m) });
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: longText }] }, sig()));
  assert.equal(textOf(evs), 'みかん');
  assert.equal(notices(evs).length, 1);
  assert.match(notices(evs)[0]!, /区切りで読み、抜き書きを積みました/);
  assert.ok(logs.some((l) => l.includes('抜き書きを積みました')));
  // 同じ文の続きの回では、読み直さない
  const before = seen.length;
  await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: longText }, { role: 'assistant', content: 'みかん' }, { role: 'user', content: '次' }] }, sig()));
  assert.equal(seen.length - before, 1);
});

test('区切り読みを切ると、そのまま渡して 1 行言う', async () => {
  const seen: ProviderRequest[] = [];
  const r = new ProviderRegistry();
  r.register(fake('a', () => 'x', seen));
  const net = new NetworkProvider(r, () => ['a:m'], { abilities: () => ({ longRead: false }) });
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: longText }] }, sig()));
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.messages.at(-1)!.content, longText);
  assert.match(notices(evs)[0]!, /切ってある/);
});

test('区切りを読めなかったら、元の文のまま進む（悪くしない）', async () => {
  const seen: ProviderRequest[] = [];
  const r = new ProviderRegistry();
  r.register(fake('a', (req) => (req.aux ? new Error('落ちた') : 'x'), seen));
  const net = new NetworkProvider(r, () => ['a:m']);
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: longText }] }, sig()));
  assert.equal(seen.at(-1)!.messages.at(-1)!.content, longText);
  assert.ok(notices(evs).some((t) => t.includes('読めませんでした')));
});

test('批評の返事を読む。形が違う・直した答えが無いものは読まない', () => {
  assert.deepEqual(parseCritique('{"ok":false,"fixed":"直した"}'), { ok: false, fixed: '直した' });
  assert.deepEqual(parseCritique('{"ok":true,"fixed":""}'), { ok: true, fixed: '' });
  assert.equal(parseCritique('{"ok":false,"fixed":""}'), undefined);
  assert.equal(parseCritique('いいえ'), undefined);
});

function critiqueNet(answer: EscalateAnswer, critic: Reply, on = true) {
  const r = new ProviderRegistry();
  const seen: ProviderRequest[] = [];
  r.register(fake('a', () => '2+2=5'));
  r.register(fake('b', critic, seen));
  const net = new NetworkProvider(r, () => ['a:m'], { escalate: async () => answer, abilities: () => ({ critique: on }) });
  return { net, seen };
}

test('批評を入れると、大きいモデルが直した答えを出す（形の指定つき）', async () => {
  const { net, seen } = critiqueNet({ state: 'ready', candidate: 'b:m', label: 'big' }, () => '{"ok":false,"fixed":"2+2=4"}');
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: '2+2 は?' }] }, sig()));
  assert.equal(textOf(evs), '2+2=4');
  assert.ok(seen[0]!.jsonSchema);
  assert.ok(notices(evs).some((t) => t.includes('直した答え')));
});

test('批評で直す所が無ければ、元の答えをそのまま出す', async () => {
  const { net } = critiqueNet({ state: 'ready', candidate: 'b:m', label: 'big' }, () => '{"ok":true,"fixed":""}');
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: '2+2 は?' }] }, sig()));
  assert.equal(textOf(evs), '2+2=5');
});

test('大きいモデルが無ければ批評せず、1 行言う（頼みごとに一度）', async () => {
  const { net, seen } = critiqueNet({ state: 'none', why: '大きいモデルが置いてありません' }, () => 'x');
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: '2+2 は?' }] }, sig()));
  assert.equal(textOf(evs), '2+2=5');
  assert.equal(seen.length, 0);
  assert.deepEqual(notices(evs), ['批評しませんでした（大きいモデルが置いてありません）。今のモデルの答えをそのまま出します']);
  const again = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: '2+2 は?' }] }, sig()));
  assert.equal(notices(again).length, 0);
});

test('批評が切ってあれば（既定）、大きいモデルを呼ばない', async () => {
  const { net, seen } = critiqueNet({ state: 'ready', candidate: 'b:m', label: 'big' }, () => '{"ok":false,"fixed":"y"}', false);
  const evs = await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: '2+2 は?' }] }, sig()));
  assert.equal(textOf(evs), '2+2=5');
  assert.equal(seen.length, 0);
});

test('抜き書きが「なし」ばかりでも、頼みに近い箇所を原文のまま渡す（小さいモデルが要るものを落としても残る）', async () => {
  const ex = pickExcerpts(longText, askHint(longText, 150));
  assert.ok(ex.some((p) => p.includes('キーワードは「みかん」')), JSON.stringify(ex).slice(0, 200));
  const seen: ProviderRequest[] = [];
  const r = new ProviderRegistry();
  r.register(fake('a', () => 'なし', seen));
  const net = new NetworkProvider(r, () => ['a:m']);
  await collect(net.relay({ candidates: ['a:m'], messages: [{ role: 'user', content: longText }] }, sig()));
  const last = String(seen.at(-1)!.messages.at(-1)!.content);
  assert.ok(last.includes('キーワードは「みかん」'));
  assert.ok(last.length < LONG_READ_CHARS);
});
