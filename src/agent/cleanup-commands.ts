/**
 * 清掃員（janitor）が走らせてよい命令。
 *
 * 清掃員の片付けは差分の見える edit_file / write_file で行い、消える宣言を書く前に確かめる（`cleanup.ts`）。
 * 命令でファイルを書き換えられると、その確かめを素通りする。前は「書き換える形」を並べて断っていたが、並べ損ねた形が通った
 * （`bash -c 'rm …'`・`find … -delete`・`ls | xargs rm`・`perl -pi -e`・`cmd /c del`・`pwsh -c Remove-Item`・
 * `autoflake --in-place`・`black .`・`ruff format .`・`prettier -w`、自分で書いた script を `node x.mjs` で走らせる）。
 *
 * **通す形を並べ、ほかは断る。**通すのは、確かめの命令（試験・型・lint を、直さない形で）と、読むだけの命令。
 * `npm test`・`npm run lint` のような package.json の命令は、中身（pre・post も）を読んで確かめる（`"lint": "eslint --fix ."` はよくある）。
 * 中身は作業場が決めた命令なので、知らないツールは通し、知っている書き換えの形だけを断る。知らないツールでも `--fix`・`--write` は断り、
 * package.json の命令を並べて走らせるツール（npm-run-all・run-s・run-p・concurrently・`node --run`）は並べた命令の中身も読む。
 * 試験の期待値（スナップショット）を書き直す選択肢（`-u`・`--updateSnapshot`・`--update`）は、どちらの場でも断る。
 *
 * 守れないこと（止めたいのは、不注意で使われている物を消すこと。わざと抜け道を作るモデルを止める仕切りではない）:
 *   - 清掃員が書いた試験のファイルを、試験として走らせる（試験の中には何でも書ける）
 *   - package.json の命令や試験のツールの設定（conftest.py など）を書き換えてから走らせる
 *   - 同じ名前の module（`pytest.py` など）を置いて、名前を借りて走らせる
 */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { commandWriteTargets } from '../harness/builtin-rules.ts';
import { isTestFile } from './test-patterns.ts';
import { isAbsent } from '../harness/put-back.ts';

/** own: 清掃員が自分で書いた命令（通す形だけを通す）。script: 作業場の package.json の命令（書き換える形だけを断る） */
type Mode = 'own' | 'script';

/** 走らせる package.json の命令。cwd は作業場からの道（分からなければ undefined） */
interface ScriptRef { name: string; cwd: string | undefined }

interface Run { mode: Mode; cwd: string | undefined; scripts: ScriptRef[] }

/** 断る理由（「清掃員は、この命令を走らせません（…）」の中に入る） */
export const WHY = {
  write: 'ファイルへ書き出す・移す・消す命令',
  inline: '命令の中に書いた script',
  git: '作業場のファイルを替える git の操作',
  fix: '自分で直す lint・整形',
  run: '試験のファイルではないファイルを走らせる命令',
  opaque: '中身を確かめられない形（変数・命令の置き換え・括弧・どの package.json か分からない）',
  other: '確かめの命令（試験・型・lint を直さない形で）でも、読むだけの命令でもない',
  install: '依存を入れ替える命令',
  script: '確かめ（test・lint・typecheck など）ではない package.json の命令',
  ruff: '`--no-fix` の無い ruff check（設定の fix = true だと直してしまう。`ruff check --no-fix` で走らせる）',
  tsc: '`--noEmit` の無い tsc（ファイルを書き出す）',
  snapshot: '試験の期待値（スナップショット）を書き直す選択肢（`-u`・`--updateSnapshot`・`--update` など。期待値を書き直すと、同じ結果になったかを確かめられない）',
} as const;

/** 書き出しても片付けの確かめを壊さない行き先（捨てる先と、作り直せる出力のフォルダ） */
const NULL_SINKS = new Set(['/dev/null', 'nul', '$null', '/dev/stdout', '/dev/stderr']);
const OUTPUT_DIRS = new Set(['dist', 'build', 'coverage', '.nyc_output', 'out', 'tmp', '.tmp', '.cache', 'reports', 'test-results']);

const isNullSink = (t: string): boolean => NULL_SINKS.has(t.toLowerCase());

/** 書き出し先が、捨てる先か作り直せる出力のフォルダか（作業場の中の相対の道で、`..` を含まない） */
function harmless(t: string): boolean {
  if (isNullSink(t)) return true;
  const p = t.replace(/\\/g, '/').replace(/^\.\//, '');
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) return false;
  return OUTPUT_DIRS.has(p.split('/')[0]!);
}

/**
 * 命令を区切り（`;`・`&&`・`||`・`|`・`&`・改行）で割り、語に分ける。引用符を外し、リダイレクト（`>x`・`2>&1`）は語から外す
 * （書き出し先は `commandWriteTargets` で別に見る）。中身を確かめられない形（`$` の置き換え・`` ` ``・括弧・閉じない引用符）は断る。
 */
function parse(command: string): { segments: string[][] } | { why: string } {
  const segments: string[][] = [];
  let words: string[] = [];
  let cur = '';
  let started = false;
  let redirect = false;
  let target = false;
  let quote = '';
  const endWord = (): void => {
    if (started) {
      // 演算子だけ（`>`・`2>>`）なら、行き先は次の語。`2>&1`・`>file` は行き先まで一語
      if (redirect) target = /^\d*(?:[<>]+\|?|&>>?)$/.test(cur);
      else if (target) target = false;
      else words.push(cur);
    }
    cur = '';
    started = false;
    redirect = false;
  };
  const endSegment = (): void => {
    endWord();
    target = false;
    if (words.length > 0) segments.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i]!;
    const next = command[i + 1];
    if (quote === "'") {
      if (c === "'") quote = '';
      else cur += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = '';
      else if (c === '$' || c === '`') return { why: WHY.opaque };
      else if (c === '\\' && next !== undefined && '"\\$`'.includes(next)) { cur += next; i += 1; }
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; started = true; continue; }
    if (c === '$' || c === '`' || c === '(' || c === ')') return { why: WHY.opaque };
    if (c === '#' && !started) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i += 1;
      continue;
    }
    if (c === '\\') {
      if (next === '\n') { i += 1; continue; }
      if (next !== undefined && /[\s'"\\;&|<>#]/.test(next)) { cur += next; i += 1; started = true; continue; }
      cur += c;
      started = true;
      continue;
    }
    // cmd.exe の逃がし（`n^ode`）。sh では字のままだが、見分けのためだけに落とす
    if (c === '^') continue;
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); continue; }
    if (c === '\n' || c === ';') { endSegment(); continue; }
    if (c === '&') {
      if (redirect && cur.endsWith('>')) { cur += c; continue; }
      if (next === '>') { endWord(); redirect = true; started = true; cur = '&'; continue; }
      if (next === '&') i += 1;
      endSegment();
      continue;
    }
    if (c === '|') {
      if (redirect && cur.endsWith('>')) { cur += c; continue; }
      if (next === '|' || next === '&') i += 1;
      endSegment();
      continue;
    }
    if (c === '>' || c === '<') {
      if (!redirect) {
        if (!(started && /^\d+$/.test(cur))) endWord();
        redirect = true;
        started = true;
      }
      cur += c;
      continue;
    }
    cur += c;
    started = true;
  }
  if (quote) return { why: WHY.opaque };
  endSegment();
  return { segments };
}

