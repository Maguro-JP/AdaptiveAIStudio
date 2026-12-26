/**
 * 命令（run_command）が、作業場の外へ書くかを見る（規則 `workspace-boundary`。帳簿の B-033）。守っているファイルの決まり
 * （規則 `protected-paths`。帳簿の B-040）には、書き込む先の全部を渡す。
 *
 * 命令は走らせず、殻が進む順に、いまのフォルダと成否を追う。`npm run x` のように package.json の scripts を走らせる
 * 命令は、その本文も、package.json の場所で走る命令として読む（帳簿の B-034）。成否が分かるのは、`true`・`false`・`cd`・ファイルが在るかの
 * `test` だけで、ほかの命令は成功すると見る。`grep` や変数を見る `test` のように、どちらにもなる命令は、両方を追う。
 */
import { readdir, readlink, stat } from 'node:fs/promises';
import { realpathSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isSymlink, landing, outsideRel, toDisplayPath } from '../agent/tools/paths.ts';
import {
  COMMAND_HOME, globMatcher, hasGlob, hasHome, isDynamic, nodesOf, readShell, spelled, withCwd, withHome,
  type AmpersandKind, type Node, type Part, type Script, type ShellKind,
} from './shell-words.ts';
import { isAbsent } from './put-back.ts';
import type { ScriptCall } from './package-calls.ts';
import { neverNames, readPackage, workspaceFolders, workspacePatterns, type Package } from './package-manifest.ts';
import { COPIES, UNKNOWN_WRITE, WRITERS, linkCall, mklinkCall, options, writesOf, type WriteTarget } from './command-writes.ts';
import { applyReads, applyTargets } from './git-apply.ts';
import { namedOutputs } from './git-outputs.ts';
import { GIT_ENV, gitEnvOptions, gitEnvWrites, gitRuns } from './git-runs.ts';

/** git の読み方のうち、ここ（最初の run_command の判定で読み込む側）から渡すもの。起動で読む量に入れない。 */
const GIT_READERS = { patch: applyTargets, reads: applyReads, named: namedOutputs };

/** 書いても何も残らない行き先（捨てる先と、標準の出力）。作業場の外の道の形をしているが、外への書き込みではない。 */
const SINK = /^(\/dev\/(null|stdout|stderr|tty|fd\/\d+)|nul|\$null)$/i;

/** 命令の前に付いて、続く命令を走らせるものの選択肢（読み方は `options`）。 */
const PREFIXES: Record<string, [short: string, long: string]> = {
  sudo: ['Aa:BbC:c:D:Eeg:Hh:iKklnPp:R:r:SsT:t:U:u:Vv', 'askpass auth-type= background bell chdir= chroot= close-from= command-timeout= group= host= login login-class= non-interactive other-user= '
    + 'preserve-env preserve-groups prompt= role= set-home shell stdin type= user='],
  doas: ['C:Lnsu:a:', ''],
  env: ['C:iS:u:v0', 'argv0= block-signal chdir= debug default-signal ignore-environment ignore-signal null split-string= unset='],
  command: ['pvV', ''], builtin: ['', ''], nohup: ['', ''],
  exec: ['cla:', ''],
  time: ['af:o:pqvV', 'append format= output= portability quiet verbose'],
  nice: ['n:', 'adjustment='],
  timeout: ['fk:ps:v', 'foreground kill-after= preserve-status signal= verbose'],
  stdbuf: ['e:i:o:', 'error= input= output='],
};

/** 語の並びから、前に付くもの（`NAME=値`・`sudo -u x`・`timeout 10`）を外した、命令の名前からの並び。 */
function unwrap(given: readonly string[]): { words: string[]; dirs: string[]; assigned: string[] } {
  const dirs: string[] = [];
  const assigned: string[] = [];
  let words = [...given];
  for (;;) {
    while (words.length > 0 && /^[A-Za-z_]\w*\+?=/.test(words[0]!)) assigned.push(words.shift()!);
    const head = (words[0] ?? '').replace(/^.*\//, '');
    if (!Object.hasOwn(PREFIXES, head)) return { words, dirs, assigned };
    let rest = words.slice(1);
    for (;;) {
      const got = options(rest, ...PREFIXES[head]!, true);
      if (head === 'sudo' || head === 'env') dirs.push(...got.values(head === 'sudo' ? 'D' : 'C', 'chdir'));
      // `env -S '命令'` は、文字列を語に分けて、続きの語の前に置く。`env -` は `-i` と同じ
      const text = head === 'env' ? got.values('S', 'split-string')[0] : undefined;
      if (text !== undefined) rest = [...flatWords(text), ...got.rest];
      else if (head === 'env' && got.rest[0] === '-') rest = got.rest.slice(1);
      else { words = got.rest; break; }
    }
    // `timeout` の時間（`10`・`5e0`・`inf`）
    if (head === 'timeout') words.shift();
  }
}

/** 文字列を語に分ける（引用符は外す）。 */
function flatWords(text: string): string[] {
  return readShell(text, 'sh').flatMap((step) => step.parts.flatMap((p) => p.pipe.flatMap((n) => (n.type === 'simple' ? n.words : []))));
}

/** cmd の命令。旗は `/q`・`/a:h` の形で、名前にくっ付けても書ける（`del/q x`・`cd..`）。 */
const CMD_GLUED = /^(cd|chdir|copy|xcopy|move|del|erase|md|mkdir|rd|rmdir)([\\/.].*)$/i;
const CMD_FLAG = /^(\/-?[a-z?](:[^/\s]*)?)+$/i;
const CMD_ONLY = new Set(['copy', 'xcopy', 'move', 'del', 'erase', 'md', 'rd']);

/** フォルダを作らない命令。ほかの命令の後ろでは、まだ無いフォルダへの `cd` も、その命令が作ったものと見る。 */
const MAKES_NO_FOLDER = new Set([
  '', '((', ':', '[', '[[', 'cat', 'chdir', 'chmod', 'cmp', 'cut', 'date', 'dd', 'diff', 'dir', 'dirname', 'basename', 'du', 'echo', 'exit', 'export', 'false', 'file', 'grep', 'head',
  'ls', 'mkdir', 'printf', 'ps', 'pwd', 'read', 'readlink', 'realpath', 'return', 'rm', 'rmdir', 'sed', 'seq', 'set', 'shift', 'sleep', 'sort', 'stat', 'tail', 'tee', 'test', 'touch', 'tr',
  'true', 'truncate', 'type', 'uniq', 'unlink', 'unset', 'wait', 'wc', 'which', 'whoami',
]);
/** 作業ツリーにフォルダを作らない git のサブコマンド（読むだけの物と、.git の中だけを書く物）。ここに無い物（checkout・clone・別名）は、作りうる物と見る。 */
const GIT_MAKES_NO_FOLDER = new Set([
  'add', 'blame', 'branch', 'cat-file', 'check-attr', 'check-ignore', 'commit', 'config', 'count-objects', 'describe', 'diff', 'fetch', 'fsck', 'gc', 'grep', 'help', 'log',
  'ls-files', 'ls-remote', 'ls-tree', 'merge-base', 'name-rev', 'push', 'reflog', 'remote', 'rev-list', 'rev-parse', 'shortlog', 'show', 'status', 'tag', 'var', 'version',
]);
/** git の前に付く選択肢のうち、値を次の語で取る物。 */
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
/** git のサブコマンド（前に付く選択肢を飛ばした、最初の語）。 */
function gitSub(args: readonly string[]): string {
  for (let i = 0; i < args.length; i += 1) {
    const a = spelled(args[i]!);
    if (!a.startsWith('-')) return a;
    if (GIT_VALUED.has(a)) i += 1;
  }
  return '';
}
/** ループの本体を読み直す数の上限。 */
const MAX_LOOP_PASSES = 8;
/** 成功と失敗のどちらにもなる命令（調べるための命令）。 */
const ASKS = new Set(['((', 'cmp', 'diff', 'grep', 'read', 'which']);

/** `*` を広げる数・追う様子の数と、関数の中で読む命令の数・呼び出しの深さの上限。普通の命令では届かない。 */
const MAX_NAMES = 2000;
const MAX_WORLDS = 32;
const MAX_STEPS = 5000;
const MAX_CALLS = 20;
/**
 * 命令を様子ごとに読む回数の上限。越えたら、本筋の様子を 1 つだけ追う（入れ子の括弧を様子ごとに読むので、深さだけ掛け算になる）。
 * 集めるときは、綴りの道でも照らすので、早めに絞る。
 */
const MAX_READS = 5000;
const MAX_COLLECTS = 1000;
/** scripts の中でまた scripts を走らせる深さの上限。越えたら、確かめられないとして止める（黙って通さない）。 */
const MAX_DEEP = 50;

/**
 * フォルダの中身の一覧に無ければ、無いと決めてよい名前（英数字と `_`・`.`・`-` だけ。終わりが `.` でない）。大小の違いは、一覧の側で揃える。
 * ほかの名前（Windows の短い名前の `~`、終わりの点や空白、濁点の合わせ方の違う字）は、一覧と綴りが違っても同じ物に当たりうるので、辿って確かめる。
 */
const PLAIN_NAME = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?$/;
/** Windows で、どのフォルダでも装置に当たる名前（`nul`・`con.txt`）。一覧には出ない。 */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
/** 変数を作る・外へ出す命令。後ろの `NAME=値` は、続く命令の環境に入りうる。 */
const DECLARES = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);
/** 文字列を命令として走らせる殻。 */
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash']);
/** 渡した文やファイルを、殻の命令として走らせる、殻のほかの命令。 */
const TEXT_RUNNERS = new Set(['.', 'source', 'eval', 'xargs', 'find', 'busybox', 'script', 'su', 'ssh', 'watch', 'parallel']);
/** package.json の scripts を走らせるツール。読み方（`package-calls.ts`）は、出たときに読み込む。 */
const PACKAGE_TOOLS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'yarnpkg', 'bun', 'bunx', 'node', 'nodejs', 'corepack']);

