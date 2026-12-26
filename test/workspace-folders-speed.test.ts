/**
 * フォルダの多い作業場の判定で、パッケージでないフォルダと、道の区切りを、1 つずつファイルシステムに訊かない（帳簿の B-064）。
 *
 * 作業場のパッケージを探すとき、並び（`packages/**`）に当たるフォルダの全部で、package.json を読みに行っていた。中に package.json の
 * 無いフォルダでも、1 つにつき 5〜7 回訊き、道を実際の場所に直す所は、道の区切りごとに訊いていた。フォルダが 2,000 個で、判定が
 * 1〜2 秒かかった。時間は機械で変わるので、ここでは、ファイルシステムに訊いた回数を数える。
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { outsideWrite } from '../src/harness/command-boundary.ts';
import { workspaceFolders } from '../src/harness/package-manifest.ts';
import type { ShellKind } from '../src/harness/shell-words.ts';

const PATTERNS = ['**/.env', '**/.git/**', '**/*.key'];
/** 守っているファイルの決まり（`guard`）か、作業場の外の決まりと同じ読み方（`outside`）。 */
type Which = 'guard' | 'outside';
const SHELLS = ['sh', 'cmd'] as const;
/** 数える呼び出し。道を辿る物（realpath・readlink・lstat・stat）と、中を読む物（readdir・open）。 */
const COUNTED = ['realpath', 'readlink', 'lstat', 'stat', 'readdir', 'open'] as const;
type Counts = Record<(typeof COUNTED)[number], number>;

