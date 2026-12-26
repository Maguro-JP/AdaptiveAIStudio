/**
 * squash マージのあとに、作業ブランチを origin/main の上に載せ直す（`scripts/realign.mjs`）。
 *
 * 履歴を書き換えるツールなので、**動かない側（止まる形）を、動く側と同じだけ見る。**
 * 判定は表で、付け替えは本物の git で見る。ネットワークは使わない（origin は隣のフォルダの bare）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { onlyWithGit } from './git-here.ts';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { autoPicks, backupRef, decide, gitIsEnough, nextBranchName, parseArgs, pushCommand, realignedFrom, stopMessage } from '../scripts/realign.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'realign.mjs');

interface Commit { sha: string; tree: string; parents: string[] }
const c = (sha: string, tree: string, ...parents: string[]): Commit => ({ sha, tree, parents });

describe('何をするかの判定', () => {
  const main = c('m', 'tm', 'b');
  /** main に中身が入ったコミット（old）の上に、2 コミット積んだ形 */
  const chain = [c('h', 'th', 'n1'), c('n1', 't1', 'old'), c('old', 'tm', 'b'), c('b', 'tb')];
  const base = {
    dirty: [] as string[], inProgress: false, branch: 'work', head: chain[0], main, chain,
    mainIsAncestor: false, keep: undefined, squash: false, hasTitle: false,
  };
  const withMerge = [c('h', 'th', 'x'), c('x', 'tx', 'n1', 'm'), c('n1', 't1', 'old'), c('old', 'tm', 'b')];
  const table: [string, object, { action: string; reason?: string; picks?: string[] }][] = [
    ['汚れていれば止まる', { dirty: [' M a.txt'] }, { action: 'stop', reason: 'dirty' }],
    ['マージなどの途中なら止まる', { inProgress: true }, { action: 'stop', reason: 'in-progress' }],
    ['マージなどの途中なら、main と同じコミットでも止まる', { inProgress: true, head: main }, { action: 'stop', reason: 'in-progress' }],
    ['マージなどの途中なら、汚れていても、途中だと言って止まる', { inProgress: true, dirty: ['M  a.txt'] }, { action: 'stop', reason: 'in-progress' }],
    ['ブランチを指していなければ止まる', { branch: undefined }, { action: 'stop', reason: 'detached' }],
    ['main の上では止まる', { branch: 'main' }, { action: 'stop', reason: 'on-main' }],
    ['比べる main が無ければ止まる', { main: undefined }, { action: 'stop', reason: 'no-main' }],
    ['同じコミットなら、することは無い', { head: main }, { action: 'aligned' }],
    ['ツリーが同じなら、付け替えるだけ', { head: c('h', 'tm', 'b') }, { action: 'relink' }],
    ['境より上だけを、古い順に載せる', {}, { action: 'replay', picks: ['n1', 'h'] }],
    ['main のコミットそのものも境になる', { chain: [c('h', 'th', 'm'), main] }, { action: 'replay', picks: ['h'] }],
    ['境が無ければ自動では決めない', { chain: [c('h', 'th', 'b'), c('b', 'tb')] }, { action: 'stop', reason: 'no-boundary' }],
    ['間にマージが在れば自動では決めない', { chain: withMerge }, { action: 'stop', reason: 'merge-between' }],
    ['--keep は渡された順で載せる', { chain: withMerge, keep: [c('n1', 't1', 'old'), c('h', 'th', 'x')] }, { action: 'replay', picks: ['n1', 'h'] }],
    ['--keep にマージが在れば止まる', { keep: [c('x', 'tx', 'n1', 'm')] }, { action: 'stop', reason: 'keep-merge' }],
    ['--keep が空なら止まる', { keep: [] }, { action: 'stop', reason: 'keep-empty' }],
    ['--squash は、main を取り込み済みで題が在れば 1 本にする', { squash: true, mainIsAncestor: true, hasTitle: true }, { action: 'squash' }],
    ['--squash は、main を取り込んでいなければ止まる', { squash: true, hasTitle: true }, { action: 'stop', reason: 'not-merged' }],
    ['--squash は、題が無ければ止まる', { squash: true, mainIsAncestor: true }, { action: 'stop', reason: 'no-title' }],
    ['--merge は、main を取り込む', { merge: true }, { action: 'join' }],
    ['--merge は、main を取り込み済みなら何もしない', { merge: true, mainIsAncestor: true }, { action: 'joined' }],
    ['--merge でも、main の上では止まる', { merge: true, branch: 'main' }, { action: 'stop', reason: 'on-main' }],
    ['新しい名前を git が受けなければ止まる', { fresh: { name: 'a b', valid: false, exists: false } }, { action: 'stop', reason: 'new-invalid' }],
    ['新しい名前に main は使わせない（出す push が main への直接の push になる）', { fresh: { name: 'main', valid: true, exists: false } }, { action: 'stop', reason: 'new-invalid' }],
    ...['+work', 'tag', 'HEAD'].map((name): typeof table[number] => (
      [`push のコマンドが別の意味に読む名前は使わせない: ${name}`, { fresh: { name, valid: true, exists: false } }, { action: 'stop', reason: 'new-invalid' }])),
    ...['refs/x', 'heads/x', 'tags/x', 'remotes/x'].map((name): typeof table[number] => (
      [`先頭の語だけでは止めない: ${name}`, { fresh: { name, valid: true, exists: false } }, { action: 'replay', picks: ['n1', 'h'] }])),
    ['使えない名前と形が似ているだけなら止めない', { fresh: { name: 'tag-heads/x+1', valid: true, exists: false } }, { action: 'replay', picks: ['n1', 'h'] }],
    ['新しい名前が今のブランチなら止まる', { fresh: { name: 'work', valid: true, exists: true } }, { action: 'stop', reason: 'new-same' }],
    ['新しい名前がもう在れば止まる', { fresh: { name: 'next', valid: true, exists: true } }, { action: 'stop', reason: 'new-exists' }],
    ['新しい名前が使えるなら、載せる並びは同じ', { fresh: { name: 'next', valid: true, exists: false } }, { action: 'replay', picks: ['n1', 'h'] }],
    ['新しい名前でも、汚れていれば先に止まる', { dirty: [' M a.txt'], fresh: { name: 'next', valid: true, exists: false } }, { action: 'stop', reason: 'dirty' }],
  ];
  for (const [name, change, want] of table) {
    test(name, () => {
      const got = decide({ ...base, ...change });
      assert.deepEqual(got, want);
      if (want.action === 'stop') assert.ok(stopMessage(want.reason), `理由の文が無い: ${want.reason}`);
    });
  }

  test('境そのものがマージでも、境より上にマージが無ければ載せられる', () => {
    assert.deepEqual(autoPicks([c('h', 'th', 'x'), c('x', 'tm', 'n1', 'm')], main), { picks: ['h'] });
  });
});