/** package.json の scripts の 1 つか、渡された命令（`npx -c '命令'`・`sh -c '命令'`）を、命令が走らせるところ。 */
export interface ScriptRun {
  /** 走らせた命令（`npm test`）。 */
  via: string;
  /** scripts の名前。本文の中で別の scripts を走らせていれば、順に繋ぐ（`test → leak`）。渡された命令なら空。 */
  name: string;
  /** 走る場所（作業場からの道。作業場の根なら空）と、本文（渡した語を後ろに足した物）。 */
  dir: string;
  body: string;
  /** 本文を確かめられない訳。`file` が真なら、読めないファイルが在るため。 */
  unsure?: string;
  file?: boolean;
}

/** 殻の、ある時点の様子。成否が分かれると、様子も分かれる。 */
interface World {
  /** いまのフォルダ。行き先を読めない所へ移った後は undefined で、相対の道は綴りのまま作業場から見る。 */
  cwd: string | undefined;
  /** 利用者のフォルダ。読めない値を `HOME` に入れた後は undefined。 */
  homeDir: string | undefined;
  stack: ReadonlyArray<string | undefined>;
  /** 最後の命令が成功したか。 */
  ok: boolean;
  /**
   * 本筋でない様子。この深さの並びを抜けると消える。`ghost` は、起きないと分かっている方（`false &&` の後ろ。走らない命令の
   * 外への道も止めるために追う）で、ほかは、成功すると見た命令が失敗したとき（`||` の後ろで走れば、本筋になる）。
   */
  fade?: number;
  ghost?: boolean;
}

/** 命令の成否。`likely` は、成功すると見るもの（失敗したときも `||` の後ろのために追う）。 */
type Outcome = boolean | 'likely' | 'either';

/** この機械の `/bin/sh` が、`&>` をどう読むか。確かめられなければ（Windows）bash の読み方。 */
let detected: AmpersandKind | undefined;
function ampersandOf(): AmpersandKind {
  if (detected === undefined) {
    try { detected = /^(bash|zsh|sh|busybox)$/.test(basename(realpathSync('/bin/sh'))) ? 'bash' : 'dash'; } catch { detected = 'bash'; }
  }
  return detected;
}

/**
 * 命令が書き込む先のうち、作業場の外を指す最初の道。無ければ undefined。
 *
 * 命令は、いま動いている OS の殻の読み方で読む（`shell`）。sh の命令を cmd の読み方でも読むと、止めてはいけない形を止める。
 * `cd` で移った先を追い、道は、リンクを辿って実際に書かれる場所で見る。走るときに中身が決まる道（変数）は、綴りのまま見る。
 */
export async function outsideWriteTarget(
  command: string, root: string, shell: ShellKind = process.platform === 'win32' ? 'cmd' : 'sh', ampersand: AmpersandKind = ampersandOf(),
): Promise<string | undefined> {
  return (await outsideWrite(command, root, shell, ampersand))?.path;
}

/** `outsideWriteTarget` の道と、scripts の本文が書くものなら、その scripts。本文を確かめられなければ、`script.unsure` に訳が入る。 */
export async function outsideWrite(
  command: string, root: string, shell: ShellKind = process.platform === 'win32' ? 'cmd' : 'sh', ampersand: AmpersandKind = ampersandOf(),
): Promise<{ path: string; script: ScriptRun | undefined } | undefined> {
  const walk = new Walk(root, await landing(root, root, true) ?? root, shell, ampersand);
  const path = await walk.find(readShell(command, shell, ampersand));
  if (path !== undefined) return { path, script: walk.reading };
  const unsure = walk.scripts.find((run) => run.unsure !== undefined);
  return unsure && { path: '', script: unsure };
}

/** 命令が書き込む 1 つの先。`path` は書いてある綴り（scripts の本文なら、作業場から読んだ道）。書き換える先を読めない git の命令は UNKNOWN_WRITE。 */
export interface CommandWrite {
  path: string;
  kind: WriteTarget['kind'];
  /** 実際に書かれる場所（作業場からの道）。決められなければ undefined。 */
  place?: string;
  /** 綴りを作業場の根から読んで辿っても、`place` になる（照らし直さなくてよい）。 */
  same?: boolean;
  /** `place` がリンクそのもの（消す・名前を変える形なので、変わるのは先のファイルではない）。 */
  link?: boolean;
  /** どの scripts の本文が書くか。直に書いた命令なら undefined。 */
  script?: ScriptRun;
  /** 無くなる・名前が変わる道が、在るフォルダのときの、中のファイル（作業場からの道。依存の包みの node_modules の中は、数えない）。 */
  inside?: string[];
  /** `inside` を、数えきれなかった（中の物が多すぎる）。 */
  crowded?: true;
}

/**
 * 命令が書き込む先の全部（作業場の中も外も）と、走らせる package.json の scripts・渡された命令の全部。
 * 走らないと分かっている所（`false &&` の後ろ・`exit` の後ろ・呼ばれない関数の中）の書き込みも入れる。
 */
export async function commandWrites(
  command: string, root: string, shell: ShellKind = process.platform === 'win32' ? 'cmd' : 'sh', ampersand: AmpersandKind = ampersandOf(),
): Promise<{ writes: CommandWrite[]; scripts: ScriptRun[] }> {
  const writes = new Map<string, CommandWrite>();
  const walk = new Walk(root, await landing(root, root, true) ?? root, shell, ampersand, writes);
  await walk.find(readShell(command, shell, ampersand));
  return { writes: [...writes.values()], scripts: walk.scripts };
}

