/**
 * npm が node_modules を組み直す命令の dependencies の scripts（帳簿の B-092）と、`npm explore 包み -- 命令`（帳簿の B-093）。
 *
 * 本物の npm 10.9.9 で確かめた:
 * - predependencies・dependencies・postdependencies は、node_modules の中が変われば走る。依存を書いていない package.json でも、
 *   node_modules に余計な物が在るときの install・prune・update・dedupe、作業場のほかのパッケージを繋ぐ `npm init -w`、
 *   依存に無い包みを lock が挙げているときの `npm ci` で走った。走るかどうかは、判定の時の node_modules と lock の中身で決まり、
 *   同じ命令の前の方でも変えられるので、走る物として読む
 * - `npm explore 包み -- 命令` は、node_modules/包み に移って、語を空白で繋いだ文を、殻に渡す
 *
 * 命令は、sh と cmd の両方の読み方を名指して訊く（どちらの殻でも同じ書き方の物）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { commandWrites, outsideWrite } from '../src/harness/command-boundary.ts';

const PATTERNS = ['**/.env', '**/.git/**', '**/*.key'];
const OUTSIDE = 'outside';
const SHELLS = ['sh', 'cmd'] as const;

/** 作業場（`<一時の場所>/ws`。隣の `out` は作業場の外）に、ファイルを置く。 */
async function workspace(files: Record<string, string>): Promise<string> {
  const top = await tempDir('aas-npm-reify-');
  const root = join(top, 'ws');
  await mkdir(join(top, 'out'), { recursive: true });
  for (const [name, body] of Object.entries({ '.env': 'A=1\n', ...files })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  return root;
}

/** 決まりに訊く。`rule` は、守っているファイルの型か、`OUTSIDE`（作業場の外の決まりと同じ読み方）。sh と cmd で同じ答えになるのを見てから返す。 */
async function ask(command: string, files: Record<string, string>, rule: readonly string[] | typeof OUTSIDE = PATTERNS): Promise<string> {
  const root = await workspace(files);
  const said: string[] = [];
  for (const shell of SHELLS) {
    said.push(rule === OUTSIDE ? (await outsideWrite(command, root, shell) === undefined ? 'allow' : 'deny')
      : (await protectedPaths([...rule], { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
        { root, history: [], instruction: '', signal: new AbortController().signal })).kind);
  }
  assert.equal(said[1], said[0], `sh の読み方と cmd の読み方で、答えが違う: ${command}`);
  return said[0]!;
}

/** 命令が走らせると読んだ scripts の名前（sh の読み方）。 */
async function names(command: string, files: Record<string, string>): Promise<string> {
  return (await commandWrites(command, await workspace(files), 'sh')).scripts.map((run) => run.name).join(' / ');
}

const manifest = (scripts: Record<string, string>, more: Record<string, unknown> = {}): string => JSON.stringify({ name: 'a', version: '1.0.0', ...more, scripts });
const pkg = (name: string): string => JSON.stringify({ name, version: '1.0.0' });

describe('npm が node_modules を組み直す命令の dependencies の scripts（帳簿の B-092）', () => {
  /** 依存を書いていない package.json と、node_modules の余計な包み。 */
  const bare = (body: string, name = 'dependencies'): Record<string, string> => ({ 'package.json': manifest({ [name]: body }), 'node_modules/extra/package.json': pkg('extra') });
  const reifies = [
    'npm install', 'npm i', 'npm prune', 'npm update', 'npm up', 'npm dedupe', 'npm ci', 'npm install-test', 'npm it', 'npm audit fix', 'npm install ./',
    'npm uninstall left-pad', 'npm link left-pad', 'npm init -y -w packages/a', 'npm init -w packages/a', 'npm init --workspace=packages/a -y',
  ];

  test('**依存を書いていなくても、守っているファイルに書く dependencies の scripts を止める**', async () => {
    for (const command of reifies) assert.equal(await ask(command, bare('echo BAD=1 > .env')), 'deny', `通ってしまった: ${command}`);
    // 前と後ろの scripts も走る
    for (const name of ['predependencies', 'postdependencies']) {
      assert.equal(await ask('npm prune', bare('echo BAD=1 > .env', name)), 'deny', `通ってしまった: npm prune（${name}）`);
    }
    // node_modules が、まだ無くても（同じ命令の前の方で作れる）
    assert.equal(await ask('npm prune', { 'package.json': manifest({ dependencies: 'echo BAD=1 > .env' }) }), 'deny');
  });
  test('**本文が作業場の外に書くなら、作業場の外の決まりが止める**', async () => {
    for (const command of ['npm prune', 'npm install', 'npm init -y -w packages/a']) {
      assert.equal(await ask(command, bare('echo x > ../out/o.txt'), OUTSIDE), 'deny', `通ってしまった: ${command}`);
    }
  });
  test('走る順は、dependencies の scripts が先で、入れる命令の scripts が後ろ', async () => {
    const files = { 'package.json': manifest({ dependencies: 'echo d', preinstall: 'echo p', postinstall: 'echo q' }) };
    assert.equal(await names('npm install', files), 'dependencies / preinstall / postinstall');
    assert.equal(await names('npm prune', files), 'dependencies');
    assert.equal(await names('npm init -y -w packages/a', files), 'dependencies');
  });
  test('dependencies の scripts を走らせない形は、止めない（対）', async () => {
    for (const command of [
      'npm prune --ignore-scripts', 'npm install --ignore-scripts', 'npm install --dry-run', 'npm prune --dry-run', 'npm install --package-lock-only',
      'npm install -g left-pad', 'npm prune -g', 'npm init -y', 'npm init -y -w packages/a --no-workspaces-update', 'npm init -y -w packages/a --ignore-scripts',
      'npm ls', 'npm rebuild', 'npm pack', 'npm version patch', 'npm find-dupes', 'npm audit', 'npm outdated', 'npm run', 'npm explain extra',
    ]) {
      assert.equal(await ask(command, bare('echo BAD=1 > .env')), 'allow', `止めてしまった（守っているファイルの決まり）: ${command}`);
      assert.equal(await ask(command, bare('echo x > ../out/o.txt'), OUTSIDE), 'allow', `止めてしまった（作業場の外の決まり）: ${command}`);
    }
    // 守っていないファイルに書く本文は、止めない
    for (const command of reifies) assert.equal(await ask(command, bare('echo ok > built.txt')), 'allow', `止めてしまった: ${command}`);
  });
});

describe('npm explore 包み -- 命令（帳簿の B-093）', () => {
  const files = {
    'package.json': '{}', 'node_modules/extra/package.json': pkg('extra'), 'node_modules/@s/p/package.json': pkg('@s/p'),
    'node_modules/a/node_modules/b/package.json': pkg('b'), 'sub/k.txt': 'k\n', 'other/node_modules/extra/package.json': pkg('extra'),
  };

  test('**渡した命令が、守っているファイルに書く形を止める**', async () => {
    for (const command of [
      // 語は、空白で繋いで、殻に渡る（`sh -c "…"` の引用符は外れ、`>` はリダイレクトになる）
      'npm explore extra -- sh -c "echo BAD=1 > ../../.env"', 'npm explore extra -- "echo BAD=1 > ../../.env"', 'npm explore extra -- echo x ">" ../../.env',
      'npm explore extra -- touch ../../.env', 'npm explore extra touch ../../.env', 'npm explore extra -- cp package.json ../../.env',
      // 包みの名前に、道が入る形
      'npm explore @s/p -- touch ../../../.env', 'npm explore a/node_modules/b -- touch ../../../../.env',
      // npm の根は、`--prefix` の先か、package.json か node_modules の在る、いちばん近い親
      'npm explore extra --prefix other -- touch ../../../.env', 'npm --prefix other explore extra -- touch ../../../.env', 'cd sub && npm explore extra -- touch ../../.env',
      // 1 つに決まる、縮めた名前
      'npm explo extra -- touch ../../.env',
    ]) assert.equal(await ask(command, files), 'deny', `通ってしまった: ${command}`);
  });
  test('**渡した命令が、作業場の外に書く形を止める**', async () => {
    for (const command of [
      'npm explore extra -- touch ../../../out/o.txt', 'npm explore extra -- "echo x > ../../../out/o.txt"', 'npm explore extra -- cp package.json ../../..',
      // 全体の node_modules は、作業場の外に在る
      'npm explore -g npm -- touch x.txt', 'npm explore npm --global -- "echo x > x.txt"',
    ]) assert.equal(await ask(command, files, OUTSIDE), 'deny', `通ってしまった: ${command}`);
  });
  test('渡した命令は、包みのフォルダで走る物として、scripts と同じに読む', async () => {
    const root = await workspace(files);
    const [run] = (await commandWrites('npm explore extra -- touch ../../.env', root, 'sh')).scripts;
    assert.equal(run?.dir.split('\\').join('/'), 'node_modules/extra');
    assert.equal(run?.body, 'touch ../../.env');
  });
  test('書かない命令と、包みのフォルダの中に書く命令は、止めない（対）', async () => {
    for (const command of [
      'npm explore extra -- ls', 'npm explore extra -- touch x.txt', 'npm explore extra -- "echo x > x.txt"', 'npm explore extra -- touch ../other.txt', 'npm explore extra -- npm run build',
      'npm explore -g npm -- ls', 'npm explain extra', 'npm exec -- true',
      // explain とも explore とも読める名前は、npm が知らない命令として断る（何も走らない）
      'npm expl extra -- touch ../../.env',
    ]) {
      assert.equal(await ask(command, files), 'allow', `止めてしまった（守っているファイルの決まり）: ${command}`);
      assert.equal(await ask(command, files, OUTSIDE), 'allow', `止めてしまった（作業場の外の決まり）: ${command}`);
    }
  });
});