describe('引数・名前・コマンド', () => {
  test('食い違う引数は受けない（黙って片方を捨てない）', () => {
    for (const argv of [['--aply'], ['--keep'], ['--keep', '--apply'], ['--keep', 'a', '--squash'], ['-m', '題'], ['--squash', '-m', '題', '-F', 'f'],
      ['--merge', '--squash', '-m', '題'], ['--merge', '--keep', 'a'], ['--merge', '--new-branch', 'n'], ['--merged-head', 'a'], ['--merge', '--merged-head']]) {
      assert.throws(() => parseArgs(argv), { reason: 'usage' }, argv.join(' '));
    }
    assert.equal(parseArgs([]).apply, false);
  });

  test('--new-branch は名前を取る。名前が無ければ受けない', () => {
    assert.equal(parseArgs(['--apply', '--new-branch', 'claude/x-2']).newBranch, 'claude/x-2');
    assert.equal(parseArgs(['--apply']).newBranch, undefined);
    for (const argv of [['--new-branch'], ['--new-branch', '--apply']]) {
      assert.throws(() => parseArgs(argv), { reason: 'usage' }, argv.join(' '));
    }
  });

  test('新しい名前の案は、元の名前に時刻を足す。前に足した時刻は外す（名前が伸び続けない）', () => {
    const now = new Date('2026-12-22T00:00:00Z');
    const first = nextBranchName('claude/topic-ab12cd', now);
    assert.equal(first, 'claude/topic-ab12cd-1797897600');
    assert.equal(nextBranchName(first, new Date(now.getTime() + 60_000)), 'claude/topic-ab12cd-1797897660');
    // 年月日のような短い数字は、前に足した時刻と読まない
    assert.equal(nextBranchName('fix-20261222', now), 'fix-20261222-1797897600');
  });

  test('新しい名前の案は、先頭の + を外す（+ で始まる名前は --new-branch が断る）。外して何も残らなければ work にする', () => {
    const now = new Date('2026-12-22T00:00:00Z');
    const rows = [['+x', 'x'], ['++x/+y', 'x/+y'], ['+', 'work'], ['+-1797890000', 'work'], ['+x-1797890000', 'x'],
      // + だけを外すと、git が受けない名前になる形
      ['+-x', 'x'], ['+/x', 'x'], ['+.x', 'x'], ['heads/x', 'heads/x'], ['a+b', 'a+b']];
    for (const [branch, want] of rows) assert.equal(nextBranchName(branch, now), `${want}-1797897600`, branch);
  });

  test('スナップショットの名前は、UTC の時刻と旧 sha の頭 7 桁', () => {
    assert.equal(backupRef(new Date('2026-12-22T00:05:09.123Z'), 'a'.repeat(40)), 'refs/realign/backup/20261222-000509-aaaaaaa');
  });

  test('push のコマンドは、手元の remote の sha を添える。無ければ -u。シェルが読む文字は包む', () => {
    assert.equal(pushCommand({ remote: 'origin', branch: 'claude/x', remoteSha: 'abc' }),
      'git push --force-with-lease=claude/x:abc origin claude/x');
    assert.equal(pushCommand({ remote: 'origin', branch: 'claude/x', remoteSha: undefined }), 'git push -u origin claude/x');
    assert.equal(pushCommand({ remote: 'origin', branch: 'a;b', remoteSha: undefined }), "git push -u origin 'a;b'");
  });

  test('付け替える前の先頭だけを reflog から拾う（reset などで動いた前の先頭は拾わない）', () => {
    const reflog = [
      { sha: 'd', message: 'commit: 題' }, { sha: 'c', message: 'realign' },
      { sha: 'b', message: 'reset: moving to b' }, { sha: 'a', message: 'commit: realign' },
    ];
    assert.deepEqual(realignedFrom(reflog), ['b']);
    assert.deepEqual(realignedFrom([]), []);
  });

  test('git は 2.40 から足りる（merge-tree の --merge-base が入った版）', () => {
    assert.equal(gitIsEnough('git version 2.39.5'), false);
    assert.equal(gitIsEnough('git version 2.40.0'), true);
    assert.equal(gitIsEnough('git version 2.47.1.windows.2'), true);
    assert.equal(gitIsEnough('git version 3.0.0'), true);
    assert.equal(gitIsEnough('?'), false);
  });
});

