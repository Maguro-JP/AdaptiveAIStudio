/**
 * 命令ごとの、書き込む先の読み方。作業場の外の決まりと守るファイルの決まり（`command-boundary.ts`）、清掃員
 * （`builtin-rules.ts` の `commandWriteTargets`）が、ここを使う。清掃員だけは、語の分け方が違う。
 */
import { resolve } from 'node:path';
import { COMMAND_HOME, spelled } from './shell-words.ts';

/**
 * 命令が書き込む 1 つの道。`kind` は、何が変わるか。
 *   - `content`: 中身を書く。道がリンクなら、書かれるのは先のファイル
 *   - `name`: 名前を作る・変える・消す。道がリンクなら、変わるのはリンクそのもの
 *   - `into`: 在るフォルダなら、その中へ置く
 * `from` は、道を読む前に移るフォルダ（`git -C`）。`only` は、片方だけが照らす道（`protected` は守るファイルの決まりと清掃員、
 * `boundary` は作業場の外の決まり）。守るファイルの決まりは、`boundary` の道も照らす（清掃員が照らす道は、変えない）。
 * `names` は、その中へ置く元の道（`<道>/<元の名前>` に書かれる）。`tree` は、元がフォルダなら中身ごと写す形（`cp -r`）。
 * `repo` は、書く道ではなく、git が動かすリポジトリの場所（`git --git-dir .git status`）。守るファイルの決まりは照らさない。
 * `reads` は、この道を決めるために中身を読んだファイル（絶対の道。`git apply` のパッチ）。同じ命令の中で、前に書き換えられていれば、読んだ中身は古い。
 * `gone` は、この道の物が、無くなるか、名前が変わる（`rm`・`mv` の元・`rmdir`）。フォルダなら、中のファイルも変わる。
 */
export interface WriteTarget {
  path: string;
  kind: 'content' | 'name' | 'into';
  from?: string[];
  only?: 'protected' | 'boundary';
  names?: string[];
  tree?: boolean;
  repo?: true;
  reads?: string[];
  gone?: true;
}

const targets = (kind: WriteTarget['kind'], paths: readonly string[]): WriteTarget[] => paths.map((path) => ({ path, kind }));
/** 無くなる・名前が変わる道。 */
const gone = (paths: readonly string[]): WriteTarget[] => paths.map((path) => ({ path, kind: 'name', gone: true }));
/** 二つの決まりで読む道が違う所。同じ選択肢を、片方だけが読める形にする。 */
const split = (forProtected: WriteTarget[], forBoundary: WriteTarget[]): WriteTarget[] => [
  ...forProtected.map((w) => ({ ...w, only: 'protected' as const })), ...forBoundary.map((w) => ({ ...w, only: 'boundary' as const })),
];

export interface Options {
  /** 選択肢でも、その値でもない語。 */
  rest: string[];
  has(...names: string[]): boolean;
  values(...names: string[]): string[];
}

/**
 * 選択肢を、命令（getopt_long と git）と同じ読み方で読む。旗をまとめた形（`-re 式`・`-qb main`）、値をくっ付けた形（`-ofile`）、
 * 長い名前の省略（`--targ=x`）も同じ選択肢として読む。綴りごとに見ていたので、まとめた旗の値を道と取り違えていた。
 *
 * `short` は getopt の書き方（`:` は値を取る、`::` はくっ付けた値だけ）。`long` は空白で区切り、値を取るものに `=` を付ける。
 * `stop` は、最初の選択肢でない語で終える（後ろは、別の命令）。`exact` は、長い名前の省略を受けない（yarn・bun）。
 */
