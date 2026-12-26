/**
 * git の書き込み先を変える環境変数（帳簿の B-088）と、git が走らせる命令（帳簿の B-090）の読み方。
 *
 * `git --work-tree=../out …` と同じことは、環境変数（`GIT_WORK_TREE=../out git …`）でも書ける。`sh -c '…'` と同じように、git にも、
 * 渡した文を殻で走らせる口が在る（`git rebase --exec '…'`・`git -c alias.x='!…' x`・`GIT_EDITOR='…' git commit`）。
 * ここは、語と環境変数から、それらを取り出すだけ。取り出した道と文を照らすのは、呼ぶ側（`command-boundary.ts`）。
 */
import { UNKNOWN_WRITE, type WriteTarget } from './command-writes.ts';

/** git が読む環境変数を入れる語（`NAME=値`）か。 */
export const GIT_ENV = /^(?:GIT_[A-Z0-9_]+|EDITOR|VISUAL|PAGER)=/;

/** 値を殻の命令として走らせる環境変数。 */
const RUNS = new Set(['GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_PAGER', 'GIT_SSH_COMMAND', 'GIT_EXTERNAL_DIFF', 'GIT_ASKPASS', 'GIT_PROXY_COMMAND', 'EDITOR', 'VISUAL', 'PAGER']);
/** 走らせる物を変えるが、何が走るかをここでは読めない環境変数（プログラムの在るフォルダ・hook の雛形・その場で渡す設定）。 */
const RUNS_UNKNOWN = /^(?:GIT_EXEC_PATH|GIT_TEMPLATE_DIR|GIT_SSH|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_CONFIG_PARAMETERS)$/;
/** 値のファイルに git が書く環境変数（索引・`git config` の書き先）と、値のフォルダの中に書く環境変数。 */
const WRITES_FILE = new Set(['GIT_INDEX_FILE', 'GIT_CONFIG']);
const WRITES_INSIDE = new Set(['GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']);

function pairs(env: readonly string[]): Array<[name: string, value: string]> {
  return env.map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]);
}

/** 環境変数で書いた、git の前に付く選択肢（`GIT_WORK_TREE=x` は `--work-tree=x`、`GIT_DIR=x` は `--git-dir=x` と同じ）。 */
export function gitEnvOptions(env: readonly string[]): string[] {
  return pairs(env).flatMap(([name, value]) => (name === 'GIT_WORK_TREE' ? [`--work-tree=${value}`] : name === 'GIT_DIR' ? [`--git-dir=${value}`] : []));
}

/** 環境変数で向けた、git が書くファイル。動きの記録（`GIT_TRACE` など）は、値が絶対の道のときだけファイルに書く。 */
export function gitEnvWrites(env: readonly string[]): WriteTarget[] {
  return pairs(env).flatMap(([name, value]): WriteTarget[] => {
    if (value === '') return [];
    if (WRITES_FILE.has(name)) return [{ path: value, kind: 'content' }];
    if (WRITES_INSIDE.has(name)) return [{ path: `${value.replace(/[\\/]+$/, '')}/_`, kind: 'content' }];
    if (name.startsWith('GIT_TRACE') && /^(?:[/~]|[A-Za-z]:[\\/])/.test(value)) return [{ path: value, kind: 'content' }];
    return RUNS_UNKNOWN.test(name) ? [{ path: UNKNOWN_WRITE, kind: 'name' }] : [];
  });
}

/** git の前に付く選択肢のうち、値を次の語で取るもの。 */
const VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