/** 作業の clone と、隣の bare の origin。利用者の git の設定と、フックから継ぐ GIT_* には頼らない。 */
async function clone() {
  const box = await tempDir('aas-realign-');
  const cwd = join(box, 'work');
  writeFileSync(join(box, 'gitconfig'), '');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  Object.assign(env, { GIT_CONFIG_GLOBAL: join(box, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
  const call = (at: string, args: string[], more: NodeJS.ProcessEnv = {}): string => {
    const r = spawnSync('git', ['-c', 'user.name=worker', '-c', 'user.email=worker', ...args], { cwd: at, encoding: 'utf8', env: { ...env, ...more } });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  const git = (...args: string[]): string => call(cwd, args);
  call(box, ['init', '-q', '--bare', '-b', 'main', 'origin.git']);
  call(box, ['init', '-q', '-b', 'main', 'work']);
  git('remote', 'add', 'origin', join(box, 'origin.git'));
  // script が作るコミットの committer も、この clone の中だけで決める
  git('config', 'user.name', 'realigner');
  git('config', 'user.email', 'realigner');
  /** 1 ファイルを書いてコミットする。author は committer と別にして、引き継ぎを見分ける */
  const commit = (file: string, text: string, message = file): string => {
    writeFileSync(join(cwd, file), text);
    git('add', file);
    call(cwd, ['commit', '-q', '-m', message], {
      GIT_AUTHOR_NAME: '書いた 人', GIT_AUTHOR_EMAIL: 'writer', GIT_AUTHOR_DATE: '1700000000 +0900',
    });
    return git('rev-parse', 'HEAD');
  };
  /** 作業ブランチの中身を、main に squash で入れて push する */
  const squashToMain = (): void => {
    git('checkout', '-q', 'main');
    git('merge', '-q', '--squash', 'work');
    git('commit', '-q', '-m', 'squash (#1)');
    git('push', '-q', 'origin', 'main');
    git('checkout', '-q', 'work');
  };
  /** main だけを別のファイルで先に進めて push する */
  const advanceMain = (): void => {
    git('checkout', '-q', 'main');
    commit('other.txt', 'other\n');
    git('push', '-q', 'origin', 'main');
    git('checkout', '-q', 'work');
  };
  /** 別の clone から、作業ブランチに 1 コミット積んで push する。手元は fetch だけする */
  const pushTheirs = (): string => {
    const at = join(box, 'theirs');
    call(box, ['clone', '-q', '-b', 'work', 'origin.git', 'theirs']);
    writeFileSync(join(at, 'theirs.txt'), 'theirs\n');
    call(at, ['add', 'theirs.txt']);
    call(at, ['commit', '-q', '-m', 'ほかの人の題']);
    call(at, ['push', '-q', 'origin', 'work']);
    git('fetch', '-q', 'origin');
    return git('rev-parse', 'origin/work');
  };
  /** 出た push の行を、そのまま打つ */
  const pushAsTold = (out: string): void => {
    const line = /push: git (push .+)/.exec(out)?.[1];
    assert.ok(line, out);
    git(...line.split(' '));
  };
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  /** 参照の全部・HEAD・作業のツリーの様子。変わっていないことを一度に見る */
  const snapshot = (): string => [git('for-each-ref'), git('symbolic-ref', 'HEAD'), git('status', '--porcelain')].join('\n');
  const backups = (): string[] => git('for-each-ref', '--format=%(objectname)', 'refs/realign').split('\n').filter(Boolean);

  commit('base.txt', 'base\n');
  git('push', '-q', 'origin', 'main');
  git('checkout', '-q', '-b', 'work');
  commit('a.txt', '1\n');
  commit('a.txt', '1\n2\n');
  commit('b.txt', 'b\n');
  return { cwd, git, commit, squashToMain, advanceMain, pushTheirs, pushAsTold, run, snapshot, backups };
}
type Clone = Awaited<ReturnType<typeof clone>>;

/** 前に入れた 3 コミットのあとに、main の取り込みのマージが間に在る形。載せるのは before と after だけ */
async function withMergeBetween(): Promise<{ r: Clone; before: string; after: string }> {
  const r = await clone();
  r.squashToMain();
  const before = r.commit('new.txt', 'new\n');
  r.advanceMain();
  r.git('merge', '-q', '--no-edit', 'origin/main');
  return { r, before, after: r.commit('new.txt', 'new\nmore\n') };
}

describe('本物の git で付け替える', onlyWithGit, () => {
  test('squash マージのあと、元の 3 コミットが残った形は、origin/main と同じコミットになる', async () => {
    const r = await clone();
    r.squashToMain();
    const old = r.git('rev-parse', 'work');
    const before = r.snapshot();
    const dry = r.run();
    assert.equal(dry.status, 0, dry.out);
    assert.match(dry.out, /--apply を付けてください/);
    assert.equal(r.snapshot(), before, '--apply なしで変わった');

    const done = r.run('--apply');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('rev-parse', 'work'), r.git('rev-parse', 'origin/main'));
    assert.deepEqual(r.backups(), [old]);
    assert.equal(r.git('status', '--porcelain'), '');
    assert.match(done.out, /git push -u origin work/);

    const again = r.run('--apply');
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /揃っています/);
    assert.deepEqual(r.backups(), [old], '揃っているのにスナップショットを足した');
  });

  test('マージのあとに積んだ 2 コミットだけが、author とメッセージごと origin/main の上に載る', async () => {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    r.squashToMain();
    r.commit('a.txt', '1\n2\n3\n', '題 1\n\n本文の 1 行目\n\n#5 本文の 2 行目');
    r.commit('日本語.txt', 'x\n', '題 2');
    writeFileSync(join(r.cwd, 'untracked.txt'), 'x'); // 追跡されていないファイルは、付け替えを止めない
    const facts = ['log', '-2', '--format=%an|%ae|%ad|%B|%T', '--date=raw'];
    const old = { sha: r.git('rev-parse', 'HEAD'), log: r.git(...facts) };
    const before = r.snapshot();
    assert.equal(r.run().status, 0);
    assert.equal(r.snapshot(), before, '--apply なしで変わった');

    const done = r.run('--apply');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('rev-parse', 'HEAD~2'), r.git('rev-parse', 'origin/main'));
    assert.equal(r.git(...facts), old.log);
    assert.equal(r.git('log', '-1', '--format=%cn'), 'realigner');
    assert.equal(r.git('status', '--porcelain'), '?? untracked.txt');
    assert.deepEqual(r.backups(), [old.sha]);
    assert.match(done.out, new RegExp(`git push --force-with-lease=work:${r.git('rev-parse', 'origin/work')} origin work`));

    // 出した戻し方が、そのとおりに効く
    const restore = /git (reset --hard \S+)/.exec(done.out)?.[1];
    assert.ok(restore, done.out);
    r.git(...restore.split(' '));
    assert.equal(r.git('rev-parse', 'HEAD'), old.sha);
  });

  test('**載せ直すとツリーが元と違ってしまう形では、何も変えない**', async () => {
    const r = await clone();
    r.squashToMain();
    const added = r.commit('new.txt', 'new\n');
    r.advanceMain();
    const before = r.snapshot();
    const auto = r.run('--apply');
    assert.equal(auto.status, 2, auto.out);
    assert.match(auto.out, /--keep/);
    const kept = r.run('--apply', '--keep', added);
    assert.equal(kept.status, 2, kept.out);
    // 付け替えたあとの確かめで戻したのではなく、付け替える前に止まっていること
    assert.match(kept.out, /載せ直すと、ツリーが元の先頭と違って[^]*other\.txt/);
    const squash = r.run('--apply', '--squash', '-m', '題');
    assert.equal(squash.status, 2, squash.out);
    assert.equal(r.snapshot(), before);
  });

  test('**載せ直しで衝突する形では、どのコミットかを言って、何も変えない**', async () => {
    const r = await clone();
    r.squashToMain();
    r.commit('a.txt', 'x\n');
    const second = r.commit('a.txt', 'y\n');
    const before = r.snapshot();
    const got = r.run('--apply', '--keep', second);
    assert.equal(got.status, 2, got.out);
    assert.ok(got.out.includes(second.slice(0, 7)) && got.out.includes('a.txt'), got.out);
    assert.equal(r.snapshot(), before);
  });

  test('**リモートに、取り込んでいないコミットが在れば止まる。取り込めば、それを消さない push になる**', async () => {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    const theirs = r.pushTheirs();
    r.squashToMain();
    // 同じコミットを含む別のブランチを付け替えて、スナップショットに theirs が在る形にしておく
    r.git('checkout', '-q', '-b', 'other', 'origin/work');
    assert.equal(r.run('--apply').status, 0);
    assert.deepEqual(r.backups(), [theirs]);
    r.git('checkout', '-q', 'work');
    const mine = r.commit('mine.txt', 'mine\n');

    const before = r.snapshot();
    for (const argv of [[], ['--apply']]) {
      const got = r.run(...argv);
      assert.equal(got.status, 2, got.out);
      assert.match(got.out, /取り込んでいないコミットが 1 本/);
      assert.ok(got.out.includes(`${theirs.slice(0, 7)} ほかの人の題`), got.out);
      assert.doesNotMatch(got.out, /git push/);
      assert.equal(r.snapshot(), before);
    }

    // 言われたとおりに取り込めば載せ直せて、push しても theirs の中身が残る
    r.git('merge', '-q', '--no-edit', 'origin/work');
    const done = r.run('--apply', '--keep', `${theirs},${mine}`);
    assert.equal(done.status, 0, done.out);
    r.pushAsTold(done.out);
    assert.equal(r.git('show', 'origin/work:theirs.txt'), 'theirs');
    assert.equal(r.git('rev-parse', 'origin/work'), r.git('rev-parse', 'work'));
  });

  test('**リモートにだけ在るコミットでも、中身が main に全部在れば止めずに、そう言う。中身が無ければ止まる**', async () => {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    const theirs = r.pushTheirs();
    r.squashToMain();
    const before = r.snapshot();
    const stopped = r.run('--apply');
    assert.equal(stopped.status, 2, stopped.out);
    assert.match(stopped.out, /取り込んでいないコミットが 1 本/);
    assert.equal(r.snapshot(), before);

    // 同じ中身が、別のコミットで main に入る。手元はそれを取り込んで、同じファイルを直す（手元と比べると衝突する形）
    r.git('checkout', '-q', 'main');
    r.commit('theirs.txt', 'theirs\n');
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', 'work');
    r.git('merge', '-q', '--no-edit', 'origin/main');
    r.commit('theirs.txt', 'mine\n');
    assert.equal(r.git('rev-list', '--count', 'origin/work', '--not', 'HEAD', 'origin/main'), '1');
    const done = r.run('--apply');
    assert.equal(done.status, 0, done.out);
    assert.match(done.out, /リモートにだけ在るコミットが 1 本在りますが、中身は/);
    r.pushAsTold(done.out);
    assert.notEqual(r.git('rev-parse', 'origin/work'), theirs);
    assert.equal(r.git('rev-parse', 'origin/work'), r.git('rev-parse', 'work'));
  });

  test('リモートにだけ在るコミットの中身が、main には無くても手元の先頭に全部在れば止めない。無ければ、そのことは言わない', async () => {
    const r = await clone();
    r.squashToMain();
    r.commit('new.txt', 'new\n');
    r.git('push', '-q', 'origin', 'work');
    assert.doesNotMatch(r.run().out, /リモートにだけ在る/);
    r.git('commit', '-q', '--amend', '-m', '書き直した題');
    const done = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(done.status, 0, done.out);
    assert.match(done.out, /リモートにだけ在るコミットが 1 本在りますが、中身は/);
  });

  test('付け替えたまま push せずに、もう一度付け替える形は止めない（リモートは自分の前の先頭のまま）', async () => {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    r.squashToMain();
    r.commit('new.txt', 'new\n');
    assert.equal(r.run('--apply').status, 0);
    r.squashToMain();
    r.commit('more.txt', 'more\n');
    const done = r.run('--apply');
    assert.equal(done.status, 0, done.out);
    r.pushAsTold(done.out);
    assert.equal(r.git('rev-parse', 'origin/work'), r.git('rev-parse', 'work'));
  });

  test('間にマージが在る形は自動では止まり、--keep の並びなら載せ直せる。済んだ変更は落とす', async () => {
    const { r, before, after } = await withMergeBetween();
    const tree = r.git('rev-parse', 'HEAD^{tree}');
    const was = r.snapshot();
    const auto = r.run('--apply');
    assert.equal(auto.status, 2, auto.out);
    assert.match(auto.out, /--squash/);
    assert.equal(r.run('--keep', `${before},${after}`).status, 0);
    assert.equal(r.snapshot(), was, '--apply なしで変わった');

    // 範囲で渡すと、済んだ b.txt のコミットと、main の側の 2 コミット（squash と other.txt）も並びに入る。どれも落ちる
    const done = r.run('--apply', '--keep', `${before}~2..${after}`);
    assert.equal(done.status, 0, done.out);
    assert.match(done.out, /2 コミットを載せ、3 コミットを落とし/);
    assert.equal(r.git('rev-parse', 'HEAD~2'), r.git('rev-parse', 'origin/main'));
    assert.equal(r.git('rev-parse', 'HEAD^{tree}'), tree);
  });

  test('--squash は、間にマージが在る形も 1 本にする', async () => {
    const { r } = await withMergeBetween();
    const tree = r.git('rev-parse', 'HEAD^{tree}');
    const was = r.snapshot();
    assert.equal(r.run('--squash', '-m', 'まとめた題').status, 0);
    assert.equal(r.snapshot(), was, '--apply なしで変わった');
    const done = r.run('--apply', '--squash', '-m', 'まとめた題');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('rev-parse', 'HEAD^'), r.git('rev-parse', 'origin/main'));
    assert.equal(r.git('rev-parse', 'HEAD^{tree}'), tree);
    assert.equal(r.git('log', '-1', '--format=%B'), 'まとめた題');
  });

  test('main の上に普通に積んだだけのブランチは、揃っていると言って触らない', async () => {
    const r = await clone();
    const before = r.snapshot();
    const got = r.run('--apply');
    assert.equal(got.status, 0, got.out);
    assert.match(got.out, /揃っています/);
    assert.equal(r.snapshot(), before);
  });

  test('作業のツリーか index が汚れていれば止まる', async () => {
    const r = await clone();
    r.squashToMain();
    appendFileSync(join(r.cwd, 'a.txt'), 'dirty\n');
    const before = r.snapshot();
    assert.equal(r.run('--apply').status, 2);
    assert.equal(r.snapshot(), before);
    r.git('add', 'a.txt');
    assert.equal(r.run('--apply').status, 2);
    assert.equal(r.backups().length, 0);
  });

  test('**付け替えている間にファイルが変わったら、元の先頭に戻す**', async () => {
    const r = await clone();
    r.squashToMain();
    const old = r.git('rev-parse', 'work');
    // 参照が変わった瞬間に、ほかの人がファイルを書いた形を、git のフックで作る
    const hooks = join(r.cwd, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'reference-transaction'), '#!/bin/sh\nif [ "$1" = committed ]; then echo late > a.txt; fi\n', { mode: 0o755 });
    const got = r.run('--apply');
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /元の先頭に戻しました/);
    assert.equal(r.git('rev-parse', 'work'), old);
    assert.deepEqual(r.backups(), []);
  });
});

/**
 * リモートに在るブランチを書き換える push（force push）を断られる所のための道。
 * 元のブランチを手元もリモートも動かさないことを、載せ直せることと同じだけ見る。
 */