export function options(args: readonly string[], short: string, long: string, stop = false, exact = false): Options {
  const names = long.split(' ').filter(Boolean);
  const found: Array<[name: string, value: string | undefined]> = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const w = args[i]!;
    if (w === '--') { rest.push(...args.slice(i + 1)); break; }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const given = w.slice(2, eq < 0 ? undefined : eq);
      const name = names.find((n) => n.replace('=', '') === given) ?? (exact ? undefined : names.find((n) => n.startsWith(given))) ?? given;
      found.push([name.replace('=', ''), eq >= 0 ? w.slice(eq + 1) : name.endsWith('=') ? args[i += 1] : undefined]);
    } else if (w.startsWith('-') && w.length > 1) {
      for (let k = 1; k < w.length; k += 1) {
        const at = w[k] === ':' ? -1 : short.indexOf(w[k]!);
        const takes = at < 0 ? '' : /^:*/.exec(short.slice(at + 1))![0]; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
        if (takes === '') { found.push([w[k]!, undefined]); continue; }
        found.push([w[k]!, takes === '::' ? w.slice(k + 1) : w.slice(k + 1) || args[i += 1]]);
        break;
      }
    } else if (stop) {
      rest.push(...args.slice(i));
      break;
    } else rest.push(w);
  }
  return {
    rest,
    has: (...wanted) => found.some(([name]) => wanted.includes(name)),
    values: (...wanted) => found.flatMap(([name, value]) => (wanted.includes(name) && value !== undefined ? [value] : [])),
  };
}

/** GNU の命令の選択肢（macOS の命令は、この一部だけを受ける）。 */
const OPTIONS: Record<string, [short: string, long: string]> = {
  cp: ['abdfHilLnprRsS:t:TuvxPZ', 'archive attributes-only backup copy-contents debug dereference no-dereference force interactive link no-clobber no-preserve= no-target-directory one-file-system parents '
    + 'preserve recursive reflink remove-destination sparse= strip-trailing-slashes suffix= symbolic-link target-directory= update verbose context keep-directory-symlink'],
  mv: ['bfinS:t:TuvZ', 'backup context debug exchange force interactive no-clobber no-copy no-target-directory strip-trailing-slashes suffix= target-directory= update verbose'],
  ln: ['bdFfiLnPrsS:t:Tv', 'backup directory no-dereference no-target-directory force interactive logical physical relative suffix= symbolic target-directory= verbose'],
  install: ['bcCDdg:m:o:psS:t:TvZ', 'backup compare context debug directory group= mode= no-target-directory owner= preserve-timestamps preserve-context strip strip-program= suffix= target-directory= verbose'],
  sed: ['bsnrzuEe:f:l:i::', 'binary debug expression= file= follow-symlinks in-place line-length= null-data quiet silent posix regexp-extended sandbox separate unbuffered zero-terminated'],
  truncate: ['cor:s:', 'io-blocks no-create reference= size='],
  touch: ['acd:fhmr:t:', 'date= no-create no-dereference reference= time='],
  mkdir: ['m:pvZ', 'context mode= parents verbose'],
};
const NO_OPTIONS: [string, string] = ['', ''];
const read = (head: string, args: readonly string[]): Options => options(args, ...(Object.hasOwn(OPTIONS, head) ? OPTIONS[head]! : NO_OPTIONS));

export const COPIES = ['cp', 'install', 'copy', 'xcopy'];
const MOVES = ['mv', 'move'];
/** cmd の、名前を変える命令（`ren 元 新しい名前`）。 */
const RENAMES = ['ren', 'rename'];
const REMOVES = ['rm', 'unlink', 'del', 'erase', 'remove-item', 'ri'];
const FOLDERS = ['mkdir', 'md', 'rmdir', 'rd'];
const AWKS = ['awk', 'gawk', 'mawk', 'nawk'];
/** PowerShell の書き込み。 */
const CMDLETS = ['set-content', 'add-content', 'out-file', 'sc', 'ac'];
/** 書き込む先を読む命令の名前。 */
export const WRITERS: ReadonlySet<string> = new Set(['git', 'tee', 'ln', 'mklink', 'sed', 'truncate', 'dd', 'touch', ...COPIES, ...MOVES, ...RENAMES, ...REMOVES, ...FOLDERS, ...AWKS, ...CMDLETS]);

/**
 * `git apply` の後ろの語と、git が動く場所・命令に書いた `--work-tree` の先から、パッチが書き換える道を読むもの（`git-apply.ts` の applyTargets）。
 * 読めない形は undefined。起動で読む量を増やさないために、命令を殻の読み方で読む側（`command-boundary.ts`）が渡す。渡さない呼び方（清掃員）では、
 * `git apply` は、書き換える先の分からない命令になる。
 */
