/**
 * 渡されたコミットを、渡された順に 1 本ずつ、今のブランチに取り込む。
 *
 * 2 本をまとめて `git cherry-pick` に渡し、1 本目の前で失敗したあとに `--continue` を打つと、1 本目を飛ばして
 * 2 本目だけが入る。試験は通るので、1 本目が入っていないことに気づくのが遅れた。
 *
 * 守ること:
 *   ・既定は、何をするかを言うだけ。変えるのは `--apply` のときだけ
 *   ・git には 1 本ずつ渡す。1 本ごとに、先頭が 1 つだけ進み、題が元と同じことを確かめる
 *   ・失敗したら、その 1 本で止まり、取り込めた物と残りを言う。`--continue` も `--abort` も自分では打たない
 *   ・マージ・cherry-pick・revert の途中か、コミットしていない変更が在れば、何も変えずに止まる
 *   ・メッセージにセッションの URL が在るコミットが 1 本でも在れば、どれも取り込まずに止まる
 *
 * `--check` を付けると、取り込んだあとに毎回のチェックを順に回す。ツールが無くて回せないチェックは、飛ばしたと言う。
 *
 * 終了コード: 0 = 取り込んだ・取り込める、1 = 取り込んだが、チェックが落ちた、2 = 止まった
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain } from './is-main.mjs';
import { commitOf, dirtyLines, gitIn, isInProgress, readCommits, Stop, STOP_EXIT } from './realign.mjs';

/** 取り込んだが、チェックが落ちたときの終了コード。 */
export const CHECK_EXIT = 1;

/** チェックが比べる相手。 */
const BASE = 'origin/main';

/** 公開のリポジトリに入れない、セッションの URL。 */
const SESSION_URL = /claude\.ai\/code\/session_/i;

/** @typedef {{ name: string, needs: string, command: string, args: readonly string[], base?: string }} Check */

/** @param {string} name @param {string} file @returns {Check} */
const scan = (name, file) => ({ name, needs: file, command: 'python3', args: [file, '--diff', BASE], base: BASE });

/** 取り込んだあとに回すチェック。`needs` が無ければ飛ばす。 @type {readonly Check[]} */
export const CHECKS = [
  // `npm run typecheck` と同じ物。Windows では npm を直に起こせないので、node に package.json の scripts を読ませる
  { name: 'typecheck', needs: 'node_modules/typescript/bin/tsc', command: process.execPath, args: ['--run', 'typecheck'] },
  scan('fake_scan', '.claude/skills/no-fake/scripts/fake_scan.py'),
  scan('vuln_scan', '.claude/skills/code-check/scripts/vuln_scan.py'),
  scan('content-audit', '.claude/skills/content-audit/scripts/audit.py'),
];

const USAGE = [
  '使い方: node scripts/take.mjs [--apply] [--check] <コミット…>',
  '  --apply  取り込む（付けなければ、何をするかを言うだけ）',
  `  --check  取り込んだあとにチェックを回す（${CHECKS.map((c) => c.name).join('、')}）`,
].join('\n');

/**
 * 引数を読む。読めなければ Stop を投げる。
 *
 * @param {readonly string[]} argv
 */
export function parseArgs(argv) {
  const opts = { apply: false, check: false, help: false, commits: /** @type {string[]} */ ([]) };
  for (const arg of argv) {
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--check') opts.check = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('-')) throw new Stop('usage', `${arg} は知らない引数です。\n${USAGE}`);
    else opts.commits.push(arg);
  }
  if (!opts.help && opts.commits.length === 0) throw new Stop('usage', `取り込むコミットを渡してください。\n${USAGE}`);
  return opts;
}

/** @typedef {ReturnType<typeof gitIn>} Git */
/** @typedef {{ sha: string, title: string }} Pick */

/** コミットのメッセージ。git log は利用者の設定で形が変わるので使わない。 @param {Git} git @param {string} sha */
function messageOf(git, sha) {
  // 1 行目は、rev-list が必ず付ける「commit <sha>」
  return git(['rev-list', '--max-count=1', '--format=%B', sha]).text.split('\n').slice(1).join('\n').trim();
}

/** @param {Git} git @param {string} sha */
const titleOf = (git, sha) => messageOf(git, sha).split('\n')[0].trim();

