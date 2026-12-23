/**
 * 起動と設定の不具合（29 回目の調査）。
 *
 * - 設定の形が違うときは、素の TypeError ではなく直せる形（ConfigBroken）で断る
 * - 守りの一覧（harness.protectedPaths）を文字列一つで書いたら断る（一字ずつの型として入り、守りが黙って外れていた）
 * - runtime.kind の綴りの間違いを断る（黙って Ollama の口へ繋ぎに行っていた）
 * - runtime を書いていないとき、利用者が書いた手元の口の URL を書き換えない。無効にした口を付け替えない
 * - 有効な手元の口が無ければ、モデルを読み込んで候補を固定しない
 * - 常時ロード: VRAM が無い機械では一つだけ。表示は動かし方ごと。明示指定の provider: も外す
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { loadConfig, ConfigBroken, DEFAULT_CONFIG, wireInProc, type AasConfig } from '../src/config.ts';
import { withLocalCandidate, readyLocalModel } from '../src/core/local-ready.ts';
import { startWarmPool } from '../src/core/warm-setup.ts';
import { LlamaCppRuntime } from '../src/runtime/llamacpp.ts';
import type { LocalRuntime } from '../src/runtime/local-runtime.ts';

async function load(body: string): Promise<ReturnType<typeof loadConfig>> {
  const home = await tempDir('aas-startup-gaps-');
  const at = join(home, 'aas.config.json');
  await writeFile(at, body);
  const saved = { c: process.env.AAS_CONFIG, h: process.env.AAS_HOME, s: process.env.AAS_STATE_DIR };
  process.env.AAS_CONFIG = at;
  process.env.AAS_HOME = home;
  process.env.AAS_STATE_DIR = join(home, 'state');
  try {
    return loadConfig(home);
  } finally {
    for (const [k, v] of [['AAS_CONFIG', saved.c], ['AAS_HOME', saved.h], ['AAS_STATE_DIR', saved.s]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

describe('設定の形', () => {
  for (const [label, body] of [
    ['中身が null だけ', 'null'],
    ['providers が並びでない', '{"providers":{"ollama":{"kind":"openai-compatible"}}}'],
    ['providers の中に null', '{"providers":[null]}'],
    ['lane に candidates が無い', '{"agent":{"lanes":[{"id":"a","parallel":1}]}}'],
  ] as const) {
    test(`**${label}なら、直せる形で断る**（素の TypeError で起動ごと落とさない）`, async () => {
      await assert.rejects(load(body), (e) => e instanceof ConfigBroken, label);
    });
  }
  test('**lane の candidates が null でも、直せる形で断る**', async () => {
    await assert.rejects(load('{"agent":{"lanes":[{"id":"a","parallel":1,"candidates":null}]}}'), (e) => e instanceof ConfigBroken);
  });
  test('**null は「書いていない」と同じに扱う**（前から受けていた。画面の保存も null を書く）', async () => {
    const { config } = await load('{"runtime":null,"mcp":null,"agent":null,"harness":null,"candidates":null}');
    assert.equal(config.runtime?.kind, 'inproc');
  });
  test('**守りの一覧を文字列一つで書いたら断る**（一字ずつの型として入り、守りが黙って外れていた）', async () => {
    await assert.rejects(load('{"harness":{"protectedPaths":"secrets/**"}}'), (e) => e instanceof ConfigBroken);
  });
  for (const [name, body] of [
    ['agent.allowedCommands', '{"agent":{"allowedCommands":"npm"}}'],
    ['agent.allowedCommands', '{"agent":{"allowedCommands":[1]}}'],
    ['network.allowedHosts', '{"network":{"allowedHosts":"example.com"}}'],
    ['network.allowedHosts', '{"network":{"allowedHosts":[null]}}'],
    ['network', '{"network":"example.com"}'],
  ] as const) {
    test(`形の違う ${name} を、項目の名前を言って断る: ${body}`, async () => {
      await assert.rejects(load(body), (e) => e instanceof ConfigBroken && e.message.startsWith(`${name} `));
    });
  }
  test('正しい形と null の allowedCommands・allowedHosts は、今までどおり読む（対）', async () => {
    const { config } = await load('{"agent":{"allowedCommands":["npm"]},"network":{"allowedHosts":["example.com"]}}');
    assert.deepEqual([config.agent?.allowedCommands, config.network?.allowedHosts], [['npm'], ['example.com']]);
    await load('{"agent":{"allowedCommands":null},"network":{"allowedHosts":null}}'); // 投げれば落ちる
  });
  test('**runtime.kind の綴りの間違いを断る**', async () => {
    await assert.rejects(load('{"runtime":{"kind":"llama.cpp"}}'), (e) => e instanceof ConfigBroken && /inproc/.test(e.message));
  });
  test('正しい形は、今までどおり読む（対）', async () => {
    await load('{"harness":{"protectedPaths":["secrets/**"]},"runtime":{"kind":"none"}}'); // 投げれば落ちる
    const { config } = await load('{"harness":{"protectedPaths":["secrets/**"]}}');
    assert.deepEqual(config.harness?.protectedPaths, ['secrets/**']);
  });
});

describe('手元の口', () => {
  test('**runtime を書いていないとき、利用者が書いた手元の URL を書き換えない**', async () => {
    const { config } = await load(JSON.stringify({
      providers: [{ id: 'lmstudio', kind: 'openai-compatible', baseUrl: 'http://192.168.1.10:1234/v1', locality: 'local' }],
    }));
    assert.equal(config.providers.find((p) => p.id === 'lmstudio')?.baseUrl, 'http://192.168.1.10:1234/v1');
  });
  test('**既定の口を無効にしたら、付け替えない**（クラウドだけで使う）', async () => {
    const { config } = await load(JSON.stringify({
      providers: [
        { id: 'ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', locality: 'local', enabled: false },
        { id: 'claude', kind: 'anthropic', locality: 'cloud', apiKeyEnv: 'X' },
      ],
    }));
    const ollama = config.providers.find((p) => p.id === 'ollama');
    assert.equal(ollama?.baseUrl, 'http://localhost:11434/v1', `無効の口を付け替えた: ${JSON.stringify(config.providers)}`);
    assert.ok(!config.providers.some((p) => p.id === 'inproc'), JSON.stringify(config.providers));
  });
  test('既定の口は、今までどおり inproc に付け替える（対）', async () => {
    const { config } = await load(JSON.stringify({
      providers: [{ id: 'ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', locality: 'local' }],
    }));
    assert.ok(config.providers.some((p) => p.id === 'inproc' && /127\.0\.0\.1/.test(p.baseUrl ?? '')), JSON.stringify(config.providers));
  });

  // 読み込みに入ったかを数える（読み込んでいるモデルは無く、保存先に一つある）
  const fakeInproc = (touched: string[] = []): LocalRuntime => ({
    id: 'inproc',
    loaded: () => [],
    list: async () => { touched.push('list'); return [{ ref: 'a.gguf', sizeBytes: 1 }]; },
    backend: async () => { touched.push('backend'); return { gpu: false }; },
    ensureLoaded: async () => { touched.push('load'); return { baseUrl: 'http://x' }; },
    windowOf: () => undefined,
  }) as unknown as LocalRuntime;
  test('**有効な手元の口が無ければ、モデルを読み込んで候補を固定しない**', async () => {
    const touched: string[] = [];
    const config = {
      ...structuredClone(DEFAULT_CONFIG), runtime: { kind: 'inproc' },
      providers: [
        { id: 'ollama', kind: 'openai-compatible', baseUrl: 'http://x/v1', locality: 'local', enabled: false },
        { id: 'claude', kind: 'anthropic', locality: 'cloud' },
      ],
    } as AasConfig;
    const r = await readyLocalModel(config, fakeInproc(touched));
    assert.equal(r.config.candidates, undefined, `候補を固定した: ${JSON.stringify(r.config.candidates)}`);
    assert.deepEqual(touched, [], `読み込みに入った: ${touched.join(',')}`);
  });
  test('**既定の口を無効にして別の手元の口だけを書いたら、その口に GGUF の名前を付けない**', async () => {
    const touched: string[] = [];
    const config = {
      ...structuredClone(DEFAULT_CONFIG), runtime: { kind: 'inproc' },
      providers: [
        { id: 'ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', locality: 'local', enabled: false },
        { id: 'lmstudio', kind: 'openai-compatible', baseUrl: 'http://192.168.1.10:1234/v1', locality: 'local' },
      ],
    } as AasConfig;
    const r = await readyLocalModel(config, fakeInproc(touched));
    assert.equal(r.config.candidates, undefined, `別の口に名前を付けた: ${JSON.stringify(r.config.candidates)}`);
    assert.deepEqual(touched, []);
  });
  /*
   * 端末の側（`readyLocalModel`）は速いメモリの計画を渡していなかったので、GPU の無い PC で、画面と違う小さい方を読んだ（B-027）。
   * PC の側を固定する: 読む側は GPU を使わない、メモリは 4GB。大きさは一覧の値で渡し、大きいファイルは作らない
   */
  async function readOf(bigBytes: number, model?: string): Promise<string | undefined> {
    const MB = 1024 ** 2;
    const dir = await tempDir('aas-ready-b027-');
    const sizes: Record<string, number> = { 'big.gguf': bigBytes, 'small.gguf': MB };
    for (const name of Object.keys(sizes)) await writeFile(join(dir, name), 'GGUF');
    const read: string[] = [];
    const runtime = {
      ...fakeInproc(),
      list: async () => Object.entries(sizes).map(([ref, sizeBytes]) => ({ ref, sizeBytes })),
      backend: async () => ({ gpu: false, vramBytes: 0 }),
      ensureLoaded: async (ref: string) => { read.push(ref); return { baseUrl: 'http://x' }; },
    } as unknown as LocalRuntime;
    const { config } = await load('{}');
    config.runtime = { ...config.runtime, kind: 'inproc', modelsDir: dir, ...(model ? { model } : {}) };
    const before = process.env.AAS_TEST_RAM_BYTES;
    process.env.AAS_TEST_RAM_BYTES = String(4096 * MB);
    try {
      const r = await readyLocalModel(config, runtime);
      assert.equal(r.why, undefined);
    } finally {
      if (before === undefined) delete process.env.AAS_TEST_RAM_BYTES; else process.env.AAS_TEST_RAM_BYTES = before;
    }
    assert.equal(read.length, 1, `読んだのは 1 つのはず: ${read.join(',')}`);
    return read[0];
  }
  test('B-027: 何も選んでいなければ、速いメモリに丸ごと入るいちばん大きいモデルを読む（画面と同じ）', async () => {
    assert.equal(await readOf(4 * 1024 ** 2), 'big.gguf');
  });
  test('B-027: 速いメモリに入り切らない大きいモデルは読まず、指名したモデルはそのまま読む', async () => {
    assert.equal(await readOf(3000 * 1024 ** 2), 'small.gguf');
    assert.equal(await readOf(4 * 1024 ** 2, 'small.gguf'), 'small.gguf');
  });
  test('**番号を選び直して呼び直したら、inproc の口の繋ぎ先もその番号になる**', async () => {
    const { config } = await load('{}');
    config.runtime!.basePort = 4999;
    wireInProc(config);
    const own = config.providers.find((p) => p.id === 'inproc');
    assert.equal(own?.baseUrl, 'http://127.0.0.1:4999/v1', `古い番号のまま: ${own?.baseUrl}`);
  });
  test('**繋ぎ先を書かずに置いた inproc の口は、繋ぎ先を埋める**', async () => {
    const { config } = await load('{"providers":[{"id":"inproc","kind":"openai-compatible","locality":"local"}]}');
    assert.match(config.providers.find((p) => p.id === 'inproc')?.baseUrl ?? '', /127\.0\.0\.1/);
  });
  test('**inproc の口があれば、それに名前を付ける**（利用者が別に書いた手元の口に付けない）', () => {
    const config = {
      ...structuredClone(DEFAULT_CONFIG),
      providers: [
        { id: 'lmstudio', kind: 'openai-compatible', baseUrl: 'http://192.168.1.10:1234/v1', locality: 'local' },
        { id: 'inproc', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:4177/v1', locality: 'local' },
      ],
    } as AasConfig;
    assert.deepEqual(withLocalCandidate(config, 'a.gguf').candidates, ['inproc:a.gguf']);
  });
});

