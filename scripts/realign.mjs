/**
 * squash マージのあとの作業ブランチを、`<remote>/main` の上に載せ直す。
 *
 * squash でマージすると、作業ブランチには「中身は main に入ったのに、main からは辿れないコミット」が残る。
 * そのまま main を取り込み続けると、PR の前の確かめ（origin/main..HEAD のメッセージ）が済んだコミットを毎回拾い、
 * 同じファイルが取り込みのたびに衝突する。190 コミット先なのに、中身の差は 10 ファイルだけ、になっていた。
 *
 * 守ること:
 *   ・既定は、何をするかを言うだけ。変えるのは `--apply` のときだけ
 *   ・載せ直したツリーが、元の HEAD のツリーと少しでも違えば、何も変えない
 *   ・作業のツリーと index には触らない（ツリーが同じなので、ブランチの指す先だけを変えれば済む）
 *   ・元の先頭を refs/realign/backup/ に残す（refs/heads の外なので、ブランチの一覧に出ず、push もされない）
 *   ・push も fetch もしない。貼れる push のコマンドを出すだけ
 *   ・そのコマンドで、手元に取り込んでいないリモートのコミットが消える形なら、何も変えずに止まる
 *     （そのコミットの中身が、手元の先頭か main に全部在るなら、消えて困る物は無いので、止めずにそう言う）
 *   ・マージ・cherry-pick・revert の途中なら、変更が無く見えても、何も変えずに止まる
 *
 * `--new-branch <名前>` を付けると、今のブランチは手元もリモートも動かさずに、載せ直した先頭に新しい名前の
 * ブランチを作って、そこへ切り替える。リモートに在るブランチを書き換えないので、push は普通の push で済む。
 * force push を断られる所（権限の無いリポジトリなど）では、こちらを使う。push の先のブランチが 1 つに決まっている所
 * （作業ブランチの決まっている AI のセッション）では、新しい名前の push も断られるので、`--merge` を使う（docs/PR-FLOW.md）。
 *
 * `--merge` は、履歴を書き換えずに続ける道。載せ直さずに、`<remote>/main` を取り込むマージコミットを 1 つ置く。
 * 書き換える push も、新しい名前のブランチの push も断られる所で使う。普通の `git merge` は、分かれた所を基にするので、
 * 済んだ変更を両側の変更と読み、同じファイルで衝突する。ここでは、マージ済みの先頭（中身が全部 main に入っているコミット）を
 * 基にするので、手元の側の差分は、そのあとに積んだ物だけになる。先頭が進むだけなので、スナップショットは要らない。
 * その先頭は `--merged-head <sha>` で渡してもらう。GitHub の記録から先頭を入れたコマンドは、scripts/pr-flow.mjs の
 * `--no-rewrite` が言う。ここでは、渡された物が使えるかを確かめるだけで、自分では探さない。
 *
 * `--apply` なしでも、載せ直しの結果のオブジェクト（どこからも指されない）は .git の中に出来る。git gc が片づける。
 *
 * 終了コード: 0 = 揃っている・付け替えた・付け替えられる、2 = 止まった（何も変えていない）
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isMain } from './is-main.mjs';

/** 境を探して HEAD から辿る数の上限。 */
export const WALK_LIMIT = 200;

/** 止まったときの終了コード。何も変えていない。 */
export const STOP_EXIT = 2;

/** `git merge-tree --write-tree` は 2.38 から在るが、`--merge-base` は 2.40 で入った。 */
export const NEEDS_GIT = [2, 40];

/** 付け替えたあとに戻せなかった合図。このときだけは「何も変えていません」と言わない。 */
const RESTORE_FAILED = 'restore-failed';

/** 付け替えの reflog に書くメッセージ。`realignedFrom` が、これで付け替えの行を見分ける。 */
const MOVE_MESSAGE = 'realign';

/** 在れば、マージ・cherry-pick・revert の途中。ツリーが HEAD と同じだと、git status には何も出ない。 */
export const PENDING_HEADS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

/**
 * git は受けるが、新しいブランチには使わせない名前。どれも、出す push のコマンドが、作ったブランチを出さない。
 * main は main への直接の push に、先頭の + は force の指定に、tag は「tag <名前>」の省略形になる。
 */
const UNUSABLE_NAME = /^(?:main$|tag$|HEAD$|\+)/;

/**
 * 短い名前で書いたときに、git が当てる参照。どれかがもう在ると、出す push や戻し方のコマンドが、作ったブランチを指さない。
 * heads/main のような名前は、main が在るときだけ別の物に当たるので、先頭の語ではなく、在るかどうかで見る。
 *
 * @param {string} name @param {string} remote
 */
const namesakes = (name, remote) => [name, `refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`,
  `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`, `refs/remotes/${remote}/${name}`];

/** 取り込んでいないコミットを、並べて見せる数の上限。 */
const SHOWN = 10;

const USAGE = [
  '使い方: node scripts/realign.mjs [--apply] [--remote <名前>] [--new-branch <名前>] [--keep <並び> | --squash (-m <題> | -F <ファイル>)]',
  '        node scripts/realign.mjs --merge [--apply] [--remote <名前>] [--merged-head <sha>] [-m <題> | -F <ファイル>]',
  '  --apply       付け替える（付けなければ、何をするかを言うだけ）',
  '  --remote      比べる相手（既定は origin。fetch はしない）',
  '  --new-branch  今のブランチは動かさずに、新しい名前のブランチを作って切り替える（push に force が要らない）',
  '  --keep        載せ直すコミット。A..B か、sha をカンマで並べた形（載せる順）',
  '  --squash      HEAD のツリーを 1 本のコミットにまとめる（main を取り込み済みのとき）',
  '  --merge       載せ直さずに、main を取り込むマージコミットを 1 つ置く（履歴を書き換えないので、push は普通の push で済む）',
  '  --merged-head いちばん後にマージした PR の先頭のコミット（--merge のとき。main とツリーが同じなら要らない）',
].join('\n');

/** 前に `nextBranchName` が足した時刻。次の名前を作るときに外す（名前が伸び続けないように）。 */
const STAMP = /-\d{10,}$/;

/**
 * `--new-branch` に渡す名前の案。元の名前を頭に残すので、どのブランチの続きかが名前で分かる。
 * 先頭の + は、使えない名前になるので外す。続く / や - や . も、先頭に来ると git が受けないので一緒に外す。
 *
 * @param {string} branch 今のブランチ
 * @param {Date} now 時刻は渡してもらう
 */
export function nextBranchName(branch, now) {
  return `${branch.replace(STAMP, '').replace(/^\+[+/.-]*/, '') || 'work'}-${Math.floor(now.getTime() / 1000)}`;
}

/** 何も変えずに止まる合図。`reason` は処理の分岐に使う符丁、`message` は人に見せる文。 */
export class Stop extends Error {
  /** @param {string} reason @param {string} message */
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

/**
 * 引数を読む。読めなければ Stop を投げる。
 *
 * @param {readonly string[]} argv
 * @returns {{ apply: boolean, remote: string, newBranch?: string, keep?: string, squash: boolean, merge: boolean, mergedHead?: string, title?: string, file?: string, help: boolean }}
 */
export function parseArgs(argv) {
  const opts = { apply: false, remote: 'origin', squash: false, merge: false, help: false };
  const values = { '--remote': 'remote', '--new-branch': 'newBranch', '--keep': 'keep', '--merged-head': 'mergedHead', '-m': 'title', '-F': 'file' };
  const bad = (why) => new Stop('usage', `${why}\n${USAGE}`);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--squash') opts.squash = true;
    else if (arg === '--merge') opts.merge = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (Object.hasOwn(values, arg)) {
      const value = argv[++i];
      if (!value || (arg !== '-m' && value.startsWith('-'))) throw bad(`${arg} に値がありません。`);
      opts[values[arg]] = value;
    } else throw bad(`${arg} は知らない引数です。`);
  }
  if (opts.squash && opts.keep) throw bad('--keep と --squash は一緒に使えません。');
  if (opts.merge && (opts.squash || opts.keep || opts.newBranch)) throw bad('--merge は、--keep・--squash・--new-branch と一緒に使えません。');
  if (opts.mergedHead && !opts.merge) throw bad('--merged-head は --merge と一緒に使います。');
  if (!opts.squash && !opts.merge && (opts.title || opts.file)) throw bad('-m と -F は、--squash か --merge と一緒に使います。');
  if (opts.title && opts.file) throw bad('-m と -F はどちらか一つにしてください。');
  return opts;
}