describe('新しい名前のブランチに載せ直す（--new-branch）', onlyWithGit, () => {
  /** 参照の変更に割り込む git のフックを置く */
  const hook = (r: Clone, body: string): void => {
    const hooks = join(r.cwd, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'reference-transaction'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  /** work-2 を消す変更だけを断る */
  const refuseDelete = "if [ \"$1\" = prepared ] && grep -q ' 0000000000000000000000000000000000000000 refs/heads/work-2$'; then exit 1; fi";
  /** squash マージのあとに 1 コミット積んだ形。元のブランチは push してある */
  async function merged(): Promise<{ r: Clone; added: string; local: string; remote: string }> {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    r.squashToMain();
    const added = r.commit('new.txt', 'new\n', '新しい題');
    return { r, added, local: r.git('rev-parse', 'work'), remote: r.git('rev-parse', 'origin/work') };
  }
  const remoteHead = (r: Clone, branch: string): string => r.git('ls-remote', 'origin', `refs/heads/${branch}`).split(/\s/)[0] ?? '';

  test('**元のブランチを手元もリモートも動かさずに、新しい名前で origin/main の上に載る。push は普通の push で通る**', async () => {
    const { r, added, local, remote } = await merged();
    const before = r.snapshot();
    const dry = r.run('--new-branch', 'work-2');
    assert.equal(dry.status, 0, dry.out);
    assert.match(dry.out, /--apply を付けてください/);
    assert.equal(r.snapshot(), before, '--apply なしで変わった');

    const done = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('symbolic-ref', 'HEAD'), 'refs/heads/work-2');
    assert.equal(r.git('rev-parse', 'HEAD~1'), r.git('rev-parse', 'origin/main'));
    assert.equal(r.git('log', '-1', '--format=%an|%s'), '書いた 人|新しい題');
    assert.equal(r.git('rev-parse', 'HEAD^{tree}'), r.git('rev-parse', `${added}^{tree}`));
    assert.equal(r.git('status', '--porcelain'), '');
    assert.equal(r.git('rev-parse', 'work'), local, '手元の元のブランチが動いた');
    assert.deepEqual(r.backups(), [], '元のブランチが残るのに、スナップショットを足した');
    assert.match(done.out, /push: git push -u origin work-2$/m);
    assert.doesNotMatch(done.out, /force-with-lease/, done.out);

    r.pushAsTold(done.out);
    assert.equal(remoteHead(r, 'work-2'), r.git('rev-parse', 'HEAD'));
    assert.equal(remoteHead(r, 'work'), remote, 'リモートの元のブランチが動いた');

    // 出した戻し方が、そのとおりに効く
    const back = /戻し方: git (switch \S+)/.exec(done.out)?.[1];
    assert.ok(back, done.out);
    r.git(...back.split(' '));
    assert.equal(r.git('rev-parse', 'HEAD'), local);
    assert.equal(r.git('status', '--porcelain'), '');
  });

  test('同じ名前で付け替えたあとに push を断られた形（手元は載せ直し済み、リモートは元のまま）でも、作り直さずに切り替える', async () => {
    const { r } = await merged();
    const same = r.run('--apply');
    assert.equal(same.status, 0, same.out);
    // 同じ名前のままだと force が要る。そのときは、新しい名前の案を添える
    assert.match(same.out, /force-with-lease/);
    assert.match(same.out, /--new-branch work-\d{10,} を足すと/, same.out);
    const head = r.git('rev-parse', 'HEAD');

    const done = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('symbolic-ref', 'HEAD'), 'refs/heads/work-2');
    assert.equal(r.git('rev-parse', 'HEAD'), head, '載せ直し済みのコミットを作り直した');
    assert.match(done.out, /今の先頭のまま/);
    r.pushAsTold(done.out);
    assert.equal(remoteHead(r, 'work-2'), head);
  });

  test('中身が全部 main に入っていれば、新しいブランチは origin/main そのものになる', async () => {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    r.squashToMain();
    const done = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('symbolic-ref', 'HEAD'), 'refs/heads/work-2');
    assert.equal(r.git('rev-parse', 'HEAD'), r.git('rev-parse', 'origin/main'));
    assert.equal(r.git('status', '--porcelain'), '');
  });

  test('**使えない名前・今の名前・もう在る名前（手元、リモート、タグ）・main・push が別の意味に読む名前では、何も変えない**', async () => {
    const { r } = await merged();
    r.git('branch', 'taken');
    r.git('push', '-q', 'origin', 'work:refs/heads/remote-only');
    r.git('tag', 'v1');
    r.git('tag', 'v2-tree', 'HEAD^{tree}'); // コミットを指さないタグでも、名前はあいまいになる
    const before = r.snapshot();
    const unusable = ['+work', 'tag', 'HEAD', 'refs/heads/main', 'heads/main'];
    for (const name of ['a b', 'work', 'taken', 'remote-only', 'v1', 'v2-tree', 'main', '@{-1}', 'x..y', ...unusable]) {
      const got = r.run('--apply', '--new-branch', name);
      assert.equal(got.status, 2, `${name}: ${got.out}`);
      assert.match(got.out, /何も変えていません/, name);
      assert.equal(r.snapshot(), before, `${name} で変わった`);
    }
  });

  test('**heads/x という名前のブランチで、案の名前がそのまま通り、出した push で載る**', async () => {
    const { r } = await merged();
    r.git('branch', '-m', 'work', 'heads/x');
    r.git('push', '-q', 'origin', 'refs/heads/heads/x:refs/heads/heads/x');
    r.git('fetch', '-q', 'origin');
    const hint = r.run().out.match(/--new-branch (heads\/x-\d{10,}) を足すと/)?.[1];
    assert.ok(hint, r.run().out);
    const done = r.run('--apply', '--new-branch', hint);
    assert.equal(done.status, 0, done.out);
    assert.match(done.out, new RegExp(`push: git push -u origin ${hint}$`, 'm'));
    r.pushAsTold(done.out);
    assert.equal(remoteHead(r, hint), r.git('rev-parse', 'HEAD'));
  });

  test('**短い名前が、作るブランチのほかの物にも当たるときは、もう在る名前だと言って止まる**', async () => {
    const { r } = await merged();
    r.git('branch', 'taken');
    r.git('tag', 'v1');
    r.git('update-ref', 'refs/custom/one', 'HEAD');
    r.git('update-ref', 'refs/remotes/other/HEAD', 'HEAD');
    const before = r.snapshot();
    const names = ['taken', 'refs/heads/main', 'heads/main', 'refs/tags/v1', 'tags/v1', 'v1', 'custom/one', 'origin/main', 'remotes/origin/main', 'other'];
    for (const name of names) {
      const got = r.run('--apply', '--new-branch', name);
      assert.equal(got.status, 2, `${name}: ${got.out}`);
      assert.match(got.out, /もう在ります/, name);
      assert.equal(r.snapshot(), before, `${name} で変わった`);
    }
  });

  test('**リモートの元のブランチに、取り込んでいないコミットが在れば止まる（新しいブランチに入らず、取り残される）**', async () => {
    const { r } = await merged();
    r.pushTheirs();
    const before = r.snapshot();
    const got = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /ほかの人の題/);
    assert.match(got.out, /取り残されます/);
    assert.doesNotMatch(got.out, /リモートから消えます/, '消えない形なのに、消えると言った');
    assert.equal(r.snapshot(), before);
  });

  test('**載せ直すとツリーが元と違ってしまう形では、新しいブランチも作らない**', async () => {
    const { r, added } = await merged();
    r.advanceMain();
    const before = r.snapshot();
    const got = r.run('--apply', '--new-branch', 'work-2', '--keep', added);
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /ツリーが元の先頭と違って/);
    assert.equal(r.snapshot(), before);
  });

  test('**切り替えている間にファイルが変わったら、元のブランチに戻して、作ったブランチを消す**', async () => {
    const { r, local } = await merged();
    const hooks = join(r.cwd, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'reference-transaction'), '#!/bin/sh\nif [ "$1" = committed ]; then echo late > a.txt; fi\n', { mode: 0o755 });
    const got = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /元のブランチに戻しました/);
    assert.equal(r.git('symbolic-ref', 'HEAD'), 'refs/heads/work');
    assert.equal(r.git('rev-parse', 'work'), local);
    assert.equal(r.git('for-each-ref', 'refs/heads/work-2'), '', '作ったブランチが残った');
  });

  test('**HEAD を向け替えられなければ、作ったブランチを消して、何も変えない。邪魔が無くなれば通る**', async () => {
    const { r } = await merged();
    const before = r.snapshot();
    const lock = join(r.cwd, '.git', 'HEAD.lock');
    writeFileSync(lock, '');
    const got = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /何も変えていません/);
    assert.match(got.out, /HEAD\.lock/, '失敗の理由を言っていない');
    assert.doesNotMatch(got.out, /変更が見つかり/, '見つかっていない変更を、見つかったと言った');
    assert.equal(r.snapshot(), before);

    rmSync(lock);
    const done = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('symbolic-ref', 'HEAD'), 'refs/heads/work-2');
  });

  test('**HEAD を向け替えられず、作ったブランチも消せなければ、残ったブランチの名前を言う**', async () => {
    const { r } = await merged();
    writeFileSync(join(r.cwd, '.git', 'HEAD.lock'), '');
    hook(r, refuseDelete);
    const got = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(got.status, 2, got.out);
    assert.notEqual(r.git('for-each-ref', 'refs/heads/work-2'), '', '消せない形になっていない');
    assert.match(got.out, /残ったブランチ: work-2$/m);
    assert.doesNotMatch(got.out, /何も変えていません|変更が見つかり/);
  });

  test('**切り替えたあとに変更が見つかって戻し切れなければ、作ったブランチの名前も言う**', async () => {
    const { r } = await merged();
    hook(r, `if [ "$1" = committed ]; then echo late > a.txt; fi\n${refuseDelete}`);
    const got = r.run('--apply', '--new-branch', 'work-2');
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /変更が見つかり/);
    assert.match(got.out, /元のブランチ: work$/m);
    assert.match(got.out, /作ったブランチ: work-2$/m);
    assert.doesNotMatch(got.out, /何も変えていません/);
  });
});

