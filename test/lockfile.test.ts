/**
 * package-lock.json を、package.json と合ったままにする。
 *
 * 版を上げるときに package.json だけを直していたので、lock の版は 0.13.0 のまま、@anthropic-ai/sdk も dependencies のままだった
 * （帳簿の B-057）。合っていない lock は、`npm prune` や `npm install` が黙って書き換えるので、手元のワークツリーに、頼んでいない変更が出る。
 * 直すときは `npm install --package-lock-only --ignore-scripts` で作り直す（手で書かない）。
 *
 * package-lock.json は bundle に入らない（作業場にしか無い）。在るかで決めず、bundle であること（一つ上に `.portable`）か、
 * git の作業場でないことで決める。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const inBundle = existsSync(join(root, '..', '.portable')) || !existsSync(join(root, '.git'));
const sourceOnly = inBundle ? { skip: 'package-lock.json は作業場にしか無いので、bundle では確かめられません' } : {};

const read = async (name: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(join(root, name), 'utf8')) as Record<string, unknown>;
/** 名前の順にそろえる（欄の中の並びは、npm が決める）。 */
const sorted = (v: unknown): [string, unknown][] => Object.entries((v ?? {}) as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

test('**package-lock.json の版と、根の依存の欄は、package.json と同じ**', sourceOnly, async () => {
  const pkg = await read('package.json');
  const lock = await read('package-lock.json');
  const top = (lock['packages'] as Record<string, Record<string, unknown>>)[''] ?? {};
  const how = 'npm install --package-lock-only --ignore-scripts で作り直す';
  assert.equal(lock['version'], pkg['version'], `lock の版が、package.json と違う（${how}）`);
  assert.equal(top['version'], pkg['version'], `lock の根の版が、package.json と違う（${how}）`);
  for (const field of ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']) {
    assert.deepEqual(sorted(top[field]), sorted(pkg[field]), `lock の ${field} が、package.json と違う（${how}）`);
  }
});