/**
 * 載せ直す並びを自動で決める。
 *
 * @param {readonly { sha: string, tree: string, parents: readonly string[] }[]} chain
 *   HEAD から first-parent で辿った並び（新しい順、HEAD を含む）
 * @param {{ sha: string, tree: string }} main
 * @returns {{ picks: string[] } | { reason: 'no-boundary' | 'merge-between' }} picks は古い順
 */
export function autoPicks(chain, main) {
  const at = chain.findIndex((c) => c.sha === main.sha || c.tree === main.tree);
  if (at < 0) return { reason: 'no-boundary' };
  const above = chain.slice(0, at);
  if (above.some((c) => c.parents.length > 1)) return { reason: 'merge-between' };
  return { picks: above.map((c) => c.sha).reverse() };
}

/**
 * 何をするかを決める。git は呼ばない。
 *
 * @param {{
 *   dirty: readonly string[],
 *   inProgress: boolean,
 *   branch: string | undefined,
 *   head: { sha: string, tree: string },
 *   main: { sha: string, tree: string } | undefined,
 *   chain: readonly { sha: string, tree: string, parents: readonly string[] }[],
 *   mainIsAncestor: boolean,
 *   keep?: readonly { sha: string, parents: readonly string[] }[],
 *   squash: boolean,
 *   hasTitle: boolean,
 *   merge?: boolean,
 *   fresh?: { name: string, valid: boolean, exists: boolean },
 * }} state
 *   dirty   追跡されているファイルと index の変更（git status --porcelain の行）
 *   inProgress  マージ・cherry-pick・revert の途中か
 *   branch  HEAD が指すブランチ。detached なら undefined
 *   keep    --keep で渡された並び（載せる順）。渡されていなければ undefined
 *   fresh   --new-branch で渡された名前。valid は git がブランチの名前として受けるか、exists は同じ短い名前で当たる参照（namesakes）がもう在るか
 *   merge   載せ直さずに、main を取り込むマージコミットを置くか（--merge）
 * @returns {{ action: 'stop', reason: string } | { action: 'aligned' } | { action: 'relink' } | { action: 'joined' } | { action: 'join' }
 *   | { action: 'replay', picks: string[] } | { action: 'squash' }}
 */
export function decide(state) {
  const { dirty, inProgress, branch, head, main, chain, mainIsAncestor, keep, squash, hasTitle, fresh, merge } = state;
  const stop = (reason) => ({ action: 'stop', reason });
  // 途中の変更は dirty にも出る。「先にコミット」とだけ言うと取りやめる道が見えないので、こちらを先に見る
  if (inProgress) return stop('in-progress');
  if (dirty.length > 0) return stop('dirty');
  if (!branch) return stop('detached');
  if (branch === 'main') return stop('on-main');
  if (!main) return stop('no-main');
  if (fresh) {
    if (!fresh.valid || UNUSABLE_NAME.test(fresh.name)) return stop('new-invalid');
    if (fresh.name === branch) return stop('new-same');
    if (fresh.exists) return stop('new-exists');
  }
  if (merge) return { action: mainIsAncestor ? 'joined' : 'join' };
  if (head.sha === main.sha) return { action: 'aligned' };
  if (head.tree === main.tree) return { action: 'relink' };
  if (squash) {
    if (!mainIsAncestor) return stop('not-merged');
    return hasTitle ? { action: 'squash' } : stop('no-title');
  }
  if (keep) {
    if (keep.length === 0) return stop('keep-empty');
    // マージと、親の無いコミットは、親との差を一つに決められない
    if (keep.some((c) => c.parents.length !== 1)) return stop('keep-merge');
    return { action: 'replay', picks: keep.map((c) => c.sha) };
  }
  const auto = autoPicks(chain, main);
  return 'reason' in auto ? stop(auto.reason) : { action: 'replay', picks: auto.picks };
}

/**
 * 付け替える前にこのブランチが指していたコミットを、reflog から拾う。
 *
 * 付け替えたまま push していなければ、リモートに在るのは付け替える前のコミットで、今の HEAD からは辿れない。
 * それを「取り込んでいないコミット」と取り違えないために使う。refs/realign/backup はどのブランチの物かが分からず、
 * 別のブランチの物を混ぜると、このブランチに取り込んでいないコミットを見逃すので、使わない。
 *
 * @param {readonly { sha: string, message: string }[]} reflog 新しい順
 * @returns {string[]}
 */
export function realignedFrom(reflog) {
  return reflog.slice(1).filter((_, i) => reflog[i].message === MOVE_MESSAGE).map((entry) => entry.sha);
}

/** 止まった理由を、人に見せる文にする。 */
export function stopMessage(reason, { remote = 'origin', dirty = [], branch = '', unmerged = [], fresh = '', mergedHead = '', commit = '' } = {}) {
  const choose = '--keep で並びを渡すか、--squash を使ってください。';
  const theirs = quoted(`${remote}/${branch}`);
  // 普通の git merge は、手元の打ち消しを衝突もせずに消すことが在る。コミットする前に、消える物を見てもらう
  const mergeByHand = `git merge --no-ff --no-commit ${quoted(`${remote}/main`)} で取り込み、コミットする前に git diff HEAD を読んでください。`;
  const undoByHand = '手元の打ち消しは、衝突もせずに消えることが在ります。消えていたら、手で入れ直してから git commit --no-edit にします（やめるなら git merge --abort）。';
  const byHand = [`渡した物がその先頭なら、${mergeByHand}`, undoByHand];
  const lost = fresh
    ? `${fresh} には入らず、だれも見なくなる元のブランチに取り残されます。`
    : 'このまま付け替えて push すると、リモートから消えます。';
  const table = {
    'new-invalid': `${fresh} は、新しいブランチの名前に使えません（main・tag・HEAD、先頭が + の名前、git が受けない名前は使えません）。`,
    'new-same': `${fresh} は今のブランチです。--new-branch には、別の名前を渡してください。`,
    'new-exists': `${fresh} という名前で当たるブランチかタグなどが、手元か ${remote} にもう在ります。まだ使っていない名前を渡してください。`,
    'remote-ahead': [
      `${remote}/${branch} に、手元の ${branch} に取り込んでいないコミットが ${unmerged.length} 本在ります。${lost}`,
      ...unmerged.slice(0, SHOWN).map((l) => `  ${l}`),
      ...(unmerged.length > SHOWN ? [`  ほか ${unmerged.length - SHOWN} 本`] : []),
      `先に git merge ${theirs} で取り込んでから、やり直してください（マージが間に入るので、--keep か --squash が要ります）。`,
      `自分が書き直す前のコミットで、中身が要らないと確かめたときだけ、git merge -s ours ${theirs} にします。`,
    ].join('\n'),
    'remote-apart': [
      `${remote}/${branch} に、手元の ${branch} に取り込んでいないコミットが ${unmerged.length} 本在り、書き換えない push は断られます。`,
      ...unmerged.slice(0, SHOWN).map((l) => `  ${l}`),
      ...(unmerged.length > SHOWN ? [`  ほか ${unmerged.length - SHOWN} 本`] : []),
      `要る物なら、先に git merge ${theirs} で取り込んでから、やり直してください。`,
      `載せ直す前の自分のコミットなどで、中身が要らないと確かめたときだけ、git merge -s ours ${theirs} にします（ファイルは変わらず、履歴だけが繋がります）。`,
    ].join('\n'),
    'needs-merged-head': [
      'マージ済みの PR の先頭が要ります（--merged-head <sha>）。',
      'npm run pr-flow -- --no-rewrite が、GitHub の記録から先頭を入れたコマンドを言います（マージした PR の画面に出る、最後のコミットです）。',
      `前に取り込んだあとで新しくマージした PR が無いなら、普通の git merge ${quoted(`${remote}/main`)} で足ります。`,
    ].join('\n'),
    'merged-head-unreadable': `--merged-head の ${mergedHead} をコミットとして読めません。`,
    'merged-head-apart': `--merged-head の ${mergedHead} は、今のブランチの履歴に在りません。`,
    'merged-head-unmerged': [
      `${mergedHead} の中身は、まだ取り込んでいない main のコミットのどれにも入っていません（マージしていないか、もう取り込み済みです）。`,
      `マージした PR の先頭のコミットかを見てください。${remote}/main が古ければ git fetch ${quoted(remote)} main のあとに、やり直してください。`,
      ...byHand,
    ].join('\n'),
    'merged-head-undone': [
      `${mergedHead} より前の ${commit} は main に入っていますが、そのあと ${mergedHead} までの変更は入っていません。このまま基にすると、その変更が消えます。`,
      'いちばん後にマージした PR の先頭のコミットを渡してください（PR の画面に出る、最後のコミットです）。',
      ...byHand,
    ].join('\n'),
    'merged-head-early': [
      `${mergedHead} よりあとの ${commit} も main に入っていて、どちらを基にするかで結果が変わります。`,
      '古い物を基にすると、そのあとの打ち消しが、衝突もせずに消えます。いちばん後にマージした PR の先頭のコミットを渡してください。',
      ...byHand,
    ].join('\n'),
    'merged-head-behind': [
      `${mergedHead} よりあとに ${remote}/main を取り込んでいて、そこで入った main の変更と合わせると、どれを残すかを決められません。`,
      ...byHand,
    ].join('\n'),
    'merged-head-aside': [
      `${mergedHead} とは別のブランチから手元に取り込んだ ${commit} も main に入っていて、${mergedHead} だけを基にすると、結果が変わります。`,
      'そのブランチの変更を手元で打ち消していると、打ち消しが、衝突もせずに消えます（別々の PR でマージしたブランチを、どちらも手元に取り込んである形です）。',
      `打ち消した方のブランチの先頭を --merged-head に渡して、止まらなければ、打ち消しは残ります。止まるなら、${mergeByHand}`,
      undoByHand,
    ].join('\n'),
    'in-progress': 'マージ・cherry-pick・revert のどれかの途中です。終えるか、取りやめて（git merge --abort など）から、やり直してください。',
    dirty: `コミットしていない変更が在ります。先にコミットしてください。\n${dirty.map((l) => `  ${l}`).join('\n')}`,
    detached: 'HEAD がブランチを指していません。付け替えるブランチに切り替えてください。',
    'on-main': '今のブランチが main です。作業ブランチに切り替えてください。',
    'no-main': `${remote}/main が手元に在りません。git fetch ${remote} main で取ってきてください。`,
    'not-merged': `${remote}/main をまだ取り込んでいないので、--squash では main の変更を巻き戻してしまいます。先に ${remote}/main をマージしてください。`,
    'no-title': '--squash には、-m <題> か -F <ファイル> が要ります。',
    'keep-empty': '--keep の並びに、載せ直すコミットが在りません。',
    'keep-merge': '--keep の並びに、マージコミットか、親の無いコミットが在ります。普通のコミットだけを渡してください。',
    'no-boundary': `${remote}/main と同じツリーのコミットが、HEAD から ${WALK_LIMIT} コミットの中に見つかりません。${choose}`,
    'merge-between': `まだ main に入っていないコミットの間に、マージコミットが在ります。${choose}`,
  };
  return table[reason];
}

