/**
 * `git apply` が書き換える道を、git と同じ読み方で読む（git 2.43.0 の apply.c・parse-options.c・quote.c・setup.c を写した。帳簿の B-041・B-084・B-085）。
 *
 * 守りが読む道は、git が実際に書く道を必ず含むようにする。git の読み方が、パッチの外の物で変わる所は、ありうる道を全部挙げる:
 *   - git の形の差分（`diff --git` の見出し）の名前は、リポジトリの根からの道。今いる場所が深い所なら、根からの道も挙げる
 *   - ふつうの diff の形（`---`・`+++` だけ）の名前は、今いる場所からの道
 *   - 段を落とす数（`-p`）を書いていないとき、git は 1 から始め、`/` の無い名前を見ると 0 に、深い所では、その深さから数を決める
 * 読めない形（知らない選択肢・紛れる綴り・標準入力・読めないファイル・名前の無いパッチ・大きすぎるパッチ）は undefined を返し、呼ぶ側が断る。
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** 読むパッチの大きさの上限。超えたパッチは、読めない物として断る。 */
const MAX_PATCH_BYTES = 64 * 1024 * 1024;
/** 1 回の `git apply` から読む名前の数の上限。超えたら、読めない物として断る（1 つずつ照らすので、数が多いと固まる）。 */
const MAX_NAMES = 20_000;
/** `diff --git` の 1 行の中の、区切り（空白・TAB）と引用符の数の上限。どれが名前の境かを全部試すので、多すぎる行は断る。 */
const MAX_MARKS = 64;

/** `git apply` の長い選択肢。true は値を取る（git 2.43.0 の apply.c。新しい版の `--ours`・`--theirs`・`--union` も入れてある）。 */
const LONG_OPTIONS: ReadonlyMap<string, boolean> = new Map([
  ['exclude', true], ['include', true], ['no-add', false], ['stat', false], ['allow-binary-replacement', false], ['binary', false],
  ['numstat', false], ['summary', false], ['check', false], ['index', false], ['intent-to-add', false], ['cached', false],
  ['unsafe-paths', false], ['apply', false], ['3way', false], ['ours', false], ['theirs', false], ['union', false],
  ['build-fake-ancestor', true], ['whitespace', true], ['ignore-space-change', false], ['ignore-whitespace', false], ['reverse', false],
  ['unidiff-zero', false], ['reject', false], ['allow-overlap', false], ['verbose', false], ['quiet', false], ['inaccurate-eof', false],
  ['recount', false], ['directory', true], ['allow-empty', false],
]);
/** 短い選択肢。true は値を取る（`-p1`・`-C3`）。 */
const SHORT_OPTIONS: ReadonlyMap<string, boolean> = new Map([['p', true], ['C', true], ['R', false], ['N', false], ['3', false], ['z', false], ['v', false], ['q', false]]);
/** 当てる代わりに見るだけにする選択肢（`--apply` を足すと、当てる）。 */
const LOOK_ONLY = ['stat', 'numstat', 'summary', 'check'];

/**
 * 長い選択肢の名前（`--` の後ろ、`=` の前）を、git と同じに決める。そのままの名前、打ち消し（`no-`）、ほかと紛れない所まで縮めた綴り。
 * 知らない名前と、2 つ以上に読める綴りは undefined（git も断る）。
 */
function longOption(word: string): { name: string; negated: boolean } | undefined {
  if (LONG_OPTIONS.has(word)) return { name: word, negated: false };
  const hits = new Map<string, boolean>();
  for (const name of LONG_OPTIONS.keys()) {
    if (name.startsWith(word)) hits.set(name, false);
    if (word.startsWith('no-') && name.startsWith(word.slice(3))) hits.set(name, true);
  }
  // `--no-add` の打ち消しは `--add`
  if (word !== '' && 'add'.startsWith(word)) hits.set('no-add', true);
  if (hits.size !== 1) return undefined;
  const [name, negated] = [...hits][0]!;
  return { name, negated };
}

