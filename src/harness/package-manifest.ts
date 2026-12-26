/**
 * package.json（pnpm なら package.json5・package.yaml も）と、作業場のほかのパッケージ（workspaces）の読み方。
 *
 * ツールが読める物を読めずに黙って通すと、その scripts が守っているファイルに書けた（帳簿の B-034）。
 */
import { realpathSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { join, posix, relative, resolve, sep } from 'node:path';
import { matcher, minimatch } from './glob.ts';
import { isAbsent, readRegularText } from './put-back.ts';
import { matchingNames } from './bounded-match.ts';

export type Scripts = Record<string, unknown>;

/** 1 つの package.json。`deps` は、依存に書いた名前。 */
export interface Package {
  dir: string;
  name: string | undefined;
  scripts: Scripts;
  deps: string[];
  workspaces: string[] | undefined;
  /** package.json は在るが、読めない（渡された命令を走らせるだけなら、場所だけを使う）。 */
  blind?: true;
  /** 同じフォルダに、pnpm の読むファイルがもう 1 つ在る（`package.json と package.yaml`）。pnpm は、`-r`・`--filter`・install では、1 つを読む時と違う方を読む。 */
  twin?: string;
}

type Json = Record<string, unknown>;
const DEPS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const record = (value: unknown): Json => (value !== null && typeof value === 'object' ? value as Json : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);

function packageOf(dir: string, data: Json): Package {
  const listed = data['workspaces'];
  return {
    dir,
    name: typeof data['name'] === 'string' ? data['name'] : undefined,
    scripts: record(data['scripts']),
    deps: DEPS.flatMap((k) => Object.keys(record(data[k]))),
    workspaces: listed === undefined ? undefined : strings(Array.isArray(listed) ? listed : record(listed)['packages']),
  };
}

const parseJson = (text: string): Json => record(JSON.parse(text.replace(/^\uFEFF/, '')));

/** ツールは読むかもしれないのに、ここの読み手が知らない形。`line` は 1 から数える（行を言えなければ 0）。 */
class UnknownForm extends SyntaxError {
  readonly line: number;
  constructor(line: number, why = '') {
    super(line > 0 ? ` の ${line} 行目を読めません${why && `（${why}）`}` : ` ${why}`);
    this.line = line;
  }
}

/** 使う名前。同じ名前が 2 つ在るときにどちらを使うかは、ツールごとに違う（bun は、根の scripts は先の方、scripts の中は後ろの方）。 */
const USED = ['name', 'scripts', 'workspaces', ...DEPS];
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const WORD_CHAR = /[\w$.+-]/;
const SPACE = /\s/;
const LINE_END = /[\n\r\u2028\u2029]/;
const ESCAPED: Record<string, string> = { '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

/**
 * 注釈・末尾のカンマ・`'…'`・引用符の無い名前のある JSON を読む（bun の package.json と、pnpm の package.json5）。
 *
 * 知っている形だけを受け、ほかの形に当たったら投げる。根の値を閉じた後ろは、bun と同じで読まない。1 字ずつ、戻らずに読む
 * （規則の判定は同期の処理なので、長い行で読み終えないと、アプリごと固まる）。
 */
export function parseLoose(text: string, used: readonly string[] = USED): Json {
  const src = text.replace(/^\uFEFF/, '');
  let i = 0;
  const unknown = (why?: string): never => { throw new UnknownForm(src.slice(0, i).split(/\r\n|[\n\r\u2028\u2029]/).length, why); };
  /** 空白と注釈を飛ばして、次の字を見る。 */
  const peek = (): string | undefined => {
    for (;;) {
      while (i < src.length && SPACE.test(src[i]!)) i += 1;
      if (src[i] !== '/') return src[i];
      if (src[i + 1] === '/') while (i < src.length && !LINE_END.test(src[i]!)) i += 1;
      else {
        const close = src[i + 1] === '*' ? src.indexOf('*/', i + 2) : -1;
        if (close < 0) unknown();
        i = close + 2;
      }
    }
  };
  const quoted = (): string => {
    const quote = src[i]!;
    let out = '';
    let from = i += 1;
    for (; src[i] !== quote; i += 1) {
      const c = src[i];
      if (c === undefined || c === '\n' || c === '\r') unknown();
      if (c !== '\\') continue;
      out += src.slice(from, i);
      const e = src[i += 1] ?? '';
      if (e === 'u' && /^[\da-fA-F]{4}$/.test(src.slice(i + 1, i + 5))) { out += String.fromCharCode(parseInt(src.slice(i + 1, i + 5), 16)); i += 4; }
      // `\` と行の終わりは、行の継ぎ
      else if (LINE_END.test(e)) { if (e === '\r' && src[i + 1] === '\n') i += 1; }
      else out += Object.hasOwn(ESCAPED, e) ? ESCAPED[e]! : unknown();
      from = i + 1;
    }
    i += 1;
    return out + src.slice(from, i - 1);
  };
  const word = (): string => {
    const from = i;
    while (i < src.length && WORD_CHAR.test(src[i]!)) i += 1;
    return src.slice(from, i);
  };
  /** `strict` なら、どの名前の重なりも断る。根では、使う名前の重なりだけを断る。 */
  const value = (depth: number, strict: boolean): unknown => {
    const c = peek();
    if (c === '"' || c === "'") return quoted();
    if (c === '{') {
      const out = new Map<string, unknown>();
      for (i += 1; peek() !== '}'; ) {
        const name = src[i] === '"' || src[i] === "'" ? quoted() : word();
        if (peek() !== ':') unknown();
        if (out.has(name) && (strict || (depth === 0 && used.includes(name)))) unknown('同じ名前が 2 つあります');
        i += 1;
        out.set(name, value(depth + 1, depth === 0 && (name === 'scripts' || name === 'workspaces')));
        if (peek() === ',') i += 1;
        else if (src[i] !== '}') unknown();
      }
      i += 1;
      return Object.fromEntries(out);
    }
    if (c === '[') {
      const out: unknown[] = [];
      for (i += 1; peek() !== ']'; ) {
        out.push(value(depth + 1, false));
        if (peek() === ',') i += 1;
        else if (src[i] !== ']') unknown();
      }
      i += 1;
      return out;
    }
    const bare = word();
    if (bare === 'null') return null;
    if (bare === 'true' || bare === 'false') return bare === 'true';
    // JSON に無い数（`.5`・`0x1`）は、判定に使わないので、綴りのまま
    return JSON_NUMBER.test(bare) ? Number(bare) : bare || unknown();
  };
  return record(value(0, false));
}

/**
 * `node --run` の読み方。node は、要る所だけを読むので、厳しい JSON でない物（末尾のカンマ・閉じていない物）も走らせ、同じ名前は先の方を使う
 * （`JSON.parse` は後ろの方）。
 */
function parseNode(text: string): Json {
  parseLoose(text);
  try { return parseJson(text); } catch { throw new UnknownForm(0, 'が、JSON の形になっていません'); }
}

/** YAML の空白は、空白とタブだけ（NBSP は、語の中の字）。端の空白を、戻らずに外す。 */
function trimBlank(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && (text[from] === ' ' || text[from] === '\t')) from += 1;
  while (to > from && (text[to - 1] === ' ' || text[to - 1] === '\t')) to -= 1;
  return text.slice(from, to);
}

/** 空か、注釈だけか。 */
const emptyYaml = (text: string): boolean => /^[ \t]*(?:#|$)/.test(text);
/** 値を閉じた後ろに来てよい物（空白と注釈）。 */
const AFTER = /^(?:$|[ \t]+(?:#|$))/;
/** 名前の後ろの `:`（後ろが空白か行末）。引用符の無い語の中には来ない。 */
const COLON = /:(?:[ \t]|$)/;
/** 引用符の無い語として読まない始まり（`{`・`&`・`*`・`<<`・`?`・`!` など）。 */
const NOT_PLAIN = /^(?:[[\]{},#&*!|>'"%@`?]|<<|[-:](?:[ \t]|$))/;
/** 引用符の無い名前にしない語。数・真偽・日付は、YAML が別の綴りの名前にする（`0x10` は `16`）。 */
const NOT_NAME = /^(?:[-:+=<~]|\.(?:[\d_.]|inf$|nan$)|(?:true|false|null)$|(?!(?:0|[1-9]\d{0,14})$)(?:0x[\da-f_]+|\d[\d_.:+eobtz \t-]*)$)/i;

/** `at` から始まる引用符つきの語と、その後ろの場所。行の中で閉じないか、JSON に無い逃がしが在れば undefined。 */
function quotedYaml(text: string, at = 0): [value: string, end: number] | undefined {
  const quote = text[at];
  let end = at + 1;
  if (quote === '"') while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
  else while (end < text.length && (text[end] !== "'" || text[end + 1] === "'")) end += text[end] === "'" ? 2 : 1;
  if (end >= text.length) return undefined;
  const inner = text.slice(at + 1, end);
  if (quote === "'") return [inner.replaceAll("''", "'"), end + 1];
  try { return [JSON.parse(`"${inner}"`) as string, end + 1]; } catch { return undefined; }
}

/** 1 行の値。`null` は値が無い形、undefined は読めない形。 */
function wordYaml(given: string): string | null | undefined {
  if (emptyYaml(given)) return null;
  const text = trimBlank(given);
  if (text[0] === '"' || text[0] === "'") {
    const got = quotedYaml(text);
    return got && AFTER.test(text.slice(got[1])) ? got[0] : undefined;
  }
  const note = text.search(/[ \t]#/);
  const plain = note < 0 ? text : trimBlank(text.slice(0, note));
  return NOT_PLAIN.test(plain) || COLON.test(plain) ? undefined : plain;
}

/** `[…]` の中の、引用符の無い語。語の間の空白は、語の中の字。 */
const ROW_WORD = /[\w./][\w./*@+-]*(?:[ \t]+[\w./*@+-]+)*/y;
/** `{…}` の中の、引用符の無い 1 語（`^1.2`・`build:dev`・`workspace:*`）。`:` は、後ろに字の続く物だけ。 */
const PAIR_WORD = /[\w./^~](?:[\w./*@+^~-]|:(?=[\w./*@+^~-]))*/y;
/**
 * `{…}` の中の、引用符の無い値。語の間の空白は、値の中の字（`echo -p .`）。2 語目からは `-` で始まってよい。
 * 語に使える字は 1 語の物と同じ（`>`・`;`・`#`・引用符の入る値は、引用符で囲んだ物だけを読む）。行はまたがない。
 */
const PAIR_VALUE = /[\w./^~](?:[\w./*@+^~-]|:(?=[\w./*@+^~-]))*(?:[ \t]+[\w./*@+^~-](?:[\w./*@+^~-]|:(?=[\w./*@+^~-]))*)*/y;

/** YAML の 1 行を、名前と値に分ける（`名前: 値`・`名前:`）。その形でなければ undefined。 */
function pairYaml(text: string): [name: string, value: string] | undefined {
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, 1);
    const rest = end < 0 ? '' : trimBlank(text.slice(end + 1));
    const name = text.slice(1, end);
    return rest.search(COLON) === 0 && !name.includes('\\') ? [name, rest.slice(1)] : undefined;
  }
  const at = text.search(COLON);
  const name = trimBlank(text.slice(0, Math.max(0, at)));
  return name === '' || NOT_PLAIN.test(name) || NOT_NAME.test(name) || /[ \t]#/.test(name) ? undefined : [name, text.slice(at + 1)];
}

/** 使う節と、その中身（1 つの語・名前と値・並び）。 */
type Sections = Readonly<Record<string, 'word' | 'pairs' | 'list'>>;
const PACKAGE_YAML: Sections = { name: 'word', scripts: 'pairs', workspaces: 'list', ...Object.fromEntries(DEPS.map((k) => [k, 'pairs' as const])) };
const WORKSPACE_YAML: Sections = { packages: 'list' };

/**
 * YAML から、`sections` の節だけを読む（package.yaml と pnpm-workspace.yaml）。
 *
 * 知っている形だけを受け、ほかの形に当たったら投げる。形に当たらない行を飛ばしていたときは、pnpm が読む scripts を読まずに通した
 * （帳簿の B-049）。使わない節の中身は、字下げの続く限り（値の無い名前の下なら、字下げの無い `- 値` も）読み飛ばす。飛ばす間も、引用符と
 * 括弧がどの行で閉じるかは追う（行をまたいで閉じた後ろの名前を、見落とさないため）。
 */
export function parseYaml(text: string, sections: Sections = PACKAGE_YAML): Json {
  // YAML の行の区切りは、LF・CRLF・CR のどれでもよい
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let i = 0;
  const unknown = (why?: string): never => { throw new UnknownForm(Math.min(i + 1, lines.length), why); };
  /** 次の中身の行の字下げ。終わりなら -1。タブの字下げは読まない。 */
  const next = (): number => {
    while (i < lines.length && emptyYaml(lines[i]!)) i += 1;
    if (i >= lines.length) return -1;
    const at = lines[i]!.search(/[^ ]/);
    return lines[i]![at] === '\t' ? unknown() : at;
  };
  /**
   * `|` と `>` の本文。`indent` は、名前の字下げ。`chomp` は、終わりの改行の扱い（無ければ 1 つ残す、`-` は残さない、`+` は後ろの空行の分も残す）。
   *
   * 終わりの改行を捨てて読んでいたときは、`pnpm run 名前 語…` の語を、本文の最後の命令に渡す語と読んだ。pnpm は、語を本文の後ろに空白 1 つで
   * 繋ぐので、改行の残る形では、語が次の行の別の命令として走る（帳簿の B-063）。
   */
  const block = (indent: number, folded: boolean, given: number, chomp: string): string => {
    const start = i;
    let inner = given === 0 ? 0 : indent + given;
    const body: string[] = [];
    for (; i < lines.length; i += 1) {
      const at = lines[i]!.search(/[^ ]/);
      if (at >= 0 && at <= indent) break;
      if (at >= 0 && inner === 0) inner = at;
      if (at >= 0 && at < inner) unknown();
      body.push(inner === 0 ? '' : lines[i]!.slice(inner));
    }
    // 本文の後ろの空行の数。ファイルの終わりまで読んだときの最後の 1 つは、最後の行の区切りの後ろの空の行で、空行ではない
    let blank = i >= lines.length ? -1 : 0;
    for (; body.at(-1) === ''; blank += 1) body.pop();
    const tail = chomp === '-' ? '' : '\n'.repeat((body.length > 0 ? 1 : 0) + (chomp === '+' ? Math.max(blank, 0) : 0));
    if (!folded) return body.join('\n') + tail;
    // `>` は、空行と、さらに字下げした行の所で改行を残す。1 行に繋がる形だけを読む
    if (body.some((line) => line === '' || line[0] === ' ' || line[0] === '\t')) { i = start; unknown(); }
    return body.join(' ') + tail;
  };
  /** `at` から始まる `"…"`・`'…'`・`[…]`・`{…}` を飛ばして、その後ろの場所を返す。`across` のときだけ、行をまたぐ（`i` も進む）。 */
  const enclosed = (from: number, across: boolean): number => {
    const open: string[] = [];
    let at = from;
    let last: 'none' | 'plain' | 'closed' = 'none';
    /** 次の行へ。字下げの無い行は、閉じる括弧で始まる物だけを受ける。 */
    const turn = (flow: boolean): void => {
      const line = lines[i + 1];
      if (!across || line === undefined || (/^[^ \t\]}]/.test(line) && !(flow && line[0] === '#'))) unknown();
      i += 1;
      at = 0;
    };
    for (;;) {
      const c = lines[i]![at];
      if (c === undefined || c === '#') turn(true);
      else if (c === ' ' || c === '\t') at += 1;
      else if (c === '"' || c === "'") {
        if (last !== 'none') unknown();
        for (at += 1; ; ) {
          const line = lines[i]!;
          if (at >= line.length) turn(false);
          else if (line[at] === c && !(c === "'" && line[at + 1] === c)) break;
          else at += line[at] === c || (c === '"' && line[at] === '\\') ? 2 : 1;
        }
        at += 1;
        last = 'closed';
      } else if (c === '[' || c === '{') {
        if (last !== 'none') unknown();
        open.push(c === '[' ? ']' : '}');
        at += 1;
      } else if (c === ']' || c === '}') {
        if (open.pop() !== c) unknown();
        at += 1;
        last = 'closed';
      } else if (c === ',' || (c === ':' && (last === 'closed' || (last === 'plain' && /^:(?:[ \t,[\]{}]|$)/.test(lines[i]!.slice(at, at + 2)))))) {
        at += 1;
        last = 'none';
      } else {
        if (last !== 'none' || /[&*!|>%@`?:]/.test(c)) unknown();
        const line = lines[i]!;
        while (at < line.length && !/[,[\]{}]/.test(line[at]!) && !/^(?::(?:[ \t,[\]{}]|$)|[ \t]#)/.test(line.slice(at, at + 2))) at += 1;
        last = 'plain';
      }
      if (open.length === 0) return at;
    }
  };
  /**
   * 使わない節の 1 行を飛ばす。`|` と `>` の本文と、名前の後ろの、行をまたぐ引用符と括弧は、その終わりまで飛ばす。名前の無い所
   * （引用符の無い値の続きの行かもしれない）で始まって、その行で閉じない物は、読めない。
   */
  const pass = (from: number): void => {
    let at = from;
    let parent = -1;
    let keyed = false;
    for (;;) {
      at += /^(?:[ \t]+|[!&][^ \t,[\]{}]*)*/.exec(lines[i]!.slice(at))![0].length; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      const rest = lines[i]!.slice(at);
      if (rest === '' || rest[0] === '#') return;
      if (/^[-?:](?:[ \t]|$)/.test(rest)) {
        keyed = rest[0] === ':';
        parent = at;
        at += 1;
      } else if (parent >= 0 && /^[|>][-+\d]*(?:[ \t]+#|[ \t]*$)/.test(rest)) {
        for (; i + 1 < lines.length; i += 1) {
          const inner = lines[i + 1]!.search(/[^ ]/);
          if (inner >= 0 && inner <= parent) return;
        }
        return;
      } else if (/^["'[{]/.test(rest)) {
        const start = i;
        const end = enclosed(at, keyed);
        const colon = /^[ \t]*:(?=[ \t]|$)/.exec(lines[i]!.slice(end))?.[0]; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
        if (colon === undefined || i !== start) {
          if (keyed && !/^(?:$|[ \t]+(?:#|$))/.test(lines[i]!.slice(end))) unknown();
          return;
        }
        parent = at;
        at = end + colon.length;
        keyed = true;
      } else {
        const colon = rest.search(COLON);
        if (colon < 0 || /[ \t]#/.test(rest.slice(0, colon))) return;
        parent = at;
        at += colon + 1;
        keyed = true;
      }
    }
  };
  /**
   * `from` から始まる `[…]` か `{…}` を読む。行をまたいでよく、続きの行の字下げは問わない（pnpm と同じ）。中身は、引用符つきの語か、引用符の
   * 無い語だけ（名前だけの物・値の無い名前・入れ子・行をまたぐ語は、読まない）。
   */
  const flow = (from: number): Json | string[] => {
    const keyed = lines[i]![from] === '{';
    const close = keyed ? '}' : ']';
    let at = from + 1;
    /** 空白・注釈・行の終わりを飛ばして、次の字を見る。 */
    const skip = (): string | undefined => {
      for (;;) {
        const line = lines[i]!;
        while (line[at] === ' ' || line[at] === '\t') at += 1;
        // 注釈の `#` は、行の頭か、空白の後ろだけ
        if (at < line.length && !(line[at] === '#' && (line[at - 1] === ' ' || line[at - 1] === '\t'))) return line[at];
        i += 1;
        if ((at = next()) < 0) unknown();
      }
    };
    const word = (like: RegExp): string => {
      const line = lines[i]!;
      if (line[at] === '"' || line[at] === "'") {
        const [value, end] = quotedYaml(line, at) ?? unknown();
        at = end;
        return value;
      }
      like.lastIndex = at;
      const got = like.exec(line)?.[0] ?? unknown(); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      at += got.length;
      return got;
    };
    const row: string[] = [];
    const named = new Map<string, unknown>();
    while (skip() !== close) {
      if (keyed) {
        const plain = !/["']/.test(lines[i]![at]!);
        const name = word(PAIR_WORD);
        const [gap] = /^[ \t]*/.exec(lines[i]!.slice(at))!; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
        at += gap.length;
        // 引用符の無い名前は、`:` の後ろに空白が無いと、値まで 1 つの語になる
        if (lines[i]![at] !== ':' || (plain && (NOT_NAME.test(name) || !/^(?:[ \t]|$)/.test(lines[i]!.slice(at + 1, at + 2))))) unknown();
        if (named.has(name)) unknown('同じ名前が 2 つあります');
        at += 1;
        skip();
        named.set(name, word(PAIR_VALUE));
      } else row.push(word(ROW_WORD));
      if (skip() === ',') at += 1;
      else if (lines[i]![at] !== close) unknown();
    }
    if (!AFTER.test(lines[i]!.slice(at + 1))) unknown();
    return keyed ? Object.fromEntries(named) : row;
  };
  /**
   * 引用符の無い値の、次の行からの続き。YAML と同じに、空白 1 つで繋ぐ。`first` は、名前の行の値（無ければ null）、`indent` は、名前の字下げ。
   * 空行・注釈だけの行の後ろの続きは読まない（YAML は、空行を改行にする）。
   */
  const continued = (first: string | null, indent: number): string | null => {
    const parts = first === null ? [] : [first];
    for (; i < lines.length && !emptyYaml(lines[i]!); i += 1) {
      const at = lines[i]!.search(/[^ ]/);
      if (at <= indent) break;
      const text = trimBlank(lines[i]!.slice(at));
      if (lines[i]![at] === '\t' || text[0] === '-' || NOT_PLAIN.test(text) || COLON.test(text) || /[ \t]#/.test(text)) unknown();
      parts.push(text);
    }
    return parts.length === 0 ? null : parts.join(' ');
  };
  /** 字下げの無い `- 値` の行か。値の無い名前の下では、その節の並び。 */
  const dash = (at: number): boolean => at === 0 && /^-[ \t]/.test(lines[i]!);
  const pairs = (): Json => {
    const out = new Map<string, unknown>();
    const indent = next();
    for (let at = indent; at > 0; at = next()) {
      const [name, value] = (at === indent ? pairYaml(lines[i]!.slice(at)) : undefined) ?? unknown();
      if (out.has(name)) unknown('同じ名前が 2 つあります');
      const [, style, before = '', digit, after = ''] = /^[ \t]*([|>])([+-]?)([1-9]?)([+-]?)(?:[ \t]+#|[ \t]*$)/.exec(value) ?? []; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      // 終わりの改行の扱いを 2 つ書いた形（`|+-`・`|-1+`）は、pnpm も読めない
      if (before !== '' && after !== '') unknown();
      const word = style === undefined ? wordYaml(value) : '';
      if (word === undefined) return unknown();
      i += 1;
      // 引用符つきの値と、注釈の後ろには、続きの行は来ない
      const open = word === null || !/^[ \t]*["']|[ \t]#/.test(value);
      out.set(name, style !== undefined ? block(at, style === '>', Number(digit), before || after) : open ? continued(word, at) : word);
    }
    return Object.fromEntries(out);
  };
  const list = (): string[] => {
    const out: string[] = [];
    const indent = next();
    const item = (at: number): boolean => /^-(?:[ \t]|$)/.test(lines[i]!.slice(at, at + 2));
    for (let at = indent; at > 0 || (at === 0 && indent === 0 && item(at)); at = next()) {
      if (at !== indent || !item(at)) unknown();
      let word = wordYaml(lines[i]!.slice(at + 1));
      if (word === null) {
        // `-` だけの行の値は、次の中身の行に在る
        i += 1;
        const inner = next();
        word = inner > at ? wordYaml(lines[i]!.slice(inner)) : undefined;
      }
      out.push(word ?? unknown());
      i += 1;
    }
    return out;
  };

  const out = new Map<string, unknown>();
  // pnpm は 2 つ外す
  if (text.startsWith('\uFEFF\uFEFF')) unknown('BOM が 2 つあります');
  if (next() === 0 && /^---(?:[ \t]+#|[ \t]*$)/.test(lines[i]!)) i += 1;
  for (let at = next(); at >= 0; at = next()) {
    // 文書の終わり。後ろに中身が在れば、pnpm は読めない
    if (at === 0 && /^\.{3}(?:[ \t]+#|[ \t]*$)/.test(lines[i]!)) {
      i += 1;
      if (next() >= 0) unknown();
      break;
    }
    const [name, value] = (at === 0 ? pairYaml(lines[i]!) : undefined) ?? unknown();
    const kind = Object.hasOwn(sections, name) ? sections[name] : undefined;
    const empty = emptyYaml(value);
    if (kind === undefined) {
      pass(0);
      i += 1;
      for (let inner = next(); inner > 0 || (empty && dash(inner)); inner = next()) { pass(inner); i += 1; }
      continue;
    }
    if (out.has(name)) unknown('同じ名前が 2 つあります');
    if (!empty && kind !== 'word') {
      const open = kind === 'list' ? '[' : '{';
      // 使う節の名前に括弧は無いので、行の最初の括弧が、値の始まり
      out.set(name, trimBlank(value).startsWith(open) ? flow(lines[i]!.indexOf(open)) : unknown());
    }
    if (kind === 'word') {
      const word = wordYaml(value) ?? (empty ? null : unknown());
      i += 1;
      // 値が次の行に在る形と、次の行に続く値は、scripts の値と同じに読む。引用符つきの値と、注釈の後ろには、続きの行は来ない
      out.set(name, word === null || !/^[ \t]*["']|[ \t]#/.test(value) ? continued(word, 0) : word);
      continue;
    }
    i += 1;
    if (empty) {
      // 値の `[ … ]`・`{ … }` が、次の行から始まる形（整形ツールは、長い 1 行の並びを、この形に直す）
      const inner = next();
      if (inner > 0 && lines[i]![inner] === (kind === 'list' ? '[' : '{')) {
        out.set(name, flow(inner));
        i += 1;
      } else out.set(name, kind === 'list' ? list() : pairs());
    }
  }
  return Object.fromEntries(out);
}

/** pnpm-workspace.yaml。全部が JSON の形（YAML としても、同じ中身に読める）なら、JSON として読む。 */
function parseWorkspace(text: string): Json {
  let json = /^\uFEFF?\s*\{/.test(text);
  if (json) try { parseJson(text); } catch { json = false; }
  return json ? parseLoose(text, Object.keys(WORKSPACE_YAML)) : parseYaml(text, WORKSPACE_YAML);
}

/** 読めなかった訳。`stopped` は、ツールもそこで止まる物。ほかは、ツールは読むかもしれない物で、`unread` に、`file` の後ろに続けて人に見せる訳が入る。 */
export type Unread = 'stopped' | { unread: string; file: string; text?: string };

/** `file` を読んで `parse` に渡す。無ければ undefined。 */
async function readFrom<T>(file: string, parse: (text: string) => T): Promise<T | Unread | undefined> {
  let text: string | undefined;
  try {
    text = await readRegularText(file);
    return parse(text);
  } catch (e) {
    if (isAbsent(e)) return undefined;
    if ((e as NodeJS.ErrnoException).code === 'EFBIG') return { file, unread: ' が大きすぎて、読めません' };
    if (e instanceof UnknownForm) return { file, unread: e.message, ...(text === undefined ? {} : { text }) };
    // 入れ子が深すぎて読み切れない（JSON.parse の投げる物は、npm・yarn・pnpm も読めない）
    return e instanceof RangeError ? { file, unread: ' の入れ子が深すぎて、読めません' } : 'stopped';
  }
}

/** pnpm が、1 つのパッケージを読むときに探す順。 */
const PNPM_FILES = ['package.json', 'package.json5', 'package.yaml'];

/** `dir` の package.json を、そのツールの読み方で読む。`from` は、package.json に写す物（`cp e.json package.json`）。 */
export async function readPackage(dir: string, tool: string, from?: string): Promise<Package | Unread | undefined> {
  const read = (file: string, parse: (text: string) => Json): Promise<Package | Unread | undefined> => readFrom(file, (text) => packageOf(dir, parse(text)));
  const json = await read(from ?? join(dir, 'package.json'), tool === 'bun' ? parseLoose : tool === 'node' ? parseNode : parseJson);
  if (tool !== 'pnpm') return json;
  const json5 = json === undefined ? await read(join(dir, 'package.json5'), parseLoose) : undefined;
  const got = json ?? json5 ?? await read(join(dir, 'package.yaml'), parseYaml);
  if (got === undefined || got === 'stopped' || 'unread' in got) return got;
  // 読んだ物より後ろの名前のファイルも在れば、作業場をまとめて走らせる形では、pnpm はそちらを読む（帳簿の B-059）
  const first = json !== undefined ? 0 : json5 !== undefined ? 1 : 2;
  for (const other of PNPM_FILES.slice(first + 1)) {
    // 「無い」と分かったときだけ、無いと読む。在るかを見られないときは、在るものとして止める側に倒す
    let there: boolean;
    try { there = (await stat(join(dir, other))).isFile(); } catch (e) { there = !isAbsent(e); }
    if (there) return { ...got, twin: `${PNPM_FILES[first]} と ${other}` };
  }
  return got;
}

/**
 * 読めない package.json の `text` に、`name` の scripts が在りえないか。綴りがどこにも無く、綴りを変える書き方（`\` の逃がし・数や真偽の
 * 名前）でもなければ、在りえない。UTF-8 でない中身（bun は UTF-16 も読む。字の間に NUL が挟まる）は、綴りを探せないので、在りうると見る。
 */
export function neverNames(text: string | undefined, name: string): boolean {
  return text !== undefined && /^[A-Za-z_@./][\w@./:-]*$/.test(name) && !/^(?:null|true|false|nan|infinity)$/i.test(name) && !text.includes('\\')
    && !/[\0\uFFFD]/.test(text) && !text.includes(name);
}

/** `dir` の package.json の scripts。package.json が無ければ undefined（ツールは何も走らせない）。 */
export async function readScripts(dir: string): Promise<Scripts | 'unreadable' | undefined> {
  const got = await readPackage(dir, 'npm');
  return got === undefined ? undefined : got === 'stopped' || 'unread' in got ? 'unreadable' : got.scripts;
}

/** 作業場のほかのパッケージの場所の並び（`packages/*`）。pnpm は、pnpm-workspace.yaml に書く。そのパッケージが作業場の根でなければ undefined。 */
export async function workspacePatterns(pkg: Package | undefined, dir: string, tool: string): Promise<string[] | Exclude<Unread, 'stopped'> | undefined> {
  if (tool !== 'pnpm') return pkg?.workspaces;
  const got = await readFrom(join(dir, 'pnpm-workspace.yaml'), (text) => strings(parseWorkspace(text)['packages']));
  // 開けないなら、pnpm も作業場の根と見ない
  return got === 'stopped' ? undefined : got;
}

/** 作業場のほかのパッケージを探すフォルダの数の上限。 */
const MAX_FOLDERS = 5000;
/** 並びとフォルダを照らす手間（`glob.ts` の `work` が数える、実際に見た所の数）の上限。見切るのに、長くて 3 秒ほどの数。越えたら、読み切れない。 */
const MAX_MATCHING = 200_000_000;

/** `glob.ts` の読まない形（`{a,b}`・`[ab]`・`@(a|b)`・`\\`）の区切りから下は、全部のフォルダに広げる。ツールの選ぶ物を、落とさないため。 */
function widest(pattern: string): string {
  const at = pattern.search(/[{}()[\]\\]/);
  return at < 0 ? pattern : `${pattern.slice(0, pattern.lastIndexOf('/', at) + 1)}**`;
}

/** ツールは「並び + /package.json」のファイルを探す。同じ形で照らす（`docs/**` は、docs そのものにも当たる。帳簿の B-058）。 */
const manifestIn = (folder: string): string => `${folder}/package.json`;

/**
 * 並びに当たるフォルダ（`node_modules` と `.git` の中は見ない）。照らし切れなければ、何が多いのかを言う文。
 *
 * ツールが選ぶ物を、落とさない側に倒す。フォルダを指すリンクは辿る（ツールも辿る。帳簿の B-060）。除外（`!型`）は、ツールが確かに外す形だけを
 * 使う。yarn は除外を読まない。bun は、型でなく道で書いたフォルダを外さない。名前の途中の `**`（ツールは `*` と読む）、ほかの記号の入った型、
 * `.` で始まる名前のフォルダは、外さない（npm 10.9.9・pnpm 10.28.0・yarn 1.22.22・bun 1.4.4 で見た動き）。
 *
 * `bare` を渡すと、中を読めて、package.json の名前（pnpm の package.json5・package.yaml も）が 1 つも無かったフォルダを足す。
 * 呼ぶ側は、そのフォルダの package.json を読みに行かずに済む（フォルダが数千個の作業場で、1 つずつ訊かないため。帳簿の B-064）。
 * 中を読んでいないフォルダ（並びのいちばん深い段と、読めないフォルダ）は、足さない。
 */
export async function workspaceFolders(root: string, patterns: readonly string[], tool = '', bare?: Set<string>): Promise<string[] | { unread: string }> {
  // 作業場の外を回って戻る道（`../w/p/*`）は、根からの道に直す
  const base = `/${root.split(sep).filter((part) => part !== '').join('/')}`;
  const inside = (path: string): string => {
    const abs = posix.resolve(base, path);
    return path.startsWith('..') && abs.startsWith(`${base}/`) ? abs.slice(base.length + 1) : posix.normalize(path);
  };
  const clean = patterns.map((p) => p.replace(/^(!?)(.+)$/s, (_, not: string, path: string) => not + inside(path)).replace(/\/+$/, ''));
  // `!(x)/*` は、除外ではなく「x でない名前」の型
  const negated = (p: string): boolean => p.startsWith('!') && !p.startsWith('!(');
  const wanted = clean.filter((p) => !negated(p)).map(widest);
  const refused = tool === 'yarn' ? [] : clean.filter(negated).map((p) => p.slice(1))
    .filter((p) => /^[\w@.\-/*]+$/.test(p) && p.split('/').every((part) => part !== '..' && (!part.includes('**') || part === '**')));
  const deepest = wanted.reduce((most, p) => Math.max(most, p.includes('**') ? Infinity : p.split('/').length), 0);
  const length = clean.reduce((sum, p) => sum + p.length, 0);
  const work = { left: MAX_MATCHING };
  const hit = (p: string): ((path: string) => boolean) => matcher(manifestIn(p), { work });
  const takes = wanted.map(hit);
  const drops = refused.map(hit);
  // bun は、型でなく道で書いたフォルダを、除外に当たっても走らせる
  const fixed = tool === 'bun' ? wanted.filter((p) => !p.includes('*')).map(hit) : [];
  let walked = 0;
  const out: string[] = [];
  // リンクで着いた場所。輪になったリンクを、回り続けない
  const linked = new Set<string>();
  let level = [root];
  for (let depth = 1, seen = 0; depth <= deepest && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (const dir of level) {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; } // 読めないフォルダは、ツールも読めない
      // 名前の大小を区別しない所では、ツールは PACKAGE.JSON も読む。大小を揃えて探す
      if (bare && !entries.some((e) => PNPM_FILES.includes(e.name.toLowerCase()))) bare.add(dir);
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const at = join(dir, e.name);
        if (e.isSymbolicLink()) {
          const real = await realpath(at).then(async (to) => ((await stat(to)).isDirectory() ? to : undefined), () => undefined);
          if (real === undefined || linked.has(real)) continue;
          linked.add(real);
        } else if (!e.isDirectory()) continue;
        if ((seen += 1) > MAX_FOLDERS) continue;
        const rel = relative(root, at).split(sep).join('/');
        next.push(at);
        walked += rel.length;
        const file = manifestIn(rel);
        const hidden = rel.split('/').some((part) => part.startsWith('.'));
        if (takes.some((hits) => hits(file)) && (hidden || fixed.some((hits) => hits(file)) || !drops.some((hits) => hits(file)))) out.push(at);
        if (work.left < 0) return { unread: length > walked ? '作業場のパッケージの並びが長すぎて、読み切れません' : '作業場のフォルダが多すぎて、パッケージの並びと照らし切れません' };
      }
    }
    level = next;
  }
  return out;
}

const nameLike = (pattern: string): RegExp => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.^$\\/+?()[\]{}|]/g, '\\$&')).join('.*')}$`);
const within = (dir: string, at: string): boolean => dir === at || dir.startsWith(at + sep);
/** 道を、リンクと短い名前を辿った本当の道にする（パッケージの場所と、同じ綴りで比べるため）。無い道は、綴りのまま。 */
const canonical = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };

/** npm の `-w`: 名前か、道（その中のパッケージも）。 */
export function selectNamed(all: readonly Package[], names: readonly string[], cwds: readonly string[]): Package[] {
  return all.filter((p) => names.some((n) => p.name === n || cwds.some((cwd) => within(p.dir, canonical(resolve(cwd, n))))));
}

/** pnpm と bun の `--filter`。依存を辿る形（`a...`）と、変わった物だけの形（`[main]`）は、どれが走るか分からないので、全部を読む。 */
export function selectFiltered(all: readonly Package[], filters: readonly string[], cwd: string, tool: string): Package[] {
  const match = (filter: string): Package[] => {
    if (filter.includes('...') || filter.includes('[')) return [...all];
    const place = /^\{(.+)\}$/.exec(filter)?.[1] ?? (/^\.{1,2}(?:[\\/]|$)/.test(filter) ? filter : undefined);
    if (place !== undefined) {
      const given = resolve(cwd, place);
      const at = given.includes('*') ? given : canonical(given);
      // 型で選ぶ形も、「型 + /package.json」で照らす（`./docs/**` は、docs そのものも選ぶ）
      return all.filter((p) => (at.includes('*') ? minimatch(manifestIn(p.dir), manifestIn(at.split(sep).join('/'))) : tool === 'bun' ? p.dir === at : within(p.dir, at)));
    }
    const named = (pattern: string): Package[] => {
      // `*` の多い型と長い名前では、照合が返らないことが在る。時間の上限つきで当て、超えたら全部を選ぶ（落とさない側）
      const hit = new Set(matchingNames(nameLike(pattern), all.flatMap((p) => (p.name === undefined ? [] : [p.name]))));
      return all.filter((p) => p.name !== undefined && hit.has(p.name));
    };
    const hits = named(filter);
    // pnpm は、当たる名前が無ければ、`@…/` の付いた名前の、1 つだけの物を選ぶ
    if (hits.length > 0 || tool !== 'pnpm' || /^@|\//.test(filter)) return hits;
    const scoped = named(`@*/${filter}`);
    return scoped.length === 1 ? scoped : [];
  };
  const wanted = filters.filter((f) => !f.startsWith('!'));
  const refused = filters.filter((f) => f.startsWith('!') && !f.includes('...') && !f.includes('[')).flatMap((f) => match(f.slice(1)));
  const picked = wanted.length > 0 ? new Set(wanted.flatMap(match)) : new Set(all);
  return all.filter((p) => picked.has(p) && !refused.includes(p));
}