/** 渡した文字列やファイルを、命令として走らせることの無い命令。この他が在れば、ヒアドキュメントの本文も走りうると見る。 */
const runsNothing = (command: string): boolean => {
  const head = headOf(command);
  // 書いたファイルを道で走らせる形（`./date`）は、名前が同じでも別の命令
  if (/[\\/]/.test(command) && !/^\/(usr\/)?(local\/)?s?bin\//.test(command)) return false;
  // awk の式は、`system("…")` で命令を走らせられる
  return MAKES_NO_FOLDER.has(head) || (WRITERS.has(head) && !head.endsWith('awk')) || ['cd', 'pushd', 'popd', 'break', 'continue'].includes(head);
};
const headOf = (command: string): string => command.toLowerCase().replace(/^.*[\\/]/, '');

/** 殻の命令ではない中身のファイルの名前。殻に渡さなければ、書いた本文は命令として走らない。 */
const DOCUMENT = /\.(mdx?|txt|rst|html?|css|scss|xml|svg|csv|ya?ml|toml|[cm]?[jt]sx?|py|rb|go|rs|java|cs|cpp|[ch])$/i;

class Walk {
  private readonly root: string;
  private readonly realRoot: string;
  private readonly shell: ShellKind;
  private readonly ampersand: AmpersandKind;
  /** 書き込む先を全部集めるときの入れ物。無ければ、作業場の外への最初の書き込みを見つけた所で終える。 */
  private readonly writes: Map<string, CommandWrite> | undefined;
  /** 集めるときに、もう読んだ命令。 */
  private readonly visited = new Set<Node>();
  /** ヒアドキュメントの本文も、命令として読むか。 */
  private readsDocs = false;
  /** 道で走らせる命令の名前（`launchedBy`）。 */
  private launched: Set<string> | undefined;
  private reads = 0;
  /** 辿ったフォルダの、実際の場所。 */
  private readonly folders = new Map<string, string | undefined>();
  /** 走る scripts と、いま読んでいる scripts と、もう読んだもの。 */
  readonly scripts: ScriptRun[] = [];
  reading: ScriptRun | undefined;
  private readonly seen = new Set<string>();
  /** 読んだ package.json と、同じ命令の前の方が書き換えた物（写した元の道と、足した scripts）。 */
  private readonly packages = new Map<string, Package | undefined>();
  /** 在るのに読めない package.json の場所（ツールも、そこで止まる物。ツールは読む物なら、`giveUp` で止める）。 */
  private readonly broken = new Set<string>();
  private readonly replaced = new Map<string, string>();
  private readonly added = new Map<string, Record<string, string>>();
  private edits = 0;
  private deep = 0;
  private gaveUp = false;
  private found: string | undefined;
  private steps = 0;
  private calls = 0;
  /** フォルダを作るかもしれない命令が、ここまでに走ったか。`mkdir` は、作った道も分かる。 */
  private ran = false;
  private readonly made: string[] = [];
  /** ファイルを書く命令が、ここまでに在ったか。 */
  private wrote = false;
  private functions = new Map<string, { body: Node; called: boolean }>();
  /** 引数に出た語（関数の名前と照らす）。 */
  private readonly named = new Set<string>();
  /** 前に読んだ、フォルダの中の名前（`namesAt`）。 */
  private readonly listed = new Map<string, Set<string> | undefined>();
  /** ここまでの命令が入れた、git が読む環境変数（`NAME=値`。`export`・`declare`・値だけの行）。 */
  private gitEnv: string[] = [];
  /** ここまでの命令が書いた道（絶対の道）。同じ命令の中で書いたファイルを、後ろでパッチとして当てる形を見分ける（帳簿の B-087）。 */
  private readonly touched = new Set<string>();
  /** ここまでの命令が作ったリンク（名前の絶対の道 → 指す先の絶対の道）。後ろの書き込みを、リンクの先でも照らす（帳簿の B-091）。 */
  private readonly links = new Map<string, Set<string>>();
  /** `exit`・`return`・`break` で抜けた様子。 */
  private exits: World[] = [];
  private returns: World[] = [];
  private breaks: World[] = [];

  constructor(root: string, realRoot: string, shell: ShellKind, ampersand: AmpersandKind, writes?: Map<string, CommandWrite>) {
    this.root = root;
    this.realRoot = realRoot;
    this.shell = shell;
    this.ampersand = ampersand;
    this.writes = writes;
  }

  async find(script: Script): Promise<string | undefined> {
    const start: World = { cwd: this.root, homeDir: homedir(), stack: [], ok: true };
    await this.whole(script, [start], 0);
    // 命令としては呼ばれず、引数に名前が出た関数（`trap f EXIT`）は、走るものとして見る
    for (const [name, f] of [...this.functions]) if (!f.called && this.named.has(name)) await this.node(f.body, [start], 0);
    return this.found;
  }

  /** 1 つの命令の文字列（渡された命令・scripts の本文・ヒアドキュメントの本文も）の全部を走らせる。 */
  private async whole(script: Script, worlds: World[], depth: number): Promise<World[]> {
    const { readsDocs, launched } = this;
    const nodes = this.writes ? [...nodesOf(script)] : [];
    const commands = nodes.flatMap((n) => (n.type === 'simple' ? [unwrap(n.words).words] : []));
    this.readsDocs ||= commands.some(([head = '']) => !runsNothing(head));
    if (this.readsDocs) {
      // 外側の命令が、中で書いたファイルを走らせることも在る
      // 道で走らせるファイル（`./r`）を、同じ命令の中の、ほかの命令の出力で作っていれば（`cat t.md > r`）、どの本文が走るかを決められない
      const produced = new Set(nodes.flatMap((n) => (n.type === 'simple' && n.docs.length === 0 ? n.writes.map((path) => headOf(spelled(path))) : [])));
      const named = launchedBy(commands);
      const inside = named && [...named].some((name) => produced.has(name)) ? undefined : named;
      this.launched = !readsDocs ? inside : launched && inside && new Set([...launched, ...inside]);
    }
    const after = await this.script(script, worlds, depth);
    // 集めるときは、走らないので読まなかった所も、始めの場所で走るものとして読む
    for (const n of nodes) if (!this.visited.has(n)) await this.node(n, worlds.map((w) => ghost(w, depth)), depth);
    Object.assign(this, { readsDocs, launched });
    return after;
  }

  /** 並びを走らせる。`depth` は、並びの入れ子の深さ。最後の命令の成否は、残したまま返す（`if` の条件が見る）。 */
  private async script(script: Script, given: World[], depth: number): Promise<World[]> {
    let worlds = given;
    for (const [i, { parts, background }] of script.entries()) {
      if (i > 0) worlds = settle(worlds, depth);
      if (this.found !== undefined || worlds.length === 0) return worlds;
      worlds = background
        ? (await this.apart(worlds, (ws) => this.chain(parts, ws, depth))).map((w) => ({ ...w, ok: true }))
        : await this.chain(parts, worlds, depth);
    }
    return worlds;
  }

  /** `&&`・`||` で繋いだ並び。 */
  private async chain(parts: Part[], given: World[], depth: number): Promise<World[]> {
    let worlds = given;
    for (const { op, negate, pipe } of parts) {
      const runs = worlds.filter((w) => op === '' || w.ok === (op === '&&'));
      const rest = worlds.filter((w) => !runs.includes(w));
      let after = await this.pipe(pipe, op === '||' ? runs.map(real) : runs, depth);
      if (negate) after = after.map((w) => ({ ...w, ok: !w.ok }));
      worlds = merge([...after, ...rest]);
    }
    return worlds;
  }

  private async pipe(nodes: Node[], worlds: World[], depth: number): Promise<World[]> {
    if (worlds.length === 0) return [];
    if (nodes.length === 1) return this.node(nodes[0]!, worlds, depth);
    // パイプの中の移動は、その命令の中だけのもの。成否は、最後の命令で決まる
    for (const node of nodes.slice(0, -1)) await this.apart(worlds, (ws) => this.node(node, ws, depth));
    return this.apart(worlds, (ws) => this.node(nodes.at(-1)!, ws, depth));
  }

  /** 別の殻で走らせる（括弧・パイプ・`&`）。中で移っても、続きの場所は変わらない。`exit` も、中だけを終える。 */
  private async apart(worlds: World[], run: (worlds: World[]) => Promise<World[]>): Promise<World[]> {
    const out: World[] = [];
    for (const w of worlds) {
      if (this.narrow && out.length > 0) break;
      const { exits, functions } = this;
      this.exits = [];
      this.functions = new Map(functions);
      const after = [...await run([w]), ...this.exits];
      this.exits = exits;
      this.functions = functions;
      const main = after.filter((a) => a.fade === w.fade);
      out.push(...(main.length > 0 ? after : [w]).map((a) => ({ ...a, cwd: w.cwd, homeDir: w.homeDir, stack: w.stack })));
    }
    return merge(out);
  }

  private get narrow(): boolean { return this.reads > (this.writes ? MAX_COLLECTS : MAX_READS); }

  private async node(node: Node, given: World[], depth: number): Promise<World[]> {
    let worlds = given;
    if (worlds.length === 0 || this.found !== undefined || this.gaveUp) return worlds;
    if (this.calls + this.deep > 0 && (this.steps += 1) > MAX_STEPS) {
      if (this.deep > 0) this.giveUp('走らせる命令が多すぎて、読み切れません');
      return worlds;
    }
    this.reads += worlds.length;
    if (this.narrow) worlds = [worlds.find((w) => w.fade === undefined) ?? worlds[0]!];
    this.visited.add(node);
    for (const sub of node.subs) await this.apart(worlds, (ws) => this.script(sub, ws, depth + 1));
    if (this.readsDocs && !this.isDocument(node)) for (const { text } of node.docs) await this.apart(worlds, (ws) => this.whole(readShell(text, this.shell, this.ampersand), ws, depth + 1));
    if (node.writes.length > 0) this.wrote = true;
    for (const path of node.writes) for (const w of worlds) await this.check({ path, kind: 'content' }, w, []);
    switch (node.type) {
      case 'simple': {
        const out: World[] = [];
        for (const w of worlds) out.push(...await this.simple(node.words, w, depth));
        return merge(out);
      }
      case 'group': {
        const inside = (ws: World[]): Promise<World[]> => this.script(node.body, ws, depth + 1);
        return node.sub ? this.apart(worlds, inside) : inside(worlds);
      }
      case 'exist': return (await Promise.all(worlds.map(async (w) => outcomes(w, flip(await this.exists(node.path, w), node.negate), depth)))).flat();
      case 'if': {
        const out: World[] = [];
        for (const arm of node.arms) {
          const [yes, no] = part(await this.script(arm.test, worlds, depth + 1), depth, true);
          out.push(...await this.script(arm.body, yes, depth + 1));
          worlds = no;
        }
        // 条件の命令が失敗したときは、代わりに走るものが在るときだけ本筋にする
        if (node.otherwise) return merge([...out, ...await this.script(node.otherwise, worlds.map(real), depth + 1)]);
        return merge([...out, ...worlds.map((w) => ({ ...w, ok: true }))]);
      }
      case 'loop': {
        const { breaks } = this;
        const out: World[] = [];
        // 本体が場所を変えるループ（`touch q; cd ..`）は、2 回目からは、変わった場所で走る。まだ見ていない場所が出なくなるまで、
        // 回る数（`for i in 1 2` の 2。分からなければ上限）だけ、本体を読み直す（1 回分しか追わず、2 回目の外への書き込みを読み落としていた。帳簿の B-045）
        const seen = new Set(worlds.map(placeOf));
        const most = Math.max(1, Math.min(node.times ?? MAX_LOOP_PASSES, MAX_LOOP_PASSES));
        let enter = worlds;
        for (let pass = 0; pass < most && enter.length > 0 && this.found === undefined && !this.gaveUp; pass += 1) {
          this.breaks = [];
          const [yes, no] = node.test ? part(await this.script(node.test, enter, depth + 1), depth, !node.until) : [enter, []];
          const after = [...await this.script(node.body, yes, depth + 1), ...this.breaks];
          out.push(...after, ...no);
          enter = merge(after).filter((w) => !seen.has(placeOf(w)));
          for (const w of enter) seen.add(placeOf(w));
        }
        this.breaks = breaks;
        return merge(out.map((w) => ({ ...w, ok: true })));
      }
      case 'case': return this.cases(node, worlds, depth);
      case 'function': {
        if (worlds.some((w) => !w.ghost)) this.functions.set(node.name, { body: node.body, called: false });
        return worlds.map((w) => ({ ...w, ok: true }));
      }
    }
  }

  /** 本文を、殻の命令ではない中身のファイルに書くだけの命令か（`cat > README.md <<EOF`）。 */
  private isDocument(node: Node): boolean {
    if (node.type !== 'simple' || node.docs.length === 0 || node.writes.length === 0 || headOf(unwrap(node.words).words[0] ?? '') !== 'cat') return false;
    return node.writes.every((path) => DOCUMENT.test(path) && !isDynamic(path) && this.launched !== undefined && !this.launched.has(headOf(spelled(path))));
  }

  private async cases(node: Node & { type: 'case' }, given: World[], depth: number): Promise<World[]> {
    const word = spelled(node.word);
    const out: World[] = [];
    let left = given;
    let fallen: World[] = [];
    for (const { patterns, body, fall } of node.arms) {
      const known = !isDynamic(node.word) && !hasHome(node.word) && !patterns.some((p) => isDynamic(p) || hasHome(p));
      const hit = known && patterns.some((p) => globMatcher(p).test(word));
      const enter = known && !hit ? left.map((w) => ghost(w, depth)) : left;
      if (hit) left = left.map((w) => ghost(w, depth));
      const after = await this.script(body, merge([...enter, ...fallen]), depth + 1);
      if (fall) fallen = after;
      else { fallen = []; out.push(...after); }
    }
    return merge([...out, ...fallen, ...left.map((w) => ({ ...w, ok: true }))]);
  }

  private async simple(given: string[], w: World, depth: number): Promise<World[]> {
    const { words, dirs, assigned } = unwrap(given);
    let head = words[0] ?? '';
    let args = words.slice(1);
    if (this.shell === 'cmd') {
      head = head.replace(/^@/, '');
      const glued = CMD_GLUED.exec(head);
      if (glued) { head = glued[1]!; args.unshift(glued[2]!); }
    }
    for (const a of args) for (const name of a.split(/\s+/)) this.named.add(name);
    const f = this.functions.get(head);
    if (f) {
      f.called = true;
      // 同じ名前の関数の中から、元の命令を呼ぶ形（`rm() { command rm "$@"; }`）は、渡した語に書く
      if (this.writes && WRITERS.has(head)) await this.written(head, args, w, w.homeDir, dirs);
      if (this.calls >= MAX_CALLS) return [{ ...w, ok: true }];
      this.calls += 1;
      const { returns } = this;
      this.returns = [];
      const after = [...await this.node(f.body, [w], depth), ...this.returns];
      this.returns = returns;
      this.calls -= 1;
      return after;
    }
    head = head.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
    // `cmd /c "命令"`・`cmd /k "命令"` は、後ろの語を空白で繋いだ文を、cmd.exe の読み方で走らせる
    const told = head === 'cmd' ? args.findIndex((a) => /^\/[ck]$/i.test(spelled(a))) : -1;
    const passed = told >= 0 && told < args.length - 1 ? args.slice(told + 1).map((a) => spelled(a)).join(' ') : undefined;
    // `mklink` の旗（`/D`・`/H`・`/J`）は、指す先をどこから読むかを決めるので、残す
    if ((this.shell === 'cmd' || CMD_ONLY.has(head)) && head !== 'mklink') args = args.filter((a) => !CMD_FLAG.test(a));

    const sets = this.shell === 'cmd' && head === 'set';
    const declares = DECLARES.has(head) || sets;
    // cmd の `set 名前=値` は、行の残りの全部が値になる（`set GIT_EDITOR=cp evil .env` の値は、空白で切れない）
    const declared = !declares ? [] : sets ? [args.join(' ')] : args;
    const home = this.homeIn([...assigned, ...declared], w);
    if (head === '' || declares) {
      // git が読む環境変数は、後ろの git の命令のために覚える（`export GIT_WORK_TREE=../out; git …`。帳簿の B-088）
      this.gitEnv.push(...[...assigned, ...declared].map((a) => spelled(a)).filter((a) => GIT_ENV.test(a)));
      return [{ ...w, homeDir: home, ok: true }];
    }
    if (['cd', 'chdir', 'pushd', 'popd'].includes(head)) return this.move(head, args, w, depth);
    if (head === 'exit' || head === 'return' || head === 'break' || head === 'continue') {
      const list = head === 'exit' ? this.exits : head === 'return' ? this.returns : this.breaks;
      list.push({ ...w, ok: !/[1-9]/.test(args[0] ?? '') || head === 'break' || head === 'continue' });
      return [];
    }
    // git の書き込み先を変える環境変数（`GIT_WORK_TREE=../out git …`）は、選択肢で書いたのと同じに読む
    const gitEnv = head === 'git' ? [...this.gitEnv, ...assigned.map((a) => spelled(a)).filter((a) => GIT_ENV.test(a))] : [];
    for (const target of gitEnvWrites(gitEnv)) await this.check(target, { ...w, homeDir: home }, dirs);
    if (WRITERS.has(head)) await this.written(head, args, w, home, dirs, gitEnvOptions(gitEnv));
    if (this.found !== undefined) return [];
    if (head === 'git') await this.ranByGit(words, args, gitEnv, { ...w, homeDir: home }, dirs, depth);
    if (this.found !== undefined) return [];
    if (SHELLS.has(head) || head === 'eval') await this.shellText(words, head, args, { ...w, homeDir: home }, dirs, depth);
    else if (passed !== undefined) {
      const at = dirs.reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd);
      await this.runs({ via: this.reading?.via ?? spelled(words.join(' ')), dir: at, name: '', body: passed }, { ...w, homeDir: home }, depth, 'cmd');
    }
    else await this.packageScripts(words, head.replace(/\.(cmd|ps1)$/, ''), args, { ...w, homeDir: home }, dirs, depth);
    if (this.found !== undefined) return [];
    // フォルダを作らない命令（git の読むだけのサブコマンドも）の後ろの、無いフォルダへの `cd` は、失敗する
    const quiet = MAKES_NO_FOLDER.has(head) || (head === 'git' && GIT_MAKES_NO_FOLDER.has(gitSub(args)));
    if (!quiet && !w.ghost) this.ran = true;
    if (head === 'true' || head === ':') return outcomes(w, true, depth);
    if (head === 'false') return outcomes(w, false, depth);
    if (head === 'test' || head === '[' || head === '[[') return outcomes(w, await this.test(head === 'test' ? args : args.slice(0, -1), w), depth);
    return outcomes(w, ASKS.has(head) ? 'either' : 'likely', depth);
  }

  /**
   * git が走らせる命令（`git rebase --exec '…'`・`git -c alias.x='!…' x`・`GIT_EDITOR='…' git commit`）を、殻に渡した文と同じに読む
   * （帳簿の B-090）。何が走るかを読めない形（その場で渡す設定・git のプログラムを探すフォルダを変える形）は、書き換える先の分からない命令にする。
   */
  private async ranByGit(words: readonly string[], args: readonly string[], env: readonly string[], w: World, dirs: readonly string[], depth: number): Promise<void> {
    const runs = gitRuns(args.map((a) => spelled(a)), env);
    if (runs.unknown) await this.check({ path: UNKNOWN_WRITE, kind: 'name' }, w, dirs);
    const at = dirs.reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd);
    for (const body of runs.texts) {
      if (this.found !== undefined) return;
      await this.runs({ via: this.reading?.via ?? spelled(words.join(' ')), dir: at, name: '', body }, w, depth, 'sh');
    }
    for (const command of runs.commands) {
      if (this.found !== undefined) return;
      await this.simple(command, w, depth);
    }
  }

  /** 命令ごとの、書き込む先を見る。`pre` は、命令の名前のすぐ後ろに足す語（環境変数で書いた、git の前に付く選択肢）。 */
  private async written(head: string, args: readonly string[], w: World, home: string | undefined, dirs: readonly string[], pre: readonly string[] = []): Promise<void> {
    this.wrote ||= !w.ghost;
    const expanded: string[] = [...pre];
    // `$PWD` は、今いる場所の道（`cp backup/.env "$PWD"` の先を、変数のまま読んで、在るフォルダと読めなかった。帳簿の B-050）
    for (const a of args) for (const name of await this.expand(w.cwd === undefined ? a : withCwd(a, w.cwd), w)) expanded.push(name);
    for (const target of writesOf([head, ...expanded], w.cwd ?? this.root, GIT_READERS)) {
      if (this.writes ? target.repo : target.only === 'protected') continue;
      // 同じ命令の中で、前に書いたファイル（か、前に書いたフォルダの中のファイル）をパッチとして当てる形は、読んだ中身（書き換える前）では確かめられない
      if (this.writes && target.reads?.some((file) => [...this.touched].some((path) => file === path || file.startsWith(`${path}${sep}`)))) {
        await this.check({ path: UNKNOWN_WRITE, kind: 'name' }, w, dirs);
      }
      // 在るフォルダを作り直す形（`mkdir -p .git/hooks`）は、何も変えない
      if (this.writes && (head === 'mkdir' || head === 'md') && await this.folderAt(target, w, dirs) !== undefined) continue;
      await this.check(target, { ...w, homeDir: target.path.startsWith(COMMAND_HOME) ? home : w.homeDir }, dirs);
      if (target.names) await this.placed(target, target.names, w, dirs, COPIES.includes(head) ? 'content' : 'name');
      if (this.found !== undefined) return;
      if (head === 'mkdir' && w.cwd !== undefined && !w.ghost) this.made.push(resolve(w.cwd, this.pathOf(target.path, w)));
    }
    if (['cp', 'mv', 'copy', 'move'].includes(head) && !w.ghost) await this.replaces(expanded.filter((a) => !a.startsWith('-')), w);
    if (['ln', 'mklink', 'cp', 'mv', 'move', 'ren', 'rename'].includes(head)) await this.linked(head, expanded, w, dirs);
  }

  /**
   * この命令が作るリンクを覚える（帳簿の B-091）。`ln` と cmd の `mklink` は、名前と指す先。`mv`（cmd の `move`・`ren`）と、リンクをリンクのまま写す
   * `cp`（`-P`・`-d`・`-a`・`-R`）は、元がリンクなら、新しい名前も同じ先を指す。どちらの名前になるか決めきれない形は、両方を覚える（照らす道が増えるだけ）。
   */
  private async linked(head: string, args: readonly string[], w: World, dirs: readonly string[]): Promise<void> {
    const base = this.baseOf({ path: '', kind: 'name' }, w, dirs);
    const at = (word: string): string => resolve(base, this.pathOf(word, w));
    const point = (name: string, to: string): void => { this.links.set(name, (this.links.get(name) ?? new Set()).add(to)); };
    if (head === 'ln') {
      const call = linkCall(args);
      // シンボリックリンクの指す先は、リンクの在るフォルダから読む（`-r` とハードリンクは、今いる場所から）
      const make = (name: string, target: string): void => {
        const to = this.pathOf(target, w);
        point(name, call.fromCwd || isAbsolute(to) ? resolve(base, to) : resolve(dirname(name), to));
      };
      const last = call.rest.at(-1);
      if (last === undefined) return;
      if (call.into !== undefined) for (const target of call.rest) make(join(at(call.into), basename(at(target))), target);
      else if (call.rest.length === 1) make(join(base, basename(at(last))), last);
      else {
        // 最後の語が在るフォルダなら、その中に、元と同じ名前で作る。そうでなければ、最後の語が名前
        if (call.rest.length === 2) make(at(last), call.rest[0]!);
        if (!call.whole || call.rest.length > 2) for (const target of call.rest.slice(0, -1)) make(join(at(last), basename(at(target))), target);
      }
      return;
    }
    if (head === 'mklink') {
      // 名前が先で、指す先が後ろ。シンボリックリンク（`/D`・旗なし）の指す先は、リンクの在るフォルダから読み、
      // ジャンクション（`/J`）とハードリンク（`/H`）の指す先は、今いる場所から読む
      const [name, target] = mklinkCall(args);
      if (name === undefined || target === undefined) return;
      const to = this.pathOf(target, w);
      const fromCwd = args.some((a) => /^\/[hj]$/i.test(a));
      point(at(name), fromCwd || isAbsolute(to) ? resolve(base, to) : resolve(dirname(at(name)), to));
      return;
    }
    if (head === 'cp' && !args.some((a) => /^-[A-Za-z]*[PdaRr]/.test(a) || ['--no-dereference', '--archive', '--recursive'].includes(a))) return;
    const plain = args.filter((a) => !a.startsWith('-'));
    const to = plain.at(-1);
    if (to === undefined || plain.length < 2) return;
    for (const source of plain.slice(0, -1)) {
      const from = at(source);
      // cmd の `ren` の新しい名前は、元と同じフォルダの中
      for (const name of head === 'ren' || head === 'rename' ? [join(dirname(from), this.pathOf(to, w))] : [at(to), join(at(to), basename(from))]) {
        for (const target of this.links.get(from) ?? []) point(name, target);
        // 前から在る本物のリンク。指す先が相対の道なら、新しい場所から数え直される
        try {
          const text = await readlink(from);
          point(name, isAbsolute(text) ? text : resolve(dirname(name), text));
        } catch { /* 元がリンクでない・無い。覚える物は無い */ }
      }
    }
  }

  /**
   * 道が、同じ命令の中で作ったリンクを通るなら、リンクの先に読み替えた道（重ねたリンクも辿る）。リンクそのものを消す・置き換える形
   * （`follow` が偽で、道がリンクの名前そのもの）は、読み替えない。
   */
  private through(base: string, path: string, follow: boolean): string[] {
    if (this.links.size === 0) return [];
    const out = new Set<string>();
    const queue = [resolve(base, path)];
    for (let steps = 0; queue.length > 0 && steps < 64; steps += 1) {
      const at = queue.shift()!;
      for (const [name, targets] of this.links) {
        if ((at !== name || !follow) && !at.startsWith(`${name}${sep}`)) continue;
        for (const to of targets) {
          const next = resolve(to, relative(name, at));
          if (!out.has(next)) { out.add(next); queue.push(next); }
        }
      }
    }
    return [...out];
  }

  /** 在るフォルダの中へ置く形の、置いた先（`cp a/x dir` の `dir/x`）を見る。写す元がフォルダなら、中の物のうち、置く先にも在る物だけを見る。 */
  private async placed(target: WriteTarget, names: readonly string[], w: World, dirs: readonly string[], kind: 'content' | 'name'): Promise<void> {
    const folder = await this.folderAt(target, w, dirs);
    const at = resolve(this.baseOf(target, w, dirs), this.pathOf(target.path, w));
    // 移った先（まだ無いフォルダでも、移れたのなら在る）と、その親は、在るフォルダとして読む
    // （`npm test; cd nope; cp backup/.env .` の先を、無いフォルダと読んで、置いた先を見ていなかった。帳簿の B-050）
    const here = w.cwd !== undefined && !isDynamic(target.path) && (w.cwd === at || w.cwd.startsWith(`${at}${sep}`));
    if (folder === undefined && !here && !this.made.includes(at)) return;
    const inside = `${target.path.replace(/[\\/]+$/, '')}/`;
    for (const given of names) {
      const source = this.pathOf(given, w).replace(/\/+$/, '');
      const name = basename(source);
      const whole = /^\.{0,2}$/.test(name);
      if (!whole && !isDynamic(basename(given))) await this.check({ path: inside + name, kind, from: target.from ?? [] }, w, dirs);
      if (!this.writes || !target.tree || folder === undefined || isDynamic(given)) continue;
      const from = resolve(this.baseOf(target, w, dirs), source);
      for (const path of await overlap(from, whole ? folder : join(folder, name))) {
        await this.check({ path: inside + (whole ? '' : `${name}/`) + path, kind, from: target.from ?? [] }, w, dirs);
      }
    }
  }

  /** 書き込む道が、在るフォルダなら、その場所。 */
  private async folderAt(target: WriteTarget, w: World, dirs: readonly string[]): Promise<string | undefined> {
    const path = this.pathOf(target.path, w);
    const at = isDynamic(target.path) || this.elsewhere(path) ? undefined : await landing(this.baseOf(target, w, dirs), path, true);
    return at !== undefined && await isFolder(at) ? at : undefined;
  }

  /** 命令が package.json の scripts か、渡された命令を走らせるなら、その本文を、走る場所で読む。 */
  private async packageScripts(words: readonly string[], tool: string, args: readonly string[], w: World, dirs: readonly string[], depth: number): Promise<void> {
    if (!PACKAGE_TOOLS.has(tool)) return;
    const { scriptCalls } = await import('./package-calls.ts');
    // 命令が受け取る語にしてから読む（殻が広げる `*`・`~`・`$PWD`）
    if (scriptCalls(tool, args).length === 0 && !args.some((a) => hasGlob(a) || isDynamic(a))) return;
    const here = w.cwd === undefined ? undefined : await landing(w.cwd, '.', true);
    const plain: string[] = [];
    for (const a of args) {
      for (const name of await this.expand(here === undefined ? a : withCwd(a, here), w)) plain.push(spelled(withHome(name, w.homeDir ?? '~')));
    }
    const via = this.reading?.via ?? spelled(words.join(' '));
    for (const call of scriptCalls(tool, plain)) {
      const at = [...dirs, ...(call.dir === undefined ? [] : [call.dir])].reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd) ?? this.root;
      // package.json の場所は、リンクと短い名前を辿った本当の道で持つ。フォルダを指した語（`npm install ./`・`--filter ./packages/b`）を道にする基も、
      // 同じ綴りにそろえる（Windows の一時のフォルダは `RUNNER~1` のような短い名前で渡り、綴りのままでは同じ場所と読めなかった）
      const cwds = [await landing(at, '.', true) ?? at, ...(w.cwd === undefined ? [] : [here ?? w.cwd])];
      if (call.inner && !call.choose) {
        // `npm explore 包み -- 命令` は、npm の根の node_modules/包み で走る。全体（`-g`）の物は、作業場の外に在る
        const places = call.under === undefined ? [at]
          : call.elsewhere ? [join(dirname(this.realRoot), call.under)] : (await this.npmRoots(at, call.up === true)).map((dir) => join(dir, call.under!));
        for (const dir of places) {
          await this.runs({ via, dir, name: '', body: this.textOf(call.inner) }, w, depth);
          if (this.found !== undefined || this.gaveUp) return;
        }
      } else {
        for (const pkg of await this.packagesOf(call, at, cwds, via)) {
          if (call.edit) {
            if (!w.ghost) this.edited(() => this.added.set(pkg.dir, { ...this.added.get(pkg.dir), ...call.edit }));
            continue;
          }
          if (call.inner) await this.runs({ via, dir: pkg.dir, name: '', body: this.textOf(call.inner) }, w, depth);
          for (const pick of call.picks?.(pkg, { cwds, member: pkg.member }) ?? []) {
            const body = pick.body ?? (Object.hasOwn(pkg.scripts, pick.name) ? pkg.scripts[pick.name] : undefined);
            if (typeof body !== 'string') continue;
            await this.runs({ via, dir: pkg.dir, name: pick.name, body: [body, ...(pick.args ?? []).map((a) => this.quoted(a))].join(' ') }, w, depth);
            if (this.found !== undefined || this.gaveUp) return;
          }
        }
      }
      if (this.found !== undefined || this.gaveUp) return;
    }
  }

  /**
   * npm が根と見るフォルダの候補。`--prefix` を書いていれば、その先。無ければ、今いる場所から作業場の根までの、package.json か node_modules の在る
   * フォルダの全部（作業場のほかのパッケージの中では、npm は、作業場の根を使う。どれになるかを決めずに、全部で読む）。無ければ、今いる場所。
   */
  private async npmRoots(at: string, up: boolean): Promise<string[]> {
    const start = await landing(at, '.', true) ?? at;
    if (!up) return [start];
    const found: string[] = [];
    for (let dir = start; ; dir = dirname(dir)) {
      if (await isFolder(join(dir, 'node_modules')) || await landingExists(join(dir, 'package.json'))) found.push(dir);
      if (dir === this.realRoot || dir === dirname(dir)) break;
    }
    return found.length > 0 ? found : [start];
  }

  /** `sh -c '命令'`・`eval 命令` の中の命令を読む。 */
  private async shellText(words: readonly string[], head: string, args: readonly string[], w: World, dirs: readonly string[], depth: number): Promise<void> {
    let text = head === 'eval' ? args.join(' ') : undefined;
    for (let i = 0, given = false; head !== 'eval' && i < args.length; i += 1) {
      const a = args[i]!;
      if (!/^[-+]./.test(a)) { if (given) text = a; break; }
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) given = true;
      if (/^[-+][A-Za-z]*[oO]$/.test(a)) i += 1;
    }
    const at = dirs.reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd);
    if (text !== undefined) await this.runs({ via: this.reading?.via ?? spelled(words.join(' ')), dir: at, name: '', body: spelled(text) }, w, depth, head === 'eval' ? this.shell : 'sh');
  }

  /** 本文を、`dir` で走る命令として読む。 */
  private async runs(run: { via: string; name: string; dir: string | undefined; body: string }, w: World, depth: number, shell: ShellKind = this.shell): Promise<void> {
    const cwd = run.dir === undefined ? undefined : await landing(run.dir, '.', true);
    const dir = cwd === undefined ? '' : relative(this.realRoot, cwd);
    const key = JSON.stringify([dir, run.name, run.body, w.homeDir ?? 0, w.ghost ?? false, this.edits]);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const { reading, functions, returns, breaks } = this;
    const name = [reading?.name, run.name].filter(Boolean).join(' → ');
    this.reading = { via: run.via, name, dir, body: run.body };
    this.scripts.push(this.reading);
    if (this.deep >= MAX_DEEP) { this.giveUp('scripts が、深く繋がりすぎています'); return; }
    Object.assign(this, { functions: new Map(), returns: [], breaks: [] });
    this.deep += 1;
    await this.apart([{ ...w, cwd: cwd && resolve(this.root, dir), stack: [] }], (ws) => this.whole(readShell(run.body, shell, this.ampersand), ws, depth + 1));
    this.deep -= 1;
    // 見つけたときは、どの scripts かを残す
    if (this.found === undefined) Object.assign(this, { reading, functions, returns, breaks });
  }

  /** 本文を確かめられない。続きは読まずに、訳を残す。 */
  private giveUp(unsure: string, run = this.reading): void {
    this.gaveUp = true;
    this.scripts.push({ via: '', name: '', dir: '', ...run, body: '', unsure });
  }

  /** 命令が使う `dir` のファイルを、ツールは読むのに、ここでは読めない。どのフォルダの物かが分かるように、作業場からの道で言う。 */
  private unreadable({ file, unread }: { file: string; unread: string }, dir: string, via: string): void {
    const from = [this.realRoot, this.root].map((root) => relative(root, file)).find((path) => !path.startsWith('..') && !isAbsolute(path));
    this.giveUp(`${(from ?? file).split(sep).join('/')}${unread}`, { via: this.reading?.via ?? via, name: this.reading?.name ?? '', dir: relative(this.realRoot, dir), body: '', file: true });
  }

  /** 命令に渡した語を、殻が同じ語に読む綴りにする。 */
  private quoted(word: string): string {
    if (/^[\w@%+=:,./-]+$/.test(word)) return word;
    if (this.shell === 'cmd') return /^[\w@+=:,./\\-]+$/.test(word) ? word : `"${word}"`;
    return `'${word.replaceAll("'", "'\\''")}'`;
  }

  private textOf(inner: { words: string[] } | { text: string }): string {
    return 'text' in inner ? inner.text : inner.words.map((a) => this.quoted(a)).join(' ');
  }

  /** `cp e.json package.json` の後は、写した元を package.json として読む。 */
  private async replaces([from, to, ...more]: readonly string[], w: World): Promise<void> {
    if (from === undefined || to === undefined || more.length > 0 || w.cwd === undefined) return;
    const target = this.moved(w, to);
    const source = this.moved(w, from);
    if (target === undefined || source === undefined || await this.escapes(w.cwd, source, 'content')) return;
    const folder = basename(target) === 'package.json' ? dirname(target) : basename(source) === 'package.json' && await isFolder(target) ? target : undefined;
    const dir = folder === undefined ? undefined : await landing(folder, '.', true);
    if (dir !== undefined) this.edited(() => this.replaced.set(dir, source));
  }

  private edited(change: () => void): void {
    change();
    this.edits += 1;
    this.packages.clear();
  }

  /** `dir` の package.json。作業場の外の物（リンクで外を指すものも）は読まない。 */
  /** 同じ命令の前の方で、`dir` の package.json（pnpm の package.json5・package.yaml も）を、書き換えたか。 */
  private async rewrote(dir: string): Promise<boolean> {
    for (const path of this.touched) {
      if (MANIFEST.test(basename(path)) && (await landing(dirname(path), '.', true) ?? dirname(path)) === dir) return true;
    }
    return false;
  }

  private async packageAt(dir: string, { tool, edit, inner, choose, only }: ScriptCall, via: string): Promise<Package | undefined> {
    // 同じ命令の前の方で、ここの package.json を書き換えていれば（`cat > package.json <<E`・`sed -i`）、走るときの scripts は、今のファイルとは違う。
    // 写す・動かす形（`cp e.json package.json`）は、書き換えた後の物を読めるので、除く（読んだ中身で通していた。帳簿の B-050）
    if (!inner && !edit && !this.replaced.has(dir) && await this.rewrote(dir)) {
      this.unreadable({ file: join(dir, 'package.json'), unread: ' は、同じ命令の前の方で書き換えているので、走るときの scripts を確かめられません。先に書き換えてから、次の命令で走らせてください' }, dir, via);
      return undefined;
    }
    const key = JSON.stringify([dir, ['pnpm', 'bun', 'node'].includes(tool) ? tool : '']);
    if (!this.packages.has(key)) {
      const from = this.replaced.get(dir);
      let got = await this.escapes(dir, 'package.json', 'content') ? undefined : (from && await readPackage(dir, tool, from)) || await readPackage(dir, tool);
      if (got !== undefined && got !== 'stopped' && 'unread' in got) {
        // scripts を書き換えるだけの命令（`bun pm pkg set`）は、何も走らせない。後ろで走らせる所で止める
        if (edit) { this.edited(() => this.added.set(dir, { ...this.added.get(dir), ...edit })); return undefined; }
        // 渡された命令を走らせるだけか、その名前の scripts が在りえなければ、scripts は走らない
        if (inner || (!choose && only !== undefined && !this.added.has(dir) && neverNames(got.text, only))) return { dir, name: undefined, scripts: {}, deps: [], workspaces: undefined, blind: true };
        this.unreadable(got, dir, via);
        return undefined;
      }
      if (got === 'stopped') { this.broken.add(dir); got = undefined; }
      this.packages.set(key, got && { ...got, scripts: { ...got.scripts, ...this.added.get(dir) } });
    }
    return this.packages.get(key);
  }

  /** 命令が scripts を走らせるパッケージ。 */
  private async packagesOf(call: ScriptCall, at: string, cwds: string[], via: string): Promise<Array<Package & { member: boolean }>> {
    const start = await landing(at, '.', true);
    if (start === undefined || await this.escapes(at, '.', 'content')) return [];
    const parents = [start];
    while (parents.at(-1) !== this.realRoot && parents.at(-1) !== dirname(parents.at(-1)!)) parents.push(dirname(parents.at(-1)!));
    let near: Package | undefined;
    for (const dir of call.up ? parents : [start]) {
      near = await this.packageAt(dir, call, via);
      // npm は、node_modules の在るフォルダで探すのをやめる
      if (near || this.gaveUp || this.broken.has(dir) || (call.tool === 'npm' && await isFolder(join(dir, 'node_modules')))) break;
    }
    if (this.gaveUp) return [];
    if (!call.choose) return near ? [{ ...near, member: false }] : [];

    let root = near;
    let folders: string[] | { unread: string } = [];
    /** 中に package.json の名前が 1 つも無かったフォルダ（探すときに、中を読んで分かった物） */
    const bare = new Set<string>();
    let listed = false;
    // 渡された命令を走らせる場所を選べなければ、在るパッケージの全部で走ると見る
    let every = false;
    for (const dir of parents.slice(near ? parents.indexOf(near.dir) : 0)) {
      // pnpm の並びは pnpm-workspace.yaml に在る。それの無い親のフォルダの package.json は、pnpm も見ない
      const patterns = await workspacePatterns(call.tool === 'pnpm' ? undefined : await this.packageAt(dir, call, via), dir, call.tool);
      if (!patterns) continue;
      every = 'unread' in patterns && call.inner !== undefined;
      if ('unread' in patterns && !every) { this.unreadable(patterns, dir, via); break; }
      const wanted = 'unread' in patterns ? ['**'] : patterns;
      const pkg = await this.packageAt(dir, call, via);
      folders = await workspaceFolders(dir, wanted, call.tool, bare);
      if (!Array.isArray(folders)) break;
      listed = !near || near.dir === dir || folders.includes(near.dir);
      if (listed) root = pkg ?? { dir, name: undefined, scripts: {}, deps: [], workspaces: wanted };
      else folders = [];
      break;
    }
    // bun は、命令が走るフォルダから下だけを見る
    if (Array.isArray(folders) && !listed && call.loose) folders = await workspaceFolders(call.tool === 'bun' ? start : near?.dir ?? start, ['**'], '', bare);
    if (!Array.isArray(folders)) { this.giveUp(folders.unread, { via, name: '', dir: '', body: '', ...this.reading }); return []; }
    root ??= { dir: start, name: undefined, scripts: {}, deps: [], workspaces: undefined };
    // 同じ命令の前の方が、package.json を書いたフォルダ。今は中に無くても、走るときには在る
    const written = new Set<string>();
    for (const path of this.touched) if (MANIFEST.test(basename(path))) written.add(await landing(dirname(path), '.', true) ?? dirname(path));
    const members: Package[] = [];
    for (const dir of folders) {
      // 中に package.json の名前が無いフォルダは、パッケージではない。1 つずつ読みに行かない（数千個で、判定が秒の単位になる。帳簿の B-064）
      if (bare.has(dir) && !written.has(dir) && !this.replaced.has(dir) && !this.added.has(dir)) continue;
      const pkg = await this.packageAt(dir, call, via);
      if (pkg && pkg.dir !== root.dir) members.push(pkg);
    }
    if (this.gaveUp) return [];
    const inside = near === undefined || near.dir === root.dir ? root : members.find((m) => m.dir === near.dir) ?? near;
    // pnpm は、作業場をまとめて走らせる形では、同じフォルダの 2 つのファイルのうち、1 つを読む時と違う方を読む。どちらかを決めずに止める
    const twin = call.tool === 'pnpm' ? [root, inside, ...members].find((pkg) => pkg.twin !== undefined) : undefined;
    if (twin) {
      const where = relative(this.realRoot, twin.dir).split(sep).join('/');
      this.giveUp(`${where === '' ? '作業場の根' : where} に ${twin.twin} の両方が在り、pnpm がどちらの scripts を走らせるかを、決められません`, { via, name: '', dir: '', body: '', ...this.reading });
      return [];
    }
    every ||= call.inner !== undefined && [root, inside, ...members].some((pkg) => pkg.blind);
    const chosen = every ? [...new Set([root, inside, ...members])] : call.choose({ root, near: inside, members, cwds, listed });
    return chosen.map((pkg) => ({ ...pkg, member: pkg !== root && listed }));
  }

  /** `HOME=値` の後の利用者のフォルダ。値を読めなければ undefined。 */
  private homeIn(assigned: readonly string[], w: World): string | undefined {
    const given = assigned.findLast((a) => a.startsWith('HOME='))?.slice(5);
    if (given === undefined || this.shell === 'cmd') return w.homeDir;
    if (isDynamic(given) || (w.homeDir === undefined && (hasHome(given) || given.startsWith('~')))) return undefined;
    return spelled(withHome(given, w.homeDir ?? '')).replace(/^~(?=\/|$)/, () => w.homeDir ?? '');
  }

  private async move(head: string, args: string[], w: World, depth: number): Promise<World[]> {
    const to = args.filter((a) => !/^-(-|[LPe@]+)$/.test(a));
    let cwd: string | undefined;
    let { stack } = w;
    if (head === 'popd') { cwd = stack.at(-1); stack = stack.slice(0, -1); }
    // 引数の無い cd は、sh では利用者のフォルダへ移り、cmd では今の場所を出すだけ
    else if (to.length === 0) cwd = head === 'pushd' ? undefined : this.shell === 'cmd' ? w.cwd : w.homeDir;
    else cwd = this.moved(w, this.shell === 'cmd' ? to.join(' ') : (await this.expand(to[0]!, w))[0]!);
    if (head === 'pushd') stack = [...stack, w.cwd];
    const there = { ...w, cwd, stack };
    if (cwd === undefined) return [{ ...there, ok: true }, ...outcomes(w, 'likely', depth).slice(1)];
    if (await isFolder(cwd)) return [{ ...there, ok: true }];
    // 起きない方では、在るものとして追う（`[ -d x ] && { cd x; …; }`）
    if (w.ghost) return [{ ...there, ok: true }];
    // 無いフォルダへの `cd` は失敗し、続きは元の場所で走る
    return this.makes(cwd) ? [{ ...there, ok: true }, { ...fading(w, depth), ok: false }] : [{ ...w, ok: false }, { ...ghost(there, depth), ok: true }];
  }

  /** まだ無いフォルダを、前の命令が作るかもしれないか。 */
  private makes(folder: string): boolean {
    return this.ran || this.made.some((m) => m === folder || m.startsWith(`${folder}${sep}`));
  }

  /** 移った先。行き先を読めない（`cd -`・変数）なら undefined で、そのあとの相対の道は、作業場から見る。 */
  private moved(w: World, given: string): string | undefined {
    const word = w.cwd === undefined ? given : withCwd(given, w.cwd);
    if (word === '-' || isDynamic(word) || (w.homeDir === undefined && hasHome(word))) return undefined;
    const to = this.pathOf(word, w);
    return isAbsolute(to) ? resolve(to) : w.cwd === undefined ? undefined : resolve(w.cwd, to);
  }

  /** `test`・`[`・`[[` の成否。読めるのは、在るかを見る形と、決まった文字列を比べる形だけ。 */
  private async test(args: readonly string[], w: World): Promise<Outcome> {
    if (args[0] === '!' && args.length > 1) return flip(await this.test(args.slice(1), w), true);
    const [a, b, c] = args;
    if (args.length === 2 && /^-[def]$/.test(a!)) return this.exists(b, w, a === '-e' ? undefined : a === '-d');
    if (args.some((x) => isDynamic(x) || hasHome(x) || hasGlob(x))) return 'either';
    if (args.length === 0) return false;
    if (args.length === 1) return a !== '';
    if (args.length === 2 && a === '-n') return b !== '';
    if (args.length === 2 && a === '-z') return b === '';
    if (args.length === 3 && (b === '=' || b === '==')) return a === c;
    if (args.length === 3 && b === '!=') return a !== c;
    return 'either';
  }

  /** 道が在るか（`folder` を渡せば、フォルダか・普通のファイルかも）。無くても、前の命令が作るかもしれなければ、在ると見る。 */
  private async exists(path: string | undefined, w: World, folder?: boolean): Promise<Outcome> {
    const at = path === undefined || hasGlob(path) ? undefined : this.moved(w, path);
    if (at === undefined) return 'either';
    const s = await stat(at).catch((e: unknown) => (isAbsent(e) ? undefined : 'unreadable' as const));
    if (s === 'unreadable') return 'either';
    if (s) return folder === undefined || (folder ? s.isDirectory() : s.isFile());
    return this.makes(at) || (folder !== true && this.wrote) ? 'likely' : false;
  }

  /** 引用符の無い `*`・`?`・`[…]` を、在る名前に広げる。何にも当たらなければ、殻と同じで綴りのまま。 */
  private async expand(word: string, w: World): Promise<string[]> {
    if (!hasGlob(word) || isDynamic(word) || w.cwd === undefined || (w.homeDir === undefined && hasHome(word))) return [word];
    const names = withHome(word, w.homeDir ?? '').split('/');
    let heads = [''];
    for (const [i, name] of names.entries()) {
      const last = i === names.length - 1;
      if (!hasGlob(name)) { heads = heads.map((h) => (last ? h + name : `${h}${name}/`)); continue; }
      const like = globMatcher(name);
      const next: string[] = [];
      for (const h of heads) {
        const base = isAbsolute(h) ? h : join(w.cwd, h || '.');
        // 途中の区切りは、頭の点を書いたときだけ `.`・`..` にも当たる。最後の区切りの `..` は、消す命令も動かす命令も断る
        const all = [...(last ? [] : ['.', '..']), ...await namesIn(base)];
        for (const n of all) if (next.length < MAX_NAMES && n.startsWith('.') === name.startsWith('.') && like.test(n)) next.push(last ? h + n : `${h}${n}/`);
      }
      heads = next;
    }
    const there: string[] = [];
    // 型の後ろに名前が続く形（`di*/f.txt`）は、在るものだけ
    for (const h of heads) if (hasGlob(names.at(-1)!) || await landingExists(isAbsolute(h) ? h : join(w.cwd, h))) there.push(h);
    return there.length > 0 ? there : [word];
  }

  /** 語を、この機械の道にする。cmd の読み方では `\` が区切りで、ドライブの付いた道は（Windows でない機械でも）絶対の道。 */
  private pathOf(word: string, w: World): string {
    const p = spelled((w.homeDir === undefined ? word : withHome(word, w.homeDir)).replace(COMMAND_HOME, () => w.homeDir ?? COMMAND_HOME));
    if (this.shell !== 'cmd') return p;
    const slashed = p.replace(/\\/g, '/');
    return sep === '/' && /^[A-Za-z]:/.test(slashed) ? `/${slashed}` : slashed;
  }

  /** 書き込む道が作業場の外なら、`found` に入れる。集めるときは、中の道も `writes` に入れる。 */
  private async check(target: WriteTarget, w: World, dirs: readonly string[], wide = false): Promise<void> {
    if (this.found !== undefined || (!this.writes && target.path === UNKNOWN_WRITE) || SINK.test(spelled(target.path))) return;
    const base = this.baseOf(target, w, dirs);
    const path = this.pathOf(w.cwd === undefined ? target.path : withCwd(target.path, w.cwd), w);
    if (target.path !== UNKNOWN_WRITE) this.touched.add(resolve(base, path));
    // bash は、波括弧の並び（`touch {a,../q}`）を、語ごとに広げる。/bin/sh が bash の機械では広がるので、広げた名前でも照らす
    if (!wide && this.shell !== 'cmd' && target.path !== UNKNOWN_WRITE) for (const path of braced(target.path)) await this.check({ ...target, path }, w, dirs, true);
    if (this.writes) await this.collect(this.writes, target, base, path);
    else if (await this.escapes(base, path, target.kind)) this.found = spelled(target.path);
    if (target.path === UNKNOWN_WRITE) return;
    // 同じ命令の中で作ったリンクを通る道は、リンクの先でも照らす（読むときには、リンクがまだ無い）
    for (const real of this.through(base, path, target.kind !== 'name')) {
      if (this.found !== undefined) return;
      if (this.writes) await this.collect(this.writes, { ...target, path: real }, base, real);
      else if (await this.escapes(base, real, target.kind)) this.found = spelled(target.path);
    }
  }

  /** 道を読み始める場所（`git -C`・`sudo -D` で移った先）。 */
  private baseOf(target: WriteTarget, w: World, dirs: readonly string[]): string {
    return [...dirs, ...(target.from ?? [])].reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd) ?? this.root;
  }

  private async collect(writes: Map<string, CommandWrite>, { path: given, kind, gone }: WriteTarget, base: string, path: string): Promise<void> {
    if (given === '') return;
    const script = this.reading;
    const said = spelled(given);
    const key = JSON.stringify([given, kind, base, path, script === undefined ? -1 : this.scripts.lastIndexOf(script), gone ?? false]);
    if (writes.has(key)) return;
    if (given === UNKNOWN_WRITE) { writes.set(key, { path: given, kind, script }); return; }
    const at = this.elsewhere(path) ? undefined : await this.landed(base, path, kind !== 'name');
    const link = at !== undefined && kind === 'name' && await isSymlink(at);
    // フォルダごと消す・名前を変える形（`rm -r keys`・`mv keys k2`）は、中のファイルも変わる（帳簿の B-050）
    const held = gone && at !== undefined && !link && await isFolder(at) ? await filesIn(at, this.realRoot) : undefined;
    writes.set(key, {
      // scripts の本文の綴りは、package.json の場所から繋ぐ。区切りは `/` に揃える（Windows で、断る文に `..\.env` と出ていた）
      path: script && !isAbsolute(said) ? join(script.dir, said).split(sep).join('/') : said, kind, script,
      ...(at === undefined ? {} : { place: toDisplayPath(this.realRoot, at), link, same: !link && script === undefined && base === this.root }),
      ...(held === undefined ? {} : { inside: held.files, ...(held.more ? { crowded: true as const } : {}) }),
    });
  }

  /**
   * `landing` と同じ場所。同じフォルダの名前を並べた命令で、フォルダを何度も辿らない。フォルダに無い名前は、辿らずに、その名前のまま返す
   * （無い名前を 1 つずつ辿ると、名前の多い命令で遅い。帳簿の B-051）。
   */
  private async landed(base: string, path: string, follow: boolean): Promise<string | undefined> {
    const name = basename(path);
    if (/^\.{0,2}$/.test(name) || !path.endsWith(name)) return landing(base, path, follow);
    const key = JSON.stringify([base, dirname(path)]);
    if (!this.folders.has(key)) this.folders.set(key, await landing(base, dirname(path), true));
    const folder = this.folders.get(key);
    if (folder === undefined) return undefined;
    if (!follow || (PLAIN_NAME.test(name) && !DEVICE_NAME.test(name) && (await this.namesAt(folder))?.has(name.toLowerCase()) === false)) return join(folder, name);
    return landing(folder, name, true);
  }

  /** フォルダの中の名前（小文字に揃えた物）。読めないフォルダは undefined（中に何が在るか分からないので、名前ごとに辿る）。 */
  private async namesAt(folder: string): Promise<Set<string> | undefined> {
    if (!this.listed.has(folder)) {
      this.listed.set(folder, await readdir(folder).then((names) => new Set(names.map((n) => n.normalize('NFC').toLowerCase())), () => undefined));
    }
    return this.listed.get(folder);
  }

  /** 別の機械の道（`\\server\…`）か。辿ると相手につなぎに行くので、綴りだけで決める。 */
  private elsewhere(path: string): boolean {
    return this.shell === 'cmd' && path.startsWith('//') && !/^[\\/]{2}/.test(this.root);
  }

  private async escapes(base: string, path: string, kind: WriteTarget['kind']): Promise<boolean> {
    if (this.elsewhere(path)) return true;
    const at = await this.landed(base, path, kind !== 'name');
    if (at === undefined) return true;
    const rel = relative(this.realRoot, at);
    // `...` を外と読むのは、末尾の点を落とす Windows だけ（sh では、ただの名前）
    if (!(this.shell === 'cmd' ? outsideRel(rel) : isAbsolute(rel) || rel.split(sep)[0] === '..')) return false;
    // 「その中へ置く」形は、在るフォルダのときだけ（ファイルやまだ無い名前なら、その名前そのものになる）
    return kind !== 'into' || isFolder(at);
  }
}