interface ApplyCall {
  files: string[];
  /** パッチを標準入力から読む（`-`・`<`・ファイルの名前が無い）。 */
  stdin: boolean;
  /** `-p` に書いた数から決まる、落とす段の数。書いていなければ undefined。 */
  strips: number[] | undefined;
  /** `--directory` の値（名前の前に付ける）。 */
  directory: string;
  /** 作業ツリーに当てるか。 */
  applies: boolean;
  /** `--build-fake-ancestor` が書くファイル。 */
  ancestor: string | undefined;
}

/**
 * `-p` の値を、git（C の atoi）と同じに読む。読めない字は 0。大きすぎる数は、glibc では 64 ビットに丸めてから 32 ビットに切るので、
 * 小さい数になりうる（`-p4294967297` は 1。本物の git で見た）。負の数になると、git は `diff --git` の行の名前だけを 1 段落として読むか、
 * 当てずに終わるので、0 段と 1 段の両方を挙げる。
 */
function stripsOf(text: string): number[] {
  const m = /^\s*([+-]?\d+)/.exec(text);
  if (!m) return [0];
  const wide = BigInt(m[1]!);
  const long = wide > 0x7fffffffffffffffn ? 0x7fffffffffffffffn : wide < -0x8000000000000000n ? -0x8000000000000000n : wide;
  const n = Number(BigInt.asIntN(32, long));
  return n < 0 ? [0, 1] : [n];
}

/** `git apply` の後ろの語を読む。読めない書き方は undefined。 */
function readCall(rest: readonly string[]): ApplyCall | undefined {
  const on = new Map<string, boolean>();
  const call: ApplyCall = { files: [], stdin: false, strips: undefined, directory: '', applies: true, ancestor: undefined };
  for (let j = 0; j < rest.length; j += 1) {
    const w = rest[j]!;
    if (w === '--' || w === '--end-of-options') { call.files.push(...rest.slice(j + 1)); break; }
    if (w === '-' || w.startsWith('<')) { call.stdin = true; continue; }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const found = longOption(eq < 0 ? w.slice(2) : w.slice(2, eq));
      if (!found) return undefined;
      const takes = LONG_OPTIONS.get(found.name)!;
      let value = eq < 0 ? undefined : w.slice(eq + 1);
      if (!takes) {
        if (value !== undefined) return undefined;
        on.set(found.name, !found.negated);
        continue;
      }
      if (found.negated) {
        // 値を取る選択肢の打ち消しは、ファイルを取り消す `--no-build-fake-ancestor` だけを読む
        if (found.name !== 'build-fake-ancestor' || value !== undefined) return undefined;
        call.ancestor = undefined;
        continue;
      }
      if (value === undefined) { value = rest[j + 1]; j += 1; }
      if (value === undefined) return undefined;
      if (found.name === 'directory') call.directory = value;
      // 空の値は、git では「付けていない」のと同じ（当てる）
      if (found.name === 'build-fake-ancestor') call.ancestor = value === '' ? undefined : value;
      continue;
    }
    if (!w.startsWith('-')) { call.files.push(w); continue; }
    // まとめて書いた短い選択肢（`-Rv`・`-vp0`）。値を取る物の後ろは、その値
    for (let k = 1; k < w.length; k += 1) {
      const takes = SHORT_OPTIONS.get(w[k]!);
      if (takes === undefined) return undefined;
      if (!takes) continue;
      const value = k + 1 < w.length ? w.slice(k + 1) : rest[++j];
      if (value === undefined) return undefined;
      if (w[k] === 'p') call.strips = stripsOf(value);
      break;
    }
  }
  // git: 見るだけの選択肢か `--build-fake-ancestor` が在ると、`--apply` を足さない限り、当てない。打ち消しは、後ろに書いた方が勝つ
  const looks = LOOK_ONLY.some((name) => on.get(name) === true) || call.ancestor !== undefined;
  call.applies = !looks || on.get('apply') === true;
  return call;
}