/** 選択肢の綴りを揃える（`--fi\x`・`--f''ix` は殻の上では `--fix`） */
const norm = (a: string): string => (a.startsWith('-') ? a.replace(/\\/g, '') : a);

function hasFlag(args: string[], ...flags: string[]): boolean {
  return args.some((raw) => {
    const a = norm(raw);
    return flags.some((f) => a === f || (f.startsWith('--') && a.startsWith(`${f}=`)));
  });
}

/** 選択肢の値（`--x v`・`--x=v`・`-o v`） */
function valuesOf(args: string[], ...flags: string[]): string[] {
  const out: string[] = [];
  args.forEach((raw, i) => {
    const a = norm(raw);
    for (const f of flags) {
      if (a === f) out.push(args[i + 1] ?? '');
      else if (f.startsWith('--') && a.startsWith(`${f}=`)) out.push(a.slice(f.length + 1));
    }
  });
  return out;
}

/** 選択肢でない語。`valued` の選択肢は次の語を値として飛ばす。`--` の後は全部 */
function positionals(args: string[], valued: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = norm(args[i]!);
    if (a === '--') { out.push(...args.slice(i + 1)); break; }
    if (a.startsWith('-') && a.length > 1) {
      if (valued.has(a)) i += 1;
      continue;
    }
    out.push(args[i]!);
  }
  return out;
}

/** 書き換える選択肢（`--fix`。走らせるだけの `--fix-dry-run` は除く） */
function fixFlag(args: string[]): string | undefined {
  return args.some((a) => /^--fix(?!-dry-run)(?:$|[=-])/.test(norm(a)) || ['--write', '--in-place', '--add-noqa', '--apply', '--apply-unsafe'].includes(norm(a).split('=')[0]!))
    ? WHY.fix : undefined;
}

/**
 * 試験の期待値（スナップショット・golden のファイル）を、今の結果で書き直す選択肢。片付けで振る舞いが変わって試験が落ちたとき、
 * これで期待値を書き直すと「同じ試験を回して、前と同じ結果になった」が素通りになる。
 *   jest `-u`・`--updateSnapshot`、vitest `-u`・`--update`、node `--test-update-snapshots`、bun・playwright・ava `--update-snapshots`、
 *   deno の snapshot `--update`、syrupy `--snapshot-update`、pytest-regressions `--force-regen`・`--regen-all`、
 *   inline-snapshot `--inline-snapshot=fix` など（report・short-report・disable は書かない）
 */
const SNAPSHOT_LONG = /^--(?:update|update-?snapshots?|test-update-snapshots|snapshot-update(?:-new-only)?|force-regen|regen-all)(?:=|$)/i;
const INLINE_SNAPSHOT_READ = new Set(['report', 'short-report', 'disable']);

/** `short` が真なら `-u`（`-ou` のようにまとめた形も）も見る。`-u` が別の意味のツール（`diff -u`・`python -u`）があるので、試験のツールにだけ当てる */
function snapshotFlag(args: string[], short = false): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const a = norm(args[i]!);
    if (SNAPSHOT_LONG.test(a)) return WHY.snapshot;
    if (/^--inline-snapshot(?:=|$)/.test(a)) {
      const value = a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[i + 1] ?? '';
      if (value.split(',').some((v) => !INLINE_SNAPSHOT_READ.has(v.trim()))) return WHY.snapshot;
    }
    // `-u`・`-ou` に加えて、`-u=true`（`=` の前を名前として読む）と `--u`・`--u=true`（mri・yargs は一字の名前も `--` で受け、
    // 別名の update に写す）。名前の書き方を変えるだけで素通りしていた
    if (short && (/^-[A-Za-z]*u[A-Za-z]*(?:=|$)/.test(a) || /^--u(?:=|$)/i.test(a))) return WHY.snapshot;
  }
  return undefined;
}

/** 報告を書き出す選択肢の行き先が、作り直せるフォルダか */
function reportTo(args: string[], ...flags: string[]): string | undefined {
  return valuesOf(args, ...flags).some((v) => !harmless(v)) ? WHY.write : undefined;
}

/** 試験のファイルか、試験のフォルダ（`test/`・`tests`・`__tests__`）か。glob と `path::name` の形も見る */
function testPath(p: string): boolean {
  const plain = p.replace(/::.*$/, '').replace(/\\/g, '/').replace(/^\.\//, '');
  return isTestFile(plain) || isTestFile(`${plain.replace(/\/+$/, '')}/`);
}

/** 走らせる module やファイルを指す値か（包みの名前 `tsx`・`@scope/x` ではなく） */
const pathLike = (v: string): boolean => /^(?:\.|\/|\\|[A-Za-z]:|file:|data:)/i.test(v) || /\.[cm]?[jt]sx?$|\.py$/i.test(v);

/** 包みの名前（`@biomejs/biome`・`eslint@9`）。`/` を含んでも道ではない */
const PACKAGE_SPEC = /^@[\w.-]+\/[\w.-]+(?:@[^\s/]*)?$/;
/** 依存のフォルダの実行ファイル（`node_modules/.bin/eslint`・`.venv/bin/pytest`）は、名前の命令として見る */
const BIN_DIR = /^(?:\.[\\/])?(?:node_modules[\\/]\.bin|\.?venv[\\/](?:bin|Scripts))[\\/][^\\/]+$/i;

function programOf(raw: string): { name: string; path: boolean } {
  const name = raw.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '').replace(/(.)@[^@]*$/, '$1');
  return { name, path: /[\\/]/.test(raw) && !BIN_DIR.test(raw) && !PACKAGE_SPEC.test(raw) };
}

/** 前に付ける値の設定のうち、ほかの物を読み込ませて走らせられるもの */
const DANGEROUS_ENV = /^(?:LD_PRELOAD|LD_AUDIT|DYLD_INSERT_LIBRARIES|BASH_ENV|ENV|PROMPT_COMMAND|GIT_EXTERNAL_DIFF|GIT_CONFIG_\w*|PYTHONSTARTUP|PERL5OPT|RUBYOPT)$/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * 前に付ける値の設定のうち、ほかの所で決めた命令や場所へ切り替えるもの（npm の設定 `npm_config_prefix`・`npm_config_script_shell`、
 * concurrently の選択肢 `CONCURRENTLY_TEARDOWN`）。中身を確かめられない
 */
const REDIRECTING_ENV = /^(?:npm_config_|CONCURRENTLY_)/i;
/** 期待値を書き直させる値の設定（insta の `INSTA_UPDATE`・expect-test の `UPDATE_EXPECT` など。名前の形は私の推測で広めに取った） */
const SNAPSHOT_ENV = /SNAPSHOT|^UPDATE_|_UPDATE$|GOLDEN|REGEN|^TRYBUILD$|BLESS/i;

function envProblem(word: string, run: Run): string | undefined {
  const at = word.indexOf('=');
  const name = word.slice(0, at);
  if (DANGEROUS_ENV.test(name) || REDIRECTING_ENV.test(name)) return WHY.opaque;
  if (SNAPSHOT_ENV.test(name)) return WHY.snapshot;
  if (name === 'NODE_OPTIONS') {
    const opts = word.slice(at + 1).split(/\s+/).filter(Boolean);
    if (hasFlag(opts, '-e', '--eval', '-p', '--print')) return WHY.inline;
    const snapshot = snapshotFlag(opts);
    if (snapshot) return snapshot;
    if (run.mode === 'own' && valuesOf(opts, '-r', '--require', '--import', '--loader', '--experimental-loader').some(pathLike)) return WHY.run;
  }
  return undefined;
}

