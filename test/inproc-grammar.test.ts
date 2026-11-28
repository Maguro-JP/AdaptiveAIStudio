/**
 * 同じプロセスで動くモデルは、`response_format` の JSON Schema から文法を作って渡す（答えの形を縛る）。
 * ツールを渡すときは縛らない。文法を作れないライブラリ・作るのに落ちたときは、縛らずに答える。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { tempDir } from './tmp.ts';
import { InProcRuntime } from '../src/runtime/inproc.ts';

const SCHEMA = { type: 'array', items: { type: 'string' } };

function fakeLib(seen: unknown[], made: unknown[], grammar: 'ok' | 'none' | 'throws') {
  return async () => ({
    getLlama: async () => ({
      loadModel: async () => ({
        createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }),
      }),
      ...(grammar === 'none' ? {} : {
        createGrammarForJsonSchema: async (s: unknown) => {
          if (grammar === 'throws') throw new Error('作れない');
          made.push(s);
          return { grammarOf: s };
        },
      }),
    }),
    LlamaChatSession: class {
      setChatHistory() {}
      async prompt(_t: string, o: { grammar?: unknown; onTextChunk?: (t: string) => void } = {}) {
        seen.push(o.grammar);
        o.onTextChunk?.('["a"]');
        return '["a"]';
      }
    },
  });
}

async function ask(grammar: 'ok' | 'none' | 'throws', body: Record<string, unknown>): Promise<{ seen: unknown[]; made: unknown[]; status: number }> {
  const seen: unknown[] = [];
  const made: unknown[] = [];
  const dir = await tempDir('aas-inproc-grammar-');
  await writeFile(join(dir, 'm.gguf'), 'GGUF');
  const rt = new InProcRuntime({ modelsDir: dir, port: 0, load: fakeLib(seen, made, grammar) });
  try {
    const { baseUrl } = await rt.ensureLoaded('m.gguf');
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm.gguf', stream: false, messages: [{ role: 'user', content: '挙げて' }], ...body }),
    });
    await res.text();
    return { seen, made, status: res.status };
  } finally {
    await rt.shutdown();
  }
}

const shaped = { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: SCHEMA } } };

test('JSON Schema があれば、文法を作って渡す', async () => {
  const r = await ask('ok', shaped);
  assert.equal(r.status, 200);
  assert.deepEqual(r.made, [SCHEMA]);
  assert.deepEqual(r.seen, [{ grammarOf: SCHEMA }]);
});

test('JSON Schema が無ければ、文法を渡さない（対）', async () => {
  const r = await ask('ok', {});
  assert.deepEqual(r.made, []);
  assert.deepEqual(r.seen, [undefined]);
});

test('文法を作れないライブラリ・作るのに落ちたときは、縛らずに答える', async () => {
  for (const g of ['none', 'throws'] as const) {
    const r = await ask(g, shaped);
    assert.equal(r.status, 200);
    assert.deepEqual(r.seen, [undefined]);
  }
});
