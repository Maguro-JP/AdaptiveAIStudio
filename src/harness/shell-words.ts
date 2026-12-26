/**
 * 命令の文字列を、殻（`/bin/sh` か cmd.exe）の読み方で 1 字ずつ読む。
 *
 * 引用符と `\` を正規表現で消して読んでいたので、`"…\"…>…"` の中の `>` をリダイレクトと読んで普通の命令を止め、
 * 引用符の外の `\"` を引用符と読んで外への書き込みを通していた（帳簿の B-033）。
 * 書き込み先を照らすためだけのもので、命令は走らせず、変数も展開しない（利用者のフォルダだけは、私用領域の 1 字に置き換える）。
 */

/** 殻の種類。`sh` は `/bin/sh -c`、`cmd` は cmd.exe（`src/agent/shell-exec.ts` の `spawnPlan` が選ぶ方）。 */
export type ShellKind = 'sh' | 'cmd';

/** 命令の並び。`background` は、`&` で裏へ回す並び（中でフォルダを移っても、続きの場所は変わらない）。 */
export type Script = Step[];
export interface Step { parts: Part[]; background: boolean }
/** `&&`・`||` で繋いだ 1 つ分（パイプの並び）。`negate` は、頭の `!`。 */
export interface Part { op: '' | '&&' | '||'; negate: boolean; pipe: Node[] }

interface Common {
  /** リダイレクトで書く道。 */
  writes: string[];
  /** 語の中で走る命令（`$( )`・バッククォート・`>( )`）。`"…"` の中の物も、その場で走るので入れる。 */
  subs: Script[];
  /** ヒアドキュメントの本文。命令ではないが、殻に渡せば（`sh <<EOF`）命令になる。 */
  docs: Doc[];
}
/** 本文は、行の終わりの後ろで読む（読むまでは空）。 */
interface Doc { text: string }

export type Node = Common & (
  | { type: 'simple'; words: string[] }
  /** `( … )`（`sub`）と `{ … }`。cmd の括弧は、フォルダの移動を中に留めないので `{ … }` と同じ。 */
  | { type: 'group'; sub: boolean; body: Script }
  | { type: 'if'; arms: Array<{ test: Script; body: Script }>; otherwise?: Script }
  /** `test` の無いものは `for`。 */
  /** `times` は、回る数が書いてあるときの数（`for i in a b` の 2）。 */
  | { type: 'loop'; test?: Script; until: boolean; body: Script; times?: number }
  | { type: 'case'; word: string; arms: Array<{ patterns: string[]; body: Script; fall: boolean }> }
  | { type: 'function'; name: string; body: Node }
  /** cmd の `if` の条件。`exist` は `if exist x` の x（ほかの条件では undefined）。 */
  | { type: 'exist'; path: string | undefined; negate: boolean }
);

/** 殻が利用者のフォルダに置き換える綴り。語の中では私用領域の 1 字にしておき、道にするときと人に見せるときに戻す。 */
const HOME_FORMS = ['~', '$HOME', '${HOME}', '%USERPROFILE%', '%HOMEDRIVE%%HOMEPATH%'];
const HOME_BASE = 0xe000;
const HOME_MARK = /[\ue000-\ue004]/g;
const homeMark = (form: string): string => String.fromCharCode(HOME_BASE + HOME_FORMS.indexOf(form));
/** 走るときに中身が決まる所の頭（変数の `$`・`%`、命令の置き換え）。引用符や `\` で外した、ただの文字の `$` と分ける。 */
const LIVE_DOLLAR = '\ue010';
const LIVE_PERCENT = '\ue011';
/** 在るファイルの名前に広がる `*`・`?`・`[`。引用符や `\` で外したものと分ける。 */
const GLOB_FORMS = '*?[';
const GLOB_MARK = /[\ue020-\ue022]/;
const [ANY, ONE, SET] = ['\ue020', '\ue021', '\ue022'] as const;

/** 命令が読む利用者のフォルダ（`git config --global` の書く先）。`HOME=x git …` では、語の中の `~` と違う所になる。 */
export const COMMAND_HOME = '\ue012';

/** 私用領域の字を、書かれていた綴りに戻す。 */
export function spelled(word: string): string {
  return word.replace(HOME_MARK, (c) => HOME_FORMS[c.charCodeAt(0) - HOME_BASE]!)
    .replace(/[\ue020-\ue022]/g, (c) => GLOB_FORMS[c.charCodeAt(0) - 0xe020]!)
    .replaceAll(LIVE_DOLLAR, '$').replaceAll(LIVE_PERCENT, '%').replaceAll(COMMAND_HOME, '~');
}

/** 利用者のフォルダを表す字を、その道に置き換える。ほかの私用領域の字は残す。 */
export function withHome(word: string, home: string): string {
  return word.replace(HOME_MARK, () => home);
}

/** 今のフォルダを表す `$PWD` を、その道に置き換える。 */
export function withCwd(word: string, cwd: string): string {
  return word.replace(/\ue010(?:PWD(?!\w)|\{PWD\})/g, () => cwd);
}

/** 利用者のフォルダを表す字が在るか。 */
export function hasHome(word: string): boolean {
  return word.search(HOME_MARK) >= 0;
}

