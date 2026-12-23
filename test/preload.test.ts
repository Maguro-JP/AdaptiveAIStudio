/**
 * 起動したら裏でモデルを読んでおく（常時ロード）。
 *
 * 送るときに読み始めると、最初の送信で数分待つ。先に読んでおけば、
 * 送った瞬間から答えに入れる。読んでいる最中に送っても二重には読まず、
 * 読めたら答える。`runtime.warm.enabled: false` なら読まない。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { totalmem } from 'node:os';
import { tempDir } from './tmp.ts';
import { until } from './until.ts';

const dir = await tempDir('aas-preload-');
process.env.AAS_HOME = dir;
process.env.AAS_STATE_DIR = join(dir, 'state');
const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

function mockLib(gate: Promise<void>, counter: { loads: number }) {
  return async () => ({
    getLlama: async () => ({
      loadModel: async () => {
        counter.loads++;
        await gate;
        return { createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }) };
      },
    }),
    LlamaChatSession: class {
      setChatHistory() {}
      async prompt(_t: string, o: { onTextChunk?: (t: string) => void } = {}) {
        for (const ch of [...'先に読んでおいた']) o.onTextChunk?.(ch);
        return '先に読んでおいた';
      }
    },
  });
}

async function build(opts: { gate: Promise<void>; counter: { loads: number }; warm?: { enabled: boolean } }) {
  const models = await tempDir('aas-preload-models-');
  await writeFile(join(models, 'a.gguf'), 'GGUF');
  const port = await freePort();
  const s = new UiServer({
    port: 0, inprocLoad: mockLib(opts.gate, opts.counter),
    config: {
      ...DEFAULT_CONFIG,
      providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a.gguf'] }],
      candidates: ['local:a.gguf'],
      runtime: { kind: 'inproc', modelsDir: models, basePort: port, ...(opts.warm ? { warm: opts.warm } : {}) },
      initiative: { enabled: false },
    } as typeof DEFAULT_CONFIG,
  });
  const base = (await s.start()).replace(/\/$/, '');
  return { s, base };
}

async function sendHi(base: string): Promise<{ status: number; body: { loading?: boolean; conversationId?: string } }> {
  const r = await fetch(`${base}/api/send`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'こんにちは' }),
  });
  return { status: r.status, body: await r.json() as { loading?: boolean; conversationId?: string } };
}

async function answered(base: string, id: string): Promise<boolean> {
  const m = await (await fetch(`${base}/api/conversations/messages?id=${id}`)).json() as { messages: { role: string }[] };
  return m.messages.some((x) => x.role === 'assistant');
}

describe('起動したら裏で読んでおく', () => {
  test('送っていなくても読む。読めたあとの送りは、読み込みを待たない', async () => {
    const counter = { loads: 0 };
    const { s, base } = await build({ gate: Promise.resolve(), counter });
    try {
      await s.preload();
      assert.equal(counter.loads, 1, '起動時に読んでいない');
      const r = await sendHi(base);
      assert.equal(r.status, 202);
      assert.equal(r.body.loading, false, '読めているのに、読み込みからやり直している');
      await until(() => answered(base, r.body.conversationId!), '答えが返る');
      assert.equal(counter.loads, 1, '二度読んでいる');
    } finally {
      await s.stop();
    }
  });

  test('読んでいる最中に送っても、二重には読まず、読めたら答える', async () => {
    const counter = { loads: 0 };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const { s, base } = await build({ gate, counter });
    // 記録は、このファイルのテストで共有している。前のテストが言った分を引く。
    const log = join(dir, 'state', 'logs', 'ui.log');
    const said = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter((l) => l.includes('モデルを読み込んでいます: a.gguf')).length;
    const before = await said();
    try {
      const warming = s.preload();
      await until(() => counter.loads === 1, '読み始める');
      const r = await sendHi(base);
      assert.equal(r.status, 202, '読んでいる最中の送りを断っている');
      release();
      await warming;
      await until(() => answered(base, r.body.conversationId!), '読めたら答える');
      assert.equal(counter.loads, 1, '送りが、起動時の読み込みと別にもう一度読んでいる');
      // 読む側（runtime）が同じ読み込みをまとめるので、数は 1 のまま。
      // 画面側が二度「読み込んでいます」と言っていないかは、記録で見る。
      // 二度言うと、二つ目の「まだ読み込んでいます」が 10 秒ごとに流れ続ける。
      await until(async () => (await said()) - before >= 1, '記録に残る');
      assert.equal((await said()) - before, 1, '読み込んでいます、と二度言っている（送りが起動時の読み込みを待っていない）');
    } finally {
      await s.stop();
    }
  });

  test('warm.enabled: false なら、頼まれるまで読まない（対）', async () => {
    const counter = { loads: 0 };
    const { s, base } = await build({ gate: Promise.resolve(), counter, warm: { enabled: false } });
    try {
      await s.preload();
      assert.equal(counter.loads, 0, '切っているのに読んでいる');
      const r = await sendHi(base);
      assert.equal(r.status, 202);
      assert.equal(r.body.loading, true);
      await until(() => answered(base, r.body.conversationId!), '頼まれてから読んで答える');
      assert.equal(counter.loads, 1);
    } finally {
      await s.stop();
    }
  });
});

describe('llama.cpp の道も、起動の裏で読んでおく', () => {
  const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-llama-server.mjs');

  async function buildLlama(warm?: { enabled: boolean }) {
    const models = await tempDir('aas-preload-models-');
    await writeFile(join(models, 'a-7b.gguf'), 'GGUF');
    const port = await freePort();
    const s = new UiServer({
      port: 0,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a-7b.gguf'] }],
        candidates: ['local:a-7b.gguf'],
        runtime: {
          kind: 'llamacpp', command: process.execPath, commandArgs: [FAKE],
          modelsDir: models, basePort: port, ...(warm ? { warm } : {}),
        },
        initiative: { enabled: false },
      } as typeof DEFAULT_CONFIG,
    });
    const base = (await s.start()).replace(/\/$/, '');
    return { s, base, port };
  }

  async function llamaAnswers(port: number): Promise<boolean> {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(1500) });
      return r.ok;
    } catch { return false; }
  }

  test('送っていなくても llama-server が読み終えている', async () => {
    const { s, port } = await buildLlama();
    try {
      assert.equal(await llamaAnswers(port), false, '読む前から答えている');
      await s.preload();
      assert.equal(await llamaAnswers(port), true, '起動時に読んでいない（最初の送信で読む形のまま）');
    } finally {
      await s.stop();
    }
  });

  test('warm.enabled: false なら llama.cpp も読まない（対）', async () => {
    const { s, port } = await buildLlama({ enabled: false });
    try {
      await s.preload();
      assert.equal(await llamaAnswers(port), false, '切っているのに読んでいる');
    } finally {
      await s.stop();
    }
  });

  test('warm.enabled: false でも、最初の送信で llama-server が立つ', async () => {
    const { s, base, port } = await buildLlama({ enabled: false });
    try {
      await s.preload();
      assert.equal(await llamaAnswers(port), false, '前提: 切っているので、まだ立っていない');
      const r = await sendHi(base);
      assert.equal(r.status, 202);
      assert.equal(r.body.loading, true, '読んでいないのに読み込み無しで進めている（繋ぎ先に何も居ないまま会話が始まる）');
      await until(() => llamaAnswers(port), '送りが llama-server を起こす');
    } finally {
      await s.stop();
    }
  });

  test('GGUF が1つも無いとき、先読みが黙って終わらず理由を言う', async () => {
    // 保存先は既定の場所（AAS_HOME/models）。保存した設定と食い違っている
    // 場合は、そちらの理由が先に出る（ready-saved の試験が見る範囲）。
    // ここは、食い違いの無い初回起動の形で「GGUF が無い」こと自体を見る。
    const port = await freePort();
    const s = new UiServer({
      port: 0,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a-7b.gguf'] }],
        candidates: ['local:a-7b.gguf'],
        runtime: {
          kind: 'llamacpp', command: process.execPath, commandArgs: [FAKE],
          modelsDir: join(dir, 'models'), basePort: port,
        },
        initiative: { enabled: false },
      } as typeof DEFAULT_CONFIG,
    });
    await s.start();
    const log = join(dir, 'state', 'logs', 'ui.log');
    const before = (await readFile(log, 'utf8').catch(() => '')).length;
    try {
      await s.preload();
      await until(async () => {
        const text = (await readFile(log, 'utf8').catch(() => '')).slice(before);
        return /GGUF がありません/.test(text);
      }, 'GGUF が無いことが流れに出る');
    } finally {
      await s.stop();
    }
  });
});

describe('温めるモデルは、候補で決めたものに合わせる', () => {
  const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-llama-server.mjs');

  async function twoModels() {
    const models = await tempDir('aas-preload-models-');
    await writeFile(join(models, 'a-7b.gguf'), 'GGUF');
    await writeFile(join(models, 'b-32b.gguf'), 'GGUF');
    return models;
  }

  async function buildLlamaTwo(opts: { candidates?: string[]; runtimeModel?: string }) {
    const models = await twoModels();
    const port = await freePort();
    const s = new UiServer({
      port: 0,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a-7b.gguf', 'b-32b.gguf'] }],
        ...(opts.candidates ? { candidates: opts.candidates } : {}),
        runtime: {
          kind: 'llamacpp', command: process.execPath, commandArgs: [FAKE],
          modelsDir: models, basePort: port, ...(opts.runtimeModel ? { model: opts.runtimeModel } : {}),
        },
        initiative: { enabled: false },
      } as typeof DEFAULT_CONFIG,
    });
    await s.start();
    return { s, port };
  }

  async function warmedModel(port: number): Promise<string | undefined> {
    const r = await fetch(`http://127.0.0.1:${port}/v1/models`);
    const body = await r.json() as { received?: { model?: string } };
    return body.received?.model;
  }

  test('候補で小さい方を決めてあると、runtime.model の大きい方ではなく、候補の方を温める', async () => {
    const { s, port } = await buildLlamaTwo({ candidates: ['local:a-7b.gguf'], runtimeModel: 'b-32b.gguf' });
    try {
      await s.preload();
      const warmed = await warmedModel(port);
      assert.ok(warmed?.endsWith('a-7b.gguf'), `候補の a-7b.gguf を温めずに ${warmed} を温めている（会話は候補のモデルで進むので、温めた方は使われない）`);
    } finally {
      await s.stop();
    }
  });

  test('候補と runtime.model が同じなら、そのまま温める（対）', async () => {
    const { s, port } = await buildLlamaTwo({ candidates: ['local:b-32b.gguf'], runtimeModel: 'b-32b.gguf' });
    try {
      await s.preload();
      const warmed = await warmedModel(port);
      assert.ok(warmed?.endsWith('b-32b.gguf'), `b-32b.gguf を温めていない: ${warmed}`);
    } finally {
      await s.stop();
    }
  });

  test('候補が無ければ、runtime.model を温める（対）', async () => {
    const { s, port } = await buildLlamaTwo({ runtimeModel: 'b-32b.gguf' });
    try {
      await s.preload();
      const warmed = await warmedModel(port);
      assert.ok(warmed?.endsWith('b-32b.gguf'), `runtime.model の b-32b.gguf を温めていない: ${warmed}`);
    } finally {
      await s.stop();
    }
  });

  /** GPU の無い機械で、小さい方（a-7b）と大きい方（b-32b）を置き、先読みか最初の送信のどちらかで読ませて、読んだモデルの名前を返す。 */
  async function readBy(how: 'warm' | 'send', runtimeModel?: string): Promise<string> {
    const models = await twoModels();
    await writeFile(join(models, 'b-32b.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(1024 ** 2)]));
    // 機械の側を固定する: GPU なし。本物の機械の GPU で結果を変えない
    const state = await tempDir('aas-preload-b028-state-');
    await writeFile(join(state, 'machine.json'), JSON.stringify({
      vramBytes: 0, ramBytes: totalmem(), ramBandwidthBytesPerSec: 40 * 1024 ** 3, vramBandwidthBytesPerSec: 0,
      bandwidthEstimated: true, detectedAt: Date.now(),
    }));
    const before = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = state;
    const port = await freePort();
    const s = new UiServer({
      port: 0,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a-7b.gguf', 'b-32b.gguf'] }],
        runtime: {
          kind: 'llamacpp', command: process.execPath, commandArgs: [FAKE],
          modelsDir: models, basePort: port, warm: { enabled: how === 'warm' }, ...(runtimeModel ? { model: runtimeModel } : {}),
        },
        initiative: { enabled: false },
      } as typeof DEFAULT_CONFIG,
    });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      if (how === 'warm') await s.preload();
      else assert.equal((await sendHi(base)).status, 202);
      let got: string | undefined;
      // llama-server が立つまでは繋がらない。その間は「まだ」として待ち、待ち切れなかったときに、最後の様子も言う
      let last = 'まだ返事が無い';
      try {
        await until(async () => {
          try { got = await warmedModel(port); last = '返事に、読んだモデルの名前が無い'; } catch (e) { last = `繋がらない（${String(e)}）`; }
          return got !== undefined;
        }, 'llama-server が読み終える');
      } catch (e) {
        throw new Error(`${e instanceof Error ? e.message : String(e)}。最後の様子: ${last}`);
      }
      return basename(got!);
    } finally {
      await s.stop();
      if (before === undefined) delete process.env.AAS_STATE_DIR;
      else process.env.AAS_STATE_DIR = before;
    }
  }

  test('B-028: 名前で決めたモデルが手元に無いとき、先読みと最初の送信が同じモデルを読む', async () => {
    const sent = await readBy('send', 'gone.gguf');
    const warmed = await readBy('warm', 'gone.gguf');
    assert.equal(warmed, sent, `先読みは ${warmed}、最初の送信は ${sent} を読んだ`);
  });

  test('B-028: 名前で決めていなければ、どちらも速いメモリに丸ごと入るうちの大きい方を読む（対）', async () => {
    assert.equal(await readBy('send'), 'b-32b.gguf');
    assert.equal(await readBy('warm'), 'b-32b.gguf');
  });

  test('inproc でも、候補で決めた方を読む（runtime.model と食い違うとき）', async () => {
    const models = await twoModels();
    const port = await freePort();
    const paths: string[] = [];
    const capturingLib = async () => ({
      getLlama: async () => ({
        loadModel: async (o: { modelPath: string }) => {
          paths.push(o.modelPath);
          return { createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }) };
        },
      }),
      LlamaChatSession: class {
        setChatHistory() {}
        async prompt() { return 'ok'; }
      },
    });
    const s = new UiServer({
      port: 0, inprocLoad: capturingLib,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a-7b.gguf', 'b-32b.gguf'] }],
        candidates: ['local:a-7b.gguf'],
        runtime: { kind: 'inproc', modelsDir: models, basePort: port, model: 'b-32b.gguf' },
        initiative: { enabled: false },
      } as typeof DEFAULT_CONFIG,
    });
    await s.start();
    try {
      await s.preload();
      // 製品は path.join で組んだその OS の区切りのフルパスを渡す（Windows は \）。名前は basename で取る
      assert.deepEqual(paths.map((p) => basename(p)), ['a-7b.gguf'],
        `候補の a-7b.gguf ではなく ${JSON.stringify(paths)} を読んでいる`);
    } finally {
      await s.stop();
    }
  });
});

describe('読んでいる最中だと、状態の口が言う', () => {
  test('読んでいる間は loading が付き、読めたら消える', async () => {
    const counter = { loads: 0 };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const { s, base } = await build({ gate, counter });
    try {
      const warming = s.preload();
      await until(() => counter.loads === 1, '読み始める');
      const mid = await (await fetch(`${base}/api/info`)).json() as { loading?: { ref: string; seconds: number } };
      assert.equal(mid.loading?.ref, 'a.gguf', '読んでいるのに言わない');
      release();
      await warming;
      const after = await (await fetch(`${base}/api/info`)).json() as { loading?: unknown };
      assert.equal(after.loading, undefined, '読めたのに、まだ読んでいると言う');
    } finally {
      await s.stop();
    }
  });
});