/** フォルダの中の名前。読めないフォルダは、殻も広げられず、cp も写せないので、空と読む。 */
const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => []); // no-fake: ignore（訳は上の行）
const isFolder = (path: string): Promise<boolean> => stat(path).then((s) => s.isDirectory(), () => false);
/** scripts を書くファイルの名前（pnpm の package.json5・package.yaml も）。 */
const MANIFEST = /^package\.(?:json5?|ya?ml)$/i;
/** フォルダの中を数える上限。 */
const MAX_INSIDE = 100_000;
/**
 * フォルダの中のファイル（作業場からの道）。リンクは辿らない。依存の包みの入るフォルダ（node_modules）の中は、利用者のファイルではないので、数えない。
 * 中の物が MAX_INSIDE を超えるか、読めないフォルダが在れば、そこでやめて、`more` を立てる（確かめられなかった）。
 */
async function filesIn(dir: string, root: string): Promise<{ files: string[]; more: boolean }> {
  const files: string[] = [];
  const queue = basename(dir) === 'node_modules' ? [] : [dir];
  for (let seen = 0; queue.length > 0;) {
    const at = queue.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      // 読めないフォルダは、中を確かめられない（「無い」とは読まない）
      return { files, more: true };
    }
    for (const entry of entries) {
      if ((seen += 1) > MAX_INSIDE) return { files, more: true };
      if (!entry.isDirectory()) files.push(toDisplayPath(root, join(at, entry.name)));
      else if (entry.name !== 'node_modules') queue.push(join(at, entry.name));
    }
  }
  return { files, more: false };
}
/** リンクそのものも「在る」と数える（消せるので）。 */
const landingExists = async (path: string): Promise<boolean> => (await readdir(resolve(path, '..')).catch((): string[] => [])).includes(basename(path)) || stat(path).then(() => true, () => false);

