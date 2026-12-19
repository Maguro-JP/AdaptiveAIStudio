import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { formatCatalog, lookupCatalog } from '../src/runtime/model-catalog.ts';

const supportedTag = 'qwen3.6:35b-a3b-coding';

test('Ollama の配布一覧と初期設定が MLX 専用タグを Windows 向けに案内しない', () => {
  const catalog = formatCatalog('ollama');
  const entry = lookupCatalog('qwen3.6-coding-35b');
  assert.equal(entry?.ollama, supportedTag);
  assert.ok(catalog.includes(supportedTag));
  assert.doesNotMatch(catalog, /coding-nvfp4/);
  assert.deepEqual(DEFAULT_CONFIG.providers?.find((p) => p.id === 'ollama')?.models,
    ['qwen3.5:9b', supportedTag]);
});

test('llama.cpp の GGUF と初回の軽いモデルは変えない', () => {
  const entry = lookupCatalog('qwen3.6-coding-35b');
  assert.equal(entry?.repo, 'unsloth/Qwen3.6-35B-A3B-GGUF');
  assert.equal(lookupCatalog('qwen3.5-4b')?.ollama, 'qwen3.5:4b');
});
