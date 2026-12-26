/**
 * 作業場の外の決まりが、読んでいなかった形（帳簿の B-045）。
 *
 * - フォルダを作らない git の命令（`git status`）の後ろの、無いフォルダへの `cd` を、成功する物として読んでいた
 *   （`git status; cd none; echo x > ../o` は、cd が失敗して、元の場所から外へ書く）
 * - ループの本体を 1 回分しか追わなかった（`for i in 1 2; do touch q; cd ..; done` の 2 回目は、外で走る）
 * - bash の波括弧の展開（`touch {a,../q}`）を、1 つの名前として読んでいた（/bin/sh が bash の機械では、展開される）
 * - cmd の `if "%1"=="" 命令` の命令を、比べる相手として読んでいた
 *
 * 命令は、殻（sh か cmd）を名指して訊く。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { outsideWrite } from '../src/harness/command-boundary.ts';
import type { ShellKind } from '../src/harness/shell-words.ts';

/** 作業場（`<一時の場所>/top/ws`。`sub` と `deep/er` が在る）を作って、作業場の外の決まりと同じ読み方に訊く。 */
async function outside(command: string, shell: ShellKind): Promise<string> {
  const root = join(await tempDir('aas-unread-'), 'top', 'ws');
  for (const name of ['a.txt', 'sub/k.txt', 'deep/er/k.txt', '.env']) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), 'x\n');
  }
  return await outsideWrite(command, root, shell) === undefined ? 'allow' : 'deny';
}

/** 守っているファイルの決まりに訊く。 */
async function guard(command: string, shell: ShellKind): Promise<string> {
  const root = join(await tempDir('aas-unread-'), 'ws');
  for (const name of ['a.txt', 'sub/k.txt', '.env']) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), 'x\n');
  }
  return (await protectedPaths(['**/.env'], { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
}

describe('作業場の外の決まりが、読んでいなかった形（帳簿の B-045）', () => {
  test('**フォルダを作らない git の命令の後ろの、無いフォルダへの cd は、失敗する物として読む**', async () => {
    for (const command of [
      'git status; cd none; echo x > ../o', 'git log --oneline -1; cd none; touch ../o', 'git -C . status; cd none; echo x > ../o', 'git add a.txt; cd none; echo x > ../o',
      'git commit -m x; cd none; echo x > ../o', 'git diff; git status; cd none; rm ../o', 'git fetch; cd none; echo x > ../o',
    ]) assert.equal(await outside(command, 'sh'), 'deny', `通ってしまった: ${command}`);
    for (const command of [
      // 失敗した cd の後ろの `&&` は走らない。フォルダを作りうる git の命令の後ろは、作ったものと見る
      'git status; cd none && echo x > ../o', 'git clone x none; cd none; echo x > ../o', 'git checkout main; cd none; echo x > ../o', 'git stash pop; cd none; echo x > ../o',
      'git status; cd sub; echo x > ../o', 'git worktree add none; cd none; echo x > ../o',
    ]) assert.equal(await outside(command, 'sh'), 'allow', `止めてしまった: ${command}`);
  });

  test('**ループの本体が場所を変えるなら、2 回目からは、変わった場所で読む**', async () => {
    for (const command of [
      'for i in 1 2; do touch q; cd ..; done', 'for i in 1 2 3; do echo x > q; cd ..; done', 'while true; do touch q; cd ..; done', 'until false; do touch q; cd ..; done',
      'for f in *; do touch q; cd ..; done', 'for f; do touch q; cd ..; done',
      // 深い所から始めても、回る数だけ上がる（deep/er → deep → 作業場の根 → 外）
      'cd deep/er; for i in 1 2 3 4; do touch q; cd ..; done',
    ]) assert.equal(await outside(command, 'sh'), 'deny', `通ってしまった: ${command}`);
    for (const command of [
      // 1 回しか回らない。回る数だけ上がっても、作業場の中
      'for i in 1; do touch q; cd ..; done', 'cd sub; for i in 1 2; do touch q; cd ..; done', 'cd deep/er; for i in 1 2 3; do touch q; cd ..; done',
      // 場所を変えない本体と、戻る本体
      'for i in 1 2; do touch q; done', 'for i in 1 2; do cd sub; touch q; cd ..; done', 'for d in sub deep; do cd "$d"; touch q; cd ..; done', 'while read l; do echo "$l" >> log.txt; done < a.txt',
    ]) assert.equal(await outside(command, 'sh'), 'allow', `止めてしまった: ${command}`);
    // 守っているファイルの決まりも、2 回目の場所で照らす（sub の中で回り始めて、2 回目は作業場の根の .env）
    assert.equal(await guard('cd sub; for i in 1 2; do echo x > .env.example; cp k.txt .env; cd ..; done', 'sh'), 'deny');
  });

  test('**波括弧の展開（bash）も、書き込み先として読む**', async () => {
    for (const command of [
      'touch {a,../q}', 'rm {a.txt,../q}', 'mkdir -p {a,../q}', 'touch {a,b}/../../q', 'touch x{1,/../../q}', 'cp a.txt {b,c} ../{d,e}', 'touch {a,{b,../q}}',
    ]) assert.equal(await outside(command, 'sh'), 'deny', `通ってしまった: ${command}`);
    for (const command of ['touch {a,b}', 'touch x{1,2}.txt', 'touch sub/{a,b}', 'touch {a}', 'touch a{}', 'touch {a,sub/../b}']) {
      assert.equal(await outside(command, 'sh'), 'allow', `止めてしまった: ${command}`);
    }
    // 広げる数が多い形（2 の 14 乗）と、深い入れ子（40 段）でも、判定を終える
    assert.equal(await outside(`touch ../${'{a,b}'.repeat(14)}`, 'sh'), 'deny');
    assert.equal(await outside(`touch ${'{a,'.repeat(40)}../q${'}'.repeat(40)}`, 'sh'), 'deny');
    assert.equal(await outside(`touch ${'{a,b}'.repeat(14)}`, 'sh'), 'allow');
    assert.equal(await guard('touch {a,.env}', 'sh'), 'deny');
    assert.equal(await guard('rm sub/../{a.txt,.env}', 'sh'), 'deny');
    assert.equal(await guard('touch {a,.env.example}', 'sh'), 'allow');
  });

  test('**cmd: 右が空の文字列の `if "%1"==""` の後ろの命令も読む**', async () => {
    for (const command of [
      'if "%1"=="" del ..\\x0', 'if "%1"=="" (del ..\\x0)', 'if not "%1"=="" del ..\\x0', 'if "%1"=="" (echo a) else (del ..\\x0)', 'if /i "%A%"=="" del ..\\x0',
      'if "%1"=="" copy a.txt ..\\b.txt',
    ]) assert.equal(await outside(command, 'cmd'), 'deny', `通ってしまった: ${command}`);
    for (const command of [
      'if "%1"=="" del x0', 'if "%1"=="" echo ..\\x0', 'if "%1"=="" (echo a) else (del a.txt)',
      // 右を次の語に書いた比べ方は、今までどおり（`del` は、比べる相手）
      'if "%1"== del echo ..\\x0',
    ]) assert.equal(await outside(command, 'cmd'), 'allow', `止めてしまった: ${command}`);
  });
});