/** 名前の、先頭から n 個の `/` までを落とした残り（git と同じに、`/` を 1 つずつ数える）。足りなければ undefined。 */
function dropped(name: string, n: number): string | undefined {
  let at = 0;
  for (let k = 0; k < n; k += 1) {
    const slash = name.indexOf('/', at);
    if (slash < 0) return undefined;
    at = slash + 1;
  }
  return name.slice(at);
}

/**
 * git の C 形式の引用符つきの名前（`"a/\056env"`）を戻す（quote.c の unquote_c_style）。`at` は、開く引用符の位置。
 * git は、閉じる引用符を行の終わりで探すのをやめないので、ここでも次の行へ続けて探す。閉じない・読めない逃がしは undefined。
 * `end` は、閉じた引用符の次の位置。
 */
function unquote(text: string, at: number): { name: string; end: number } | undefined {
  if (text[at] !== '"') return undefined;
  const ESCAPES: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 };
  const bytes: number[] = [];
  for (let i = at + 1; i < text.length;) {
    // 引用符か逆斜線まで、そのままの字
    let stop = i;
    while (stop < text.length && text[stop] !== '"' && text[stop] !== '\\') stop += 1;
    if (stop > i) bytes.push(...Buffer.from(text.slice(i, stop), 'utf8'));
    if (stop >= text.length) return undefined;
    if (text[stop] === '"') return { name: Buffer.from(bytes).toString('utf8'), end: stop + 1 };
    const next = text[stop + 1];
    if (next !== undefined && Object.hasOwn(ESCAPES, next)) { bytes.push(ESCAPES[next]!); i = stop + 2; continue; }
    const octal = /^[0-3][0-7][0-7]/.exec(text.slice(stop + 1, stop + 4));
    if (!octal) return undefined;
    bytes.push(Number.parseInt(octal[0], 8));
    i = stop + 4;
  }
  return undefined;
}

/** 行の終わりの日時（`2010-07-05 19:41:17.620000023 -0500` など）と、その前の空白の長さ。無ければ 0（apply.c の diff_timestamp_len）。 */
function timestampLength(line: string): number {
  if (!/\d$/.test(line)) return 0;
  let end = line.length;
  const cut = (re: RegExp): boolean => {
    const m = line.slice(0, end).match(re);
    if (m) end -= m[0].length;
    return m !== null;
  };
  // 時差（` +0500`・` +05:00`）、時刻（` 19:41:17`・小数つき）、日付（`2010-07-05`・`10-07-05`）の順に、後ろから外す。日付だけは無いと駄目
  if (!cut(/ [+-]\d{4}$/)) cut(/ [+-]\d\d:\d\d$/);
  if (!cut(/ \d\d:\d\d:\d\d$/)) cut(/ \d\d:\d\d:\d\d\.\d+$/);
  if (!cut(/(?:\d\d)?\d\d-\d\d-\d\d$/)) return 0;
  if (end === 0) return 0;
  if (line[end - 1] === '\t') return line.length - (end - 1);
  if (line[end - 1] !== ' ') return 0;
  while (end > 0 && line[end - 1] === ' ') end -= 1;
  return line.length - end;
}

/** 1 つのパッチから読んだ名前（段を落とす前）。 */
interface PatchNames {
  /** git の形の差分の名前（`diff --git` の行と、その見出しの中の `---`・`+++`）。リポジトリの根からの道。`-p` の数だけ段を落として読む。 */
  tracked: string[];
  /** ふつうの diff の形の `---`・`+++` の名前。今いる場所からの道。 */
  loose: string[];
  /** `rename`・`copy` の行の名前。リポジトリの根からの道。`-p` より 1 つ少なく落として読む。 */
  moved: string[];
  /** `---`・`+++` に、`/` の無い名前が在る（git は、段を落とさずに読むと決める）。 */
  bare: boolean;
}

/**
 * `---`・`+++` の後ろ（`from` から行の終わり `to` まで）から、名前を読む。`empty` は、`/dev/null` を「ファイルが無い側」と読むか。
 * git の形の差分では、`new file mode`・`deleted file mode` の行が前に無いと、git は `/dev/null` も名前として読む（`dev/null` というファイルを書く）。
 */