/** 読むだけの命令 */
const READ_ONLY = new Set([
  'ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'findstr', 'pwd', 'echo', 'printf',
  'which', 'where', 'true', 'false', 'diff', 'cmp', 'cut', 'tr', 'jq', 'file', 'stat', 'du', 'basename', 'dirname',
  'realpath', 'date', 'test', '[', 'printenv', 'uname', 'nproc', 'fi', 'done', 'esac', '}',
]);
/** ファイルを書き出す・移す・消す命令 */
const WRITERS = new Set([
  'rm', 'rmdir', 'unlink', 'mv', 'cp', 'ln', 'install', 'truncate', 'dd', 'tee', 'shred', 'patch', 'rsync',
  'del', 'erase', 'rd', 'move', 'copy', 'xcopy', 'robocopy', 'ren', 'rename',
  'remove-item', 'ri', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'move-item', 'mi', 'copy-item', 'cpi',
  'rename-item', 'rni', 'clear-content', 'clc',
]);
/** 前に付いて、後ろの命令を走らせるだけの語 */
const PREFIXES = new Set(['!', '{', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', 'exec', 'nohup', 'command', 'builtin']);
const INLINE_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash', 'busybox']);
const INSTALLS = new Set([
  'install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'add', 'remove', 'rm', 'r', 'un',
  'uninstall', 'unlink', 'update', 'up', 'upgrade', 'dedupe', 'ddp', 'prune', 'ci', 'clean-install', 'install-test', 'it',
  'install-ci-test', 'cit', 'link', 'ln', 'pkg', 'version', 'publish', 'import', 'patch', 'patch-commit', 'audit', 'set-script',
]);

/** 確かめの名前の package.json の命令（`test`・`lint`・`typecheck`・`test:unit`）。直す・作る名前は除く */
const SCRIPT_OK = /^(?:test|tests|lint|typecheck|type-check|types|tsc|check|verify|spec|selftest)(?:[:._-][\w.:-]*)?$/i;
const SCRIPT_NG = /fix|format|fmt|write|prettier|update|upgrade|install|clean|build|gen|release|publish|deploy|bump|migrate|seed|snapshot|watch/i;
const scriptNameOk = (n: string): boolean => SCRIPT_OK.test(n) && !SCRIPT_NG.test(n);

/** npm・pnpm・yarn・bun の前の選択肢のうち、通すもの（どの package.json を見るかを変えないもの） */
const QUIET = new Set(['--silent', '-s', '-q', '--quiet', '--if-present', '--no-color', '--color', '--loglevel', '--reporter']);
const QUIET_VALUED = new Set(['--loglevel', '--reporter']);
/** 別の package.json の命令を走らせる選択肢 */
const OTHER_PACKAGE = /^(?:--prefix|-C|--dir|--filter|-F|--workspace|-w|--workspaces|-ws|-r|--recursive|--cwd)(?:=|$)/;

/** 試験に渡す後ろの語に、書き換える選択肢が無いか（`npm test -- --fix`・`npm test -- -u`。走るツールが分からないので `-u` も断る） */
function passthrough(args: string[]): string | undefined {
  return fixFlag(args) ?? snapshotFlag(args, true);
}

/** package.json の命令を一つ走らせる（`npm run x`・`pnpm x`）。名前と、後ろに渡す語を見る */
function script(name: string, rest: string[], run: Run): string | undefined {
  if (run.mode === 'own' && !scriptNameOk(name)) return `${WHY.script}: ${name}`;
  run.scripts.push({ name, cwd: run.cwd });
  return passthrough(rest);
}

function packageManager(pm: string, args: string[], run: Run, depth: number): string | undefined {
  let k = 0;
  for (; k < args.length; k += 1) {
    const a = norm(args[k]!);
    if (!a.startsWith('-')) break;
    // どの package.json を走らせるかを変える選択肢（`--prefix`・`-C`・`--filter`・`-w`・`--workspaces`）は、中身を確かめられない
    if (!QUIET.has(a.split('=')[0]!)) return WHY.opaque;
    if (QUIET_VALUED.has(a)) k += 1;
  }
  const sub = args[k];
  const rest = args.slice(k + 1);
  if (sub === undefined) return pm === 'yarn' ? WHY.install : (run.mode === 'own' ? WHY.other : undefined);
  // 作業場のほかの package.json の命令を走らせる（`yarn workspaces foreach -A run lint`・`yarn workspace web run lint`、
  // pnpm の `recursive`。pnpm の文書の別名は `m`・`multi`・`recursive`・`-r`）
  if ((pm === 'yarn' && (sub === 'workspace' || sub === 'workspaces')) || (pm === 'pnpm' && ['recursive', 'm', 'multi'].includes(sub))) return WHY.opaque;
  if (!['exec', 'x', 'dlx'].includes(sub)) {
    // `npm run x -w pkg`・`pnpm -r test` は別の package.json を走らせる。`--` より後ろ（`npm test -- -w 2`）は試験に渡す語なので見ない
    const end = rest.indexOf('--');
    if ((end < 0 ? rest : rest.slice(0, end)).some((a) => OTHER_PACKAGE.test(norm(a)))) return WHY.opaque;
  }
  if (['test', 't', 'tst'].includes(sub)) {
    if (pm === 'bun') return bunTest(rest, run);
    run.scripts.push({ name: 'test', cwd: run.cwd });
    return passthrough(rest);
  }
  if (['run', 'run-script', 'rum', 'urn'].includes(sub)) {
    const named = positionals(rest);
    if (named.length === 0) return undefined; // 命令の一覧を出すだけ
    const name = named[0]!;
    if (pm === 'bun' && (pathLike(name) || /[\\/]/.test(name))) return run.mode === 'own' && !testPath(name) ? WHY.run : undefined;
    return script(name, rest.slice(rest.indexOf(name) + 1), run);
  }
  if (['exec', 'x', 'dlx'].includes(sub)) return launcher(rest, run, depth);
  if (['ls', 'list', 'll', 'la', 'why', 'explain'].includes(sub)) return undefined;
  if (INSTALLS.has(sub)) return WHY.install;
  if (pm === 'bun' && ['-e', '--eval', '-p', '--print'].includes(norm(sub))) return WHY.inline;
  // pnpm・yarn・bun は、名前だけで package.json の命令を走らせる
  if (pm !== 'npm') {
    if (pm === 'bun' && (pathLike(sub) || /[\\/]/.test(sub))) return run.mode === 'own' && !testPath(sub) ? WHY.run : undefined;
    if (run.mode === 'script' || scriptNameOk(sub)) return script(sub, rest, run);
  }
  return run.mode === 'own' ? WHY.other : undefined;
}

/** `npx x`・`npm exec x`・`pnpm dlx x`・`uv run x`: 自分の選択肢を外し、後ろの命令を見る */
function launcher(args: string[], run: Run, depth: number, valued: ReadonlySet<string> = new Set(['-p', '--package', '--with', '--python', '--project', '--directory', '--env-file', '--extra', '--group', '--from'])): string | undefined {
  let k = 0;
  for (; k < args.length; k += 1) {
    const a = norm(args[k]!);
    if (a === '--') { k += 1; break; }
    if (!a.startsWith('-')) break;
    if (a === '-c' || a.startsWith('--call') || a.startsWith('--shell')) return WHY.inline;
    if (valued.has(a)) k += 1;
  }
  const rest = args.slice(k);
  if (rest.length === 0) return run.mode === 'own' ? WHY.other : undefined;
  return check(rest, run, depth + 1);
}

const NODE_VALUED = new Set([
  '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-concurrency',
  '--test-timeout', '--test-shard', '--test-isolation', '--test-coverage-include', '--test-coverage-exclude', '--import',
  '--require', '-r', '--loader', '--experimental-loader', '--conditions', '-C', '--env-file', '--input-type', '--watch-path',
  '--run',
]);

/** node（tsx・ts-node も）: 走らせてよいのは試験のファイルだけ。文字列を走らせる形は、どの場でも断る */
function node(args: string[], run: Run): string | undefined {
  const files: string[] = [];
  /** 走らせるファイルより前の選択肢（後ろの語は、そのファイルへの引数） */
  const flags: string[] = [];
  let testMode = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = norm(args[i]!);
    if (['-e', '--eval', '-p', '--print'].includes(a) || /^--(?:eval|print)=/.test(a)) return WHY.inline;
    if (a === '--test' || a.startsWith('--test=')) testMode = true;
    if (a.startsWith('-') && a.length > 1) {
      flags.push(a);
      const [flag, attached] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
      const value = attached ?? (NODE_VALUED.has(flag) ? args[i + 1] ?? '' : undefined);
      if (attached === undefined && NODE_VALUED.has(flag)) i += 1;
      // `node --run x`（Node 22 から）は package.json の命令を走らせる。npm run と同じく中身を読む。後ろの語はその命令に渡る
      if (flag === '--run') {
        if (run.mode === 'own' && !scriptNameOk(value ?? '')) return `${WHY.script}: ${value}`;
        run.scripts.push({ name: value ?? '', cwd: run.cwd });
        return passthrough(args.slice(i + 1));
      }
      if (value !== undefined && run.mode === 'own') {
        if (['--import', '--require', '-r', '--loader', '--experimental-loader'].includes(flag) && pathLike(value)) return WHY.run;
        if (flag === '--test-reporter-destination' && !['stdout', 'stderr'].includes(value) && !harmless(value)) return WHY.write;
      }
      continue;
    }
    files.push(args[i]!);
    // 試験の形でなければ、後ろの語は走らせるファイルへの引数
    if (!testMode) break;
  }
  if (run.mode === 'script') return undefined;
  // 版・使い方を出すだけ、文法だけを見る（`--check`。走らせない）
  if (flags.some((f) => ['--version', '-v', '--help', '-h', '--check', '-c'].includes(f))) return undefined;
  if (files.length === 0) return testMode ? undefined : WHY.other;
  const notTest = files.find((f) => !testPath(f));
  return notTest ? `${WHY.run}: ${notTest}` : undefined;
}

function bunTest(args: string[], run: Run): string | undefined {
  const snapshot = snapshotFlag(args, true);
  if (snapshot) return snapshot;
  if (run.mode === 'script') return undefined;
  // `./x.ts` のように道で渡すと、試験の名前でなくても走らせる
  const notTest = positionals(args).find((p) => (pathLike(p) || /[\\/]/.test(p)) && !testPath(p));
  return notTest ? `${WHY.run}: ${notTest}` : undefined;
}

const PY_VALUED = new Set(['-W', '-X', '--check-hash-based-pycs']);

/** python: `-m` の module を見る。`-c` は断る。ファイルは試験のものだけ */
function python(args: string[], run: Run): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const a = norm(args[i]!);
    if (a === '--version' || a === '-V' || a === '--help' || a === '-h') return undefined;
    if (a.startsWith('-m') && !a.startsWith('--')) {
      const mod = a.length > 2 ? a.slice(2) : args[i + 1] ?? '';
      return pythonModule(mod, args.slice(a.length > 2 ? i + 1 : i + 2), run);
    }
    if (a === '-') return WHY.inline;
    if (a.startsWith('-') && !a.startsWith('--')) {
      if (PY_VALUED.has(a)) { i += 1; continue; }
      if (/^-[WX]/.test(a)) continue; // `-Wignore`・`-Xdev`（値を付けた形）
      const cluster = a.slice(1);
      if (cluster.includes('c')) return WHY.inline;
      if (cluster.endsWith('m')) return pythonModule(args[i + 1] ?? '', args.slice(i + 2), run);
      continue;
    }
    if (a.startsWith('--')) continue;
    if (run.mode === 'script') return undefined;
    return testPath(args[i]!) ? undefined : `${WHY.run}: ${args[i]}`;
  }
  return run.mode === 'own' ? WHY.other : undefined;
}