/** 値を取る選択肢の値（`--name=値`・`--name 値`。`names` は、縮めた綴りも受ける長い名前）。短い名前は `-x 値`・`-x値`・まとめた形（`-ix 値`）。 */
function valuesOf(rest: readonly string[], names: readonly string[], short?: string): string[] {
  const out: string[] = [];
  rest.forEach((w, j) => {
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const given = w.slice(2, eq < 0 ? undefined : eq);
      if (given === '' || !names.some((name) => name.startsWith(given))) return;
      const value = eq < 0 ? rest[j + 1] : w.slice(eq + 1);
      if (value !== undefined) out.push(value);
    } else if (short !== undefined && /^-[A-Za-z0-9]+/.test(w) && w.includes(short)) {
      const value = w.slice(w.indexOf(short) + 1) || rest[j + 1];
      if (value !== undefined) out.push(value);
    }
  });
  return out;
}

/** git が走らせる命令。`texts` は殻に渡す文、`commands` は語の並び（そのまま走らせる命令）、`unknown` は、何が走るかを読めない形。 */
export interface GitRuns {
  texts: string[];
  commands: string[][];
  unknown: boolean;
}

/** git の後ろの語と、効いている環境変数から、git が走らせる命令を取り出す。 */
export function gitRuns(args: readonly string[], env: readonly string[]): GitRuns {
  const runs: GitRuns = { texts: [], commands: [], unknown: false };
  for (const [name, value] of pairs(env)) if (RUNS.has(name) && value !== '') runs.texts.push(value);
  let i = 0;
  for (; i < args.length && args[i]!.startsWith('-'); i += VALUE_OPTIONS.has(args[i]!) ? 2 : 1) {
    // `-c alias.x='!命令'` は、殻の命令を走らせる別名。`--config-env=alias.x=名前` は、別名の中身を環境変数から取るので、読めない
    const config = args[i] === '-c' ? args[i + 1] ?? '' : args[i]!.startsWith('--config-env=') ? args[i]!.slice(13) : args[i] === '--config-env' ? args[i + 1] ?? '' : undefined;
    if (config === undefined || !/^alias\./i.test(config)) continue;
    const body = config.slice(config.indexOf('=') + 1).trimStart();
    if (args[i] !== '-c') runs.unknown = true;
    else if (config.includes('=') && body.startsWith('!')) runs.texts.push(body.slice(1));
  }
  const sub = (args[i] ?? '').toLowerCase();
  const rest = args.slice(i + 1);
  if (sub === 'rebase') runs.texts.push(...valuesOf(rest, ['exec'], 'x'));
  if (sub === 'bisect' && rest[0] === 'run' && rest.length > 1) runs.commands.push(rest.slice(1));
  if (sub === 'submodule') {
    const at = rest.indexOf('foreach');
    const words = at < 0 ? [] : rest.slice(at + 1).filter((w, j, all) => !(w.startsWith('-') && all.slice(0, j).every((v) => v.startsWith('-'))));
    // 1 語なら殻に渡す文、2 語より多ければ、そのまま走らせる命令
    if (words.length === 1) runs.texts.push(words[0]!);
    else if (words.length > 1) runs.commands.push(words);
  }
  if (sub === 'filter-branch') runs.texts.push(...valuesOf(rest, ['setup', 'env-filter', 'tree-filter', 'index-filter', 'parent-filter', 'msg-filter', 'commit-filter', 'tag-name-filter']));
  if (sub === 'difftool') runs.texts.push(...valuesOf(rest, ['extcmd'], 'x'));
  if (sub === 'grep') {
    for (const w of rest) {
      if (/^-O./.test(w)) runs.texts.push(w.slice(2));
      else if (/^--open-files-in-pager=./.test(w)) runs.texts.push(w.slice(w.indexOf('=') + 1));
    }
  }
  // 相手の側で走らせるプログラム。相手がこの機械のフォルダ（`git clone --upload-pack='…' ./src dst`）なら、ここで走る
  if (['clone', 'fetch', 'pull', 'ls-remote', 'fetch-pack', 'push', 'send-pack', 'archive'].includes(sub)) {
    runs.texts.push(...valuesOf(rest, ['upload-pack', 'receive-pack', 'exec'], sub === 'clone' ? 'u' : undefined));
  }
  return runs;
}
