/**
 * 命令（run_command）が、作業場の外へ書くかを見る（規則 `workspace-boundary`。帳簿の B-033）。
 *
 * 命令は走らせず、殻が進む順に、いまのフォルダと成否を追う。`npm run x` のように package.json の scripts を走らせる
 * 命令は、その本文も、package.json の場所で走る命令として読む（帳簿の B-034）。成否が分かるのは、`true`・`false`・`cd`・ファイルが在るかの
 * `test` だけで、ほかの命令は成功すると見る。`grep` や変数を見る `test` のように、どちらにもなる命令は、両方を追う。
 */
import { readdir, stat } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { landing, outsideRel } from '../agent/tools/paths.ts';
import {
  COMMAND_HOME, globMatcher, hasGlob, hasHome, isDynamic, readShell, spelled, withHome,
  type AmpersandKind, type Node, type Part, type Script, type ShellKind,
} from './shell-words.ts';
import { isAbsent } from './put-back.ts';
import { readScripts, scriptCall } from './package-scripts.ts';
import { UNKNOWN_WRITE, WRITERS, options, writesOf, type WriteTarget } from './command-writes.ts';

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
/** 成功と失敗のどちらにもなる命令（調べるための命令）。 */
const ASKS = new Set(['((', 'cmp', 'diff', 'grep', 'read', 'which']);

/** `*` を広げる数・追う様子の数と、関数の中で読む命令の数・呼び出しの深さの上限。普通の命令では届かない。 */
const MAX_NAMES = 2000;
const MAX_WORLDS = 32;
const MAX_STEPS = 5000;
const MAX_CALLS = 20;

/** package.json の scripts の 1 つを、命令が走らせるところ。 */
export interface ScriptRun {
  /** 走らせた命令（`npm test`）。 */
  via: string;
  /** scripts の名前。本文の中で別の scripts を走らせていれば、順に繋ぐ（`test → leak`）。 */
  name: string;
  /** package.json の場所（作業場からの道。作業場の根なら空）と、本文。 */
  dir: string;
  body: string;
}

/** 殻の、ある時点の様子。成否が分かれると、様子も分かれる。 */
interface World {
  /** いまのフォルダ。行き先を読めない所へ移った後は undefined で、相対の道は綴りのまま作業場から見る。 */
  cwd: string | undefined;
  /** 利用者のフォルダ。読めない値を `HOME` に入れた後は undefined。 */
  home: string | undefined;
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

/** `outsideWriteTarget` の道と、scripts の本文が書くものなら、その scripts。 */
export async function outsideWrite(
  command: string, root: string, shell: ShellKind = process.platform === 'win32' ? 'cmd' : 'sh', ampersand: AmpersandKind = ampersandOf(),
): Promise<{ path: string; script: ScriptRun | undefined } | undefined> {
  const walk = new Walk(root, await landing(root, root, true) ?? root, shell, ampersand);
  const path = await walk.find(readShell(command, shell, ampersand));
  return path === undefined ? undefined : { path, script: walk.reading };
}

/** 命令が走らせる package.json の scripts の全部（守るファイルの決まりが、本文の書き込み先を照らす）。 */
export async function scriptRuns(
  command: string, root: string, shell: ShellKind = process.platform === 'win32' ? 'cmd' : 'sh', ampersand: AmpersandKind = ampersandOf(),
): Promise<ScriptRun[]> {
  const walk = new Walk(root, await landing(root, root, true) ?? root, shell, ampersand, true);
  await walk.find(readShell(command, shell, ampersand));
  return walk.scripts;
}

class Walk {
  private readonly root: string;
  private readonly realRoot: string;
  private readonly shell: ShellKind;
  private readonly ampersand: AmpersandKind;
  /** 書き込む先を見ずに、走る scripts を集めるだけか（外への書き込みを見つけた所で終えると、残りの scripts を読まない）。 */
  private readonly listing: boolean;
  /** 走る scripts と、いま読んでいる scripts と、もう読んだもの。 */
  readonly scripts: ScriptRun[] = [];
  reading: ScriptRun | undefined;
  private readonly seen = new Set<string>();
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
  /** `exit`・`return`・`break` で抜けた様子。 */
  private exits: World[] = [];
  private returns: World[] = [];
  private breaks: World[] = [];

  constructor(root: string, realRoot: string, shell: ShellKind, ampersand: AmpersandKind, listing = false) {
    this.root = root;
    this.realRoot = realRoot;
    this.shell = shell;
    this.ampersand = ampersand;
    this.listing = listing;
  }

