/**
 * パッケージのツール（npm・pnpm・yarn・bun・`node --run`）の命令が、package.json のどの scripts を走らせるか。
 *
 * 命令に書いてある書き込み先しか見ていなかったので、scripts に `echo BAD=1 > .env` を書いて `npm run x` を走らせると、
 * 守っているファイルを書き換えられた（帳簿の B-034）。`command-boundary.ts` が、ここで分かった本文を読む。
 *
 * 対応は、npm 10.9.9・pnpm 10.28.0・yarn 1.22.22・bun 1.4.4・node 22.23.5 を走らせて確かめた物。
 */
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { options, type Options } from './command-writes.ts';
import { selectFiltered, selectNamed, type Package, type Scripts } from './package-manifest.ts';
import { BUN, NPM, NPX, PNPM, PNPM_REST, PNPM_RUN, YARN, YARN_BOUND, YARN_FLAGS, abbreviated, nopt } from './package-options.ts';
import { NODE_VALUED, matchingScripts } from './package-scripts.ts';
import { matchingNames } from './bounded-match.ts';

/** 走る scripts の 1 つ。`args` は、本文の後ろに足す語。`body` は、package.json に無いときにツールが使う本文。 */
export interface Pick { name: string; args?: readonly string[]; body?: string }

/** 命令が動く作業場。`near` はいちばん近い package.json、`cwds` は命令が走るフォルダ、`listed` は作業場のほかのパッケージの並びが書いてあるか。 */
export interface Workplace { root: Package; near: Package; members: Package[]; cwds: string[]; listed: boolean }

/** 命令が scripts か、渡された命令を走らせる形。 */
export interface ScriptCall {
  tool: string;
  /** 走る前に移るフォルダ（`--prefix` の値・`npm pack ./sub` の sub）。 */
  dir?: string | undefined;
  /** そこに package.json が無ければ、親のフォルダへ探すか。 */
  up?: boolean;
  /** 走るパッケージを選ぶ。無ければ、いちばん近い package.json の物だけ。 */
  choose?: ((at: Workplace) => Package[]) | undefined;
  /** 並びが書いていなくても、下のフォルダのパッケージを全部探すか（pnpm の `-r`・`--filter`、bun の `run --filter`）。 */
  loose?: boolean;
  /** 走らせるのが、この名前の scripts（と、その前と後ろ）だけなら、その名前。無ければツールは scripts を走らせない。 */
  only?: string;
  picks?(pkg: Package, at: { cwds: string[]; member: boolean }): Pick[];
  /** scripts でなく、渡された命令を走らせる形（`npm exec -c '命令'`・`yarn exec 命令`）。 */
  inner?: { words: string[] } | { text: string };
  /** 渡された命令が走る場所を、npm の根（`--prefix` の先か、package.json か node_modules の在る、いちばん近い親）から数えた道（`npm explore 包み` の `node_modules/包み`）。 */
  under?: string;
  /** `under` の道が、作業場の外（全体の node_modules）に在る。 */
  elsewhere?: true;
  /** 走らせるのでなく、scripts を書き換える形（`npm pkg set scripts.x=…`）。 */
  edit?: Record<string, string>;
}

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '));

/** npm の命令の名前と、その別名（npm 10.9.9 の lib/utils/cmd-list.js）。一意な省略と camelCase も受ける。 */
const NPM_COMMANDS = 'access adduser audit bugs cache ci completion config dedupe deprecate diff dist-tag docs doctor edit exec explain explore find-dupes fund get help help-search hook init install '
  + 'install-ci-test install-test link ll login logout ls org outdated owner pack ping pkg prefix profile prune publish query rebuild repo restart root run-script sbom search set shrinkwrap star stars '
  + 'start stop team test token uninstall unpublish unstar update version view whoami';
