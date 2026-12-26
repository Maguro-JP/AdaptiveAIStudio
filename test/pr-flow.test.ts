/**
 * PR の「いまこうなっている。次はこれ」を 1 つ言うところ（`scripts/pr-flow.mjs`）。
 *
 * いちばん困るのは、通っていないものを「マージできる」と言うこと。チェックが全部 skipped、チェックが 0 件、
 * GitHub が読めない、の 3 つは、どれも「落ちたものが無い」ので、通ったように見えやすい。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { onlyWithGit } from './git-here.ts';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { hasSkipMark, main, nextStep, pickRepo, repoFromUrl, UNREAD_EXIT } from '../scripts/pr-flow.mjs';
// @ts-expect-error 型定義を置かない開発用の script。言った一手を、実際に打つために読む。
import { parseArgs, realign, Stop } from '../scripts/realign.mjs';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const CODE = ['src/a.ts', 'docs/a.md'];
const DOCS = ['docs/a.md'];

type Over = Record<string, unknown>;
/** main に 1 コミット足して push した、きれいな作業ブランチ。 */
const local = (over: Over = {}): Over =>
  ({ branch: 'work', head: HEAD, skip: false, dirty: [], main: mainOf(CODE), remote: remoteOf(0, 0), ...over });
const remoteOf = (ahead: number, behind: number, spent = false): Over => ({ ahead, behind, sha: OTHER, spent });
const mainOf = (files: string[], over: Over = {}): Over =>
  ({ commits: 1, same: false, ancestor: true, replayable: true, tree: files, range: files, ...over });
/** 結果の並びから、チェックの一覧を作る。終わっていない状態の名前なら、終わっていないチェックにする。 */
const checksOf = (...results: string[]): Over[] => results.map((r, i) =>
  ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(r)
    ? { id: i + 1, name: `job-${i + 1}`, status: r, conclusion: null }
    : { id: i + 1, name: `job-${i + 1}`, status: 'completed', conclusion: r });
const open = (results: string[], over: Over = {}): Over =>
  ({ ok: true, open: { number: 7, draft: false, mergeable: 'clean', head: HEAD, ahead: true, checks: checksOf(...results), ...over } });
const noPr = { ok: true };
const step = (l: Over, github: Over) => nextStep({ repo: 'O/R', local: l, github });

