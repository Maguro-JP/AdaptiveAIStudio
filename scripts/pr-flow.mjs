/**
 * 手元と GitHub の状態を 1 回で読み、「いまこうなっている。次はこれ」を 1 つ言う。
 *
 *   node scripts/pr-flow.mjs [--repo O/R] [--json] [--no-rewrite]
 *
 * `--no-rewrite` は、リモートを書き換える push も、新しい名前のブランチの push も断られる所（push の先のブランチが
 * 1 つに決まっている AI のセッションなど）で付ける。載せ直す代わりに、履歴を書き換えずに main を取り込む一手を言う。
 *
 * PR を出してマージするまでに、同じ所で何度もつまずいた。
 *   ・draft で PR を開いたら、チェックが全部 skipped で、通ったように見えた
 *   ・先頭のコミットに CI を飛ばす合図が在ると、PR を開いた回の CI も起きず、チェックが 0 件のままだった
 *   ・文書だけの PR はチェックが 0 件のままで、待っても完了の通知が来ない
 *   ・マージのあと、作業ブランチを main に合わせ直すのを忘れ、済んだコミットが残り続けた
 *
 * 読むだけ。PR を作る・Ready にする・マージする・push するは、しない。貼れるコマンドを出す。
 * 読めなかったことを「0 件」や「通った」に見せない。読めなければ、そう言って 3 で終わる。
 *
 * 判定（`nextStep`）は純粋な関数で、git と gh を呼ぶ部分（`readLocal`、`readGithub`）と分けてある。
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { docsOnlyPush, hasSkipMark } from './docs-only-push.mjs';
import { lookTree } from './git-tree.mjs';
import { isMain } from './is-main.mjs';
import { autoPicks, nextBranchName, PENDING_HEADS, WALK_LIMIT } from './realign.mjs';

/** GitHub か owner/repo が読めなかったときの終了コード。 */
export const UNREAD_EXIT = 3;

/** 引数が読めなかったときの終了コード。 */
const USAGE_EXIT = 2;

/** 終わったチェックのうち、落ちたと数えないもの。ここに無い結果（stale や、知らない値）は落ちたと数える。 */
const NOT_RUN = new Set(['skipped', 'neutral']);

/**
 * @typedef {{ id: number, name: string, status: string, conclusion: string | null, app?: string, suite?: number }} Check
 *   app, suite  チェックを出したアプリと、回の番号。同じ先頭で回が 2 つ起きると、同じ名前のチェックが回ごとに並ぶ
 * @typedef {{ number: number, draft: boolean, mergeable: string, head: string, ahead: boolean, checks: Check[] }} OpenPr
 *   ahead  PR の先頭が、手元の先頭の履歴に在るか（在れば手元が先）
 * @typedef {{ number: number, merged: boolean }} LastPr
 * @typedef {{ commits: number, same: boolean, ancestor: boolean, replayable: boolean, tree: string[], range: string[] }} Main
 *   commits  origin/main..HEAD のコミットの数
 *   same     HEAD と origin/main が同じコミットか
 *   ancestor    origin/main が HEAD の祖先か（祖先でなければ、main にこのブランチに入っていないコミットが在る）
 *   replayable  realign が、載せ直す並びを自動で決められるか
 *   tree     origin/main とのツリーの差分のファイル
 *   range    分かれた所からの差分のファイル（GitHub が PR の paths-ignore を判定するときの範囲）
 * @typedef {{ ahead: number, behind: number, sha: string, spent: boolean }} Remote
 *   sha    手元の origin/<ブランチ> が指すコミット
 *   spent  origin/<ブランチ> の中身が、手元の先頭か origin/main に全部在ると分かるか（分からなければ false）
 * @typedef {{ branch: string | undefined, head: string, skip: boolean, dirty: string[], inProgress?: boolean,
 *   main: Main | undefined, remote: Remote | undefined }} Local
 *   inProgress  マージ・cherry-pick・revert の途中か。ツリーが HEAD と同じだと、dirty には何も出ない
 *   main    origin/main が手元に無ければ undefined
 *   remote  origin/<ブランチ> が手元に無ければ undefined
 * @typedef {{ ok: true, open: OpenPr | undefined, last: LastPr | undefined, unseen?: number | undefined, landed?: number | undefined,
 *   stale?: number | undefined, staleHead?: string | undefined, keep?: string[] | undefined, gone?: boolean | undefined, remoteSha?: string | undefined }
 *   | { ok: false, reason: 'no_repo' | 'gh_missing' | 'gh_failed' | 'bad_json', detail: string }} Github
 *   unseen  main へのマージの結果が、手元の origin/main にまだ無い PR の番号
 *   landed  origin/<ブランチ> が指すコミットのまま、main へマージ済みの PR の番号
 *   stale   main へマージ済みなのに、その先頭のコミットが、手元の先頭の履歴にだけ在る PR の番号（squash でマージすると、こうなる）。ブランチの名前には頼らない。
 *           マージの結果のコミットも手元の先頭の履歴に在れば、取り込み済みなので数えない（main からの差分に、済んだ中身は出ない）
 *   staleHead  残っている PR の先頭のうち、いちばん後の物。1 つに決まらなければ undefined
 *   keep    stale が在り、載せ直す並びを realign が自動では決められないときに、代わりに渡す並び（短い sha の、古い順）
 *   gone    ブランチが GitHub に無い（まだ push していないか、マージのときに消えたか、だれかが消した）
 *   remoteSha  GitHub に今在るブランチの先頭。分からなければ undefined
 * @typedef {{ repo: string | undefined, local: Local, github: Github, fresh?: string | undefined, noRewrite?: boolean }} State
 *   fresh  新しい名前のブランチの案。リモートに在るブランチを書き換える push（force push）の代わりに使う
 *   noRewrite  リモートを書き換える push も、新しい名前のブランチの push もできない（--no-rewrite）
 * @typedef {{ step: string, say: string, notes: string[], command?: string }} Next
 *   step   機械が読む決めた値
 *   say    次にすること
 *   notes  そう言う根拠と、気を付けること
 */

