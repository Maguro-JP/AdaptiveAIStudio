/**
 * package.json の scripts の、名前の読み方。規則（`command-boundary.ts`）と清掃員（`cleanup-commands.ts`）が使う。
 *
 * どの命令がどの scripts を走らせるかは `package-calls.ts`。命令がパッケージのツールのときだけ要るので、起動では読まない。
 */
import { matchingNames } from './bounded-match.ts';

export { readScripts } from './package-manifest.ts';

/** 名前を指して走らせると、その前と後ろに走るもの。 */
export const withHooks = (name: string): string[] => [`pre${name}`, name, `post${name}`];

/** scripts を名前で走らせる綴り（`npm run`）と、`test` を走らせる綴り。 */
export const RUN_WORDS: ReadonlySet<string> = new Set(['run', 'run-script', 'rum', 'urn']);
export const TEST_WORDS: ReadonlySet<string> = new Set(['test', 't', 'tst']);

/**
 * 走る命令の名前。形（npm-run-all・concurrently の `lint:*`・`build:**`、pnpm の `/^lint:.*$/`）なら、当たる名前を全部。
 * `*` は `:` も越えて当てる（ツールより多めに読む側に倒す）。読めない正規表現なら全部の名前を読む。
 * 照合が時間の上限までに返らない正規表現でも、全部の名前を読む（`bounded-match.ts`）
 */
export function matchingScripts(pattern: string, names: string[]): string[] {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    try {
      return matchingNames(new RegExp(pattern.slice(1, -1)), names);
    } catch {
      return names;
    }
  }
  const special = pattern.search(/[*?[\]{}()!@+|]/);
  if (special < 0) return [pattern];
  // `*`・`?` のほかの形（`{a,b}`・`[ab]`・`!(fix)`）は、その前までが同じ名前を全部読む（多めに読む）
  if (/[[\]{}()!@+|]/.test(pattern)) return names.filter((n) => n.startsWith(pattern.slice(0, special)));
  const re = new RegExp(`^${[...pattern].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.^$\\/]/g, '\\$&'))).join('')}$`);
  return matchingNames(re, names);
}

/** node の、次の語を値として取る選択肢。 */
export const NODE_VALUED: ReadonlySet<string> = new Set((
  '--run --experimental-sea-config --env-file --env-file-if-exists --cpu-prof-dir --cpu-prof-name --cpu-prof-interval --heapsnapshot-signal --heapsnapshot-near-heap-limit --diagnostic-dir '
  + '--inspect-publish-uid --inspect-port --debug-port --input-type --max-old-space-size-percentage --build-snapshot-config --dns-result-order --eval -e -pe --heap-prof-dir --heap-prof-name '
  + '--heap-prof-interval --experimental-default-type --snapshot-blob --unhandled-rejections --tls-cipher-list --tls-keylog --disable-proto --trace-event-file-pattern --trace-event-categories '
  + '--test-isolation --experimental-test-isolation --report-dir --report-directory --report-filename --report-signal --title --icu-data-dir --trace-require-module --test-shard --use-largepages '
  + '--openssl-config --watch-kill-signal --watch-path --localstorage-file --experimental-config-file --redirect-warnings --test-timeout --test-concurrency --test-coverage-functions '
  + '--test-coverage-lines --test-coverage-branches --test-coverage-include --test-coverage-exclude --test-name-pattern --test-skip-pattern --test-reporter --test-reporter-destination '
  + '--network-family-autoselection-attempt-timeout --max-http-header-size --experimental-loader --loader --allow-fs-read --allow-fs-write --conditions -C --security-revert --security-reverts '
  + '--import --require -r --disable-warning --secure-heap --secure-heap-min --v8-pool-size'
).split(' '));