/** 走るときに中身が決まる語か（利用者のフォルダは読めるので含めない）。 */
export function isDynamic(word: string): boolean {
  return word.includes(LIVE_DOLLAR) || word.includes(LIVE_PERCENT);
}

/** 在るファイルの名前に広がる語か。 */
export function hasGlob(word: string): boolean {
  return GLOB_MARK.test(word);
}

/** `*`・`?`・`[…]` の型（道の 1 区切り、`case` の選び）を、名前と照らす形にする。 */
export function globMatcher(pattern: string): RegExp {
  const literal = (text: string): string => spelled(text).replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]!;
    if (c === ANY) out += '.*';
    else if (c === ONE) out += '.';
    else if (c === SET) {
      const m = /^([!^]?)(\]?(?:\[:\w+:\]|[^\]])*)\]/.exec(pattern.slice(i + 1).replaceAll(SET, '[')); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      if (!m) { out += '\\['; continue; }
      const names: Record<string, string> = { alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', xdigit: '0-9A-Fa-f' };
      const body = m[2]!.replace(/[\\\]^[]/g, '\\$&').replace(/\\\[:(\w+):\\\]/g, (_, name: string) => names[name] ?? '');
      out += `[${m[1] ? '^' : ''}${body}]`;
      i += m[0].length;
    } else out += literal(c);
  }
  // 逆順の範囲（`[z-a]`）は、何にも当たらない
  try { return new RegExp(`^${out}$`, 's'); } catch { return /$^/; }
}

/** 並びの中の命令の全部（入れ子と、呼ばれていない関数の中も）。 */
export function* nodesOf(script: Script): Generator<Node> {
  for (const { parts } of script) for (const { pipe } of parts) for (const node of pipe) yield* nodesIn(node);
}
function* nodesIn(node: Node): Generator<Node> {
  yield node;
  for (const sub of node.subs) yield* nodesOf(sub);
  if (node.type === 'function') { yield* nodesIn(node.body); return; }
  if (node.type === 'group' || node.type === 'loop') yield* nodesOf(node.body);
  if (node.type === 'loop' && node.test) yield* nodesOf(node.test);
  if (node.type !== 'if' && node.type !== 'case') return;
  for (const arm of node.arms) {
    if ('test' in arm) yield* nodesOf(arm.test);
    yield* nodesOf(arm.body);
  }
  if (node.type === 'if' && node.otherwise) yield* nodesOf(node.otherwise);
}

/** 入れ子（`$( $( … ) )`・括弧・`if`）を読む深さの上限。これより深い所の括弧と予約語は、読み飛ばす。 */
const MAX_DEPTH = 50;

/**
 * 殻で読み方の違う所。`&>` は、bash では両方の出力のリダイレクト、dash では「裏へ回す `&`」と `>`。命令の頭の `((` は、bash では計算、
 * dash では入れ子の括弧（中の命令が走る）。
 */
export type AmpersandKind = 'bash' | 'dash';

/** 命令を読む。読み切れない形（閉じていない括弧など）でも、投げずに読めた所までを返す。 */
export function readShell(command: string, shell: ShellKind, ampersand: AmpersandKind = 'bash'): Script {
  return shell === 'cmd' ? new CmdReader(command).script(NONE) : new ShReader(command, ampersand, 0).script(NONE);
}

const NONE: ReadonlySet<string> = new Set();
const ends = (...words: string[]): ReadonlySet<string> => new Set(words);

type Token =
  | { kind: 'word'; text: string; bare: boolean; subs: Script[] }
  /** `path` の無いものは、読むだけ・向け先。 */
  | { kind: 'redirect'; path?: string; subs: Script[]; doc?: Doc }
  /** 繋ぎと括弧。空は、文字列の終わり。 */
  | { kind: 'op'; text: string; at: number };

/** 命令の頭に来たら、命令ではなく構文の一部になる語。 */
const OPENERS = new Set(['{', 'if', 'while', 'until', 'for', 'case', 'function']);
const CLOSERS = new Set(['}', 'then', 'elif', 'else', 'fi', 'do', 'done', 'esac']);

/** 並び・`&&`・パイプの組み立て。sh と cmd で同じ。 */
abstract class Reader {
  protected i = 0;
  protected src: string;
  private held: Token | undefined;

  constructor(src: string) { this.src = src; }

  protected abstract lex(): Token;
  protected abstract command(): Node;

  protected peek(): Token { return this.held ??= this.lex(); }
  protected take(): Token { const t = this.peek(); this.held = undefined; return t; }
  /** 次の語が、引用符の無いこの語（か、この繋ぎ）か。 */
  protected at(text: string): boolean {
    const t = this.peek();
    return t.kind === 'op' ? t.text === text : t.kind === 'word' && t.bare && t.text === text;
  }

  /** `stop` の語か繋ぎ（命令の頭に来たもの）の手前まで読む。 */
  script(stop: ReadonlySet<string>): Script {
    const steps: Script = [];
    for (;;) {
      const t = this.peek();
      if (t.kind === 'op' && t.text === '') return steps;
      if (t.kind !== 'redirect' && (t.kind === 'op' || t.bare) && stop.has(t.text)) return steps;
      // 区切りと、対の無い `)`・`;;`
      if (t.kind === 'op' && t.text !== '(') { this.take(); continue; }
      const parts = this.parts(stop);
      const background = this.at('&');
      steps.push({ parts, background });
    }
  }

