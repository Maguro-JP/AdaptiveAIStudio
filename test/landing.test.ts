/**
 * 道を実際の場所に直す所（`landing`）の答えを、形ごとに留める。
 *
 * 在る道は、1 回で実体に直す（帳簿の B-064。区切りごとに訊くと、フォルダの多い作業場で判定が遅い）。その近道が、区切りごとに辿るのと
 * 同じ場所に着くことと、近道を使ってはいけない形（最後の名前を辿らない・行き先の無いリンク・回っているリンク）の答えが変わらないことを見る。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { landing } from '../src/agent/tools/paths.ts';

/** a/b/f.txt の在る根。道は、実体の綴りで返す。 */
async function tree(): Promise<string> {
  const root = await realpath(await tempDir('aas-landing-'));
  await mkdir(join(root, 'a', 'b'), { recursive: true });
  await writeFile(join(root, 'a', 'b', 'f.txt'), 'x');
  return root;
}

test('在る道と、無い名前の入った道は、リンクが無ければ、綴りのままの場所に着く', async () => {
  const root = await tree();
  assert.equal(await landing(root, 'a/b/f.txt', true), join(root, 'a', 'b', 'f.txt'));
  assert.equal(await landing(root, 'a/b/f.txt', false), join(root, 'a', 'b', 'f.txt'));
  assert.equal(await landing(root, '.', true), root);
  assert.equal(await landing(root, 'a/b/..', true), join(root, 'a'));
  // 無い名前の下は、辿らずに繋ぐ
  assert.equal(await landing(root, 'a/none/deeper/x', true), join(root, 'a', 'none', 'deeper', 'x'));
  // 根からの道は、base を見ない
  assert.equal(await landing(join(root, 'a'), join(root, 'a', 'b'), true), join(root, 'a', 'b'));
});

test('**リンクの入った道は、辿った先に着く。最後の名前を辿らない形では、リンクそのものに着く**', { skip: process.platform === 'win32' ? 'リンクを作る権限が要る' : false }, async () => {
  const root = await tree();
  await symlink('a', join(root, 'dirl'));
  await symlink('a/b/f.txt', join(root, 'filel'));
  // 途中のリンクは、どちらの形でも辿る
  assert.equal(await landing(root, 'dirl/b/f.txt', true), join(root, 'a', 'b', 'f.txt'));
  assert.equal(await landing(root, 'dirl/b/f.txt', false), join(root, 'a', 'b', 'f.txt'));
  // 最後の名前がリンクのとき
  assert.equal(await landing(root, 'filel', true), join(root, 'a', 'b', 'f.txt'));
  assert.equal(await landing(root, 'filel', false), join(root, 'filel'));
  assert.equal(await landing(root, 'dirl', false), join(root, 'dirl'));
  // `..` は、リンクを辿った後の場所から戻る
  assert.equal(await landing(root, 'dirl/b/..', true), join(root, 'a'));
  // 末尾が区切りの道は、最後の名前も辿る
  assert.equal(await landing(root, 'dirl/', false), join(root, 'a'));
  assert.equal(await landing(root, 'a/b/f.txt/', true), join(root, 'a', 'b', 'f.txt'));
});

test('**行き先の無いリンクは、書くとファイルが出来る場所に着く。回っているリンクは、着く場所が無い**', { skip: process.platform === 'win32' ? 'リンクを作る権限が要る' : false }, async () => {
  const root = await tree();
  await symlink('nowhere/x', join(root, 'dang'));
  await symlink('../made-outside.txt', join(root, 'out'));
  await symlink('loop2', join(root, 'loop1'));
  await symlink('loop1', join(root, 'loop2'));
  assert.equal(await landing(root, 'dang', true), join(root, 'nowhere', 'x'));
  assert.equal(await landing(root, 'dang', false), join(root, 'dang'));
  // 作業場の外に出来る
  assert.equal(await landing(root, 'out', true), join(dirname(root), 'made-outside.txt'));
  assert.equal(await landing(root, 'loop1', true), undefined);
  assert.equal(await landing(root, 'loop1/x', true), undefined);
  assert.equal(await landing(root, 'loop1', false), join(root, 'loop1'));
});
