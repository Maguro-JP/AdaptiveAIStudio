/**
 * コミットを 1 本ずつ取り込む（`scripts/take.mjs`）。
 *
 * まとめて渡した cherry-pick が 1 本目を飛ばし、入っていないのに通ったように見えた。
 * 止まる形と、止まったあとに何が入っているかを、一時のリポジトリの本物の git で見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { onlyWithGit } from './git-here.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { CHECKS, parseArgs, runChecks } from '../scripts/take.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts', 'take.mjs');

/**
 * 回すチェックの台本（`.claude/skills` の下）は bundle に入らない（作業場にしか無い）。在るかで決めず、bundle であること
 * （一つ上に `.portable`）か、git の clone でないことで決める（在るかで決めると、消したとき黙って飛ぶ）。
 */
const inBundle = existsSync(join(root, '..', '.portable')) || !existsSync(join(root, '.git'));
const sourceOnly = inBundle ? { skip: '.claude/skills は作業場にしか無いので、bundle では確かめられません' } : {};

/** 作業ブランチ work と、取り込む元の other。利用者の git の設定と、フックから継ぐ GIT_* には頼らない。 */
async function repo() {
  const box = await tempDir('aas-take-');
  const cwd = join(box, 'work');
  mkdirSync(cwd);
  writeFileSync(join(box, 'gitconfig'), '');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  Object.assign(env, { GIT_CONFIG_GLOBAL: join(box, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
  const raw = (...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', env });
  const git = (...args: string[]): string => {
    const r = raw(...args);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (file: string, text: string): void => writeFileSync(join(cwd, file), text);
  const commit = (file: string, text: string, message: string): string => {
    write(file, text);
    git('add', file);
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const snapshot = (): string => [git('for-each-ref'), git('symbolic-ref', 'HEAD'), git('status', '--porcelain')].join('\n');
  /** 分かれた所から後の題（古い順） */
  const titles = (): string[] => git('log', '--reverse', '--format=%s', 'main..HEAD').split('\n').filter(Boolean);

  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'worker');
  git('config', 'user.email', 'worker');
  commit('a.txt', 'base\n', '最初');
  git('checkout', '-q', '-b', 'other');
  const first = commit('a.txt', 'fix\n', '1 本目の直し');
  const second = commit('b.txt', 'b\n', '2 本目の直し');
  git('checkout', '-q', '-b', 'work', 'main');
  return { git, raw, write, commit, run, snapshot, titles, first, second };
}

/** 何も変えずに、言った理由で止まる */
function stops(r: Awaited<ReturnType<typeof repo>>, why: RegExp, ...args: string[]): void {
  const before = r.snapshot();
  const got = r.run('--apply', ...args);
  assert.equal(got.status, 2, got.out);
  assert.match(got.out, /何も変えていません/);
  assert.match(got.out, why);
  assert.equal(r.snapshot(), before);
}

describe('取り込む', onlyWithGit, () => {
  test('既定は言うだけ。--apply で、渡した順に全部入り、数を言う', async () => {
    const r = await repo();
    const before = r.snapshot();
    const told = r.run(r.second, r.first);
    assert.equal(told.status, 0, told.out);
    assert.match(told.out, /2 本目の直し\n.*1 本目の直し\n.*--apply/);
    assert.equal(r.snapshot(), before);

    const done = r.run('--apply', r.second, r.first);
    assert.equal(done.status, 0, done.out);
    assert.match(done.out, /渡した 2 本と、増えた 2 本/);
    assert.deepEqual(r.titles(), ['2 本目の直し', '1 本目の直し']);
  });

  test('1 本目が衝突したら、2 本目に進まずに止まり、残りを言う', async () => {
    const r = await repo();
    r.commit('a.txt', 'mine\n', '手元の変更');
    const got = r.run('--apply', r.first, r.second);
    assert.equal(got.status, 2, got.out);
    assert.doesNotMatch(got.out, /何も変えていません/, '途中の状態が残っているのに、変えていないと言った');
    assert.match(got.out, /衝突したファイル:\n {2}a\.txt/);
    assert.match(got.out, /取り込めた物（0 本）:\n残り（2 本.*\n.*1 本目の直し\n.*2 本目の直し/);
    assert.deepEqual(r.titles(), ['手元の変更']);
    // 言ったとおりに直して終えれば、2 本目だけが残り、飛ばされる物は無い
    r.write('a.txt', 'both\n');
    r.git('add', 'a.txt');
    r.git('-c', 'core.editor=true', 'cherry-pick', '--continue');
    assert.deepEqual(r.titles(), ['手元の変更', '1 本目の直し']);
    assert.ok(got.out.includes(`--continue のあとに: npm run take -- --apply ${r.second.slice(0, 12)}\n`), got.out);
  });

  test('2 本目で失敗したら、取り込めた 1 本目を言う', async () => {
    const r = await repo();
    r.write('b.txt', '追跡していないファイル\n');
    const got = r.run('--apply', r.first, r.second);
    assert.equal(got.status, 2, got.out);
    assert.doesNotMatch(got.out, /何も変えていません/);
    assert.match(got.out, /取り込めた物（1 本）:\n.*1 本目の直し\n残り（1 本.*\n.*2 本目の直し/);
    assert.deepEqual(r.titles(), ['1 本目の直し']);
  });

  test('git が成功と言っても、題が元と違えば止まる', async () => {
    const r = await repo();
    // commit.cleanup が # の行を落とす設定だと、題が変わる
    r.git('config', 'commit.cleanup', 'strip');
    r.git('checkout', '-q', 'other');
    r.write('c.txt', 'c\n');
    r.git('add', 'c.txt');
    r.git('commit', '-q', '--cleanup=verbatim', '-m', '# 番号の題\n\n本文');
    const odd = r.git('rev-parse', 'HEAD');
    r.git('checkout', '-q', 'work');
    const got = r.run('--apply', odd, r.second);
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /合いません/);
    assert.deepEqual(r.titles(), ['本文']);
  });
});

describe('始める前に止まる', () => {
  test('まとめて渡した cherry-pick の途中（sequencer だけが残る形も）なら、何も変えない', onlyWithGit, async () => {
    const r = await repo();
    r.commit('a.txt', 'mine\n', '手元の変更');
    assert.notEqual(r.raw('cherry-pick', r.first, r.second).status, 0);
    stops(r, /途中/, r.second);
    // 変更も CHERRY_PICK_HEAD も消えて、sequencer だけが残る
    r.git('checkout', '-q', 'HEAD', '--', 'a.txt');
    r.git('update-ref', '--no-deref', '-d', 'CHERRY_PICK_HEAD');
    assert.ok(existsSync(r.git('rev-parse', '--path-format=absolute', '--git-path', 'sequencer')));
    assert.equal(r.git('status', '--porcelain'), '');
    stops(r, /途中/, r.second);
  });

  test('後ろの 1 本のメッセージにセッションの URL が在っても、1 本目から取り込まない', onlyWithGit, async () => {
    const r = await repo();
    r.git('checkout', '-q', 'other');
    const leaky = r.commit('c.txt', 'c\n', `題\n\nhttps://claude.ai/code/${'session'}_x`);
    r.git('checkout', '-q', 'work');
    stops(r, /セッションの URL/, r.first, leaky);
  });

  test('足しただけの変更・main の上・もう入っている物・2 回渡した物・読めない物でも、何も変えない', onlyWithGit, async () => {
    const r = await repo();
    stops(r, /もう今のブランチに入って/, r.first, 'main');
    stops(r, /2 回/, r.first, r.first);
    stops(r, /読めません/, `${r.first}..${r.second}`);
    r.git('checkout', '-q', 'main');
    stops(r, /main です/, r.first);
    r.git('checkout', '-q', 'work');
    r.write('d.txt', 'd\n');
    r.git('add', 'd.txt');
    stops(r, /コミットしていない変更/, r.first);
  });

  test('知らない引数と、コミットの無い呼び出しは受けない', () => {
    for (const argv of [[], ['--apply'], ['--aply', 'a']]) assert.throws(() => parseArgs(argv), { reason: 'usage' }, argv.join(' '));
  });
});

describe('--check', () => {
  test('落ちても残りを回し、落ちた物と、飛ばした物を分けて言う', async () => {
    const at = await tempDir('aas-take-check-');
    writeFileSync(join(at, 'here'), '');
    const node = (name: string, code: string, more = {}) => ({ name, needs: 'here', command: process.execPath, args: ['-e', code], ...more });
    const got = runChecks(at, [
      node('落ちる', 'console.log("見つけた物"); process.exit(1)'),
      node('通る', 'console.log("重大 0 / 注意 2")'),
      node('ファイルが無い', '', { needs: 'nowhere' }),
      node('コマンドが無い', '', { command: 'aas-no-such-command' }),
    ]);
    assert.deepEqual([got.failed, got.skipped], [['落ちる'], ['ファイルが無い', 'コマンドが無い']]);
    const out = got.lines.join('\n');
    assert.match(out, /見つけた物/);
    assert.match(out, /通る: 通りました（重大 0 \/ 注意 2）/);
    assert.match(out, /1 件が通り、1 件が落ち、2 件を飛ばしました（落ちた物: 落ちる）/);
  });

  test('チェックの無いリポジトリでも取り込めて、4 つとも飛ばしたと言う', onlyWithGit, async () => {
    const r = await repo();
    const got = r.run('--apply', '--check', r.first);
    assert.equal(got.status, 0, got.out);
    assert.match(got.out, /0 件が通り、0 件が落ち、4 件を飛ばしました/);
    assert.deepEqual(r.titles(), ['1 本目の直し']);
  });

  // 配る形の中では、台本が無くて落ちた（週に一度の回の bundle / Windows。帳簿の B-098）
  test('回すチェックは、このリポジトリに在る（名前が変わって、黙って飛ばすようにならない）', sourceOnly, () => {
    const scans = CHECKS.filter((c: { command: string }) => c.command === 'python3');
    assert.equal(scans.length, 3);
    for (const { needs } of scans) assert.ok(existsSync(join(root, needs)), needs);
  });
});
