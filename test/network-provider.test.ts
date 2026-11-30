/**
 * ネットワークの送り口（docs/NETWORK-MODEL.md の段階 1）。中身を持たず、中の候補へそのまま渡す。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator, type ChatEvent } from '../src/core/orchestrator.ts';
import { NetworkProvider, NETWORK_MODEL_ID, withNetwork } from '../src/core/network-provider.ts';
import type { ChatProvider, ProviderChunk } from '../src/providers/contract.ts';
import { tempDir } from './tmp.ts';

/** 中のモデルの代わり。決まった本文とツールの呼び出しを返し、受けた依頼を覚える。 */
function fakeInner(id = 'fake'): ChatProvider & { asked: string[] } {
  const asked: string[] = [];
  return {
    id, locality: 'local', asked,
    async health() { return { ok: true }; },
    async listModels() { return [{ id: `${id}:m`, providerId: id, model: 'm', displayName: 'm', locality: 'local' }]; },
    async *chat(req): AsyncIterable<ProviderChunk> {
      asked.push(`${req.model}:${req.messages.at(-1)?.content}`);
      yield { type: 'text', delta: '中の答え' };
      yield { type: 'toolCall', call: { id: 'c1', name: 'read_file', args: { path: 'a.txt' } } };
      yield { type: 'done', finishReason: 'toolCalls' };
    },
  };
}

async function drain(gen: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

describe('ネットワークの送り口', () => {
  test('network へ送った依頼は、中のモデルの本文とツールの呼び出しを返し、答えたモデルを中の名前で言う', async () => {
    const registry = new ProviderRegistry();
    const inner = fakeInner();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m']));
    const events = await drain(new ChatOrchestrator(registry).run(
      { candidates: [NETWORK_MODEL_ID, 'fake:m'], messages: [{ role: 'user', content: 'こんにちは' }] },
      new AbortController().signal,
    ));
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), '中の答え');
    const call = events.find((e) => e.type === 'toolCall');
    assert.deepEqual(call?.type === 'toolCall' ? call.call : undefined, { id: 'c1', name: 'read_file', args: { path: 'a.txt' } });
    const done = events.find((e) => e.type === 'done');
    assert.equal(done?.type === 'done' ? done.modelId : undefined, 'fake:m');
    assert.equal(done?.type === 'done' ? done.finishReason : undefined, 'toolCalls');
    // 一度だけ渡す（外でもう一度やり直さない）
    assert.deepEqual(inner.asked, ['m:こんにちは']);
  });

  test('network だけを候補に渡しても、作ったときの中の候補へ渡す（送り口の契約の chat でも同じ）', async () => {
    const registry = new ProviderRegistry();
    registry.register(fakeInner());
    const network = new NetworkProvider(registry, () => ['fake:m']);
    registry.register(network);
    const events = await drain(new ChatOrchestrator(registry).run(
      { candidates: [NETWORK_MODEL_ID], messages: [{ role: 'user', content: 'x' }] },
      new AbortController().signal,
    ));
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), '中の答え');
    const chunks: ProviderChunk[] = [];
    for await (const c of network.chat({ model: 'network', messages: [{ role: 'user', content: 'x' }] }, new AbortController().signal)) chunks.push(c);
    assert.deepEqual(chunks.map((c) => c.type), ['text', 'toolCall', 'done']);
  });

  test('中で失敗したら、中の失敗をそのまま返す', async () => {
    const registry = new ProviderRegistry();
    registry.register(new NetworkProvider(registry, () => ['nothing:m']));
    const events = await drain(new ChatOrchestrator(registry).run(
      { candidates: [NETWORK_MODEL_ID, 'nothing:m'], messages: [{ role: 'user', content: 'x' }] },
      new AbortController().signal,
    ));
    const failed = events.find((e) => e.type === 'failed');
    assert.match(failed?.type === 'failed' ? failed.error.message : '', /利用できるモデルがありません/);
  });
});

describe('候補の並び', { timeout: 120_000 }, () => {
  test('中のモデルがあれば network が先頭、無ければ何も足さない', () => {
    assert.deepEqual(withNetwork(['a:m', 'b:m']), [NETWORK_MODEL_ID, 'a:m', 'b:m']);
    assert.deepEqual(withNetwork([]), []);
  });

  test('Session の既定の送り先は network で、中で使うモデルが答える', async () => {
    process.env.AAS_STATE_DIR = await tempDir('aas-network-state-');
    const root = await tempDir('aas-network-root-');
    const { Session } = await import('../src/core/session.ts');
    const s = await Session.create({
      providers: [], candidates: ['fake:m'], runtime: { kind: 'none' },
      agent: { root, approval: 'auto', maxTurns: 1, verify: { enabled: false } },
    } as never, { approve: () => Promise.resolve(true) });
    try {
      assert.deepEqual(s.candidates, [NETWORK_MODEL_ID, 'fake:m']);
    } finally {
      await s.close();
    }
  });

  test('中で使うモデルが無いときは、今までどおり候補が空で、モデルが無い理由を持つ', async () => {
    process.env.AAS_STATE_DIR = await tempDir('aas-network-none-state-');
    const root = await tempDir('aas-network-none-root-');
    const { Session } = await import('../src/core/session.ts');
    const s = await Session.create({
      providers: [], runtime: { kind: 'none' },
      agent: { root, approval: 'auto', maxTurns: 1, verify: { enabled: false } },
    } as never, { approve: () => Promise.resolve(true) });
    try {
      assert.deepEqual(s.candidates, []);
      assert.ok(s.modelReason.length > 0, 'モデルが無い理由を持っていない');
    } finally {
      await s.close();
    }
  });
});