  private parts(stop: ReadonlySet<string>): Part[] {
    const parts: Part[] = [];
    let op: Part['op'] = '';
    for (;;) {
      const part: Part = { op, negate: false, pipe: [] };
      while (this.at('!')) { this.take(); part.negate = !part.negate; }
      for (;;) {
        part.pipe.push(this.command());
        if (!this.at('|')) break;
        this.take();
        this.lines();
      }
      parts.push(part);
      const next = this.at('&&') ? '&&' : this.at('||') ? '||' : undefined;
      if (next === undefined) return parts;
      op = next;
      this.take();
      this.lines();
      if (this.at('') || [...stop].some((word) => this.at(word))) return parts;
    }
  }

  /** 繋ぎの後ろの改行を飛ばす。 */
  protected lines(): void {
    while (this.at('\n')) this.take();
  }
}

/** bash の `$'…'` の中で、名前で書く逃がし。 */
const ANSI_C: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/**
 * bash の `$'…'` の中の、`at` に在る 1 つ（逃がしなら、戻した字）と、その長さ。`\x2e`・`\056`・`\u002e` は `.` になる
 * （戻さずに読んでいたので、`rm $'\x2eenv'` を、.env を消す命令と読めなかった。帳簿の B-050）。知らない逃がしは、`\` ごと残す。
 */
function ansiC(src: string, at: number): [text: string, length: number] {
  if (src[at] !== '\\') return [src[at]!, 1];
  const rest = src.slice(at + 1, at + 10);
  const c = rest[0];
  if (c === undefined) return ['\\', 1];
  if (Object.hasOwn(ANSI_C, c)) return [ANSI_C[c]!, 2];
  const coded = rest.match(/^x([0-9a-fA-F]{1,2})/) ?? rest.match(/^u([0-9a-fA-F]{1,4})/) ?? rest.match(/^U([0-9a-fA-F]{1,8})/);
  if (coded) return [String.fromCodePoint(Math.min(parseInt(coded[1]!, 16), 0x10ffff)), coded[0].length + 1];
  const octal = rest.match(/^[0-7]{1,3}/);
  if (octal) return [String.fromCodePoint(parseInt(octal[0], 8) & 0xff), octal[0].length + 1];
  if (c === 'c' && rest[1] !== undefined) return [String.fromCodePoint(rest[1].charCodeAt(0) & 0x1f), 3];
  return [`\\${c}`, 2];
}

class ShReader extends Reader {
  private readonly ampersand: AmpersandKind;
  private depth: number;
  private bodies: Array<{ delimiter: string; tabs: boolean; quoted: boolean; doc: Doc }> = [];
  /** `[[ … ]]` の中。`>` は比べる演算子で、`&&`・`|`・括弧も命令の繋ぎではない。 */
  private test = false;
  /** `((` の閉じを探して見つからなかった回数（探すたびに終わりまで読むので、上限を置く）。 */
  private misses = 0;
  private joins = 0;

  constructor(src: string, ampersand: AmpersandKind, depth: number) {
    super(src);
    this.ampersand = ampersand;
    this.depth = depth;
  }

  private nested(stop: ReadonlySet<string>): Script {
    const { test } = this;
    this.test = false;
    this.depth += 1;
    const body = this.script(stop);
    this.depth -= 1;
    this.test = test;
    return body;
  }

  protected command(): Node {
    const node: Common = { writes: [], subs: [], docs: [] };
    // 深すぎる入れ子の始まりと、場所の違う予約語は、読み飛ばす
    for (;;) {
      const t = this.peek();
      if (t.kind === 'op' && t.text === '(' && this.depth >= MAX_DEPTH) this.take();
      else if (t.kind === 'word' && t.bare && (CLOSERS.has(t.text) || (this.depth >= MAX_DEPTH && OPENERS.has(t.text)))) this.take();
      else break;
    }
    const t = this.peek();
    if (t.kind === 'op' && t.text === '(') {
      const end = this.src[t.at + 1] === '(' && this.ampersand === 'bash' ? this.arithmeticEnd(t.at) : -1;
      this.take();
      if (end >= 0) {
        this.arithmetic(end, node.subs);
        return this.redirects({ ...node, type: 'simple', words: ['(('] });
      }
      const body = this.nested(ends(')'));
      this.take();
      return this.redirects({ ...node, type: 'group', sub: true, body });
    }
    if (t.kind !== 'word' || !t.bare) return this.simple(node, []);
    if (t.text === 'time') {
      // bash の `time { …; }`。命令の前の `time` は、前に付く命令として読む
      this.take();
      const next = this.peek();
      const compound = next.kind === 'op' ? next.text === '(' : next.kind === 'word' && next.bare && OPENERS.has(next.text);
      return compound ? this.command() : this.simple(node, ['time']);
    }
    if (!OPENERS.has(t.text)) return this.simple(node, []);
    this.take();
    switch (t.text) {
      case '{': return this.redirects({ ...node, type: 'group', sub: false, body: this.until('}') });
      case 'if': {
        const arms: Array<{ test: Script; body: Script }> = [];
        for (;;) {
          const test = this.until('then');
          arms.push({ test, body: this.nested(ends('elif', 'else', 'fi')) });
          if (!this.at('elif')) break;
          this.take();
        }
        const more = this.at('else');
        this.take();
        return this.redirects({ ...node, type: 'if', arms, ...(more ? { otherwise: this.until('fi') } : {}) });
      }
      case 'for': {
        const at = this.peek();
        if (at.kind === 'op' && at.text === '(') {
          const end = this.arithmeticEnd(at.at);
          if (end >= 0) { this.take(); this.arithmetic(end, node.subs); }
        }
        const listed: string[] = [];
        while (this.peek().kind !== 'op' && !this.at('do')) {
          const w = this.take();
          if (w.kind === 'word') { node.subs.push(...w.subs); listed.push(w.text); }
        }
        this.until('do');
        // `for 名前 in 語…` は、語の数だけ回る。走るときに決まる語（変数・`*`・波括弧）が在れば、数は分からない
        const given = listed[1] === 'in' ? listed.slice(2) : undefined;
        const times = given?.every((w) => !isDynamic(w) && !hasGlob(w) && !w.includes('{')) ? given.length : undefined;
        return this.redirects({ ...node, type: 'loop', until: false, body: this.until('done'), ...(times === undefined ? {} : { times }) });
      }
      case 'case': return this.redirects(this.cases(node));
      case 'function': {
        const name = this.take();
        if (this.at('(')) { this.take(); if (this.at(')')) this.take(); }
        return this.define(node, name.kind === 'word' ? name.text : '');
      }
      default: {
        const test = this.until('do');
        return this.redirects({ ...node, type: 'loop', test, until: t.text === 'until', body: this.until('done') });
      }
    }
  }

