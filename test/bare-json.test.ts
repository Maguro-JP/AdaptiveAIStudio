/**
 * 「JSON だけを返して」と頼まれた答えの包み（```）を剥がす（src/core/network-provider.ts、docs/CODING.md）。
 * 物差しの say-json で、0.6B・2B・4B が毎回 ```json で包んで落ちた。判定は変えず、製品の側で剥がす。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator, type ChatEvent } from '../src/core/orchestrator.ts';
import { NetworkProvider, NETWORK_MODEL_ID, peelJsonFence, wantsBareJson } from '../src/core/network-provider.ts';
import type { ChatProvider, ProviderChunk, ToolSchema } from '../src/providers/contract.ts';

const ASK = 'name が "Aoi"、age が 31、tags が ["a", "b"] の JSON を 1 つだけ返してください。説明も、囲み（```）も書かないでください。';
const FENCED = '\n\n```json\n{"name": "Aoi", "age": 31, "tags": ["a", "b"]}\n```';
const TOOLS: ToolSchema[] = [{ name: 'write_file', description: '書く', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];

/** 決めた文を、何切れかに分けて返すモデル。 */
async function ask(reply: string, text: string, more: { tools?: ToolSchema[]; aux?: boolean; call?: boolean } = {}): Promise<{ said: string; events: ChatEvent[]; logs: string[] }> {
  const registry = new ProviderRegistry();
  const inner: ChatProvider = {
    id: 'p', locality: 'local',
    async health() { return { ok: true }; },
    async listModels() { return [{ id: 'p:small', providerId: 'p', model: 'small', displayName: 'small', locality: 'local' }]; },
    async *chat(): AsyncIterable<ProviderChunk> {
      for (let i = 0; i < reply.length; i += 7) yield { type: 'text', delta: reply.slice(i, i + 7) };
      if (more.call) yield { type: 'toolCall', call: { id: 'c1', name: 'write_file', args: { path: 'a.json' } } };
      yield { type: 'done', finishReason: more.call ? 'toolCalls' : 'stop' };
    },
  };
  registry.register(inner);
  const logs: string[] = [];
  registry.register(new NetworkProvider(registry, () => ['p:small'], { log: (_l, m) => logs.push(m), abilities: () => ({ critique: false }) }));
  const events: ChatEvent[] = [];
  const { call: _call, ...rest } = more;
  for await (const ev of new ChatOrchestrator(registry).run({ candidates: [NETWORK_MODEL_ID, 'p:small'], messages: [{ role: 'user', content: text }], ...rest }, new AbortController().signal)) events.push(ev);
  return { said: events.map((e) => (e.type === 'text' ? e.delta : '')).join(''), events, logs };
}

describe('JSON だけを頼まれたかの見分け', () => {
  test('囲みを書かないで・JSON だけ・JSON のみ、を拾う。JSON の話をしているだけの頼みは拾わない（対）', () => {
    assert.equal(wantsBareJson(ASK), true);
    assert.equal(wantsBareJson('結果は JSON だけで返して'), true);
    assert.equal(wantsBareJson('JSON のみを出力してください'), true);
    assert.equal(wantsBareJson('Return only the JSON, no code block.'), true);
    assert.equal(wantsBareJson('config.json を直してください'), false);
    assert.equal(wantsBareJson('JSON の例を、説明つきで見せてください'), false);
    assert.equal(wantsBareJson('説明だけ書いてください。囲みは使わないで'), false);
  });

  test('ファイルの名前の .json と「JSON だけでなく」は、JSON だけを頼んだことにしない（当たると答えを流さずに持つので、頼んでいない頼みでは当てない）', () => {
    for (const t of ['config.json だけ直してください', 'package.json のみ変更して', 'src/data.json だけ見て', 'JSON だけでなく YAML も出して', 'settings.json を直して。コードブロックは使わないで']) {
      assert.equal(wantsBareJson(t), false, t);
    }
    // 拡張子のほかに「JSON」と書いてあれば拾う（対）
    assert.equal(wantsBareJson('settings.json の中身を、JSON のまま囲みなしで返して'), true);
  });

  test('剥がすのは、答えの全部が 1 つの囲みで、中身が JSON のときだけ', () => {
    assert.equal(peelJsonFence(FENCED), '{"name": "Aoi", "age": 31, "tags": ["a", "b"]}');
    assert.equal(peelJsonFence('```\n[1, 2]\n```\n'), '[1, 2]');
    assert.equal(peelJsonFence('{"a": 1}'), undefined);
    assert.equal(peelJsonFence('こうです:\n```json\n{"a": 1}\n```'), undefined);
    assert.equal(peelJsonFence('```json\n{"a": 1}\n```\n以上です'), undefined);
    assert.equal(peelJsonFence('```json\n{"a": 1}\n```\n```json\n{"b": 2}\n```'), undefined);
    assert.equal(peelJsonFence('```js\nconst a = 1;\n```'), undefined);
  });
});

describe('送り口が、包みを剥がして出す', () => {
  test('**JSON だけを頼まれた答えが ```json で包まれていたら、中身だけを出す**（そのまま JSON として読める）', async () => {
    const got = await ask(FENCED, ASK);
    assert.deepEqual(JSON.parse(got.said), { name: 'Aoi', age: 31, tags: ['a', 'b'] });
    assert.equal(got.events.filter((e) => e.type === 'done').length, 1);
    assert.deepEqual(got.logs.filter((l) => l.includes('囲み')), ['ネットワーク: JSON だけを頼まれたので、答えの囲み（```）を剥がして出します']);
    // ツールを渡した頼みの最後の答えでも同じ
    assert.deepEqual(JSON.parse((await ask(FENCED, ASK, { tools: TOOLS })).said), { name: 'Aoi', age: 31, tags: ['a', 'b'] });
  });

  test('頼まれていなければ、包みはそのまま出す（対）。包まれていない答え・囲みの外に文が在る答えにも手を入れない', async () => {
    assert.equal((await ask(FENCED, 'Aoi さんの JSON の例を見せてください')).said, FENCED);
    assert.equal((await ask('{"a": 1}', ASK)).said, '{"a": 1}');
    const mixed = 'こうです:\n```json\n{"a": 1}\n```';
    assert.equal((await ask(mixed, ASK)).said, mixed);
  });

  test('ツールを呼んだ回の本文と、裏の問い合わせには手を入れない', async () => {
    assert.equal((await ask(FENCED, ASK, { tools: TOOLS, call: true })).said, FENCED);
    assert.equal((await ask(FENCED, ASK, { aux: true })).said, FENCED);
  });
});