  async find(script: Script): Promise<string | undefined> {
    const start: World = { cwd: this.root, home: homedir(), stack: [], ok: true };
    await this.script(script, [start], 0);
    // 命令としては呼ばれず、引数に名前が出た関数（`trap f EXIT`）は、走るものとして見る
    for (const [name, f] of [...this.functions]) if (!f.called && this.named.has(name)) await this.node(f.body, [start], 0);
    return this.found;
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
      const { exits, functions } = this;
      this.exits = [];
      this.functions = new Map(functions);
      const after = [...await run([w]), ...this.exits];
      this.exits = exits;
      this.functions = functions;
      const main = after.filter((a) => a.fade === w.fade);
      out.push(...(main.length > 0 ? after : [w]).map((a) => ({ ...a, cwd: w.cwd, home: w.home, stack: w.stack })));
    }
    return merge(out);
  }

  private async node(node: Node, given: World[], depth: number): Promise<World[]> {
    let worlds = given;
    if (worlds.length === 0 || this.found !== undefined) return worlds;
    if (this.calls > 0 && (this.steps += 1) > MAX_STEPS) return worlds;
    for (const sub of node.subs) await this.apart(worlds, (ws) => this.script(sub, ws, depth + 1));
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
        this.breaks = [];
        const [yes, no] = node.test ? part(await this.script(node.test, worlds, depth + 1), depth, !node.until) : [worlds, []];
        const out = [...await this.script(node.body, yes, depth + 1), ...this.breaks, ...no];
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
    if (this.shell === 'cmd' || CMD_ONLY.has(head)) args = args.filter((a) => !CMD_FLAG.test(a));

    const home = this.homeIn([...assigned, ...(head === 'export' ? args : [])], w);
    if (head === '' || head === 'export') return [{ ...w, home, ok: true }];
    if (['cd', 'chdir', 'pushd', 'popd'].includes(head)) return this.move(head, args, w, depth);
    if (head === 'exit' || head === 'return' || head === 'break' || head === 'continue') {
      const list = head === 'exit' ? this.exits : head === 'return' ? this.returns : this.breaks;
      list.push({ ...w, ok: !/[1-9]/.test(args[0] ?? '') || head === 'break' || head === 'continue' });
      return [];
    }
    if (WRITERS.has(head)) {
      this.wrote ||= !w.ghost;
      const expanded: string[] = [];
      for (const a of args) for (const name of await this.expand(a, w)) expanded.push(name);
      for (const target of writesOf([head, ...expanded], w.cwd ?? this.root)) {
        if (target.only === 'protected') continue;
        await this.check(target, { ...w, home: target.path.startsWith(COMMAND_HOME) ? home : w.home }, dirs);
        if (this.found !== undefined) return [];
        if (head === 'mkdir' && w.cwd !== undefined && !w.ghost) this.made.push(resolve(w.cwd, this.pathOf(target.path, w)));
      }
    }
    await this.packageScripts(words, head, args, { ...w, home }, dirs, depth);
    if (this.found !== undefined) return [];
    if (!MAKES_NO_FOLDER.has(head) && !w.ghost) this.ran = true;
    if (head === 'true' || head === ':') return outcomes(w, true, depth);
    if (head === 'false') return outcomes(w, false, depth);
    if (head === 'test' || head === '[' || head === '[[') return outcomes(w, await this.test(head === 'test' ? args : args.slice(0, -1), w), depth);
    return outcomes(w, ASKS.has(head) ? 'either' : 'likely', depth);
  }