function pythonModule(mod: string, args: string[], run: Run): string | undefined {
  if (mod === 'pytest' || mod === 'py.test') return pytest(args, run);
  if (mod === 'unittest') return unittest(args, run);
  const rule = CHECKERS[mod];
  if (rule) return rule(args, run);
  if (run.mode === 'script') return undefined;
  return WHY.other;
}

const PYTEST_VALUED = new Set([
  '-k', '-m', '-c', '-o', '--override-ini', '--rootdir', '--confcutdir', '-p', '--maxfail', '--tb', '-n', '--numprocesses',
  '--durations', '--cov', '--cov-report', '--cov-config', '--junitxml', '--junit-xml', '--basetemp', '-W', '--ignore',
  '--ignore-glob', '--deselect', '--log-level', '--log-file', '--timeout', '--import-mode', '--capture', '-r', '--color',
  '--dist', '--reruns', '--report-log', '--resultlog',
]);

function pytest(args: string[], run: Run): string | undefined {
  // `--basetemp` の場所は、走るたびに中を消す
  if (hasFlag(args, '--basetemp')) return WHY.write;
  const writes = reportTo(args, '--junitxml', '--junit-xml', '--log-file', '--report-log', '--resultlog')
    ?? (valuesOf(args, '--cov-report').some((v) => v.includes(':') && !harmless(v.slice(v.indexOf(':') + 1))) ? WHY.write : undefined);
  if (writes) return writes;
  if (run.mode === 'script') return undefined;
  // 読み込む plugin・集め方を変える設定は、清掃員が書いたファイルを走らせる道になる
  if (valuesOf(args, '-p').some((v) => !v.startsWith('no:'))) return WHY.run;
  if (hasFlag(args, '-o', '--override-ini')) return WHY.run;
  const notTest = positionals(args, PYTEST_VALUED).find((p) => /\.py(?:::|$)/.test(p) && !testPath(p));
  return notTest ? `${WHY.run}: ${notTest}` : undefined;
}

function unittest(args: string[], run: Run): string | undefined {
  if (run.mode === 'script') return undefined;
  if (valuesOf(args, '-p', '--pattern').some((v) => !/test/i.test(v))) return WHY.run;
  const notTest = positionals(args, new Set(['-p', '--pattern', '-s', '--start-directory', '-t', '--top-level-directory', '-k']))
    .find((p) => p !== 'discover' && !/test/i.test(p));
  return notTest ? `${WHY.run}: ${notTest}` : undefined;
}

type Rule = (args: string[], run: Run) => string | undefined;

const ownOnly = (why: string): Rule => (_a, run) => (run.mode === 'own' ? why : undefined);