describe('次の一手', () => {
  const rows: [string, Over, Over, string][] = [
    ['汚れていれば、PR が通っていても先にコミット', local({ dirty: ['M a'] }), open(['success']), 'commit_first'],
    ['マージなどの途中なら、ほかの何より先に終える', local({ inProgress: true, branch: 'main' }), { ok: true, stale: 6 }, 'finish_first'],
    ['途中でも、コミットしていない変更が在れば、先にコミット', local({ inProgress: true, dirty: ['M a'] }), noPr, 'commit_first'],
    ['main の上に居る', local({ branch: 'main' }), noPr, 'switch_branch'],
    ['detached', local({ branch: undefined }), noPr, 'switch_branch'],
    ['PR より手元が先', local(), open(['success'], { head: OTHER, ahead: true }), 'push'],
    ['PR に手元に無いコミットが在る', local(), open(['success'], { head: OTHER, ahead: false }), 'pull'],
    ['draft は、チェックが success でも先に Ready', local(), open(['success'], { draft: true }), 'mark_ready'],
    ['success と failure が混ざる', local(), open(['success', 'failure']), 'ci_failed'],
    ['落ちたものが在れば、回っているものが在っても落ちている', local(), open(['in_progress', 'timed_out']), 'ci_failed'],
    ['cancelled', local(), open(['success', 'cancelled']), 'ci_failed'],
    ['action_required', local(), open(['success', 'action_required']), 'ci_failed'],
    ['startup_failure', local(), open(['success', 'startup_failure']), 'ci_failed'],
    ['知らない結果は、通ったと数えない', local(), open(['success', 'stale']), 'ci_failed'],
    ['success と in_progress', local(), open(['success', 'in_progress']), 'ci_running'],
    ['success と queued', local(), open(['success', 'queued']), 'ci_running'],
    ['success と、残りは skipped と neutral', local(), open(['success', 'skipped', 'neutral']), 'merge'],
    ['通っているが main と衝突', local(), open(['success'], { mergeable: 'dirty' }), 'conflict'],
    ['通っているが main より後ろ', local(), open(['success'], { mergeable: 'behind' }), 'blocked'],
    ['チェックが全部 skipped', local(), open(['skipped', 'skipped']), 'wait_checks'],
    ['チェックが 0 件', local(), open([]), 'wait_checks'],
    ['0 件で、合図が在り、差分にコード', local({ skip: true }), open([]), 'ci_skipped'],
    ['0 件で、差分が文書だけ', local({ main: mainOf(DOCS) }), open([]), 'docs_only_merge'],
    ['0 件で、差分が文書だけ。合図が在っても同じ', local({ skip: true, main: mainOf(DOCS) }), open([]), 'docs_only_merge'],
    // GitHub は、PR が文書だけかを分かれた所からの差分で見る
    ['main が先に進んだ、文書だけの PR', local({ main: mainOf(CODE, { range: DOCS }) }), open([]), 'docs_only_merge'],
    ['済んだコードのコミットが残る PR は、これから CI が起きる', local({ main: mainOf(DOCS, { range: CODE }) }), open([]), 'wait_checks'],
    ['0 件で衝突していれば、待っても起きない', local(), open([], { mergeable: 'dirty' }), 'conflict'],
    ['main と同じ', local({ main: mainOf([], { commits: 0, same: true }) }), noPr, 'aligned'],
    ['差分は無いが、済んだコミットが残る', local({ main: mainOf([], { commits: 3 }) }), noPr, 'realign'],
    ['マージが手元の origin/main にまだ無い', local(), { ok: true, last: { number: 6, merged: true }, unseen: 6 }, 'fetch_main'],
    ['リモートのブランチが GitHub から消えている', local(), { ok: true, gone: true }, 'prune'],
    ['消えていても、マージが手元の origin/main に無ければ、先に取ってくる', local(), { ok: true, gone: true, unseen: 6 }, 'fetch_main'],
    ['手元にリモート追跡ブランチが無ければ、消えていても言うことは無い', local({ remote: undefined }), { ok: true, gone: true }, 'push'],
    ['手元に origin/main が無い', local({ main: undefined }), noPr, 'fetch_main'],
    ['リモートにブランチが無い', local({ remote: undefined }), noPr, 'push'],
    ['リモートより先', local({ remote: remoteOf(2, 0) }), noPr, 'push'],
    ['リモートより後ろ', local({ remote: remoteOf(0, 1) }), noPr, 'pull'],
    ['リモートと分かれていて、中身が残らず在るとは言えない', local({ remote: remoteOf(1, 1) }), noPr, 'diverged'],
    ['リモートと分かれていて、リモートの中身は手元か main に在る', local({ remote: remoteOf(1, 1, true) }), noPr, 'new_branch'],
    ['リモートと分かれていて、リモートの先頭はマージ済みの PR', local({ remote: remoteOf(1, 1) }), { ok: true, landed: 6 }, 'new_branch'],
    ['自分のコミットが何本在っても、済んだ PR の物が無ければ PR を作れる', local({ main: mainOf(CODE, { commits: 4 }) }), noPr, 'open_pr'],
    ['消えたブランチの、手元にだけ残るコミットが済んでいると言えない', local({ remote: remoteOf(0, 1) }), { ok: true, gone: true }, 'diverged'],
    ['消えたブランチの、手元にだけ残るコミットの中身が在る', local({ remote: remoteOf(1, 1, true) }), { ok: true, gone: true }, 'prune'],
    ['消えたブランチの先頭が、マージ済みの PR', local({ remote: remoteOf(1, 1) }), { ok: true, gone: true, landed: 6 }, 'prune'],
    ['マージ済みの PR のコミットが残る', local(), { ok: true, stale: 6 }, 'realign'],
    ['マージ済みの PR のコミットが残り、main とツリーが同じ', local({ main: mainOf([]) }), { ok: true, stale: 6 }, 'realign'],
    ['マージ済みの PR のコミットが残り、main を取り込まないと合わせ直せない', local({ main: mainOf(CODE, { ancestor: false, replayable: false }) }), { ok: true, stale: 6 }, 'merge_main'],
    ['main を取り込んでいなくても、そのまま載せ直せる', local({ main: mainOf(CODE, { ancestor: false }) }), { ok: true, stale: 6 }, 'realign'],
    ['main を取り込んだあとは、並びを自動で決められなくても合わせ直す', local({ main: mainOf(CODE, { replayable: false }) }), { ok: true, stale: 6 }, 'realign'],
    ['main を取り込んでいなくても、済んだ PR の物が無ければ PR を作れる', local({ main: mainOf(CODE, { ancestor: false, replayable: false }) }), noPr, 'open_pr'],
    ['済んだコミットが残っていても、リモートにだけ在る済んでいないコミットが先（後ろ）', local({ remote: remoteOf(0, 1) }), { ok: true, stale: 6 }, 'pull'],
    ['済んだコミットが残っていても、リモートにだけ在る済んでいないコミットが先（分かれている）', local({ remote: remoteOf(1, 1) }), { ok: true, stale: 6 }, 'diverged'],
    ['済んだコミットが残り、リモートの中身は手元か main に在る', local({ remote: remoteOf(1, 1, true) }), { ok: true, stale: 6 }, 'realign'],
    ['コミットが残っていても、マージが手元の origin/main に無ければ、先に取ってくる', local(), { ok: true, stale: 6, unseen: 6 }, 'fetch_main'],
    ['コミットが残っていても、消えたブランチのリモート追跡ブランチが先', local(), { ok: true, stale: 6, gone: true }, 'prune'],
    ['自分のコミットが 0 本で、main が先', local({ main: mainOf(CODE, { commits: 0 }), remote: undefined }), noPr, 'behind_main'],
    ['main と同じでも、リモートに済んでいないコミットが在る', local({ main: mainOf([], { commits: 0, same: true }), remote: remoteOf(0, 1) }), noPr, 'pull'],
    ['main とツリーが同じでも、リモートと分かれていて済んでいない', local({ main: mainOf([]), remote: remoteOf(1, 1) }), noPr, 'diverged'],
    ['main と同じで、リモートのコミットは済んでいる', local({ main: mainOf([], { commits: 0, same: true }), remote: remoteOf(0, 1, true) }), noPr, 'aligned'],
    ['GitHub のブランチが、手元のリモート追跡ブランチと違う', local(), { ok: true, remoteSha: HEAD }, 'fetch_branch'],
    ['GitHub に在るのに、手元にリモート追跡ブランチが無い', local({ remote: undefined }), { ok: true, remoteSha: HEAD }, 'fetch_branch'],
    ['GitHub のブランチが、手元のリモート追跡ブランチと同じ', local(), { ok: true, remoteSha: OTHER }, 'open_pr'],
    ['マージが手元の origin/main に無ければ、ブランチより先に取ってくる', local(), { ok: true, remoteSha: HEAD, unseen: 6 }, 'fetch_main'],
    ['取ってくるのは、済んだコミットを見るより先', local(), { ok: true, remoteSha: HEAD, stale: 6 }, 'fetch_branch'],
    ['PR を作る前に、合図が先頭に在る', local({ skip: true }), noPr, 'ci_skipped'],
    ['合図が在っても、文書だけなら PR を作れる', local({ skip: true, main: mainOf(DOCS) }), noPr, 'open_pr'],
    ['PR を作る', local(), noPr, 'open_pr'],
    ['GitHub が読めなければ、手元だけでは決めない', local(), { ok: false, reason: 'gh_failed', detail: '' }, 'github_unreadable'],
    ['読めなくても、コミットしていない変更は言える', local({ dirty: ['M a'] }), { ok: false, reason: 'gh_failed', detail: '' }, 'commit_first'],
  ];
  for (const [name, l, github, want] of rows) {
    test(`${name} → ${want}`, () => assert.equal(step(l, github).step, want));
  }

  test('並びを自動で決められず、出せる並びが在るときだけ、合わせ直すコマンドの両方に --keep を付ける', () => {
    const auto = { ok: true, stale: 6 };
    const stuck = local({ main: mainOf(CODE, { replayable: false }) });
    const next = nextStep({ repo: 'O/R', local: stuck, github: { ...auto, keep: ['abc1234', 'def5678'] }, fresh: 'work-2' });
    assert.equal(next.command, 'node scripts/realign.mjs --apply --new-branch work-2 --keep abc1234,def5678');
    assert.ok(next.notes.some((n: string) => n.endsWith('node scripts/realign.mjs --apply --keep abc1234,def5678')), next.notes.join('\n'));
    assert.match(next.notes.join('\n'), /ツリーが変わる[^]*何も変えずに止まる[^]*--squash -m/);
    assert.doesNotMatch(step(stuck, { ...auto, keep: [] }).command, /--keep/);
    assert.doesNotMatch(step(stuck, auto).command, /--keep/);
  });

  test('マージのコマンドは、見た先頭の sha を指す。マージできない文書の PR には出さない', () => {
    assert.match(step(local(), open(['success'])).command, new RegExp(`-X PUT repos/O/R/pulls/7/merge .*sha=${HEAD}`));
    const docs = local({ main: mainOf(DOCS) });
    assert.match(step(docs, open([])).command, /pulls\/7\/merge/);
    assert.equal(step(docs, open([], { mergeable: 'blocked' })).command, undefined);
  });

  test('衝突のときは、別のブランチだけを取った clone でも origin/main が新しくなる形で、main を取ってくる', () => {
    assert.equal(step(local(), open([], { mergeable: 'dirty' })).command,
      'git fetch origin +refs/heads/main:refs/remotes/origin/main && git merge origin/main');
  });

  test('落ちた job の名前と、ログの取り方を言う', () => {
    const { notes } = step(local(), open(['success', 'failure']));
    assert.equal(notes.length, 1);
    assert.match(notes[0], /job-2（failure）.*repos\/O\/R\/actions\/jobs\/2\/logs/);
  });

  describe('同じ先頭で回が 2 つ起きたら、同じ名前のチェックは新しい回だけを数える', () => {
    const run = (suite: number, results: string[]): Over[] => checksOf(...results).map((c, i) => ({ ...c, id: suite * 10 + i, suite, app: 'x' }));
    const cases: [string, Over[], string][] = [
      ['前の回は止められ、後の回は通った', [...run(2, ['success', 'success']), ...run(1, ['cancelled', 'cancelled'])], 'merge'],
      ['並びが逆でも同じ', [...run(1, ['cancelled']), ...run(2, ['success'])], 'merge'],
      ['後の回が途中', [...run(2, ['success', 'in_progress']), ...run(1, ['cancelled', 'cancelled'])], 'ci_running'],
      ['前の回は通り、後の回は落ちた', [...run(2, ['failure']), ...run(1, ['success'])], 'ci_failed'],
      ['後の回に無い名前の、落ちた結果は残る', [...run(2, ['success']), ...run(1, ['cancelled', 'failure'])], 'ci_failed'],
      ['後の回の skipped は、落ちた結果を隠さない', [...run(2, ['skipped', 'success']), ...run(1, ['failure', 'success'])], 'ci_failed'],
      ['1 つの回に同じ名前が 2 本', run(1, ['failure', 'success']).map((c) => ({ ...c, name: 'same' })), 'ci_failed'],
      ['別のアプリの同じ名前は、別のチェック', [...run(2, ['success']), ...run(1, ['failure']).map((c) => ({ ...c, app: 'y' }))], 'ci_failed'],
    ];
    for (const [name, checks, want] of cases) {
      test(`${name} → ${want}`, () => assert.equal(step(local(), open([], { checks })).step, want));
    }
  });

  test('シェルが別の命令と読むブランチの名前は、引用符で包んで出す', () => {
    assert.equal(step(local({ branch: "a;b'c", remote: undefined }), noPr).command, `git push -u origin 'a;b'\\''c'`);
    assert.equal(step(local({ branch: 'a;b' }), { ok: true, remoteSha: HEAD }).command,
      "git fetch origin '+refs/heads/a;b:refs/remotes/origin/a;b'");
  });
});

test('CI を飛ばす合図は、5 つの形を、大文字でも本文でも見つける', () => {
  for (const word of ['skip ci', 'ci skip', 'no ci', 'skip actions', 'actions skip', 'SKIP CI']) {
    assert.equal(hasSkipMark(`直す\n\n本文 [${word}] の途中`), true, word);
  }
  assert.equal(hasSkipMark('skip ci を括弧なしで書いた'), false);
});

