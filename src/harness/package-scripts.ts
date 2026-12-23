/**
 * パッケージのツール（npm・pnpm・yarn・bun・`node --run`）が走らせる、package.json の scripts の読み方。
 *
 * 命令に書いてある書き込み先しか見ていなかったので、scripts に `echo BAD=1 > .env` を書いて `npm run x` を走らせると、
 * 守っているファイルを書き換えられた（帳簿の B-034）。`command-boundary.ts` が本文を読み、清掃員（`cleanup-commands.ts`）も同じ読み方を使う。
 */
import { join } from 'node:path';
import { options, type Options } from './command-writes.ts';
import { isAbsent, readRegularText } from './put-back.ts';

export type Scripts = Record<string, unknown>;

/** `dir` の package.json の scripts。package.json が無ければ undefined（ツールは何も走らせない）。 */
export async function readScripts(dir: string): Promise<Scripts | 'unreadable' | undefined> {
  try {
    const data = JSON.parse((await readRegularText(join(dir, 'package.json'))).replace(/^\uFEFF/, '')) as { scripts?: unknown };
    return data.scripts && typeof data.scripts === 'object' ? data.scripts as Scripts : {};
  } catch (e) {
    // 無ければ npm が「命令がありません」と返すだけで、何も走らない
    return isAbsent(e) ? undefined : 'unreadable';
  }
}

/** 名前を指して走らせると、その前と後ろに走るもの。 */
export const withHooks = (name: string): string[] => [`pre${name}`, name, `post${name}`];

/** scripts を名前で走らせる綴り（`npm run`）と、`test` を走らせる綴り。 */
export const RUN_WORDS: ReadonlySet<string> = new Set(['run', 'run-script', 'rum', 'urn']);
export const TEST_WORDS: ReadonlySet<string> = new Set(['test', 't', 'tst']);

/** node の、次の語を値として取る選択肢。 */
export const NODE_VALUED: ReadonlySet<string> = new Set([
  '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-concurrency',
  '--test-timeout', '--test-shard', '--test-isolation', '--test-coverage-include', '--test-coverage-exclude', '--import',
  '--require', '-r', '--loader', '--experimental-loader', '--conditions', '-C', '--env-file', '--input-type', '--watch-path',
  '--run',
]);

/**
 * 走る命令の名前。形（npm-run-all・concurrently の `lint:*`・`build:**`、pnpm の `/^lint:.*$/`）なら、当たる名前を全部。
 * `*` は `:` も越えて当てる（ツールより多めに読む側に倒す）。読めない正規表現なら全部の名前を読む
 */
export function matchingScripts(pattern: string, names: string[]): string[] {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    try {
      const re = new RegExp(pattern.slice(1, -1));
      return names.filter((n) => re.test(n));
    } catch {
      return names;
    }
  }
  const special = pattern.search(/[*?[\]{}()!@+|]/);
  if (special < 0) return [pattern];
  // `*`・`?` のほかの形（`{a,b}`・`[ab]`・`!(fix)`）は、その前までが同じ名前を全部読む（多めに読む）
  if (/[[\]{}()!@+|]/.test(pattern)) return names.filter((n) => n.startsWith(pattern.slice(0, special)));
  const re = new RegExp(`^${[...pattern].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.^$\\/]/g, '\\$&'))).join('')}$`);
  return names.filter((n) => re.test(n));
}

/** 命令が scripts を走らせる形。`dir` は、package.json の場所を指す選択肢の値（無ければ、命令が走る場所）。 */
export interface ScriptCall {
  dir: string | undefined;
  /** その package.json で走る scripts の名前（在るものとは限らない）。 */
  names(scripts: Scripts): string[];
}

/**
 * ツールごとの選択肢（読み方は `options`）。npm は 10.9 の設定の一覧から、値を取るものと、その頭と同じ綴りの旗。
 * ほかのツールは、名前の前に置く主なものだけ
 */
const SPECS: Record<string, [short: string, long: string]> = {
  npm: ['C:w:c:m:L:', 'access= also= audit audit-level= auth-type= before= browser= ca= cache= cafile= call= cidr= cpu= depth= diff= editor= fetch-retries= fetch-timeout= git= global globalconfig= heading= '
    + 'https-proxy= ignore-scripts include= install-strategy= libc= local-address= location= loglevel= logs-dir= logs-max= maxsockets= message= node-options= noproxy= omit= only= os= otp= '
    + 'pack-destination= prefix= preid= provenance proxy= registry= save save-prefix= scope= script-shell= tag= tag-version-prefix= umask= user-agent= userconfig= workspace= workspaces'],
  pnpm: ['C:F:rw', 'dir= prefix= filter= filter-prod= loglevel= reporter= registry= store-dir= modules-dir= script-shell= global ignore-scripts recursive workspace-root'],
  yarn: ['', 'cwd= registry= cache-folder= modules-folder= mutex= network-timeout= ignore-scripts'],
  bun: ['F:r:', 'cwd= filter= env-file= preload= registry= cache-dir= global ignore-scripts'],
  node: ['r:C:', `${[...NODE_VALUED].filter((o) => o.startsWith('--')).map((o) => `${o.slice(2)}=`).join(' ')} test watch`],
};