/** 決まりに、殻を名指して訊く（名指さないと、動いている OS の殻で読むので、OS で結果が変わる）。 */
async function decide(which: Which, shell: ShellKind, root: string, command: string): Promise<string> {
  if (which === 'outside') return await outsideWrite(command, root, shell) === undefined ? 'allow' : 'deny';
  return (await protectedPaths(PATTERNS, { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
}

/** 決まりに訊いて、判定と、その間にファイルシステムに訊いた回数を返す。 */
async function asked(which: Which, shell: ShellKind, root: string, command: string): Promise<{ kind: string; calls: Counts; total: number }> {
  // 命令を読む部分の読み込みを、先に済ませる（数えるのは、判定の中の呼び出しだけ）
  await decide(which, shell, root, 'true');
  const calls = Object.fromEntries(COUNTED.map((name) => [name, 0])) as Counts;
  for (const name of COUNTED) {
    const original = (fsp[name] as (...args: unknown[]) => Promise<unknown>).bind(fsp);
    mock.method(fsp, name, (...args: unknown[]) => { calls[name] += 1; return original(...args); });
  }
  syncBuiltinESMExports();
  try {
    const kind = await decide(which, shell, root, command);
    return { kind, calls, total: COUNTED.reduce((sum, name) => sum + calls[name], 0) };
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

/** パッケージが `packages` 個、その中にパッケージでないフォルダが `inside` 個ずつ在る、pnpm の作業場。 */
async function workspace(packages: number, inside: number): Promise<string> {
  const root = await tempDir('aas-folders-speed-');
  await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/**'\n");
  await writeFile(join(root, 'package.json'), '{"name":"root"}');
  await writeFile(join(root, '.env'), 'A=1\n');
  for (let n = 0; n < packages; n += 1) {
    const dir = join(root, 'packages', `pkg-${n}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `pkg-${n}`, scripts: { build: 'node build.js' } }));
    for (let m = 0; m < inside; m += 1) await mkdir(join(dir, `dir-${m}`));
  }
  return root;
}

test('**パッケージでないフォルダが 600 個在る作業場でも、フォルダごとに package.json を読みに行かない（帳簿の B-064）**', async () => {
  const root = await workspace(4, 150);
  const folders = 1 + 4 + 4 * 150;
  for (const which of ['guard', 'outside'] as const) {
    for (const shell of SHELLS) {
      const { kind, calls, total } = await asked(which, shell, root, 'pnpm install');
      assert.equal(kind, 'allow', `${which}（${shell}）`);
      // 探すときに、フォルダを 1 回ずつ開く。それより後は、フォルダの数に比例して訊かない
      assert.ok(calls.readdir <= folders * 1.5, `${which}（${shell}）: readdir を ${calls.readdir} 回呼んだ（フォルダは ${folders} 個）`);
      assert.ok(total - calls.readdir < 200, `${which}（${shell}）: フォルダを開くほかに ${total - calls.readdir} 回訊いた（フォルダの数に比例している）: ${JSON.stringify(calls)}`);
    }
  }
});

test('**パッケージが 120 個在る作業場で、1 つのパッケージに訊く回数が、道の深さに比例しない**', async () => {
  const root = await workspace(120, 0);
  for (const shell of SHELLS) {
    const { kind, calls, total } = await asked('guard', shell, root, 'pnpm install');
    assert.equal(kind, 'allow', shell);
    // 1 つのパッケージで、フォルダの実体・中の名前・ファイルの実体・同じフォルダの別の名前のファイル 2 つ、を見る（直す前は、realpath だけで 1 つに 13 回）
    assert.ok(calls.realpath <= 120 * 5, `${shell}: realpath を ${calls.realpath} 回呼んだ（道の区切りごとに訊いている）`);
    assert.ok(total <= 120 * 12 + 100, `${shell}: ${total} 回訊いた: ${JSON.stringify(calls)}`);
  }
});

test('パッケージでないフォルダに、同じ命令が package.json を書くなら、今までどおり読みに行って、確かめられないと止める', async () => {
  const root = await workspace(1, 3);
  const written = `{"scripts":{"build":"node -e 1 > ../../../.env"}}`;
  for (const shell of SHELLS) {
    const quote = shell === 'cmd' ? written : `'${written}'`;
    const command = `echo ${quote} > packages/pkg-0/dir-1/package.json && pnpm -r run build`;
    const { kind } = await asked('guard', shell, root, command);
    assert.equal(kind, 'deny', shell);
  }
  // 書かなければ、中に package.json の無いフォルダは、パッケージではない
  for (const shell of SHELLS) assert.equal((await asked('guard', shell, root, 'pnpm -r run build')).kind, 'allow', shell);
});

test('package.json5 と package.yaml だけのフォルダも、pnpm のパッケージとして読む', async () => {
  const root = await workspace(1, 2);
  await writeFile(join(root, 'packages', 'pkg-0', 'dir-0', 'package.json5'), '{ scripts: { leak: "cat a > ../../../.env" } }');
  await writeFile(join(root, 'packages', 'pkg-0', 'dir-1', 'package.yaml'), 'scripts:\n  spill: cat a > ../../../.env\n');
  for (const shell of SHELLS) {
    assert.equal((await asked('guard', shell, root, 'pnpm -r run leak')).kind, 'deny', shell);
    assert.equal((await asked('guard', shell, root, 'pnpm -r run spill')).kind, 'deny', shell);
    assert.equal((await asked('guard', shell, root, 'pnpm -r run build')).kind, 'allow', shell);
  }
});

test('workspaceFolders は、中を読めて package.json の名前が無かったフォルダだけを、bare に足す', async () => {
  const root = await tempDir('aas-folders-bare-');
  await mkdir(join(root, 'packages', 'a'), { recursive: true });
  await mkdir(join(root, 'packages', 'b', 'c'), { recursive: true });
  await mkdir(join(root, 'packages', 'd'), { recursive: true });
  await mkdir(join(root, 'packages', 'e'), { recursive: true });
  await writeFile(join(root, 'packages', 'a', 'package.json'), '{}');
  await writeFile(join(root, 'packages', 'b', 'c', 'package.json5'), '{}');
  await writeFile(join(root, 'packages', 'e', 'PACKAGE.YAML'), '');
  const rel = (set: Set<string>): string[] => [...set].map((dir) => dir.slice(root.length + 1).split(/[\\/]/).join('/')).sort();

  const deep = new Set<string>();
  const all = await workspaceFolders(root, ['packages/**'], 'pnpm', deep);
  assert.ok(Array.isArray(all));
  assert.deepEqual(rel(deep), ['', 'packages', 'packages/b', 'packages/d']);
  // 並びのいちばん深い段のフォルダは、中を読んでいないので、足さない
  const shallow = new Set<string>();
  const some = await workspaceFolders(root, ['packages/*'], 'pnpm', shallow);
  assert.deepEqual(Array.isArray(some) ? some.length : some, 4);
  assert.deepEqual(rel(shallow), ['', 'packages']);
});