export type PatchReader = (rest: readonly string[], cwd: string | undefined, trees: readonly string[]) => string[] | undefined;

/**
 * git の読み方のうち、命令を殻の読み方で読む側が渡すもの。`patch` は `git apply` のパッチ、`named` は、行き先を命令に書くサブコマンド
 * （`git-outputs.ts`。そこで読まないサブコマンドは undefined）。
 */
export interface GitReaders {
  patch: PatchReader;
  /** `git apply` が当てるときに読むパッチの、絶対の道。 */
  reads(rest: readonly string[], cwd: string | undefined): string[];
  named(sub: string, rest: readonly string[]): WriteTarget[] | undefined;
}

/** 語の並び（命令の名前から）を受け取り、書き込む先を返す。語への分け方は問わない。 */
export function writesOf(words: readonly string[], root?: string, readers?: GitReaders): WriteTarget[] {
  const head = (words[0] ?? '').toLowerCase().replace(/^.*[\\/]/, '');
  const args = words.slice(1);
  const plain = args.filter((w) => !w.startsWith('-'));
  // git で作業ツリーのファイルを消す・動かす・戻す形（`git rm .env`・`git mv .env x`・`git checkout -- .env`）。`rm`・`mv` だけ見ていたので素通りした
  // `git stash pop`・`git apply x.patch` も書き換える。行き先が道の語に出ないので素通りした（帳簿の B-007）
  if (head === 'git') return gitWriteTargets(args, root, readers);
  if (head === 'tee') return split(targets('content', plain), targets('content', read(head, args).rest));
  if (COPIES.includes(head) || MOVES.includes(head) || head === 'ln') {
    const moves = MOVES.includes(head);
    // 動かすと元は消える。元の側も書き込み先として照らす（`mv .env y` が通っていた）
    const pair = (sources: readonly string[], to: readonly string[], whole = false): WriteTarget[] => [
      ...(moves ? gone(sources) : []),
      ...to.flatMap((path): WriteTarget[] => [{ path, kind: COPIES.includes(head) ? 'content' : 'name' }, ...(whole ? [] : targets('into', [path]))]),
    ];
    // `-t X`・`--target-directory=X`（書き込み先が最後の語でない形）
    const given = args.flatMap((w, i) => (w === '-t' ? [args[i + 1] ?? ''] : w.startsWith('--target-directory=') ? [w.slice(19)] : []));
    const guarded = pair(plain.filter((p) => !given.includes(p)), given.length > 0 ? given : moves || plain.length >= 2 ? plain.slice(-1) : []);
    const got = read(head, args);
    // `install -d X` は、フォルダを作る
    if (head === 'install' && got.has('d', 'directory')) return split(guarded, targets('name', got.rest));
    const dirs = got.values('t', 'target-directory');
    // リンクのフォルダを、フォルダとして扱わない旗（`ln -sfn new link` は、リンクそのものを置き換える）
    const whole = got.has('T', 'no-target-directory') || (head === 'ln' && got.has('n', 'no-dereference'));
    // 元だけを書いた形は、今のフォルダに置く（`ln -s a/x`・cmd の `copy a\x`）
    const alone = got.rest.length === 1 && ['ln', 'copy', 'xcopy', 'move'].includes(head) ? ['.'] : [];
    const to = dirs.length > 0 ? dirs : got.rest.length >= 2 ? got.rest.slice(-1) : alone;
    const names = dirs.length > 0 || alone.length > 0 ? got.rest : got.rest.slice(0, -1);
    const tree = head === 'cp' && got.has('r', 'R', 'a', 'recursive', 'archive');
    // `cp -rT 元 先` は、元のフォルダの中身を、先にそのまま重ねる（先の中の、同じ名前のファイルが書き換わる）
    const laid: WriteTarget[] = whole && tree && got.rest.length === 2
      ? [{ path: got.rest[1]!, kind: 'into', names: [`${got.rest[0]!.replace(/[\\/]+$/, '')}/.`], tree }] : [];
    return split(guarded, [...pair(got.rest, to, whole).map((w) => (w.kind === 'into' ? { ...w, names, tree } : w)), ...laid]);
  }
  // cmd の `ren 元 新しい名前` は、元と同じフォルダの中で、名前を変える（新しい名前に、道は書けない）。元も、新しい名前も、変わる（帳簿の B-096）
  if (RENAMES.includes(head)) {
    const [from, to] = args;
    if (from === undefined) return [];
    const folder = from.slice(0, Math.max(from.lastIndexOf('\\'), from.lastIndexOf('/')) + 1);
    return [...gone([from]), ...targets('name', to === undefined ? [] : [folder + to])];
  }
  // cmd の `mklink [/D|/H|/J] 名前 指す先` は、名前の所にリンクを作る（指す先には書かない）
  if (head === 'mklink') return targets('name', mklinkCall(args).slice(0, 1));
  if (REMOVES.includes(head)) return split(gone(plain), gone(read(head, args).rest));
  if (head === 'sed') {
    // 空の語は、macOS の `sed -i ''` の接尾辞
    const got = read(head, args.filter((w) => w !== ''));
    // 式は `-e`・`-f` で渡した分か、無ければ最初の語。残りがファイル
    const files = got.rest.slice(got.has('e', 'f', 'expression', 'file') ? 0 : 1);
    // バックアップの名前（`-i'../bak/*'`）。`*` は、元のファイルの名前になる
    const backups = got.values('i', 'in-place').map(spelled).filter((b) => b.includes('*'))
      .flatMap((b) => files.map((f) => b.replaceAll('*', f.replace(/^.*\//, ''))));
    return split(
      args.some((w) => /^-i/.test(w) || w === '--in-place') ? targets('content', plain.slice(1)) : [],
      got.has('i', 'in-place') ? targets('content', [...files, ...backups]) : [],
    );
  }
  if (head === 'truncate') return split(targets('content', plain), targets('content', read(head, args).rest));
  if (head === 'dd') return targets('content', args.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
  if (CMDLETS.includes(head)) {
    // `-Path X`・`-FilePath X`・`-LiteralPath X`、無ければ最初の語
    const named = args.flatMap((w, i) => (/^-(path|filepath|literalpath)$/i.test(w) ? [args[i + 1] ?? ''] : []));
    return targets('content', named.length > 0 ? named : plain.slice(0, 1));
  }
  if (head === 'touch') {
    const got = read(head, args);
    return split([], targets(got.has('h', 'no-dereference') ? 'name' : 'content', got.rest));
  }
  if (AWKS.includes(head)) {
    // 式の中の `print > "x"`。比べる `>`（`$1 > "x"`）と分けるために、`print` の後ろだけを読む
    // 文字列の中の `;`・`}`・`>` は、式の区切りではない（`print "a;b" > ".env"` を読み落としていた。帳簿の B-050）
    return split([], targets('content', [...args.join('\n').matchAll(/\bprintf?\b(?:"(?:[^"\\\n]|\\.)*"|[^;{}\n>"])*>>?\s*"([^"\n]+)"/g)].map((m) => m[1]!)));
  }
  if (FOLDERS.includes(head)) return split([], head === 'rmdir' || head === 'rd' ? gone(read('mkdir', args).rest) : targets('name', read('mkdir', args).rest));
  return [];
}

/** `ln` の語から読んだ、作るリンクの形。名前は、最後の語が在るフォルダかどうかで変わるので、呼ぶ側が決める。 */
export interface LinkCall {
  /** シンボリックリンク（`-s`）。偽なら、ハードリンク（同じファイルの別の名前）。 */
  soft: boolean;
  /** 指す先を、今いる場所から読む（`-r`。ハードリンクも）。偽なら、リンクの在るフォルダから読む。 */
  fromCwd: boolean;
  /** `-t` で書いた、リンクを置くフォルダ。 */
  into: string | undefined;
  /** 最後の語を、フォルダとして扱わない（`-T`・`-n`）。 */
  whole: boolean;
  rest: string[];
}

export function linkCall(args: readonly string[]): LinkCall {
  const got = read('ln', args);
  const soft = got.has('s', 'symbolic');
  return { soft, fromCwd: !soft || got.has('r', 'relative'), into: got.values('t', 'target-directory').at(-1), whole: got.has('T', 'no-target-directory', 'n', 'no-dereference'), rest: got.rest };
}

/** cmd の `mklink [/D|/H|/J] 名前 指す先` の、旗を除いた語（名前が先で、指す先が後ろ。`ln` と逆）。 */
export function mklinkCall(args: readonly string[]): string[] {
  return args.filter((a) => !/^\/[dhj]$/i.test(a));
}

/** 書き換える先を読めない形を表す値（`git stash pop`・中身を読めないパッチ）。守りはこれを見たら断る。 */
export const UNKNOWN_WRITE = '<書き換える先を確かめられない git の命令>';

/**
 * git が作業ツリーのファイルを書き換える行き先。rm・mv・restore は道の全部、checkout は `--` の後ろ（無ければ全部の語。一つ目はブランチか版か道）。
 * stash は list・show・create・store だけが読むだけで、push は道を付けたときだけ道、ほか（pop・apply・drop・clear・save・branch・道の無い push）は
 * 先を読めないので UNKNOWN_WRITE。apply はパッチの中身から道を読む（`git-apply.ts`。`root` が無い・読めないときは UNKNOWN_WRITE）。
 * am は、当てるパッチを読めないので UNKNOWN_WRITE（読むだけ・やめるだけの形は除く）。
 */
/** git の前に付く選択肢のうち、値を次の語で取るもの（git 2.43 の git.c の handle_options）。 */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

function gitWriteTargets(args: readonly string[], root?: string, readers?: GitReaders): WriteTarget[] {
  let i = 0;
  const from: string[] = [];
  const trees: string[] = [];
  const boundary: WriteTarget[] = [];
  // 前に付く選択肢（`-C dir`・`-c k=v`・`--git-dir=…`）を飛ばす。値を次の語で取るもの（`--git-dir .git`・`--work-tree .` など）は値も飛ばす（帳簿の B-021）
  while (i < args.length && args[i]!.startsWith('-')) {
    const [name, given] = args[i]!.split(/=(.*)/s) as [string, string | undefined];
    // 別のリポジトリを動かす形。外を指せば、何をする命令でも止める
    if (['-C', '--git-dir', '--work-tree'].includes(name)) {
      const path = given ?? args[i + 1] ?? '';
      boundary.push({ path, kind: 'content', from: [...from], repo: true });
      if (name === '-C') from.push(path);
      if (name === '--work-tree') trees.push(path);
    }
    i += GIT_VALUE_OPTIONS.has(args[i]!) ? 2 : 1;
  }
  const sub = (args[i] ?? '').toLowerCase();
  boundary.push(...(readers?.named(sub, args.slice(i + 1)) ?? gitOutputs(sub, args.slice(i + 1))));
  // git が動く場所（`-C` で移った先）。パッチの道は、ここから読む（移る前の場所の、同じ名前の別のパッチを読んでいた。帳簿の B-085）
  const cwd = root === undefined ? undefined : from.reduce((at, dir) => resolve(at, dir), root);
  // 道の魔法（`:(top)x`・`:/x`・`:(glob)型`・`:!x`）は、リポジトリの根から数えたり、型で選んだりする。どのファイルかを決められないので、
  // 書き換える先の分からない命令にする（`git checkout -- ':(top).env'` が通っていた。帳簿の B-050）
  const tree = gitTreeWrites(sub, args.slice(i + 1), cwd, trees, readers)
    .map((w): WriteTarget => (/^:[(/!^]/.test(w.path) ? { path: UNKNOWN_WRITE, kind: 'name' } : w));
  return [
    ...tree.map((w) => ({ ...w, from })),
    // 作業ツリーを別のフォルダに向けた形（`--work-tree=dir`）。今いる場所がその外なら、git は、道をそのフォルダから読む
    // （`git --work-tree=.git/hooks checkout HEAD -- pre-commit` は hook を書く。帳簿の B-088）
    ...trees.flatMap((dir) => tree.filter((w) => w.path !== UNKNOWN_WRITE).map((w) => ({ ...w, from: [...from, dir] }))),
    ...split([], boundary.map((w) => ({ ...w, from: w.from ?? from }))),
  ];
}

/** 行き先が命令に書いてある、作業ツリーの外にも書ける形（`git archive -o x`・`git clone a x`・`git config --file x`）の選択肢。 */
const GIT_OPTIONS: Record<string, [short: string, long: string]> = {
  archive: ['o:vl', 'output= format= prefix= add-file= add-virtual-file= mtime= remote= exec= list verbose worktree-attributes'],
  'format-patch': ['o:nNkspv:qzaM::C::B::U:O:S:G:l:', 'output-directory= numbered no-numbered start-number= numbered-files signoff stdout cover-letter suffix= subject-prefix= reroll-count= '
    + 'filename-max-length= cover-from-description= description-file= in-reply-to= to= cc= from thread attach inline base= signature= signature-file= interdiff= range-diff= creation-factor= quiet keep-subject'],
  'checkout-index': ['aufqnz', 'all force index quiet no-create prefix= stage= stdin temp ignore-skip-worktree-bits'],
  bundle: ['q', 'quiet progress all-progress all-progress-implied version='],
  worktree: ['fdb:B:q', 'force detach checkout no-checkout lock reason= orphan quiet track no-track guess-remote relative-paths'],
  init: ['qb:', 'quiet bare shared template= separate-git-dir= initial-branch= object-format= ref-format='],
  clone: ['vqnlsj:o:b:u:c:46', 'verbose quiet progress no-checkout bare mirror local no-hardlinks shared recurse-submodules recursive jobs= template= reference= reference-if-able= dissociate origin= '
    + 'branch= revision= upload-pack= depth= shallow-since= shallow-exclude= single-branch no-single-branch no-tags tags shallow-submodules separate-git-dir= ref-format= config= server-option= '
    + 'ipv4 ipv6 filter= also-filter-submodules remote-submodules reject-shallow sparse bundle-uri='],
  config: ['f:lezt:', 'global system local worktree file= blob= get get-all get-regexp get-urlmatch get-color get-colorbool list add replace-all unset unset-all rename-section remove-section edit '
    + 'type= bool int bool-or-int bool-or-str path expiry-date null name-only includes no-includes show-origin show-scope default= fixed-value comment= value= url= all append regexp show-names'],
};

function gitOutputs(sub: string, rest: readonly string[]): WriteTarget[] {
  const spec = Object.hasOwn(GIT_OPTIONS, sub) ? GIT_OPTIONS[sub]! : undefined;
  if (!spec) return [];
  if (sub === 'bundle' || sub === 'worktree') {
    if (rest[0] !== (sub === 'bundle' ? 'create' : 'add')) return [];
    return targets('content', options(rest.slice(1), ...spec).rest.slice(0, 1));
  }
  const got = options(rest, ...spec);
  if (sub === 'archive') return targets('content', got.values('o', 'output'));
  // 索引の中身を、作業ツリーへ書き出す
  if (sub === 'checkout-index') return targets('content', got.rest.map((p) => (got.values('prefix').at(-1) ?? '') + p));
  if (sub === 'format-patch') return targets('content', got.values('o', 'output-directory'));
  // 行き先の無い `git init`・`git clone` は、今のフォルダに作る
  if (sub !== 'config') return targets('content', [got.rest[sub === 'init' ? 0 : 1] ?? '.', ...got.values('separate-git-dir')]);
  if (!configWrites(got)) return [];
  return targets('content', [
    ...got.values('f', 'file'),
    ...(got.has('global') ? [`${COMMAND_HOME}/.gitconfig`] : []),
    ...(got.has('system') ? ['/etc/gitconfig'] : []),
  ]);
}

/** `git config` が書く形か。読むだけの形（`--get`・`--list`・`get`・`list`・値の無い鍵だけ）は書かない。 */
function configWrites(got: Options): boolean {
  if (got.has('l', 'list', 'get', 'get-all', 'get-regexp', 'get-urlmatch', 'get-color', 'get-colorbool')) return false;
  if (got.has('e', 'edit', 'add', 'replace-all', 'unset', 'unset-all', 'rename-section', 'remove-section')) return true;
  if (['get', 'list'].includes(got.rest[0] ?? '')) return false;
  return got.rest.length >= 2 || got.rest[0] === 'edit';
}

/** 作業ツリーのファイルの書き換えと、`--output`。 */
function gitTreeWrites(sub: string, rest: readonly string[], root?: string, trees: readonly string[] = [], readers?: GitReaders): WriteTarget[] {
  const plain = rest.filter((w, j) => !w.startsWith('-') && !['-s', '--source'].includes(rest[j - 1] ?? ''));
  // `git diff --output=.env`・`git log -p --output .env` は、出力をその道へ書く（どのサブコマンドでも書き込み。帳簿の B-012）
  const output = rest.flatMap((w, j) => (w.startsWith('--output=') ? [w.slice(9)] : w === '--output' ? [rest[j + 1] ?? ''] : []));
  if (output.length > 0) {
    return [...targets('content', output), ...gitTreeWrites(sub, rest.filter((w, j) => !w.startsWith('--output') && rest[j - 1] !== '--output'), root, trees, readers)];
  }
  if (sub === 'mv' && plain.length > 1) return [...gone(plain.slice(0, -1)), ...targets('name', plain.slice(-1)), ...split([], [{ path: plain.at(-1)!, kind: 'into', names: plain.slice(0, -1) }])];
  if (sub === 'rm') return gone(plain);
  if (sub === 'mv' || sub === 'restore') return targets('name', plain);
  if (sub === 'checkout') {
    const dash = rest.indexOf('--');
    // `--` が無いと、一つ目の語はブランチか版か道（`git checkout .env` は道として戻す）。分からないので、一つ目の語も道として照らす（帳簿の B-013）
    return targets('name', dash >= 0 ? rest.slice(dash + 1) : plain);
  }
  // 旗をまとめた形（`-um 文`）の文を道と読まないのは、`boundary` の方だけ（清掃員が照らす道は、変えない）
  if (sub === 'stash') return split(targets('name', stashWriteTargets(rest)), targets('name', stashPaths(rest)));
  // パッチの中身から読む。git の読み方と食い違うと、止めすぎるか読み落とすので、git の読み方を写した所に任せる（帳簿の B-041・B-084・B-085）
  if (sub === 'apply') {
    const reads = readers?.reads(rest, root) ?? [];
    return targets('name', readers?.patch(rest, root, trees) ?? [UNKNOWN_WRITE]).map((w) => (reads.length > 0 ? { ...w, reads } : w));
  }
  // メールの形のパッチを当てる・続きを当てる。MIME の符号化と折り返しを戻した後の中身は読めないので、書き換える先の分からない命令として扱う
  // （帳簿の B-086）。読むだけ・やめるだけの形（`--show-current-patch`・`--quit` だけを書いた形）は、何も書かない
  if (sub === 'am') return targets('name', rest.length === 1 && /^--(?:quit|show-current-patch(?:=(?:diff|raw))?)$/.test(rest[0]!) ? [] : [UNKNOWN_WRITE]);
  return [];
}

function stashWriteTargets(rest: readonly string[]): string[] {
  const action = rest[0] !== undefined && !rest[0].startsWith('-') ? rest[0].toLowerCase() : 'push';
  if (['list', 'show', 'create', 'store'].includes(action)) return [];
  if (action !== 'push') return [UNKNOWN_WRITE];
  const args = rest[0]?.toLowerCase() === 'push' ? rest.slice(1) : rest;
  if (args.some((w) => w.startsWith('--pathspec-from-file'))) return [UNKNOWN_WRITE];
  const dash = args.indexOf('--');
  const paths = dash >= 0
    ? args.slice(dash + 1)
    : args.filter((w, j) => !w.startsWith('-') && !['-m', '--message'].includes(args[j - 1] ?? ''));
  return paths.length > 0 ? paths : [UNKNOWN_WRITE];
}

function stashPaths(rest: readonly string[]): string[] {
  const action = rest[0] !== undefined && !rest[0].startsWith('-') ? rest[0].toLowerCase() : '';
  if (action !== '' && action !== 'push') return [];
  const paths = options(action ? rest.slice(1) : rest, 'pkuaqSm:', 'message= patch keep-index no-keep-index include-untracked all quiet staged pathspec-from-file= pathspec-file-nul').rest;
  // 道を渡さない形は、どのファイルも変える
  return paths.length > 0 ? paths : [UNKNOWN_WRITE];
}
