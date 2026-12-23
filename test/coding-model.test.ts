/**
 * コードの作業に使うモデル（docs/CODING.md）。
 *
 * 作業の頼み（ツールを渡す頼み）は、最初からコードの作業に使うモデルで行う。会話（問いかけ）は動かさない。
 * ここは、選び方（おまかせ・指名・使わない）、ネットワークの送り口の行き先、設定の API と画面を、偽のモデルで見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { open, readFile, writeFile } from 'node:fs/promises';
import { tempDir } from './tmp.ts';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator, type ChatEvent } from '../src/core/orchestrator.ts';
import {
  NetworkProvider, NETWORK_MODEL_ID, codingSsdNote, isCodingWork, type CodingAnswer, type EscalateAnswer, type NetworkOptions,
} from '../src/core/network-provider.ts';
import { codingFitLabel, codingLine, codingMode, looksCoding, pickCodingModel } from '../src/runtime/coding-model.ts';
import type { ProviderMessage as ChatMessage, ChatProvider, ProviderChunk, ToolSchema } from '../src/providers/contract.ts';
import { Agent } from '../src/agent/loop.ts';
import { Team } from '../src/agent/team.ts';
import { readFileTool } from '../src/agent/tools/fs.ts';

// 設定と覚えを、試験専用の場所へ移してから画面の本体を読み込む
const HOME = await tempDir('aas-coding-home-');
process.env.AAS_STATE_DIR = HOME;
process.env.AAS_CONFIG = join(HOME, 'aas.config.json');
await writeFile(process.env.AAS_CONFIG, '{}');
const { UiServer } = await import('../src/ui/server.ts');

const GB = 1024 ** 3;
const user = (content: string): ChatMessage => ({ role: 'user', content });
const nudge = (content = '次の一手を。'): ChatMessage => ({ role: 'user', content, nudge: true });
const said = (content: string): ChatMessage => ({ role: 'assistant', content });
const TOOLS: ToolSchema[] = [{ name: 'write_file', description: '書く', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
const fits = async () => ({ possible: true, fit: 'comfortable' });

describe('どのモデルを、コードの作業に使うか', () => {
  const models = [
    { ref: 'small-4b.gguf', sizeBytes: 3 * GB },
    { ref: 'general-27b.gguf', sizeBytes: 17 * GB },
    { ref: 'coding-35b.gguf', sizeBytes: 16 * GB },
  ];

  test('設定の読み方: 書かなければおまかせ、model で指名、enabled: false で使わない', () => {
    assert.equal(codingMode(undefined), 'auto');
    assert.equal(codingMode({}), 'auto');
    assert.equal(codingMode({ model: 'x.gguf' }), 'named');
    assert.equal(codingMode({ enabled: false, model: 'x.gguf' }), 'off');
  });

  test('コード向きの名前を見分ける', () => {
    assert.equal(looksCoding('Qwen3.6-Coding-35B-Q3_K_M.gguf'), true);
    assert.equal(looksCoding('qwen2.5-coder-7b.gguf'), true);
    assert.equal(looksCoding('Qwen3.5-4B-Q4_K_M.gguf'), false);
    assert.equal(looksCoding('decoder.gguf'), false);
  });

  test('**おまかせ: 今のモデルより大きい中で、コード向きの名前のものを先に使う**（もっと大きい普通のモデルが在っても）', async () => {
    const got = await pickCodingModel({ models, current: 'small-4b.gguf', plan: fits });
    assert.deepEqual(got, { state: 'ready', ref: 'coding-35b.gguf', named: false, fit: 'comfortable' });
  });

  test('おまかせ: コード向きのものが無ければ、大きいものから', async () => {
    const got = await pickCodingModel({ models: models.slice(0, 2), current: 'small-4b.gguf', plan: fits });
    assert.deepEqual(got, { state: 'ready', ref: 'general-27b.gguf', named: false, fit: 'comfortable' });
  });

  test('おまかせ: 動かないものは飛ばし、次に大きいものを使う。どれも動かなければ置き換えない', async () => {
    const got = await pickCodingModel({ models, current: 'small-4b.gguf', plan: async (m) => ({ possible: m.ref !== 'coding-35b.gguf', fit: 'slow' }) });
    assert.deepEqual(got, { state: 'ready', ref: 'general-27b.gguf', named: false, fit: 'slow' });
    const none = await pickCodingModel({ models, current: 'small-4b.gguf', plan: async () => ({ possible: false }) });
    assert.deepEqual(none, { state: 'keep', why: '大きいモデル（coding-35b.gguf）は、この PC の計画では動きません' });
  });

  test('**おまかせ: 速いメモリに入り切らないもの（SSD から読む）も断らずに使い、具合を持って返す**', async () => {
    const got = await pickCodingModel({ models, current: 'small-4b.gguf', plan: async () => ({ possible: true, fit: 'ssd' }) });
    assert.deepEqual(got, { state: 'ready', ref: 'coding-35b.gguf', named: false, fit: 'ssd' });
  });

  test('**おまかせ: 会話のモデルを指名してあれば、置き換えない**', async () => {
    const got = await pickCodingModel({ models, current: 'small-4b.gguf', chatNamed: true, plan: fits });
    assert.equal(got.state, 'keep');
  });

  test('おまかせ: 今のモデルがいちばん大きい・今のモデルが分からないときは、置き換えない（小さいモデルへは回さない）', async () => {
    assert.deepEqual(await pickCodingModel({ models, current: 'general-27b.gguf', plan: fits }),
      { state: 'keep', why: '今のモデルが、置いてある中でいちばん大きいモデルです' });
    assert.equal((await pickCodingModel({ models, plan: fits })).state, 'keep');
    assert.equal((await pickCodingModel({ models, current: 'gone.gguf', plan: fits })).state, 'keep');
  });

  test('**おまかせは、測った段を使う**: 「エージェントに使える」段のモデルを先に（今より小さくても）。「使い物にならない」段には回さない', async () => {
    const tiers: Record<string, string> = { 'small-4b.gguf': 'subagent', 'general-27b.gguf': 'unmeasured', 'coding-35b.gguf': 'unmeasured', 'mid-9b.gguf': 'agent', 'bad-30b.gguf': 'useless' };
    const tier = (ref: string): string => tiers[ref] ?? 'unmeasured';
    const more = [...models, { ref: 'mid-9b.gguf', sizeBytes: 6 * GB }, { ref: 'bad-30b.gguf', sizeBytes: 30 * GB }];
    // エージェントの段のものが在れば、もっと大きいコード向きのものより先
    assert.deepEqual(await pickCodingModel({ models: more, current: 'small-4b.gguf', plan: fits, tier }),
      { state: 'ready', ref: 'mid-9b.gguf', named: false, fit: 'comfortable' });
    // 今のモデルより小さくても、エージェントの段なら使う
    assert.deepEqual(await pickCodingModel({ models: more, current: 'general-27b.gguf', plan: fits, tier }),
      { state: 'ready', ref: 'mid-9b.gguf', named: false, fit: 'comfortable' });
    // 今のモデルがエージェントの段なら、置き換えない
    assert.deepEqual(await pickCodingModel({ models: more, current: 'mid-9b.gguf', plan: fits, tier }),
      { state: 'keep', why: '今のモデルは、測って「エージェントに使える」段のモデルです' });
    // 使い物にならない段のものは、いちばん大きくても選ばない
    const noAgent = more.filter((m) => m.ref !== 'mid-9b.gguf' && m.ref !== 'coding-35b.gguf');
    assert.deepEqual(await pickCodingModel({ models: noAgent, current: 'small-4b.gguf', plan: fits, tier }),
      { state: 'ready', ref: 'general-27b.gguf', named: false, fit: 'comfortable' });
    // 指名は、段に関わらずそのまま使う
    assert.equal((await pickCodingModel({ models: more, current: 'small-4b.gguf', config: { model: 'bad-30b.gguf' }, plan: fits, tier })).state, 'ready');
  });

  test('**狭く切った 1 つの仕事は、「サブエージェントなら使える」段の今のモデルに任せる。**何手も続く作業は、エージェントの段へ回す（対）', async () => {
    const tiers: Record<string, string> = { 'small-4b.gguf': 'subagent', 'mid-9b.gguf': 'agent', 'tiny-1b.gguf': 'useless' };
    const tier = (ref: string): string => tiers[ref] ?? 'unmeasured';
    const more = [...models, { ref: 'mid-9b.gguf', sizeBytes: 6 * GB }, { ref: 'tiny-1b.gguf', sizeBytes: GB / 2 }, { ref: 'plain-2b.gguf', sizeBytes: GB }];
    assert.deepEqual(await pickCodingModel({ models: more, current: 'small-4b.gguf', plan: fits, tier, narrow: true }),
      { state: 'keep', why: '狭く切った 1 つの仕事なので、測って「サブエージェントなら使える」段の今のモデルで行います' });
    assert.deepEqual(await pickCodingModel({ models: more, current: 'small-4b.gguf', plan: fits, tier }),
      { state: 'ready', ref: 'mid-9b.gguf', named: false, fit: 'comfortable' });
    // 今のモデルが「使い物にならない」段・測っていないなら、狭い仕事でも上の段へ回す
    for (const current of ['tiny-1b.gguf', 'plain-2b.gguf']) {
      assert.deepEqual(await pickCodingModel({ models: more, current, plan: fits, tier, narrow: true }),
        { state: 'ready', ref: 'mid-9b.gguf', named: false, fit: 'comfortable' }, current);
    }
    // 指名は、狭い仕事でもそのまま使う
    assert.deepEqual(await pickCodingModel({ models: more, current: 'small-4b.gguf', config: { model: 'coding-35b.gguf' }, plan: fits, tier, narrow: true }),
      { state: 'ready', ref: 'coding-35b.gguf', named: true, fit: 'comfortable' });
  });

  test('**指名: そのモデルをそのまま使う**（会話のモデルを指名していても、今より小さくても、SSD から読むものでも）', async () => {
    const got = await pickCodingModel({
      models, current: 'general-27b.gguf', chatNamed: true, config: { model: 'coding-35b.gguf' }, plan: async () => ({ possible: true, fit: 'ssd' }),
    });
    assert.deepEqual(got, { state: 'ready', ref: 'coding-35b.gguf', named: true, fit: 'ssd' });
  });

  test('指名: 置いて無い・計画で動かないときは、理由を返す', async () => {
    assert.deepEqual(await pickCodingModel({ models, current: 'small-4b.gguf', config: { model: 'nope.gguf' }, plan: fits }),
      { state: 'none', why: 'コードの作業に指名されたモデル（nope.gguf）が置いてありません' });
    assert.deepEqual(await pickCodingModel({ models, current: 'small-4b.gguf', config: { model: 'coding-35b.gguf' }, plan: async () => ({ possible: false }) }),
      { state: 'none', why: 'コードの作業に指名されたモデル（coding-35b.gguf）は、この PC の計画では動きません' });
  });

  test('使わない: 何も選ばない（計画も訊かない）', async () => {
    let asked = 0;
    const got = await pickCodingModel({ models, current: 'small-4b.gguf', config: { enabled: false }, plan: async () => { asked += 1; return { possible: true }; } });
    assert.deepEqual(got, { state: 'off' });
    assert.equal(asked, 0);
  });

  test('画面の 1 行: モデルと、この PC での具合（快適・遅い・SSD から読む）', () => {
    assert.equal(codingFitLabel('comfortable'), '快適');
    assert.equal(codingFitLabel('slow'), '遅い');
    assert.equal(codingFitLabel('ssd'), 'SSD から読む');
    assert.equal(codingLine({ state: 'ready', ref: 'big.gguf', fit: 'comfortable', named: false }), 'コードの作業は big.gguf で行います。この PC での具合: 快適');
    assert.equal(codingLine({ state: 'ready', ref: 'big.gguf', fit: 'ssd', named: true }), 'コードの作業は big.gguf で行います。この PC での具合: SSD から読む（待ちが増えます）');
    assert.match(codingLine({ state: 'off' }, 'small.gguf'), /使わない設定です。.*（small\.gguf）/);
    assert.match(codingLine({ state: 'none', why: '置いてありません' }, 'small.gguf'), /^置いてありません。コードの作業も、会話のモデル（small\.gguf）で行います$/);
  });
});

/** 中のモデルの代わり。どのモデルの名前で頼まれたかを覚える。 */
function fakeInner(): ChatProvider & { asked: string[] } {
  const asked: string[] = [];
  return {
    id: 'p', locality: 'local', asked,
    async health() { return { ok: true }; },
    async listModels() { return [{ id: 'p:small', providerId: 'p', model: 'small', displayName: 'small', locality: 'local' }]; },
    async *chat(req): AsyncIterable<ProviderChunk> {
      asked.push(req.model);
      yield { type: 'text', delta: `${req.model} の答え` };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function relay(opts: NetworkOptions) {
  const registry = new ProviderRegistry();
  const inner = fakeInner();
  registry.register(inner);
  const logs: string[] = [];
  const network = new NetworkProvider(registry, () => ['p:small'], { log: (_l, m) => logs.push(m), ...opts });
  registry.register(network);
  const ask = async (messages: ChatMessage[], more: { tools?: ToolSchema[]; aux?: boolean } = {}): Promise<ChatEvent[]> => {
    const out: ChatEvent[] = [];
    for await (const ev of new ChatOrchestrator(registry).run({ candidates: [NETWORK_MODEL_ID, 'p:small'], messages, ...more }, new AbortController().signal)) out.push(ev);
    return out;
  };
  return { inner, logs, ask };
}

const READY = async (): Promise<CodingAnswer> => ({ state: 'ready', candidate: 'p:coder', label: 'coder.gguf' });

describe('行き先を、ネットワークの送り口が選ぶ', () => {
  test('コードの作業の頼みか: ツールを渡していて、裏の問い合わせでない', () => {
    assert.equal(isCodingWork({ tools: TOOLS }), true);
    assert.equal(isCodingWork({ tools: [] }), false);
    assert.equal(isCodingWork({}), false);
    assert.equal(isCodingWork({ tools: TOOLS, aux: true }), false);
  });

  test('**作業の頼み（ツールを渡す）は、最初からコードの作業に使うモデルが答える。**切り替えは頼みごとに一度だけ言う', async () => {
    const r = await relay({ coding: READY });
    const events = await r.ask([user('calc.js を直して')], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['coder']);
    const done = events.find((e) => e.type === 'done');
    assert.equal(done?.type === 'done' ? done.modelId : undefined, 'p:coder');
    assert.deepEqual(events.filter((e) => e.type === 'fallback'),
      [{ type: 'fallback', from: 'p:small', to: 'p:coder', reason: 'コードの作業なので、コードの作業に使うモデルに回します' }]);
    assert.deepEqual(r.logs.filter((l) => l.includes('コードの作業')), ['ネットワーク: コードの作業なので、coder.gguf に回します']);
    // 同じ頼みの続き（ツールの結果のあと・押し戻しのあと）も同じモデルへ。同じ一行は繰り返さない
    const more = await r.ask([user('calc.js を直して'), said('読みます'), nudge()], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['coder', 'coder']);
    assert.equal(more.filter((e) => e.type === 'fallback').length, 0);
    // 次の頼みでは、もう一度言う
    const next = await r.ask([user('calc.js を直して'), said('直しました'), user('次は sum.js を作って')], { tools: TOOLS });
    assert.equal(next.filter((e) => e.type === 'fallback').length, 1);
  });

  test('**段取りの担当の 1 件は、狭く切った 1 つの仕事として選ぶ所に届く。**一人で最後まで行う作業は、そうでないものとして届く（対）', async () => {
    const about: unknown[] = [];
    const registry = new ProviderRegistry();
    registry.register(fakeInner());
    registry.register(new NetworkProvider(registry, () => ['p:small'], {
      coding: async (_inner, a) => { about.push(a); return { state: 'keep' }; },
    }));
    const orchestrator = new ChatOrchestrator(registry);
    const root = await tempDir('aas-coding-team-');
    const base = { system: 'test', tools: [readFileTool], root, maxTurns: 1, approve: async () => true };
    const team = new Team(orchestrator, { ...base, lanes: [{ id: 'coder', candidates: [NETWORK_MODEL_ID, 'p:small'], parallel: 1 }] });
    for await (const _ of team.run([{ id: 't1', laneId: 'coder', instruction: 'seed.txt を読んでください。' }], new AbortController().signal)) { /* 進みは見ない */ }
    assert.deepEqual(about, [{ narrow: true }]);
    about.length = 0;
    for await (const _ of new Agent(orchestrator, { ...base, candidates: [NETWORK_MODEL_ID, 'p:small'] }).run([user('seed.txt を読んでください。')], new AbortController().signal)) { /* 進みは見ない */ }
    assert.deepEqual(about, [undefined]);
  });

  test('**会話（ツールを渡さない問いかけ）と裏の問い合わせは、今までどおりのモデルが答える**（対）', async () => {
    let asked = 0;
    const r = await relay({ coding: async () => { asked += 1; return READY(); } });
    const events = await r.ask([user('こんにちは')]);
    await r.ask([user('要約して')], { tools: TOOLS, aux: true });
    assert.deepEqual(r.inner.asked, ['small', 'small']);
    assert.equal(events.filter((e) => e.type === 'fallback').length, 0);
    assert.equal(asked, 0, '作業でない頼みで、コードの作業に使うモデルを調べた');
  });

  test('置かなければ（今までどおり）、作業の頼みも普段のモデルが答える（対）', async () => {
    const r = await relay({});
    await r.ask([user('calc.js を直して')], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['small']);
  });

  test('使わない・置き換えないときは、何も言わずに普段のモデルで行う', async () => {
    for (const state of ['off', 'keep'] as const) {
      const r = await relay({ coding: async () => ({ state }) });
      const events = await r.ask([user('calc.js を直して')], { tools: TOOLS });
      assert.deepEqual(r.inner.asked, ['small']);
      assert.equal(events.filter((e) => e.type === 'fallback' || e.type === 'notice').length, 0);
    }
  });

  test('**速いメモリに入り切らないモデルでも断らずに回し、待ちが増えることを 1 行で言う**', async () => {
    const r = await relay({ coding: async () => ({ state: 'ready', candidate: 'p:coder', label: 'coder.gguf', fromSsd: true }) });
    const events = await r.ask([user('calc.js を直して')], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['coder']);
    assert.deepEqual(events.filter((e) => e.type === 'notice'), [{ type: 'notice', text: codingSsdNote('coder.gguf') }]);
    assert.match(codingSsdNote('coder.gguf'), /待ちが増えます/);
  });

  test('指名されたモデルを使えないときは、その頼みで一度だけ理由を言って、普段のモデルで続ける', async () => {
    const r = await relay({ coding: async () => ({ state: 'none', why: 'コードの作業に指名されたモデル（x.gguf）が置いてありません' }) });
    const events = await r.ask([user('calc.js を直して')], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['small']);
    assert.deepEqual(events.filter((e) => e.type === 'notice'),
      [{ type: 'notice', text: 'コードの作業に指名されたモデル（x.gguf）が置いてありません。今のモデルで続けます' }]);
    const more = await r.ask([user('calc.js を直して'), said('読みます'), nudge()], { tools: TOOLS });
    assert.equal(more.filter((e) => e.type === 'notice').length, 0);
  });

  test('調べる所が落ちても、頼みは落とさない（普段のモデルで続け、理由を言う）', async () => {
    const r = await relay({ coding: async () => { throw new Error('一覧を読めません'); } });
    const events = await r.ask([user('calc.js を直して')], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['small']);
    assert.match(events.flatMap((e) => (e.type === 'notice' ? [e.text] : [])).join(''), /調べられませんでした（一覧を読めません）/);
  });

  test('押し戻しで大きいモデルに回す道は、そのまま上に重なる（コードの作業に使うモデルの上で、さらに大きいモデルへ）', async () => {
    const seen: string[][] = [];
    const up = async (inner: readonly string[]): Promise<EscalateAnswer> => { seen.push([...inner]); return { state: 'ready', candidate: 'p:huge', label: 'huge.gguf' }; };
    const r = await relay({ coding: READY, escalate: up });
    await r.ask([user('直して'), said('直します'), nudge(), said('通りました'), nudge()], { tools: TOOLS });
    assert.deepEqual(r.inner.asked, ['huge']);
    assert.deepEqual(seen[0], ['p:coder', 'p:small'], '大きいモデルを選ぶ側に、コードの作業に使うモデルが今のモデルとして渡っていない');
  });
});

/** 中身の無い（疎な）.gguf。大きさだけが本物。 */
async function sparse(dir: string, name: string, bytes: number): Promise<void> {
  const fh = await open(join(dir, name), 'w');
  try { await fh.write('GGUF'); await fh.truncate(bytes); } finally { await fh.close(); }
}

function fakeLib() {
  return async () => ({
    getLlama: async () => ({
      loadModel: async (o: { onLoadProgress?: (d: number) => void }) => {
        o.onLoadProgress?.(1);
        return { dispose: async () => {}, createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }) };
      },
    }),
    LlamaChatSession: class { setChatHistory() {} async prompt() { return ''; } },
  });
}

describe('設定の API と画面', () => {
  const MB = 1024 ** 2;
  interface Answer { choice: string; models: string[]; state: string; model?: string; fit?: string; line: string; error?: string }
  async function withServer<T>(models: string, model: string | undefined, body: (base: string) => Promise<T>): Promise<T> {
    const server = new UiServer({
      config: {
        providers: [], candidates: [], runtime: { kind: 'inproc', modelsDir: models, ...(model ? { model } : {}) },
        agent: { root: await tempDir('aas-coding-root-'), approval: 'auto', verify: { enabled: false } }, initiative: { enabled: false },
      } as never,
      port: 0, inprocLoad: fakeLib() as never,
    });
    try { return await body((await server.start()).replace(/\/$/, '')); } finally { await server.stop(); }
  }
  const put = (base: string, choice: unknown) => fetch(`${base}/api/coding`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice }),
  });
  const saved = async (): Promise<unknown> => JSON.parse(await readFile(process.env.AAS_CONFIG!, 'utf8')).coding;

  test('既定はおまかせ。指名するとそのモデルと具合が見え、設定に書かれる。使わない・おまかせに戻す、も書かれる', async () => {
    const models = await tempDir('aas-coding-models-');
    await sparse(models, 'small.gguf', 1 * MB);
    await sparse(models, 'coder-big.gguf', 3 * MB);
    await withServer(models, 'small.gguf', async (base) => {
      const first = await (await fetch(`${base}/api/coding`)).json() as Answer;
      assert.equal(first.choice, 'auto');
      assert.deepEqual([...first.models].sort(), ['coder-big.gguf', 'small.gguf']);
      // 会話のモデルを指名してある（runtime.model）ので、おまかせでは置き換えない
      assert.equal(first.state, 'keep');
      assert.match(first.line, /会話のモデルを指名してあるので/);

      const named = await (await put(base, 'coder-big.gguf')).json() as Answer;
      assert.equal(named.choice, 'coder-big.gguf');
      assert.equal(named.state, 'ready');
      assert.equal(named.model, 'coder-big.gguf');
      assert.ok(['comfortable', 'slow', 'ssd'].includes(named.fit ?? ''), `具合が出ていません: ${named.fit}`);
      assert.match(named.line, /^コードの作業は coder-big\.gguf で行います。この PC での具合: (快適|遅い|SSD から読む)/);
      assert.deepEqual(await saved(), { model: 'coder-big.gguf' });

      const off = await (await put(base, 'off')).json() as Answer;
      assert.equal(off.choice, 'off');
      assert.equal(off.state, 'off');
      assert.deepEqual(await saved(), { enabled: false });

      const auto = await (await put(base, 'auto')).json() as Answer;
      assert.equal(auto.choice, 'auto');
      assert.equal(await saved(), undefined, 'おまかせに戻したのに、設定に残っている');
    });
  });

  test('置いて無いモデルの名前・形の違う頼みは断る（設定に書かない）', async () => {
    const models = await tempDir('aas-coding-models-bad-');
    await sparse(models, 'small.gguf', 1 * MB);
    await withServer(models, 'small.gguf', async (base) => {
      assert.equal((await put(base, 'nope.gguf')).status, 400);
      assert.equal((await put(base, 7)).status, 400);
      assert.equal(await saved(), undefined);
    });
  });

  test('会話のモデルを指名していないおまかせでは、今のモデルがいちばん大きいことが見える', async () => {
    const models = await tempDir('aas-coding-models-auto-');
    await sparse(models, 'small.gguf', 1 * MB);
    await sparse(models, 'big.gguf', 3 * MB);
    await withServer(models, undefined, async (base) => {
      const got = await (await fetch(`${base}/api/coding`)).json() as Answer;
      assert.equal(got.choice, 'auto');
      assert.ok(got.state === 'keep' || got.state === 'ready', got.state);
      assert.ok(got.line.length > 0);
    });
  });

  test('設定の画面に、選ぶ所と、結果を言う所が在る', async () => {
    const html = await readFile(join(import.meta.dirname, '..', 'src', 'ui', 'web', 'index.html'), 'utf8');
    const js = await readFile(join(import.meta.dirname, '..', 'src', 'ui', 'web', 'app.js'), 'utf8');
    assert.match(html, /<select id="codingChoice" aria-label="コードの作業に使うモデル">/);
    assert.match(html, /id="codingStatus"[^>]*role="status"/);
    assert.match(html, /<label[^>]*for="codingChoice"/);
    assert.match(js, /void loadCoding\(\);/);
    assert.match(js, /getJson\('\/api\/coding'\)/);
    // 保存できなかったら、選ぶ前に戻す
    assert.match(js, /sel\.value = before;/);
  });
});