function ruff(args: string[], run: Run): string | undefined {
  const subs = ['check', 'format', 'rule', 'version', 'config', 'linter', 'clean', 'server', 'analyze', 'help'];
  const first = positionals(args, new Set(['-o', '--output-file', '--config', '--select', '--ignore', '--extend-select', '--target-version', '--line-length']))[0];
  const sub = first && subs.includes(first) ? first : 'check';
  if (hasFlag(args, '--add-noqa') || fixFlag(args)) return WHY.fix;
  if (sub === 'check') return hasFlag(args, '--no-fix', '--diff') ? reportTo(args, '-o', '--output-file') : WHY.ruff;
  if (sub === 'format') return hasFlag(args, '--check', '--diff') ? undefined : WHY.fix;
  if (sub === 'clean') return WHY.write;
  if (['rule', 'version', 'config', 'linter', 'help'].includes(sub)) return undefined;
  return run.mode === 'own' ? WHY.other : undefined;
}

function tsc(args: string[], run: Run): string | undefined {
  if (run.mode === 'script' || hasFlag(args, '--version', '-v', '--help', '-h', '--showConfig')) return undefined;
  if (hasFlag(args, '-b', '--build')) return WHY.other;
  return hasFlag(args, '--noEmit') ? undefined : WHY.tsc;
}

/** 確かめのツール。直す形・書き出す形を断り、ほかは通す */
const CHECKERS: Record<string, Rule> = {
  eslint: (a) => fixFlag(a) ?? reportTo(a, '-o', '--output-file'),
  stylelint: (a) => fixFlag(a) ?? reportTo(a, '-o', '--output-file'),
  prettier: (a) => (hasFlag(a, '-w', '--write') ? WHY.fix : undefined),
  biome: (a, run) => fixFlag(a) ?? (run.mode === 'own' && !['check', 'lint', 'format', 'ci', 'version'].includes(positionals(a)[0] ?? '') && !hasFlag(a, '--version') ? WHY.other : undefined),
  tsc,
  'vue-tsc': tsc,
  jest: (a) => snapshotFlag(a, true) ?? reportTo(a, '--outputFile', '--coverageDirectory'),
  vitest: (a) => snapshotFlag(a, true) ?? (a.some((x, i) => {
    const f = norm(x);
    if (!/^--outputFile(?:\.\w+)?(?:=|$)/.test(f)) return false;
    return !harmless(f.includes('=') ? f.slice(f.indexOf('=') + 1) : a[i + 1] ?? '');
  }) ? WHY.write : undefined),
  // 並べた形（通す命令）には入れない。package.json の命令の中で期待値を書き直す形だけを断る
  playwright: (a, run) => snapshotFlag(a, true) ?? (run.mode === 'own' ? WHY.other : undefined),
  ava: (a, run) => snapshotFlag(a, true) ?? (run.mode === 'own' ? WHY.other : undefined),
  mocha: (a, run) => {
    if (run.mode === 'script') return undefined;
    if (valuesOf(a, '-r', '--require').some(pathLike)) return WHY.run;
    const files = [...valuesOf(a, '--file', '--spec'), ...positionals(a, new Set(['-r', '--require', '--file', '--spec', '-g', '--grep', '-f', '--fgrep', '-R', '--reporter', '-O', '--reporter-option', '-t', '--timeout', '-s', '--slow', '--config', '--package', '--extension', '-u', '--ui', '-j', '--jobs', '--ignore', '--exclude']))];
    const notTest = files.find((f) => !testPath(f));
    return notTest ? `${WHY.run}: ${notTest}` : undefined;
  },
  mypy: (a) => (hasFlag(a, '--install-types') ? WHY.install : reportTo(a, '--junit-xml', '--html-report', '--txt-report', '--xml-report', '--linecount-report', '--any-exprs-report', '--cobertura-xml-report', '--lineprecision-report', '--xslt-html-report', '--xslt-txt-report')),
  flake8: (a) => (hasFlag(a, '--tee') ? WHY.write : reportTo(a, '--output-file')),
  pyflakes: () => undefined,
  pycodestyle: () => undefined,
  pylint: (a) => reportTo(a, '--output'),
  vulture: () => undefined,
  bandit: (a) => reportTo(a, '-o', '--output'),
  pyright: (a) => (hasFlag(a, '--createstub') ? WHY.write : undefined),
  ruff,
  black: (a) => (hasFlag(a, '--check', '--diff') ? undefined : WHY.fix),
  isort: (a) => (hasFlag(a, '--check-only', '-c', '--diff') ? undefined : WHY.fix),
  gofmt: (a) => (hasFlag(a, '-w') ? WHY.fix : undefined),
  goimports: (a) => (hasFlag(a, '-w') ? WHY.fix : undefined),
  shfmt: (a) => (hasFlag(a, '-w', '--write') ? WHY.fix : undefined),
  rustfmt: (a) => (hasFlag(a, '--check') ? undefined : WHY.fix),
  'clang-format': (a, run) => (a.some((x) => /^-i$/.test(norm(x))) ? WHY.fix : (run.mode === 'own' ? WHY.other : undefined)),
  autoflake: (a, run) => (hasFlag(a, '-i', '--in-place') ? WHY.fix : (run.mode === 'own' ? WHY.other : undefined)),
  autopep8: (a, run) => (hasFlag(a, '-i', '--in-place') ? WHY.fix : (run.mode === 'own' ? WHY.other : undefined)),
  docformatter: (a, run) => (hasFlag(a, '-i', '--in-place') ? WHY.fix : (run.mode === 'own' ? WHY.other : undefined)),
  yapf: (a, run) => (hasFlag(a, '-i', '--in-place') ? WHY.fix : (run.mode === 'own' ? WHY.other : undefined)),
  pyupgrade: () => WHY.fix,
  standard: (a, run) => fixFlag(a) ?? (run.mode === 'own' ? WHY.other : undefined),
  xo: (a, run) => fixFlag(a) ?? (run.mode === 'own' ? WHY.other : undefined),
};

const C8_VALUED = new Set(['-r', '--reporter', '-o', '--reports-dir', '--report-dir', '--temp-directory', '--temp-dir', '-x', '--exclude', '-n', '--include', '--src', '-c', '--config', '--lines', '--functions', '--branches', '--statements', '--extension', '-e']);

function coverage(args: string[], run: Run, depth: number): string | undefined {
  const writes = reportTo(args, '-o', '--reports-dir', '--report-dir', '--temp-directory', '--temp-dir');
  if (writes) return writes;
  let k = 0;
  for (; k < args.length; k += 1) {
    const a = norm(args[k]!);
    if (a === '--') { k += 1; break; }
    if (!a.startsWith('-')) break;
    if (C8_VALUED.has(a)) k += 1;
  }
  const rest = args.slice(k);
  if (rest.length === 0 || ['report', 'check-coverage', 'merge', 'instrument'].includes(rest[0]!)) return rest[0] === 'instrument' ? WHY.write : undefined;
  return check(rest, run, depth + 1);
}