function sideNames(text: string, from: number, to: number, names: PatchNames, tracked: boolean, empty: boolean): void {
  const rest = text.slice(from, to);
  if (empty && /^\/dev\/null(?:[ \t\r]|$)/.test(rest)) return;
  const quoted = unquote(text, from)?.name;
  // git の差分の読み方: TAB か CR まで（空白は名前の一部）
  const stop = rest.search(/[\t\r]/);
  const plain = stop < 0 ? rest : rest.slice(0, stop);
  // ふつうの diff の読み方: 後ろの日時を外した残り。git は、行の終わりを NUL でも切って日時を探す（日時の後ろに NUL を置いた名前を、読み落としていた）
  const upto = rest.split('\0')[0]!;
  const stamp = timestampLength(upto);
  const dated = stamp > 0 ? upto.slice(0, upto.length - stamp) : undefined;
  for (const name of [quoted, plain, dated]) if (name !== undefined && name !== '') (tracked ? names.tracked : names.loose).push(name);
  // 段の数を推し量るときに git が見る名前（引用符 → 日時を外した物 → TAB まで）に、`/` が無いか
  if (!(quoted ?? dated ?? plain).includes('/')) names.bare = true;
}

/** `rename from`・`copy to` などの後ろから、名前を読む（CR か行の終わりまで。空白と TAB は名前の一部）。 */
function movedNames(text: string, from: number, to: number, names: PatchNames): void {
  const rest = text.slice(from, to);
  const stop = rest.indexOf('\r');
  for (const name of [unquote(text, from)?.name, stop < 0 ? rest : rest.slice(0, stop)]) if (name !== undefined && name !== '') names.moved.push(name);
}

/**
 * `diff --git ` の後ろから、名前を読む。git は、2 つの名前が（段を落としたあとで）同じときだけ、この行から名前を決める。
 * 名前に空白が在ってもよいので、区切りの空白・TAB がどれかは分からない。区切りごとに、その後ろを 2 つ目の名前として挙げる。
 * 引用符は、どれが名前の始まりかを決めずに、どの引用符からも読んでみる。区切りと引用符が多すぎる行は false（読めない）。
 */
function headerNames(text: string, from: number, to: number, names: PatchNames): boolean {
  const rest = text.slice(from, to).replace(/\r$/, '');
  const add = (name: string | undefined): void => { if (name !== undefined && name !== '') names.tracked.push(name); };
  let marks = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const c = rest[i];
    if (c !== ' ' && c !== '\t' && c !== '"') continue;
    marks += 1;
    if (marks > MAX_MARKS) return false;
    if (c === '"') {
      add(unquote(text, from + i)?.name);
      // 引用符の前までが、引用符の無い 1 つ目の名前
      add(rest.slice(0, i).replace(/[ \t]+$/, ''));
      continue;
    }
    add(rest.slice(0, i));
    add(rest.slice(i + 1));
  }
  return true;
}

/** git の形の差分の見出しに続く行（apply.c の parse_git_diff_header が、見出しの続きとして読む行の頭）。 */
const HEADER_LINE = /^(?:--- |\+\+\+ |old mode |new mode |deleted file mode |new file mode |copy from |copy to |rename old |rename new |rename from |rename to |similarity index |dissimilarity index |index )/;

/**
 * パッチの文から、名前の行を読む。塊（`@@ -a,b +c,d @@` の後ろ）の本文は、git と同じに行の数で追って、名前として読まない
 * （本文の「--- 」「+++ 」で始まる行を、ファイル名と読んで止めていた。帳簿の B-041）。
 * 数と合わない行に当たったら、塊をやめて、その行から名前として読む（git が壊れたパッチとして当てない形でも、読む先を減らさない）。
 */