describe('マージなどの途中では載せ直さない', onlyWithGit, () => {
  test('**マージ・cherry-pick・revert の途中なら、変更が無く見えても、何も変えずに止まる**', async () => {
    const r = await clone();
    r.squashToMain();
    const stops = (head: string): void => {
      const pending = r.git('rev-parse', head);
      assert.equal(r.git('status', '--porcelain'), '', '変更が無く見える形になっていない');
      const before = r.snapshot();
      for (const argv of [[], ['--apply'], ['--new-branch', 'n'], ['--apply', '--new-branch', 'n']]) {
        const got = r.run(...argv);
        assert.equal(got.status, 2, `${head} ${argv.join(' ')}: ${got.out}`);
        assert.match(got.out, /何も変えていません.*途中/);
        assert.equal(r.snapshot(), before);
        assert.equal(r.git('rev-parse', head), pending);
      }
    };
    r.git('merge', '-q', '--no-commit', '--no-ff', 'origin/main');
    stops('MERGE_HEAD');
    r.git('merge', '--abort');
    for (const head of ['CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
      r.git('update-ref', '--no-deref', head, 'HEAD');
      stops(head);
      r.git('update-ref', '--no-deref', '-d', head);
    }
    // 途中でなくなれば通る
    const done = r.run('--apply');
    assert.equal(done.status, 0, done.out);
  });
});

/**
 * リモートを書き換える push も、新しい名前のブランチの push も断られる所のための道。
 * 出した push が通ることと、まだ main に入っていない変更を消さないことを見る。
 */
describe('履歴を書き換えずに main を取り込む（--merge）', onlyWithGit, () => {
  /** push した 3 コミットを squash で main に入れ、そのあとに 1 コミット積んだ形 */
  async function merged(): Promise<{ r: Clone; old: string; added: string }> {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    const old = r.git('rev-parse', 'HEAD');
    r.squashToMain();
    return { r, old, added: r.commit('a.txt', '1\n2\nnew\n', '新しい題') };
  }
  const isAncestor = (r: Clone, sha: string): boolean => r.git('merge-base', sha, 'HEAD') === r.git('rev-parse', sha);
  /** 止まって、参照もツリーも変わっていないこと */
  const stops = (r: Clone, why: RegExp, ...more: string[]): void => {
    const before = r.snapshot();
    for (const argv of [['--merge'], ['--merge', '--apply']]) {
      const got = r.run(...argv, ...more);
      assert.equal(got.status, 2, got.out);
      assert.match(got.out, why);
      assert.match(got.out, /何も変えていません/);
      assert.equal(r.snapshot(), before);
    }
  };

  test('**ツリーも積んだコミットも変わらず、main との差分は積んだ分だけになり、出した普通の push が通る。もう一度打っても足さない**', async () => {
    const { r, old, added } = await merged();
    const before = r.snapshot();
    const dry = r.run('--merge', '--merged-head', old);
    assert.equal(dry.status, 0, dry.out);
    assert.match(dry.out, /1 file changed[^]*--apply を付けてください/);
    assert.equal(r.snapshot(), before, '--apply なしで変わった');

    const done = r.run('--merge', '--apply', '--merged-head', old);
    assert.equal(done.status, 0, done.out);
    assert.ok(done.out.includes(`マージ済みの先頭: ${old.slice(0, 7)}`), done.out);
    assert.match(done.out, /main との差分: 1 file changed/);
    assert.equal(r.git('rev-parse', 'HEAD^1', 'HEAD^2'), `${added}\n${r.git('rev-parse', 'origin/main')}`);
    assert.equal(r.git('rev-parse', 'HEAD^{tree}'), r.git('rev-parse', `${added}^{tree}`));
    assert.equal(r.git('diff', 'origin/main...HEAD'), r.git('diff', old, added));
    assert.equal(r.git('log', '-1', '--format=%s'), 'MERGE: squash マージのあとの origin/main を取り込む（履歴は書き換えない）');
    assert.equal(r.git('status', '--porcelain'), '');
    r.pushAsTold(done.out);
    assert.equal(r.git('rev-parse', 'origin/work'), r.git('rev-parse', 'HEAD'));

    const head = r.git('rev-parse', 'HEAD');
    const again = r.run('--merge', '--apply');
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /取り込み済み/);
    assert.equal(r.git('rev-parse', 'HEAD'), head);
  });

  test('**main に入ったほかの変更も取り込む。済んだファイルを両側で直していても、離れた行なら衝突しない。次の PR のあとも同じ形で続けられる**', async () => {
    const r = await clone();
    const first = r.commit('a.txt', '1\n2\n3\n4\n5\n6\n');
    r.squashToMain();
    const added = r.commit('a.txt', '1\n2\n3\n4\n5\nmine\n');
    r.git('checkout', '-q', 'main');
    r.commit('a.txt', 'theirs\n2\n3\n4\n5\n6\n');
    r.commit('other.txt', 'other\n');
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', 'work');
    // 分かれた所を基にすると、両側が足したファイルとして衝突する形
    assert.equal(spawnSync('git', ['merge-tree', '--write-tree', 'HEAD', 'origin/main'], { cwd: r.cwd }).status, 1);
    const done = r.run('--merge', '--apply', '-m', '渡した題', '--merged-head', first);
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('show', 'HEAD:a.txt'), 'theirs\n2\n3\n4\n5\nmine');
    assert.equal(r.git('show', 'HEAD:other.txt'), 'other');
    assert.equal(r.git('status', '--porcelain'), '');
    assert.equal(r.git('log', '-1', '--format=%s'), '渡した題');
    assert.ok(isAncestor(r, added) && isAncestor(r, 'origin/main'));

    const second = r.git('rev-parse', 'HEAD');
    r.squashToMain();
    r.commit('b.txt', 'b2\n');
    const next = r.run('--merge', '--apply', '--merged-head', second);
    assert.equal(next.status, 0, next.out);
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'b.txt');
  });

  test('**積んだ物と main のほかの変更がぶつかれば、ファイルを言って、何も変えない**', async () => {
    const { r, old } = await merged();
    r.git('checkout', '-q', 'main');
    r.commit('a.txt', '1\n2\ntheirs\n');
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', 'work');
    stops(r, /衝突しました。\n {2}a\.txt/, '--merged-head', old);
  });

  test('**先頭を渡さなければ、pr-flow が言うと案内して止まる。渡せば取り込める。まだ main に入っていない物を渡しても、消さずに止まる**', async () => {
    const r = await clone();
    const old = r.git('rev-parse', 'HEAD');
    r.advanceMain(); // squash の前に main が進んでいるので、main に同じツリーのコミットは出来ない
    r.squashToMain();
    const added = r.commit('new.txt', 'new\n');
    stops(r, /--merged-head <sha>[^]*npm run pr-flow -- --no-rewrite/);
    stops(r, /どれにも入っていません[^]*git merge --no-ff --no-commit origin\/main/, '--merged-head', added);
    stops(r, /どれにも入っていません/, '--merged-head', 'main~2'); // 分かれた所。もう取り込み済み
    stops(r, /履歴に在りません/, '--merged-head', 'origin/main');
    stops(r, /読めません/, '--merged-head', 'nothing');
    const done = r.run('--merge', '--apply', '--merged-head', old);
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('ls-tree', '--name-only', 'HEAD'), 'a.txt\nb.txt\nbase.txt\nnew.txt\nother.txt');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'new.txt');
  });

  test('**リモートに手元に無いコミットが在れば止まる。載せ直す前の自分のコミットでも、普通の push は断られるので止まる。言われたとおりに繋げば通る**', async () => {
    const { r } = await merged();
    assert.equal(r.run('--apply').status, 0);
    const second = r.git('rev-parse', 'HEAD');
    r.squashToMain();
    r.commit('b.txt', 'b2\n');
    stops(r, /書き換えない push は断られます[^]*git merge -s ours origin\/work/);
    r.git('merge', '-q', '-s', 'ours', '--no-edit', 'origin/work');
    const done = r.run('--merge', '--apply', '--merged-head', second);
    assert.equal(done.status, 0, done.out);
    r.pushAsTold(done.out);
    assert.equal(r.git('rev-parse', 'origin/work'), r.git('rev-parse', 'HEAD'));
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'b.txt');
  });

  test('書きかけの変更、マージの途中、取り込みで上書きになる追跡されていないファイルが在れば、何も変えない', async () => {
    const { r, old } = await merged();
    appendFileSync(join(r.cwd, 'a.txt'), 'dirty\n');
    stops(r, /コミットしていない変更/);
    r.git('checkout', '--', 'a.txt');
    r.git('merge', '-q', '--no-commit', '--no-ff', '-s', 'ours', 'origin/main');
    stops(r, /途中/);
    r.git('merge', '--abort');
    r.advanceMain();
    writeFileSync(join(r.cwd, 'other.txt'), 'mine\n');
    const before = r.snapshot();
    const got = r.run('--merge', '--apply', '--merged-head', old);
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /何も変えていません[^]*other\.txt/);
    assert.equal(r.snapshot(), before);
  });

  /** what の中身を main に入れて、その先頭を返す。前の PR を取り込んでいないので、同じ行は作業ブランチの側を採る */
  const land = (r: Clone, what = 'work'): string => {
    r.git('checkout', '-q', 'main');
    r.git('merge', '-q', '--squash', '-X', 'theirs', what);
    r.git('commit', '-q', '-m', 'squash');
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', 'work');
    return r.git('rev-parse', what);
  };
  const onMain = (r: Clone, act: () => void): void => {
    r.git('checkout', '-q', 'main');
    act();
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', 'work');
  };
  /** main のツリーを、別の物にしてから元に戻す */
  const bounce = (r: Clone): void => onMain(r, () => {
    r.commit('base.txt', 'x\n');
    r.commit('base.txt', 'base\n');
  });
  const short = (sha: string): string => sha.slice(0, 7);
  const joins = (r: Clone, ...more: string[]): void => {
    const done = r.run('--merge', '--apply', ...more);
    assert.equal(done.status, 0, done.out);
    assert.equal(r.git('status', '--porcelain'), '');
  };
  const needsHead = /PR の先頭が要ります/;

  test('**2 巡目のあとに main が前の PR を打ち消した形で、先頭が無ければ止まる。普通の git merge なら打ち消しが入る**', async () => {
    const r = await clone();
    for (const text of ['one\n', 'two\n']) {
      r.commit('a.txt', text);
      joins(r, '--merged-head', land(r));
    }
    r.commit('new.txt', 'new\n');
    onMain(r, () => r.git('revert', '--no-edit', 'HEAD'));
    stops(r, needsHead);
    r.git('merge', '-q', '--no-edit', 'origin/main');
    assert.equal(r.git('show', 'HEAD:a.txt'), 'one');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'new.txt');
  });

  test('**main が打ち消しで前の PR の結果のツリーに戻っていても、先頭が無ければ止まる。後の PR の先頭を渡せば、main の打ち消しが入る**', async () => {
    const r = await clone();
    r.commit('a.txt', 'one\n');
    land(r);
    r.advanceMain();
    r.commit('a.txt', 'two\n');
    const second = land(r);
    onMain(r, () => r.git('revert', '--no-edit', 'HEAD', 'HEAD~1'));
    stops(r, needsHead);
    joins(r, '--merged-head', second);
    assert.equal(r.git('show', 'HEAD:a.txt'), 'one');
  });

  test('**マージした PR の先頭が、手元のマージコミットの第二の親の側に在っても、渡せば、手元の打ち消しが残る**', async () => {
    const r = await clone();
    land(r);
    r.git('branch', 'side');
    r.commit('new.txt', 'new\n');
    r.git('checkout', '-q', 'side');
    r.commit('a.txt', 'side\n');
    r.git('checkout', '-q', 'work');
    r.git('merge', '-q', '--no-edit', 'side');
    const side = land(r, 'side');
    r.commit('a.txt', '1\n2\n', '打ち消し');
    stops(r, needsHead);
    joins(r, '--merged-head', side);
    assert.equal(r.git('show', 'HEAD:a.txt'), '1\n2');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'a.txt\nnew.txt');
  });

  test('**main が打ち消した PR の先頭を渡しても通り、main の打ち消しが入る。その前の PR の先頭を渡したら、後の PR を言って止まる**', async () => {
    const r = await clone();
    r.commit('a.txt', 'one\n');
    const first = land(r);
    r.commit('a.txt', 'two\n', '2 つ目の PR');
    const second = land(r);
    r.commit('new.txt', 'new\n');
    onMain(r, () => r.git('revert', '--no-edit', 'HEAD'));
    stops(r, new RegExp(`よりあとの ${short(second)} 2 つ目の PR`), '--merged-head', first);
    joins(r, '--merged-head', second);
    assert.equal(r.git('show', 'HEAD:a.txt'), 'one');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'new.txt');
  });

  test('**2 つの PR のあとに手元で後の PR を打ち消した形は、後の PR の先頭を渡せば、止まらずに打ち消しが残る。前の PR の先頭と、打ち消したコミットでは止まる**', async () => {
    const r = await clone();
    bounce(r); // PR より前の main に、打ち消したあとと同じ中身のコミットが在っても
    r.commit('base.txt', 'one\n');
    const first = land(r);
    r.advanceMain();
    const second = r.commit('base.txt', 'two\n', '2 つ目の PR');
    land(r);
    const undone = r.commit('base.txt', 'one\n', '打ち消し');
    r.commit('new.txt', 'new\n');
    stops(r, new RegExp(`よりあとの ${short(second)} 2 つ目の PR`), '--merged-head', first);
    stops(r, /までの変更は入っていません/, '--merged-head', undone);
    joins(r, '--merged-head', second);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'one');
    assert.equal(r.git('show', 'HEAD:other.txt'), 'other');
  });

  test('**同じ PR の途中のコミットを渡しても、そのあとの分の打ち消しを消さずに止まる**', async () => {
    const r = await clone();
    const early = r.git('rev-parse', 'HEAD');
    const head = r.commit('base.txt', 'one\n', 'PR の先頭');
    land(r);
    r.commit('base.txt', 'base\n', '打ち消し');
    stops(r, new RegExp(`よりあとの ${short(head)} PR の先頭`), '--merged-head', early);
    joins(r, '--merged-head', head);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
  });

  test('**マージした PR の先頭が第二の親の側に在るときに、その途中のコミットを渡したら、打ち消しを消さずに止まる**', async () => {
    const r = await clone();
    const early = r.git('rev-parse', 'HEAD');
    r.git('checkout', '-q', '-b', 'side');
    const side = r.commit('base.txt', 'side\n', 'side の先頭');
    r.git('checkout', '-q', 'work');
    r.commit('new.txt', 'new\n');
    r.git('merge', '-q', '--no-edit', 'side');
    land(r, 'side');
    r.commit('base.txt', 'base\n', '打ち消し');
    stops(r, new RegExp(`よりあとの ${short(side)} side の先頭`), '--merged-head', early);
    joins(r, '--merged-head', side);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
  });

  /**
   * main から切った 2 本のブランチ（one は base.txt を変え、two は two.txt を足す）を、どちらも手元に取り込んだ形。
   * 手元には、まだ main に入っていない自分のコミット（a.txt・b.txt）が先に在る。ブランチの先頭を返す
   */
  const twoSides = (r: Clone): { one: string; two: string } => {
    r.git('checkout', '-q', '-b', 'one', 'main');
    const one = r.commit('base.txt', 'one\n', '1 本目の先頭');
    r.git('checkout', '-q', '-b', 'two', 'main');
    const two = r.commit('two.txt', 'two\n', '2 本目の先頭');
    r.git('checkout', '-q', 'work');
    for (const side of ['one', 'two']) r.git('merge', '-q', '--no-ff', '--no-edit', side);
    return { one, two };
  };
  /** 手元で、1 本目か 2 本目のブランチの変更を打ち消す */
  const undo = (r: Clone, side: 'one' | 'two'): void => {
    if (side === 'one') {
      r.commit('base.txt', 'base\n', '1 本目の打ち消し');
    } else {
      r.git('rm', '-q', 'two.txt');
      r.git('commit', '-q', '-m', '2 本目の打ち消し');
    }
  };
  /** 打ち消しが残っているか。残っていれば、main との差分に、打ち消したファイルが出る */
  const undone = (r: Clone, side: 'one' | 'two'): void => {
    assert.equal(r.git('ls-tree', '--name-only', 'HEAD'), side === 'one' ? 'a.txt\nb.txt\nbase.txt\ntwo.txt' : 'a.txt\nb.txt\nbase.txt');
    assert.equal(r.git('show', 'HEAD:base.txt'), side === 'one' ? 'base' : 'one');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), side === 'one' ? 'a.txt\nb.txt\nbase.txt' : 'a.txt\nb.txt\ntwo.txt');
  };

  test('**別々の PR でマージした 2 本のブランチを、どちらも手元に取り込んである形で、渡さなかった方を手元で打ち消していたら、打ち消しを消さずに止まる**', async () => {
    for (const side of ['one', 'two'] as const) {
      const r = await clone();
      const heads = twoSides(r);
      land(r, 'one');
      land(r, 'two');
      undo(r, side);
      const other = side === 'one' ? heads.two : heads.one;
      const named = new RegExp(`${short(other)}[^]*とは別のブランチから手元に取り込んだ ${short(heads[side])} ${side === 'one' ? '1' : '2'} 本目の先頭`
        + '[^]*git merge --no-ff --no-commit origin/main[^]*git diff HEAD');
      stops(r, named, '--merged-head', other);
      // 打ち消した方の先頭を基にすれば、結果は、2 本とも合わせた物を基にしたときと同じで、打ち消しが残る
      joins(r, '--merged-head', heads[side]);
      assert.equal(r.git('rev-parse', 'HEAD^2'), r.git('rev-parse', 'origin/main'));
      undone(r, side);
    }
  });

  test('**1 本目の PR のあとに main を取り込み済みで、2 本目の PR の先頭を渡しても、1 本目の打ち消しを消さずに止まる**', async () => {
    const r = await clone();
    const { one, two } = twoSides(r);
    land(r, 'one');
    joins(r, '--merged-head', one);
    land(r, 'two');
    undo(r, 'one');
    stops(r, new RegExp(`とは別のブランチから手元に取り込んだ ${short(one)} 1 本目の先頭`), '--merged-head', two);
    r.git('merge', '-q', '--no-edit', 'origin/main'); // 普通のマージは、2 本目だけが入るので、打ち消しが残る
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
    undone(r, 'one');
  });

  test('**手元の変更を全部打ち消したあとに取り込んだブランチの先頭を渡しても、前に取り込んだブランチの打ち消しを消さずに止まる**', async () => {
    const r = await clone();
    r.git('checkout', '-q', '-b', 'one', 'main');
    const one = r.commit('base.txt', 'one\n', '1 本目の先頭');
    r.git('checkout', '-q', '-b', 'two', 'main');
    const two = r.commit('two.txt', 'two\n', '2 本目の先頭');
    r.git('checkout', '-q', 'work');
    r.git('merge', '-q', '--no-ff', '--no-edit', 'one');
    land(r, 'one');
    joins(r, '--merged-head', one);
    // 手元の変更を全部打ち消してから 2 本目を取り込むと、マージのツリーは、2 本目の先頭と同じになる。
    // それでも、第一の親の側（打ち消しの在る側）を辿って、1 本目を見つける
    r.git('rm', '-q', 'a.txt', 'b.txt');
    r.commit('base.txt', 'base\n', '全部の打ち消し');
    r.git('merge', '-q', '--no-ff', '--no-edit', 'two');
    assert.equal(r.git('rev-parse', 'HEAD^{tree}'), r.git('rev-parse', `${two}^{tree}`));
    land(r, 'two');
    stops(r, new RegExp(`とは別のブランチから手元に取り込んだ ${short(one)} 1 本目の先頭`), '--merged-head', two);
    r.git('merge', '-q', '--no-edit', 'origin/main'); // 普通のマージは、2 本目だけが入るので、打ち消しが残る
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
    assert.equal(r.git('ls-tree', '--name-only', 'HEAD'), 'base.txt\ntwo.txt');
  });

  test('前に取り込んだ PR の中身を、次の PR のブランチが main から引き継いで書き換えていても、次の PR の先頭を渡せば止まらない', async () => {
    const r = await clone();
    r.git('checkout', '-q', '-b', 'one', 'main');
    const one = r.commit('base.txt', 'one\n', '1 本目の先頭');
    r.git('checkout', '-q', 'work');
    r.git('merge', '-q', '--no-ff', '--no-edit', 'one');
    land(r, 'one');
    joins(r, '--merged-head', one);
    // 2 本目は、1 本目が入ったあとの main から切って、同じファイルを書き換える。1 本目の先頭は、2 本目の履歴には無いが、中身は在る
    r.git('checkout', '-q', '-b', 'two', 'main');
    const two = r.commit('base.txt', 'two\n', '2 本目の先頭');
    r.git('checkout', '-q', 'work');
    r.git('merge', '-q', '--no-ff', '--no-edit', 'two');
    r.commit('new.txt', 'new\n');
    land(r, 'two');
    joins(r, '--merged-head', two);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'two');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'a.txt\nb.txt\nnew.txt');
  });

  test('2 本のブランチを別々の PR でマージしていても、手元で打ち消していなければ、どちらの先頭を渡しても止まらない', async () => {
    for (const side of ['one', 'two'] as const) {
      const r = await clone();
      const heads = twoSides(r);
      land(r, 'one');
      land(r, 'two');
      r.commit('new.txt', 'new\n');
      joins(r, '--merged-head', heads[side]);
      assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'a.txt\nb.txt\nnew.txt');
    }
  });

  test('**PR を開いたあとに打ち消して main を取り込んでいても、PR の先頭を渡せば打ち消しが残り、取り込んだあとのコミットでは止まる**', async () => {
    const r = await clone();
    r.commit('base.txt', 'one\n');
    r.git('branch', 'pr');
    r.commit('base.txt', 'base\n', '打ち消し');
    r.advanceMain();
    r.git('merge', '-q', '--no-edit', 'origin/main');
    const head = land(r, 'pr');
    stops(r, /までの変更は入っていません/, '--merged-head', 'HEAD');
    joins(r, '--merged-head', head);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
    assert.equal(r.git('show', 'HEAD:other.txt'), 'other');
  });

  test('**main があとで PR の途中と同じ中身に戻していても、途中のコミットを渡したら、main の打ち消しを消さずに止まる**', async () => {
    const r = await clone();
    const early = r.commit('base.txt', 'one\n');
    const head = r.commit('base.txt', 'two\n', 'PR の先頭');
    land(r);
    onMain(r, () => r.commit('base.txt', 'one\n'));
    stops(r, new RegExp(`よりあとの ${short(head)} PR の先頭`), '--merged-head', early);
    joins(r, '--merged-head', head);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'one');
  });

  test('**もう取り込んだ PR の先頭をもう一度渡しても、main の打ち消しを消さずに止まる**', async () => {
    const r = await clone();
    onMain(r, () => r.commit('other.txt', 'one\n'));
    const head = land(r);
    joins(r, '--merged-head', head);
    onMain(r, () => r.commit('other.txt', 'two\n'));
    stops(r, /もう取り込み済みです/, '--merged-head', head);
  });

  test('**PR を開いたあとに main を取り込んでいて、その main の変更が PR のマージより前に打ち消されていれば、戻さずに止まる**', async () => {
    const r = await clone();
    r.git('branch', 'pr');
    r.advanceMain();
    r.git('merge', '-q', '--no-edit', 'origin/main');
    onMain(r, () => {
      r.git('rm', '-q', 'other.txt');
      r.git('commit', '-q', '-m', '打ち消し');
    });
    const head = land(r, 'pr');
    stops(r, /よりあとに origin\/main を取り込んでいて/, '--merged-head', head);
  });

  test('**main が打ち消したあとで、別の PR が同じ変更を main に戻していれば、その PR の先頭を渡しても、戻った変更を消さずに止まる**', async () => {
    const r = await clone();
    const first = r.commit('base.txt', 'one\n');
    r.git('checkout', '-q', '-b', 'side');
    r.commit('side.txt', 'side\n');
    r.git('checkout', '-q', 'work');
    r.git('merge', '-q', '--no-ff', '--no-edit', 'side');
    onMain(r, () => {
      r.git('merge', '-q', '--squash', first);
      r.git('commit', '-q', '-m', 'squash');
      r.git('revert', '--no-edit', 'HEAD');
    });
    joins(r, '--merged-head', first);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
    const side = land(r, 'side');
    assert.equal(r.git('show', 'origin/main:base.txt'), 'one');
    r.commit('new.txt', 'new\n');
    stops(r, /よりあとに origin\/main を取り込んでいて[^]*git merge --no-ff --no-commit origin\/main/, '--merged-head', side);
    r.git('merge', '-q', '--no-edit', 'origin/main'); // 案内の道なら、戻った変更が入る
    assert.equal(r.git('show', 'HEAD:base.txt'), 'one');
  });

  test('**PR の途中で取り込んだ main の変更を、main がマージの前に打ち消していても、PR の先頭を渡せば止まらない**', async () => {
    const r = await clone();
    onMain(r, () => r.commit('base.txt', 'one\n'));
    r.git('merge', '-q', '--no-edit', 'origin/main');
    onMain(r, () => r.git('revert', '--no-edit', 'HEAD'));
    const head = land(r);
    r.commit('new.txt', 'new\n');
    joins(r, '--merged-head', head);
    assert.equal(r.git('show', 'HEAD:base.txt'), 'base');
    assert.equal(r.git('diff', '--name-only', 'origin/main...HEAD'), 'new.txt');
  });

  test('**手元の打ち消しが main に入らない PR になった形と、main が同じ変更を別に入れた形は止まり、言われたとおりに進めば、打ち消しが消えるのが見えて、入れ直せる**', async () => {
    const lines = (one: string, five: string): string => `${one}\n2\n3\n4\n${five}\n`;
    for (const make of [
      (r: Clone) => {
        land(r);
        r.commit('base.txt', lines('0', '5'), '打ち消し');
        r.commit('new.txt', 'new\n');
        return { head: land(r), why: /までの変更は入っていません/ };
      },
      (r: Clone) => {
        const head = land(r);
        r.commit('base.txt', lines('0', '5'), '打ち消し');
        r.commit('base.txt', lines('0', 'x'));
        onMain(r, () => r.commit('base.txt', lines('1', 'x')));
        return { head, why: /どちらを基にするかで結果が変わります/ };
      },
    ]) {
      const r = await clone();
      onMain(r, () => r.commit('base.txt', lines('0', '5')));
      r.git('merge', '-q', '--no-edit', 'origin/main');
      r.commit('base.txt', lines('1', '5'));
      const { head, why } = make(r);
      stops(r, why, '--merged-head', head);
      const told = /git (merge --no-ff --no-commit \S+)[^]*git (diff HEAD)[^]*git (commit --no-edit)/.exec(r.run('--merge', '--merged-head', head).out);
      assert.ok(told);
      const [merge = '', diff = '', finish = ''] = told.slice(1);
      r.git(...merge.split(' '));
      assert.match(r.git(...diff.split(' ')), /^-0\n\+1$/m);
      const five = r.git('show', 'HEAD:base.txt').split('\n')[4] ?? '';
      writeFileSync(join(r.cwd, 'base.txt'), lines('0', five));
      r.git('add', 'base.txt');
      r.git(...finish.split(' '));
      assert.ok(isAncestor(r, 'origin/main'));
      assert.equal(r.git('show', 'HEAD:base.txt'), lines('0', five).trim());
    }
  });

  test('**打ち消しも PR で main に入れたあとのやり直しは、打ち消しの PR の先頭を渡せば残る**', async () => {
    const r = await clone();
    r.squashToMain();
    r.git('rm', '-q', 'a.txt', 'b.txt');
    r.git('commit', '-q', '-m', '打ち消しの PR');
    const second = r.git('rev-parse', 'HEAD');
    onMain(r, () => r.git('revert', '--no-edit', 'HEAD'));
    r.git('revert', '--no-edit', 'HEAD');
    joins(r, '--merged-head', second);
    assert.equal(r.git('ls-tree', '--name-only', 'HEAD'), 'a.txt\nb.txt\nbase.txt');
  });

  test('**main とツリーが同じなら、先頭が無くても、ツリーを変えずに履歴だけを繋ぐ**', async () => {
    const r = await clone();
    const head = r.git('rev-parse', 'HEAD');
    r.squashToMain();
    joins(r);
    assert.equal(r.git('rev-parse', 'HEAD^1', 'HEAD^2'), `${head}\n${r.git('rev-parse', 'origin/main')}`);
    assert.equal(r.git('rev-parse', 'HEAD^{tree}'), r.git('rev-parse', 'origin/main^{tree}'));
  });

  test('そのあとに積んだ物と同じ変更を main も入れていて、さらに直した所がぶつかるなら、積んだ側のコミットを言って止まる', async () => {
    const { r, old, added } = await merged();
    onMain(r, () => r.commit('a.txt', '1\n2\nnew\n'));
    joins(r, '--merged-head', old); // 結果が変わらなければ、止まらない
    r.git('reset', '-q', '--keep', added);
    r.commit('a.txt', '1\n2\nnewer\n');
    stops(r, new RegExp(`よりあとの ${short(added)} 新しい題`), '--merged-head', old);
  });

  test('**main が足したファイルと、手元の無視しているファイルが同じ名前なら、手元の中身を上書きせずに止まる**', async () => {
    const r = await clone();
    const head = r.commit('.gitignore', 'local.txt\n');
    r.squashToMain();
    r.git('checkout', '-q', 'main');
    writeFileSync(join(r.cwd, 'local.txt'), 'theirs\n');
    r.git('add', '-f', 'local.txt');
    r.git('commit', '-q', '-m', 'local');
    r.git('push', '-q', 'origin', 'main');
    r.git('checkout', '-q', 'work');
    writeFileSync(join(r.cwd, 'local.txt'), 'mine\n');
    const before = r.snapshot();
    const got = r.run('--merge', '--apply', '--merged-head', head);
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /何も変えていません[^]*local\.txt/);
    assert.equal(r.snapshot(), before);
    assert.equal(readFileSync(join(r.cwd, 'local.txt'), 'utf8'), 'mine\n');
  });
});