/** 道で走らせる命令（`./x`）の名前の全部。殻に文を渡しうる命令や、名前を変えてから走らせる形が在れば、読み切れないので undefined。 */
function launchedBy(commands: ReadonlyArray<readonly string[]>): Set<string> | undefined {
  const heads = commands.map(([head = '']) => head);
  if (heads.some((h) => SHELLS.has(headOf(h)) || TEXT_RUNNERS.has(headOf(h)) || isDynamic(h) || hasGlob(h))) return undefined;
  const names = heads.filter((h) => /[\\/]/.test(h)).map((h) => headOf(spelled(h)));
  return names.length > 0 && heads.some((h) => ['cp', 'mv', 'ln', 'install', 'tee', 'dd'].includes(headOf(h))) ? undefined : new Set(names);
}

/** 写す元のフォルダと置く先のフォルダの、両方に在るファイル（置く先からの道）。 */
async function overlap(from: string, to: string, prefix = '', left = { names: MAX_NAMES }): Promise<string[]> {
  const there = new Set(await namesIn(to));
  const out: string[] = [];
  for (const name of await namesIn(from)) {
    if (!there.has(name) || (left.names -= 1) < 0) continue;
    if (await isFolder(join(from, name))) out.push(...await overlap(join(from, name), join(to, name), `${prefix}${name}/`, left));
    else out.push(prefix + name);
  }
  return out;
}