const NPM_ALIASES: Record<string, string> = {
  author: 'owner', home: 'docs', issues: 'bugs', info: 'view', show: 'view', find: 'search', add: 'install', unlink: 'uninstall', remove: 'uninstall', rm: 'uninstall', r: 'uninstall', un: 'uninstall',
  rb: 'rebuild', list: 'ls', ln: 'link', create: 'init', i: 'install', it: 'install-test', cit: 'install-ci-test', up: 'update', c: 'config', s: 'search', se: 'search', tst: 'test', t: 'test', ddp: 'dedupe',
  v: 'view', run: 'run-script', 'clean-install': 'ci', 'clean-install-test': 'install-ci-test', x: 'exec', why: 'explain', la: 'll', verison: 'version', ic: 'ci', innit: 'init', in: 'install',
  ins: 'install', inst: 'install', insta: 'install', instal: 'install', isnt: 'install', isnta: 'install', isntal: 'install', isntall: 'install', 'install-clean': 'ci', 'isntall-clean': 'ci', hlep: 'help',
  'dist-tags': 'dist-tag', upgrade: 'update', udpate: 'update', rum: 'run-script', sit: 'install-ci-test', urn: 'run-script', ogr: 'org', 'add-user': 'adduser',
};
const NPM_NAMES = [...NPM_COMMANDS.split(' '), ...Object.keys(NPM_ALIASES)];

function npmCommand(given: string): string | undefined {
  const name = abbreviated(given.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), NPM_NAMES);
  return name !== undefined && Object.hasOwn(NPM_ALIASES, name) ? NPM_ALIASES[name] : name;
}

/** 同じ名前の scripts が在っても、ツール自身の命令が走る名前（`yarn list`・`pnpm why`）。 */
const YARN_OWN = words('access add audit autoclean bin cache check config create dedupe exec generate-lock-entry generateLockEntry global help import info init install licenses link list lockfile login logout '
  + 'node outdated owner pack policies prune publish remove run tag team unlink unplug upgrade upgrade-interactive upgradeInteractive version versions why workspace workspaces');
const PNPM_OWN = words('add approve-builds audit bin c cache cat-file cat-index ci clean-install completion config create dedupe deploy dislink dlx doctor env exec fetch find-hash get help i ic ignored-builds import '
  + 'init install install-clean install-test it la licenses link list ll ln ls outdated pack patch patch-commit patch-remove prune publish rb rebuild remove restart rm root run run-script self-update server set '
  + 'setup store un uni uninstall unlink up update upgrade why');
/** pnpm が、最初の語に来たときだけ npm に渡す命令。 */
const PNPM_TO_NPM = words('access adduser bugs deprecate dist-tag docs edit find home info issues login logout owner ping prefix profile pkg repo s se search set-script show star stars team token unpublish unstar v version '
  + 'view whoami xmas');
const BUN_OWN = words('a add audit build c ci completions config create dedupe deploy exec getcompletes help i info init install link list login logout outdated patch pm prune publish r remove repl rm run test uninstall '
  + 'unlink up update upgrade whoami why x patch-commit');

const all = (names: string): Pick[] => names.split(' ').map((name) => ({ name }));
const CHANGED = all('predependencies dependencies postdependencies');
const NPM_INSTALL = all('preinstall install postinstall prepublish preprepare prepare postprepare');
/** フォルダを指して入れた物・全体へ入れた物・作業場のほかのパッケージの scripts。 */
const LINKED = all('preinstall prepare install postinstall');
const REBUILT = all('preinstall install postinstall');
const PNPM_INSTALL = all('pnpm:devPreinstall preinstall install postinstall preprepare prepare postprepare');
const BUN_INSTALL = all('preinstall install postinstall preprepare prepare postprepare');
const VERSION = all('preversion version postversion');
const PACK = all('prepack prepare postpack');
const PUBLISH = all('prepublishOnly prepublish prepack prepare postpack publish postpublish');

/** 在る名前だけを、前と後ろも付けて走らせる（無い名前なら、前と後ろも走らない）。渡した語は、名指した物だけに付く。 */
function named(scripts: Scripts, name: string, args: readonly string[], bare = false): Pick[] {
  if (!Object.hasOwn(scripts, name)) return [];
  return bare ? [{ name, args }] : [{ name: `pre${name}` }, { name, args }, { name: `post${name}` }];
}