/**
 * `git commit` は commit.gpgsign を読むが、`git commit-tree` は読まない。読まずに作ると、署名を付ける設定の所で、
 * 署名の無いコミットが履歴に残る（main を取り込むマージコミットが、実際にそうなった）。
 * 署名そのものは git の仕事なので、ここでは、署名を求めたことを、署名できない所で止まることで見る。
 */
describe('署名を付ける設定（commit.gpgsign）の所では、履歴に残すコミットにも署名を求める', onlyWithGit, () => {
  /** 設定を入れ、署名のプログラムを無い物に向ける。ここからは `git commit` も失敗するので、用意のコミットのあとに呼ぶ */
  const signer = (r: Clone, gpgsign: string): void => {
    r.git('config', 'commit.gpgsign', gpgsign);
    r.git('config', 'gpg.format', 'openpgp');
    r.git('config', 'gpg.program', join(r.cwd, '..', 'no-such-signer'));
  };
  /** push した 3 コミットを squash で main に入れ、そのあとに 1 コミット積んだ形。old は、マージ済みの先頭 */
  async function stacked(): Promise<{ r: Clone; old: string }> {
    const r = await clone();
    r.git('push', '-q', 'origin', 'work');
    const old = r.git('rev-parse', 'HEAD');
    r.squashToMain();
    r.commit('a.txt', '1\n2\nnew\n', '新しい題');
    return { r, old };
  }
  /** 履歴に残すコミットを作る 3 つの道。--squash は、main を取り込み済みの形でだけ通る */
  const flows: [string, () => Promise<{ r: Clone; argv: string[] }>][] = [
    ['載せ直し', async () => ({ r: (await stacked()).r, argv: [] })],
    ['--squash', async () => ({ r: (await withMergeBetween()).r, argv: ['--squash', '-m', 'まとめた題'] })],
    ['--merge', async () => {
      const { r, old } = await stacked();
      return { r, argv: ['--merge', '--merged-head', old] };
    }],
  ];

  for (const [name, make] of flows) {
    test(`${name}: **署名できない所では、--apply は何も変えずに止まる。見せるだけの回は、署名を求めない**`, async () => {
      const { r, argv } = await make();
      signer(r, 'true');
      const before = r.snapshot();
      const dry = r.run(...argv);
      assert.equal(dry.status, 0, dry.out);
      assert.match(dry.out, /--apply を付けてください/);
      const got = r.run('--apply', ...argv);
      assert.equal(got.status, 2, got.out);
      assert.match(got.out, /何も変えていません[^]*署名を付けられませんでした[^]*git commit-tree が失敗しました/);
      assert.equal(r.snapshot(), before);
    });

    test(`${name}: 署名を付けない設定なら、署名を求めずに作る`, async () => {
      const { r, argv } = await make();
      signer(r, 'false');
      const head = r.git('rev-parse', 'HEAD');
      const got = r.run('--apply', ...argv);
      assert.equal(got.status, 0, got.out);
      assert.notEqual(r.git('rev-parse', 'HEAD'), head, 'コミットを作っていない');
      assert.doesNotMatch(r.git('cat-file', 'commit', 'HEAD'), /^gpgsig /m);
    });
  }

  test('commit.gpgsign を真偽として読めない所では、git commit と同じく、何も変えずに止まる', async () => {
    const { r, old } = await stacked();
    signer(r, 'maybe');
    const before = r.snapshot();
    const got = r.run('--merge', '--apply', '--merged-head', old);
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /何も変えていません[^]*git config が失敗しました/);
    assert.equal(r.snapshot(), before);
  });
});
