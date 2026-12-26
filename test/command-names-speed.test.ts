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
import { protectedPaths, workspaceBoundary } from '../src/harness/builtin-rules.ts';
import type { Rule } from '../src/harness/rules.ts';

const guarded = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);

/** 規則に訊いて、判定と、その間に realpath・readlink を呼んだ回数を返す。 */
async function asked(rule: Rule, root: string, command: string): Promise<{ kind: string; walks: number }> {
  const ctx = { root, history: [], instruction: '', signal: new AbortController().signal };
  // 命令を読む部分の読み込みを、先に済ませる（数えるのは、判定の中の呼び出しだけ）
  await rule.pre!({ id: 'w', name: 'run_command', args: { command: 'true' } }, ctx);
  let walks = 0;
  for (const name of ['realpath', 'readlink'] as const) {
    const original = fsp[name].bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    mock.method(fsp, name, (...args: unknown[]) => { walks += 1; return original(...args); });
  }
  syncBuiltinESMExports();
  try {
    const said = await rule.pre!({ id: 'c', name: 'run_command', args: { command } }, ctx);
    return { kind: said.kind, walks };
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test('**無い名前を 1,000 個並べた cp は、名前ごとにファイルシステムを辿らない（帳簿の B-051）**', async () => {
  const root = await tempDir('aas-names-speed-');
  await mkdir(join(root, 'out'));
  const command = `cp ${Array.from({ length: 1000 }, (_, i) => `n${i}`).join(' ')} out`;
  for (const rule of [guarded, workspaceBoundary]) {
    const { kind, walks } = await asked(rule, root, command);
    assert.equal(kind, 'allow');
    assert.ok(walks < 100, `${rule.name}: realpath と readlink を ${walks} 回呼んだ（名前の数に比例している）`);
  }
});

test('在る名前（リンクも）は、今までどおり辿って、行き着く先で照らす', { skip: process.platform === 'win32' ? 'リンクを作る権限が要る' : false }, async () => {
  const root = await tempDir('aas-names-speed-');
  await mkdir(join(root, 'out'));
  await writeFile(join(root, '.env'), 'A=1\n');
  // 守っているファイルを指すリンクと、まだ無い外のファイルを指すリンク
  await symlink('.env', join(root, 'alias'));
  await symlink('../made-outside.txt', join(root, 'dangling'));
  assert.equal((await asked(guarded, root, 'cp out/a.txt alias')).kind, 'deny');
  assert.equal((await asked(workspaceBoundary, root, 'cp out/a.txt dangling')).kind, 'deny');
  // 大小の違う名前は、別の名前（大小を区別する所では、無い名前）
  assert.equal((await asked(guarded, root, 'cp out/a.txt plain.txt')).kind, 'allow');
});
