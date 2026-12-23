/**
 * package.json（pnpm なら package.json5・package.yaml も）と、作業場のほかのパッケージ（workspaces）の読み方。
 *
 * ツールが読める物を読めずに黙って通すと、その scripts が守っているファイルに書けた（帳簿の B-034）。
 */
import { readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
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
const record = (value: unknown): Json => (value !== null && typeof value === 'object' ? value as Json : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);

function packageOf(dir: string, data: Json): Package {
  const listed = data['workspaces'];
  return {
    dir,
    name: typeof data['name'] === 'string' ? data['name'] : undefined,
    scripts: record(data['scripts']),
    deps: ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => Object.keys(record(data[k]))),
    workspaces: listed === undefined ? undefined : strings(Array.isArray(listed) ? listed : record(listed)['packages']),
  };
}

const parseJson = (text: string): Json => record(JSON.parse(text.replace(/^\uFEFF/, '')));

/** 注釈・末尾のカンマ・`'…'`・引用符の無い名前のある JSON を読む（bun の package.json と、pnpm の package.json5）。 */
export function parseLoose(text: string): Json {
  const strict = text.replace(/^\uFEFF/, '').replace(
    /("(?:[^"\\]|\\[^])*")|'((?:[^'\\]|\\[^])*)'|\/\/[^\n]*|\/\*[^]*?\*\/|([\w$.+-]+)|,(?=(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)*[}\]])/g,
    (whole, double: string | undefined, single: string | undefined, bare: string | undefined) => {
      if (double !== undefined) return double.replace(/\\\r?\n/g, '');
      if (single !== undefined) return `"${single.replace(/\\\r?\n/g, '').replace(/\\'/g, "'").replace(/(\\[^])|"/g, (_, kept: string | undefined) => kept ?? '\\"')}"`;
      if (bare === undefined) return '';
      return /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(bare) ? whole : JSON.stringify(bare);
    },
  );
  return record(JSON.parse(strict));
}

/** YAML の 1 つの値（引用符の無い語・`'…'`・`"…"`）。 */
function scalar(text: string): string {
  const quoted = /^"((?:[^"\\]|\\.)*)"|^'((?:[^']|'')*)'/.exec(text);
  if (quoted?.[1] !== undefined) { try { return JSON.parse(`"${quoted[1]}"`) as string; } catch { return quoted[1]; } }
  return quoted ? quoted[2]!.replaceAll("''", "'") : text.replace(/\s+#.*$/, '').trim();
}

/** YAML から、package.yaml と pnpm-workspace.yaml に出る形（名前と値・字下げした名前と値・`- 値` の並び・`|`・`>`）だけを読む。 */
export function parseYaml(text: string): Json {
  const out: Json = {};
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const indentOf = (line: string): number => line.length - line.trimStart().length;
  const blank = (line: string): boolean => /^\s*(#.*)?$/.test(line);
  let inside: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (blank(line)) continue;
    const indent = indentOf(line);
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      if (inside !== undefined) out[inside] = [...strings(out[inside]), scalar(item[1]!)];
      continue;
    }
    const pair = /^\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#][^#]*?)\s*:(?:\s+(.*))?$/.exec(line);
    if (!pair) continue;
    const key = scalar(pair[1]!);
    let value = (pair[2] ?? '').trim();
    if (/^[|>][+-]?\d*$/.test(value)) {
      const body: string[] = [];
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === '' || indentOf(lines[i + 1]!) > indent)) body.push(lines[i += 1]!.trim());
      value = body.join(value.startsWith('|') ? '\n' : ' ').trim();
    } else {
      // 字下げして続く行は、同じ値の続き
      while (value !== '' && i + 1 < lines.length && !blank(lines[i + 1]!) && indentOf(lines[i + 1]!) > indent) value += ` ${lines[i += 1]!.trim()}`;
      value = scalar(value);
    }
    if (indent === 0) { inside = value === '' ? key : undefined; out[key] = value === '' ? {} : value; }
    else if (inside !== undefined && !Array.isArray(out[inside])) (out[inside] as Json)[key] = value;
  }
  return out;
}

/** 読めなかった訳。`large` は、ツールは読めるのに、ここでは大きすぎて読まない物。 */
export type Unread = 'large' | 'broken';

/** `file` を package.json として読む。無ければ undefined。 */
async function readFrom(dir: string, file: string, parse: (text: string) => Json): Promise<Package | Unread | undefined> {
  try {
    return packageOf(dir, parse(await readRegularText(file)));
  } catch (e) {
    if (isAbsent(e)) return undefined;
    return (e as NodeJS.ErrnoException).code === 'EFBIG' ? 'large' : 'broken';
  }
}

/** `dir` の package.json を、そのツールの読み方で読む。`from` は、package.json に写す物（`cp e.json package.json`）。 */
export async function readPackage(dir: string, tool: string, from?: string): Promise<Package | Unread | undefined> {
  const parse = tool === 'bun' ? parseLoose : parseJson;
  const json = await readFrom(dir, from ?? join(dir, 'package.json'), parse);
  if (json !== undefined || tool !== 'pnpm') return json;
  return await readFrom(dir, join(dir, 'package.json5'), parseLoose) ?? readFrom(dir, join(dir, 'package.yaml'), parseYaml);
}

/** `dir` の package.json の scripts。package.json が無ければ undefined（ツールは何も走らせない）。 */
export async function readScripts(dir: string): Promise<Scripts | 'unreadable' | undefined> {
  const got = await readPackage(dir, 'npm');
  return typeof got === 'string' ? 'unreadable' : got?.scripts;
}

/** 作業場のほかのパッケージの場所の並び（`packages/*`）。pnpm は、pnpm-workspace.yaml に書く。そのパッケージが作業場の根でなければ undefined。 */
export async function workspacePatterns(pkg: Package | undefined, dir: string, tool: string): Promise<string[] | undefined> {
  if (tool !== 'pnpm') return pkg?.workspaces;
  try {
    return strings(parseYaml(await readRegularText(join(dir, 'pnpm-workspace.yaml')))['packages']);
  } catch {
    // 無い・読めないなら、pnpm も作業場の根と見ない
    return undefined;
  }
}

/** 作業場のほかのパッケージを探すフォルダの数の上限。 */
const MAX_FOLDERS = 5000;

/** 並びに当たるフォルダ（`node_modules` と `.git` の中は見ない）。 */
export async function workspaceFolders(root: string, patterns: readonly string[]): Promise<string[]> {
  const clean = patterns.map((p) => p.replace(/^(!?)\.\//, '$1').replace(/\/+$/, ''));
  const wanted = clean.filter((p) => !p.startsWith('!'));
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

/** npm の `-w`: 名前か、道（その中のパッケージも）。 */
export function selectNamed(all: readonly Package[], names: readonly string[], cwds: readonly string[]): Package[] {
  return all.filter((p) => names.some((n) => p.name === n || cwds.some((cwd) => within(p.dir, resolve(cwd, n)))));
}

/** pnpm と bun の `--filter`。依存を辿る形（`a...`）と、変わった物だけの形（`[main]`）は、どれが走るか分からないので、全部を読む。 */
export function selectFiltered(all: readonly Package[], filters: readonly string[], cwd: string, tool: string): Package[] {
  const match = (filter: string): Package[] => {
    if (filter.includes('...') || filter.includes('[')) return [...all];
    const place = /^\{(.+)\}$/.exec(filter)?.[1] ?? (/^\.{1,2}(?:[\\/]|$)/.test(filter) ? filter : undefined);
    if (place !== undefined) {
      const at = resolve(cwd, place);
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