/** `git version` の出力が、要る版を満たしているか。読めなければ満たしていない側に倒す。 */
export function gitIsEnough(text) {
  const m = text.match(/(\d+)\.(\d+)/);
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > NEEDS_GIT[0] || (major === NEEDS_GIT[0] && minor >= NEEDS_GIT[1]);
}

/** 元の先頭を残す参照の名前。時刻は渡してもらう。 */
export function backupRef(now, sha) {
  const [day, time] = now.toISOString().split('T');
  return `refs/realign/backup/${day.replaceAll('-', '')}-${time.slice(0, 8).replaceAll(':', '')}-${sha.slice(0, 7)}`;
}

/** シェルに貼っても崩れない形にする。ブランチの名前には `;` や `$` も使える。 */
function quoted(word) {
  return /^[\w./:=-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** 貼れる push のコマンド。remoteSha は手元の refs/remotes/<remote>/<ブランチ>（無ければ undefined）。 */
export function pushCommand({ remote, branch, remoteSha }) {
  return remoteSha
    ? `git push ${quoted(`--force-with-lease=${branch}:${remoteSha}`)} ${quoted(remote)} ${quoted(branch)}`
    : `git push -u ${quoted(remote)} ${quoted(branch)}`;
}

/** エポック秒を、日本時間の「2026-12-22 09:05 JST」にする。 */
export function jst(seconds) {
  return `${new Date((seconds + 9 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ')} JST`;
}

/**
 * 付け替えの結果（または予定）を、人が読む行にする。
 *
 * `fresh` が在れば、新しい名前のブランチを作って切り替える形（元のブランチは動かさない）。
 * `spent` は、リモートにだけ在るが、中身は済んでいるコミットの数。
 * `hint` は、同じ名前のまま付け替えると push に force が要るときに添える、新しい名前の案。
 */
export function report({ apply, remote, branch, fresh, hint, oldSha, newSha, main, count, dropped, squash, backup, remoteSha, spent = 0 }) {
  const short = (sha) => sha.slice(0, 7);
  const still = newSha === oldSha;
  // 載せ直したコミットの sha は committer の時刻で変わる。付け替えていないうちは、後で違う値になるものを言わない
  const to = apply || newSha === main.sha ? short(newSha) : `${remote}/main の上の新しいコミット（sha は付け替えたときに決まります）`;
  const works = squash ? '1 本にまとめたコミットを載せ' : `${count} コミットを載せ、${dropped} コミットを落とし`;
  const done = apply ? 'ました' : 'ます';
  const commits = count + dropped === 0
    ? `載せるコミットは在りません（中身は全部 ${remote}/main に入っています）`
    : still
      ? `${count} コミットは、もう ${remote}/main の上に在ります（作り直しません）`
      : `${remote}/main の上に ${works}${done}${dropped > 0 ? '（落とすのは、もう main に入っている変更です）' : ''}`;
  const title = fresh === undefined
    ? [`${branch} を付け替えました。`, `${branch} は、こうなります（まだ何も変えていません）。`]
    : [`${fresh} を作って、切り替えました。`, `${fresh} を作って、切り替えます（まだ何も変えていません）。`];
  const old = fresh === undefined
    ? [`  元の先頭のスナップショット: ${backup}`, `  戻し方: git reset --hard ${backup}`]
    : [`  元のブランチ: ${branch} は、手元もリモートも動かしません（先頭は ${short(oldSha)} のまま）`, `  戻し方: git switch ${quoted(branch)}`];
  return [
    apply ? title[0] : title[1],
    `  先頭: ${still ? `${short(oldSha)}（今の先頭のまま）` : `${short(oldSha)} → ${to}`}`,
    `  コミット: ${commits}`,
    `  比べた ${remote}/main: ${short(main.sha)}（${jst(main.time)} のコミット。古ければ git fetch ${remote} main のあとにやり直してください）`,
    '  ツリー: 元の先頭と同じです（ファイルの中身は変わりません）',
    ...(spent > 0 ? [`  ${remote}/${branch}: リモートにだけ在るコミットが ${spent} 本在りますが、中身は手元か ${remote}/main に全部在ります`] : []),
    ...old,
    `  push: ${pushCommand({ remote, branch: fresh ?? branch, remoteSha: fresh === undefined ? remoteSha : undefined })}`,
    ...(hint ? [`  force push を断られる所では: --new-branch ${quoted(hint)} を足すと、新しい名前のブランチに載せて、普通の push で出せます`] : []),
    ...(apply ? [] : ['変えるには --apply を付けてください。']),
  ];
}

/** `--merge` のコミットの題。-m か -F で渡されなければ、これにする。 @param {string} remote */
export const mergeTitle = (remote) => `MERGE: squash マージのあとの ${remote}/main を取り込む（履歴は書き換えない）`;

// ---- ここから下は git を呼ぶ ----

/**
 * git を呼ぶ口を作る。落ちたら Stop を投げる。`ok` に入れた終了コードは、落ちたことにしない。
 *
 * @param {string} cwd
 */
export function gitIn(cwd) {
  return (args, { input, env, ok = [0] } = {}) => {
    const r = spawnSync('git', args, {
      cwd, input, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
    });
    if (r.error) throw new Stop('git-failed', `git を起こせませんでした: ${r.error.message}`);
    if (!ok.includes(r.status)) {
      // 先頭の `-c 名前=値` は、命令の名前ではない
      throw new Stop('git-failed', `git ${args[args[0] === '-c' ? 2 : 0]} が失敗しました:${r.stderr.toString('utf8').trim() || `終了コード ${r.status}`}`);
    }
    return { status: r.status, raw: r.stdout, text: r.stdout.toString('utf8').trim() };
  };
}

/** @typedef {ReturnType<typeof gitIn>} Git */

/** 参照の指すコミット。無ければ undefined。 @param {Git} git @param {string} rev */
export function commitOf(git, rev) {
  return git(['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`], { ok: [0, 1, 128] }).text || undefined;
}

/** rev-list でコミットの sha・ツリー・親を読む。git log は利用者の設定で形が変わるので使わない。 */
export function readCommits(git, args) {
  return git(['rev-list', '--format=%H %T %P', ...args]).text.split('\n')
    .filter((l) => l && !l.startsWith('commit '))
    .map((l) => {
      const [sha, tree, ...parents] = l.trim().split(' ');
      return { sha, tree, parents };
    });
}

/** 追跡されているファイルと index の変更。`--no-optional-locks` は、見るだけで index を書き直させないため。 */
export function dirtyLines(git) {
  return git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no']).raw.toString('utf8')
    .split('\n').filter(Boolean);
}

/** マージ・cherry-pick・revert の途中か。同じ名前のブランチやタグと取り違えないように、.git の中のファイルを見る。 */
export function isInProgress(git, cwd) {
  return PENDING_HEADS.some((name) => existsSync(resolve(cwd, git(['rev-parse', '--git-path', name]).text)));
}

/** --keep の値を、載せる順のコミットにする。 */
function readKeep(git, value) {
  const unreadable = (rev) => new Stop('keep-unreadable', `--keep の ${rev} をコミットとして読めません。`);
  if (value.includes('...')) throw unreadable(value);
  if (value.includes('..')) {
    const [from, to] = value.split('..').map((r) => commitOf(git, r || 'HEAD'));
    if (!from || !to) throw unreadable(value);
    return readCommits(git, ['--reverse', '--topo-order', '--no-merges', `${from}..${to}`]);
  }
  return value.split(',').map((s) => s.trim()).filter(Boolean).map((rev) => {
    const sha = commitOf(git, rev);
    if (!sha) throw unreadable(rev);
    return readCommits(git, ['--no-walk', sha])[0];
  });
}

/**
 * このリポジトリが、コミットに署名を付ける設定（commit.gpgsign）か。
 *
 * `git commit` はこの設定を読むが、`git commit-tree` は読まない。読まずに作ると、署名を付ける設定の所で、
 * 署名の無いコミットが履歴に残る。値を真偽として読めなければ、`git commit` と同じく止まる。
 *
 * @param {Git} git
 */
export function signsCommits(git) {
  return git(['config', '--type=bool', '--get', 'commit.gpgsign'], { ok: [0, 1] }).text === 'true';
}

/**
 * ツリーからコミットを作る。メッセージは、渡されたバイトのまま入れる。
 *
 * 履歴に残すコミット（sign）には、commit.gpgsign が入っていれば署名を付ける。見せるだけの回と、
 * 比べるためだけに作る物には付けない（鍵を求める画面を、何も変えない回で出さない）。
 */
function commitTree(git, { tree, parents, message, env, sign = false }) {
  const signing = sign && signsCommits(git) ? ['-S'] : [];
  const args = ['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', ...signing, tree, ...parents.flatMap((p) => ['-p', p])];
  try {
    return git(args, { input: message, env }).text;
  } catch (e) {
    if (signing.length === 0 || !(e instanceof Stop)) throw e;
    throw new Stop('cannot-sign', [
      'コミットに署名を付けられませんでした（commit.gpgsign が入っています）。',
      'git commit で署名が付くかを確かめてから、もう一度打ってください。',
      `  git の出力: ${e.message}`,
    ].join('\n'));
  }
}

/** `git merge-tree --merge-base` が使えなければ止まる。 @param {Git} git @param {string} what */
function needGit(git, what) {
  const { text } = git(['version']);
  if (!gitIsEnough(text)) throw new Stop('old-git', `${what}には git ${NEEDS_GIT.join('.')} 以上が要ります（今は ${text}）。`);
}

/**
 * 基を決めて 3 者でマージする。衝突したら、ツリーの代わりに、そのファイルを返す。
 *
 * @param {Git} git @param {{ base: string, ours: string, theirs: string }} at
 * @returns {{ tree?: string, files?: string[] }}
 */
function tryMerge(git, { base, ours, theirs }) {
  const merged = git(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', `--merge-base=${base}`, ours, theirs],
    { ok: [0, 1] });
  const [tree, ...files] = merged.raw.toString('utf8').split('\0').filter(Boolean);
  return merged.status === 0 ? { tree } : { files };
}

/**
 * 基を決めて 3 者でマージしたツリー。衝突したら、`where` とファイルを言って止まる。
 *
 * @param {Git} git @param {{ base: string, ours: string, theirs: string, where: string }} at
 */
function mergeTrees(git, { base, ours, theirs, where }) {
  const { tree, files } = tryMerge(git, { base, ours, theirs });
  if (files) throw new Stop('conflict', `${where}衝突しました。\n${files.map((f) => `  ${f}`).join('\n')}`);
  return tree;
}

/** 元のコミットの author とメッセージを読む。 */
function readAuthorship(git, sha) {
  const raw = git(['cat-file', 'commit', sha]).raw;
  const gap = raw.indexOf('\n\n');
  const header = raw.subarray(0, gap < 0 ? raw.length : gap).toString('utf8');
  const author = header.match(/^author (.+) <(.*)> (\d+) ([+-]\d{4})$/m);
  // 引き継げない形（別の文字コード、名前の無い author）は、違うものを書くより止まる
  if (!author || /^encoding /m.test(header)) {
    throw new Stop('author-unreadable', `${sha.slice(0, 7)} の author かメッセージの文字コードを引き継げません。`);
  }
  return {
    message: gap < 0 ? Buffer.alloc(0) : raw.subarray(gap + 2),
    env: { GIT_AUTHOR_NAME: author[1], GIT_AUTHOR_EMAIL: author[2], GIT_AUTHOR_DATE: `@${author[3]} ${author[4]}` },
  };
}

/**
 * 並びを古い順に載せる。オブジェクトを作るだけで、参照は変えない。
 *
 * @param {Git} git
 * @param {readonly string[]} picks
 * @param {{ sha: string, tree: string }} main
 * @param {{ sign?: boolean }} [how] sign: 履歴に残す回（--apply）か
 */
function replay(git, picks, main, { sign = false } = {}) {
  needGit(git, '載せ直し');
  let onto = main;
  let count = 0;
  let dropped = 0;
  for (const sha of picks) {
    const [commit] = readCommits(git, ['--no-walk', sha]);
    const parent = commit.parents[0];
    if (parent === onto.sha) { // もう載せる先の上に在る。作り直すと sha だけが変わる
      onto = commit;
      count += 1;
      continue;
    }
    const tree = mergeTrees(git, { base: parent, ours: onto.sha, theirs: sha, where: `${sha.slice(0, 7)} を載せるところで` });
    if (tree === onto.tree) {
      dropped += 1;
      continue;
    }
    onto = { sha: commitTree(git, { tree, parents: [onto.sha], sign, ...readAuthorship(git, sha) }), tree };
    count += 1;
  }
  return { ...onto, count, dropped };
}

/** 参照をまとめて変える。どれか一つでも旧の値と違えば、全部が失敗する。 */
function updateRefs(git, commands) {
  git(['update-ref', '-m', MOVE_MESSAGE, '-z', '--stdin'], { input: commands.join('') });
}

/**
 * リモートのブランチに在って、手元のブランチに取り込んでいないコミット。main に入っている物は、push しても消えない。
 * `all` なら、付け替える前の自分のコミットも数える（書き換えない push は、それが残っていても断られる）。
 *
 * @param {Git} git
 * @param {{ branch: string, headSha: string, mainSha: string, remoteSha: string, all?: boolean }} at
 * @returns {string[]} 「短い sha と題」の行（新しい順）
 */
function unmergedOnRemote(git, { branch, headSha, mainSha, remoteSha, all = false }) {
  // 書式の行はタブで始める。git が挟む「commit <sha>」や署名の行と見分けるため
  const lines = (command, format, args) => git([command, `--format=%x09${format}`, ...args]).raw.toString('utf8').split('\n')
    .filter((l) => l.startsWith('\t')).map((l) => l.slice(1));
  // reflog のメッセージ（%gs）は、rev-list では空になる
  const reflog = all ? [] : lines('log', '%H %gs', ['--no-patch', '--walk-reflogs', `refs/heads/${branch}`, '--'])
    .map((l) => ({ sha: l.slice(0, l.indexOf(' ')), message: l.slice(l.indexOf(' ') + 1) }));
  return lines('rev-list', '%h %s', [remoteSha, '--not', headSha, mainSha, ...new Set(realignedFrom(reflog)), '--']);
}

/**
 * sha の中身が、into に全部在るか。into に取り込んでもツリーが変わらなければ、在る（`scripts/pr-flow.mjs` の contained と同じ見方）。
 * 衝突したときと、git が古くて訊けないときは、在るとは言わない。
 *
 * @param {Git} git @param {string} sha @param {{ sha: string, tree: string }} into
 */
function contained(git, sha, into) {
  try {
    return git(['merge-tree', '--write-tree', into.sha, sha]).text === into.tree;
  } catch {
    return false;
  }
}

/** ブランチを付け替える。作業のツリーと合わなくなっていたら、戻して止まる。 */
function move(git, { branch, oldSha, newSha, backup }) {
  const ref = `refs/heads/${branch}`;
  updateRefs(git, [`create ${backup}\0${oldSha}\0`, `update ${ref}\0${newSha}\0${oldSha}\0`]);
  let left;
  try {
    left = dirtyLines(git);
  } catch (e) { // 確かめられなかったものを、付け替えられたことにしない
    left = [String(e.message)];
  }
  if (left.length === 0) return;
  try {
    updateRefs(git, [`update ${ref}\0${oldSha}\0${newSha}\0`, `delete ${backup}\0${oldSha}\0`]);
  } catch (e) {
    throw new Stop(RESTORE_FAILED, `付け替えたあとに変更が見つかり、元の先頭にも戻せませんでした: ${e.message}\n  元の先頭: ${backup}`);
  }
  throw new Stop('moved-dirty', `付け替えている間に変更が入ったので、元の先頭に戻しました。\n${left.map((l) => `  ${l}`).join('\n')}`);
}

/**
 * 新しい名前のブランチを作って、HEAD をそこへ向ける。元のブランチは動かさない。
 * HEAD を向け替えられなければ、作ったブランチを消して止まる（HEAD は元のブランチのまま）。
 * 作業のツリーと合わなくなっていたら、HEAD を元のブランチに戻し、作ったブランチを消して止まる。
 */
function branchOff(git, { branch, fresh, newSha }) {
  const ref = `refs/heads/${fresh}`;
  const head = (to) => git(['symbolic-ref', '-m', MOVE_MESSAGE, 'HEAD', to]);
  const removeRef = () => updateRefs(git, [`delete ${ref}\0${newSha}\0`]);
  updateRefs(git, [`create ${ref}\0${newSha}\0`]);
  try {
    head(ref);
  } catch (e) {
    try {
      removeRef();
    } catch (e2) {
      throw new Stop(RESTORE_FAILED, `HEAD を ${fresh} に向けられず、作ったブランチも消せませんでした: ${e.message}\n${e2.message}\n  残ったブランチ: ${fresh}`);
    }
    throw new Stop('git-failed', `HEAD を ${fresh} に向けられませんでした: ${e.message}`);
  }
  let left;
  try {
    left = dirtyLines(git);
  } catch (e) { // 確かめられなかったものを、切り替えられたことにしない
    left = [String(e.message)];
  }
  if (left.length === 0) return;
  try {
    head(`refs/heads/${branch}`);
    removeRef();
  } catch (e) {
    throw new Stop(RESTORE_FAILED, `切り替えたあとに変更が見つかり、元の形にも戻せませんでした: ${e.message}\n  元のブランチ: ${branch}\n  作ったブランチ: ${fresh}`);
  }
  throw new Stop('moved-dirty', `切り替えている間に変更が入ったので、元のブランチに戻しました。\n${left.map((l) => `  ${l}`).join('\n')}`);
}

/** sha が ref の履歴に在るか。 @param {Git} git @param {string} sha @param {string} ref */
const isAncestor = (git, sha, ref) => git(['merge-base', '--is-ancestor', sha, ref], { ok: [0, 1] }).status === 0;

/** 見せる行にする。「短い sha と題」。 @param {Git} git @param {string} sha */
const titleOf = (git, sha) => git(['show', '-s', '--no-show-signature', '--format=%h %s', sha]).text;

/**
 * 何組ものマージの結果のツリーを、git を 1 回だけ起こして訊く（1 組ずつ起こすと、数百のコミットで十数秒かかる）。
 *
 * @param {Git} git
 * @param {readonly { base?: string, ours: string, theirs: string }[]} pairs base が無ければ、基は git が決める
 * @returns {(string | undefined)[]} 渡した順。衝突した組は undefined
 */
function mergedTrees(git, pairs) {
  if (pairs.length === 0) return [];
  const input = pairs.map(({ base, ours, theirs }) => `${base ? `${base} -- ` : ''}${ours} ${theirs}\n`).join('');
  const { text } = git(['merge-tree', '--write-tree', '--stdin', '--name-only', '--no-messages'], { input });
  // 1 組は「1（衝突なら 0）・ツリー・衝突したファイル…・空」の並び。どれも NUL で終わる
  const fields = text.split('\0');
  let at = 0;
  return pairs.map(() => {
    const [clean, tree] = [fields[at], fields[at + 1]];
    for (at += 2; fields[at]; at++);
    at += 1;
    if (!tree || (clean !== '0' && clean !== '1')) throw new Stop('git-failed', 'git merge-tree の出力を読めません。');
    return clean === '1' ? tree : undefined;
  });
}

/**
 * 手元のコミットと main のコミットの組について、マージの結果を訊く回数を減らすための鍵を返す関数を作る。
 * 分かれた所からそのコミットが変えたファイルの中に、main の側が触っていない物が在れば、載せるとツリーが変わるので、
 * 入っていない。このときは undefined を返す。そのファイルの main の側の中身が同じ組どうしは、入っているかも同じなので、同じ鍵になる。
 * 分かれた所が main の並びの上で決められない組と、main の側が消した（名前を変えた）ファイルの在る組は、1 つずつ別の鍵になる。
 *
 * @param {Git} git @param {{ head: string, main: string, commits: readonly string[], landed: readonly { sha: string, tree: string }[] }} at
 * @returns {(commit: string, at: number) => string | undefined}
 */
function mergeKeys(git, { head, main, commits, landed }) {
  const line = readCommits(git, ['--first-parent', main]);
  const place = new Map(line.map((c, i) => [c.sha, i]));
  /** 手元のコミットと、それが含むいちばん新しい main の番号（line の中。決められなければ undefined） */
  const forks = new Map();
  const trees = new Map();
  for (const { sha, tree, parents } of readCommits(git, ['--topo-order', '--reverse', head, '--not', main])) {
    const at = parents.map((p) => (forks.has(p) ? forks.get(p) : place.get(p)));
    forks.set(sha, at.length > 0 && at.every((n) => n !== undefined) ? Math.min(...at) : undefined);
    trees.set(sha, tree);
  }
  const known = commits.filter((commit) => forks.get(commit) !== undefined);
  const baseTree = (commit) => line[forks.get(commit)].tree;
  const pairs = new Set(known.flatMap((commit) => [trees.get(commit), ...landed.map((c) => c.tree)].map((tree) => `${baseTree(commit)} ${tree}`)));
  /** 2 つのツリーの間で変わったファイルと、その変わったあとの中身。違いが無い組は、git が何も出さない @type {Map<string, Map<string, string>>} */
  const changed = new Map([...pairs].map((pair) => [pair, new Map()]));
  let files = new Map();
  for (const l of git(['diff-tree', '--stdin', '-r', '--raw', '--no-renames'], { input: [...pairs].map((pair) => `${pair}\n`).join('') }).text.split('\n')) {
    if (l.startsWith(':')) files.set(l.slice(l.indexOf('\t') + 1), l.slice(l.indexOf(' ') + 1, l.indexOf('\t')));
    else files = changed.get(l) ?? files;
  }
  return (commit, at) => {
    const alone = `${commit} ${at}`;
    if (forks.get(commit) === undefined) return alone;
    const there = changed.get(`${baseTree(commit)} ${landed[at].tree}`);
    const sides = [...changed.get(`${baseTree(commit)} ${trees.get(commit)}`).keys()].map((file) => there.get(file));
    if (sides.includes(undefined)) return undefined;
    return sides.some((side) => side.endsWith(' D')) ? alone : [commit, ...sides].join('\n');
  };
}

/**
 * from より後ろで main を取り込んだマージ（古い順）。`mine` は手元の側の親で、mine からそのマージまでが、main から入った変更。
 *
 * @param {Git} git @param {{ from: string, to: string, main: string }} at
 * @returns {{ sha: string, mine: string, theirs: string }[]}
 */
function joinsOf(git, { from, to, main }) {
  const own = new Set(git(['rev-list', to, '--not', main]).text.split('\n'));
  return readCommits(git, ['--merges', '--topo-order', '--reverse', `${from}..${to}`, '--not', main])
    .filter(({ parents }) => parents.length === 2 && parents.filter((p) => own.has(p)).length === 1)
    .map(({ sha, parents }) => ({ sha, mine: parents.find((p) => own.has(p)), theirs: parents.find((p) => !own.has(p)) }));
}

/** マージに、どちらの親とも違う中身（手で直した所）が在るか。在ると、main から入った変更だけを取り出せない。 */
const editedByHand = (git, merge) => git(['diff-tree', '--cc', '--no-commit-id', '--no-ext-diff', merge]).raw.length > 0;

/**
 * commit に、base から theirs までの変更を載せたコミット（どこからも指されない）。衝突したら undefined。
 *
 * @param {Git} git @param {string} commit @param {string} base @param {string} theirs
 */
function applied(git, commit, base, theirs) {
  const { tree } = tryMerge(git, { base, ours: commit, theirs });
  return tree && commitTree(git, { tree, parents: [commit], message: '' });
}

/**
 * base から sha までの変更のうち、間で main から入った物を除いた形の sha を返す関数を作る。
 * 間に main の取り込みが無いか、手で直した所やぶつかる所が在って除けなければ、undefined を返す。
 *
 * @param {Git} git @param {{ sha: string, main: string }} at
 * @returns {(base: string) => string | undefined}
 */
function withoutMain(git, { sha, main }) {
  const joins = joinsOf(git, { from: main, to: sha, main }).reverse();
  const holds = joins.map((join) => new Set([join.sha, ...git(['rev-list', '--ancestry-path', `${join.sha}..${sha}`]).text.split('\n')]));
  /** 新しい方から n 個の取り込みを除いた形。0 番は、そのまま @type {(string | undefined)[]} */
  const stripped = [sha];
  return (base) => {
    const at = holds.findIndex((after) => after.has(base));
    const n = at < 0 ? joins.length : at;
    // 並んで伸びたブランチなどで、除く取り込みが新しい方から続いていなければ、除かない
    if (n === 0 || (at >= 0 && holds.slice(at).some((after) => !after.has(base)))) return undefined;
    while (stripped.length <= n) {
      const [last, join] = [stripped.at(-1), joins[stripped.length - 1]];
      stripped.push(last && !editedByHand(git, join.sha) ? applied(git, last, join.sha, join.mine) : undefined);
    }
    return stripped[n];
  };
}

/**
 * sha に、head までの間に main から入った変更を合わせた物。合わせられなければ undefined。
 *
 * @param {Git} git @param {{ sha: string, head: string, main: string, joined: string, fork: string }} at
 *   joined は head が最後に取り込んだ main、fork は sha と main が分かれた所
 */
function withMain(git, { sha, head, main, joined, fork }) {
  const joins = joinsOf(git, { from: sha, to: head, main });
  // main から入った変更は、マージの前後の差で読む（取り込んだ main の打ち消しで、手元の変更が消えた所も、これで分かる）。
  // main を直に取り込んでいなければ（新しい main から伸びたブランチを取り込んだ、など）、main の中身から読む
  if (!joins.some((join) => join.theirs === joined)) return applied(git, sha, fork, joined);
  return joins.reduce((/** @type {string | undefined} */ at, join) => (at && !editedByHand(git, join.sha) ? applied(git, at, join.mine, join.sha) : undefined), sha);
}

/**
 * head から辿れる、main にも sha にも無いコミットのうち、中身を手元に取り込んである物。
 *
 * マージのツリーが、第一の親のツリーと同じなら、そのマージは、ほかの親の側の変更を足していない（`git merge -s ours` で、
 * 載せ直す前の古いコミットに履歴だけを繋いだ形）。第一の親の側だけを辿り、ほかの親の側は数えない。
 * 第一の親でない親と同じツリーのとき（手元の変更を全部打ち消したあとに、ブランチを取り込んだ形）は、どの親の側も辿る。
 * 第一の親の側には、手元の打ち消しが在る。
 *
 * @param {Git} git @param {{ head: string, main: string, sha: string }} at
 * @returns {string[]}
 */
function takenIn(git, { head, main, sha }) {
  const commits = readCommits(git, [head, '--not', main, sha]);
  const inside = new Map(commits.map((commit) => [commit.sha, commit]));
  const outside = [...new Set(commits.flatMap((commit) => commit.parents).filter((parent) => !inside.has(parent)))];
  const trees = new Map([...commits, ...(outside.length > 0 ? readCommits(git, ['--no-walk', ...outside]) : [])].map((commit) => [commit.sha, commit.tree]));
  /** @type {Set<string>} */
  const taken = new Set();
  const todo = [head];
  while (todo.length > 0) {
    const at = inside.get(todo.pop());
    if (!at || taken.has(at.sha)) continue;
    taken.add(at.sha);
    const joinedOnly = at.parents.length > 1 && trees.get(at.parents[0]) === at.tree;
    todo.push(...(joinedOnly ? [at.parents[0]] : at.parents));
  }
  return [...taken];
}

/**
 * 渡された先頭が、いちばん後にマージした PR の先頭として使えるかを確かめて、その sha を返す。使えなければ止まる。
 *
 * 入っていないコミットを基にすると、その変更は「main が消した」と読まれ、衝突もせずに消える。古いコミットを基にすると、
 * そのあとの打ち消しが「何も変えていない」と読まれ、同じように消える。先頭は自分では探さない。打ち消しが在ると、
 * 同じツリーのコミットが履歴に何本も出来て、ツリーからは決められない。
 *
 * まだ取り込んでいない main のコミット S に取り込んでもツリーが変わらないコミットを、「S の時点で入っている」と数える。
 * 後の main で打ち消されていても、入った時点が在ればよい。
 *
 * @param {Git} git @param {{ given: string, head: string, main: string, remote: string }} at
 * @returns {string}
 */
function checkMergedHead(git, { given, head, main, remote }) {
  const stop = (reason, commit) => new Stop(reason, stopMessage(reason, { remote, mergedHead: given, commit: commit && titleOf(git, commit) }));
  const sha = commitOf(git, given);
  if (!sha) throw stop('merged-head-unreadable');
  if (!isAncestor(git, sha, head)) throw stop('merged-head-apart');

  const shas = (args) => git(['rev-list', ...args]).text.split('\n').filter(Boolean);
  const baseOf = (a, b) => git(['merge-base', a, b], { ok: [0, 1] }).text.split('\n')[0];
  const [joined, fork] = [baseOf(head, main), baseOf(sha, main)];
  if (!joined || !fork) throw stop('merged-head-unmerged');
  // 0 番は、前に取り込んだ所の main。1 番から後ろが、まだ取り込んでいない main のコミット（古い順）
  const landed = [...readCommits(git, ['--no-walk', joined]), ...readCommits(git, ['--first-parent', '--reverse', main, '--not', head])];
  const every = landed.map((_, at) => at);
  // 第二の親の側も見る（マージした PR の先頭が、そちらに在ることが在る）。後ろは、渡された物から伸びた物だけにする
  // （-s ours で繋いだ、載せ直す前の古いコミットを、後から入った物と取り違えない）
  const after = [...new Set([['--first-parent'], ['--ancestry-path']].flatMap((way) => shas([...way, `${sha}..${head}`, '--not', main])))];
  const before = shas([`${sha}^@`, '--not', main]);
  // 渡された物の前にも後ろにも無い、手元のコミット（渡された物とは別のブランチから取り込んだ物）
  const later = new Set(after);
  const aside = takenIn(git, { head, main, sha }).filter((commit) => !later.has(commit));
  const since = new Set(shas(['--ancestry-path', `${fork}..${sha}`]));

  /** 組の main のコミット（at 番）に載せても、ツリーが変わらないか。base が在れば、base から commit までの変更だけを載せる */
  const inside = (pairs) => mergedTrees(git, pairs.map(({ base, at, commit }) => ({ base, ours: landed[at].sha, theirs: commit })))
    .map((tree, i) => tree === landed[pairs[i].at].tree);
  const all = [sha, ...after, ...before, ...aside];
  const keyOf = mergeKeys(git, { head, main, commits: all, landed });
  const maybe = all.flatMap((commit) => every.map((at) => ({ at, commit, key: keyOf(commit, at) }))).filter(({ key }) => key !== undefined);
  const asked = [...new Map(maybe.map((pair) => [pair.key, pair])).values()];
  const hits = inside(asked);
  const yes = new Set(asked.filter((_, i) => hits[i]).map(({ key }) => key));
  /** そのコミットが入っている main の番号（古い順） @type {Map<string, number[]>} */
  const spots = new Map(all.map((commit) => [commit, []]));
  for (const { commit, at, key } of maybe) if (yes.has(key)) spots.get(commit).push(at);
  const firstNew = (commit) => spots.get(commit).find((at) => at > 0);
  if (firstNew(sha) === undefined) throw stop('merged-head-unmerged');

  /** 渡された物より前の中身に戻しただけのコミットか */
  const past = new Set(readCommits(git, ['--no-walk', fork, ...before]).map((c) => c.tree));
  const returned = (commit) => past.has(readCommits(git, ['--no-walk', commit])[0].tree);

  // 入った変更を打ち消したコミットは、分かれた所と同じ中身なので、上の見方では「入っている」になる。
  // 渡された物より前に入ったコミットからの変更も、main に在ることを見る。前のコミットの方が後に入って見えるのは、
  // main があとで途中の中身に戻したときで、渡された物が前の中身に戻しただけの物でなければ、入った時点と数える
  // 前に main を取り込んだ所より前のコミットは、そこでもう入っていたなら、その取り込みの中に在るので見ない
  const earlier = before.filter((commit) => spots.get(commit)[0] > 0 || (spots.get(commit)[0] === 0 && since.has(commit)));
  const kept = inside(spots.get(sha).flatMap((at) => earlier.map((base) => ({ base, at, commit: sha }))));
  // その変更に、間で main から入った物が混ざっているなら、除いて見直す（main があとで打ち消していると、もう main には無い）
  const again = spots.get(sha).flatMap((at, n) => earlier.map((base, i) => ({ base, at, i: n * earlier.length + i })))
    .filter(({ base, at, i }) => !kept[i] && spots.get(base)[0] <= at);
  if (again.length > 0) {
    const own = withoutMain(git, { sha, main });
    const retry = again.map((pair) => ({ ...pair, commit: own(pair.base) })).filter(({ commit }) => commit);
    inside(retry).forEach((hit, i) => { kept[retry[i].i] = hit; });
  }
  const back = returned(sha);
  const entered = spots.get(sha).find((at, n) => earlier.every((commit, i) => (spots.get(commit)[0] <= at ? kept[n * earlier.length + i] : !back)));
  if (entered === undefined) throw stop('merged-head-undone', earlier[0]);
  if (entered === 0) throw stop('merged-head-unmerged');

  // 渡された物より後ろのコミットを基にすると、結果が変わるか。衝突する方は undefined
  const [mine, ...others] = mergedTrees(git, [sha, ...after].map((base) => ({ base, ours: head, theirs: main })));
  const differs = after.filter((commit, i) => spots.get(commit).length > 0 && (mine === undefined || others[i] !== mine));
  // そのコミットが、渡された物より後に main に入ったか、同じ時に入った（同じ PR の途中のコミットを渡した形）なら、渡された物は古い
  const together = inside(differs.map((commit) => ({ base: sha, at: entered, commit })));
  // 先に入ったのに後ろに在る物は、渡された物より前の中身に戻しただけの、手元の打ち消しなら数えない。
  // そうでなければ、main があとで途中の中身に戻っていて、渡された物は、その途中のコミット
  const rival = differs.find((commit, i) => firstNew(commit) > firstNew(sha) || together[i]
    || (mine !== undefined && spots.get(commit)[0] < entered && !returned(commit)));
  if (rival) throw stop('merged-head-early', rival);

  // 渡された物よりあとに main を取り込んでいると、その main の変更を手元の変更と読む。main が打ち消していても戻ってしまうので、
  // 取り込んだ main も合わせた物を基にして、結果が変わらないことを見る
  if (mine !== undefined && !isAncestor(git, joined, sha)) {
    const both = withMain(git, { sha, head, main, joined, fork });
    if (!both || tryMerge(git, { base: both, ours: head, theirs: main }).tree !== mine) throw stop('merged-head-behind');
  }

  // 渡された物とは別のブランチも、手元に取り込んであって、main に入っている（別々の PR でマージした）と、渡された物には、
  // そのブランチの変更が無い。渡された物だけを基にすると、手元でそのブランチを打ち消した変更が「何も変えていない」と読まれて、
  // 衝突もせずに消える。そのブランチの先頭も合わせた物を基にして、結果が変わらないことを見る
  const landedAside = aside.filter((commit) => spots.get(commit).length > 0);
  if (mine !== undefined && landedAside.length > 0) {
    // ほかの先頭から辿れる物は、その先頭に入っているので、先頭だけを合わせる（新しい順）
    const heads = shas(['--no-walk', ...git(['merge-base', '--independent', ...landedAside]).text.split('\n').filter(Boolean)]);
    // 渡された物が main から分かれた所に、もう入っている物は、渡された物にも中身が在る（main から引き継いでいる）ので、合わせない。
    // 合わせると、渡された物がその中身を書き換えているときに、ぶつかって、正しい先頭でも止まる
    const forkTree = readCommits(git, ['--no-walk', fork])[0].tree;
    const carried = mergedTrees(git, heads.map((tip) => ({ ours: fork, theirs: tip })));
    const tips = heads.filter((_, i) => carried[i] !== forkTree);
    /** 渡された物に、added の変更を合わせた物を基にしても、結果が同じか。合わせられなければ、同じとは言わない */
    const same = (added) => {
      const both = added.reduce((/** @type {string | undefined} */ at, tip) => {
        const from = at && baseOf(sha, tip);
        return from ? applied(git, at, from, tip) : undefined;
      }, sha);
      return both !== undefined && tryMerge(git, { base: both, ours: head, theirs: main }).tree === mine;
    };
    if (tips.length > 0 && !same(tips)) throw stop('merged-head-aside', tips.find((tip) => !same([tip])) ?? tips[0]);
  }
  return sha;
}

/**
 * 履歴を書き換えずに、main を取り込むマージコミットを 1 つ置く。`apply` でなければ、結果だけを言う。
 *
 * @param {Git} git
 * @param {{ apply: boolean, remote: string, branch: string, head: { sha: string, tree: string }, main: { sha: string, tree: string, time: number },
 *   given: string | undefined, message: string }} at
 * @returns {string[]}
 */
function joinMain(git, { apply, remote, branch, head, main, given, message }) {
  needGit(git, '取り込み');
  const short = (sha) => sha.slice(0, 7);
  const remoteSha = commitOf(git, `refs/remotes/${remote}/${branch}`);
  const unmerged = remoteSha ? unmergedOnRemote(git, { branch, headSha: head.sha, mainSha: main.sha, remoteSha, all: true }) : [];
  if (unmerged.length > 0) throw new Stop('remote-apart', stopMessage('remote-apart', { remote, branch, unmerged }));
  const same = head.tree === main.tree;
  if (given === undefined && !same) throw new Stop('needs-merged-head', stopMessage('needs-merged-head', { remote }));
  const merged = given === undefined ? undefined : checkMergedHead(git, { given, head: head.sha, main: main.sha, remote });
  // ツリーが同じなら、どのコミットを基にしても、結果は同じツリーになる
  const tree = merged ? mergeTrees(git, { base: merged, ours: head.sha, theirs: main.sha, where: `${remote}/main を取り込むところで` }) : head.tree;
  if (apply) {
    const made = commitTree(git, { tree, parents: [head.sha, main.sha], message, sign: true });
    // 既定の git merge は、.gitignore に当たる手元のファイルを、main が足した同じ名前のファイルで、言わずに上書きする
    git(['merge', '-q', '--ff-only', '--no-overwrite-ignore', made]);
    // 言う前に、出来た物を読む。違っていたら、変えたあとなので「何も変えていません」とは言わない
    const lost = [head.sha, main.sha].filter((sha) => !isAncestor(git, sha, 'HEAD'));
    if (lost.length > 0) throw new Stop(RESTORE_FAILED, `取り込んだあとの履歴に ${lost.map(short).join('、')} が在りません。`);
  }
  const now = commitOf(git, 'HEAD');
  const stat = git(['diff', '--shortstat', '--no-relative', ...(apply ? [`${main.sha}...${now}`] : [main.sha, tree])]).text;
  return [
    apply ? `${branch} に ${remote}/main を取り込みました。` : `${branch} に ${remote}/main を取り込みます（まだ何も変えていません）。`,
    `  先頭: ${short(head.sha)} → ${apply ? short(now) : '新しいマージコミット（sha は取り込んだときに決まります）'}`,
    merged
      ? `  マージ済みの先頭: ${short(merged)}（中身は ${remote}/main に入っています。そのあとの ${git(['rev-list', '--count', `${merged}..${head.sha}`]).text} コミットは、作り直しません）`
      : `  ツリー: ${remote}/main と同じです（履歴だけを繋ぎます）`,
    `  取り込む ${remote}/main: ${short(main.sha)}（${jst(main.time)} のコミット。古ければ git fetch ${remote} main のあとにやり直してください）`,
    ...(apply ? [`  履歴: 元の先頭 ${short(head.sha)} も ${remote}/main も、新しい先頭の祖先です（書き換えていません）`] : []),
    `  ${remote}/main との差分: ${stat || '在りません'}`,
    `  push: ${pushCommand({ remote, branch, remoteSha: undefined })}`,
    ...(apply ? [] : ['変えるには --apply を付けてください。']),
  ];
}

/** squash か merge のメッセージ。空なら undefined。 */
function readTitle(opts, cwd) {
  let text = opts.title ?? '';
  if (opts.file) {
    try {
      text = readFileSync(resolve(cwd, opts.file), 'utf8');
    } catch {
      throw new Stop('no-title', `-F の ${opts.file} を読めません。`);
    }
  }
  return text.trim() ? `${text.trim()}\n` : undefined;
}

/**
 * 調べて、`apply` なら付け替える。出す行を返す。止まるときは Stop を投げる。
 *
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {{ cwd: string, now: Date }} where
 * @returns {string[]}
 */
export function realign(opts, { cwd, now }) {
  const git = gitIn(cwd);
  const { remote } = opts;
  const dirty = dirtyLines(git);
  const branch = git(['symbolic-ref', '-q', 'HEAD'], { ok: [0, 1] }).text.replace(/^refs\/heads\//, '') || undefined;
  const chain = readCommits(git, ['--first-parent', `--max-count=${WALK_LIMIT}`, 'HEAD']);
  const head = chain[0];
  const mainSha = commitOf(git, `refs/remotes/${remote}/main`);
  const main = mainSha && {
    ...readCommits(git, ['--no-walk', mainSha])[0],
    time: Number(git(['rev-list', '--no-walk', '--timestamp', mainSha]).text.split(' ')[0]),
  };
  const titled = opts.title !== undefined || opts.file !== undefined;
  const title = titled ? readTitle(opts, cwd) : undefined;
  const name = opts.newBranch;
  const fresh = name === undefined ? undefined : {
    name,
    // `@{-1}` のように別の名前に開く書き方は受けない（渡された名前と、出来るブランチの名前が違ってしまう）
    valid: git(['check-ref-format', '--branch', name], { ok: [0, 1, 128] }).text === name,
    // タグはコミットを指すとは限らないので、参照が在るかだけを見る
    exists: namesakes(name, remote).some((ref) => git(['show-ref', '--verify', '-q', '--', ref], { ok: [0, 1] }).status === 0),
  };
  const plan = decide({
    dirty, inProgress: isInProgress(git, cwd), branch, head, main, chain,
    mainIsAncestor: Boolean(main) && isAncestor(git, main.sha, head.sha),
    keep: opts.keep ? readKeep(git, opts.keep) : undefined,
    squash: opts.squash,
    hasTitle: Boolean(title),
    fresh,
    merge: opts.merge,
  });
  if (plan.action === 'stop') throw new Stop(plan.reason, stopMessage(plan.reason, { remote, dirty, fresh: name }));

  if (plan.action === 'joined') {
    return [`${branch} は ${remote}/main（${main.sha.slice(0, 7)}、${jst(main.time)} のコミット）を取り込み済みです。`];
  }
  if (plan.action === 'join') {
    if (titled && !title) throw new Stop('no-title', '-m か -F の中身が空です。');
    return joinMain(git, { apply: opts.apply, remote, branch, head, main, given: opts.mergedHead, message: title ?? `${mergeTitle(remote)}\n` });
  }

  let next = { sha: main.sha, tree: main.tree, count: 0, dropped: 0 };
  if (plan.action === 'replay') next = replay(git, plan.picks, main, { sign: opts.apply });
  if (plan.action === 'squash') {
    next = { sha: commitTree(git, { tree: head.tree, parents: [main.sha], message: title, sign: opts.apply }), tree: head.tree, count: 1, dropped: 0 };
  }
  // 新しい名前に切り替えるときは、揃っていても先へ進む（同じ名前では force が要る push を、普通の push にするため）
  if (!fresh && next.sha === head.sha) {
    return [`${branch} は ${remote}/main（${main.sha.slice(0, 7)}、${jst(main.time)} のコミット）に揃っています。`];
  }
  const remoteSha = commitOf(git, `refs/remotes/${remote}/${branch}`);
  const unmerged = remoteSha ? unmergedOnRemote(git, { branch, headSha: head.sha, mainSha: main.sha, remoteSha }) : [];
  const spent = unmerged.length > 0 && [head, main].some((into) => contained(git, remoteSha, into));
  if (unmerged.length > 0 && !spent) throw new Stop('remote-ahead', stopMessage('remote-ahead', { remote, branch, unmerged, fresh: name }));
  if (next.tree !== head.tree) {
    const files = git(['diff-tree', '-r', '-z', '--name-only', head.tree, next.tree]).raw.toString('utf8').split('\0').filter(Boolean);
    throw new Stop('tree-differs', `載せ直すと、ツリーが元の先頭と違ってしまいます。違うファイル:\n${files.map((f) => `  ${f}`).join('\n')}`);
  }

  const backup = backupRef(now, head.sha);
  if (opts.apply && fresh) branchOff(git, { branch, fresh: fresh.name, newSha: next.sha });
  else if (opts.apply) move(git, { branch, oldSha: head.sha, newSha: next.sha, backup });
  // 同じ名前のまま付け替えると、リモートに在るブランチを書き換える push になる。断られる所のために、新しい名前の案を添える
  const hint = !fresh && remoteSha ? nextBranchName(branch, now) : undefined;
  return report({
    apply: opts.apply, remote, branch, fresh: name, hint, oldSha: head.sha, newSha: next.sha, main,
    count: next.count, dropped: next.dropped, squash: plan.action === 'squash',
    backup: opts.apply ? backup : `refs/realign/backup/<日時>-${head.sha.slice(0, 7)}`,
    remoteSha,
    spent: unmerged.length,
  });
}

if (isMain(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const lines = opts.help ? [USAGE] : realign(opts, { cwd: process.cwd(), now: new Date() });
    process.stdout.write(`${lines.join('\n')}\n`);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    process.stderr.write(`${e.reason === RESTORE_FAILED ? '止まりました' : '止まりました（何も変えていません）'}: ${e.message}\n`);
    process.exitCode = STOP_EXIT;
  }
}
