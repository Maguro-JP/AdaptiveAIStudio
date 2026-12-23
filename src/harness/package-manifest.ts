/**
 * package.json（pnpm なら package.json5・package.yaml も）と、作業場のほかのパッケージ（workspaces）の読み方。
 *
 * ツールが読める物を読めずに黙って通すと、その scripts が守っているファイルに書けた（帳簿の B-034）。
 */
import { realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join, posix, relative, resolve, sep } from 'node:path';
import { minimatch } from './glob.ts';
import { isAbsent, readRegularText } from './put-back.ts';

export type Scripts = Record<string, unknown>;

/** 1 つの package.json。`deps` は、依存に書いた名前。 */
export interface Package {
  dir: string;
  name: string | undefined;
  scripts: Scripts;
  deps: string[];
  workspaces: string[] | undefined;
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

/** ツールは読むかもしれないのに、ここの読み手が知らない形。`line` は 1 から数える。 */
class UnknownForm extends SyntaxError {
  readonly line: number;
  readonly why: string;
  constructor(line: number, why = '') { super(`${line} 行目を読めません`); this.line = line; this.why = why; }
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
export function parseLoose(text: string): Json {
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
        if (out.has(name) && (strict || (depth === 0 && USED.includes(name)))) unknown('同じ名前が 2 つあります');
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
/** 名前の後ろの `:`（後ろが空白か行末）。引用符の無い語の中には来ない。 */
const COLON = /:(?:[ \t]|$)/;
/** 引用符の無い語として読まない始まり（`{`・`&`・`*`・`<<`・`?`・`!` など）。 */
const NOT_PLAIN = /^(?:[[\]{},#&*!|>'"%@`?]|<<|[-:](?:[ \t]|$))/;
/** 引用符の無い名前にしない語。数・真偽・日付は、YAML が別の綴りの名前にする（`0x10` は `16`）。 */
const NOT_NAME = /^(?:[-:.+=<~]|(?:true|false|null)$|(?!(?:0|[1-9]\d{0,14})$)(?:0x[\da-f_]+|\d[\d_.:+eobtz \t-]*)$)/i;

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
    return got && /^(?:$|[ \t]+(?:#|$))/.test(text.slice(got[1])) ? got[0] : undefined;
  }
  const note = text.search(/[ \t]#/);
  const plain = note < 0 ? text : trimBlank(text.slice(0, note));
  return NOT_PLAIN.test(plain) || COLON.test(plain) ? undefined : plain;
}

/** 1 行の並び（`[a, "b", 'c']`）。読めない形なら undefined。 */
function rowYaml(given: string): string[] | undefined {
  const text = trimBlank(given);
  const out: string[] = [];
  let at = 1;
  const skip = (): string | undefined => { while (text[at] === ' ' || text[at] === '\t') at += 1; return text[at]; };
  while (skip() !== ']') {
    if (text[at] === '"' || text[at] === "'") {
      const got = quotedYaml(text, at);
      if (!got) return undefined;
      out.push(got[0]);
      at = got[1];
    } else {
      const from = at;
      while (at < text.length && text[at] !== ',' && text[at] !== ']') at += 1;
      const plain = trimBlank(text.slice(from, at));
      if (!/^[\w./][\w./*@+ \t-]*$/.test(plain)) return undefined;
      out.push(plain);
    }
    if (skip() === ',') at += 1;
    else if (text[at] !== ']') return undefined;
  }
  return /^(?:$|[ \t]+(?:#|$))/.test(text.slice(at + 1)) ? out : undefined;
}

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
 * （帳簿の B-049）。使わない節の中身は、字下げの続く限り読み飛ばす。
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
  /** `|` と `>` の本文。`indent` は、名前の字下げ。 */
  const block = (indent: number, folded: boolean, given: number): string => {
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
    while (body.at(-1) === '') body.pop();
    if (!folded) return body.join('\n');
    // `>` は、空行と、さらに字下げした行の所で改行を残す。1 行に繋がる形だけを読む
    if (body.some((line) => line === '' || line[0] === ' ' || line[0] === '\t')) { i = start; unknown(); }
    return body.join(' ');
  };
  const pairs = (): Json => {
    const out = new Map<string, unknown>();
    const indent = next();
    for (let at = indent; at > 0; at = next()) {
      const [name, value] = (at === indent ? pairYaml(lines[i]!.slice(at)) : undefined) ?? unknown();
      if (out.has(name)) unknown('同じ名前が 2 つあります');
      const [, style, digit] = /^[ \t]*([|>])[+-]?([1-9]?)[+-]?(?:[ \t]+#|[ \t]*$)/.exec(value) ?? []; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      const word = style === undefined ? wordYaml(value) : '';
      if (word === undefined) unknown();
      i += 1;
      out.set(name, style === undefined ? word : block(at, style === '>', Number(digit)));
    }
    return Object.fromEntries(out);
  };
  const list = (): string[] => {
    const out: string[] = [];
    const indent = next();
    for (let at = indent; at > 0; at = next()) {
      const line = lines[i]!;
      out.push((at === indent && /^-[ \t]/.test(line.slice(at, at + 2)) ? wordYaml(line.slice(at + 1)) : undefined) ?? unknown());
      i += 1;
    }
    return out;
  };

  const out = new Map<string, unknown>();
  if (next() === 0 && /^---(?:[ \t]+#|[ \t]*$)/.test(lines[i]!)) i += 1;
  for (let at = next(); at >= 0; at = next()) {
    const [name, value] = (at === 0 ? pairYaml(lines[i]!) : undefined) ?? unknown();
    const kind = Object.hasOwn(sections, name) ? sections[name] : undefined;
    if (kind === undefined) {
      do i += 1; while (i < lines.length && (lines[i]!.startsWith(' ') || emptyYaml(lines[i]!)));
      continue;
    }
    if (out.has(name)) unknown('同じ名前が 2 つあります');
    const empty = emptyYaml(value);
    if (!empty && kind !== 'word') out.set(name, (kind === 'list' && trimBlank(value).startsWith('[') ? rowYaml(value) : undefined) ?? unknown());
    if (kind === 'word') out.set(name, wordYaml(value) ?? (empty ? null : unknown()));
    i += 1;
    if (empty && kind !== 'word') out.set(name, kind === 'list' ? list() : pairs());
  }
  return Object.fromEntries(out);
}

/** 読めなかった訳。`stopped` は、ツールもそこで止まる物。ほかは、ツールは読むかもしれない物で、`unread` に人に見せる訳が入る。 */
export type Unread = 'stopped' | { unread: string };

/** `file` を読んで `parse` に渡す。無ければ undefined。 */
async function readFrom<T>(file: string, parse: (text: string) => T): Promise<T | Unread | undefined> {
  try {
    return parse(await readRegularText(file));
  } catch (e) {
    if (isAbsent(e)) return undefined;
    if ((e as NodeJS.ErrnoException).code === 'EFBIG') return { unread: `${basename(file)} が大きすぎて、読めません` };
    if (e instanceof UnknownForm) return { unread: `${basename(file)} の ${e.line} 行目を読めません${e.why && `（${e.why}）`}` };
    // 入れ子が深すぎて読み切れない（JSON.parse の投げる物は、npm・yarn・pnpm も読めない）
    return e instanceof RangeError ? { unread: `${basename(file)} の入れ子が深すぎて、読めません` } : 'stopped';
  }
}

/** `dir` の package.json を、そのツールの読み方で読む。`from` は、package.json に写す物（`cp e.json package.json`）。 */
export async function readPackage(dir: string, tool: string, from?: string): Promise<Package | Unread | undefined> {
  const read = (file: string, parse: (text: string) => Json): Promise<Package | Unread | undefined> => readFrom(file, (text) => packageOf(dir, parse(text)));
  const json = await read(from ?? join(dir, 'package.json'), tool === 'bun' ? parseLoose : parseJson);
  if (json !== undefined || tool !== 'pnpm') return json;
  return await read(join(dir, 'package.json5'), parseLoose) ?? read(join(dir, 'package.yaml'), parseYaml);
}

/** `dir` の package.json の scripts。package.json が無ければ undefined（ツールは何も走らせない）。 */
export async function readScripts(dir: string): Promise<Scripts | 'unreadable' | undefined> {
  const got = await readPackage(dir, 'npm');
  return got === undefined ? undefined : got === 'stopped' || 'unread' in got ? 'unreadable' : got.scripts;
}

/** 作業場のほかのパッケージの場所の並び（`packages/*`）。pnpm は、pnpm-workspace.yaml に書く。そのパッケージが作業場の根でなければ undefined。 */
export async function workspacePatterns(pkg: Package | undefined, dir: string, tool: string): Promise<string[] | { unread: string } | undefined> {
  if (tool !== 'pnpm') return pkg?.workspaces;
  const got = await readFrom(join(dir, 'pnpm-workspace.yaml'), (text) => strings(parseYaml(text, WORKSPACE_YAML)['packages']));
  // 開けないなら、pnpm も作業場の根と見ない
  return got === 'stopped' ? undefined : got;
}

/** 作業場のほかのパッケージを探すフォルダの数の上限。 */
const MAX_FOLDERS = 5000;

/** `glob.ts` の読まない形（`{a,b}`・`[ab]`・`@(a|b)`・`\\`）の区切りから下は、全部のフォルダに広げる。ツールの選ぶ物を、落とさないため。 */
function widest(pattern: string): string {
  const at = pattern.search(/[{}()[\]\\]/);
  return at < 0 ? pattern : `${pattern.slice(0, pattern.lastIndexOf('/', at) + 1)}**`;
}

/** 並びに当たるフォルダ（`node_modules` と `.git` の中は見ない）。 */
export async function workspaceFolders(root: string, patterns: readonly string[]): Promise<string[]> {
  const clean = patterns.map((p) => p.replace(/^(!?)(.+)$/s, (_, not: string, path: string) => not + posix.normalize(path)).replace(/\/+$/, ''));
  const wanted = clean.filter((p) => !p.startsWith('!')).map(widest);
  const refused = clean.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  const deepest = wanted.some((p) => p.includes('**')) ? Infinity : Math.max(0, ...wanted.map((p) => p.split('/').length));
  const out: string[] = [];
  let level = [root];
  for (let depth = 1, seen = 0; depth <= deepest && level.length > 0; depth += 1) {
    const next: string[] = [];
    for (const dir of level) {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; } // 読めないフォルダは、ツールも読めない
      for (const e of entries) {
        if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git' || (seen += 1) > MAX_FOLDERS) continue;
        const at = join(dir, e.name);
        const rel = relative(root, at).split(sep).join('/');
        next.push(at);
        if (wanted.some((p) => minimatch(rel, p)) && !refused.some((p) => minimatch(rel, p))) out.push(at);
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
      return all.filter((p) => (at.includes('*') ? minimatch(p.dir, at) : tool === 'bun' ? p.dir === at : within(p.dir, at)));
    }
    const named = (pattern: string): Package[] => all.filter((p) => p.name !== undefined && nameLike(pattern).test(p.name));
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