describe('owner/repo の取り方', () => {
  // 続けて書くと、公開の試験がメールアドレスと読む
  const HOST = 'github.com';
  const urls: [string, string | undefined][] = [
    ['https://github.com/O/R', 'O/R'],
    ['https://github.com/O/R.git', 'O/R'],
    [`https://token@${HOST}/O/my.repo.git`, 'O/my.repo'],
    [`git@${HOST}:O/R.git`, 'O/R'],
    [`git@${HOST}:O/R`, 'O/R'],
    [`ssh://git@${HOST}/O/R.git`, 'O/R'],
    ['http://user@127.0.0.1:4000/git/O/R', 'O/R'],
    // 別の相手を GitHub に訊くと、同じ名前の他人のリポジトリを読む
    ['https://gitlab.com/O/R.git', undefined],
    ['https://notgithub.com/O/R', undefined],
    ['/srv/git/O/R', undefined],
    ['https://github.com/O', undefined],
    ['', undefined],
  ];
  for (const [url, want] of urls) test(`${url || '（空）'} → ${want}`, () => assert.equal(repoFromUrl(url), want));

  test('--repo、環境変数、origin の順。読めない --repo を、ほかで補わない', () => {
    const url = 'https://github.com/U/R';
    assert.equal(pickRepo({ given: 'G/R', env: 'E/R', url }), 'G/R');
    assert.equal(pickRepo({ env: 'E/R', url }), 'E/R');
    assert.equal(pickRepo({ env: '', url }), 'U/R');
    assert.equal(pickRepo({ given: 'bad', env: 'E/R', url }), undefined);
    assert.equal(pickRepo({}), undefined);
  });
});