  /** この語の手前までを読んで、その語も読み終える。 */
  private until(word: string): Script {
    const body = this.nested(ends(word));
    this.take();
    return body;
  }

  private define(node: Common, name: string): Node {
    this.lines();
    this.depth += 1;
    const body = this.command();
    this.depth -= 1;
    return { ...node, type: 'function', name, body };
  }

  private cases(node: Common): Node {
    const word = this.take();
    if (word.kind === 'word') node.subs.push(...word.subs);
    this.lines();
    if (this.at('in')) this.take();
    const arms: Array<{ patterns: string[]; body: Script; fall: boolean }> = [];
    for (;;) {
      this.lines();
      if (this.at('esac') || this.at('')) break;
      if (this.at('(')) this.take();
      const patterns: string[] = [];
      while (!this.at(')') && !this.at('')) {
        const p = this.take();
        if (p.kind === 'word') patterns.push(p.text);
      }
      this.take();
      const body = this.nested(ends(';;', ';&', 'esac'));
      arms.push({ patterns, body, fall: this.at(';&') });
      if (!this.at('esac')) this.take();
    }
    this.take();
    return { ...node, type: 'case', word: word.kind === 'word' ? word.text : '', arms };
  }

  /** 構文の後ろに付いたリダイレクト（`{ …; } > x`）。 */
  private redirects(node: Node): Node {
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'redirect') return node;
      this.take();
      this.add(node, t);
    }
  }

  private add(node: Common, t: Token): void {
    if (t.kind === 'op') return;
    node.subs.push(...t.subs);
    if (t.kind !== 'redirect') return;
    if (t.path !== undefined) node.writes.push(t.path);
    if (t.doc) node.docs.push(t.doc);
  }

  private simple(node: Common, words: string[]): Node {
    for (;;) {
      const t = this.peek();
      if (t.kind === 'op') {
        if (t.text !== '(') return { ...node, type: 'simple', words };
        this.take();
        if (words.length === 1 && this.at(')') && !words[0]!.includes('=')) {
          this.take();
          return this.define(node, words[0]!);
        }
        // bash の `a=(x y)` と、読めない括弧
        if (this.depth < MAX_DEPTH) {
          node.subs.push(this.nested(ends(')')));
          this.take();
        }
        continue;
      }
      this.take();
      this.add(node, t);
      if (t.kind !== 'word') continue;
      if (words.length === 0 && t.bare && t.text === '[[') this.test = true;
      // dash では、`[[` はただの命令の名前で、中の `>` はリダイレクトになる（`[[ a > .env ]]` は、.env を空にする）。
      // 比べる演算子（bash）のままにして、後ろの語を、書き込み先としても読む
      else if (this.test && t.bare) {
        const to = t.text.match(/^[^<>]*>>?[|&]?(.*)$/s)?.[1];
        const next = to === '' ? this.peek() : undefined;
        if (to !== undefined && to !== '') node.writes.push(to);
        else if (next?.kind === 'word' && !(next.bare && next.text === ']]')) node.writes.push(next.text);
      }
      words.push(t.text);
    }
  }

  protected lex(): Token {
    for (;;) {
      const c = this.src[this.i];
      if (c === ' ' || c === '\t') this.i += 1;
      else if (c === '\\' && this.src[this.i + 1] === '\n') this.i += 2;
      else if (c === '#') {
        const eol = this.src.indexOf('\n', this.i);
        this.i = eol < 0 ? this.src.length : eol;
      } else break;
    }
    this.join();
    const at = this.i;
    const c = this.src[at] ?? '';
    const next = this.src[at + 1] ?? '';
    const op = (text: string, length = text.length): Token => { this.i += length; return { kind: 'op', text, at }; };
    if (c === '') return op('');
    if (c === '\n') {
      this.test = false;
      this.i += 1;
      this.skipBodies();
      return { kind: 'op', text: '\n', at };
    }
    if (c === ';') {
      this.test = false;
      if (this.src.startsWith(';;&', at)) return op(';&', 3);
      return op(next === ';' || next === '&' ? c + next : c);
    }
    if (!this.test) {
      if (c === '&' && next === '>' && this.ampersand === 'bash') {
        this.i += this.src[at + 2] === '>' ? 3 : 2;
        return this.redirect('write');
      }
      if (c === '&') return op(next === '&' ? '&&' : '&');
      // `|&` は、標準エラーも渡すパイプ
      if (c === '|') return next === '|' ? op('||') : op('|', next === '&' ? 2 : 1);
      if (c === '(' || c === ')') return op(c);
      if ((c === '>' || c === '<') && next !== '(') return this.operator();
    }
    const word = this.word();
    // 直前に付いた数字（`2>`）は、語ではなく番号
    if (word.bare && /^\d+$/.test(word.text) && !this.test && /^[<>]/.test(this.src.slice(this.i, this.i + 1))) {
      this.join();
      return this.operator();
    }
    if (this.test && word.bare && word.text === ']]') this.test = false;
    return { kind: 'word', ...word };
  }

  /** 繋ぎの記号の途中の、行の継ぎ（`&`・`\` と改行・`&`）を詰める。詰めるたびに全部を写すので、上限を置く。 */
  private join(): void {
    for (let k = 1; k <= 3 && /[&|;<>($~]/.test(this.src[this.i + k - 1] ?? ''); k += 1) {
      while (this.src.startsWith('\\\n', this.i + k) && (this.joins += 1) <= 1000) this.src = this.src.slice(0, this.i + k) + this.src.slice(this.i + k + 2);
    }
  }

  private operator(): Token {
    const rest = this.src.slice(this.i, this.i + 3);
    const op = ['<<<', '<<-', '<<', '<>', '<&', '<', '>>', '>|', '>&', '>'].find((o) => rest.startsWith(o))!;
    this.i += op.length;
    if (op === '<<' || op === '<<-') return this.redirect('body', op === '<<-');
    return this.redirect(op === '>&' ? 'dup' : op.startsWith('<') && op !== '<>' ? 'read' : 'write');
  }

  /** リダイレクトの演算子の後ろの語まで読む。語が無ければ、行き先は無い。 */
  private redirect(expect: 'write' | 'dup' | 'read' | 'body', tabs = false): Token {
    while (/^(?:[ \t]|\\\n)/.test(this.src.slice(this.i, this.i + 2))) this.i += this.src[this.i] === '\\' ? 2 : 1;
    this.join();
    const inner = /^[<>]\(/.test(this.src.slice(this.i, this.i + 2));
    if (!inner && /^[\n;&|<>()]?$/.test(this.src[this.i] ?? '')) return { kind: 'redirect', subs: [] };
    const { text, bare, subs } = this.word();
    const doc = expect === 'body' ? { text: '' } : undefined;
    if (doc) this.bodies.push({ delimiter: spelled(text), tabs, quoted: !bare, doc });
    // `>&2`・`>&-` は向け先。`>&file` は、bash ではファイルに書く。`>( … )` は道ではない
    const writes = !inner && (expect === 'write' || (expect === 'dup' && !/^(\d+-?|-)$/.test(text)));
    return { kind: 'redirect', subs, ...(writes ? { path: text } : {}), ...(doc ? { doc } : {}) };
  }

  /** ヒアドキュメントの本文（区切りの語だけの行まで）を、命令とは別に取っておく。 */
  private skipBodies(): void {
    const { src } = this;
    for (const { delimiter, tabs, quoted, doc } of this.bodies) {
      const lines: string[] = [];
      while (this.i < src.length) {
        let line = '';
        for (;;) {
          const eol = src.indexOf('\n', this.i);
          line += src.slice(this.i, eol < 0 ? src.length : eol);
          this.i = eol < 0 ? src.length : eol + 1;
          // 区切りの語に引用符が無ければ、`\` で終わる行は次の行へ続く
          if (quoted || eol < 0 || !/(?:^|[^\\])(?:\\\\)*\\$/.test(line)) break;
          line = line.slice(0, -1);
        }
        if (tabs) line = line.replace(/^\t+/, '');
        if (line === delimiter) break;
        lines.push(line);
      }
      doc.text = lines.join('\n');
    }
    this.bodies = [];
  }

  /** 語を 1 つ読む。引用符の部分と裸の部分が続いている限り、1 つの語。 */
  private word(): { text: string; bare: boolean; subs: Script[] } {
    const start = this.i;
    const w = { text: '', bare: true, subs: [] as Script[] };
    const add = (text: string, quoted: boolean): void => {
      w.text += text;
      if (quoted) w.bare = false;
    };
    while (this.i < this.src.length) {
      const c = this.src[this.i]!;
      const next = this.src[this.i + 1] ?? '';
      if (' \t\n;'.includes(c)) break;
      if (c === '\\') {
        this.i += 2;
        if (next !== '\n') add(next === '' ? c : next, true);
      } else if (c === "'") {
        const close = this.src.indexOf("'", this.i + 1);
        const to = close < 0 ? this.src.length : close;
        add(this.src.slice(this.i + 1, to), true);
        this.i = to + 1;
      } else if (c === '"') {
        this.i += 1;
        this.doubleQuoted(add, w.subs);
      } else if (c === '$') {
        this.dollar(add, false, w.subs);
      } else if (c === '`') {
        // 引用符の外の置き換えは、その場で走る命令。中も読む
        this.ticks(w.subs);
        add(`${LIVE_DOLLAR}(…)`, false);
      } else if ((c === '<' || c === '>') && next === '(' && !this.test && w.text === '') {
        this.i += 2;
        if (this.depth < MAX_DEPTH) {
          w.subs.push(this.nested(ends(')')));
          this.take();
        }
        add(`${LIVE_DOLLAR}(…)`, false);
      } else if (!this.test && '&|<>()'.includes(c)) {
        break;
      } else if (c === '~' && this.i === start && /^[/\s;|&<>()]?$/.test(next)) {
        add(homeMark('~'), false);
        this.i += 1;
      } else {
        const glob = this.test ? -1 : GLOB_FORMS.indexOf(c);
        add(glob < 0 ? c : String.fromCharCode(0xe020 + glob), false);
        this.i += 1;
      }
    }
    // 閉じの無い `[`（命令の名前の `[`）は、ただの文字
    if (!w.text.includes(']', w.text.indexOf(SET))) w.text = w.text.replaceAll(SET, '[');
    return w;
  }

  private doubleQuoted(add: (text: string, quoted: boolean) => void, subs: Script[]): void {
    add('', true);
    while (this.i < this.src.length) {
      const c = this.src[this.i]!;
      if (c === '"') { this.i += 1; return; }
      if (c === '\\') {
        const next = this.src[this.i + 1] ?? '';
        // `"…"` の中の `\` は、この字の前でだけ外す。ほかの字の前では、`\` もそのまま残る
        if (next !== '\n') add(/^[$`"\\]$/.test(next) ? next : c + next, true);
        this.i += 2;
      } else if (c === '$') this.dollar(add, true, subs);
      else if (c === '`') { this.ticks(subs); add(`${LIVE_DOLLAR}(…)`, true); }
      else { add(c, true); this.i += 1; }
    }
  }

  /** `$` から始まる形。`quoted` は `"…"` の中。置き換え（`$( )`）の中の命令は、引用符の中でもその場で走るので、同じに読む。 */
  private dollar(add: (text: string, quoted: boolean) => void, quoted: boolean, subs: Script[]): void {
    this.join();
    const { src } = this;
    const rest = src.slice(this.i + 1, this.i + 7);
    if (rest.startsWith('((')) {
      const at = this.arithmeticEnd(this.i + 1);
      if (at >= 0) {
        this.i += 3;
        this.arithmetic(at, subs);
        add(`${LIVE_DOLLAR}((…))`, quoted);
        return;
      }
    }
    if (rest.startsWith('(') && this.depth < MAX_DEPTH) {
      this.i += 2;
      subs.push(this.nested(ends(')')));
      this.take();
      add(`${LIVE_DOLLAR}(…)`, quoted);
    } else if (rest.startsWith('{HOME}')) {
      this.i += 7;
      add(homeMark('${HOME}'), quoted);
    } else if (rest.startsWith('{')) {
      const from = this.i + 1;
      const { bodies } = this;
      this.bodies = [...bodies];
      if (this.misses <= 100 && this.braced(quoted, subs)) add(LIVE_DOLLAR + this.src.slice(from, this.i), quoted);
      else {
        // 閉じていない `${` は、殻も走らせない。後ろを呑み込まずに、ただの字として続ける
        this.misses += 1;
        this.i = from;
        this.bodies = bodies;
        add(LIVE_DOLLAR, quoted);
      }
    } else if (rest.startsWith('$')) {
      // `$$`（殻の番号）。後ろの `{` は、変数の形の始まりではない
      this.i += 2;
      add(`${LIVE_DOLLAR}$`, quoted);
    } else if (/^HOME(?!\w)/.test(rest)) {
      this.i += 5;
      add(homeMark('$HOME'), quoted);
    } else if (!quoted && rest.startsWith("'")) {
      // bash の `$'…'`。中の `\'` では閉じない
      this.i += 2;
      add('', true);
      // bash は、NUL（`\0`）から後ろを捨てる
      for (let cut = false; this.i < src.length && src[this.i] !== "'";) {
        const [text, step] = ansiC(src, this.i);
        cut ||= text === '\0';
        if (!cut) add(text, true);
        this.i += step;
      }
      this.i += 1;
    } else {
      this.i += 1;
      // `$"…"` は、頭の `$` が消える（言語ごとの文に替える、bash の形）
      if (!quoted && rest.startsWith('"')) return;
      add(/^[\w?#*@!$-]/.test(rest) ? LIVE_DOLLAR : '$', quoted);
    }
  }

  /**
   * `${…}` の中を、対の `}` の後ろまで読む。終わりまでに閉じなければ false。中の引用符・`\`・置き換えの `}` では閉じない。
   * `"…"` の中の `'` は、型を消す形（`${x#'}'}`）と bash では引用符で、dash のほかの形ではただの字。
   */
  private braced(quoted: boolean, subs: Script[]): boolean {
    const nothing = (): void => {};
    this.i += 2;
    const quotes = !quoted || this.ampersand === 'bash' || /^[\w@*?!$-]+[#%]/.test(this.src.slice(this.i, this.i + 200));
    this.depth += 1;
    while (this.i < this.src.length && this.src[this.i] !== '}') {
      const c = this.src[this.i]!;
      if (c === '\\') this.i += 2;
      else if (c === "'" && quotes) {
        const close = this.src.indexOf("'", this.i + 1);
        this.i = close < 0 ? this.src.length : close + 1;
      } else if (c === '"') { this.i += 1; this.doubleQuoted(nothing, subs); }
      else if (c === '$' && this.depth < MAX_DEPTH) this.dollar(nothing, quoted, subs);
      else if (c === '`') this.ticks(subs);
      else this.i += 1;
    }
    this.depth -= 1;
    this.i += 1;
    return this.i <= this.src.length;
  }

  /** 計算の中の置き換え（`$(( $(命令) ))`）を読んで、`end` まで進める。 */
  private arithmetic(end: number, subs: Script[]): void {
    this.depth += 1;
    while (this.i < end && this.depth < MAX_DEPTH) {
      const c = this.src[this.i]!;
      if (c === '$') this.dollar(() => {}, false, subs);
      else if (c === '`') this.ticks(subs);
      else this.i += c === '\\' ? 2 : 1;
    }
    this.depth -= 1;
    this.i = end;
  }

  /** バッククォートの中の命令を読む。 */
  private ticks(subs: Script[]): void {
    const inner = this.backquoted();
    if (this.depth < MAX_DEPTH) subs.push(new ShReader(inner, this.ampersand, this.depth + 1).script(NONE));
  }

  /** バッククォートの中身を返して、その後ろまで進める。 */
  private backquoted(): string {
    const { src } = this;
    let at = this.i + 1;
    while (at < src.length && src[at] !== '`') at += src[at] === '\\' ? 2 : 1;
    const inner = src.slice(this.i + 1, at).replace(/\\([$`\\])/g, '$1');
    this.i = at + 1;
    return inner;
  }

  /** `((` から、対の `))` の次の位置。計算ではない（対が隣り合わない）なら -1。 */
  private arithmeticEnd(from: number): number {
    if (this.misses > 100) return -1;
    let depth = 0;
    for (let at = from; at < this.src.length; at += 1) {
      const c = this.src[at];
      if (c === '\\') at += 1;
      else if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 1 && this.src[at + 1] === ')') return at + 2;
        if (depth <= 1) break;
      }
    }
    this.misses += 1;
    return -1;
  }
}

/** cmd.exe の読み方。`^` は次の 1 字をただの文字にし、`"` は入り切り（`\` では外れない）、`'` と `\` はただの文字。 */
class CmdReader extends Reader {
  /** 開いている括弧の数。閉じる相手の無い `)` は、ただの文字。 */
  private open = 0;
  private depth = 0;
  /** 命令の頭か。`(` を括弧と読むのは、ここだけ（引数の中では、ただの文字）。 */
  private head = true;

  private static common(): Common { return { writes: [], subs: [], docs: [] }; }
  private static step(node: Node): Script { return [{ parts: [{ op: '', negate: false, pipe: [node] }], background: false }]; }

  protected command(): Node {
    const node = CmdReader.common();
    while (this.at('(') && this.depth >= MAX_DEPTH) this.take();
    if (this.at('(')) {
      this.take();
      this.open += 1;
      this.depth += 1;
      const body = this.script(ends(')'));
      this.take();
      this.depth -= 1;
      this.open -= 1;
      // 括弧の後ろに付いたリダイレクト
      while (this.peek().kind === 'redirect') this.add(node, this.take());
      return { ...node, type: 'group', sub: false, body };
    }
    const words: string[] = [];
    for (;;) {
      const t = this.peek();
      if (t.kind === 'op') return { ...node, type: 'simple', words };
      this.take();
      if (t.kind === 'redirect') { this.add(node, t); continue; }
      const head = words.length === 0 && t.bare ? t.text.replace(/^@/, '').toLowerCase() : '';
      if (head === 'if' && this.depth < MAX_DEPTH) return this.branch(node);
      if (head === 'for' && this.depth < MAX_DEPTH) return this.each(node);
      // `call x` は、続く命令を走らせる
      if (head !== 'call') words.push(t.text);
    }
  }

  private add(node: Common, t: Token): void {
    if (t.kind === 'redirect' && t.path !== undefined) node.writes.push(t.path);
  }

  private text(): string {
    const t = this.peek();
    return t.kind === 'word' ? t.text : '';
  }

  /** `if [/i] [not] exist x 命令 [else 命令]`。括弧の無い本体は、行の終わりまで（`&` の後ろも入る）。 */
  private branch(node: Common): Node {
    let negate = false;
    let path: string | undefined;
    while (this.text().toLowerCase() === '/i') this.take();
    if (this.text().toLowerCase() === 'not') { this.take(); negate = true; }
    const first = this.text();
    // `"%1"==""` は、右が空の文字列の比べ方。引用符を外すと `==` で終わるが、次の語は、もう命令
    const whole = first.endsWith('==') && this.src.slice(this.i - 2, this.i) === '""';
    this.take();
    if (first.toLowerCase() === 'exist') {
      path = this.text();
      this.take();
    } else if (['errorlevel', 'defined', 'cmdextversion'].includes(first.toLowerCase()) || (first.endsWith('==') && !whole)) this.take();
    else if (!first.includes('==')) {
      // `a == b`・`a ==b`・`a equ b`
      const by = this.text();
      this.take();
      if (by === '==' || !by.startsWith('==')) this.take();
    }
    const [body, block] = this.body();
    const more = block && this.text().toLowerCase() === 'else';
    if (more) this.take();
    const otherwise = more ? this.body()[0] : undefined;
    return {
      ...node, type: 'if',
      arms: [{ test: CmdReader.step({ ...CmdReader.common(), type: 'exist', path, negate }), body }], ...(otherwise ? { otherwise } : {}),
    };
  }

  /** `for [/x 選択肢] %i in (組) do 命令`。 */
  private each(node: Common): Node {
    for (let n = 0; n < 8 && this.peek().kind === 'word'; n += 1) if ((this.take() as { text: string }).text.toLowerCase() === 'in') break;
    this.space();
    if (this.src[this.i] === '(') {
      const close = this.src.indexOf(')', this.i);
      this.i = close < 0 ? this.src.length : close + 1;
    }
    if (this.text().toLowerCase() === 'do') this.take();
    const [body] = this.body();
    return { ...node, type: 'loop', until: false, body };
  }

  /** `if`・`for` の本体。`block` は、括弧で書いた形か。 */
  private body(): [body: Script, block: boolean] {
    this.head = true;
    this.depth += 1;
    const block = this.at('(');
    const body = block ? CmdReader.step(this.command()) : this.script(ends(')', '\n'));
    this.depth -= 1;
    return [body, block];
  }

  private space(): void {
    while (/[^\S\n]|[,;]/.test(this.src[this.i] ?? '')) this.i += 1;
  }

  protected lex(): Token {
    this.space();
    const t = this.token(this.head);
    this.head = t.kind === 'op';
    return t;
  }

  private token(head: boolean): Token {
    const at = this.i;
    const c = this.src[at] ?? '';
    const next = this.src[at + 1] ?? '';
    const op = (text: string, length = text.length): Token => { this.i += length; return { kind: 'op', text, at }; };
    if (c === '' || c === '\n') return op(c);
    // cmd の `&` は、裏で走らせるのではなく、続けて走らせる繋ぎ
    if (c === '&') return next === '&' ? op('&&') : op(';', 1);
    if (c === '|') return op(next === '|' ? '||' : '|');
    if ((c === ')' && this.open > 0) || (c === '(' && head)) return op(c);
    if (c === '>' || c === '<') return this.redirect();
    const word = this.word();
    if (word.bare && /^\d$/.test(word.text) && /^[<>]/.test(this.src.slice(this.i, this.i + 1))) return this.redirect();
    return { kind: 'word', ...word, subs: [] };
  }

  private redirect(): Token {
    const op = ['>>', '>&', '<&', '>', '<'].find((o) => this.src.startsWith(o, this.i))!;
    this.i += op.length;
    this.space();
    if (/^[\n&|<>]?$/.test(this.src[this.i] ?? '')) return { kind: 'redirect', subs: [] };
    const { text } = this.word();
    return { kind: 'redirect', subs: [], ...(op === '>' || op === '>>' || (op === '>&' && !/^\d$/.test(text)) ? { path: text } : {}) };
  }

  private word(): { text: string; bare: boolean } {
    const { src } = this;
    let text = '';
    let bare = true;
    let quoted = false;
    while (this.i < src.length) {
      const c = src[this.i]!;
      if (c === '%') {
        const home = /^%(USERPROFILE%|HOMEDRIVE%%HOMEPATH%)/i.exec(src.slice(this.i, this.i + 24)); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
        const name = home ? undefined : /^%[^%\s<>&|"^]{1,64}%/.exec(src.slice(this.i, this.i + 66)); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
        text += home ? homeMark(home[0].toUpperCase()) : name ? LIVE_PERCENT + name[0].slice(1) : c;
        this.i += (home ?? name)?.[0].length ?? 1;
      } else if (c === '"') {
        quoted = !quoted;
        bare = false;
        this.i += 1;
      } else if (c === '\n') break; // 閉じていない引用符も、行の終わりで閉じる
      else if (quoted) {
        text += c;
        this.i += 1;
      } else if (c === '^') {
        const eol = /^\r?\n/.exec(src.slice(this.i + 1, this.i + 3)); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
        if (!eol) { text += src[this.i + 1] ?? ''; bare = false; }
        this.i += eol ? 1 + eol[0].length : 2;
      } else if (/[\s,;&|<>]/.test(c) || (c === ')' && this.open > 0)) break;
      else {
        text += c;
        this.i += 1;
      }
    }
    return { text, bare };
  }
}
