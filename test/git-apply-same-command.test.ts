/**
 * 同じ命令の中で書いたパッチを当てる形（帳簿の B-087）。
 *
 * 守りは、命令を走らせる前に、パッチの中身を読む。同じ命令の中で、先にパッチを書き換えてから当てる形
 * （`cp evil.patch ok.patch && git apply ok.patch`）は、読んだ中身（書き換える前）と、当たる中身が違う。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';

const guarded = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);
/** 守っていないファイルだけを書き換える差分と、.env を作る差分。 */
const fine = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
const evil = 'diff --git a/.env b/.env\nnew file mode 100644\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+A=2\n';

async function ask(command: string): Promise<string> {
  const root = await tempDir('aas-git-apply-same-');
  for (const [name, body] of Object.entries({ 'ok.patch': fine, 'evil.patch': evil, 'sub/ok.patch': fine, 'a.txt': 'a\n' })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  return (await guarded.pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
}

describe('同じ命令の中で書いたパッチを当てる形（帳簿の B-087）', () => {
  test('**当てる前に、同じ命令の中でパッチを書き換える形は、確かめられないので止める**', async () => {
    for (const command of [
      'cp evil.patch ok.patch && git apply ok.patch', 'mv evil.patch ok.patch; git apply ok.patch', 'cat evil.patch > ok.patch; git apply ok.patch',
      "printf 'x' > ok.patch && git apply ok.patch", 'cat evil.patch | tee ok.patch; git apply ok.patch', "sed -i 's/a/b/' ok.patch && git apply ok.patch",
      'cp evil.patch ./ok.patch && git apply ok.patch', 'cp evil.patch sub/ && git apply sub/evil.patch', 'cd sub && cp ../evil.patch ok.patch && git apply ok.patch',
      'cp evil.patch sub/ok.patch; git -C sub apply ok.patch', 'git diff > ok.patch; git apply ok.patch', 'git format-patch -1 -o sub && git apply sub/ok.patch',
      'cp evil.patch ok.patch; git apply a.patch ok.patch',
    ]) assert.equal(await ask(command), 'deny', `通ってしまった: ${command}`);
  });
  test('当てたあとでパッチを消す形と、関わりの無いファイルを書く形は、止めない（対）', async () => {
    for (const command of [
      'git apply ok.patch', 'git apply ok.patch && rm ok.patch', 'git apply ok.patch; mv ok.patch done.patch', 'cp a.txt b.txt && git apply ok.patch',
      'cd sub && git apply ok.patch', 'echo start > log.txt; git apply ok.patch', 'cp evil.patch other.patch && git apply --check other.patch',
    ]) assert.equal(await ask(command), 'allow', `止めてしまった: ${command}`);
  });
});