/** @param {Pick} pick */
const line = ({ sha, title }) => `  ${sha.slice(0, 7)} ${title}`;

/** cherry-pick などの途中か。まとめて渡した cherry-pick は、sequencer だけが残ることが在る。 @param {Git} git @param {string} cwd */
function isPending(git, cwd) {
  return isInProgress(git, cwd) || existsSync(resolve(cwd, git(['rev-parse', '--git-path', 'sequencer']).text));
}

/**
 * 渡されたコミットを読む。1 本でも取り込めない物が在れば、始める前に止まる。
 *
 * @param {Git} git @param {readonly string[]} given @returns {Pick[]}
 */
function readPicks(git, given) {
  /** @type {Pick[]} */
  const picks = [];
  for (const rev of given) {
    const sha = commitOf(git, rev);
    // A..B は、2 行に読める
    if (!sha || sha.includes('\n')) throw new Stop('unreadable', `${rev} をコミットとして読めません。範囲（A..B）ではなく、1 本ずつ並べてください。`);
    const pick = { sha, title: titleOf(git, sha) };
    if (picks.some((p) => p.sha === sha)) throw new Stop('twice', `同じコミットが 2 回渡されています。\n${line(pick)}`);
    if (readCommits(git, ['--no-walk', sha])[0].parents.length > 1) throw new Stop('merge', `マージコミットは取り込めません。\n${line(pick)}`);
    if (git(['merge-base', '--is-ancestor', sha, 'HEAD'], { ok: [0, 1] }).status === 0) {
      throw new Stop('already', `もう今のブランチに入っています。外してから、やり直してください。\n${line(pick)}`);
    }
    if (SESSION_URL.test(messageOf(git, sha))) {
      throw new Stop('session-url', `メッセージにセッションの URL が在ります。元のブランチでメッセージを直してから、新しい sha を渡してください。\n${line(pick)}`);
    }
    picks.push(pick);
  }
  return picks;
}

/** 途中で止まったときの文。 @param {{ why: string, taken: readonly Pick[], rest: readonly Pick[], pending: boolean }} at */
function halted({ why, taken, rest, pending }) {
  const again = (/** @type {readonly Pick[]} */ left) => `npm run take -- --apply ${left.map((p) => p.sha.slice(0, 12)).join(' ')}`;
  const after = rest.slice(1);
  return [
    why,
    `取り込めた物（${taken.length} 本）:`, ...taken.map(line),
    `残り（${rest.length} 本。先頭の 1 本で止まりました）:`, ...rest.map(line),
    ...(pending ? [
      `先頭の 1 本は、cherry-pick の途中のままです。取りやめるなら git cherry-pick --abort のあとに: ${again(rest)}`,
      `直して終えるなら、git add と git cherry-pick --continue のあとに${after.length > 0 ? `: ${again(after)}` : '、題を git log で確かめてください'}`,
    ] : [`原因を直してから: ${again(rest)}`]),
  ].join('\n');
}

/**
 * チェックを順に回す。落ちても、残りを回す。
 *
 * @param {string} root @param {readonly Check[]} checks
 * @returns {{ lines: string[], failed: string[], skipped: string[] }}
 */
export function runChecks(root, checks) {
  /** @type {{ lines: string[], failed: string[], skipped: string[] }} */
  const result = { lines: [], failed: [], skipped: [] };
  const git = gitIn(root);
  const skip = (/** @type {string} */ name, /** @type {string} */ why) => {
    result.skipped.push(name);
    result.lines.push(`  ${name}: 飛ばしました（${why}）`);
  };
  for (const { name, needs, command, args, base } of checks) {
    if (!existsSync(join(root, needs))) { skip(name, `${needs} が在りません`); continue; }
    if (base && !commitOf(git, base)) { skip(name, `${base} が手元に在りません`); continue; }
    const r = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    if (r.error && 'code' in r.error && r.error.code === 'ENOENT') { skip(name, `${command} が在りません`); continue; }
    if (r.status === 0) {
      // 通っても、注意が出ていることは在る。数の行だけを添える
      const count = r.stdout.split('\n').findLast((l) => /重大 \d/.test(l));
      result.lines.push(`  ${name}: 通りました${count ? `（${count.trim()}）` : ''}`);
      continue;
    }
    result.failed.push(name);
    const said = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trimEnd();
    result.lines.push(`  ${name}: 落ちました（終了コード ${r.status ?? r.signal ?? '無し'}）`, ...said.split('\n').map((l) => `    ${l}`));
  }
  const { failed, skipped } = result;
  const passed = checks.length - failed.length - skipped.length;
  result.lines.push(`チェック: ${passed} 件が通り、${failed.length} 件が落ち、${skipped.length} 件を飛ばしました${failed.length > 0 ? `（落ちた物: ${failed.join('、')}）` : ''}`);
  return result;
}