// 合図の並びは `docs-only-push.mjs` にだけ置いてある。
export { hasSkipMark };

/**
 * 文書だけか。並びは `docs-only-push.mjs` にだけ置いてあるので、その判定を呼ぶ。
 * 合図の有無はここでは見ないので、メッセージは空で渡す。
 *
 * @param {readonly string[]} files
 */
export function docsOnly(files) {
  return docsOnlyPush({ files, message: '' }) !== undefined;
}

/**
 * origin の URL から owner/repo を取る。取れなければ undefined。
 * GitHub 以外の相手を GitHub に訊かないよう、github.com か、プロキシ越しの `…/git/O/R` だけを読む。
 *
 * @param {string | undefined} url
 */
export function repoFromUrl(url) {
  const text = url ?? '';
  const m = text.match(/^(?:https?|ssh):\/\/(?:[^/@]*@)?(?:(?:www\.|ssh\.)?github\.com(?::\d+)?|[^/]+\/git)\/([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i)
    ?? text.match(/^(?:[^/@:]+@)?github\.com:([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/**
 * owner/repo を決める。--repo、環境変数、origin の順。
 * --repo が読めない形なら、ほかで補わない（頼まれたのと違うリポジトリを読むことになる）。
 *
 * @param {{ given?: string | undefined, env?: string | undefined, url?: string | undefined }} from
 */
export function pickRepo({ given, env, url }) {
  const plain = (/** @type {string | undefined} */ s) => (/^[\w-]+\/[\w.-]+$/.test(s ?? '') ? s : undefined);
  if (given !== undefined) return plain(given);
  return plain(env) ?? repoFromUrl(url);
}

/** シェルに貼れる形にする。普通のブランチの名前はそのまま。 @param {string} s */
function quote(s) {
  return /^[\w./@:=+-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

/** @param {string} branch */
const pushCommand = (branch) => `git push -u origin ${quote(branch)}`;

/**
 * 手元とリモートが分かれているときの push。`scripts/realign.mjs` の出すコマンドと同じ形にする。
 * 見た sha のままのときだけ通るので、そのあとにほかの人が push した物は消さない。
 *
 * リモートに在るブランチを書き換える push なので、次の一手にはしない（権限の無い所と、自動で動く AI のセッションでは
 * 断られる。断られたあとに main を取り込んで進めると、済んだコミットが作業ブランチに残り続ける）。
 * 出来る所で、同じ名前のまま出したいときのために、根拠の行に添える。
 *
 * @param {string} branch @param {string} sha
 */
const leaseCommand = (branch, sha) => `git push ${quote(`--force-with-lease=${branch}:${sha}`)} origin ${quote(branch)}`;

/** `leaseCommand` を添えるときに、頭に付ける言葉。 */
const SAME_NAME = '同じ名前のまま出すなら（リモートのブランチを書き換える push が出来る所だけ）';

/**
 * 作業ブランチを main に合わせ直す一手。
 * リモートにブランチが在れば、新しい名前のブランチに載せる（同じ名前のままだと、push に force が要る）。
 *
 * @param {string} say @param {string[]} why
 * @param {{ remote: Remote | undefined, name: string, keep?: string[] | undefined, other: string }} at
 *   keep が在れば、載せ直す並びとして渡す。other は、どちらの push もできない所での道
 * @returns {Next}
 */
function realignStep(say, why, { remote, name, keep = [], other }) {
  const picks = keep.length > 0 ? ` --keep ${keep.join(',')}` : '';
  // リモートにブランチが無ければ、同じ名前のまま載せ直しても、普通の push で出せる
  if (!remote) return { step: 'realign', say, notes: why, command: `node scripts/realign.mjs --apply${picks}` };
  return {
    step: 'realign',
    say,
    notes: [...why, 'リモートに在るブランチは書き換えない。新しい名前のブランチに載せて、普通の push で出す',
      `${SAME_NAME}: node scripts/realign.mjs --apply${picks}`, other],
    command: `node scripts/realign.mjs --apply --new-branch ${quote(name)}${picks}`,
  };
}

const NO_REWRITE = '書き換える push も、新しい名前のブランチの push もできない所では';

/**
 * 履歴を書き換えずに main を取り込むときに、`realign --merge` へ渡すマージ済みの先頭と、その説明。
 * realign は先頭を自分では探さないので、GitHub の記録から分かる物を渡す。1 つに決まらなければ undefined（realign には渡さない）。
 *
 * @param {{ same: boolean, head?: string | undefined }} at same は、HEAD と main のツリーが同じか（先頭が要らない）
 * @returns {{ args: string } | undefined}
 */
function mergedHead({ same, head }) {
  if (same) return { args: '' };
  return head ? { args: ` --merged-head ${head}` } : undefined;
}

/**
 * マージした PR の先頭が 1 つに決まらないとき（マージした PR が 2 本以上残っている、GitHub を読めない）の道。
 * 先頭を人に選ばせて realign に渡すと、いちばん後の PR の先頭では、ほかの PR で打ち消した変更が、止まらずに消える形が在る（帳簿の B-065）。
 */
const PLAIN_MERGE = 'git merge --no-ff --no-commit origin/main';
const PLAIN_NOTE = 'マージした PR の先頭が 1 つに決まらないので、realign には渡さず、普通のマージで取り込む。'
  + 'コミットする前に git diff HEAD を読み、手元で打ち消した変更が戻っていれば、入れ直してから git commit --no-edit';

/** 載せ直しを勧める所に添える、履歴を書き換えない道。 @param {Parameters<typeof mergedHead>[0]} at */
function otherWay(at) {
  const known = mergedHead(at);
  if (!known) return `${NO_REWRITE}、${PLAIN_NOTE}: ${PLAIN_MERGE}`;
  return `${NO_REWRITE}、履歴を書き換えずに main を取り込む: npm run realign -- --merge --apply${known.args}`;
}

/**
 * 履歴を書き換えずに、main を取り込む一手（--no-rewrite のとき）。
 * `merge_main` は載せ直す前の準備の、普通の git merge。こちらは、済んだ変更で衝突しない形のマージを、ツールが作る。
 *
 * @param {string} why @param {Parameters<typeof mergedHead>[0]} at
 * @returns {Next}
 */
function joinMainStep(why, at) {
  const known = mergedHead(at);
  if (!known) return { step: 'join_main', say: '履歴を書き換えずに、main を取り込む', notes: [why, PLAIN_NOTE], command: PLAIN_MERGE };
  return {
    step: 'join_main',
    say: '履歴を書き換えずに、main を取り込む',
    notes: [why, '取り込むマージコミットを 1 つ置く。そのあとは普通の push で出せて、main との差分は、まだ入っていない変更だけになる'],
    command: `node scripts/realign.mjs --merge --apply${known.args}`,
  };
}

/** @param {string} branch */
const pullCommand = (branch) => `git pull --no-rebase origin ${quote(branch)}`;

/**
 * リモートのブランチを、手元のリモート追跡ブランチまで持ってくるコマンド。行き先まで書く。
 * `git fetch origin <ブランチ>` だけでは、別のブランチだけを取った clone（--single-branch）で FETCH_HEAD にしか入らない。
 *
 * @param {string} branch
 */
const fetchCommand = (branch) => `git fetch origin ${quote(`+refs/heads/${branch}:refs/remotes/origin/${branch}`)}`;

/** @returns {Next} */
function fetchMain(/** @type {string} */ note) {
  return { step: 'fetch_main', say: '手元の origin/main を新しくして、もう一度見る', notes: [note], command: fetchCommand('main') };
}

/** @param {string} repo @param {OpenPr} pr */
function mergeCommand(repo, pr) {
  return `gh api -X PUT repos/${repo}/pulls/${pr.number}/merge -f merge_method=squash -f sha=${pr.head}`
    + ` -f 'commit_title=題' -f 'commit_message=本文'`;
}

const MERGE_NOTE = '題と本文は自分で渡す。CI を飛ばす合図を入れない（main に入ったコミットの CI も起きなくなる）';

/** @param {OpenPr} pr @param {string[]} notes @returns {Next} */
function conflict(pr, notes) {
  return {
    step: 'conflict',
    say: 'main と衝突しているので、main を取り込んで直し、push する',
    notes: [...notes, `mergeable_state は ${pr.mergeable}。衝突している間は、PR の CI も起きない`],
    command: `${fetchCommand('main')} && git merge origin/main`,
  };
}

/**
 * 同じ名前のチェックは、いちばん新しい回の結果だけにする。
 * Ready にした回が起きると、走っていた前の回は止められ、同じ先頭に cancelled が残る。それを落ちたと数えない。
 *
 * skipped と neutral は、前の回の結果に代わらない。回っていないもので、落ちた結果を隠さない。
 * 新しさは id で決める（まだ始まっていないチェックには、時刻が無いことがある）。
 *
 * @param {Check[]} checks
 */
export function latestChecks(checks) {
  const key = (/** @type {Check} */ c) => JSON.stringify([c.app, c.name]);
  const ran = (/** @type {Check} */ c) => !NOT_RUN.has(c.conclusion ?? '');
  /** @type {Map<string, Check>} */
  const newest = new Map();
  for (const c of checks) {
    const seen = newest.get(key(c));
    if (!seen || (ran(c) === ran(seen) ? c.id > seen.id : ran(c))) newest.set(key(c), c);
  }
  // 1 つの回に同じ名前が 2 本在るときは、どちらも残す
  return checks.filter((c) => newest.get(key(c))?.suite === c.suite);
}

/**
 * open の PR のチェックを数えて、次を決める。
 *
 * @param {string} repo @param {Local} local @param {OpenPr} pr @returns {Next}
 */
function fromChecks(repo, local, pr) {
  const checks = latestChecks(pr.checks);
  const done = checks.filter((c) => c.status === 'completed');
  const passed = done.filter((c) => c.conclusion === 'success');
  const idle = done.filter((c) => NOT_RUN.has(c.conclusion ?? ''));
  const failed = done.filter((c) => c.conclusion !== 'success' && !NOT_RUN.has(c.conclusion ?? ''));
  if (failed.length > 0) {
    return {
      step: 'ci_failed',
      say: '落ちた job のログを読んで直す',
      notes: failed.map((c) => `落ちた: ${c.name}（${c.conclusion}）。ログ: gh api repos/${repo}/actions/jobs/${c.id}/logs`),
      command: `gh api repos/${repo}/actions/jobs/${failed[0]?.id}/logs`,
    };
  }
  if (done.length < checks.length) {
    return {
      step: 'ci_running',
      say: '完了の通知を待つ',
      notes: [`チェックが回っている（${checks.length} 本のうち ${done.length} 本が終わった）`],
    };
  }
  if (passed.length > 0) {
    const notes = [`チェックは通っている（success ${passed.length} 本、回っていない ${idle.length} 本）`];
    if (pr.mergeable === 'dirty') return conflict(pr, notes);
    if (pr.mergeable === 'clean') {
      return { step: 'merge', say: 'マージできる', notes: [...notes, MERGE_NOTE], command: mergeCommand(repo, pr) };
    }
    return {
      step: 'blocked',
      say: `まだマージできない（mergeable_state は ${pr.mergeable}）。理由を PR の画面で見る`,
      notes: pr.mergeable === 'unknown' ? [...notes, 'unknown は GitHub が計算している途中のことが多い。少し置いてもう一度見る'] : notes,
    };
  }
  // ここから下は、success が 1 つも無い。通ったとは言わない
  const none = [idle.length === 0
    ? 'チェックは 0 件。CI は通っていない'
    : `チェックは ${idle.length} 本とも skipped か neutral。1 本も回っていないので、通ったのではない`];
  const main = local.main;
  if (!main) return fetchMain('手元に origin/main が無いので、差分がコードか文書かを見分けられない');
  /*
   * GitHub は、PR が文書だけかを分かれた所からの差分（range）で見る。ツリーの差分（tree）だけで決めると、
   * main が先に進んだ文書の PR をコードと読み、済んだコミットの残る PR を文書だけと読む（後のほうは CI が起きる）。
   */
  const docsPr = docsOnly(main.range);
  const docsTree = docsOnly(main.tree);
  if (local.skip && !docsPr && !docsTree) {
    return {
      step: 'ci_skipped',
      say: 'CI を飛ばす合図の無い、コードのコミットを先頭にして push する',
      notes: [...none, '先頭のコミットのメッセージに CI を飛ばす合図が在るので、待っても CI は起きない'],
      command: pushCommand(local.branch ?? ''),
    };
  }
  if (pr.mergeable === 'dirty') return conflict(pr, none);
  if (docsPr || (docsTree && local.skip)) {
    const notes = [...none, 'main との差分は文書だけなので、CI は起きない。完了の通知も来ない'];
    if (pr.mergeable === 'clean') {
      return { step: 'docs_only_merge', say: '文書だけの PR なので、チェックを待たずにマージできる', notes: [...notes, MERGE_NOTE], command: mergeCommand(repo, pr) };
    }
    return { step: 'docs_only_merge', say: `チェックは待たなくてよいが、まだマージできない（mergeable_state は ${pr.mergeable}）。少し置いてもう一度見る`, notes };
  }
  return {
    step: 'wait_checks',
    say: 'チェックが起きるのを待ち、もう一度見る',
    notes: [...none, idle.length === 0
      ? 'push や Ready の直後は、チェックが起きるまで少しかかる'
      : 'draft で開いた回の結果だけが残っている形。Ready にした回か、次の push の回を待つ'],
  };
}

/**
 * 次の一手を 1 つ決める。上から順に見て、最初に当たったものを返す。
 *
 * @param {State} state
 * @returns {Next}
 */
export function nextStep({ repo, local, github, fresh, noRewrite = false }) {
  if (local.dirty.length > 0) {
    return { step: 'commit_first', say: '変更をコミットする', notes: [`コミットしていない変更が ${local.dirty.length} ファイル在る`], command: 'git status --short' };
  }
  if (local.inProgress) {
    return {
      step: 'finish_first',
      say: 'マージ・cherry-pick・revert の途中なので、どれの途中かを見て、終えるか取りやめる',
      notes: ['変更は無く見えるが、途中のままでは、次のマージも realign も止まる',
        'マージを終えるなら git commit --no-edit、取りやめるなら git merge --abort',
        'cherry-pick と revert は、変更が無いとコミットできない。飛ばして終えるなら git cherry-pick --skip か git revert --skip、取りやめるなら --abort'],
      command: 'git status',
    };
  }
  const { branch, main, remote } = local;
  const name = fresh ?? '新しいブランチの名前';
  if (!branch || branch === 'main') {
    return {
      step: 'switch_branch',
      say: '作業ブランチに移る',
      notes: [branch ? '今のブランチは main' : 'ブランチの上に居ない（detached HEAD）'],
      command: "git switch '作業ブランチ'",
    };
  }
  if (!github.ok || !repo) {
    return {
      step: 'github_unreadable',
      say: 'GitHub を読めるようにして、もう一度見る',
      notes: ['PR とチェックの状態は分からない。通ったかどうかも言えない',
        ...(noRewrite && remote && main && !main.ancestor ? [otherWay({ same: main.tree.length === 0 }), '新しくマージした PR が無ければ、普通の git merge origin/main で足りる'] : [])],
    };
  }
  const pr = github.open;
  if (pr) {
    if (pr.head !== local.head) {
      const note = `PR の先頭は ${pr.head.slice(0, 7)} で、手元の先頭と違う`;
      return pr.ahead
        ? { step: 'push', say: '手元が先なので push する', notes: [note], command: pushCommand(branch) }
        : { step: 'pull', say: 'PR に在って手元に無いコミットを取り込む', notes: [note], command: pullCommand(branch) };
    }
    if (pr.draft) {
      return {
        step: 'mark_ready',
        say: 'Ready にする（PR の画面の Ready for review。Claude Code のクラウドのセッションなら、次のコマンド）',
        notes: ['draft の間は Windows の job が回らない。draft で開いた回は ubuntu の job も回っていない'],
        command: `gh api -X POST repos/${repo}/pulls/${pr.number}/ccr/ready_for_review`,
      };
    }
    return fromChecks(repo, local, pr);
  }
  if (!main) return fetchMain('手元に origin/main が無いので、差分を比べられない');
  if (github.unseen !== undefined) return fetchMain(`PR #${github.unseen} のマージが、手元の origin/main にまだ無い`);
  if (!github.gone && github.remoteSha !== undefined && github.remoteSha !== remote?.sha) {
    return {
      step: 'fetch_branch',
      say: 'リモートの今のブランチを取ってきて、もう一度見る',
      notes: [`GitHub の ${branch} の先頭は ${github.remoteSha.slice(0, 7)} で、${remote
        ? `手元の origin/${branch}（${remote.sha.slice(0, 7)}）と違う`
        : `手元に origin/${branch} が無い`}`],
      command: fetchCommand(branch),
    };
  }
  // リモート追跡ブランチにだけ在って、済んでいると言えないコミットが在るか。在るあいだは、それを捨てる一手を言わない
  const pending = remote !== undefined && remote.behind > 0 && !remote.spent && github.landed === undefined;
  const readTheirs = `git log --oneline ${quote(`HEAD..origin/${branch}`)}`;
  if (remote && github.gone) {
    if (pending) {
      return {
        step: 'diverged',
        say: '手元のリモート追跡ブランチにだけ在るコミットを読んで、どちらにするかを決める',
        notes: [`${branch} は、GitHub にはもう無い。手元の origin/${branch} にだけ在るコミットが ${remote.behind} コミット在り、済んでいるかは分からない`,
          `要る物なら取り込む: git merge ${quote(`origin/${branch}`)}`,
          `読んで、要らないと決めたら消す: git branch -dr ${quote(`origin/${branch}`)}`],
        command: readTheirs,
      };
    }
    return {
      step: 'prune',
      say: '手元に残っている古いリモート追跡ブランチを消して、もう一度見る',
      notes: [`origin/${branch} は、GitHub にはもう無い。手元のリモート追跡ブランチが残っていると、リモートを書き換える push が要ると読み違える`],
      command: `git branch -dr ${quote(`origin/${branch}`)}`,
    };
  }
  const pull = () => ({ step: 'pull', say: 'リモートに在って手元に無いコミットを取り込む', notes: [`手元が origin/${branch} より ${remote?.behind} コミット後ろ`], command: pullCommand(branch) });
  const apart = `手元と origin/${branch} が分かれている（手元にだけ ${remote?.ahead} コミット、リモートにだけ ${remote?.behind} コミット）。普通の push は断られる`;
  // 済んだコミットの合わせ直しより先に見る。取り込んでいないコミットが在ると、realign は必ず止まる
  if (pending) {
    if (remote.ahead === 0) return pull();
    return {
      step: 'diverged',
      say: 'リモートにだけ在るコミットを読んで、どちらにするかを決める',
      notes: [apart, `要る物なら取り込む: ${pullCommand(branch)}`,
        `済んだ物なら、新しい名前のブランチに移って出す: git switch -c ${quote(name)}`],
      command: readTheirs,
    };
  }
  if (github.stale !== undefined) {
    const left = `main へマージ済みの PR #${github.stale} のコミットが、このブランチに残っている。このままだと、済んだ中身がもう一度 PR に載る`;
    const at = { same: main.tree.length === 0, head: github.staleHead };
    // リモートにブランチが無ければ、載せ直しても普通の push で出せる
    if (noRewrite && remote) {
      // リモートにだけ在るコミットが残っていると、書き換えない push が断られるので、realign --merge は必ず止まる。先に取り込む
      if (remote.behind > 0) {
        return {
          ...pull(),
          notes: [left, `origin/${branch} に、手元に無いコミットが ${remote.behind} コミット在る。残したまま main を取り込もうとすると、realign が止まる`,
            `載せ直す前の自分のコミットなどで、中身が要らないと確かめたときだけ、ファイルを変えずに履歴だけを繋ぐ: git merge -s ours --no-edit ${quote(`origin/${branch}`)}`],
        };
      }
      return joinMainStep(left, at);
    }
    if (!main.ancestor && !main.replayable) {
      return {
        step: 'merge_main',
        say: '先に main を取り込んで、もう一度見る',
        notes: [left, 'main に、このブランチに入っていないコミットが在り、このままでは realign が止まる。取り込んだあとに main との差分が在れば、そのまま出せる。無ければ、作業ブランチを main に合わせ直す',
          ...(remote ? [otherWay(at)] : [])],
        command: 'git merge origin/main',
      };
    }
    return realignStep('作業ブランチを main に合わせ直す', [
      left,
      ...(github.keep?.length
        ? ['間にマージなどが在り、載せ直す並びを自動では決められないので、main にも済んだ PR にも無いコミットを --keep で渡す',
          'その並びを載せ直してツリーが変わるなら、realign は何も変えずに止まる。そのときは、--keep の代わりに --squash -m <題> を付けて 1 本にまとめる']
        : ['載せ直す並びを自動で決められないときは、realign が理由を言って止まる。そのときは --keep か --squash を足す']),
    ], { remote, name, keep: github.keep, other: otherWay(at) });
  }
  if (main.same) return { step: 'aligned', say: 'することは無い。次の作業を始めてよい', notes: ['HEAD は origin/main と同じ'] };
  if (main.commits === 0) {
    return {
      step: 'behind_main',
      say: 'main を取り込んでから、次の作業を始める',
      notes: ['このブランチだけに在るコミットは無く、main のほうが先に進んでいる。main との差分は、main の側の変更だけ'],
      command: 'git merge --ff-only origin/main',
    };
  }
  if (main.tree.length === 0 && !(noRewrite && remote && main.ancestor)) {
    const left = `main とのツリーの差分は無いが、済んだコミットが ${main.commits} 本残っている`;
    if (noRewrite && remote) return joinMainStep(left, { same: true });
    const other = main.ancestor ? `${NO_REWRITE}、main は取り込み済みなので、このまま次の作業を積んでよい` : otherWay({ same: true });
    return realignStep('作業ブランチを main に合わせ直す', [left], { remote, name, other });
  }
  if (!remote) return { step: 'push', say: 'push する', notes: ['リモートにこのブランチが無い'], command: pushCommand(branch) };
  if (remote.ahead > 0 && remote.behind > 0) {
    // main を取り込んでいない手元では、リモートの側の変更を捨てた形に読まれることが在るので、言わない
    if (noRewrite && main.ancestor) {
      return {
        step: 'join_remote',
        say: '手元のファイルは変えずに、リモートの履歴だけを繋ぐ（そのあとは普通の push で出せる）',
        notes: [apart, 'リモートにだけ在るコミットの中身は、手元か main に全部在る'],
        command: `git merge -s ours --no-edit ${quote(`origin/${branch}`)}`,
      };
    }
    // 書き換える push も、新しい名前のブランチの push も断られる所では、下の手は通らない。先に main を取り込めば、次に履歴だけを繋げる
    if (noRewrite) {
      return {
        step: 'merge_main',
        say: '先に main を取り込んで、もう一度見る',
        notes: [apart, 'main を取り込んだあとは、手元のファイルを変えずに、リモートの履歴だけを繋いで、普通の push で出せる'],
        command: 'git merge origin/main',
      };
    }
    return {
      step: 'new_branch',
      say: '新しい名前のブランチに移る（そのあとは普通の push で出せる。pull すると、済んだコミットが戻る）',
      notes: [apart, github.landed !== undefined
        ? `リモートにだけ在るコミットは、PR #${github.landed} で main に入っている`
        : 'リモートにだけ在るコミットの中身は、手元か main に全部在る',
      `${SAME_NAME}: ${leaseCommand(branch, remote.sha)}`],
      command: `git switch -c ${quote(name)}`,
    };
  }
  if (remote.ahead > 0) {
    return { step: 'push', say: 'push する', notes: [`手元が origin/${branch} より ${remote.ahead} コミット先`], command: pushCommand(branch) };
  }
  if (remote.behind > 0) return pull();
  if (main.tree.length === 0) {
    return { step: 'aligned', say: 'することは無い。次の作業を始めてよい', notes: ['main を取り込み済みで、main との差分は無い'] };
  }
  if (local.skip && !docsOnly(main.tree)) {
    return {
      step: 'ci_skipped',
      say: 'CI を飛ばす合図の無い、コードのコミットを先頭にして push してから、PR を作る',
      notes: ['先頭のコミットのメッセージに CI を飛ばす合図が在るので、このまま PR を作っても CI は起きない'],
      command: pushCommand(branch),
    };
  }
  return {
    step: 'open_pr',
    say: 'PR を作る',
    notes: [`main との差分は ${main.tree.length} ファイル${docsOnly(main.tree) ? '（文書だけなので、CI は起きない）' : ''}`,
      'draft で開かない（draft で開いた最初の回の CI は起きない）'],
    command: `gh api repos/${repo}/pulls -f 'title=題' -f ${quote(`head=${branch}`)} -f base=main -F draft=false -F body=@本文のファイル`,
  };
}

/** git に訊く。訊けなければ undefined。 @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
}

/**
 * 変わったファイル。-z で訊く（日本語の名前が引用符付きの別の文字列になり、文書と読めなくなる）。
 * --no-renames も付ける（コードを docs/ へ移した差分が、文書だけに見える）。
 * --no-relative も付ける（diff.relative を入れた人が下のディレクトリで動かすと、その外の差分が 0 件に見える）。
 *
 * @param {string} cwd @param {string} range @returns {string[] | undefined}
 */
function changed(cwd, range) {
  return git(cwd, ['diff', '--name-only', '--no-renames', '--no-relative', '-z', range, '--'])?.split('\0').filter(Boolean);
}

/**
 * ref の中身が、into に全部在るか。into に取り込んでもツリーが変わらなければ、在る。
 * 衝突したとき（同じ行がその後も変わったなど）と、git が古くて訊けないときは、分からないので false。
 *
 * @param {string} cwd @param {string} ref @param {string} into
 */
function contained(cwd, ref, into) {
  const merged = git(cwd, ['merge-tree', '--write-tree', into, ref])?.trim();
  return merged !== undefined && merged === git(cwd, ['rev-parse', `${into}^{tree}`])?.trim();
}

/** sha が ref の履歴に在るか。手元に無いコミットなら false。 @param {string} cwd @param {string} sha @param {string} ref */
function isAncestor(cwd, sha, ref) {
  return git(cwd, ['merge-base', '--is-ancestor', sha, ref]) !== undefined;
}

/**
 * realign が、載せ直す並びを自動で決められるか。判定は `scripts/realign.mjs` の物をそのまま使う。
 *
 * squash でマージすると、origin/main は HEAD の祖先にならないが、同じツリーのコミットが履歴に在れば、そのまま載せ直せる。
 * そこで main を取り込むと、間にマージが入り、かえって自動では載せ直せなくなる。
 *
 * @param {string} cwd @param {string} mainSha
 */
function replayable(cwd, mainSha) {
  const read = (/** @type {string[]} */ ...args) => (git(cwd, ['rev-list', '--format=%H %T %P', ...args]) ?? '').split('\n')
    .filter((l) => l && !l.startsWith('commit '))
    .map((l) => {
      const [sha = '', tree = '', ...parents] = l.trim().split(' ');
      return { sha, tree, parents };
    });
  const [main] = read('--no-walk', mainSha);
  return main !== undefined && 'picks' in autoPicks(read('--first-parent', `--max-count=${WALK_LIMIT}`, 'HEAD'), main);
}

/** マージ・cherry-pick・revert の途中か。`scripts/realign.mjs` と同じく、.git の中のファイルを見る。 @param {string} cwd */
function isInProgress(cwd) {
  return PENDING_HEADS.some((name) => {
    const path = git(cwd, ['rev-parse', '--git-path', name])?.trim();
    return path !== undefined && existsSync(resolve(cwd, path));
  });
}

/** origin/<ブランチ> と手元の先頭を比べる。手元に無ければ undefined。 @param {string} cwd @param {string} branch @returns {Remote | undefined} */
function readRemote(cwd, branch) {
  const ref = `refs/remotes/origin/${branch}`;
  const sha = git(cwd, ['rev-parse', '--verify', '-q', ref])?.trim();
  const pair = sha && git(cwd, ['rev-list', '--left-right', '--count', `${ref}...HEAD`, '--']);
  if (!sha || !pair) return undefined;
  const [behind = 0, ahead = 0] = pair.trim().split(/\s+/).map(Number);
  const spent = behind > 0 && ['HEAD', 'refs/remotes/origin/main'].some((into) => contained(cwd, ref, into));
  return { ahead, behind, sha, spent };
}

/** 手元の状態を読む。git のリポジトリでなければ投げる。 @param {string} cwd @returns {Local} */
export function readLocal(cwd) {
  const { head, dirty } = lookTree(cwd);
  // --short は使わない。同じ名前のタグが在ると、heads/work のような別の名前を返す
  const branch = git(cwd, ['symbolic-ref', '-q', 'HEAD'])?.trim().replace(/^refs\/heads\//, '') || undefined;
  const mainSha = git(cwd, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/main'])?.trim();
  const tree = mainSha && changed(cwd, 'refs/remotes/origin/main..HEAD');
  return {
    branch,
    head,
    skip: hasSkipMark(git(cwd, ['log', '-1', '--format=%B']) ?? ''),
    dirty,
    inProgress: isInProgress(cwd),
    main: mainSha && tree
      // 分かれた所が無い（浅い clone で届かない）ときは、ツリーの差分で代える
      ? {
        commits: Number(git(cwd, ['rev-list', '--count', 'refs/remotes/origin/main..HEAD', '--'])),
        same: mainSha === head,
        ancestor: isAncestor(cwd, mainSha, 'HEAD'),
        replayable: replayable(cwd, mainSha),
        tree,
        range: changed(cwd, 'refs/remotes/origin/main...HEAD') ?? tree,
      }
      : undefined,
    remote: branch ? readRemote(cwd, branch) : undefined,
  };
}

/**
 * gh で GitHub の REST を読む。試験では別の関数を渡す。
 *
 * @param {string} path
 * @returns {string}
 */
export function runGh(path) {
  return execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** GitHub の返事が、思った形でない。 */
class BadJson extends Error {}

/**
 * GitHub の状態を読む。一つでも読めなければ、全体を「読めなかった」にする。
 *
 * @param {{ repo: string, local: Local, cwd: string, gh?: (path: string) => string }} from
 * @returns {Github}
 */
export function readGithub({ repo, local, cwd, gh = runGh }) {
  /** @param {string} path @param {(v: any) => boolean} fits */
  const get = (path, fits) => {
    const raw = gh(path);
    let value;
    try { value = JSON.parse(raw); } catch { throw new BadJson(`${path} の返事が JSON でない`); }
    if (value === null || !fits(value)) throw new BadJson(`${path} の返事が思った形でない`);
    return value;
  };
  try {
    if (!local.branch) return { ok: true, open: undefined, last: undefined };
    const base = `repos/${repo}`;
    const owner = repo.split('/')[0];
    const pulls = get(`${base}/pulls?head=${owner}:${encodeURIComponent(local.branch)}&state=all&per_page=5&sort=created&direction=desc`, Array.isArray);
    const found = pulls.find((/** @type {any} */ p) => p.state === 'open');
    const latest = pulls[0];
    if (!found) {
      // main 以外へのマージは、origin/main をいくら新しくしても来ない
      const merged = pulls.filter((/** @type {any} */ p) => p.merged_at && p.base?.ref === 'main');
      const { unseen: unseenLeft, ...left } = readStale(gh, base, local, cwd, merged);
      return {
        ok: true,
        open: undefined,
        last: latest && { number: latest.number, merged: Boolean(latest.merged_at) },
        // 別の名前のブランチへ移った手元では、名前で引いた一覧にマージが出ない。残っているコミットの PR でも見る
        unseen: merged.find((/** @type {any} */ p) => unseenMerge(cwd, p))?.number ?? unseenLeft,
        landed: merged.find((/** @type {any} */ p) => local.remote && p.head?.sha === local.remote.sha)?.number,
        ...left,
        ...readBranch(gh, base, local.branch),
      };
    }
    const pr = get(`${base}/pulls/${found.number}`, (v) => typeof v.head?.sha === 'string' && typeof v.draft === 'boolean');
    /** @type {Check[]} */
    const checks = [];
    // 1 回で読めるのは 100 本まで。数え残したまま「通った」と言わない
    for (let page = 1, total = Infinity; checks.length < total; page++) {
      const got = get(`${base}/commits/${pr.head.sha}/check-runs?per_page=100${page > 1 ? `&page=${page}` : ''}`,
        (v) => Array.isArray(v.check_runs) && typeof v.total_count === 'number');
      total = got.total_count;
      if (checks.length < total && got.check_runs.length === 0) throw new BadJson(`チェックが ${total} 本のうち ${checks.length} 本しか読めない`);
      for (const c of got.check_runs) checks.push({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, app: c.app?.slug, suite: c.check_suite?.id });
    }
    return {
      ok: true,
      last: undefined,
      open: {
        number: pr.number,
        draft: pr.draft,
        mergeable: pr.mergeable_state ?? 'unknown',
        head: pr.head.sha,
        ahead: isAncestor(cwd, pr.head.sha, 'HEAD'),
        checks,
      },
    };
  } catch (e) {
    const err = /** @type {NodeJS.ErrnoException & { stderr?: unknown }} */ (e);
    if (err instanceof BadJson) return { ok: false, reason: 'bad_json', detail: err.message };
    if (err.code === 'ENOENT') return { ok: false, reason: 'gh_missing', detail: 'gh が見つからない' };
    const said = String(err.stderr || err.message).trim().split('\n')[0];
    return { ok: false, reason: 'gh_failed', detail: `gh が失敗した: ${said}` };
  }
}

/**
 * main へマージ済みなのに、先頭のコミットが手元の先頭の履歴にだけ在る PR を探す。
 * コミットの繋がりだけで見る。ブランチの名前で引くと、マージのあとに別の名前のブランチへ移った手元で見落とす。
 * 一覧の返事が思った形でなければ、残っているコミットは無いものとする。gh の失敗は、そのまま投げる。
 *
 * 最近の一覧に載っていない古い PR を見落とさないよう、ブランチの名前で引いた一覧のマージ済みの PR（known）も候補に足す。
 * マージの結果が手元の origin/main にまだ無い PR が在れば、その番号を unseen で返す（取ってくる前に合わせ直すと、
 * 載せ直す先が古く、何も進まない一手を言い続ける）。
 *
 * @param {(path: string) => string} gh @param {string} base @param {Local} local @param {string} cwd
 * @param {readonly any[]} [known]
 * @returns {{ stale?: number, staleHead?: string, keep?: string[], unseen?: number }}
 */
function readStale(gh, base, local, cwd, known = []) {
  const raw = gh(`${base}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=30`);
  /** @type {unknown} */
  let recent;
  try { recent = JSON.parse(raw); } catch { recent = []; }
  const numbers = new Set();
  const pulls = [...(Array.isArray(recent) ? recent : []), ...known]
    .filter((p) => typeof p?.number === 'number' && !numbers.has(p.number) && numbers.add(p.number));
  const left = pulls.filter((p) => p?.merged_at && p.base?.ref === 'main' && typeof p.head?.sha === 'string'
    && isAncestor(cwd, p.head.sha, 'HEAD') && !isAncestor(cwd, p.head.sha, 'refs/remotes/origin/main')
    && !(typeof p.merge_commit_sha === 'string' && isAncestor(cwd, p.merge_commit_sha, 'HEAD')));
  if (left.length === 0) return {};
  const stale = left[0].number;
  const unseen = left.find((p) => unseenMerge(cwd, p))?.number;
  if (unseen !== undefined) return { stale, unseen };
  const heads = git(cwd, ['merge-base', '--independent', ...left.map((p) => p.head.sha)])?.split('\n').filter(Boolean) ?? [];
  const staleHead = heads.length === 1 ? heads[0]?.slice(0, 12) : undefined;
  if (!local.main?.ancestor || local.main.replayable) return { stale, ...(staleHead ? { staleHead } : {}) };
  // 残っている PR が 2 つ以上なら、どの PR のコミットも並びに入れない
  const keep = git(cwd, ['rev-list', '--reverse', '--topo-order', '--no-merges', '--abbrev-commit',
    'HEAD', '--not', 'refs/remotes/origin/main', ...left.map((p) => p.head.sha), '--']);
  return { stale, ...(staleHead ? { staleHead } : {}), keep: keep?.split('\n').filter(Boolean) ?? [] };
}

/**
 * GitHub に今在るブランチを読む。無いと言うのは、GitHub が 404 を返したときだけ。
 * ほかの失敗は、読めなかったこととして投げ直す（消えたと読むと、在るブランチのリモート追跡ブランチを消させてしまう）。
 * 返事から先頭のコミットが読めなければ、分からないものとして remoteSha を付けない。
 *
 * @param {(path: string) => string} gh @param {string} base @param {string} branch
 * @returns {{ gone: boolean, remoteSha?: string }}
 */
function readBranch(gh, base, branch) {
  let raw;
  try {
    raw = gh(`${base}/branches/${branch.split('/').map(encodeURIComponent).join('/')}`);
  } catch (e) {
    const err = /** @type {{ stderr?: unknown, message?: unknown }} */ (e);
    if (/\bHTTP 404\b/.test(`${String(err.stderr ?? '')}\n${String(err.message ?? '')}`)) return { gone: true };
    throw e;
  }
  try {
    const sha = JSON.parse(raw)?.commit?.sha;
    return typeof sha === 'string' ? { gone: false, remoteSha: sha } : { gone: false };
  } catch {
    return { gone: false };
  }
}

/**
 * マージした結果が、手元の origin/main にまだ無いか。無いまま比べると、マージ済みの差分で「PR を作る」と言ってしまう。
 * 浅い clone では古いマージも手元に無いので、origin/main の先頭より後にマージしたものだけを数える。
 *
 * @param {string} cwd @param {{ merged_at?: string | null, merge_commit_sha?: string | null }} pull
 */
function unseenMerge(cwd, pull) {
  if (!pull.merged_at || !pull.merge_commit_sha) return false;
  if (git(cwd, ['cat-file', '-e', `${pull.merge_commit_sha}^{commit}`]) !== undefined) return false;
  const tip = Number(git(cwd, ['log', '-1', '--format=%ct', 'refs/remotes/origin/main', '--']) ?? 0);
  return Date.parse(pull.merged_at) / 1000 > tip;
}

/**
 * 手元と GitHub を読んで、次の一手まで決める。
 *
 * @param {{ cwd: string, given?: string | undefined, env?: string | undefined, gh?: (path: string) => string, now?: Date, noRewrite?: boolean }} from
 * @returns {State & { next: Next }}
 */
export function look({ cwd, given, env, gh, now = new Date(), noRewrite = false }) {
  const local = readLocal(cwd);
  const repo = pickRepo({ given, env, url: git(cwd, ['remote', 'get-url', 'origin'])?.trim() });
  /** @type {Github} */
  const github = repo
    ? readGithub({ repo, local, cwd, ...(gh ? { gh } : {}) })
    : { ok: false, reason: 'no_repo', detail: 'owner/repo が分からない（--repo O/R で渡せる）' };
  const state = { repo, local, github, fresh: local.branch ? nextBranchName(local.branch, now) : undefined, noRewrite };
  return { ...state, next: nextStep(state) };
}

/** 人が読む文にする。 @param {State & { next: Next }} seen */
export function render({ local, github, next }) {
  const pr = !github.ok ? 'PR は読めなかった'
    : github.open ? `PR #${github.open.number}（${github.open.draft ? 'draft' : 'open'}）`
      : github.last ? `open の PR は無い（前の PR #${github.last.number} は${github.last.merged ? 'マージ済み' : 'マージせずに閉じた'}）`
        : local.branch ? 'PR は無い' : 'PR は見ていない';
  return [
    `${local.branch ?? 'detached HEAD'} ${local.head.slice(0, 7)} ${pr}`,
    ...(github.ok ? [] : [`GitHub を読めなかった: ${github.detail}`]),
    ...next.notes,
    `次: ${next.say}${next.command ? `: ${next.command}` : ''}`,
  ].join('\n');
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, gh?: (path: string) => string, print?: (s: string) => void }} [io]
 * @returns {number} 終了コード
 */
export function main(argv, { cwd = process.cwd(), env = process.env, gh, print = console.log } = {}) {
  let json = false;
  let noRewrite = false;
  /** @type {string | undefined} */
  let given;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') json = true;
    else if (argv[i] === '--no-rewrite') noRewrite = true;
    else if (argv[i] === '--repo' && argv[i + 1] !== undefined) given = argv[++i];
    else {
      print(`引数が読めない: ${argv[i]}\n使い方: node scripts/pr-flow.mjs [--repo O/R] [--json] [--no-rewrite]`);
      return USAGE_EXIT;
    }
  }
  let seen;
  try {
    seen = look({ cwd, given, env: env.GITHUB_REPOSITORY, noRewrite, ...(gh ? { gh } : {}) });
  } catch (e) {
    const detail = String(/** @type {Error} */ (e).message).split('\n')[0];
    print(json ? JSON.stringify({ error: 'git_unreadable', detail }) : `手元の git を読めなかった: ${detail}`);
    return UNREAD_EXIT;
  }
  print(json ? JSON.stringify(seen, null, 2) : render(seen));
  return seen.github.ok ? 0 : UNREAD_EXIT;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