  /** 命令が package.json の scripts を走らせるなら、その本文を、package.json の場所で走らせる。 */
  private async packageScripts(words: readonly string[], head: string, args: readonly string[], w: World, dirs: readonly string[], depth: number): Promise<void> {
    const call = scriptCall(head.replace(/\.cmd$/, ''), args);
    if (!call || this.calls >= MAX_CALLS) return;
    const at = [...dirs, ...(call.dir === undefined ? [] : [call.dir])].reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd);
    // 作業場の外の package.json は読まない（リンクで外を指すものも）
    if (at === undefined || await this.escapes(at, 'package.json', 'content')) return;
    const cwd = await landing(at, '.', true);
    if (cwd === undefined) return;
    const dir = relative(this.realRoot, cwd);
    const scripts = await readScripts(cwd);
    if (!scripts || scripts === 'unreadable') return;
    const { reading, functions, returns, breaks } = this;
    for (const name of call.names(scripts)) {
      const body = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
      const key = JSON.stringify([dir, name, w.home ?? 0, w.ghost ?? false]);
      if (typeof body !== 'string' || this.seen.has(key)) continue;
      this.seen.add(key);
      this.reading = { via: reading?.via ?? spelled(words.join(' ')), name: reading ? `${reading.name} → ${name}` : name, dir, body };
      this.scripts.push(this.reading);
      Object.assign(this, { functions: new Map(), returns: [], breaks: [] });
      this.calls += 1;
      await this.apart([{ ...w, cwd: resolve(this.root, dir), stack: [] }], (ws) => this.script(readShell(body, this.shell, this.ampersand), ws, depth + 1));
      this.calls -= 1;
      // 見つけたときは、どの scripts かを残す
      if (this.found !== undefined) return;
    }
    Object.assign(this, { reading, functions, returns, breaks });
  }

  /** `HOME=値` の後の利用者のフォルダ。値を読めなければ undefined。 */
  private homeIn(assigned: readonly string[], w: World): string | undefined {
    const given = assigned.findLast((a) => a.startsWith('HOME='))?.slice(5);
    if (given === undefined || this.shell === 'cmd') return w.home;
    if (isDynamic(given) || (w.home === undefined && (hasHome(given) || given.startsWith('~')))) return undefined;
    return spelled(withHome(given, w.home ?? '')).replace(/^~(?=\/|$)/, () => w.home ?? '');
  }

  private async move(head: string, args: string[], w: World, depth: number): Promise<World[]> {
    const to = args.filter((a) => !/^-(-|[LPe@]+)$/.test(a));
    let cwd: string | undefined;
    let { stack } = w;
    if (head === 'popd') { cwd = stack.at(-1); stack = stack.slice(0, -1); }
    // 引数の無い cd は、sh では利用者のフォルダへ移り、cmd では今の場所を出すだけ
    else if (to.length === 0) cwd = head === 'pushd' ? undefined : this.shell === 'cmd' ? w.cwd : w.home;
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
  private moved(w: World, word: string): string | undefined {
    if (word === '-' || isDynamic(word) || (w.home === undefined && hasHome(word))) return undefined;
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
    if (!hasGlob(word) || isDynamic(word) || w.cwd === undefined || (w.home === undefined && hasHome(word))) return [word];
    const names = withHome(word, w.home ?? '').split('/');
    let heads = [''];
    for (const [i, name] of names.entries()) {
      const last = i === names.length - 1;
      if (!hasGlob(name)) { heads = heads.map((h) => (last ? h + name : `${h}${name}/`)); continue; }
      const like = globMatcher(name);
      const next: string[] = [];
      for (const h of heads) {
        const base = isAbsolute(h) ? h : join(w.cwd, h || '.');
        // 途中の区切りは、頭の点を書いたときだけ `.`・`..` にも当たる。最後の区切りの `..` は、消す命令も動かす命令も断る
        const all = [...(last ? [] : ['.', '..']), ...await readdir(base).catch(() => [])];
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
    const p = spelled((w.home === undefined ? word : withHome(word, w.home)).replace(COMMAND_HOME, () => w.home ?? COMMAND_HOME));
    if (this.shell !== 'cmd') return p;
    const slashed = p.replace(/\\/g, '/');
    return sep === '/' && /^[A-Za-z]:/.test(slashed) ? `/${slashed}` : slashed;
  }

  /** 書き込む道が作業場の外なら、`found` に入れる。 */
  private async check(target: WriteTarget, w: World, dirs: readonly string[]): Promise<void> {
    if (this.listing || this.found !== undefined || target.path === UNKNOWN_WRITE || SINK.test(spelled(target.path))) return;
    const base = [...dirs, ...(target.from ?? [])].reduce((cwd: string | undefined, dir) => this.moved({ ...w, cwd }, dir), w.cwd) ?? this.root;
    const path = this.pathOf(target.path, w);
    if (await this.escapes(base, path, target.kind)) this.found = spelled(target.path);
  }

  private async escapes(base: string, path: string, kind: WriteTarget['kind']): Promise<boolean> {
    // 別の機械の道（`\\server\…`）は、辿ると相手につなぎに行くので、綴りだけで決める
    if (this.shell === 'cmd' && path.startsWith('//') && !/^[\\/]{2}/.test(this.root)) return true;
    const at = await landing(base, path, kind !== 'name');
    if (at === undefined) return true;
    const rel = relative(this.realRoot, at);
    // `...` を外と読むのは、末尾の点を落とす Windows だけ（sh では、ただの名前）
    if (!(this.shell === 'cmd' ? outsideRel(rel) : isAbsolute(rel) || rel.split(sep)[0] === '..')) return false;
    // 「その中へ置く」形は、在るフォルダのときだけ（ファイルやまだ無い名前なら、その名前そのものになる）
    return kind !== 'into' || isFolder(at);
  }
}

const isFolder = (path: string): Promise<boolean> => stat(path).then((s) => s.isDirectory(), () => false);
/** リンクそのものも「在る」と数える（消せるので）。 */
const landingExists = async (path: string): Promise<boolean> => (await readdir(resolve(path, '..')).catch((): string[] => [])).includes(basename(path)) || stat(path).then(() => true, () => false);

/** 走ったので、本筋になる（起きないと分かっている方は、そのまま）。 */
function real(w: World): World {
  if (w.ghost) return w;
  const { fade: _, ...rest } = w;
  return rest;
}
const fading = (w: World, depth: number): World => ({ ...w, fade: Math.min(w.fade ?? depth, depth) });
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
  for (const w of worlds) seen.set(JSON.stringify([w.cwd ?? 0, w.home ?? 0, w.stack.map((s) => s ?? 0), w.ok, w.fade ?? -1, w.ghost ?? false]), w);
  return [...seen.values()].slice(0, MAX_WORLDS);
}