/**
 * @param {ReturnType<typeof parseArgs>} opts @param {{ cwd: string }} at
 * @returns {{ lines: string[], exit: number }}
 */
export function take(opts, { cwd }) {
  const git = gitIn(cwd);
  if (isPending(git, cwd)) {
    throw new Stop('in-progress', 'マージ・cherry-pick・revert のどれかの途中です。git status でどれかを見て、終えるか、取りやめてから、やり直してください。');
  }
  const dirty = dirtyLines(git);
  if (dirty.length > 0) throw new Stop('dirty', `コミットしていない変更が在ります。先にコミットしてください。\n${dirty.map((l) => `  ${l}`).join('\n')}`);
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD'], { ok: [0, 1] }).text;
  if (!branch) throw new Stop('detached', 'HEAD がブランチを指していません。取り込むブランチに切り替えてください。');
  if (branch === 'main') throw new Stop('on-main', '今のブランチが main です。作業ブランチに切り替えてください。');
  const picks = readPicks(git, opts.commits);
  if (!opts.apply) {
    return {
      exit: 0,
      lines: [
        `${branch} に、次の ${picks.length} 本をこの順に取り込みます（まだ何も変えていません）。`, ...picks.map(line),
        ...(opts.check ? [`そのあとに回すチェック: ${CHECKS.map((c) => c.name).join('、')}`] : []),
        '取り込むには --apply を付けてください。',
      ],
    };
  }

  const headOf = () => git(['rev-parse', 'HEAD']).text;
  const start = headOf();
  for (const [i, pick] of picks.entries()) {
    const before = headOf();
    const stop = (/** @type {string} */ reason, /** @type {string} */ why) => {
      const pending = isPending(git, cwd);
      const e = new Stop(reason, halted({ why, taken: picks.slice(0, i), rest: picks.slice(i), pending }));
      return Object.assign(e, { changed: pending || headOf() !== start });
    };
    try {
      git(['cherry-pick', pick.sha]);
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      const files = git(['diff', '--name-only', '--diff-filter=U', '-z']).raw.toString('utf8').split('\0').filter(Boolean);
      throw stop('pick-failed', [e.message, ...(files.length > 0 ? ['衝突したファイル:', ...files.map((f) => `  ${f}`)] : [])].join('\n'));
    }
    const [head] = readCommits(git, ['--no-walk', 'HEAD']);
    const title = titleOf(git, 'HEAD');
    if (head.parents[0] !== before || title !== pick.title) {
      throw stop('mismatch', `git は成功と言いましたが、先頭のコミットが、渡した物と合いません。git log を読んでください。\n今の先頭:\n${line({ sha: head.sha, title })}`);
    }
  }
  const count = Number(git(['rev-list', '--count', `${start}..HEAD`]).text);
  if (count !== picks.length) {
    throw Object.assign(new Stop('count', `渡したのは ${picks.length} 本ですが、増えたコミットは ${count} 本です。git log を読んでください。`), { changed: true });
  }
  const lines = [`${branch} に取り込みました。渡した ${picks.length} 本と、増えた ${count} 本は、同じ数です。`, ...picks.map(line)];
  if (!opts.check) return { lines, exit: 0 };
  const checked = runChecks(git(['rev-parse', '--show-toplevel']).text, CHECKS);
  return { lines: [...lines, ...checked.lines], exit: checked.failed.length > 0 ? CHECK_EXIT : 0 };
}

if (isMain(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const { lines, exit } = opts.help ? { lines: [USAGE], exit: 0 } : take(opts, { cwd: process.cwd() });
    process.stdout.write(`${lines.join('\n')}\n`);
    process.exitCode = exit;
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    process.stderr.write(`${'changed' in e && e.changed ? '止まりました' : '止まりました（何も変えていません）'}: ${e.message}\n`);
    process.exitCode = STOP_EXIT;
  }
}
