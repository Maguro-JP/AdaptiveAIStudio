/**
 * 画面の道で、実際に開いた窓が Session に届くこと（llama.cpp の道）。
 *
 * これまで窓の写し込みは inproc 専用で、llama.cpp の道では
 * `Session.contextTokens` が設定の `desiredContext` のまま固定されていた。
 * プランナが機械に合わせて窓を縮めても（希望 32768 → 実際に開く窓は
 * プランナの計画どおり）、土台は希望値で見積り続け、入らない依頼を
 * llama-server へ送り続けていた（報告書 AdaptiveAIStudio #1）。
 *
 * 効きどころは二つ:
 *   - モデルを読む**前に**組んだ土台でも、読んだ後に実際の窓へ追随すること
 *     （画面は開いた時点で土台を組む。組み直しは候補が欠けたときだけ）。
 *   - その数字が、プランナが実際に開いた窓と一致すること。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UiServer } from '../src/ui/server.ts';
import { DEFAULT_CONFIG, type AasConfig } from '../src/config.ts';
import { LlamaCppRuntime } from '../src/runtime/llamacpp.ts';
import { MachineCache } from '../src/runtime/machine.ts';
import { stateDir } from '../src/core/autopilot-setup.ts';
import { tempDir } from './tmp.ts';

const here = join(fileURLToPath(import.meta.url), '..');
const FAKE = join(here, 'fixtures', 'fake-llama-server.mjs');
const REF = 'qwen2.5-coder-32b.gguf';

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

describe('llama.cpp の道で、開いた窓が土台に届く', () => {
  test('読む前に組んだ土台が、プランナの縮めた窓に追随する', async () => {
    const models = await tempDir('aas-window-ui-');
    await writeFile(join(models, REF), 'GGUF');
    const port = await freePort();

    // プランナがこの機械で実際に開く窓（土台の届く先の正解）。
    const machine = await new MachineCache(join(stateDir(), 'machine.json')).get();
    const probe = new LlamaCppRuntime({
      command: process.execPath, commandArgs: [FAKE], modelsDir: models, machine,
      desiredContext: 32768,
    });
    const planned = probe.planFor(REF);
    assert.ok(planned, '計画が引けない');
    assert.ok(planned.contextLength < 32768,
      `この試験は「縮む」機械でなければ意味が無い（計画: ${planned.contextLength}）`);

    const server = new UiServer({
      port: 0,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{
          id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`,
          locality: 'local', models: [REF],
        }],
        candidates: [`local:${REF}`],
        runtime: {
          kind: 'llamacpp', command: process.execPath, commandArgs: [FAKE],
          modelsDir: models, basePort: port, desiredContext: 32768,
        },
      } as AasConfig,
    });
    await server.start();
    try {
      // **先に土台を組む。**画面は開いた時点で組むので、モデルを読む前の
      // 土台が残るのが普通の順序。ここで希望値しか見えていないこと自体は
      // 悪くない（まだ開いていない）。問題は、開いた後もそのままなこと。
      const session = await server.session();
      assert.equal(session.contextTokens, 32768, '開く前から実際の窓を名乗っている');

      // 起動時の読み込み（llama.cpp の道）で、プランナの計画どおりに開く。
      await server.preload();

      // 組み直しは起きていない（候補は欠けていない）。それでも実際の窓に追随する。
      const after = await server.session();
      assert.equal(after, session, '土台が組み直しで入れ替わっている（追随でなく作り直しで誤魔化している）');
      assert.equal(after.contextTokens, planned.contextLength,
        `開いた窓（${planned.contextLength}）でなく見積り（32768）のまま送ろうとしている`);
    } finally {
      await server.stop();
    }
  });
});