/** git: 読むだけの操作だけを通す。`-c`（設定で命令を走らせられる）は断る */
function git(args: string[], run: Run): string | undefined {
  let k = 0;
  for (; k < args.length; k += 1) {
    const a = norm(args[k]!);
    if (!a.startsWith('-')) break;
    if (a === '-c' || a.startsWith('--config-env') || a.startsWith('--exec-path')) return WHY.opaque;
    if (a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') k += 1;
  }
  const sub = args[k] ?? '';
  const rest = args.slice(k + 1);
  if (/^(?:apply|checkout|restore|rm|mv|stash|reset|clean|am|cherry-pick|merge|rebase|revert|pull|switch|commit|add|worktree|submodule|filter-branch|sparse-checkout|update-index|read-tree|checkout-index|format-patch)$/.test(sub)) return WHY.git;
  if (hasFlag(rest, '--output', '--ext-diff', '--textconv')) return WHY.write;
  // `git grep -O<命令>` は見つけたファイルを、その命令で開く
  if (rest.some((a) => /^(?:-O|--open-files-in-pager)/.test(norm(a)))) return WHY.inline;
  const READ = ['status', 'diff', 'log', 'show', 'grep', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'describe', 'shortlog', 'cat-file', 'show-ref', 'rev-list', 'version', 'help', '--version'];
  if (READ.includes(sub)) return undefined;
  return run.mode === 'own' ? WHY.other : undefined;
}

/** find: 消す・命令を走らせる形（`-exec` の中は、その命令として見る）・書き出す形を見る */
function find(args: string[], run: Run, depth: number): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const a = norm(args[i]!);
    if (a === '-delete') return WHY.write;
    if (/^-(?:fprint0?|fprintf|fls)$/.test(a)) {
      if (!harmless(args[i + 1] ?? '')) return WHY.write;
      continue;
    }
    if (/^-(?:exec|execdir|ok|okdir)$/.test(a)) {
      const end = args.findIndex((w, j) => j > i && (w === ';' || w === '+'));
      const inner = args.slice(i + 1, end < 0 ? undefined : end);
      const why = inner.length === 0 ? WHY.opaque : check(inner, run, depth + 1);
      if (why) return why;
      i = end < 0 ? args.length : end;
    }
  }
  return undefined;
}

const XARGS_VALUED = new Set(['-n', '--max-args', '-I', '-L', '--max-lines', '-P', '--max-procs', '-d', '--delimiter', '-s', '--max-chars', '-E', '-e', '-a', '--arg-file']);

function xargs(args: string[], run: Run, depth: number): string | undefined {
  let k = 0;
  for (; k < args.length; k += 1) {
    const a = norm(args[k]!);
    if (a === '--') { k += 1; break; }
    if (!a.startsWith('-')) break;
    if (XARGS_VALUED.has(a)) k += 1;
  }
  const rest = args.slice(k);
  return rest.length === 0 ? undefined : check(rest, run, depth + 1);
}

function cargo(args: string[], run: Run): string | undefined {
  const sub = positionals(args)[0] ?? '';
  const rest = args.slice(args.indexOf(sub) + 1);
  if (sub === 'fix') return WHY.fix;
  // `cargo insta accept`・`cargo insta test --accept` は期待値を書き直す。どれが書かないかを並べていないので、まとめて断る
  if (sub === 'insta') return WHY.snapshot;
  if (sub === 'fmt') return hasFlag(rest, '--check') ? undefined : WHY.fix;
  if (sub === 'clippy') return fixFlag(rest);
  if (['install', 'add', 'remove', 'rm', 'update', 'uninstall'].includes(sub)) return WHY.install;
  if (['test', 'check', 'version', 'tree', 'metadata', '--version'].includes(sub)) return undefined;
  return run.mode === 'own' ? WHY.other : undefined;
}

function go(args: string[], run: Run): string | undefined {
  const sub = args[0] ?? '';
  const rest = args.slice(1);
  if (sub === 'fmt' || sub === 'fix') return WHY.fix;
  if (sub === 'generate') return WHY.inline;
  if (sub === 'get' || sub === 'install' || (sub === 'mod' && rest[0] !== 'graph' && rest[0] !== 'why' && rest[0] !== 'verify')) return WHY.install;
  if (sub === 'test') {
    // golden のファイルを書き直す、試験の中で決めた旗（`go test ./... -update` がよくある形。私の推測で並べた）
    if (rest.some((a) => /^--?(?:update|golden|regen|rewrite)(?:=|$)/i.test(norm(a)))) return WHY.snapshot;
    const out = rest.flatMap((a, i) => {
      const m = norm(a).match(/^--?(o|coverprofile|cpuprofile|memprofile|blockprofile|mutexprofile|trace|outputdir)(?:=(.*))?$/);
      return m ? [m[2] ?? rest[i + 1] ?? ''] : [];
    });
    return out.some((v) => !harmless(v)) ? WHY.write : undefined;
  }
  if (['vet', 'version', 'env', 'list', 'doc'].includes(sub)) return undefined;
  return run.mode === 'own' ? WHY.other : undefined;
}

function deno(args: string[], run: Run): string | undefined {
  const sub = args[0] ?? '';
  const rest = args.slice(1);
  if (sub === 'eval' || hasFlag(args, '--eval')) return WHY.inline;
  if (sub === 'fmt') return hasFlag(rest, '--check') ? undefined : WHY.fix;
  if (sub === 'lint') return fixFlag(rest);
  if (sub === 'check' || sub === '--version' || sub === 'info') return undefined;
  // `deno task x` は deno.json の命令を走らせる。中身を読んでいない
  if (sub === 'task') return WHY.opaque;
  if (sub === 'test') {
    // `deno test -- --update`・`deno test -u` は期待値を書き直す
    const snapshot = snapshotFlag(rest, true);
    if (snapshot) return snapshot;
    if (run.mode === 'script') return undefined;
    const notTest = positionals(rest).find((p) => !testPath(p));
    return notTest ? `${WHY.run}: ${notTest}` : undefined;
  }
  if (['install', 'add', 'remove', 'uninstall', 'outdated'].includes(sub)) return WHY.install;
  return run.mode === 'own' ? WHY.other : undefined;
}

/**
 * ほかの所に書いた命令を走らせるツール。どれも中身を読んでいないので断る。
 *   turbo・lerna・nx・rush・moon: 作業場のほかの package.json の命令。wireit: package.json の設定に書いた命令。
 *   lint-staged・pre-commit・lefthook: 設定に書いた命令（lint-staged の文書の例は `eslint --fix`・`prettier --write`）。
 *   make・just・task・gulp・grunt・rake・invoke・tox・nox・pdm・hatch: Makefile・justfile・Taskfile・gulpfile・tox.ini・
 *   noxfile.py・pyproject.toml の命令。
 * lint-staged の設定は lint-staged の README で確かめた。ほかは私の推測で並べた
 */
const TASK_RUNNERS = new Set([
  'turbo', 'lerna', 'nx', 'wireit', 'rush', 'rushx', 'moon', 'lint-staged', 'pre-commit', 'lefthook', 'make', 'gmake', 'just', 'task',
  'gulp', 'grunt', 'rake', 'invoke', 'inv', 'tox', 'nox', 'pdm', 'hatch',
]);

/**
 * npm-run-all・run-s・run-p: 名前か形（`lint:*`）で package.json の命令を並べて走らせる。`"lint -- --fix"` のように
 * 命令に語を付けた形と、`--` より後ろの語（`{1}`・`{@}`・`{*}` で命令に入る）も見る。
 * 通す命令に並べていないので、清掃員が自分で書いた命令としては走らせない
 */
function npmRunAll(args: string[], run: Run): string | undefined {
  if (run.mode === 'own') return WHY.other;
  const end = args.indexOf('--');
  const trailing = end < 0 ? [] : args.slice(end + 1);
  const flagged = passthrough(trailing);
  if (flagged) return flagged;
  const head = end < 0 ? args : args.slice(0, end);
  for (let i = 0; i < head.length; i += 1) {
    const a = norm(head[i]!);
    if (a.startsWith('-')) {
      // 別の npm で走らせる
      if (a === '--npm-path' || a.startsWith('--npm-path=')) return WHY.opaque;
      if (a === '--max-parallel') i += 1;
      continue;
    }
    const [pattern, ...rest] = head[i]!.trim().split(/\s+/);
    const why = passthrough(rest);
    if (why) return why;
    if (pattern) run.scripts.push({ name: pattern, cwd: run.cwd });
  }
  return undefined;
}

