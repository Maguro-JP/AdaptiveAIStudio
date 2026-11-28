/**
 * KV の型の既定は Q8_0（利用者の決め、docs/DECISIONS.md「KV を Q8_0 に下げる」）。
 * - inproc は createContext に Q8_0（K と V の両方）を渡す。会話の口も補助の口も
 * - 設定で f16 に戻すと、何も渡さない（ライブラリの既定の f16）
 * - 配置の計画と fitWindow は、Q8_0 の大きさ（f16 の 34/64）で KV を数える
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';

process.env.AAS_STATE_DIR = await tempDir('aas-kv-type-');
const { planPlacement, DEFAULT_KV_CACHE_TYPE, KV_CACHE_RATIO } = await import('../src/runtime/placement.ts');
const { InProcRuntime, fitWindow, kvCacheOptions } = await import('../src/runtime/inproc.ts');

test('KV の既定の型は Q8_0、f16 に対する比は 34/64', () => {
  assert.equal(DEFAULT_KV_CACHE_TYPE, 'q8_0');
  assert.equal(KV_CACHE_RATIO.q8_0, 34 / 64);
  assert.equal(KV_CACHE_RATIO.f16, 1);
  assert.deepEqual(kvCacheOptions(), { experimentalKvCacheKeyType: 'Q8_0', experimentalKvCacheValueType: 'Q8_0' });
  assert.deepEqual(kvCacheOptions('f16'), {});
});

test('配置の計画は、既定で Q8_0 の大きさで KV を数える（f16 と比べる）', () => {
  const model = { ref: 'm.gguf', fileBytes: 400 * 1024 ** 2, layers: 28, trainedContext: 40_960, kvBytesPerToken: 114_688, downloaded: true };
  const machine = { ramBytes: 64 * 1024 ** 3, cores: 8, gpus: [] };
  const q8 = planPlacement(model, machine, { context: 8192, sequences: 2 });
  const f16 = planPlacement({ ...model, kvCacheType: 'f16' as const }, machine, { context: 8192, sequences: 2 });
  assert.equal(q8.contextSize, f16.contextSize);
  assert.equal(f16.ramBytes - q8.ramBytes, 114_688 * (1 - 34 / 64) * 8192 * 2, 'KV の差だけ減る');
});

test('fitWindow も、既定で Q8_0 の大きさで数える（同じ記憶に倍近く広く開ける）', () => {
  const base = { trained: 131_072, layers: 32, heads: 32, kvHeads: 8, headDim: 128, weightBytes: 0, ramBytes: 4 * 1024 ** 3, floor: 1024, max: 131_072 };
  const q8 = fitWindow(base);
  const f16 = fitWindow({ ...base, kvCacheType: 'f16' });
  assert.ok(q8.window > f16.window, `q8 ${q8.window} > f16 ${f16.window}`);
});

function fakeLib() {
  const contexts: Record<string, unknown>[] = [];
  const load = async () => ({
    getLlama: async () => ({
      loadModel: async () => ({
        createContext: async (o: Record<string, unknown> = {}) => {
          contexts.push(o);
          return { getSequence: () => ({}), dispose: async () => undefined };
        },
      }),
    }),
    LlamaChatSession: class {
      setChatHistory() { /* 使わない */ }
      async prompt(text: string) { return `答え(${text})`; }
    },
  });
  return { load, contexts };
}

async function askAux(url: string, ref: string): Promise<void> {
  await fetch(`${url}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-aux': '1' },
    body: JSON.stringify({ model: ref, stream: false, messages: [{ role: 'user', content: '一' }] }),
  }).then((r) => r.text());
}

test('inproc は、会話の口にも補助の口にも Q8_0 を渡す', async () => {
  const dir = await tempDir('aas-kv-q8-');
  await writeFile(join(dir, 'a.gguf'), 'x');
  const { load, contexts } = fakeLib();
  const rt = new InProcRuntime({ modelsDir: dir, port: 0, load, sequences: 1, contextSize: 4096 });
  try {
    const { baseUrl } = await rt.ensureLoaded('a.gguf');
    await askAux(baseUrl, 'a.gguf');
    assert.equal(contexts.length, 2);
    for (const c of contexts) {
      assert.equal(c.experimentalKvCacheKeyType, 'Q8_0');
      assert.equal(c.experimentalKvCacheValueType, 'Q8_0');
    }
  } finally {
    await rt.shutdown();
  }
});

test('設定で f16 に戻すと、KV の型を渡さない（ライブラリの既定の f16）', async () => {
  const dir = await tempDir('aas-kv-f16-');
  await writeFile(join(dir, 'a.gguf'), 'x');
  const { load, contexts } = fakeLib();
  const rt = new InProcRuntime({ modelsDir: dir, port: 0, load, sequences: 1, contextSize: 4096, kvCacheType: 'f16' });
  try {
    const { baseUrl } = await rt.ensureLoaded('a.gguf');
    await askAux(baseUrl, 'a.gguf');
    assert.equal(contexts.length, 2);
    for (const c of contexts) {
      assert.equal('experimentalKvCacheKeyType' in c, false);
      assert.equal('experimentalKvCacheValueType' in c, false);
    }
  } finally {
    await rt.shutdown();
  }
});
