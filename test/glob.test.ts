/**
 * 保護パターンの照合。
 *
 * ここが当たらないと、**守っているつもりで守れていない**。
 * 既定の保護に `.git/**` が入っていたのに、何にも当たっていなかった。
 * 当たる側と当たらない側の両方を置く。片方だけだと
 * 「常に真」「常に偽」で通ってしまう。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { minimatch } from '../src/harness/glob.ts';

/** 当たるべき組と、当たってはいけない組。 */
const HIT: [string, string][] = [
  ['.git/config', '.git/**'],
  ['.git/hooks/pre-commit', '.git/**'],
  ['secrets/key.txt', 'secrets/**'],
  ['secrets/a/b/key.txt', 'secrets/**'],
  ['a.ts', '**/*.ts'],
  ['src/a.ts', '**/*.ts'],
  ['src/deep/a.ts', '**/*.ts'],
  ['credentials.json', '**/credentials*'],
  ['app/credentials.json', '**/credentials*'],
  ['.env', '.env'],
  ['.env.local', '.env.*'],
  ['pnpm-lock.yaml', 'pnpm-lock.yaml'],
  ['a/b.lock', '**/*.lock'],
  ['src/a.ts', 'src/*.ts'],
  ['src/a.ts', 'src/?.ts'],
];

const MISS: [string, string][] = [
  ['src/deep/a.ts', 'src/*.ts'],
  ['other/key.txt', 'secrets/**'],
  ['gitignore', '.git/**'],
  ['a.js', '**/*.ts'],
  ['src/ab.ts', 'src/?.ts'],
  // `.` は普通の文字として扱う。正規表現の「何でも1文字」にしない。
  ['aenv', '.env'],
];

describe('保護パターンの照合', () => {
  for (const [path, pattern] of HIT) {
    test(`当たる: ${pattern} ← ${path}`, () => {
      assert.equal(minimatch(path, pattern), true);
    });
  }
  for (const [path, pattern] of MISS) {
    test(`当たらない: ${pattern} ← ${path}`, () => {
      assert.equal(minimatch(path, pattern), false);
    });
  }
  test('Windows の区切りでも同じに見る', () => {
    assert.equal(minimatch('.git\\config', '.git/**'), true);
  });
  test('**`**\/` や `*a` を重ねた型でも、照らし終える（帳簿の B-049）**', () => {
    // 照らし終えない読み方では、試験ごと止まる。別のプロセスで動かして、時間で打ち切る
    const code = [
      'const { minimatch } = await import(process.argv[1]);',
      'const path = "p/a/b/c/d/e/f/g/" + "a".repeat(60);',
      'const got = ["**/".repeat(300) + "x", "**/".repeat(300) + "a*", "**/" + "*a".repeat(40) + "b", "**/" + "*a".repeat(40)].map((p) => minimatch(path, p));',
      'process.stdout.write(JSON.stringify(got));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code, new URL('../src/harness/glob.ts', import.meta.url).href], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.error, undefined, `照らし終えない（${String(r.error)}）`);
    assert.equal(r.stdout, '[false,true,false,true]');
  });
});

describe('大小を区別しない機械の守り', () => {
  test('nocase なら .ENV も .env', () => {
    assert.equal(minimatch('.ENV', '.env', { nocase: true }), true);
    assert.equal(minimatch('Secrets/Key.txt', 'secrets/**', { nocase: true }), true);
  });
  test('既定では区別する（対）。Linux では別のファイル', () => {
    assert.equal(minimatch('.ENV', '.env'), false);
  });
});

test('**`**` は、名前に改行を含む道にも当たる**（守る型 `secrets/**` が、改行を挟んだ名前のファイルを守れていなかった）', () => {
  for (const path of ['secrets/x\ny', 'secrets/a\r', 'secrets/\u2028', 'secrets/sub/x\ny', 'secrets/\u2029/k']) assert.equal(minimatch(path, 'secrets/**'), true, JSON.stringify(path));
  assert.equal(minimatch('x\ny/.env', '**/.env'), true);
  assert.equal(minimatch('a\nb.pem', '**.pem'), true);
  // 当たらない物は、今までどおり当たらない
  assert.equal(minimatch('other/x\ny', 'secrets/**'), false);
  assert.equal(minimatch('secrets/a\n/b', 'secrets/*'), false);
  assert.equal(minimatch('secrets', 'secrets/**'), false);
});
