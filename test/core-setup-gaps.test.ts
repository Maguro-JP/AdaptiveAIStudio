/**
 * src/core の起動まわりの不具合（70 回目の調査）。
 *
 * - PATH に引用符で囲んだ項目（`"C:\Program Files\nodejs"`）があると、その中の命令を「無い」と断った
 * - GGUF が二つ以上あると、数え方は名前の先頭のものを「本物」と見せ、runtime が実際に読むもの（大きさと機械で選ぶ）とずれた
 *
 * 同梱の GitHub のツールで起こすのに「npx が無いので動きません」と言っていた件は、同梱の有無を外から渡す口が要るので試験を書いていない
 * （確かめていない）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, truncate, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { totalmem } from 'node:os';
import { tempDir } from './tmp.ts';
import { findOnPath } from '../src/core/which.ts';
import { resolveCounting } from '../src/core/counting.ts';
import { modelsDir, modelPath } from '../src/core/home.ts';
import { listGguf, chooseModel } from '../src/runtime/inproc.ts';

test('**PATH の項目の引用符を外して探す**', () => {
  const got = findOnPath('npx', {
    platform: 'win32',
    path: '"C:\\Program Files\\nodejs";C:\\Windows',
    exists: (p) => p === 'C:\\Program Files\\nodejs\\npx.CMD',
  });
  assert.equal(got, 'C:\\Program Files\\nodejs\\npx.CMD');
});

test('**二つ以上の GGUF から、runtime と同じものを選んで数える**', async () => {
  const dir = await tempDir('aas-counting-choose-');
  for (const name of ['a-small.gguf', 'b-big.gguf']) {
    execFileSync(process.execPath, ['scripts/tiny-gguf.mjs', join(dir, name), '--seed', '1'], { stdio: 'pipe' });
  }
  // 名前の先頭ではない方を大きくしておく（runtime は載るなら大きい方を選ぶ。名前の先頭を取るとずれる）
  const big = join(dir, 'b-big.gguf');
  await truncate(big, (await stat(big)).size + 64 * 1024 * 1024);
  const found = await listGguf(dir);
  const expected = chooseModel(found, totalmem())?.chosen.ref;
  assert.ok(expected, '前提: 選べない');
  assert.notEqual(expected, found[0]!.ref, `前提: runtime が名前の先頭を選んでいて、見分けられない（${expected}）`);
  const got = await resolveCounting({ runtime: { kind: 'inproc', modelsDir: dir }, providers: [], candidates: [] } as never);
  assert.equal(got.file, expected, `runtime と別のモデルで数えた: ${got.file} / runtime ${expected}`);
});

/** 語彙の読める GGUF を並べる。`extra` の分だけ、後ろを空で伸ばして大きく見せる。 */
async function ggufDir(files: Record<string, number>): Promise<string> {
  const dir = await tempDir('aas-counting-b015-');
  for (const [name, extra] of Object.entries(files)) {
    const path = join(dir, name);
    execFileSync(process.execPath, ['scripts/tiny-gguf.mjs', path, '--seed', '1'], { stdio: 'pipe' });
    if (extra > 0) await truncate(path, (await stat(path)).size + extra);
  }
  return dir;
}

test('B-015: 数え方は、GPU の無い機械で速いメモリに入り切らない大きいモデルを選ばない', async () => {
  const MB = 1024 ** 2;
  const dir = await ggufDir({ 'a-big.gguf': 800 * MB, 'b-small.gguf': 0 });
  // 機械の側を固定する: GPU なし、メモリは 1GB。本物の機械の GPU とメモリで結果を変えない
  const state = await tempDir('aas-counting-b015-state-');
  await writeFile(join(state, 'machine.json'), JSON.stringify({
    vramBytes: 0, ramBytes: totalmem(), ramBandwidthBytesPerSec: 40 * 1024 ** 3, vramBandwidthBytesPerSec: 0,
    bandwidthEstimated: true, detectedAt: Date.now(),
  }));
  const set: Record<string, string> = { AAS_STATE_DIR: state, AAS_TEST_RAM_BYTES: String(1024 * MB), AAS_TEST_VRAM_BYTES: '0' };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  try {
    const got = await resolveCounting({ runtime: { kind: 'inproc', modelsDir: dir }, providers: [], candidates: [] } as never);
    assert.equal(got.file, 'b-small.gguf', `読まないモデルの語彙で数えた: ${got.why}`);
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('B-015: 数え方は、手元に在る候補を runtime.model より先に見て、手元に無い候補は見ない', async () => {
  const dir = await ggufDir({ 'a.gguf': 0, 'b.gguf': 0 });
  const providers = [{ id: 'inproc' }];
  const pick = async (candidates: string[]) => (await resolveCounting(
    { runtime: { kind: 'inproc', modelsDir: dir, model: 'b.gguf' }, providers, candidates } as never,
  )).file;
  assert.equal(await pick(['inproc:a.gguf']), 'a.gguf', '会話が使う候補ではなく runtime.model の語彙で数えた');
  assert.equal(await pick(['inproc:gone.gguf']), 'b.gguf', '手元に無い候補を見た');
  const only = await ggufDir({ 'a.gguf': 0 });
  const got = await resolveCounting({ runtime: { kind: 'inproc', modelsDir: only }, providers, candidates: ['inproc:gone.gguf'] } as never);
  assert.equal(got.file, 'a.gguf', `手元に無い候補のファイルを読みに行った: ${got.why}`);
});

test('B-029: 数え方は、前の保存先だけに在るモデルも、runtime と同じ場所から語彙を読む', async () => {
  const home = await tempDir('aas-counting-b029-home-');
  const llm = await tempDir('aas-counting-b029-llm-');
  const old = join(home, 'models');
  const shared = join(llm, 'gguf');
  for (const [dir, name] of [[old, 'old.gguf'], [shared, 'new.gguf']] as const) {
    await mkdir(dir, { recursive: true });
    execFileSync(process.execPath, ['scripts/tiny-gguf.mjs', join(dir, name), '--seed', '1'], { stdio: 'pipe' });
  }
  const set: Record<string, string | undefined> = { AAS_HOME: home, LLM_HOME: llm, AAS_MODELS_DIR: undefined };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (env: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  apply(set);
  try {
    assert.equal(modelsDir(), shared, '前提: 共有の保存先を使っていない');
    assert.equal(modelPath(shared, 'old.gguf'), join(old, 'old.gguf'), '前提: runtime が前の保存先を見ていない');
    for (const model of ['new.gguf', 'old.gguf']) {
      const got = await resolveCounting({ runtime: { kind: 'inproc', model }, providers: [], candidates: [] } as never);
      assert.equal(got.file, model);
      assert.ok(got.counter, `見積もりに落ちた: ${got.why}`);
    }
  } finally { apply(before); }
});
