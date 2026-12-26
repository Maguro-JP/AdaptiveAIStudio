/**
 * 名前の多い命令の判定で、無い名前を 1 つずつ辿らない（帳簿の B-051）。
 *
 * 道を実際の場所に直すとき、無い名前も 1 つずつファイルシステムに訊いていた（realpath と readlink）。在るフォルダへ 3,000 個を写す形で、
 * 判定が 0.5〜1.5 秒かかった。時間は機械で変わるので、ここでは、ファイルシステムに訊いた回数を数える。
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { outsideWrite } from '../src/harness/command-boundary.ts';
import type { ShellKind } from '../src/harness/shell-words.ts';

const PATTERNS = ['**/.env', '**/.git/**', '**/*.key'];
/** 守っているファイルの決まり（`guard`）か、作業場の外の決まりと同じ読み方（`outside`）。 */
type Which = 'guard' | 'outside';

/** 決まりに、殻を名指して訊く（名指さないと、動いている OS の殻で読むので、OS で結果が変わる）。 */
async function decide(which: Which, shell: ShellKind, root: string, command: string): Promise<string> {
  if (which === 'outside') return await outsideWrite(command, root, shell) === undefined ? 'allow' : 'deny';
  return (await protectedPaths(PATTERNS, { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
}

/** 決まりに訊いて、判定と、その間に realpath・readlink を呼んだ回数を返す。 */
async function asked(which: Which, shell: ShellKind, root: string, command: string): Promise<{ kind: string; walks: number }> {
  // 命令を読む部分の読み込みを、先に済ませる（数えるのは、判定の中の呼び出しだけ）
  await decide(which, shell, root, 'true');
  let walks = 0;
  for (const name of ['realpath', 'readlink'] as const) {
    const original = fsp[name].bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    mock.method(fsp, name, (...args: unknown[]) => { walks += 1; return original(...args); });
  }
  syncBuiltinESMExports();
  try {
    return { kind: await decide(which, shell, root, command), walks };
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test('**無い名前を 1,000 個並べた cp は、名前ごとにファイルシステムを辿らない（帳簿の B-051）**', async () => {
  const root = await tempDir('aas-names-speed-');
  await mkdir(join(root, 'out'));
  const command = `cp ${Array.from({ length: 1000 }, (_, i) => `n${i}`).join(' ')} out`;
  for (const which of ['guard', 'outside'] as const) {
    for (const shell of ['sh', 'cmd'] as const) {
      const { kind, walks } = await asked(which, shell, root, command);
      assert.equal(kind, 'allow', `${which}（${shell}）`);
      assert.ok(walks < 100, `${which}（${shell}）: realpath と readlink を ${walks} 回呼んだ（名前の数に比例している）`);
    }
  }
});

test('在る名前（リンクも）は、今までどおり辿って、行き着く先で照らす', { skip: process.platform === 'win32' ? 'リンクを作る権限が要る' : false }, async () => {
  const root = await tempDir('aas-names-speed-');
  await mkdir(join(root, 'out'));
  await writeFile(join(root, '.env'), 'A=1\n');
  // 守っているファイルを指すリンクと、まだ無い外のファイルを指すリンク
  await symlink('.env', join(root, 'alias'));
  await symlink('../made-outside.txt', join(root, 'dangling'));
  assert.equal((await asked('guard', 'sh', root, 'cp out/a.txt alias')).kind, 'deny');
  assert.equal((await asked('outside', 'sh', root, 'cp out/a.txt dangling')).kind, 'deny');
  // 大小の違う名前は、別の名前（大小を区別する所では、無い名前）
  assert.equal((await asked('guard', 'sh', root, 'cp out/a.txt plain.txt')).kind, 'allow');
});
