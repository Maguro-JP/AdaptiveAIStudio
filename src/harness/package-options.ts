/**
 * パッケージのツール（npm・pnpm・yarn・bun・node）の、選択肢の読み方。
 *
 * どの語が選択肢の値かを取り違えると、scripts の名前を取り違える（`npm --json true run x` の `true` を命令の名前と読んで、
 * x を読まずに通していた。帳簿の B-034）。一覧は、npm 10.9.9・pnpm 10.28.0・yarn 1.22.22・bun 1.4.4・node 22.23.5 が受ける物。
 */

/** nopt（npm と pnpm が使う、選択肢の読み手）で読んだ結果。 */
export interface Parsed {
  /** 選択肢でも、その値でもない語。 */
  rest: string[];
  /** 真偽の選択肢の、最後の値。付いていなければ undefined。 */
  flag(name: string): boolean | undefined;
  /** 値を取る選択肢の値の全部。 */
  values(name: string): string[];
}

/**
 * 選択肢の種類。名前だけなら真偽（`--json`・`--json false`・`--no-json`）、`=` は値を取る、`:` は文字列の値を取る（次の語が
 * 選択肢なら、空の値）、`?` は値か null・false、`~` は真偽か文字列、`|` は真偽か並べた語。
 */
type Kind = '' | '=' | ':' | '?' | '~' | '|';
export interface Spec {
  types: ReadonlyMap<string, { kind: Kind; words: string[] }>;
  short: Readonly<Record<string, readonly string[]>>;
}

function spec(names: string, short: Record<string, string>): Spec {
  return {
    types: new Map(names.split(' ').map((n) => {
      const [, name, kind, words] = /^([^=:?~|]+)([=:?~|]?)(.*)$/.exec(n)!; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      return [name!, { kind: kind as Kind, words: words ? words.split('|') : [] }];
    })),
    short: Object.fromEntries(Object.entries(short).map(([k, v]) => [k, v.split(' ')])),
  };
}