/** フォルダを指す語なら、その道（`./sub`・`file:sub`）。包みの名前なら undefined。 */
function folder(word: string): string | undefined {
  const at = /^(?:file|link):(.*)$/.exec(word)?.[1];
  return at ?? (/^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[A-Za-z]:[\\/])/.test(word) ? word : undefined);
}

/** 語が `dir` を指すか（npm は、`--prefix` を付けても、命令が走るフォルダから読む）。 */
function same(word: string, dir: string, cwds: readonly string[]): boolean {
  const at = resolve(cwds.at(-1)!, word);
  if (at === dir) return true;
  // 短い名前（Windows）も辿る読み方で比べる
  try { return realpathSync.native(at) === dir; } catch { return false; }
}

/** 名前を指した命令を、その場で走らせるツール（`npx npm run x`）。ほかの名前は、取ってきた包みが走るので読まない。 */
const TOOLS = words('npm npx pnpm pnpx yarn yarnpkg bun bunx node');
function fetched(tool: string, given: readonly string[], more: Partial<ScriptCall>): ScriptCall[] {
  const name = (given[0] ?? '').replace(/(.)@.*$/, '$1');
  return TOOLS.has(name) ? [{ tool, ...more, inner: { words: [name, ...given.slice(1)] } }] : [];
}