describe('常時ロード', () => {
  function fakeLlama(refs: string[]) {
    const loaded: string[] = [];
    const rt = Object.create(LlamaCppRuntime.prototype) as LlamaCppRuntime;
    Object.assign(rt, {
      list: async () => refs.map((ref) => ({ ref })),
      planFor: () => ({ vramUsedBytes: 0 }),
      ensureLoaded: async (ref: string) => { loaded.push(ref); return { baseUrl: 'http://x' }; },
      unload: async (ref: string) => { loaded.splice(loaded.indexOf(ref), 1); },
      loaded: () => [...loaded],
    });
    return { rt, loaded };
  }
  const config = (warm: Record<string, unknown> = {}) => ({
    ...structuredClone(DEFAULT_CONFIG), runtime: { kind: 'llamacpp', warm },
    providers: [{ id: 'llamacpp', kind: 'openai-compatible', baseUrl: 'http://x/v1', locality: 'local' }],
  }) as AasConfig;
  test('**VRAM が無い機械では、一つだけ温める**（候補を全部システムの記憶へ温めない）', async () => {
    const { rt, loaded } = fakeLlama(['a.gguf', 'b.gguf', 'c.gguf']);
    await startWarmPool(config(), rt, { vramBytes: 0 } as never, ['llamacpp:a.gguf', 'llamacpp:b.gguf', 'llamacpp:c.gguf']);
    assert.ok(loaded.length <= 1, `温めすぎた: ${loaded.join(',')}`);
  });
  test('**明示指定の provider: も外して照らす**', async () => {
    const { rt } = fakeLlama(['x.gguf']);
    const r = await startWarmPool(config({ preload: ['llamacpp:x.gguf'] }), rt, { vramBytes: 8e9 } as never, []);
    assert.ok(!r.notes.some((n) => /見つかりませんでした/.test(n)), r.notes.join(' / '));
  });
  test('**inproc では、Ollama の名前を出さない**', async () => {
    const r = await startWarmPool({ ...config(), runtime: { kind: 'inproc' } } as AasConfig,
      { id: 'inproc' } as unknown as LocalRuntime, { vramBytes: 0 } as never, []);
    assert.ok(!r.notes.some((n) => /Ollama/.test(n)), r.notes.join(' / '));
  });
});