function patchNames(text: string): PatchNames | undefined {
  const names: PatchNames = { tracked: [], loose: [], moved: [], bare: false };
  // 今いる塊の、残りの行の数（消す側・足す側）
  let old = 0;
  let fresh = 0;
  // `diff --git` の見出しの中か（中の `---`・`+++` は、リポジトリの根からの道）。見出しの中で、新しいファイル・消すファイルと書いてあったか
  let header = false;
  let created = false;
  let deleted = false;
  for (let from = 0; from < text.length;) {
    const found = text.indexOf('\n', from);
    const last = found < 0;
    const line = text.slice(from, last ? text.length : found);
    const start = from;
    from = last ? text.length : found + 1;
    if (old > 0 || fresh > 0) {
      const c = line[0];
      if (c === '\\') continue;
      if ((c === undefined || c === ' ') && old > 0 && fresh > 0) { old -= 1; fresh -= 1; continue; }
      if (c === '-' && old > 0) { old -= 1; continue; }
      if (c === '+' && fresh > 0) { fresh -= 1; continue; }
      old = 0;
      fresh = 0;
    }
    const hunk = last ? null : /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      old = hunk[1] === undefined ? 1 : Number(hunk[1]);
      fresh = hunk[2] === undefined ? 1 : Number(hunk[2]);
      header = false;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      if (!headerNames(text, start + 11, start + line.length, names)) return undefined;
      header = true;
      created = false;
      deleted = false;
    } else {
      header = header && HEADER_LINE.test(line);
      if (header && line.startsWith('new file mode ')) created = true;
      if (header && line.startsWith('deleted file mode ')) deleted = true;
      if (line.startsWith('--- ') || line.startsWith('+++ ')) {
        sideNames(text, start + 4, start + line.length, names, header, !header || (line[0] === '-' ? created : deleted));
      } else {
        const moved = /^(?:rename (?:from|to|old|new)|copy (?:from|to)) /.exec(line);
        if (moved) movedNames(text, start + moved[0].length, start + line.length, names);
      }
    }
    if (names.tracked.length + names.loose.length + names.moved.length > MAX_NAMES) return undefined;
  }
  return names.tracked.length + names.loose.length + names.moved.length > 0 ? names : undefined;
}