const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
const NPM_INSTALLS = new Set([
  'install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean',
]);
/** 入れたあとに `test` も走らせる形。 */
const INSTALL_TESTS = new Set(['install-test', 'it', 'install-ci-test', 'cit', 'clean-install-test', 'sit']);
/** npm の決まった名前の命令が走らせるもの。 */
const NPM_HOOKS: Record<string, string[]> = {
  pack: ['prepack', 'prepare', 'postpack'],
  publish: ['prepublishOnly', 'prepack', 'prepare', 'postpack', 'publish', 'postpublish'],
  version: ['preversion', 'version', 'postversion'],
};

/** 命令が package.json の scripts を走らせる形なら、その読み方。走らせない形・分からない形は undefined。 */
export function scriptCall(tool: string, args: readonly string[]): ScriptCall | undefined {
  if (!Object.hasOwn(SPECS, tool)) return undefined;
  const spec = SPECS[tool]!;
  // npm は、選択肢を `--` より前のどこにでも書ける。ほかは、名前の後ろの語が script に渡る
  const first = options(args, ...spec, tool !== 'npm');
  if (tool === 'node') {
    const name = first.values('run')[0];
    // node は、前と後ろの scripts を走らせない
    return name === undefined ? undefined : { dir: undefined, names: () => [name] };
  }
  const sub = first.rest[0];
  const run = sub !== undefined && RUN_WORDS.has(sub) && (tool === 'npm' || sub.startsWith('run'));
  const installs = sub === undefined ? tool === 'yarn' && !first.has('version', 'help', 'v', 'h')
    : tool === 'npm' ? NPM_INSTALLS.has(sub) : sub === 'install' || (tool !== 'yarn' && sub === 'i');
  const tested = (tool === 'npm' || tool === 'pnpm') && sub !== undefined && INSTALL_TESTS.has(sub);
  // 名前だけで走らせる形（`pnpm x -C sub`）の後ろの語は、script に渡る
  const after = tool !== 'npm' && (run || installs || tested) ? options(first.rest.slice(1), ...spec, run) : undefined;
  const got: Options[] = after ? [first, after] : [first];
  const has = (...names: string[]): boolean => got.some((o) => o.has(...names));
  // 作業場のほかの package.json を選ぶ形は、どれが走るか分からない
  if (has('workspace', 'workspaces', 'workspace-root', 'filter', 'filter-prod', 'recursive', 'F', 'w') || (tool === 'pnpm' && has('r'))) return undefined;
  const dir = got.flatMap((o) => o.values('prefix', 'C', 'dir', 'cwd')).at(-1);
  const rest = after?.rest ?? first.rest.slice(1);
  const bare = has('ignore-scripts');
  const call = (names: ScriptCall['names']): ScriptCall => ({ dir, names });
  /** 在る名前だけを、前と後ろも付けて走らせる（無い名前なら、前と後ろも走らない）。 */
  const named = (name: string) => (scripts: Scripts): string[] => (!Object.hasOwn(scripts, name) ? [] : bare ? [name] : withHooks(name));

  if (run) {
    const name = rest[0];
    if (name === undefined) return undefined;
    if (tool === 'pnpm' && /^\/.+\/$/.test(name)) return call((s) => matchingScripts(name, Object.keys(s)).flatMap((n) => named(n)(s)));
    return call(tool === 'npm' && name === 'restart' ? restart : named(name));
  }
  const here = rest.every((a) => a === '.');
  if (installs || tested) {
    // 入れる物を名指した形と、全体へ入れる形は、ここの scripts を走らせない
    const hooks = here && !bare && !has('g', 'global') ? INSTALL_HOOKS : [];
    return call((s) => [...hooks, ...(tested ? named('test')(s) : [])]);
  }
  if (sub === undefined) return undefined;
  if (tool === 'npm') {
    if (Object.hasOwn(NPM_HOOKS, sub)) return bare || (sub === 'version' ? rest.length === 0 : !here) ? undefined : call(() => NPM_HOOKS[sub]!);
    if (TEST_WORDS.has(sub)) return call(named('test'));
    if (sub === 'restart') return call(restart);
    return sub === 'start' || sub === 'stop' ? call(named(sub)) : undefined;
  }
  // `bun test`・`bun x` は、bun 自身の命令
  if (tool === 'bun' && (sub === 'test' || sub === 'x')) return undefined;
  if (tool === 'pnpm' && sub === 'restart') return call((s) => ['stop', 'restart', 'start'].flatMap((n) => named(n)(s)));
  return call(named(tool === 'pnpm' && TEST_WORDS.has(sub) ? 'test' : sub));

  /** npm は、`restart` が無ければ、止めてから始める。 */
  function restart(scripts: Scripts): string[] {
    if (Object.hasOwn(scripts, 'restart')) return named('restart')(scripts);
    return [...(bare ? [] : ['prerestart']), ...named('stop')(scripts), ...named('start')(scripts), ...(bare ? [] : ['postrestart'])];
  }
}
