/**
 * 作業場の外への書き込みを、命令（run_command）を通しても止める（帳簿の B-033、Issue #261 の 2026-12-22）。
 * 規則 `workspace-boundary` は引数の `path` しか見ていなかったので、`echo x > ../out.txt` が作業場の外へ書けた。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { workspaceBoundary, protectedPaths, commandWriteTargets } from '../src/harness/builtin-rules.ts';
import { Harness } from '../src/harness/harness.ts';
import { AuditLog } from '../src/harness/audit.ts';
import { createRunCommandTool } from '../src/agent/tools/shell.ts';

const ask = async (command: string, root: string) => (await workspaceBoundary.pre!(
  { id: 'c', name: 'run_command', args: { command } },
  { root, history: [], instruction: '', signal: new AbortController().signal },
)).kind;

describe('命令を通した、作業場の外への書き込み（帳簿の B-033）', () => {
  test('**作業場の外へのリダイレクトは走らせず、外にファイルができない**', async () => {
    const base = await tempDir('aas-boundary-run-');
    const root = join(base, 'work');
    await mkdir(root);
    const h = new Harness({ rules: [workspaceBoundary], audit: new AuditLog() });
    const run = h.wrap(createRunCommandTool({ allowed: ['echo'] }), () => '');
    const ctx = { root, signal: new AbortController().signal, approve: async () => true };
    const r = await run.run({ command: 'echo x > ../out.txt' }, ctx);
    await assert.rejects(access(join(base, 'out.txt')), '作業場の外に書けてしまった');
    assert.equal(r.isError, true);
    assert.match(r.content, /BLOCKED by workspace-boundary/);
    assert.match(r.content, /\.\.\/out\.txt/);
    // 作業場の中へは、今までどおり書ける（対）
    assert.notEqual((await run.run({ command: 'echo x > in.txt' }, ctx)).isError, true);
    await access(join(root, 'in.txt'));
  });

  test('**相対・絶対・`~`・`\\` 区切りの、どの書き方でも止める**', async () => {
    const root = await tempDir('aas-boundary-cmd-');
    const outside = join(await tempDir('aas-boundary-out-'), 'f.txt').replaceAll('\\', '/');
    for (const command of [
      'echo x > ../out.txt', 'echo x >> ../out.txt', 'echo x >| ../out.txt', 'npm test 2> ../err.txt', `echo x > "${outside}"`,
      `echo x >${outside}`, 'echo x > sub/../../out.txt', 'echo x > ~/out.txt', 'echo x > ..\\out.txt', 'npm test && echo x > ../out.txt',
      'cat a | tee ../out.txt', 'cp a ../b', `cp a ${outside}`, 'cp -t .. a', 'mv a ../b', 'rm ../a', 'dd if=a of=../b', "sed -i 's/a/b/' ../a",
      'git diff --output=../out.patch',
    ]) assert.equal(await ask(command, root), 'deny', `通ってしまった: ${command}`);
  });

  test('作業場の中への書き込み・捨てる先・読むだけの命令は止めない（対）', async () => {
    const root = await tempDir('aas-boundary-ok-');
    const inside = join(root, 'out.txt').replaceAll('\\', '/');
    for (const command of [
      'echo x > out.txt', `echo x > ${inside}`, 'echo x > sub/../out.txt', 'echo x > ..foo', 'npm test > /dev/null 2>&1', 'npm test 2>/dev/null',
      'npm test > NUL', 'echo x > /dev/stderr', 'echo x >&2', 'git checkout feature/a', 'git stash pop', 'cp /etc/hosts hosts', 'npm test',
      // 引用符の中の `>` は書き出しではない。中に別の引用符が在っても、外の引用符で読む
      'echo "a > ../b"', 'git commit -m "it\'s a -> /b change"', 'node -e "const f = (a) => \'/x\' + a"',
      // cmd の旗と sed の式は道ではない
      'del /q out.txt', 'move /y a b', "sed -i -e '/a/d' -e '/b/d' a.txt",
    ]) assert.equal(await ask(command, root), 'allow', `止めてしまった: ${command}`);
  });

  test('**外を指すリンク越しの書き込みも止める。リンクそのものを消すのは止めない**', async (t) => {
    const root = await tempDir('aas-boundary-link-');
    const outside = await tempDir('aas-boundary-target-');
    await writeFile(join(outside, 'f.txt'), 'x');
    try {
      await symlink(outside, join(root, 'dir'), 'junction');
      await symlink(join(outside, 'f.txt'), join(root, 'file'));
    } catch { t.skip('この機械ではリンクを作れない'); return; }
    for (const command of ['echo x > dir/new.txt', 'echo x > file', 'cp a dir', 'rm dir/f.txt']) {
      assert.equal(await ask(command, root), 'deny', `通ってしまった: ${command}`);
    }
    for (const command of ['rm file', 'mv file other', 'git rm file']) assert.equal(await ask(command, root), 'allow', `止めてしまった: ${command}`);
  });

  test('sed の -e の式を書き込み先と読まず、ファイルは残らず拾う', async () => {
    assert.deepEqual(commandWriteTargets("sed -i -e '/a/d' -e '/b/d' x y"), ['x', 'y']);
    assert.deepEqual(commandWriteTargets('sed -i --expression=s/a/b/ .env'), ['.env']);
    assert.deepEqual(commandWriteTargets("sed -i 's/a/b/' x"), ['x']);
  });
});

// 既定の守りと並べても、作業場の中の普通のファイルへの書き込みは止めない（守るのは守っているファイルだけ、という決まりのまま）
test('守っていない普通のファイルへのリダイレクトは、二つの規則を通しても通る', async () => {
  const root = await tempDir('aas-boundary-plain-');
  const call = { id: 'c', name: 'run_command', args: { command: 'echo x > src.txt' } };
  const ctx = { root, history: [], instruction: '', signal: new AbortController().signal };
  for (const rule of [workspaceBoundary, protectedPaths(['**/.env'])]) assert.equal((await rule.pre!(call, ctx)).kind, 'allow');
});
