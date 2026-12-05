/**
 * sweep（`scripts/sweep.mjs --no-model`）で使うデータの場所（`scripts/sweep-home.mjs`）。
 *
 * `scripts/check.mjs` はこの場所で画面を起こす。本体はモデルが一つも無いと推奨のモデルを取りに行くので、
 * 配布元へ繋がる機械では押している途中にモデルが置かれ、「モデルが無いとき」の確かめが 3 件落ちていた
 * （2026-12-02）。その設定を、本体と同じ読み方（`loadConfig`）で読んで、取りに行かないことと、
 * ほかは設定が無いときと同じ既定で起きることを見る。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型を持たない script を、そのまま呼んで確かめる。
import { prepareSweepHome } from '../scripts/sweep-home.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** データの場所と設定の場所を入れ替えて、本体と同じ読み方で設定を読む。 */
async function loadWith(home: string, config: string) {
  const { loadConfig } = await import('../src/config.ts');
  const saved = { home: process.env.AAS_HOME, config: process.env.AAS_CONFIG };
  process.env.AAS_HOME = home;
  process.env.AAS_CONFIG = config;
  try {
    return loadConfig(home).config;
  } finally {
    if (saved.home === undefined) delete process.env.AAS_HOME; else process.env.AAS_HOME = saved.home;
    if (saved.config === undefined) delete process.env.AAS_CONFIG; else process.env.AAS_CONFIG = saved.config;
  }
}

test('sweep で使うデータの場所は、モデルを取りに行かない設定で起きる', async () => {
  const home = await tempDir('aas-sweep-home-');
  const { config } = await prepareSweepHome(root, home) as { config: string };
  assert.equal(config, join(home, 'aas.config.json'), '起こす側（check.mjs）が渡す設定の場所が、データの場所の外を指している');
  const got = await loadWith(home, config);
  assert.equal(got.runtime?.autoFetch, false, '設定を読んでも runtime.autoFetch が false にならない（押している途中にモデルが置かれる）');
});

test('取りに行かないこと以外は、設定が無いときと同じ既定で起きる（対）', async () => {
  const home = await tempDir('aas-sweep-home-');
  const { config } = await prepareSweepHome(root, home) as { config: string };
  const swept = await loadWith(home, config);
  // 設定のファイルが無い場所。本体は既定で起きる
  const bare = await tempDir('aas-sweep-bare-');
  const plain = await loadWith(bare, join(bare, 'aas.config.json'));
  assert.equal(plain.runtime?.autoFetch, undefined, '設定が無いときの既定が変わった（この対の前提）');
  const { autoFetch, ...rest } = swept.runtime ?? {};
  assert.equal(autoFetch, false);
  assert.deepEqual(rest, plain.runtime, 'runtime の autoFetch のほかまで、設定が無いときと違う');
  assert.deepEqual(swept.providers, plain.providers, '繋ぎ先が、設定が無いときと違う（sweep の画面が、配った形と別の道を通る）');
  assert.equal(swept.maxTokens, plain.maxTokens);
  assert.equal(swept.system, plain.system);
});

test('使い込んだ状態（戻り先 30 件・会話 3 件）を作り、戻り先が一覧に見える', async () => {
  const home = await tempDir('aas-sweep-home-');
  const { undoSeen } = await prepareSweepHome(root, home) as { undoSeen: number };
  assert.equal(undoSeen, 30, '溜めた戻り先が、画面と同じ決め方の一覧に出ない');
  assert.equal((await readdir(join(home, 'undo'))).filter((n) => n.endsWith('.json')).length, 30);
  assert.equal((await readdir(join(home, 'conversations'))).filter((n) => n.endsWith('.jsonl')).length, 3);
});