/** 走ったので、本筋になる（起きないと分かっている方は、そのまま）。 */
function real(w: World): World {
  if (w.ghost) return w;
  const { fade: _, ...rest } = w;
  return rest;
}
const fading = (w: World, depth: number): World => ({ ...w, fade: Math.min(w.fade ?? depth, depth) });
/** 様子の、場所だけを比べる鍵（ループの次の回が、前と違う場所で始まるかを見る）。 */
const placeOf = (w: World): string => JSON.stringify([w.cwd ?? 0, w.homeDir ?? 0, w.stack.map((s) => s ?? 0), w.fade ?? -1, w.ghost ?? false]);

/** いちばん外の、最初の波括弧の並び（`pre{a,b}post`）を 1 段だけ広げた語。並びが無ければ空。コンマの無い `{a}` と、数の並び（`{1..3}`）は、広がらない。 */
function bracedOnce(word: string): string[] {
  for (let open = word.indexOf('{'); open >= 0; open = word.indexOf('{', open + 1)) {
    const commas: number[] = [];
    for (let i = open, level = 0; i < word.length; i += 1) {
      const c = word[i]!;
      if (c === '{') level += 1;
      else if (c === ',' && level === 1) commas.push(i);
      else if (c === '}' && (level -= 1) === 0) {
        if (commas.length === 0) break;
        const cuts = [open, ...commas, i];
        return cuts.slice(0, -1).map((at, n) => word.slice(0, open) + word.slice(at + 1, cuts[n + 1]) + word.slice(i + 1));
      }
    }
  }
  return [];
}