/** `scripts.x=本文` の並びを、書き換えた後の scripts にする。 */
function edits(given: readonly string[], json: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const read = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
  for (const word of given) {
    const [, dotted, inside, text] = /^scripts(?:\.([^=[]+)|\[["']?([^\]"']+)["']?\])?=(.*)$/s.exec(word) ?? []; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
    if (text === undefined) continue;
    const value = json ? read(text) : text;
    const name = dotted ?? inside;
    if (name !== undefined && typeof value === 'string') out[name] = value;
    if (name === undefined && value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function npmCalls(args: readonly string[]): ScriptCall[] {
  const got = nopt(args, NPM);
  if (got.flag('version') || got.flag('versions') || got.flag('usage')) return [];
  const command = got.rest[0] === undefined ? undefined : npmCommand(got.rest[0]);
  const rest = got.rest.slice(1);
  const bare = got.flag('ignore-scripts') === true;
  const global = got.flag('global') === true || got.values('location').at(-1) === 'global';
  const names = got.values('workspace');
  const every = got.flag('workspaces') === true;
  const members = (at: Workplace): Package[] => {
    if (names.length > 0) return selectNamed(at.members, names, [at.root.dir, ...at.cwds]);
    // 作業場のほかのパッケージの中で走らせると、そのパッケージだけを選んだのと同じになる
    return every || at.near === at.root ? at.members : [at.near];
  };
  const base: ScriptCall = {
    tool: 'npm', dir: got.values('prefix').at(-1), up: got.values('prefix').length === 0,
    ...(names.length > 0 || every ? { choose: (at) => [...(got.flag('include-workspace-root') ? [at.root] : []), ...members(at)] } : {}),
  };
  const near = (picks: NonNullable<ScriptCall['picks']>): ScriptCall[] => [{ ...base, picks }];
  /** フォルダを指した語ごとに、そのフォルダの package.json の物。 */
  const folders = (given: readonly string[], picks: Pick[]): ScriptCall[] => given.flatMap((word) => {
    const dir = folder(word);
    return dir === undefined ? [] : [{ tool: 'npm', dir, picks: () => picks }];
  });
  // node_modules を組み直す命令は、中が変われば、dependencies の scripts を走らせる。変わるかどうかは、判定の時の node_modules と lock の中身で決まり、
  // 同じ命令の前の方でも変えられるので、走る物として読む（依存を書いていなければ走らないと読んで、読み落としていた。帳簿の B-092）
  const changes = bare || global || got.flag('dry-run') || got.flag('package-lock-only') ? [] : CHANGED;
  /** 入れる命令。作業場の根と、作業場のほかのパッケージの物も走る。 */
  const installs = (given: readonly string[], hooks: Pick[]): ScriptCall[] => (bare ? [] : [
    ...folders(given.filter((word) => base.dir !== undefined || !/^\.[\\/]?$/.test(word)), LINKED),
    { ...base, choose: (at) => (got.flag('workspaces') === false ? [at.near] : [at.root, ...members(at)]), picks: (pkg, { cwds, member }) => {
      if (member) return LINKED;
      const others = given.filter((word) => !same(word, pkg.dir, cwds));
      return [...changes, ...(others.length === 0 ? hooks : [])];
    } },
  ]);
  const run = (name: string, given: readonly string[]): ScriptCall[] => near(({ scripts }) => {
    if (name !== 'restart' || Object.hasOwn(scripts, name)) return named(scripts, name, given, bare);
    // npm は、`restart` が無ければ、止めてから始める
    const quiet = bare ? ' --ignore-scripts' : '';
    return named({ restart: true }, name, given, bare).map((p) => (p.name === name ? { ...p, body: `npm stop --if-present${quiet} && npm start${quiet}` } : p));
  });

  switch (command) {
    case 'run-script': return rest[0] ? run(rest[0], rest.slice(1)) : [];
    case 'test': case 'start': case 'stop': case 'restart': return run(command, rest);
    case 'install': case 'install-test': {
      if (global) return bare ? [] : folders(rest.length > 0 ? rest : ['.'], LINKED);
      return [...installs(rest, NPM_INSTALL), ...(command === 'install-test' ? run('test', []) : [])];
    }
    case 'ci': case 'install-ci-test': return global ? [] : [...installs([], NPM_INSTALL), ...(command === 'ci' ? [] : run('test', []))];
    case 'link': return bare ? [] : [
      ...folders(rest, LINKED), { ...base, picks: (pkg, { cwds }) => (rest.every((word) => same(word, pkg.dir, cwds)) ? LINKED : changes) },
    ];
    case 'uninstall': return rest.length > 0 ? near(() => changes) : [];
    case 'update': case 'dedupe': case 'prune': return installs([], []);
    case 'audit': return rest[0] === 'fix' ? installs([], []) : [];
    case 'rebuild': return bare ? [] : [{ ...base, choose: (at) => (rest.length > 0 ? [at.root] : [at.root, ...at.members]),
      picks: (pkg, { cwds, member }) => (member || rest.length === 0 || rest.some((word) => same(word, pkg.dir, cwds)) ? REBUILT : []) }];
    case 'pack': case 'publish': {
      if (bare || (command === 'publish' && rest.length > 1)) return [];
      const picks = command === 'pack' ? PACK : PUBLISH.filter(({ name }) => name !== 'prepublish');
      const here = rest.length === 0 || rest.includes('.');
      return base.choose && here ? near(() => picks) : folders(rest.length > 0 ? rest : ['.'], picks);
    }
    case 'version':
      if (bare || rest.length !== 1) return [];
      // 作業場のほかのパッケージの版を上げると、入れ直しも走る
      return [...near(() => VERSION), ...(base.choose ? [{ ...base, choose: (at: Workplace) => [at.root, ...at.members], picks: (_: Package, { member }: { member: boolean }) => (member ? LINKED : changes) }] : [])];
    case 'pkg': return rest[0] === 'set' ? [{ ...base, edit: edits(rest.slice(1), got.flag('json') === true) }] : [];
    // 作業場のパッケージを作る形（`npm init -w packages/a`）は、作ったあとに、作業場の根で node_modules を組み直す
    case 'init': return (names.length > 0 || every) && got.flag('workspaces-update') !== false && changes.length > 0
      ? [{ tool: 'npm', dir: base.dir, up: base.up, choose: (at) => [at.root], picks: () => changes }] : [];
    case 'explore': {
      // `npm explore 包み -- 命令` は、node_modules/包み に移って、語を空白で繋いだ文を、殻に渡す（帳簿の B-093）。命令を書かない形は、殻が標準入力から読むので、読まない
      const [name, ...given] = rest;
      // npm は、名前の `..` を落としてから、node_modules に繋ぐ
      const inside = name === undefined ? '' : join('/', name).replace(/^[\\/]+/, '');
      if (inside === '' || given.length === 0) return [];
      return [{ tool: 'npm', dir: base.dir, up: base.up, under: join('node_modules', inside), ...(global ? { elsewhere: true as const } : {}), inner: { text: given.join(' ') } }];
    }
    case 'exec': {
      const text = got.values('call').at(-1);
      const place = { dir: base.dir, choose: base.choose };
      return text ? [{ tool: 'npm', ...place, inner: { text } }] : fetched('npm', rest, place);
    }
    default: return [];
  }
}

function npxCalls(args: readonly string[]): ScriptCall[] {
  const got = nopt(args, NPX, { stop: true });
  const text = got.values('call').at(-1);
  return text ? [{ tool: 'npm', inner: { text } }] : fetched('npm', got.rest, {});
}

function pnpmCalls(args: readonly string[]): ScriptCall[] {
  if (PNPM_TO_NPM.has(args[0] ?? '')) return npmCalls(args);
  const first = nopt(args, PNPM, { raw: ['create', 'exec', 'test'] });
  const nested = ['recursive', 'multi', 'm'].includes(first.rest[0] ?? '');
  const [given, ...later] = nested ? first.rest.slice(1) : first.rest;
  const fallback = !PNPM_OWN.has(given ?? '');
  if (given === undefined || (nested && fallback)) return [];
  const runs = fallback || given === 'run' || given === 'run-script';
  if (!runs && (first.flag('help') || first.flag('version'))) return [];
  // 走らせる名前の後ろの語は、選択肢も `--` も、そのまま本文に渡る
  const got = nopt(args, runs ? PNPM_RUN : PNPM_REST, { raw: runs || given === 'dlx' ? [(fallback ? given : later[0]) ?? '--'] : ['create', 'exec', 'test'] });
  if (got.flag('help')) return [];
  const rest = got.rest.slice((fallback ? 0 : 1) + (nested ? 1 : 0));
  const bare = got.flag('ignore-scripts') === true;
  const filters = [...got.values('filter'), ...got.values('filter-prod')];
  const selects = got.flag('recursive') === true || nested || filters.length > 0;
  // 並びを書いた作業場では、走らせる命令は、作業場の根を除く
  const roots = got.flag('include-workspace-root') === true || !(runs || ['exec', 'add'].includes(given));
  const choose = (at: Workplace): Package[] => {
    if (got.flag('workspace-root')) return [at.root];
    const among = [...(roots || !at.listed ? [at.root] : []), ...at.members];
    return filters.length > 0 ? selectFiltered(among, filters, at.cwds[0]!, 'pnpm') : among;
  };
  const dir = [...got.values('prefix'), ...got.values('dir')].at(-1);
  const base: ScriptCall = { tool: 'pnpm', dir, up: dir === undefined, loose: selects, ...(selects || got.flag('workspace-root') ? { choose } : {}) };
  const near = (picks: NonNullable<ScriptCall['picks']>): ScriptCall[] => [{ ...base, picks }];
  const installs = (hooks: Pick[], only = false): ScriptCall[] => (bare || got.flag('global') || got.flag('lockfile-only') ? [] : [{
    ...base, choose: (at) => (filters.length > 0 ? [at.root, ...choose(at)] : [at.root, ...(at.listed && !only ? at.members : [])]), picks: () => hooks,
  }]);
  if (runs) {
    const name = fallback && (rest[0] === 't' || rest[0] === 'tst') ? 'test' : rest[0];
    if (!name) return [];
    // `/…/` は、当たる名前を全部。読めない正規表現なら、pnpm はただの名前として探す。後ろに旗を付けた形は断る
    const [, pattern, flags] = /^\/((?:\\\/|[^/])+)\/([dgimuvys]*)$/.exec(name) ?? []; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
    let like: RegExp | undefined;
    try { like = pattern === undefined ? undefined : new RegExp(pattern); } catch { /* ただの名前 */ }
    if (like && flags !== '') return [];
    return near(({ scripts }) => (like ? matchingNames(like, Object.keys(scripts)) : [name]).flatMap((n) => named(scripts, n, rest.slice(1)))).map((c) => (fallback && !like ? { ...c, only: name } : c));
  }
  switch (given) {
    case 'install': case 'i': return installs(rest.length > 0 ? PNPM_INSTALL.slice(0, 1) : PNPM_INSTALL);
    case 'add': return rest.length > 0 ? installs(PNPM_INSTALL.slice(0, 1)) : [];
    case 'install-test': case 'it': return [...installs(PNPM_INSTALL), ...near(({ scripts }) => named(scripts, 'test', []))];
    case 'update': case 'up': case 'upgrade':
      return installs([], true).map((c) => ({ ...c, picks: (pkg) => (rest.length > 0 && rest.every((r) => pkg.deps.includes(r)) ? PNPM_INSTALL.slice(0, 1) : PNPM_INSTALL) }));
    case 'link': case 'ln': return rest.length > 0 ? installs(PNPM_INSTALL) : [];
    case 'prune': case 'dedupe': return installs(PNPM_INSTALL);
    case 'rebuild': case 'rb': return bare || rest.length > 0 ? [] : near(() => all('preinstall install postinstall prepublish prepare'));
    case 'pack': return bare ? [] : near(() => PACK);
    case 'publish': {
      const at = rest[0] === undefined ? undefined : folder(rest[0]) ?? rest[0];
      return bare ? [] : at === undefined ? near(() => PUBLISH) : [{ tool: 'pnpm', dir: at, picks: () => PUBLISH }];
    }
    case 'restart': return near(({ scripts }) => {
      // 無い名前の所で、止まる
      const names = ['stop', 'restart', 'start'];
      const missing = got.flag('if-present') ? -1 : names.findIndex((n) => !Object.hasOwn(scripts, n));
      return names.slice(0, missing < 0 ? 3 : missing).flatMap((n) => named(scripts, n, rest));
    });
    case 'exec': case 'dlx': {
      if (rest[0] === '--') rest.shift();
      const place = { dir, choose: base.choose, loose: selects };
      if (got.flag('shell-mode')) return [{ tool: 'pnpm', ...place, inner: { text: rest.join(' ') } }];
      return given === 'dlx' ? fetched('pnpm', rest, { dir }) : rest.length > 0 ? [{ tool: 'pnpm', ...place, inner: { words: rest } }] : [];
    }
    default: return [];
  }
}

const yarn = (args: readonly string[]): Options => options(args, ...YARN, false, true);
const bun = (args: readonly string[], stop = false): Options => options(args, ...BUN, stop, true);

function yarnCalls(args: readonly string[]): ScriptCall[] {
  const dash = args.indexOf('--');
  const head = dash < 0 ? args : args.slice(0, dash);
  const tail = dash < 0 ? [] : args.slice(dash + 1);
  const at = head.findIndex((a, i) => !a.startsWith('-') && !YARN_BOUND.has(head[i - 1] ?? ''));
  const before = at < 0 ? head : head.slice(0, at);
  const name = at < 0 ? 'install' : head[at]!;
  const own = YARN_OWN.has(name);
  let rest = at < 0 ? [] : head.slice(at + 1);
  const asks = (a: string | undefined): boolean => a === '--help' || a === '-h';
  if (at < 0 && tail.length > 0) return [];
  if (before.some((a) => asks(a) || a === '-v' || a === '--version') || (own && asks(rest[0]))) return [];
  const dirOf = (given: readonly string[]): string | undefined => yarn(given).values('cwd').at(-1);
  if (!own || name === 'run') {
    const skip = own ? rest.findIndex((a) => !a.startsWith('-')) : 0;
    const flags = own ? rest.slice(0, skip < 0 ? undefined : skip) : [];
    const last = before.at(-1);
    const dropped = last?.startsWith('-') && !last.includes('=') && !YARN_FLAGS.has(last);
    rest = own ? rest.slice(flags.length) : dropped ? rest : [name, ...rest];
    // `--` が在れば、その前の選択肢は yarn が読む
    const [script, ...given] = dash < 0 ? rest : [...yarn(rest).rest, ...tail];
    if (!script) return [];
    return [{ tool: 'yarn', dir: dirOf([...before, ...flags, ...(dash < 0 ? [] : rest)]), up: true, picks: ({ scripts }) => named(scripts, script, given) }];
  }
  const got = yarn([...before, ...rest]);
  const dir = got.values('cwd').at(-1);
  const near = (picks: Pick[]): ScriptCall[] => [{ tool: 'yarn', dir, up: true, picks: () => picks }];
  const passed = [...rest, ...tail];
  switch (name) {
    case 'exec': return passed.length > 0 ? [{ tool: 'yarn', dir, inner: { words: passed } }] : [];
    case 'node': return [{ tool: 'yarn', dir, inner: { words: ['node', ...passed] } }];
    case 'workspace': return passed.length < 2 ? [] : [{ tool: 'yarn', dir, up: true, choose: ({ members }) => members.filter((m) => m.name === passed[0]), inner: { words: ['yarn', ...passed.slice(1)] } }];
    case 'workspaces': return passed[0] === 'run' ? [{ tool: 'yarn', dir, up: true, choose: ({ members }) => members, inner: { words: ['yarn', ...passed] } }] : [];
    default:
  }
  const bumps = got.has('new-version', 'major', 'minor', 'patch', 'premajor', 'preminor', 'prepatch', 'prerelease');
  const quiet = got.has('ignore-scripts');
  const production = got.has('prod', 'production') && !got.values('prod', 'production').includes('false');
  switch (name) {
    case 'version': return bumps ? near(VERSION) : [];
    case 'pack': return quiet ? [] : near(all('prepack postpack'));
    // 版を上げるときの scripts は、`--ignore-scripts` でも走る
    case 'publish': return bumps || got.has('non-interactive') ? near([...(bumps ? VERSION : []), ...(quiet ? [] : PUBLISH)]) : [];
    case 'install': case 'add': {
      const given = got.rest;
      if (quiet || (name === 'add') === (given.length === 0)) return [];
      return [
        ...given.flatMap((word): ScriptCall[] => { const to = folder(word); return to === undefined ? [] : [{ tool: 'yarn', dir: to, picks: () => REBUILT }]; }),
        { tool: 'yarn', dir, up: true, choose: ({ root, members }) => [root, ...members],
          picks: (_, { member }) => [...REBUILT, ...(member || production ? [] : all('prepublish prepare'))] },
      ];
    }
    default: return [];
  }
}

function bunCalls(args: readonly string[]): ScriptCall[] {
  const first = bun(args, true);
  const [sub, ...later] = first.rest;
  if (sub === undefined || first.has('eval', 'print', 'e', 'p') || (sub !== 'run' && first.has('version', 'help', 'v', 'h'))) return [];
  // bun が命令の名前と見るのは、選択肢の形でない最初の語だけ（`bun --cwd sub test` は、scripts の test を走らせる）
  const own = BUN_OWN.has(sub) && args.find((a) => !a.startsWith('-')) === sub;
  const after = own && sub !== 'exec' ? bun(later, sub === 'run' || sub === 'x') : undefined;
  const got = after ? [first, after] : [first];
  const has = (...names: string[]): boolean => got.some((o) => o.has(...names));
  const values = (...names: string[]): string[] => got.flatMap((o) => o.values(...names));
  const rest = after?.rest ?? later;
  if (after?.has('help', 'h')) return [];
  const dir = values('cwd').at(-1);
  const filters = values('filter', 'F');
  /** 並びの書いてある作業場が無ければ、`run` は、命令が走るフォルダと、その下のパッケージを全部見る（`--workspaces` は、その下だけ）。 */
  const members = (at: Workplace): Package[] => {
    if (filters.length === 0) return at.members;
    const root = at.listed || (base.loose && at.root.dir !== at.cwds[0]) ? [] : [at.root];
    return selectFiltered([...root, ...at.members], filters, at.cwds[0]!, 'bun');
  };
  const base: ScriptCall = { tool: 'bun', dir, up: dir === undefined, ...(filters.length > 0 || has('workspaces') ? { choose: members, loose: !own || sub === 'run' } : {}) };
  if (!own || sub === 'run') {
    const [name, ...given] = own ? rest : [sub, ...rest];
    if (!name) return [];
    if (has('parallel', 'sequential')) return [{ ...base, picks: ({ scripts }) => [name, ...given].flatMap((n) => matchingScripts(n, Object.keys(scripts))).flatMap((n) => named(scripts, n, [])) }];
    return [{ ...base, only: name, picks: ({ scripts }) => named(scripts, name, given[0] === '--' ? given.slice(1) : given) }];
  }
  const near = (picks: Pick[]): ScriptCall[] => (has('ignore-scripts') ? [] : [{ ...base, picks: () => picks }]);
  switch (sub) {
    case 'x': return fetched('bun', rest, { dir });
    case 'exec': return [{ tool: 'bun', dir, inner: { text: rest.join(' ') } }];
    case 'install': case 'i': case 'add': case 'a': case 'remove': case 'rm': case 'uninstall': case 'update': case 'up': case 'ci': case 'patch':
      if (has('ignore-scripts', 'global', 'g', 'dry-run', 'lockfile-only') || (['add', 'a', 'remove', 'rm', 'uninstall', 'patch'].includes(sub) && rest.length === 0)) return [];
      return [{ ...base, up: true, choose: (at) => [at.root, ...members(at)], picks: (_, { member }) => (member ? LINKED : BUN_INSTALL) }];
    case 'publish': return near(PUBLISH.filter(({ name }) => name !== 'prepublish'));
    case 'pm':
      if (rest[0] === 'pack') return near(PACK);
      if (rest[0] === 'version' && rest.length > 1) return near(VERSION);
      return rest[0] === 'pkg' && rest[1] === 'set' ? [{ ...base, edit: edits(rest.slice(2), has('json')) }] : [];
    default: return [];
  }
}

function nodeCalls(args: readonly string[]): ScriptCall[] {
  let name: string | undefined;
  for (let i = 0; i < args.length && args[i]!.startsWith('-') && args[i] !== '--'; i += 1) {
    const [option, given] = args[i]!.split(/=(.*)/s) as [string, string | undefined];
    const value = given ?? (NODE_VALUED.has(option) ? args[i += 1] : undefined);
    if (option === '--run') name = value;
  }
  if (name === undefined) return [];
  const dash = args.indexOf('--');
  // node は、前と後ろの scripts を走らせない。`--` の前の語は渡さない
  return [{ tool: 'node', up: true, picks: ({ scripts }) => named(scripts, name, dash < 0 ? [] : args.slice(dash + 1), true) }];
}

/** 命令が package.json の scripts か、渡された命令を走らせる形なら、その読み方。走らせない形・分からない形は空。 */
export function scriptCalls(tool: string, args: readonly string[]): ScriptCall[] {
  switch (tool) {
    case 'npm': return npmCalls(args);
    case 'npx': return npxCalls(args);
    case 'pnpm': return pnpmCalls(args);
    case 'pnpx': return pnpmCalls(['dlx', ...args]);
    case 'yarn': case 'yarnpkg': return yarnCalls(args);
    case 'bun': return bunCalls(args);
    case 'bunx': return bunCalls(['x', ...args]);
    case 'node': case 'nodejs': return nodeCalls(args);
    case 'corepack': return fetched('corepack', args, {});
    default: return [];
  }
}
