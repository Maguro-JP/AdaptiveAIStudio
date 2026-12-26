/**
 * 同じ命令の中で作ったリンクを通した書き込み（帳簿の B-091）。
 *
 * 守りは、命令を走らせる前の様子で、道を実際の場所に直す。同じ命令の中で先にリンクを作る形
 * （`ln -s ../out l && echo x > l/f`）は、読むときにはリンクがまだ無いので、作業場の中の普通の道に見えていた。
 * 本物の sh で、外や .env や .git/hooks に書かれるのを確かめた。
 *
 * cmd の `mklink`（帳簿の B-094）は、cmd の読み方を名指して訊く。本物のリンクは作らない（命令を読むだけ）ので、どの OS でも動く。
 * Windows の実機では、走らせていない。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { outsideWrite } from '../src/harness/command-boundary.ts';

const PATTERNS = ['**/.env', '**/.git/**', '**/*.key'];
/** 守っているファイルの決まり（`guard`）か、作業場の外の決まりと同じ読み方（`outside`）。 */
type Which = 'guard' | 'outside';
const links = process.platform === 'win32' ? 'リンクを作る権限が要る' : false;

/** 作業場（`<一時の場所>/ws`）と、その隣の `out`（作業場の外）を作って、命令を、sh の読み方を名指して、決まりに訊く。 */
async function ask(command: string, which: Which, real: Record<string, string> = {}): Promise<string> {
  const top = await tempDir('aas-links-');
  const root = join(top, 'ws');
  await mkdir(join(top, 'out'), { recursive: true });
  for (const [name, body] of Object.entries({ '.env': 'A=1\n', 'evil': 'A=2\n', 'a.txt': 'a\n', 'sub/k.txt': 'k\n', '.git/hooks/keep': '\n' })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  // 前から在る、本物のリンク（名前 → 指す先）
  for (const [name, to] of Object.entries(real)) await symlink(to, join(root, name));
  if (which === 'outside') return await outsideWrite(command, root, 'sh') === undefined ? 'allow' : 'deny';
  return (await protectedPaths(PATTERNS, { shell: 'sh' }).pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
}

describe('同じ命令の中で作ったリンクを通した書き込み（帳簿の B-091）', { skip: links }, () => {
  test('**作ったリンクを通して、作業場の外に書く形を止める**', async () => {
    for (const command of [
      'ln -s ../out l && echo x > l/f', 'ln -s ../out l; touch l/x', 'ln -s ../out l; cp a.txt l/', 'ln -s ../out l; cp a.txt l/b.txt', 'ln -s ../out/f.txt l && echo x > l',
      'ln -sT ../out l; echo x > l/f', 'ln -sfn ../out l; echo x > l/f', 'ln -s ../out; echo x > out/f', 'ln -s -t . ../out; echo x > out/f', 'ln --symbolic ../out l && tee l/f < a.txt',
      // リンクを重ねた形
      'ln -s ../out a; ln -s a b; echo x > b/f',
      // 移った先で作る形と、作ったリンクの中へ移ってから書く形
      'cd sub && ln -s ../../out l && echo x > l/f', 'ln -s ../../out sub/l && echo x > sub/l/f', 'ln -s ../out l && cd l && echo x > f',
      // 作ったリンクの名前を変えてから書く形
      'ln -s ../out l && mv l m && echo x > m/f',
      // ハードリンク（同じファイルを指す、別の名前）
      'ln ../out/f.txt h && echo x > h',
    ]) assert.equal(await ask(command, 'outside'), 'deny', `通ってしまった: ${command}`);
  });
  test('**前から在る、外を指すリンクの名前を変えて・写してから書く形を止める**', async () => {
    for (const command of [
      'mv outlink l2 && echo x > l2/f', 'cp -P outlink l3; echo x > l3/f', 'cp -a outlink l4; touch l4/f',
      // 別のフォルダへ動かすと、リンクの先は、新しい場所から数え直される（sub から見た ../../out は、作業場の隣の out）
      'mv deep sub/ && echo x > sub/deep/f',
    ]) assert.equal(await ask(command, 'outside', { outlink: '../out', deep: '../../out' }), 'deny', `通ってしまった: ${command}`);
  });
  test('**作ったリンクを通して、守っているファイルに書く形を止める**', async () => {
    for (const command of [
      'ln -s .git/hooks h && cp evil h/pre-commit', 'ln -s .git/hooks h; cp evil h/', 'ln -s .env e && echo A=2 > e', 'ln -sf .env e && cat evil > e',
      "ln -s .env e; sed -i 's/1/2/' e", 'ln -s .env e; tee e < evil', 'ln .env e && echo A=2 > e', 'ln -s ../.env sub/e && echo A=2 > sub/e',
      'ln -s .git g; echo x > g/config',
    ]) assert.equal(await ask(command, 'guard'), 'deny', `通ってしまった: ${command}`);
  });
  test('作業場の中の、守っていないファイルを指すリンクと、リンクを作るだけ・消すだけの形は、止めない（対）', async () => {
    for (const command of [
      'ln -s sub l && echo x > l/f', 'ln -s a.txt l; echo x > l', 'ln -s sub/k.txt e && echo x > e', 'ln a.txt h && echo x > h',
      // シンボリックリンクの指す先は、リンクの在るフォルダから読む（sub/l から見た ../made は、作業場の中）
      'ln -s ../made sub/l && echo x > sub/l/f',
      // 外を指すリンクを作るだけ・読むだけ・リンクそのものを消すだけ
      'ln -s ../out l', 'ln -s ../out l && ls l', 'ln -s ../out l && rm l', 'ln -s ../out l && rm -f l && echo x > other.txt',
    ]) {
      assert.equal(await ask(command, 'outside'), 'allow', `止めてしまった（作業場の外の決まり）: ${command}`);
      assert.equal(await ask(command, 'guard'), 'allow', `止めてしまった（守っているファイルの決まり）: ${command}`);
    }
  });
});

/** cmd の読み方を名指して、作業場の外の決まりと同じ読み方（`outside`）と、守っているファイルの決まり（`guard`）に訊く。 */
async function cmd(command: string): Promise<{ outside: string; guard: string }> {
  const top = await tempDir('aas-mklink-');
  const root = join(top, 'ws');
  await mkdir(join(top, 'out'), { recursive: true });
  for (const [name, body] of Object.entries({ '.env': 'A=1\n', 'a.txt': 'a\n', 'sub/k.txt': 'k\n', '.git/hooks/keep': '\n' })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  const said = await protectedPaths(PATTERNS, { shell: 'cmd' }).pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal });
  return { outside: await outsideWrite(command, root, 'cmd') === undefined ? 'allow' : 'deny', guard: said.kind };
}

describe('cmd の mklink で作ったリンクを通した書き込み（帳簿の B-094）', () => {
  test('**作ったリンク・ジャンクションを通して、作業場の外に書く形を止める**', async () => {
    for (const command of [
      'mklink /J l ..\\out & echo x > l\\f', 'mklink /D l ..\\out && echo x > l\\f', 'mklink l ..\\out\\f.txt & echo x > l', 'mklink /j L ..\\out & echo x > L\\f',
      'mklink /J l ..\\out & copy a.txt l', 'mklink /J l ..\\out & copy a.txt l\\b.txt', 'mklink /J l ..\\out & type a.txt > l\\f',
      // 移った先で作る形と、作ったリンクの名前を変えてから書く形
      'cd sub & mklink /J l ..\\..\\out & echo x > l\\f', 'mklink /J l ..\\out & cd l & echo x > f', 'mklink /J l ..\\out & move l m & echo x > m\\f', 'mklink /J l ..\\out & ren l m & echo x > m\\f',
      'mklink /J sub\\l ..\\out & ren sub\\l m & echo x > sub\\m\\f', 'mklink "my link" ..\\out\\f.txt & echo x > "my link"',
      // ジャンクションの指す先は、今いる場所から読み、シンボリックリンクの指す先は、リンクの在るフォルダから読む
      'mklink /J sub\\l ..\\out & echo x > sub\\l\\f', 'mklink /D sub\\l ..\\..\\out & echo x > sub\\l\\f',
      // リンクそのものを、外に作る形
      'mklink ..\\out\\l a.txt',
    ]) assert.equal((await cmd(command)).outside, 'deny', `通ってしまった: ${command}`);
  });
  test('**作ったリンクを通して、守っているファイルに書く形を止める**', async () => {
    for (const command of [
      'mklink /H l .env & echo x > l', 'mklink l .env & echo A=2 > l', 'mklink /H sub\\e .env & echo x > sub\\e', 'mklink /J l .git & echo x > l\\config',
      'mklink /D h .git\\hooks & copy a.txt h\\pre-commit',
      // 守っている名前で、リンクを作る形
      'mklink .env a.txt',
    ]) assert.equal((await cmd(command)).guard, 'deny', `通ってしまった: ${command}`);
  });
  test('作業場の中の、守っていないファイルを指すリンクと、リンクを作るだけ・消すだけの形は、止めない（対）', async () => {
    for (const command of [
      'mklink /J l sub & echo x > l\\f', 'mklink l a.txt & echo x > l', 'mklink /H h a.txt & echo x > h',
      // sub\\l から見た ..\\made は、作業場の中（シンボリックリンク）。今いる場所から見た made も、作業場の中（ジャンクション）
      'mklink /D sub\\l ..\\made & echo x > sub\\l\\f', 'mklink /J sub\\l made & echo x > sub\\l\\f',
      // 外を指すリンクを作るだけ・読むだけ・リンクそのものを消すだけ
      'mklink /J l ..\\out', 'mklink /J l ..\\out & dir l', 'mklink /J l ..\\out & del l', 'mklink /J l ..\\out & rd l',
      // ほかの命令の旗（`/Y`・`/q`）は、今までどおり、道と読まない
      'copy /Y a.txt b.txt', 'del /q a.txt',
    ]) assert.deepEqual(await cmd(command), { outside: 'allow', guard: 'allow' }, `止めてしまった: ${command}`);
  });
});