/** concurrently の値を取る選択肢（`concurrently --help` の一覧と同じもの。`--teardown` は命令として読む） */
const CONCURRENTLY_VALUED = new Set([
  '-m', '--max-processes', '-n', '--names', '--name-separator', '-s', '--success', '--hide', '--show', '-ks', '--kill-signal',
  '--kill-timeout', '-p', '--prefix', '-c', '--prefix-colors', '-l', '--prefix-length', '-t', '--timestamp-format',
  '--restart-tries', '--restart-after', '--default-input-target',
]);
/** concurrently の短い書き方（`npm:lint`）。npm・pnpm・yarn・bun は `run`、node は `--run`、deno は `task` */
const CONCURRENTLY_SHORTCUT: Record<string, string> = {
  npm: 'npm run', pnpm: 'pnpm run', yarn: 'yarn run', bun: 'bun run', node: 'node --run', deno: 'deno task',
};

/**
 * concurrently: 引用符で囲んだ語の一つずつが命令。`--` より後ろの語も命令になる（`-P` なら命令の中の `{1}`・`{@}` に入る語）。
 * `--teardown` の値も終わりに走る命令。どれも同じ場の命令として読む
 */
function concurrently(args: string[], run: Run): string | undefined {
  if (run.mode === 'own') return WHY.other;
  const commands: string[] = [];
  const end = args.indexOf('--');
  // `-P` のときは命令の中の `{@}` に入る語（`jest {@}` に `-u`）。走るツールが分からないので `-u` も見る
  const flagged = end < 0 ? undefined : passthrough(args.slice(end + 1));
  if (flagged) return flagged;
  let after = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = norm(args[i]!);
    if (!after && a === '--') { after = true; continue; }
    if (!after && a.startsWith('-') && a.length > 1) {
      const [flag, attached] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
      // 命令を読む殻を替える
      if (flag === '--shell') return WHY.opaque;
      if (flag === '--teardown') {
        commands.push(attached ?? args[i + 1] ?? '');
        if (attached === undefined) i += 1;
        continue;
      }
      if (attached === undefined && CONCURRENTLY_VALUED.has(flag)) i += 1;
      continue;
    }
    commands.push(args[i]!);
  }
  for (const raw of commands) {
    // `npm:lint:*(!fix)` の除く形は外し、形に当たる命令を全部読む（多めに読む側に倒す）
    const short = raw.trim().match(/^(npm|pnpm|yarn|bun|node|deno):(\S+)(.*)$/s);
    const command = short ? `${CONCURRENTLY_SHORTCUT[short[1]!]} ${short[2]!.replace(/\(![^)]*\)/g, '')}${short[3]}` : raw;
    const inner = analyze(command, 'script', run.cwd);
    if (inner.why) return `concurrently の命令（${raw}）の中の、${inner.why}`;
    run.scripts.push(...inner.scripts);
  }
  return undefined;
}

/** 一つの命令（区切りの間）を見る。包む語（`env`・`timeout`・`npx`）は外して、中の命令を見る */
function check(words: string[], run: Run, depth: number): string | undefined {
  if (depth > 8) return WHY.opaque;
  let i = 0;
  while (i < words.length && ASSIGN.test(words[i]!)) {
    const why = envProblem(words[i]!, run);
    if (why) return why;
    i += 1;
  }
  if (i >= words.length) return undefined;
  const raw = words[i]!;
  const args = words.slice(i + 1);
  const { name, path } = programOf(raw);
  const inner = (rest: string[]): string | undefined => (rest.length === 0 ? undefined : check(rest, run, depth + 1));

  if (PREFIXES.has(name)) {
    if (name === 'command' && hasFlag(args, '-v', '-V')) return undefined;
    return inner(args);
  }
  if (name === 'for' || name === 'case' || name === 'function' || name === 'select') return WHY.opaque;
  if (name === 'cd' || name === 'pushd' || name === 'popd') return undefined; // 動いた先は区切りごとに見る（segment）
  if (name === 'env') {
    if (hasFlag(args, '-S', '--split-string')) return WHY.opaque;
    let k = 0;
    while (k < args.length && (norm(args[k]!).startsWith('-') || ASSIGN.test(args[k]!))) {
      if (ASSIGN.test(args[k]!)) { const why = envProblem(args[k]!, run); if (why) return why; }
      if (['-u', '--unset', '-C', '--chdir'].includes(norm(args[k]!))) k += 1;
      k += 1;
    }
    return inner(args.slice(k));
  }
  if (name === 'cross-env') return inner(args);
  if (name === 'cross-env-shell') return WHY.inline;
  if (name === 'time') return inner(args.filter((a, k) => !(k === 0 && a === '-p')));
  if (name === 'nice') return inner(args[0] === '-n' ? args.slice(2) : args.filter((a, k) => !(k === 0 && /^-\d+$/.test(a))));
  if (name === 'timeout') {
    let k = 0;
    while (k < args.length && norm(args[k]!).startsWith('-')) k += ['-s', '--signal', '-k', '--kill-after'].includes(norm(args[k]!)) ? 2 : 1;
    return inner(args.slice(k + 1));
  }
  if (['sudo', 'doas', 'su', 'runas', 'pkexec'].includes(name)) return WHY.other;
  if (name === 'eval' || name === 'source' || name === '.') return WHY.inline;

  // ファイルを道で指して走らせる（`./x.sh`・`scripts/fix.mjs`）。依存のフォルダの実行ファイル（`node_modules/.bin/eslint`）は名前で見る
  if (path && run.mode === 'own' && !testPath(raw)) return `${WHY.run}: ${raw}`;

  // 知らないツールでも、書き換える選択肢（`next lint --fix`・`oxlint --fix`）と期待値を書き直す選択肢は断る。
  // 読むだけの命令（`echo … --fix`・`grep -- --write`）の語は文字なので見ない
  if (!READ_ONLY.has(name)) {
    const flagged = fixFlag(args) ?? snapshotFlag(args);
    if (flagged) return flagged;
  }
  // package.json の命令を名前や形で並べて走らせるツール。並べた命令の中身を読む
  if (name === 'npm-run-all' || name === 'npm-run-all2' || name === 'run-s' || name === 'run-p') return npmRunAll(args, run);
  if (name === 'concurrently' || name === 'conc') return concurrently(args, run);
  // ほかの所（作業場のほかの package.json・ツールの設定）に書いた命令を走らせるツール。中身を読んでいない
  if (TASK_RUNNERS.has(name)) return WHY.opaque;

  if (WRITERS.has(name)) {
    if (run.mode === 'script' && positionals(args).every(harmless)) return undefined;
    return WHY.write;
  }
  if (READ_ONLY.has(name)) return undefined;
  if (name === 'sort') return hasFlag(args, '-o', '--output') ? WHY.write : undefined;
  if (name === 'uniq') return positionals(args, new Set(['-f', '-s', '-w'])).length > 1 ? WHY.write : undefined;
  if (name === 'rg') return hasFlag(args, '--pre') ? WHY.inline : undefined;
  if (name === 'find') return find(args, run, depth);
  if (name === 'xargs') return xargs(args, run, depth);
  if (name === 'git') return git(args, run);
  if (name === 'sed') {
    if (args.some((a) => /^-[a-zA-Z]*i/.test(norm(a)) || norm(a).startsWith('--in-place'))) return WHY.write;
    return run.mode === 'own' ? WHY.other : undefined;
  }
  if (name === 'awk' || name === 'gawk') {
    if (valuesOf(args, '-i', '--include').includes('inplace')) return WHY.write;
    return run.mode === 'own' ? WHY.other : undefined;
  }
  if (name === 'perl' || name === 'ruby') {
    if (args.some((a) => /^-[a-zA-Z]*[eE]/.test(norm(a)) && !norm(a).startsWith('--'))) return WHY.inline;
    if (args.some((a) => /^-[a-zA-Z]*i/.test(norm(a)) && !norm(a).startsWith('--'))) return WHY.write;
    return run.mode === 'own' ? WHY.other : undefined;
  }
  if (name === 'php') return hasFlag(args, '-r') ? WHY.inline : (run.mode === 'own' ? WHY.other : undefined);
  if (INLINE_SHELLS.has(name)) {
    if (args.some((a) => /^-[a-zA-Z]*c/.test(norm(a)) && !norm(a).startsWith('--'))) return WHY.inline;
    return run.mode === 'own' ? WHY.run : undefined;
  }
  if (name === 'cmd') return args.some((a) => /^\/[ckr]$/i.test(a)) ? WHY.inline : (run.mode === 'own' ? WHY.other : undefined);
  if (name === 'pwsh' || name === 'powershell') {
    if (args.some((a) => /^[-/](?:c|command|e|ec|enc|encodedcommand)$/i.test(a))) return WHY.inline;
    return run.mode === 'own' ? WHY.run : undefined;
  }
  if (name === 'node' || name === 'tsx' || name === 'ts-node') return node(args, run);
  if (name === 'deno') return deno(args, run);
  if (['python', 'python3', 'py', 'pypy', 'pypy3'].includes(name) || /^python3\.\d+$/.test(name)) return python(args, run);
  if (name === 'pytest' || name === 'py.test') return pytest(args, run);
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) return packageManager(name, args, run, depth);
  if (['npx', 'pnpx', 'bunx'].includes(name)) return launcher(args, run, depth);
  if (name === 'uv' || name === 'poetry' || name === 'pipenv') {
    if (args[0] === 'run') return launcher(args.slice(1), run, depth);
    if (['add', 'remove', 'sync', 'lock', 'install', 'update', 'pip'].includes(args[0] ?? '')) return WHY.install;
    return run.mode === 'own' ? WHY.other : undefined;
  }
  if (name === 'c8' || name === 'nyc') return coverage(args, run, depth);
  if (name === 'cargo') return cargo(args, run);
  if (name === 'go') return go(args, run);
  const rule = CHECKERS[name];
  if (rule) return rule(args, run);
  if (['pip', 'pip3', 'pipx'].includes(name)) return run.mode === 'own' ? WHY.install : undefined;
  return run.mode === 'own' ? WHY.other : undefined;
}