/**
 * bash の波括弧の並びを、入れ子も後ろの並びも、全部広げた語（広がらない語なら空）。数の並びは、フォルダを変えないので、広げない。
 * 広げる数は MAX_NAMES まで（普通の命令では届かない）。超えた分は、広げきらない綴りのまま返す。
 */
function braced(word: string): string[] {
  const out: string[] = [];
  const queue = [word];
  for (let steps = 0; queue.length > 0 && steps < MAX_NAMES * 4 && out.length + queue.length <= MAX_NAMES; steps += 1) {
    const next = queue.shift()!;
    const parts = bracedOnce(next);
    if (parts.length > 0) queue.push(...parts);
    else if (next !== word) out.push(next);
  }
  return [...out, ...queue.filter((w) => w !== word)];
}
const ghost = (w: World, depth: number): World => ({ ...fading(w, depth), ghost: true });
const flip = (o: Outcome, negate: boolean): Outcome => (!negate || o === 'either' ? o : o === 'likely' ? 'either' : !o);

/** 成否の分かれた様子。 */
function outcomes(w: World, outcome: Outcome, depth: number): World[] {
  if (outcome === 'either') return [{ ...w, ok: true }, { ...w, ok: false }];
  if (outcome === 'likely') return [{ ...w, ok: true }, { ...fading(w, depth), ok: false }];
  return [{ ...w, ok: outcome }, { ...ghost(w, depth), ok: !outcome }];
}

/** 条件の成否で分ける。条件の中で生まれた本筋でない様子は、本体の間は残し、`if` を抜けたら消す。 */
function part(worlds: World[], depth: number, want: boolean): [yes: World[], no: World[]] {
  const lifted = worlds.map((w) => (w.fade === undefined ? w : { ...w, fade: Math.min(w.fade, depth) }));
  return [lifted.filter((w) => w.ok === want).map((w) => ({ ...w, ok: true })), lifted.filter((w) => w.ok !== want)];
}

/** 並びの 1 つを終えた後の様子。本筋が残っていなければ（成功した方が `exit` した）、失敗した方を本筋にする。 */
function settle(worlds: World[], depth: number): World[] {
  const kept = worlds.filter((w) => w.fade === undefined || w.fade < depth);
  return merge(kept.length > 0 ? kept : worlds.filter((w) => !w.ghost).map(real));
}

function merge(worlds: World[]): World[] {
  const seen = new Map<string, World>();
  for (const w of worlds) seen.set(JSON.stringify([w.cwd ?? 0, w.homeDir ?? 0, w.stack.map((s) => s ?? 0), w.ok, w.fade ?? -1, w.ghost ?? false]), w);
  return [...seen.values()].slice(0, MAX_WORLDS);
}