/** `names` の 1 つだけの頭になっている綴りなら、その名前（`--ignore-s` は `--ignore-scripts`）。 */
export function abbreviated(given: string, names: Iterable<string>): string | undefined {
  const hits: string[] = [];
  for (const n of names) {
    if (n === given) return n;
    if (n.startsWith(given)) hits.push(n);
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/** 短い綴りが指す選択肢（`-ws`・`-sg`・`--silent`）。無ければ undefined。 */
function shorthand(name: string, { types, short }: Spec): readonly string[] | undefined {
  if (types.has(name)) return undefined;
  if (Object.hasOwn(short, name)) return short[name];
  if (name !== '' && [...name].every((c) => Object.hasOwn(short, c))) return [...name].flatMap((c) => short[c]!);
  if (abbreviated(name, types.keys()) !== undefined) return undefined;
  const long = abbreviated(name, Object.keys(short));
  return long === undefined ? undefined : short[long];
}

/** nopt と同じ順に読む。`raw` の語が選択肢でない所に出たら、そこから後ろは読まずに `rest` へ入れる（`stop` は、最初の語で）。 */
export function nopt(given: readonly string[], known: Spec, opts: { raw?: readonly string[]; stop?: boolean } = {}): Parsed {
  const args = [...given];
  const rest: string[] = [];
  const found: Array<[name: string, value: string | boolean]> = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (/^-{2,}$/.test(arg)) { rest.push(...args.slice(i + 1)); break; }
    const plain = !arg.startsWith('-') || arg.length === 1;
    if (opts.raw?.includes(arg) || (plain && opts.stop)) { rest.push(...args.slice(i)); break; }
    if (plain) { rest.push(arg); continue; }
    const eq = arg.indexOf('=');
    const word = eq < 0 ? arg : arg.slice(0, eq);
    if (eq >= 0) args.splice(i, 1, word, arg.slice(eq + 1));
    const long = shorthand(word.replace(/^-+/, ''), known);
    if (long && long[0] !== word) { args.splice(i, 1, ...long); i -= 1; continue; }
    let name = word.replace(/^-+/, '');
    let no: boolean | undefined;
    while (/^no-/i.test(name)) { no = !no; name = name.slice(3); }
    name = abbreviated(name, known.types.keys()) ?? name;
    const type = known.types.get(name);
    const next = args[i + 1];
    const truth = type ? '~|'.includes(type.kind) || type.kind === '' || (type.kind === '?' && next === 'false') : eq < 0;
    if (no !== undefined || truth) {
      let value: string | boolean = !no;
      if (next === 'true' || next === 'false') { value = (next === 'true') !== (no === true); i += 1; }
      else if (next !== undefined && (type?.words.includes(next) || next === 'null' || (type?.kind === '~' && !/^-[^-]/.test(next)))) { value = next !== 'null' && next; i += 1; }
      found.push([name, value]);
      continue;
    }
    // 文字列の選択肢は、次の語が選択肢なら、空の値になる
    if (next === undefined || /^-{2,}$/.test(next) || (type?.kind === ':' && /^-{1,2}[^-]/.test(next))) { found.push([name, '']); continue; }
    found.push([name, next]);
    i += 1;
  }
  return {
    rest,
    flag: (name) => { const v = found.findLast(([n]) => n === name)?.[1]; return v === undefined ? undefined : v !== false; },
    values: (name) => found.flatMap(([n, v]) => (n === name && typeof v === 'string' ? [v] : [])),
  };
}

/** npm の設定の全部。短い綴りは、npm が展開する物。 */
export const NPM: Spec = spec('_auth? access? all allow-same-version also? audit audit-level? auth-type= before? bin-links browser~ ca? cache= cache-max= cache-min= cafile= call: '
  + 'cert? cidr? color|always commit-hooks cpu? depth? description dev diff= diff-ignore-all-space diff-name-only diff-no-prefix diff-dst-prefix: '
  + 'diff-src-prefix: diff-text diff-unified= dry-run editor: engine-strict expect-result-count? expect-results fetch-retries= fetch-retry-factor= '
  + 'fetch-retry-maxtimeout= fetch-retry-mintimeout= fetch-timeout= force foreground-scripts format-package-lock fund git: git-tag-version global '
  + 'globalconfig= global-style heading: https-proxy? if-present ignore-scripts include= include-staged include-workspace-root init-author-email: '
  + 'init-author-name: init-author-url= init-license: init-module= init-version= init.author.email: init.author.name: init.author.url= init.license: '
  + 'init.module= init.version= install-links install-strategy= json key? legacy-bundling legacy-peer-deps libc? link local-address? location= '
  + 'lockfile-version? loglevel= logs-dir? logs-max= long maxsockets= message: node-options? noproxy= offline omit= omit-lockfile-registry-resolved only? '
  + 'optional os? otp? package= package-lock package-lock-only pack-destination: parseable prefer-dedupe prefer-offline prefer-online prefix= preid: '
  + 'production progress provenance provenance-file= proxy? read-only rebuild-bundle registry= replace-registry-host= save save-bundle save-dev save-exact '
  + 'save-optional save-peer save-prefix: save-prod sbom-format= sbom-type= scope: script-shell? searchexclude: searchlimit= searchopts: searchstaleness= '
  + 'shell: shrinkwrap sign-git-commit sign-git-tag strict-peer-deps strict-ssl tag: tag-version-prefix: timing umask= unicode update-notifier usage '
  + 'user-agent: userconfig= version versions viewer: which? workspace= workspaces workspaces-update yes', {
  'enjoy-by': '--before', d: '--loglevel info', dd: '--loglevel verbose', ddd: '--loglevel silly', quiet: '--loglevel warn', q: '--loglevel warn', s: '--loglevel silent',
  silent: '--loglevel silent', verbose: '--loglevel verbose', desc: '--description', help: '--usage', local: '--no-global', n: '--no-yes', no: '--no-yes', porcelain: '--parseable',
  readonly: '--read-only', reg: '--registry', iwr: '--include-workspace-root', a: '--all', c: '--call', f: '--force', g: '--global', L: '--location', l: '--long', m: '--message',
  p: '--parseable', C: '--prefix', S: '--save', B: '--save-bundle', D: '--save-dev', E: '--save-exact', O: '--save-optional', P: '--save-prod', '?': '--usage', H: '--usage',
  h: '--usage', v: '--version', w: '--workspace', ws: '--workspaces', y: '--yes',
});

const PNPM_SHORT = {
  s: '--reporter=silent', d: '--loglevel=info', dd: '--loglevel=verbose', ddd: '--loglevel=silly', L: '--latest', r: '--recursive', silent: '--reporter=silent', verbose: '--loglevel=verbose',
  quiet: '--loglevel=warn', q: '--loglevel=warn', h: '--help', H: '--help', '?': '--help', usage: '--help', v: '--version', f: '--force', local: '--no-global', l: '--long', p: '--parseable',
  porcelain: '--parseable', prod: '--production', development: '--dev', g: '--global', S: '--save', D: '--save-dev', P: '--save-prod', E: '--save-exact', O: '--save-optional', C: '--dir',
  w: '--workspace-root', i: '--interactive', F: '--filter',
};
/** pnpm は 2 回読む。命令の名前は add と install の選択肢で探し、その後ろは、その命令の選択肢で読む。 */
const PNPM_NAMES = 'aggregate-output allow-build= cache-dir: changed-files-ignore-pattern= child-concurrency= color|always config cpu= dangerously-allow-all-builds dev '
  + 'dir: engine-strict fail-if-no-match fetch-retries= fetch-retry-factor= fetch-retry-maxtimeout= fetch-retry-mintimeout= fetch-timeout= filter-prod= '
  + 'filter= fix-lockfile force frozen-lockfile global global-bin-dir: global-dir: global-pnpmfile: help hoist hoist-pattern= https-proxy? ignore-pnpmfile '
  + 'ignore-scripts ignore-workspace ignore-workspace-root-check include-workspace-root libc= link-workspace-packages|deep lockfile lockfile-dir: '
  + 'lockfile-directory: lockfile-only loglevel= merge-git-branch-lockfiles merge-git-branch-lockfiles-branch-pattern= modules-dir: network-concurrency= '
  + 'node-linker= noproxy: npm-path: offline only? optimistic-repeat-install optional os= package-import-method= parseable pnpmfile: prefer-frozen-lockfile '
  + 'prefer-offline prefix= production proxy? public-hoist-pattern= recursive registry? reporter: resolution-only save save-catalog-name: save-dev '
  + 'save-exact save-optional save-peer save-prefix: save-prod save-workspace-protocol scripts-prepend-node-path= shamefully-flatten shamefully-hoist '
  + 'shared-workspace-lockfile side-effects-cache side-effects-cache-readonly store-dir: stream strict-peer-dependencies test-pattern= '
  + 'trust-policy-exclude= trust-policy-ignore-after= trust-policy= unsafe-perm use-running-store-server use-stderr use-store-server verify-store-integrity '
  + 'virtual-store-dir: workspace workspace-packages= workspace-root';
export const PNPM: Spec = spec(PNPM_NAMES, PNPM_SHORT);
export const PNPM_RUN: Spec = spec('aggregate-output changed-files-ignore-pattern= color|always dir: fail-if-no-match filter-prod= filter= ignore-workspace include-workspace-root '
  + 'loglevel= parseable prefix= reporter: stream test-pattern= use-stderr workspace-packages= workspace-root unsafe-perm scripts-prepend-node-path= '
  + 'recursive bail if-present report-summary reporter-hide-prefix resume-from: reverse sort use-node-version: workspace-concurrency=', {
  ...PNPM_SHORT, parallel: '--workspace-concurrency=Infinity --no-sort --stream --recursive', sequential: '--workspace-concurrency=1',
});
export const PNPM_REST: Spec = spec(`${PNPM_NAMES} ${'access? all audit-level= background bare check compatible depth= dry-run edit-dir: embed-readme exclude-peers find-by= fix force-legacy-deploy format= '
  + 'git-checks ignore-existing ignore-registry-errors ignore-stop-requests ignore-unfixable ignore-upload-requests ignore= init-package-manager init-type= '
  + 'interactive json latest location= lockfile-include-tarball-url long only-projects otp? out: pack-destination: pack-gzip-level= package= patches-dir: '
  + 'pending port= protocol= provenance publish-branch: remote shell-mode sort-by= table tag:'}`, {
  ...PNPM_SHORT, c: '--shell-mode', parallel: '--stream --recursive',
});

/** npx が自分で読む選択肢（最初の語より前だけ）。 */
export const NPX: Spec = { types: NPM.types, short: { ...NPM.short, p: ['--package'] } };

/** yarn の、次の語を値として取る選択肢（`--emoji x` の x も、値になる）。命令の名前は、この値でない最初の語。 */
const YARN_VALUED = 'use-yarnrc prod production link-folder global-folder modules-folder preferred-cache-folder cache-folder mutex emoji cwd proxy https-proxy registry network-concurrency '
  + 'network-timeout scripts-prepend-node-path otp';
export const YARN_BOUND: ReadonlySet<string> = new Set(YARN_VALUED.split(' ').map((n) => `--${n}`));
/** yarn の、値を取らない選択肢。知らない選択肢は、次の語を値として捨てる（`yarn --foo a x` は x を走らせる）。 */
export const YARN_FLAGS: ReadonlySet<string> = new Set(('--no-default-rc --verbose --offline --prefer-offline --enable-pnp --pnp --disable-pnp --strict-semver --json --ignore-scripts --har --ignore-platform '
  + '--ignore-engines --ignore-optional --force --skip-integrity-check --check-files --no-bin-links --flat --no-lockfile --pure-lockfile --frozen-lockfile --update-checksums --link-duplicates --silent -s '
  + '--no-progress --non-interactive --no-node-version-check --focus').split(' '));
export const YARN: [short: string, long: string] = ['f:', `${YARN_VALUED.replaceAll(' ', '= ')}= new-version= preid= message= access= tag= filename= pattern= `
  + 'major minor patch premajor preminor prepatch prerelease ignore-scripts non-interactive version help'];

export const BUN: [short: string, long: string] = ['F:bir:e:p:d:l:c:hvgyDfE', 'elide-lines= filter= shell= watch-kill-signal= preload= require= import= inspect inspect-wait inspect-brk cpu-prof-name= cpu-prof-dir= cpu-prof-interval= '
  + 'heap-prof-name= heap-prof-dir= heap-prof-interval= install= eval= print= port= conditions= fetch-preconnect= max-http-header-size= dns-result-order= redirect-warnings= disable-warning= title= '
  + 'unhandled-rejections= console-depth= user-agent= cron-title= cron-period= main-fields= extension-order= tsconfig-override= define= drop= feature= loader= jsx-factory= jsx-fragment= '
  + 'jsx-import-source= jsx-runtime= env-file= cwd= config= ca= cafile= cache-dir= backend= registry= concurrent-scripts= network-concurrency= omit= linker= minimum-release-age= '
  + 'minimum-release-age-excludes= cpu= os= libc= catalog= access= tag= otp= auth-type= gzip-level= depth= destination= filename= preid= message= '
  + 'parallel sequential workspaces ignore-scripts global dry-run lockfile-only version help'];
