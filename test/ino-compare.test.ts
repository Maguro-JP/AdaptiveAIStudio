/**
 * ファイルの番号（ino）を、数で比べさせない。
 *
 * Windows（NTFS）の番号は 2^53 を超える。`stat()` の既定の形（数）で読むと、続けて作った 2 つのファイルの番号（隣どうし）が同じ値に丸められ、
 * 別のファイルを同じと読む。2026-12-23 の CI（windows-latest）で、「一時ファイルから置き換える」を番号で確かめる試験が、これで落ちた
 * （置き換える前も後も 10133099162361636）。試験の側の同じ直しが 3 回目になったので、書き方を機械で止める
 * （docs/DECISIONS.md の「inode を比べる試験は bigint で読む」）。
 *
 * 見る形: 番号を読む行は、同じ行で `bigint: true` を渡して読むか、その行の変数が、同じファイルの中で `bigint: true` を渡した
 * stat・lstat・fstat（Sync も）からだけ入っていること。どこから入ったかを読めない変数の番号も、拾う。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const root = join(import.meta.dirname, '..');
const READS = /\.ino\b/;
const NAMED = /\b([A-Za-z_$][\w$]*)\.ino\b/g;
const STAT = /\b(?:l?stat|fstat)(?:Sync)?\(/;
const BIG = 'bigint: true';

/** `text` の中の、番号を数で読む所（行番号と、読んだ変数）。 */
function looseIno(text: string): string[] {
  const lines = text.split('\n');
  const found: string[] = [];
  lines.forEach((line, at) => {
    if (!READS.test(line) || line.includes(BIG) || /^\s*(?:\/\/|\/?\*)/.test(line)) return;
    const names = [...line.matchAll(NAMED)].map((m) => m[1]!);
    // `(await stat(p)).ino` のように、変数を通さずに読む形
    if (names.length === 0) found.push(`${at + 1} 行目`);
    for (const name of new Set(names)) {
      const assigned = new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}\\s*(?::[^=;]+)?=(?![=>])`);
      const from = lines.filter((l) => assigned.test(l) && STAT.test(l));
      if (from.length === 0 || from.some((l) => !l.includes(BIG))) found.push(`${at + 1} 行目の ${name}`);
    }
  });
  return found;
}

/** 見るファイル（src・test・scripts の下のコード。このファイルは、見る形を文字で持つので外す）。 */
async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'vendor') out.push(...await sources(path));
    } else if (/\.(?:ts|mts|mjs|js)$/.test(entry.name) && join(root, path) !== import.meta.filename) out.push(path);
  }
  return out;
}

test('**ファイルの番号（ino）を読む所は、どれも bigint で読む**', async () => {
  const wrong: string[] = [];
  for (const dir of ['src', 'test', 'scripts']) {
    for (const path of await sources(dir)) {
      for (const where of looseIno(await readFile(join(root, path), 'utf8'))) wrong.push(`${relative(root, join(root, path)).split(sep).join('/')} の ${where}`);
    }
  }
  assert.deepEqual(wrong, [], '番号を数で読んでいる（stat に { bigint: true } を渡す。Windows の番号は 2^53 を超え、隣の番号と同じ値に丸められる）');
});

test('見る形: 数で読む形は拾い、bigint で読む形は拾わない（対）', () => {
  // 数にすると、隣の番号は同じ値になる（落ちた試験の番号）
  assert.equal(Number(10133099162361636n), Number(10133099162361637n));
  assert.notEqual(10133099162361636n, 10133099162361637n);
  const loose = [
    'const before = (await stat(path)).ino;',
    'const a = statSync(p);\nlet b;\ntry { b = statSync(q, { bigint: true }); } catch { b = undefined; }\nreturn a.ino === b.ino;',
    'const s = await lstat(p, { bigint: true });\nconst t = await lstat(q);\nreturn s.ino === t.ino;',
    // どこから入ったかを読めない変数
    'export const same = (a, b) => a.ino === b.ino;',
  ];
  assert.deepEqual(loose.map((text) => looseIno(text).length > 0), [true, true, true, true], '数で読む形を拾わなかった');
  const exact = [
    'const before = (await stat(path, { bigint: true })).ino;\nassert.notEqual((await stat(path, { bigint: true })).ino, before);',
    'const a = statSync(p, { bigint: true });\nlet b: BigIntStats | undefined;\ntry { b = statSync(q, { bigint: true }); } catch { b = undefined; }\nreturn b !== undefined && a.ino === b.ino && a.dev === b.dev;',
    'let first: BigIntStats;\ntry { first = await stat(path, { bigint: true }); } catch { return; }\nconst again = await stat(path, { bigint: true });\nif (again.ino !== first.ino) return;',
    // 注釈と、番号を読まない行
    '// 番号（s.ino）は bigint で読む\nconst size = (await stat(path)).size;\nconst s = info.inode;',
  ];
  assert.deepEqual(exact.map(looseIno), [[], [], [], []], 'bigint で読む形を拾った');
});
