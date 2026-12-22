/**
 * squash マージのあとに、作業ブランチを origin/main の上に載せ直す（`scripts/realign.mjs`）。
 *
 * 履歴を書き換えるツールなので、**動かない側（止まる形）を、動く側と同じだけ見る。**
 * 判定は表で、付け替えは本物の git で見る。ネットワークは使わない（origin は隣のフォルダの bare）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { autoPicks, backupRef, decide, gitIsEnough, parseArgs, pushCommand, realignedFrom, stopMessage } from '../scripts/realign.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'realign.mjs');

interface Commit { sha: string; tree: string; parents: string[] }
const c = (sha: string, tree: string, ...parents: string[]): Commit => ({ sha, tree, parents });

describe('何をするかの判定', () => {
  const main = c('m', 'tm', 'b');
  /** main に中身が入ったコミット（old）の上に、2 コミット積んだ形 */
  const chain = [c('h', 'th', 'n1'), c('n1', 't1', 'old'), c('old', 'tm', 'b'), c('b', 'tb')];
  const base = {
    dirty: [] as string[], branch: 'work', head: chain[0], main, chain,
    mainIsAncestor: false, keep: undefined, squash: false, hasTitle: false,
  };
  const withMerge = [c('h', 'th', 'x'), c('x', 'tx', 'n1', 'm'), c('n1', 't1', 'old'), c('old', 'tm', 'b')];
  const table: [string, object, { action: string; reason?: string; picks?: string[] }][] = [
    ['汚れていれば止まる', { dirty: [' M a.txt'] }, { action: 'stop', reason: 'dirty' }],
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
    for (const argv of [['--aply'], ['--keep'], ['--keep', '--apply'], ['--keep', 'a', '--squash'], ['-m', '題'], ['--squash', '-m', '題', '-F', 'f']]) {
      assert.throws(() => parseArgs(argv), { reason: 'usage' }, argv.join(' '));
    }
    assert.equal(parseArgs([]).apply, false);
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

describe('本物の git で付け替える', () => {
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