/** 区切りの間の一つ。`cd` で動いた先を覚える（package.json を読む場所） */
function segment(words: string[], run: Run): string | undefined {
  let i = 0;
  while (i < words.length && ASSIGN.test(words[i]!)) i += 1;
  const head = (words[i] ?? '').toLowerCase();
  if (head === 'cd' || head === 'pushd' || head === 'popd' || head === 'chdir') {
    const to = positionals(words.slice(i + 1))[0];
    if (head === 'popd' || to === undefined || to === '-' || to.startsWith('~') || /^(?:\/|\\|[A-Za-z]:)/.test(to) || run.cwd === undefined) {
      run.cwd = undefined;
    } else {
      const next = posix.normalize(posix.join(run.cwd, to.replace(/\\/g, '/')));
      run.cwd = next === '..' || next.startsWith('../') ? undefined : next;
    }
  }
  return check(words, run, 0);
}

interface Analysis { why?: string; scripts: ScriptRef[] }

function analyze(command: string, mode: Mode, cwd: string | undefined): Analysis {
  // cmd.exe の変数（`%X%`）は、走るときに中身が変わる
  if (/%[^%\s]+%/.test(command)) return { why: WHY.opaque, scripts: [] };
  // 書き出し先（リダイレクト・cp・mv・rm・sed -i・tee）。捨てる先（/dev/null・NUL）は書き換えではない
  const targets = commandWriteTargets(command).filter((t) => !(mode === 'own' ? isNullSink(t) : harmless(t)));
  if (targets.length > 0) return { why: `${WHY.write}: ${targets[0]}`, scripts: [] };
  const parsed = parse(command);
  if ('why' in parsed) return { why: parsed.why, scripts: [] };
  const run: Run = { mode, cwd, scripts: [] };
  for (const words of parsed.segments) {
    const why = segment(words, run);
    if (why) return { why, scripts: [] };
  }
  return { scripts: run.scripts };
}

/**
 * 清掃員が走らせてはいけない命令なら、その理由。走らせてよければ undefined。
 * package.json の命令の中身までは見ない（読むのは `commandProblem`）。
 */
export function commandRewrites(command: string): string | undefined {
  return analyze(command, 'own', '.').why;
}

type Scripts = Record<string, unknown> | 'unreadable' | undefined;

async function readScripts(root: string, cwd: string): Promise<Scripts> {
  try {
    const data = JSON.parse((await readFile(join(root, cwd, 'package.json'), 'utf8')).replace(/^\uFEFF/, '')) as { scripts?: unknown };
    return data.scripts && typeof data.scripts === 'object' ? data.scripts as Record<string, unknown> : {};
  } catch (e) {
    // 無ければ npm が「命令がありません」と返すだけで、何も走らない
    return isAbsent(e) ? undefined : 'unreadable';
  }
}

/**
 * 清掃員が走らせてはいけない命令なら、その理由。`npm test`・`npm run lint` は package.json を読み、中身と pre・post も見る。
 */
export async function commandProblem(command: string, root: string): Promise<string | undefined> {
  const first = analyze(command, 'own', '.');
  if (first.why) return first.why;
  const seen = new Set<string>();
  const queue: Array<ScriptRef & { depth: number }> = first.scripts.map((s) => ({ ...s, depth: 0 }));
  while (queue.length > 0) {
    const ref = queue.shift()!;
    if (ref.cwd === undefined) return WHY.opaque;
    if (ref.depth > 4) return WHY.opaque;
    const scripts = await readScripts(root, ref.cwd);
    if (scripts === 'unreadable') return `${WHY.opaque}: ${posix.join(ref.cwd, 'package.json')} を読めない`;
    if (!scripts) continue;
    for (const base of matchingScripts(ref.name, Object.keys(scripts))) {
      for (const name of [`pre${base}`, base, `post${base}`]) {
        const body = scripts[name];
        const key = `${ref.cwd}\0${name}`;
        if (typeof body !== 'string' || seen.has(key)) continue;
        seen.add(key);
        const inner = analyze(body, 'script', ref.cwd);
        if (inner.why) return `package.json の ${name}（${body}）の中の、${inner.why}`;
        queue.push(...inner.scripts.map((s) => ({ ...s, depth: ref.depth + 1 })));
      }
    }
  }
  return undefined;
}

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
