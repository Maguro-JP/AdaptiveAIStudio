/**
 * git の書き込み先を変える環境変数（帳簿の B-088）と、git が殻で走らせる命令（帳簿の B-090）。
 *
 * `git --work-tree=../out …` は止めていたが、同じことを環境変数（`GIT_WORK_TREE=../out git …`）で書くと通った。
 * `sh -c '…'` の中は読んでいたが、git に渡して走らせる命令（`git rebase --exec '…'`・`git -c alias.x='!…' x`）の中は読まなかった。
 * どれも、本物の git 2.43.0 で、外に書かれる・命令が走るのを確かめた。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths, workspaceBoundary } from '../src/harness/builtin-rules.ts';
import type { Rule } from '../src/harness/rules.ts';

const guarded = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);

async function ask(command: string, rule: Rule, files: Record<string, string> = {}): Promise<string> {
  const root = await tempDir('aas-git-env-');
  for (const [name, body] of Object.entries({ '.env': 'A=1\n', 'evil': 'A=2\n', ...files })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  return (await rule.pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
}

describe('git の書き込み先を変える環境変数（帳簿の B-088）', () => {
  test('**作業ツリー・リポジトリ・索引・オブジェクトの場所を、作業場の外に向ける形を止める**', async () => {
    for (const command of [
      'GIT_WORK_TREE=../out git checkout HEAD -- a.txt', 'GIT_WORK_TREE=../out git checkout-index -a', 'env GIT_WORK_TREE=../out git restore a.txt',
      'export GIT_WORK_TREE=../out; git checkout HEAD -- a.txt', 'GIT_WORK_TREE=../out; export GIT_WORK_TREE; git checkout HEAD -- a.txt',
      'declare -x GIT_WORK_TREE=../out; git checkout HEAD -- a.txt',
      'GIT_DIR=../other/.git git status', 'GIT_INDEX_FILE=../idx git add a.txt', 'GIT_OBJECT_DIRECTORY=../objects git add a.txt', 'GIT_COMMON_DIR=../common git status',
      'GIT_CONFIG=../cfg git config a.b c', 'GIT_TRACE=/nonexistent-aas/trace.log git status', 'GIT_TRACE2_EVENT=/nonexistent-aas/trace.json git status',
    ]) assert.equal(await ask(command, workspaceBoundary), 'deny', `通ってしまった: ${command}`);
  });
  test('**索引などの場所を、守っているファイルに向ける形を止める**', async () => {
    for (const command of [
      'GIT_INDEX_FILE=.env git add a.txt', 'GIT_INDEX_FILE=server.key git read-tree HEAD', 'GIT_CONFIG=.env git config a.b c',
      'export GIT_INDEX_FILE=.env && git add a.txt',
    ]) assert.equal(await ask(command, guarded), 'deny', `通ってしまった: ${command}`);
  });
  test('**作業ツリーを別のフォルダに向けたときは、道を、そのフォルダからも照らす**', async () => {
    // 作業ツリーを .git/hooks に向けて pre-commit を取り出すと、hook になる
    for (const command of [
      'git --work-tree=.git/hooks checkout HEAD -- pre-commit', 'git --work-tree .git/hooks checkout HEAD -- pre-commit',
      'GIT_WORK_TREE=.git/hooks git checkout HEAD -- pre-commit', 'git --work-tree=sub rm secret.txt',
    ]) assert.equal(await ask(command, protectedPaths(['**/.git/**', 'sub/secret.txt']), { 'sub/secret.txt': 's\n' }), 'deny', `通ってしまった: ${command}`);
  });
  test('作業場の中に向ける形と、書き込み先を変えない環境変数は、止めない（対）', async () => {
    for (const command of [
      'GIT_WORK_TREE=. git status', 'GIT_DIR=.git git status', 'GIT_INDEX_FILE=.git/index2 git status', 'GIT_TRACE=1 git status', 'GIT_TRACE=true git fetch',
      'GIT_AUTHOR_NAME=x GIT_COMMITTER_NAME=x git commit -m x', 'GIT_TERMINAL_PROMPT=0 git fetch', 'GIT_CONFIG_NOSYSTEM=1 git status', 'GIT_PAGER=cat git log',
    ]) assert.equal(await ask(command, workspaceBoundary), 'allow', `止めてしまった: ${command}`);
    for (const command of [
      'GIT_WORK_TREE=. git status', 'GIT_INDEX_FILE=tmp.index git add a.txt', 'GIT_AUTHOR_NAME=x git commit -m x', 'GIT_PAGER=cat git log',
    ]) assert.equal(await ask(command, guarded), 'allow', `止めてしまった: ${command}`);
  });
});

describe('git が殻で走らせる命令（帳簿の B-090）', () => {
  test('**git に渡して走らせる命令の中の、守っているファイルへの書き込みを止める**', async () => {
    for (const command of [
      "git rebase --exec 'cp evil .env' HEAD~1", "git rebase -x 'cp evil .env' HEAD~1", "git rebase --exec='cp evil .env' HEAD~1", 'git rebase -i --exec "cp evil .env"',
      "git rebase --ex 'cp evil .env' HEAD~1", "git rebase -x 'true' -x 'cp evil .env' HEAD~1",
      'git bisect run cp evil .env', "git bisect run sh -c 'cp evil .env'",
      "git submodule foreach 'cp evil .env'", "git submodule foreach --recursive 'cp evil .env'", 'git submodule foreach cp evil .env',
      "git -c alias.x='!cp evil .env' x", "git -c 'alias.x=!cp evil .env' x", "git -c alias.x='!f() { cp evil .env; }; f' x",
      "git filter-branch --tree-filter 'cp evil .env' HEAD", "git filter-branch --index-filter 'cp evil .env' -- --all",
      "git difftool -y -x 'cp evil .env' HEAD", "git difftool --extcmd='cp evil .env' HEAD", "git grep -O'cp evil .env' x", "git grep --open-files-in-pager='cp evil .env' x",
      // 環境変数に書いた命令
      "GIT_EDITOR='cp evil .env' git commit --amend", "GIT_SEQUENCE_EDITOR='cp evil .env' git rebase -i HEAD~2", "GIT_SSH_COMMAND='cp evil .env' git fetch",
      "GIT_EXTERNAL_DIFF='cp evil .env' git diff", "GIT_PAGER='cp evil .env' git log", "EDITOR='cp evil .env' git commit", "VISUAL='cp evil .env' git commit",
      "export GIT_EDITOR='cp evil .env'; git commit --amend", "GIT_ASKPASS='cp evil .env' git fetch",
    ]) assert.equal(await ask(command, guarded), 'deny', `通ってしまった: ${command}`);
  });
  test('**走らせる命令の中の、作業場の外への書き込みを止める**', async () => {
    for (const command of [
      "git rebase --exec 'cp evil ../out.txt' HEAD~1", 'git bisect run cp evil ../out.txt', "git submodule foreach 'touch ../../out.txt'",
      "git -c alias.x='!echo x > ../out.txt' x", "GIT_EDITOR='cp evil ../out.txt' git commit --amend",
    ]) assert.equal(await ask(command, workspaceBoundary), 'deny', `通ってしまった: ${command}`);
  });
  test('**走らせる物を読めない形（設定を環境変数で渡す・git のプログラムを探すフォルダを変える）は、守っているファイルの決まりが止める**', async () => {
    for (const command of [
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0='cp evil .env' git status", "GIT_CONFIG_PARAMETERS=\"'core.fsmonitor=cp evil .env'\" git status",
      'GIT_EXEC_PATH=./bin git status', 'GIT_TEMPLATE_DIR=./tpl git init sub', 'GIT_SSH=./ssh git fetch',
    ]) assert.equal(await ask(command, guarded), 'deny', `通ってしまった: ${command}`);
  });
  test('守っているファイルに書かない命令を走らせる形は、止めない（対）', async () => {
    for (const command of [
      "git rebase --exec 'echo ok' HEAD~1", "git rebase -i --exec 'test -f a.txt' HEAD~2", 'git bisect run test -f a.txt', "git submodule foreach 'git status'",
      "git -c alias.st='!git status' st", 'GIT_EDITOR=true git rebase --continue', 'GIT_SEQUENCE_EDITOR=: git rebase -i HEAD~2', 'GIT_EDITOR=: git commit --amend',
      "git filter-branch --msg-filter 'cat' HEAD", 'git grep -O x', "GIT_SSH_COMMAND='ssh -i id' git fetch", 'git rebase HEAD~1', 'git bisect start', 'git submodule update --init',
    ]) {
      assert.equal(await ask(command, guarded), 'allow', `止めてしまった（守っているファイルの決まり）: ${command}`);
      assert.equal(await ask(command, workspaceBoundary), 'allow', `止めてしまった（作業場の外の決まり）: ${command}`);
    }
  });
});