function readPatch(path: string): string | undefined {
  try {
    if (statSync(path).size > MAX_PATCH_BYTES) return undefined;
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** `.git`（フォルダ）が、git がリポジトリと認める形か（setup.c の is_git_directory。HEAD・objects・refs が在る）。 */
function isRepository(dot: string): boolean {
  try {
    const head = readFileSync(join(dot, 'HEAD'), 'utf8');
    return /^(?:ref: refs\/|[0-9a-f]{40,64}\s*$)/.test(head) && statSync(join(dot, 'objects')).isDirectory() && statSync(join(dot, 'refs')).isDirectory();
  } catch {
    return false;
  }
}

/**
 * git が、作業ツリーの根にしうるフォルダ（今いる場所そのものは除く）。今いる場所から上へ `.git` を探し、git が認める形の所で止まる
 * （認めない形の `.git` は、git も飛ばして上へ探すので、ここでも続ける）。`.git/config` の core.worktree と、命令に書いた `--work-tree` の先も入れる。
 */
function worktreeRoots(cwd: string, trees: readonly string[]): string[] {
  const out = new Set<string>();
  for (let at = cwd; ; at = dirname(at)) {
    const dot = join(at, '.git');
    let real = false;
    try {
      const stat = statSync(dot);
      if (stat.isDirectory()) {
        real = isRepository(dot);
        // 設定で、作業ツリーを別の場所に向けた形（`.git` からの道）
        if (real) for (const m of readFileSync(join(dot, 'config'), 'utf8').matchAll(/^[ \t]*worktree[ \t]*=[ \t]*(.*?)[ \t]*$/gim)) out.add(resolve(dot, m[1]!.replace(/^"|"$/g, '')));
      } else {
        // `gitdir: …` と書いたファイル（worktree・submodule）。作業ツリーの根は、このファイルの在るフォルダ
        real = /^gitdir: /.test(readFileSync(dot, 'utf8'));
      }
    } catch { /* `.git` が無い・読めない */ }
    if (real) { out.add(at); break; }
    if (dirname(at) === at) break;
  }
  for (const tree of trees) out.add(resolve(cwd, tree));
  out.delete(cwd);
  return [...out];
}

/** 名前を、git と同じに整える（NUL で切り、重なった `/` を 1 つにする）。 */
function tidy(name: string): string {
  return name.split('\0')[0]!.replace(/\/{2,}/g, '/');
}

/**
 * `git apply` の後ろの語（サブコマンドの後ろ）から、書き換える道を読む。`cwd` は、git が動く場所（パッチの道も、ここから読む）。
 * `trees` は、命令に書いた `--work-tree` の先。返す道は、今いる場所からの道か、絶対の道（リポジトリの根から読む名前）。
 * 当てない形（`--check` など）は空。読めない形は undefined。
 */
export function applyTargets(rest: readonly string[], cwd: string | undefined, trees: readonly string[] = []): string[] | undefined {
  const call = readCall(rest);
  if (!call) return undefined;
  const out = new Set<string>();
  if (call.ancestor !== undefined) out.add(call.ancestor);
  if (!call.applies) return [...out];
  if (call.stdin || call.files.length === 0 || cwd === undefined) return undefined;
  // 全部のパッチの名前を集めてから、落とす段の数を決める（git は、1 つ目のパッチで決めた数を、後ろのパッチにも使う）
  const read: PatchNames[] = [];
  for (const file of call.files) {
    const text = readPatch(isAbsolute(file) ? file : join(cwd, file));
    const names = text === undefined ? undefined : patchNames(text);
    if (!names) return undefined;
    read.push(names);
  }
  let here = cwd;
  try { here = realpathSync(cwd); } catch { /* 無いフォルダ。書いてある道のまま */ }
  const tops = worktreeRoots(here, trees);
  // 段を落とす数。書いていなければ 1。git は、ふつうの diff の形の名前から数を推し量る: `/` の無い名前なら 0、深い所なら、その深さか、深さ + 1。
  // 推し量った数は、後ろの差分（git の形も）にも使うので、どの名前にも当てる
  const strips = new Set(call.strips ?? [1]);
  if (call.strips === undefined && read.some((names) => names.bare)) strips.add(0);
  if (call.strips === undefined && read.some((names) => names.loose.length > 0)) {
    for (const top of tops) {
      const down = relative(top, here);
      if (down === '' || down.startsWith('..') || isAbsolute(down)) continue;
      const depth = down.split(sep).length;
      strips.add(depth);
      strips.add(depth + 1);
    }
  }
  const before = call.directory === '' ? '' : `${call.directory.replace(/\/+$/, '')}/`;
  const add = (name: string, drop: number, bases: readonly string[]): boolean => {
    const rest = dropped(name, drop);
    if (rest === undefined || rest === '') return true;
    const path = tidy(`${before}${rest}`);
    if (path === '') return true;
    out.add(path);
    if (!isAbsolute(path)) for (const base of bases) out.add(join(base, path));
    return out.size <= MAX_NAMES;
  };
  for (const names of read) {
    for (const drop of strips) {
      for (const name of names.tracked) if (!add(name, drop, tops)) return undefined;
      for (const name of names.loose) if (!add(name, drop, [])) return undefined;
      // `rename`・`copy` の行は、1 つ少なく落とす
      for (const name of names.moved) if (!add(name, Math.max(drop - 1, 0), tops)) return undefined;
    }
  }
  return [...out];
}

/**
 * `git apply` が当てるときに読むパッチの、絶対の道（当てない形・読めない形は空）。同じ命令の中で、前に書き換えられたパッチは、
 * 読んだ中身と当たる中身が違うので、呼ぶ側が、これで見分ける（帳簿の B-087）。
 */
export function applyReads(rest: readonly string[], cwd: string | undefined): string[] {
  const call = readCall(rest);
  if (!call || !call.applies || cwd === undefined) return [];
  return call.files.map((file) => (isAbsolute(file) ? file : join(cwd, file)));
}