describe('手元と GitHub を読むところから', onlyWithGit, () => {
  /** origin/main から分かれた作業ブランチに、渡したファイルを 1 コミットで足した仮のリポジトリ。 */
  async function repo(files: string[]): Promise<{ cwd: string; head: string; git: (...a: string[]) => string }> {
    const cwd = await tempDir('aas-pr-flow-');
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
    const commit = (file: string): void => {
      mkdirSync(join(cwd, file, '..'), { recursive: true });
      writeFileSync(join(cwd, file), `${file}\n`);
      git('add', '--', file);
    };
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/work');
    commit('src/first.ts');
    git('commit', '-q', '-m', 'init');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    for (const f of files) commit(f);
    git('commit', '-q', '-m', 'work');
    git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    return { cwd, head: git('rev-parse', 'HEAD'), git };
  }
  /** 起こして、終了コードと出した文を返す。 */
  function run(cwd: string, gh: (path: string) => string, ...argv: string[]): { code: number; text: string } {
    let text = '';
    const code = main(argv, { cwd, env: { GITHUB_REPOSITORY: 'O/R' }, gh, print: (s: string) => { text += s; } });
    return { code, text };
  }
  /** open の PR #7 が在る GitHub。チェックは 1 回に 1 本ずつ返す（100 本を超えたときの、続きの読み方を通す）。 */
  const github = (prHead: string, checks: Over[]) => (path: string): string => {
    if (path === 'repos/O/R/pulls?head=O:work&state=all&per_page=5&sort=created&direction=desc') {
      return JSON.stringify([{ number: 7, state: 'open' }]);
    }
    if (path === 'repos/O/R/pulls/7') return JSON.stringify({ number: 7, draft: false, mergeable_state: 'clean', head: { sha: prHead } });
    const m = new RegExp(`^repos/O/R/commits/${prHead}/check-runs\\?per_page=100(?:&page=(\\d+))?$`).exec(path);
    assert.ok(m, `思っていない経路を読んだ: ${path}`);
    const at = Number(m[1] ?? 1) - 1;
    return JSON.stringify({ total_count: checks.length, check_runs: checks.slice(at, at + 1) });
  };

  test('通っている PR なら、読んだ先頭の sha でマージのコマンドを出し、0 で終わる', async () => {
    const { cwd, head } = await repo(['src/a.ts']);
    const { code, text } = run(cwd, github(head, checksOf('skipped', 'success')));
    assert.equal(code, 0);
    const lines = text.split('\n');
    assert.match(lines[0]!, new RegExp(`^work ${head.slice(0, 7)} PR #7（open）$`));
    assert.match(lines.at(-1)!, new RegExp(`^次: マージできる: gh api -X PUT .*sha=${head}`));
  });

  test('続きのページに在る、落ちたチェックを見落とさない', async () => {
    const { cwd, head } = await repo(['src/a.ts']);
    const { text } = run(cwd, github(head, checksOf('success', 'failure')), '--json');
    assert.equal(JSON.parse(text).next.step, 'ci_failed');
  });

  test('日本語の名前の文書は文書と読み、コードを docs/ へ移した差分は文書だけと読まない', async () => {
    const step0 = (cwd: string, head: string) => JSON.parse(run(cwd, github(head, []), '--json').text).next.step;
    const docs = await repo(['docs/日本語.txt']);
    assert.equal(step0(docs.cwd, docs.head), 'docs_only_merge');
    const { cwd, git } = await repo(['docs/a.md']);
    git('mv', 'src/first.ts', 'docs/first.ts');
    git('commit', '-q', '-m', 'move');
    assert.equal(step0(cwd, git('rev-parse', 'HEAD')), 'wait_checks');
  });

  test('マージのあと origin/main を取り込んでいなければ、同じ差分で PR を作れと言わない', async () => {
    const { cwd } = await repo(['src/a.ts']);
    const merged = { number: 7, state: 'closed', merged_at: '2999-01-01T00:00:00Z', merge_commit_sha: OTHER, base: { ref: 'main' } };
    assert.equal(JSON.parse(run(cwd, () => JSON.stringify([merged]), '--json').text).next.step, 'fetch_main');
    // 前からある古いマージは、浅い clone では手元に無い。ここで止め続けない
    const old = { ...merged, merged_at: '2001-01-01T00:00:00Z' };
    assert.equal(JSON.parse(run(cwd, () => JSON.stringify([old]), '--json').text).next.step, 'open_pr');
    // main 以外へのマージは、fetch しても origin/main には来ない
    const dev = { ...merged, number: 8, base: { ref: 'dev' } };
    assert.equal(JSON.parse(run(cwd, () => JSON.stringify([dev]), '--json').text).next.step, 'open_pr');
    const both = JSON.parse(run(cwd, () => JSON.stringify([dev, merged]), '--json').text);
    assert.equal(both.next.step, 'fetch_main');
    assert.match(both.next.notes[0], /PR #7 /);
  });

  /** 次の一手だけを読む。 */
  const nextOf = (cwd: string, gh: (path: string) => string) => JSON.parse(run(cwd, gh, '--json').text).next;
  const noPulls = (): string => '[]';

  test('止められた前の回が残っていても、GitHub の返事から新しい回を見分ける', async () => {
    const { cwd, head } = await repo(['src/a.ts']);
    const check = (id: number, suite: number, conclusion: string): Over =>
      ({ id, name: 'ubuntu-latest', status: 'completed', conclusion, app: { slug: 'github-actions' }, check_suite: { id: suite } });
    assert.equal(nextOf(cwd, github(head, [check(20, 2, 'success'), check(10, 1, 'cancelled')])).step, 'merge');
  });

  test('先頭のコミットに合図が在り、差分にコードが在れば、PR が在っても無くても CI は起きないと言う', async () => {
    const { cwd, git } = await repo(['src/a.ts']);
    git('commit', '-q', '--amend', '-m', '直す\n\n[skip ci]');
    git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    assert.equal(nextOf(cwd, github(git('rev-parse', 'HEAD'), [])).step, 'ci_skipped');
    assert.equal(nextOf(cwd, noPulls).step, 'ci_skipped');
  });

  test('手元が先なら push、後ろなら pull。リモートのブランチと比べても、PR の先頭と比べても同じ', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('commit', '-q', '--allow-empty', '-m', 'more');
    const newer = git('rev-parse', 'HEAD');
    assert.equal(nextOf(cwd, noPulls).step, 'push');
    assert.equal(nextOf(cwd, github(head, [])).step, 'push');
    git('update-ref', 'refs/remotes/origin/work', newer);
    git('reset', '-q', '--keep', head);
    assert.equal(nextOf(cwd, noPulls).step, 'pull');
    assert.equal(nextOf(cwd, github(newer, [])).step, 'pull');
  });

  test('main とツリーが同じでも、別のコミットなら合わせ直す。同じコミットなら揃っている', async () => {
    const { cwd, git } = await repo(['src/a.ts']);
    git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash'));
    assert.equal(nextOf(cwd, noPulls).step, 'realign');
    git('reset', '-q', '--keep', 'refs/remotes/origin/main');
    assert.equal(nextOf(cwd, noPulls).step, 'aligned');
  });

  test('**マージのときに GitHub が消したブランチは、手元の古いリモート追跡ブランチを消してから、同じ名前のまま合わせ直す。読めなかったことを、消えたと読まない**', async () => {
    const { cwd, git } = await repo(['src/a.ts']);
    git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash'));
    const gh = (status: string) => (path: string): string => {
      if (path.includes('/branches/')) throw Object.assign(new Error('gh failed'), { stderr: `gh: Not Found (HTTP ${status})` });
      return '[]';
    };
    const gone = nextOf(cwd, gh('404'));
    assert.equal(gone.step, 'prune');
    assert.equal(gone.command, 'git branch -dr origin/work');
    git(...gone.command.split(' ').slice(1));
    const after = nextOf(cwd, gh('404'));
    assert.equal(after.step, 'realign');
    assert.equal(after.command, 'node scripts/realign.mjs --apply');
    // 404 のほかの失敗は、読めなかったこと。消えたと読んで、在るブランチのリモート追跡ブランチを消させない
    git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    const broken = run(cwd, gh('500'), '--json');
    assert.equal(broken.code, UNREAD_EXIT);
    assert.equal(JSON.parse(broken.text).next.step, 'github_unreadable');
  });

  test('**マージのあと fetch していない手元で、新しい名前のブランチへ移っても、先に main を取ってくる、と言う**（取ってくる前に合わせ直すと、何も進まない）', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('switch', '-q', '-c', 'nn');
    git('commit', '-q', '--allow-empty', '-m', 'more');
    const merged = { number: 7, state: 'closed', merged_at: '2999-01-01T00:00:00Z', merge_commit_sha: OTHER, base: { ref: 'main' }, head: { sha: head } };
    const closed = (pull: Over) => (path: string): string => (path.includes('state=closed') ? JSON.stringify([pull]) : '[]');
    assert.equal(nextOf(cwd, closed(merged)).step, 'fetch_main');
    // マージの結果がもう手元に在ると読める形（古いマージ）では、合わせ直す、と言う
    assert.equal(nextOf(cwd, closed({ ...merged, merged_at: '2001-01-01T00:00:00Z' })).step, 'realign');
  });

  test('**同じ名前のブランチのマージ済みの PR が、最近の一覧に載っていなくても、済んだコミットを見落とさない**', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash'));
    writeFileSync(join(cwd, 'src/b.ts'), 'b\n');
    git('add', 'src/b.ts');
    git('commit', '-q', '-m', 'more');
    const merged = { number: 7, state: 'closed', merged_at: '2001-01-01T00:00:00Z', merge_commit_sha: OTHER, base: { ref: 'main' }, head: { sha: head } };
    // ブランチの名前で引いた一覧には在るが、最近の閉じた PR の一覧（30 件）には載っていない
    const gh = (path: string): string => (path.includes('/pulls?head=') ? JSON.stringify([merged]) : '[]');
    assert.equal(nextOf(cwd, gh).step, 'realign');
  });

  describe('手元とリモートが分かれているとき、断られる push を出さない', () => {
    /** work を squash で main に入れ、手元を main に合わせ直して、1 コミット足した形。リモートの work は残っている。 */
    async function realigned() {
      const made = await repo(['src/a.ts']);
      const { cwd, git } = made;
      git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash'));
      git('reset', '-q', '--keep', 'refs/remotes/origin/main');
      const write = (text: string): void => {
        writeFileSync(join(cwd, 'src/a.ts'), text);
        git('commit', '-q', '-am', 'edit');
      };
      return { ...made, write };
    }

    test('**リモートの中身が main に在れば、リモートを書き換える push ではなく、新しい名前のブランチを次の一手にする。言ったとおりにやると、普通の push に進む**', async () => {
      const { cwd, head, git, write } = await realigned();
      write('next\n');
      const next = nextOf(cwd, noPulls);
      assert.equal(next.step, 'new_branch');
      assert.match(next.command, /^git switch -c work-\d{10,}$/);
      assert.doesNotMatch(next.command, /force/, '断られる push を次の一手にした');
      assert.match(next.notes[0], /分かれている/);
      // 同じ名前のまま出したい人のために、見た sha を指す形を根拠の行に残す
      assert.ok(next.notes.some((n: string) => n.includes(`git push --force-with-lease=work:${head} origin work`)), next.notes.join('\n'));

      const tip = git('rev-parse', 'HEAD');
      git(...next.command.split(' ').slice(1));
      assert.equal(git('rev-parse', 'HEAD'), tip, '新しいブランチが、今の先頭と違う');
      const after = nextOf(cwd, noPulls);
      assert.equal(after.step, 'push');
      assert.equal(after.command, `git push -u origin ${next.command.split(' ').at(-1)}`);
    });

    test('合わせ直す一手は、リモートにブランチが在れば新しい名前に載せ、無ければ同じ名前のまま', async () => {
      const made = await repo(['src/a.ts']);
      const { cwd, git } = made;
      git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash'));
      const there = nextOf(cwd, noPulls);
      assert.equal(there.step, 'realign');
      assert.match(there.command, /^node scripts\/realign\.mjs --apply --new-branch work-\d{10,}$/);
      assert.ok(there.notes.some((n: string) => n.endsWith('node scripts/realign.mjs --apply')), there.notes.join('\n'));
      git('update-ref', '-d', 'refs/remotes/origin/work');
      const gone = nextOf(cwd, noPulls);
      assert.equal(gone.step, 'realign');
      assert.equal(gone.command, 'node scripts/realign.mjs --apply');
    });

    test('main が同じ行をその後も変えていて中身では分からなくても、マージ済みの PR の先頭なら済んでいる', async () => {
      const { cwd, head, git, write } = await realigned();
      write('main moved\n');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      write('next\n');
      assert.equal(nextOf(cwd, noPulls).step, 'diverged');
      const merged = { number: 7, state: 'closed', merged_at: '2001-01-01T00:00:00Z', merge_commit_sha: OTHER, base: { ref: 'main' }, head: { sha: head } };
      const landed = nextOf(cwd, () => JSON.stringify([merged]));
      assert.equal(landed.step, 'new_branch');
      assert.match(landed.command, /^git switch -c work-\d{10,}$/);
      // main 以外へ入った物は、main に在るとは言えない
      assert.equal(nextOf(cwd, () => JSON.stringify([{ ...merged, base: { ref: 'dev' } }])).step, 'diverged');
    });

    test('リモートにだけ在る中身を、消すコマンドを次の一手にしない', async () => {
      const { cwd, head, git, write } = await realigned();
      write('next\n');
      const mine = git('rev-parse', 'HEAD');
      git('reset', '-q', '--keep', head);
      writeFileSync(join(cwd, 'theirs.ts'), 'theirs\n');
      git('add', 'theirs.ts');
      git('commit', '-q', '-m', 'theirs');
      git('update-ref', 'refs/remotes/origin/work', 'HEAD');
      git('reset', '-q', '--keep', mine);
      const next = nextOf(cwd, noPulls);
      assert.equal(next.step, 'diverged');
      assert.equal(next.command, 'git log --oneline HEAD..origin/work');
    });
  });

  /** GitHub の 404。gh の失敗の形に合わせる。 */
  const notFound = (): never => { throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' }); };
  /** 言った git のコマンドを、そのまま打つ。 */
  const obey = (git: (...a: string[]) => string, next: { command: string }): string => {
    const [name, ...args] = next.command.split(' ');
    assert.equal(name, 'git');
    return git(...args);
  };
  /** work から出した、マージ済みの PR が載る一覧か。ブランチの名前で引く一覧と、main へマージした最近の PR の一覧の 2 つ。 */
  const listsPull = (path: string): boolean => path.includes('head=O:work&')
    || path === 'repos/O/R/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=30';
  /** 今の先頭に、ファイルを 1 つ書いて 1 コミット足す。その sha を返す。 */
  const add = (cwd: string, git: (...a: string[]) => string, file: string): string => {
    writeFileSync(join(cwd, file), `${file}\n`);
    git('add', '--', file);
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };

  test('同じ名前のタグが在っても、ブランチの名前を読み違えない', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('tag', 'work');
    git('tag', 'main');
    assert.equal(nextOf(cwd, github(head, checksOf('success'))).step, 'merge');
    git('switch', '-q', '-c', 'main');
    assert.equal(nextOf(cwd, noPulls).step, 'switch_branch');
  });

  test('**マージせずに消えたブランチの、リモート追跡ブランチにだけ在るコミットを消させない。取り込めば消せる**', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('update-ref', 'refs/remotes/origin/work', add(cwd, git, 'theirs.ts'));
    git('reset', '-q', '--keep', head);
    const gh = (path: string): string => (path.includes('/branches/') ? notFound() : '[]');
    const next = nextOf(cwd, gh);
    assert.equal(next.step, 'diverged');
    assert.equal(next.command, 'git log --oneline HEAD..origin/work');
    assert.match(next.notes.join('\n'), /GitHub にはもう無い.*1 コミット[^]*git merge origin\/work[^]*要らない[^]*git branch -dr origin\/work$/);
    git('merge', '-q', 'origin/work');
    assert.equal(nextOf(cwd, gh).step, 'prune');
    // 書き直した前のコミットは、中身が手元に全部在る
    git('commit', '-q', '--amend', '-m', 'theirs again');
    assert.equal(nextOf(cwd, gh).step, 'prune');
  });

  describe('マージ済みの PR のコミットが残っていれば、済んだ中身で PR を作れと言わない', () => {
    /** work を squash で main に入れた形。work の PR #7 だけを、マージ済みと返す GitHub を添える。 */
    async function squashed() {
      const made = await repo(['src/a.ts']);
      const { cwd, head, git } = made;
      git('config', 'user.email', 't@example.invalid');
      git('config', 'user.name', 't');
      const squash = git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash');
      git('update-ref', 'refs/remotes/origin/main', squash);
      const pull = { number: 7, state: 'closed', merged_at: '2001-01-01T00:00:00Z', merge_commit_sha: squash, base: { ref: 'main' }, head: { sha: head } };
      const gh = (path: string): string => (listsPull(path) ? JSON.stringify([pull]) : '[]');
      const obeyRealign = (command: string, ...more: string[]) =>
        realign(parseArgs([...command.split(' ').slice(2), ...more]), { cwd, now: new Date() });
      return { cwd, head, git, pull, gh, obeyRealign };
    }

    test('続けて積んだコミットだけを載せ直し、push へ進む', async () => {
      const { cwd, git, gh, obeyRealign } = await squashed();
      add(cwd, git, 'next.ts');
      const next = nextOf(cwd, gh);
      assert.equal(next.step, 'realign');
      assert.match(next.notes.join('\n'), /PR #7 [^]*--keep [^]*--squash/);
      obeyRealign(next.command);
      assert.equal(git('rev-list', '--count', 'origin/main..HEAD'), '1');
      assert.equal(nextOf(cwd, gh).step, 'push');
    });

    test('main に別の変更も入っていれば、先に main を取り込む。取り込めば、合わせ直せる', async () => {
      const { cwd, head, git, gh, obeyRealign } = await squashed();
      git('reset', '-q', '--keep', 'refs/remotes/origin/main');
      git('update-ref', 'refs/remotes/origin/main', add(cwd, git, 'main.ts'));
      git('reset', '-q', '--keep', head);
      const next = nextOf(cwd, gh);
      assert.equal(next.step, 'merge_main');
      assert.equal(next.command, 'git merge origin/main');
      assert.match(next.notes.join('\n'), /PR #7 [^]*取り込んだあとに[^]*合わせ直す/);
      // 取り込む前の realign は、どちらの形でも止まる
      const stops = (reason: string) => (e: unknown) => e instanceof Stop && (e as { reason: string }).reason === reason;
      const early = 'node scripts/realign.mjs --apply --new-branch early';
      assert.throws(() => obeyRealign(early), stops('no-boundary'));
      assert.throws(() => obeyRealign(early, '--squash', '-m', 'x'), stops('not-merged'));
      obey(git, next);
      const again = nextOf(cwd, gh);
      assert.equal(again.step, 'realign');
      obeyRealign(again.command);
      assert.equal(nextOf(cwd, gh).step, 'aligned');
    });

    test('main の履歴に入った物、手元の履歴に無い物、main 以外へのマージは、残っていると数えない', async () => {
      const { cwd, head, git, pull } = await squashed();
      add(cwd, git, 'next.ts');
      git('update-ref', 'refs/remotes/origin/work', 'HEAD');
      const of = (over: Over) => nextOf(cwd, () => JSON.stringify([{ ...pull, ...over }])).step;
      assert.equal(of({}), 'realign');
      assert.equal(of({ base: { ref: 'dev' } }), 'open_pr');
      assert.equal(of({ head: { sha: OTHER } }), 'open_pr');
      assert.equal(of({ merged_at: null }), 'open_pr');
      git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD~1^{tree}', '-p', 'origin/main', '-p', head, '-m', 'merge'));
      assert.equal(of({}), 'open_pr');
    });
  });

  test('最近の PR の一覧が、空や違う形なら、残っているコミットは無いものとする。gh が落ちれば、読めなかったと言う', async () => {
    const { cwd } = await repo(['src/a.ts']);
    const gh = (said: () => string) => (path: string): string => (path.includes('state=closed') ? said() : '[]');
    for (const said of ['[]', '{}', 'null', '<html>', '[null,1,{"merged_at":"x","base":{"ref":"main"}},{"merged_at":"x","base":{"ref":"main"},"head":{"sha":1}}]']) {
      assert.equal(nextOf(cwd, gh(() => said)).step, 'open_pr', said);
    }
    const broken = run(cwd, gh(() => { throw Object.assign(new Error('x'), { stderr: 'gh: HTTP 500' }); }), '--json');
    assert.equal(broken.code, UNREAD_EXIT);
    assert.equal(JSON.parse(broken.text).next.step, 'github_unreadable');
  });

  test('変更が無く見える cherry-pick と revert の途中も、終えるように言う。言ったとおりに --skip を打てば先へ進む', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('config', 'user.email', 't@example.invalid');
    git('config', 'user.name', 't');
    git('commit', '-q', '--allow-empty', '-m', 'empty');
    const empty = git('rev-parse', 'HEAD');
    git('reset', '-q', '--keep', head);
    for (const text of ['1\n', '2\n']) {
      writeFileSync(join(cwd, 'src/a.ts'), text);
      git('commit', '-q', '-am', text);
    }
    // 空のコミットの cherry-pick と、衝突を手元の側に直した revert
    for (const args of [['cherry-pick', empty], ['revert', '--no-edit', 'HEAD~1']]) {
      assert.throws(() => git(...args), /./, '途中で止まる形になっていない');
      git('checkout', 'HEAD', '--', 'src/a.ts');
      const next = nextOf(cwd, noPulls);
      assert.equal(next.step, 'finish_first', args[0]);
      const skip = next.notes.join('\n').match(new RegExp(`git (${args[0]} --skip)`))?.[1];
      assert.ok(skip, next.notes.join('\n'));
      git(...skip.split(' '));
      assert.equal(nextOf(cwd, noPulls).step, 'push');
    }
  });

  test('main を取り込んだマージが在っても、済んだ PR の物が無ければ PR を作れる', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('reset', '-q', '--keep', 'refs/remotes/origin/main');
    git('update-ref', 'refs/remotes/origin/main', add(cwd, git, 'main.ts'));
    git('reset', '-q', '--keep', head);
    git('merge', '-q', '-m', 'merge main', 'origin/main');
    git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    assert.equal(nextOf(cwd, noPulls).step, 'open_pr');
  });

  test('自分のコミットが 0 本なら、push ではなく main を取り込む。取り込めば揃う', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('update-ref', 'refs/remotes/origin/main', add(cwd, git, 'main.ts'));
    git('update-ref', '-d', 'refs/remotes/origin/work');
    git('reset', '-q', '--keep', head);
    const next = nextOf(cwd, noPulls);
    assert.equal(next.step, 'behind_main');
    assert.equal(next.command, 'git merge --ff-only origin/main');
    obey(git, next);
    assert.equal(nextOf(cwd, noPulls).step, 'aligned');
  });

  test('main とツリーが同じでも、リモートにだけ在る済んでいないコミットを見落とさない', async () => {
    const { cwd, head, git } = await repo(['src/a.ts']);
    git('update-ref', 'refs/remotes/origin/main', head);
    git('update-ref', 'refs/remotes/origin/work', add(cwd, git, 'theirs.ts'));
    git('reset', '-q', '--keep', head);
    assert.equal(nextOf(cwd, noPulls).step, 'pull');
    git('commit', '-q', '--allow-empty', '-m', 'mine');
    assert.equal(nextOf(cwd, noPulls).step, 'diverged');
    // 中身が main に入っていれば、手元が先に進んでいなくても済んでいる
    git('reset', '-q', '--keep', head);
    git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'origin/work^{tree}', '-p', head, '-m', 'squash'));
    assert.equal(nextOf(cwd, noPulls).step, 'behind_main');
  });

  test('ブランチの返事から先頭のコミットが読めなければ、分からないものとして何も言わない', async () => {
    const { cwd } = await repo(['src/a.ts']);
    for (const said of ['<html>', 'null', '{"commit":{"sha":1}}']) {
      assert.equal(nextOf(cwd, (path) => (path.includes('/branches/') ? said : '[]')).step, 'open_pr', said);
    }
  });

  describe('本物のリモートが在るとき、言ったとおりに打てば先へ進む', () => {
    /** work を push し、squash で main に入れた形（PR #7）。main はそのあとに進めることも出来る。 */
    async function mergedAway(more?: string) {
      const { clone, gh } = await hosted();
      const [mine, other] = [await clone('-b', 'start'), await clone('-b', 'main')];
      mine.git('switch', '-q', '-c', 'work');
      const head = add(mine.cwd, mine.git, 'mine.ts');
      mine.git('push', '-q', '-u', 'origin', 'work');
      other.git('fetch', '-q', 'origin');
      other.git('merge', '-q', '--squash', 'origin/work');
      other.git('commit', '-q', '-m', 'squash');
      const squash = other.git('rev-parse', 'HEAD');
      if (more) add(other.cwd, other.git, more);
      other.git('push', '-q', 'origin', 'main');
      other.git('switch', '-q', '-c', 'work', 'origin/work');
      mine.git('fetch', '-q', 'origin');
      const pull: Over = { number: 7, state: 'closed', merged_at: '2001-01-01T00:00:00Z', merge_commit_sha: squash, base: { ref: 'main' }, head: { sha: head } };
      const hub = (path: string): string => (listsPull(path) ? JSON.stringify([pull]) : gh(path));
      const obeyRealign = (next: { command: string }, ...args: string[]) =>
        realign(parseArgs([...next.command.split(' ').slice(2), ...args]), { cwd: mine.cwd, now: new Date() });
      /** マージの結果のコミットが読めない GitHub。main を取り込んでも、済んだコミットが残っていると読む形になる */
      const blind = (path: string): string => (listsPull(path) ? JSON.stringify([{ ...pull, merge_commit_sha: null }]) : gh(path));
      return { mine, other, head, hub, blind, obeyRealign };
    }

    test('**マージのあとに、ほかの人が同じブランチに push していれば、必ず止まる realign より先に取り込む**', async () => {
      const { mine, other, hub, obeyRealign } = await mergedAway();
      add(other.cwd, other.git, 'theirs.ts');
      other.git('push', '-q', 'origin', 'work');
      mine.git('fetch', '-q', 'origin');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'pull');
      obey(mine.git, next);
      const after = nextOf(mine.cwd, hub);
      assert.equal(after.step, 'realign');
      obeyRealign(after);
      assert.equal(mine.git('rev-list', '--count', 'origin/main..HEAD'), '1');
      const push = nextOf(mine.cwd, hub);
      assert.equal(push.step, 'push');
      obey(mine.git, push);
      assert.equal(nextOf(mine.cwd, hub).step, 'open_pr');
    });

    test('**マージのあとに、両方が積んで分かれていれば、読んで決めるのが先。取り込めば、main を取り込む所へ進む。マージの結果が読めなければ、1 本にまとめる**', async () => {
      const { mine, other, hub, blind, obeyRealign } = await mergedAway();
      add(other.cwd, other.git, 'theirs.ts');
      other.git('push', '-q', 'origin', 'work');
      add(mine.cwd, mine.git, 'more.ts');
      mine.git('fetch', '-q', 'origin');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'diverged');
      const take = next.notes.join('\n').match(/要る物なら取り込む: (git .+)/)?.[1];
      assert.ok(take, next.notes.join('\n'));
      obey(mine.git, { command: take });
      // 間にマージが在ると並びを自動で決められず、--squash には main の取り込みが要る
      const main = nextOf(mine.cwd, hub);
      assert.equal(main.step, 'merge_main');
      obey(mine.git, main);
      assert.equal(nextOf(mine.cwd, hub).step, 'push');
      const after = nextOf(mine.cwd, blind);
      assert.equal(after.step, 'realign');
      // 言われたとおり、--keep の代わりに --squash を付けて 1 本にまとめる
      assert.match(after.command, / --keep \S+$/);
      obeyRealign({ command: after.command.replace(/ --keep \S+$/, '') }, '--squash', '-m', 'まとめ');
      assert.equal(mine.git('rev-list', '--count', 'origin/main..HEAD'), '1');
      assert.equal(nextOf(mine.cwd, hub).step, 'push');
    });

    test('**main に別の変更も入っていれば、main を取り込み、合わせ直して、揃う所まで進む**', async () => {
      const { mine, hub, obeyRealign } = await mergedAway('main.ts');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'merge_main');
      obey(mine.git, next);
      const after = nextOf(mine.cwd, hub);
      assert.equal(after.step, 'realign');
      obeyRealign(after);
      assert.equal(nextOf(mine.cwd, hub).step, 'aligned');
    });

    test('**マージのあとに新しい名前のブランチへ移っても、済んだコミットを push させない。合わせ直せば push へ進む**', async () => {
      const { mine, hub, obeyRealign } = await mergedAway();
      mine.git('switch', '-q', '-c', 'renamed');
      add(mine.cwd, mine.git, 'more.ts');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'realign');
      assert.match(next.notes.join('\n'), /PR #7 /);
      obeyRealign(next);
      assert.equal(mine.git('log', '--format=%s', 'origin/main..HEAD'), 'more.ts');
      const push = nextOf(mine.cwd, hub);
      assert.equal(push.step, 'push');
      obey(mine.git, push);
      assert.equal(nextOf(mine.cwd, hub).step, 'open_pr');
    });

    test('**変更が無く見えるマージの途中では、必ず止まる realign を言わずに、終えるように言う。終えれば先へ進む**', async () => {
      const { mine, hub, blind, obeyRealign } = await mergedAway();
      mine.git('merge', '-q', '--no-commit', '--no-ff', 'origin/main');
      assert.equal(mine.git('status', '--porcelain'), '', '変更が無く見える形になっていない');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'finish_first');
      assert.equal(next.command, 'git status');
      assert.match(next.notes.join('\n'), /git commit --no-edit.*git merge --abort/);
      obey(mine.git, next);
      mine.git('commit', '-q', '--no-edit');
      add(mine.cwd, mine.git, 'more.ts');
      assert.equal(nextOf(mine.cwd, hub).step, 'push');
      const after = nextOf(mine.cwd, blind);
      assert.equal(after.step, 'realign');
      assert.doesNotMatch(after.command, /--keep/, 'realign が自動で決められる並びを、自分で渡した');
      obeyRealign(after);
      assert.equal(nextOf(mine.cwd, hub).step, 'push');
    });

    test('**リモートにだけ在るコミットの中身が main に在れば、言った realign は止まらずに通る**', async () => {
      const { mine, other, hub, obeyRealign } = await mergedAway();
      add(other.cwd, other.git, 'theirs.ts');
      other.git('push', '-q', 'origin', 'work');
      other.git('switch', '-q', 'main');
      add(other.cwd, other.git, 'theirs.ts');
      other.git('push', '-q', 'origin', 'main');
      mine.git('fetch', '-q', 'origin');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'merge_main');
      obey(mine.git, next);
      const after = nextOf(mine.cwd, hub);
      assert.equal(after.step, 'realign');
      assert.match(obeyRealign(after).join('\n'), /リモートにだけ在るコミットが 1 本/);
      assert.equal(nextOf(mine.cwd, hub).step, 'aligned');
    });

    test('**main を取り込んだマージが間に在れば、済んだコミットに数えず push へ進む。マージの結果が読めなければ、言ったコマンドをそのまま打って載せ直せる**', async () => {
      const { mine, hub, blind, obeyRealign } = await mergedAway('main.ts');
      const picks = [add(mine.cwd, mine.git, 'one.ts'), add(mine.cwd, mine.git, 'two.ts')];
      const main = nextOf(mine.cwd, hub);
      assert.equal(main.step, 'merge_main');
      obey(mine.git, main);
      picks.push(add(mine.cwd, mine.git, 'three.ts'));
      assert.equal(nextOf(mine.cwd, hub).step, 'push');
      const next = nextOf(mine.cwd, blind);
      assert.equal(next.step, 'realign');
      const keep = next.command.match(/ --keep (\S+)$/)?.[1];
      assert.ok(keep, next.command);
      assert.deepEqual(keep.split(',').map((s: string) => mine.git('rev-parse', s)), picks);
      obeyRealign(next);
      assert.equal(mine.git('log', '--reverse', '--format=%s', 'origin/main..HEAD'), 'one.ts\ntwo.ts\nthree.ts');
      const push = nextOf(mine.cwd, hub);
      assert.equal(push.step, 'push');
      obey(mine.git, push);
      assert.equal(nextOf(mine.cwd, hub).step, 'open_pr');
    });

    test('同じ行をそのあとも直していて、main の取り込みが衝突する形でも、そのまま載せ直せるなら取り込めと言わない', async () => {
      const { mine, hub, obeyRealign } = await mergedAway();
      writeFileSync(join(mine.cwd, 'mine.ts'), 'edited\n');
      mine.git('commit', '-q', '-am', 'edit');
      const next = nextOf(mine.cwd, hub);
      assert.equal(next.step, 'realign');
      obeyRealign(next);
      assert.equal(nextOf(mine.cwd, hub).step, 'push');
    });

    describe('書き換える push ができない所（--no-rewrite）', () => {
      const stuck = (cwd: string, gh: (path: string) => string) => JSON.parse(run(cwd, gh, '--no-rewrite', '--json').text).next;

      test('**次の PR でも同じ名前のまま、普通の push だけで進める。main にほかの変更が在り、済んだ中身のツリーが main に無くてもよい**', async () => {
        const { mine, other, head, hub, obeyRealign } = await mergedAway('main.ts');
        // squash の前に main が進んでいた形にして、main と同じツリーのコミットからは決められないようにする
        other.git('switch', '-q', 'main');
        other.git('reset', '-q', '--hard', 'main~2');
        add(other.cwd, other.git, 'before.ts');
        other.git('merge', '-q', '--squash', 'origin/work');
        other.git('commit', '-q', '-m', 'squash');
        other.git('push', '-q', '--force', 'origin', 'main');
        mine.git('fetch', '-q', 'origin');
        add(mine.cwd, mine.git, 'next.ts');
        const seen = (path: string): string => hub(path).replace(/"merge_commit_sha":"\w+"/, `"merge_commit_sha":"${mine.git('rev-parse', 'origin/main')}"`);

        // 付けなければ今までどおりで、この道は 1 行で添える
        const usual = nextOf(mine.cwd, seen);
        assert.equal(usual.step, 'merge_main');
        assert.equal(usual.notes.filter((n: string) => n.includes(`npm run realign -- --merge --apply --merged-head ${head.slice(0, 12)}`)).length, 1);

        const next = stuck(mine.cwd, seen);
        assert.equal(next.step, 'join_main');
        obeyRealign(next);
        for (const look of [nextOf, stuck]) assert.equal(look(mine.cwd, seen).step, 'push');
        obey(mine.git, stuck(mine.cwd, seen));
        for (const look of [nextOf, stuck]) assert.equal(look(mine.cwd, seen).step, 'open_pr');
        assert.equal(mine.git('diff', '--name-only', 'origin/main...HEAD'), 'next.ts');
      });

      test('**積んだ物が無ければ、取り込んで push すれば、することは無くなる（合わせ直せと言い続けない）**', async () => {
        const { mine, hub, obeyRealign } = await mergedAway();
        // 一覧に PR が載っていなくても、main とツリーが同じなら決められる
        const empty = (path: string): string => (listsPull(path) ? '[]' : hub(path));
        const next = stuck(mine.cwd, empty);
        assert.equal(next.step, 'join_main');
        assert.equal(next.command, 'node scripts/realign.mjs --merge --apply');
        assert.equal(stuck(mine.cwd, hub).command, next.command);
        obeyRealign(next);
        const push = stuck(mine.cwd, hub);
        assert.equal(push.step, 'push');
        obey(mine.git, push);
        assert.equal(stuck(mine.cwd, hub).step, 'aligned');
      });

      test('**先頭が 1 つに決まらないときと、GitHub を読めないときは、realign に渡す先頭を人に選ばせず、普通のマージを言う**', async () => {
        const { mine, head, hub, obeyRealign } = await mergedAway('main.ts');
        const other = mine.git('commit-tree', '-p', 'origin/main~2', '-m', 'side', `${head}^{tree}`);
        mine.git('merge', '-q', '-s', 'ours', '--no-edit', other);
        const two = (path: string): string => {
          const [pull] = listsPull(path) ? JSON.parse(hub(path)) : [];
          return pull ? JSON.stringify([pull, { ...pull, number: 8, head: { sha: other } }]) : hub(path);
        };
        const next = stuck(mine.cwd, two);
        assert.equal(next.step, 'join_main');
        // いちばん後の PR の先頭を渡させると、もう片方の PR で打ち消した変更が、止まらずに消える形が在る（帳簿の B-065）
        assert.equal(next.command, 'git merge --no-ff --no-commit origin/main');
        assert.match(next.notes.join('\n'), /1 つに決まらないので、realign には渡さず[^]*git diff HEAD/);
        assert.doesNotMatch(`${next.command}\n${next.notes.join('\n')}`, /--merged-head/);
        // realign は、読めない先頭を渡されても、何も変えずに止まる（前のまま）
        assert.throws(() => obeyRealign({ command: "node scripts/realign.mjs --merge --merged-head '<先頭>'" }), { reason: 'merged-head-unreadable' });

        const down = stuck(mine.cwd, () => { throw new Error('x'); });
        assert.equal(down.step, 'github_unreadable');
        assert.match(down.notes.join('\n'), /realign には渡さず[^]*git merge --no-ff --no-commit origin\/main/);
        assert.doesNotMatch(down.notes.join('\n'), /--merged-head/);
      });

      test('**先に載せ直してしまって、リモートに元のコミットが残る形は、履歴だけを繋げば普通の push で出せる**', async () => {
        const { mine, hub } = await mergedAway();
        add(mine.cwd, mine.git, 'next.ts');
        realign(parseArgs(['--apply']), { cwd: mine.cwd, now: new Date() });
        const tree = mine.git('rev-parse', 'HEAD^{tree}');
        assert.equal(nextOf(mine.cwd, hub).step, 'new_branch');
        const next = stuck(mine.cwd, hub);
        assert.equal(next.step, 'join_remote');
        obey(mine.git, next);
        assert.equal(mine.git('rev-parse', 'HEAD^{tree}'), tree);
        const push = stuck(mine.cwd, hub);
        assert.equal(push.step, 'push');
        obey(mine.git, push);
        assert.equal(stuck(mine.cwd, hub).step, 'open_pr');
      });

      // 通らない手（新しい名前のブランチ、force push）だけを言っていた（B-078）
      test('main を取り込んでいなくて、リモートと分かれているときは、先に main を取り込ませる。そのあとは、履歴を繋いで普通の push で出せる', async () => {
        const { clone, gh } = await hosted();
        const [mine, other] = [await clone('-b', 'start'), await clone('-b', 'main')];
        mine.git('switch', '-q', '-c', 'work');
        add(mine.cwd, mine.git, 'mine.ts');
        mine.git('push', '-q', '-u', 'origin', 'work');
        // 手元で題だけを変え（中身は同じ）、main はほかの変更で進む
        mine.git('commit', '-q', '--amend', '-m', '題を変えた');
        add(other.cwd, other.git, 'main.ts');
        other.git('push', '-q', 'origin', 'main');
        mine.git('fetch', '-q', 'origin');
        // 付けなければ今までどおり
        assert.equal(nextOf(mine.cwd, gh).step, 'new_branch');

        const next = stuck(mine.cwd, gh);
        assert.equal(next.step, 'merge_main');
        assert.equal(next.command, 'git merge origin/main');
        assert.doesNotMatch(`${next.command}\n${next.notes.join('\n')}`, /switch -c|force/);
        obey(mine.git, next);
        const join = stuck(mine.cwd, gh);
        assert.equal(join.step, 'join_remote');
        obey(mine.git, join);
        const push = stuck(mine.cwd, gh);
        assert.equal(push.step, 'push');
        obey(mine.git, push);
        assert.equal(stuck(mine.cwd, gh).step, 'open_pr');
        assert.equal(mine.git('diff', '--name-only', 'origin/main...HEAD'), 'mine.ts');
      });

      // 言われたとおりに打つと必ず止まる realign のコマンドを言っていた（B-079）
      test('済んだ PR が残っていて、リモートに手元に無いコミットも在るときは、必ず止まる realign より先に、リモートを取り込ませる', async () => {
        const { mine, hub, obeyRealign } = await mergedAway();
        add(mine.cwd, mine.git, 'next.ts');
        mine.git('push', '-q', 'origin', 'work');
        mine.git('commit', '-q', '--amend', '-m', '題を変えた');
        mine.git('fetch', '-q', 'origin');

        const next = stuck(mine.cwd, hub);
        assert.equal(next.step, 'pull');
        assert.match(next.notes.join('\n'), /realign が止まる[^]*git merge -s ours --no-edit origin\/work/);
        obey(mine.git, next);
        const join = stuck(mine.cwd, hub);
        assert.equal(join.step, 'join_main');
        obeyRealign(join);
        const push = stuck(mine.cwd, hub);
        assert.equal(push.step, 'push');
        obey(mine.git, push);
        assert.equal(stuck(mine.cwd, hub).step, 'open_pr');
        assert.equal(mine.git('diff', '--name-only', 'origin/main...HEAD'), 'next.ts');
      });

      test('リモートにブランチがもう無ければ、載せ直しても普通の push で出せるので、載せ直す', async () => {
        const { mine, hub } = await mergedAway();
        mine.git('push', '-q', 'origin', ':work');
        assert.equal(stuck(mine.cwd, hub).command, 'node scripts/realign.mjs --apply');
      });
    });

    /** main と start の在る bare のリポジトリ。clone は手元を作り、gh は今のリモートのブランチを答える。 */
    async function hosted() {
      const { git: seed } = await repo(['src/a.ts']);
      const bare = await tempDir('aas-pr-flow-bare-');
      seed('init', '-q', '--bare', bare);
      seed('-c', 'push.negotiate=false', 'push', '-q', bare, 'HEAD:refs/heads/main', 'HEAD:refs/heads/start');
      const clone = async (...args: string[]) => {
        const dir = join(await tempDir('aas-pr-flow-clone-'), 'c');
        const git = (...a: string[]): string =>
          execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        seed('clone', '-q', '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args, bare, dir);
        return { cwd: dir, git };
      };
      const gh = (path: string): string => {
        if (!path.startsWith('repos/O/R/branches/')) return '[]';
        const refs = seed('ls-remote', bare, `refs/heads/${path.slice('repos/O/R/branches/'.length)}`);
        return refs ? JSON.stringify({ commit: { sha: refs.split(/\s/)[0] } }) : notFound();
      };
      return { clone, gh };
    }

    test('**ほかの人が push していれば、断られる push を言わずに取ってくる。取ってくれば、取り込むか、読んで決めるかに進む**', async () => {
      const { clone, gh } = await hosted();
      const [mine, theirs] = [await clone('-b', 'start'), await clone('-b', 'start')];
      for (const { git } of [mine, theirs]) git('switch', '-q', '-c', 'work');
      const base = add(mine.cwd, mine.git, 'mine.ts');
      mine.git('push', '-q', 'origin', 'work');
      theirs.git('pull', '-q', '--no-rebase', 'origin', 'work');
      add(theirs.cwd, theirs.git, 'theirs.ts');
      theirs.git('push', '-q', 'origin', 'work');

      add(mine.cwd, mine.git, 'more.ts');
      const next = nextOf(mine.cwd, gh);
      assert.equal(next.step, 'fetch_branch');
      assert.equal(next.command, 'git fetch origin +refs/heads/work:refs/remotes/origin/work');
      obey(mine.git, next);
      assert.equal(nextOf(mine.cwd, gh).step, 'diverged');
      mine.git('reset', '-q', '--keep', base);
      const pull = nextOf(mine.cwd, gh);
      assert.equal(pull.step, 'pull');
      obey(mine.git, pull);
      assert.equal(nextOf(mine.cwd, gh).step, 'open_pr');
    });

    test('**別のブランチだけを取った clone（--single-branch）でも、同じ一手を言い続けない**', async () => {
      const { clone, gh } = await hosted();
      const { cwd, git } = await clone('--single-branch', '-b', 'start');
      git('switch', '-q', '-c', 'work');
      add(cwd, git, 'mine.ts');
      const said: string[] = [];
      for (let i = 0; i < 4; i++) {
        const next = nextOf(cwd, gh);
        said.push(next.step);
        if (next.step === 'open_pr') break;
        obey(git, next);
      }
      assert.deepEqual(said, ['fetch_main', 'push', 'fetch_branch', 'open_pr']);
    });
  });

  test('diff.relative を入れた人が、下のディレクトリで動かしても、差分を 0 件と読まない', async () => {
    const { cwd, git } = await repo(['src/a.ts', 'sub/b.ts']);
    git('update-ref', 'refs/remotes/origin/main', git('commit-tree', 'HEAD^{tree}', '-p', 'refs/remotes/origin/main', '-m', 'squash'));
    writeFileSync(join(cwd, 'src/a.ts'), 'next\n');
    git('commit', '-q', '-am', 'edit');
    git('update-ref', 'refs/remotes/origin/work', 'HEAD');
    git('config', 'diff.relative', 'true');
    assert.equal(nextOf(join(cwd, 'sub'), noPulls).step, 'open_pr');
  });

  describe('GitHub が読めなければ、そう言って 3 で終わる。通ったとも 0 件とも言わない', () => {
    const missing = (): never => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); };
    const failed = (): never => { throw Object.assign(new Error('x'), { stderr: 'gh: Not Found (HTTP 404)\n' }); };
    const rows: [string, (head: string) => (path: string) => string, string, RegExp][] = [
      ['gh が無い', () => missing, 'gh_missing', /gh が見つからない/],
      ['gh が失敗した', () => failed, 'gh_failed', /HTTP 404/],
      ['JSON でない', () => () => '<html>', 'bad_json', /JSON でない/],
      ['一覧でない返事', () => () => '{"message":"x"}', 'bad_json', /思った形でない/],
      ['PR は読めたが、チェックが読めない',
        (head) => (path) => (path.includes('/check-runs') ? failed() : github(head, [])(path)), 'gh_failed', /HTTP 404/],
    ];
    for (const [name, make, reason, says] of rows) {
      test(name, async () => {
        const { cwd, head } = await repo(['src/a.ts']);
        const { code, text } = run(cwd, make(head));
        assert.equal(code, UNREAD_EXIT);
        assert.match(text, /GitHub を読めなかった/);
        assert.match(text, says);
        assert.doesNotMatch(text, /マージできる|通っている|0 件|PR は無い/);
        const seen = JSON.parse(run(cwd, make(head), '--json').text);
        assert.equal(seen.github.reason, reason);
        assert.equal(seen.next.step, 'github_unreadable');
      });
    }
  });

  test('owner/repo が分からなければ、GitHub に訊かずに 3 で終わる', async () => {
    const { cwd } = await repo(['src/a.ts']);
    const { code, text } = run(cwd, () => assert.fail('GitHub に訊いた'), '--repo', 'bad');
    assert.equal(code, UNREAD_EXIT);
    assert.match(text, /owner\/repo が分からない/);
  });
});