test('ブロックの「天気を取る」も、取り直すたびに時間切れを 2 倍にして、3 回目で取れれば返す', async () => {
  const { fetchLiveWithRetry } = await import('../src/core/network-provider.ts');
  const seen: (number | undefined)[] = [];
  const source = {
    async fetch(_q: string, _s: AbortSignal, opts?: { timeoutMs?: number }) {
      seen.push(opts?.timeoutMs);
      if (seen.length < 3) throw new Error('The operation was aborted due to timeout');
      return { answer: '明日の東京の天気は晴れ', sourceUrl: 'https://example.test/' };
    },
  };
  const got = await fetchLiveWithRetry(source as never, '明日の東京の天気', new AbortController().signal, 10);
  assert.equal(got?.answer, '明日の東京の天気は晴れ');
  assert.deepEqual(seen, [10, 20, 40]);
});

test('ブロックの「天気を取る」は、3 回とも落ちたら最後の失敗を投げる', async () => {
  const { fetchLiveWithRetry } = await import('../src/core/network-provider.ts');
  let n = 0;
  const source = { async fetch() { n += 1; throw new Error(`timeout ${n}`); } };
  await assert.rejects(fetchLiveWithRetry(source as never, 'q', new AbortController().signal, 1), /timeout 3/);
});

test('画面の /api/blocks/weather は、取り直しのある fetchLiveWithRetry を通して取る', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/ui/server.ts', import.meta.url), 'utf8');
  const at = src.indexOf("path === '/api/blocks/weather'");
  const body = src.slice(at, src.indexOf("path === '/api/blocks/ask'", at));
  assert.match(body, /fetchLiveWithRetry\(/);
  assert.doesNotMatch(body, /\)\.fetch\(/);
});

test('天気の取得は、その接続だけ IPv4 を先に引き、IPv6 で詰まれば切り替える（プロセス全体の既定は変えない）', async () => {
  const ks = await import('../src/core/knowledge-source.ts');
  const net = await import('node:net');
  const dns = await import('node:dns');
  const http = await import('node:http');
  const beforeOrder = dns.getDefaultResultOrder();
  const beforeAuto = net.getDefaultAutoSelectFamily();
  // その接続の設定: autoSelectFamily と、order: 'ipv4first' を足して引く lookup
  const seen: object[] = [];
  const fake = ((_h: string, o: object, cb: (e: null, a: unknown) => void) => { seen.push(o); cb(null, [{ address: '127.0.0.1', family: 4 }]); }) as never;
  const conn = ks.ipv4FirstConnect(fake);
  assert.equal(conn.autoSelectFamily, true);
  await new Promise((r) => (conn.lookup as never as (h: string, o: object, c: (v?: unknown) => void) => void)('example.invalid', { all: true, family: 0 }, r));
  assert.deepEqual(seen, [{ all: true, family: 0, order: 'ipv4first' }]);
  // 本物の取得（手元の http）でも動き、その後もプロセス全体の既定は変わらない
  const server = http.createServer((_q, s) => { s.setHeader('content-type', 'application/json'); s.end('{"ok":1}'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const res = await ks.ipv4FirstFetch(`http://localhost:${port}/`, { headers: { accept: 'application/json' } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: 1 });
  } finally { server.close(); }
  const source = new ks.WeatherSource({ fetchImpl: (async () => { throw new Error('fetch failed'); }) as never });
  await source.forecast('東京', 1, new AbortController().signal).catch(() => undefined);
  assert.equal(dns.getDefaultResultOrder(), beforeOrder);
  assert.equal(net.getDefaultAutoSelectFamily(), beforeAuto);
  // 天気の既定の取得は ipv4FirstFetch（そのまま組み込みの fetch に戻すと落ちる）
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/core/knowledge-source.ts', import.meta.url), 'utf8');
  const weather = src.slice(src.indexOf('export class WeatherSource'));
  assert.match(weather.slice(0, weather.indexOf('async #get')), /opts\.fetchImpl \?\? ipv4FirstFetch/);
  assert.doesNotMatch(src, /setDefaultResultOrder|setDefaultAutoSelectFamily/);
});

test('ブロックの画面は、向きを覚え終えてから動かす（動かした後に読む覚えた向きが、今の向きに揃う）', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/ui/web/blocks.js', import.meta.url), 'utf8');
  const run = src.slice(src.indexOf('async function runNow'), src.indexOf('const got = S.view', src.indexOf('async function runNow')));
  assert.match(run, /動かしています…[\s\S]*await S\.dirSaving/);
  assert.match(src, /S\.dirSaving = api\('\/api\/blocks\/direction', \{ method: 'PUT'/);
});
