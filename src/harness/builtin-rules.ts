/**
 * 組み込み規則。
 *
 * それぞれ「モデルがやりがちな誤った選択」に対応している。
 * プロンプトで禁じるのではなく、実行の手前で止める。
 */
import { isWriteTool, isExternalTool, mayWriteFiles, plannedContent } from '../agent/tools/write-kind.ts';
import { lstat, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { relative, isAbsolute, dirname, join, resolve, sep } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { minimatch } from './glob.ts';
import { safeResolve, canonicalRel, landing, outsideRel } from '../agent/tools/paths.ts';
import { HOME_WORD, SH_KEYWORDS, isDynamic, readShell, spelled, withHome, type ShellKind } from './shell-words.ts';
import { isAbsent, readRegularText } from './put-back.ts';
import { fingerprint, lastPrint, isFailedWrite, wroteNothing } from './seen.ts';
import { isTestFile, countCases, countSkips, countFocus, countNewSkipped } from '../agent/test-patterns.ts';
import { type Rule, type RuleContext, allow, deny, ok, argString, hasArg } from './rules.ts';
import type { ToolCall } from '../providers/contract.ts';

/**
 * 作業ディレクトリの外へ出さない。
 * ツール側にも同じ検査があるが、規則としても持つ。
 * ツールを増やすたびに検査を書き直すのは漏れの元なので、境界で一括して見る。
 */
export const workspaceBoundary: Rule = {
  name: 'workspace-boundary',
  description: '作業ディレクトリの外を読み書きさせない',
  async pre(call, ctx) {
    // 命令を通した書き込みも見る。引数の `path` しか見ていなかったので、`echo x > ../out.txt` が外へ書けた（帳簿の B-033）
    if (call.name === 'run_command') {
      const target = await outsideWriteTarget(argString(call, 'command') ?? '', ctx.root);
      return target === undefined ? allow
        : deny(`作業ディレクトリの外です: ${target}。命令を通しても、外には書き込めません。この範囲でのみ作業してください。`);
    }
    const path = argString(call, 'path');
    if (!path) return allow;
    if (safeResolve(ctx.root, path)) return allow;
    return deny(`作業ディレクトリの外です: ${path}。この範囲でのみ作業してください。`);
  },
};

/** 書いても何も残らない行き先（捨てる先と、標準の出力）。作業場の外の道の形をしているが、外への書き込みではない。 */
const SINK = /^(\/dev\/(null|stdout|stderr|tty|fd\/\d+)|nul|\$null)$/i;

/** 命令の前に付いて、続く命令を走らせるもの。値は、次の語を値に取る選択肢と、フォルダを移る選択肢。 */
const PREFIXES: Record<string, { values?: string[]; dir?: string[] }> = {
  sudo: { values: ['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '-r', '-t', '-T', '-U'], dir: ['-D', '--chdir'] },
  doas: { values: ['-u', '-C'] },
  env: { values: ['-u', '--unset'], dir: ['-C', '--chdir'] },
  command: {}, builtin: {}, nohup: {},
  exec: { values: ['-a'] },
  time: { values: ['-f', '--format', '-o', '--output'] },
  nice: { values: ['-n', '--adjustment'] },
  timeout: { values: ['-s', '--signal', '-k', '--kill-after'] },
  stdbuf: { values: ['-i', '--input', '-o', '--output', '-e', '--error'] },
};

/** 語の並びから、前に付くもの（`NAME=値`・`sudo -u x`・`timeout 10`、sh の予約語）を飛ばして、命令の名前からの並びにする。 */
function unwrap(words: readonly string[], shell: ShellKind): { words: string[]; dirs: string[] } {
  const dirs: string[] = [];
  let i = 0;
  for (;;) {
    while (i < words.length && (/^[A-Za-z_]\w*\+?=/.test(words[i]!) || (shell === 'sh' && SH_KEYWORDS.has(words[i]!)))) i += 1;
    const head = (words[i] ?? '').replace(/^.*\//, '');
    const prefix = Object.hasOwn(PREFIXES, head) ? PREFIXES[head]! : undefined;
    if (!prefix) return { words: words.slice(i), dirs };
    i += 1;
    while (i < words.length && words[i]!.startsWith('-')) {
      const w = words[i]!;
      if (w === '--') { i += 1; break; }
      if (prefix.dir?.includes(w)) dirs.push(words[i + 1] ?? '');
      else if (w.startsWith('--chdir=')) dirs.push(w.slice(8));
      i += prefix.values?.includes(w) || prefix.dir?.includes(w) ? 2 : 1;
    }
    // `timeout` の秒数
    if (head === 'timeout' && /^\d*\.?\d+[smhd]?$/.test(words[i] ?? '')) i += 1;
  }
}

/** cmd の命令。旗は `/q`・`/a:h` の形で、名前にくっ付けても書ける（`del/q x`・`cd..`）。 */
const CMD_GLUED = /^(cd|chdir|copy|xcopy|move|del|erase|md|mkdir|rd|rmdir)([\\/.].*)$/i;
const CMD_FLAG = /^(\/-?[a-z?](:[^/\s]*)?)+$/i;
const CMD_ONLY = new Set(['copy', 'xcopy', 'move', 'del', 'erase', 'md', 'rd']);

/**
 * 命令が書き込む先のうち、作業場の外を指す最初の道。無ければ undefined。
 *
 * 命令は、いま動いている OS の殻の読み方で読む（`shell`）。sh の命令を cmd の読み方でも読むと、止めてはいけない形を止める。
 * `cd` で移った先を追い、道は、リンクを辿って実際に書かれる場所で見る。走るときに中身が決まる道（変数）は、綴りのまま見る。
 */
export async function outsideWriteTarget(
  command: string, root: string, shell: ShellKind = process.platform === 'win32' ? 'cmd' : 'sh',
): Promise<string | undefined> {
  const home = homedir();
  const realRoot = await landing(root, root, true) ?? root;
  /** 語を、この機械の道にする。cmd の読み方では `\\` が区切りで、ドライブの付いた道は（Windows でない機械でも）絶対の道。 */
  const pathOf = (word: string): string => {
    const p = withHome(word, home);
    if (shell !== 'cmd') return p;
    const slashed = p.replace(/\\/g, '/');
    return sep === '/' && /^[A-Za-z]:/.test(slashed) ? `/${slashed}` : slashed;
  };
  /** 移った先。行き先を読めない（`cd -`・変数）なら undefined で、そのあとの相対の道は、作業場から見る。 */
  const moved = (from: string | undefined, word: string): string | undefined => {
    if (word === '-' || isDynamic(word)) return undefined;
    const to = pathOf(word);
    return isAbsolute(to) ? resolve(to) : from === undefined ? undefined : resolve(from, to);
  };
  const escapes = async (w: WriteTarget, cwd: string | undefined): Promise<boolean> => {
    if (w.path === UNKNOWN_WRITE || SINK.test(spelled(w.path))) return false;
    const base = (w.from ?? []).reduce(moved, cwd) ?? root;
    const path = pathOf(w.path);
    // 別の機械の道（`\\server\…`）は、辿ると相手につなぎに行くので、綴りだけで決める
    if (shell === 'cmd' && path.startsWith('//') && !/^[\\/]{2}/.test(root)) return true;
    const at = await landing(base, path, w.kind !== 'name');
    if (at === undefined) return true;
    const rel = relative(realRoot, at);
    // `...` を外と読むのは、末尾の点を落とす Windows だけ（sh では、ただの名前）
    if (!(shell === 'cmd' ? outsideRel(rel) : isAbsolute(rel) || rel.split(sep)[0] === '..')) return false;
    // 「その中へ置く」形は、在るフォルダのときだけ（ファイルやまだ無い名前なら、その名前そのものになる）
    return w.kind !== 'into' || stat(at).then((s) => s.isDirectory(), () => false);
  };

  interface Place {
    cwd: string | undefined;
    /** `&` で裏へ回した並びの始まりの場所（裏で移っても、表の場所は変わらない）。 */
    start: string | undefined;
    /** 無いフォルダへの `cd` は失敗するので、`&&` の並びが終わったら戻る場所。 */
    failed?: { cwd: string | undefined };
    stack: Array<string | undefined>;
  }
  let here: Place = { cwd: root, start: root, stack: [] };
  const outer: Array<typeof here> = [];
  let piped = false;
  /** ここまでに、cd のほかの命令が在ったか（在れば、無いフォルダもその命令が作るかもしれない）。 */
  let ran = false;
  for (const item of readShell(command, shell)) {
    if (item === '(') { outer.push(here); here = { cwd: here.cwd, start: here.cwd, stack: [...here.stack] }; continue; }
    if (item === ')') { here = outer.pop() ?? here; continue; }
    for (const path of item.writes) if (await escapes({ path, kind: 'content' }, here.cwd)) return spelled(path);
    const { words, dirs } = unwrap(item.words, shell);
    let head = words[0] ?? '';
    let args = words.slice(1);
    if (shell === 'cmd') {
      head = head.replace(/^@/, '');
      const glued = CMD_GLUED.exec(head);
      if (glued) { head = glued[1]!; args.unshift(glued[2]!); }
    }
    head = head.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
    if (shell === 'cmd' || CMD_ONLY.has(head)) args = args.filter((w) => !CMD_FLAG.test(w));

    // パイプの中の移動は、その命令の中だけのもの
    const alone = !piped && item.end !== '|';
    piped = item.end === '|';
    if (['cd', 'chdir', 'pushd', 'popd'].includes(head)) {
      const to = args.filter((w) => !/^-(-|[LPe@]+)$/.test(w));
      const was = here.cwd;
      let cwd: string | undefined;
      if (head === 'popd') cwd = here.stack.pop();
      // 引数の無い cd は、sh では利用者のフォルダへ移り、cmd では今の場所を出すだけ
      else if (to.length === 0) cwd = head === 'pushd' ? undefined : shell === 'cmd' ? was : home;
      else cwd = moved(was, shell === 'cmd' ? to.join(' ') : to[0]!);
      if (alone) {
        if (head === 'pushd') here.stack.push(was);
        here.cwd = cwd;
        const there = cwd === undefined || ran || await stat(cwd).then((s) => s.isDirectory(), () => false);
        if (!there) here.failed ??= { cwd: was };
      }
    } else {
      ran ||= head !== '';
      for (const w of writesOf([head, ...args], here.cwd ?? root)) {
        if (w.only === 'protected') continue;
        if (await escapes({ ...w, from: [...dirs, ...(w.from ?? [])] }, here.cwd)) return spelled(w.path);
      }
    }
    if (here.failed && !['&&', '|', ''].includes(item.end)) {
      here.cwd = here.failed.cwd;
      here.failed = undefined;
    }
    if (item.end === '&') here.cwd = here.start;
    else if (item.end === ';' || item.end === '\n') here.start = here.cwd;
  }
  return undefined;
}

/**
 * 守る道に当たるか。当たった型を返す（当たらなければ undefined）。綴りだけでなく、書いたときに当たる実体でも照らす
 * （Windows の `ENV~1` は `.env`、`g -> .git` の `g/config` は `.git/config`）。Windows は名前の末尾の点・空白と ADS を落としてから照らす。
 * AI の書き込み（下の規則）と画面の手書きで同じものを使う（画面の手書きが守りを通っていなかった）。
 */
export async function matchProtected(
  root: string, path: string, patterns: readonly string[], opts: { nocase?: boolean; windows?: boolean } = {},
): Promise<string | undefined> {
  const name = opts.windows ? windowsName : (p: string): string => p;
  const rel = normalize(root, path);
  const real = await canonicalRel(root, path);
  return patterns.find((p) => minimatch(name(rel), p, opts) || (real !== undefined && minimatch(name(real), p, opts)));
}

/**
 * 触ってはいけないファイルを守る。
 * 「.env を読んで直す」のような、善意で始まる事故を止める。
 */
/**
 * 書いた人の意図する形に揃える。照らす道は作業場からの相対で、頭にも末尾にも `/` が付かないので、`secrets/`（フォルダのつもり）や
 * `/config/**`（作業場の根のつもり）は何にも当たらず、黙って何も守っていなかった。頭の `/`・`./` は外し、末尾の `/` は中身全部（`/**`）にする
 */
export function protectedPattern(pattern: string): string {
  let p = pattern.trim().split('\\').join('/');
  while (p.startsWith('./')) p = p.slice(2);
  while (p.startsWith('/')) p = p.slice(1);
  if (p.endsWith('/')) p = `${p}**`;
  return p;
}

export function protectedPaths(given: string[], opts: { nocase?: boolean; windows?: boolean } = {}): Rule {
  const patterns = given.map(protectedPattern).filter((p) => p.length > 0);
  // Windows は名前の末尾の点・空白を落とし、`:` から後ろを流れ（ADS）の名前として読む。`.env `・`id.pem.`・`.env::$DATA` は
  // `.env` や `id.pem` に書かれるのに、綴りのまま照らしていたので当たらなかった。照らす前に、Windows が読む名前に揃える
  const name = opts.windows ? windowsName : (p: string): string => p;
  return {
    name: 'protected-paths',
    description: `保護対象への書き込みを禁じる: ${patterns.join(', ')}`,
    async pre(call, ctx) {
      // 外から来たツールも見る。何をするか分からないものを「書かない側」に
      // 置くと、ここが丸ごと素通りする（`mayWriteFiles`）。
      // 命令を通した書き込み（`echo x > .env`・`cp x .git/hooks/pre-commit`・`sed -i … .env`）も、書き込み先を取り出して照らす。
      // 書くツールの名前しか見ていなかったので、命令を通せば守っているファイルを書き換えられた（hooks に置いたものは次の git で走る）
      if (call.name === 'run_command') {
        const command = argString(call, 'command') ?? '';
        for (const target of commandWriteTargets(command, ctx.root)) {
          // どのファイルを書き換えるか読めない形（`git stash pop`・中身を読めないパッチの `git apply`）は、確かめられないので断る側に倒す
          if (target === UNKNOWN_WRITE) {
            if (patterns.length === 0) continue;
            return deny('git stash の書き換え（pop・apply・drop など）や中身を読めない git apply は、守っているファイルに触れないかを確かめられません。'
              + '`git stash show --name-only` で中身を見て `git checkout stash@{0} -- <道>` で一つずつ戻すか、パッチをファイルにして `git apply <ファイル>` で当ててください。');
          }
          const hit = await matchProtected(ctx.root, target, patterns, opts);
          if (hit) return deny(`${normalize(ctx.root, target)} は保護されています（${hit}）。命令を通しても書き換えられません。`);
        }
        return allow;
      }
      if (!mayWriteFiles(call.name)) return allow;

      /*
       * **どの引数を見るかは、相手によって変わる。**
       *
       * この場所のツールは `path` で受けると決めてある。外から来たツールの
       * 引数の名前は相手が決めるので、`file` にも `target` にもなるし、
       * 入れ子にも入る。`path` だけを見ていると、名前を変えるだけで通る。
       */
      const collected = isExternalTool(call.name) ? collectStrings(call.args) : undefined;
      // 上限まで集めても見切れないなら、断る側に倒す（残りを見ずに通していたので、無関係な値を 200 個並べた後ろの `.env` が通った）
      if (collected?.truncated) {
        return deny('外のツールへの引数が多すぎる（または深すぎる）ので、守っているファイルに触れないかを確かめられません。引数を分けて呼んでください。');
      }
      const named = collected
        ? collected.out
        : [argString(call, 'path')].filter((p): p is string => p !== undefined);

      for (const path of named) {
        const rel = normalize(ctx.root, path);
        /*
         * 外のツールの値のうち、空白を含む文は、親のフォルダが在る道のときだけ道として見る。既定の守りは `**\/` でどの階層にも当たるので、
         * 「please check packages/api/.env」のような文（最初の区切りが「please check packages」）まで保護された道として止め、
         * issue やコメントに `.env` の話を書けなくしていた。空白を含む本当の道（`My Docs/.env`）は、親のフォルダが在るので今までどおり見る
         */
        // 作業場の外の絶対の道は、そのまま親を見る（作業場の根に繋いでいたので、いつも「無い」になり、空白を含む絶対の道を素通しした）
        if (isExternalTool(call.name) && /\s/.test(path) && !existsSync(isAbsolute(rel) ? dirname(rel) : dirname(join(ctx.root, rel)))) continue;
        // 大小を区別しない機械では `.ENV` も `.env`。区別すると守りをすり抜ける。
        // 綴りだけでなく、書いたときに当たる実体でも照らす（Windows の `ENV~1` は `.env`、`g -> .git` の `g/config` は `.git/config`）
        const hit = await matchProtected(ctx.root, path, patterns, opts);
        if (hit) {
          return deny(isExternalTool(call.name)
            ? `${rel} は保護されています（${hit}）。外のツールには渡せません。`
            : `${rel} は保護されています（${hit}）。このファイルは変更できません。`);
        }
      }
      return allow;
    },
  };
}

/** Windows が実際に作る名前に揃える（各名前の `:` から後ろと、末尾の点・空白を落とす。ドライブの `C:` と `.`・`..` はそのまま）。 */
export function windowsName(path: string): string {
  // `\` 区切りも名前の区切りとして見る（外のツールに渡した `D:\keys\id.pem` を一つの名前と読んで `:` から後ろを落とし、守りを外していた）
  return path.replace(/\\/g, '/').split('/').map((seg, i) => {
    if (i === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
    const bare = seg.includes(':') ? seg.slice(0, seg.indexOf(':')) : seg;
    return bare === '.' || bare === '..' ? bare : bare.replace(/[. ]+$/, '');
  }).join('/');
}

/**
 * 引数の中の文字列を、入れ子まで全部集める。
 *
 * 外から来たツールの引数の形は、相手の schema のまま。こちらでは決められない
 * ので、**名前ではなく値の側を見る。**丸ごと一致で照合するので、文の中に
 * `.env` と混ざっているだけでは当たらない（`test/mcp-protected.test.ts`）。
 *
 * 深さと数に上限を置く。上限が無いと、大きな引数一つで規則の側が止まる。
 */
/** 外のツールの引数を見る深さと数の上限（Notion のブロックや 50 ファイルの push でも収まる大きさ）。 */
const MAX_ARG_DEPTH = 16;
const MAX_ARG_STRINGS = 2000;

function collectStrings(args: unknown): { out: string[]; truncated: boolean } {
  const out: string[] = [];
  let truncated = false;
  const walk = (v: unknown, depth: number): void => {
    if (truncated) return;
    // 上限に当たって見切れるのは、文字やその入れ物が残っているときだけ（数や null の深い所は見なくてよい）
    if (typeof v !== 'string' && (typeof v !== 'object' || v === null)) return;
    if (depth > MAX_ARG_DEPTH || out.length >= MAX_ARG_STRINGS) { truncated = true; return; }
    if (typeof v === 'string') { out.push(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      // 道を名前に置く形（`{"files":{".env":"…"}}`）も見る。ただし道の形をした名前だけ（`credentials` のような普通の項目名で止めない）
      if (/[\\/]|^\./.test(k)) {
        if (out.length >= MAX_ARG_STRINGS) { truncated = true; return; }
        out.push(k);
      }
      walk(x, depth + 1);
    }
  };
  walk(args, 0);
  return { out, truncated };
}

/** テストの数を確かめられなかった理由の文。待っても直らないもの（大きすぎる・普通のファイルでない）に「待って」と言わない。 */
function unreadableTest(path: string, e: NodeJS.ErrnoException): string {
  if (e.code === 'EFBIG' || e.code === 'ENOTFILE') {
    return `${path} は${e.code === 'EFBIG' ? '大きすぎて' : '普通のファイルではないので'}、テストが減らないかを確かめられません。書き換えは利用者に依頼してください。`;
  }
  return `${path} を読めないので、テストが減らないかを確かめられません（${e.code ?? e.message}）。少し待ってからやり直してください。`;
}

/**
 * テストの削除・skip を書き込みの時点で止める。
 *
 * 検証ループの後段でも検出しているが、そこでは既に書かれた後になる。
 * 「通すためにテストを消す」は書かせる前に止める方が確実。
 */
export const testProtection: Rule = {
  name: 'test-protection',
  description: 'テストの削除・skip 化を書き込み前に止める',
  async pre(call, ctx) {
    if (!isWriteTool(call.name)) return allow;
    const path = argString(call, 'path');
    if (!path) return allow;
    // 綴りが試験に見えなくても、当たる実体が試験なら守る（Windows の 8.3 の名前 `FOOTES~1.TS` は `foo.test.ts`）
    if (!isTestFile(path)) {
      const real = await canonicalRel(ctx.root, path);
      if (real === undefined || !isTestFile(real)) return allow;
    }
    // **当ててから見る。**edit_file は引数に「後の姿」が入っていない。
    // 引数だけ見ていると、部分置換でテストを消すのを素通りさせる。
    const content = await plannedContent(call.name, call.args, ctx.root).catch((e: unknown) => e as Error);
    // 読めなくて当てられないのを「後の姿が分からない」と読んで通さない
    if (content instanceof Error) {
      return deny(unreadableTest(path, content as NodeJS.ErrnoException));
    }
    if (content === undefined) return allow;

    const abs = safeResolve(ctx.root, path);
    if (!abs) return allow; // 範囲外は別の規則が止める

    let before: string;
    try {
      before = await readRegularText(abs);
    } catch (e) {
      if (isAbsent(e)) return allow; // 新規作成は歓迎
      // 読めないのを「新しいファイル」と読まない。書く時点で掴みが外れていると、テストを減らす書き込みが通る
      return deny(unreadableTest(path, e as NodeJS.ErrnoException));
    }

    const was = countCases(before);
    const now = countCases(content);
    if (now < was) {
      return deny(
        `${path} のテストが ${was} 件から ${now} 件に減っています。` +
        'テストを消して通すことはできません。実装側を直してください。',
      );
    }
    // skip・todo の形で新しく足したテストの分までは許す（`test.todo('…')` を足すのは、今あるテストを無効にしない）。
    // テストが増えた数で差し引くと、1 件足して今ある 1 件を skip にしたのを通す（B-006）
    const skipsAdded = countSkips(content) - countSkips(before) - Math.min(now - was, countNewSkipped(before, content));
    if (skipsAdded > 0) {
      return deny(
        `${path} に skip が ${skipsAdded} 件増えています。` +
        'テストを無効化して通すことはできません。実装側を直してください。',
      );
    }
    const focusAdded = countFocus(content) - countFocus(before);
    if (focusAdded > 0) {
      return deny(
        `${path} に only（絞り込み）が ${focusAdded} 件増えています。他のテストが走らなくなります。` +
        '絞り込みを外して、実装側を直してください。',
      );
    }
    return allow;
  },
};

/**
 * 一度の作業で触れるファイル数を制限する。
 *
 * 依頼の範囲を超えて広く書き換え始めたら、それは理解できていない兆候。
 * 止めて、分割させる方が結果的に速い。
 */
export function blastRadius(maxFiles: number): Rule {
  return {
    name: 'blast-radius',
    description: `1つの依頼で書き換えるファイルを ${maxFiles} 件までに制限する`,
    pre(call, ctx) {
      if (!isWriteTool(call.name)) return allow;
      const path = argString(call, 'path');
      if (!path) return allow;

      // 道は揃えて数える（`./a.ts` と `a.ts` を二件と数えない）
      // 依頼全体で数える（段取りで並べた担当の分も。担当ごとに数えると、担当の数だけ上限が増える）
      const written = new Set(
        (ctx.taskHistory ?? ctx.history)
          // 何も書かずに終わったもの（断られた・失敗した）は、書き換えた件数に数えない
          .filter((c) => isWriteTool(c.name) && !wroteNothing(c))
          .map((c) => argString(c, 'path'))
          .filter((p): p is string => !!p)
          .map((p) => normalize(ctx.root, p)),
      );
      if (written.has(normalize(ctx.root, path)) || written.size < maxFiles) return allow;

      return deny(
        `1つの依頼で書き換えられるのは ${maxFiles} 件までです（既に ${[...written].join(', ')}）。` +
        'ここまでの変更を報告して終え、続きは次の依頼として分けてください。',
      );
    },
  };
}

/**
 * 読まずに書くのを止める。
 *
 * 既存ファイルを read_file せずに全文で上書きすると、知らない内容を消す。
 * write_file は全文渡しなので、これは実際に起きる。
 *
 * **見ていたのは「そのファイルを読んだか」ではなかった。**
 * `search_text` を一度でも呼んでいれば通していた——探した言葉も、
 * 当たったファイルも見ずに。`search_text` の結果に**そのファイルが
 * 一件も出ていなくても通る**ので、無関係な検索一回で全文上書きが素通りする。
 * 守っているつもりで、守っていない形。名指しで読んだことだけを見る。
 *
 * `read_file` に `offset` / `limit` が付いたので、**一部だけ読んだ**ことも
 * 起きる。全文を置き換える `write_file` では、それは読んだことにしない
 * （読んでいない行を消すのが、この規則が止めたいこと）。`edit_file` は
 * 当てた所だけを替えるので、一部だけ読んでいれば足りる。
 *
 * **残っているところ。**規則には呼び出しだけが渡り、結果は渡らない。だから
 * `offset` を渡していない読みが、コンテキストウィンドウで切られていたかは
 * ここでは分からない。切られた分を消す形は、まだ止められない。
 */
export const readBeforeWrite: Rule = {
  name: 'read-before-write',
  description: '既存ファイルを読まずに上書きさせない',
  async pre(call, ctx) {
    if (!isWriteTool(call.name)) return allow;
    const path = argString(call, 'path');
    if (!path) return allow;

    const abs = safeResolve(ctx.root, path);
    if (!abs) return allow;
    // 新規作成は読みようがない。**見られないのを「無い」と読まない。**読むと、在るファイルを読まずに全文で上書きさせる
    const seen = await lstat(abs).then(() => 'there' as const, (e: unknown) => (isAbsent(e) ? 'absent' as const : e as Error));
    if (seen === 'absent') return allow;
    if (seen instanceof Error) {
      return deny(`${path} を見られないので、読んだかを確かめられません（${(seen as NodeJS.ErrnoException).code ?? seen.message}）。少し待ってからやり直してください。`);
    }

    /** 一部だけを読んだ呼び出しか。 */
    const partial = (c: ToolCall): boolean => hasArg(c, 'offset') || hasArg(c, 'limit');
    const wholeNeeded = call.name === 'write_file';
    // 前に書いたことも「見た」に数える。ただし全文を置き換えるときは、前に全文を書いた（write_file）ときだけ。edit_file は当てた所しか
    // 知らない（失敗して何も書いていないこともある）。数えていたので、一部だけ読んで edit_file を一度（失敗でも）挟むと、全文の
    // write_file が通り、読んでいない行を消していた
    // 道は揃えて比べる（`a.ts` を読んで `./a.ts` に書くのを、読んでいないと取り違えない）
    const target = normalize(ctx.root, path);
    const same = (c: ToolCall): boolean => {
      const p = argString(c, 'path');
      return p !== undefined && normalize(ctx.root, p) === target;
    };
    const sawIt = ctx.history.some((c) =>
      (c.name === 'read_file' && same(c)
        && !(wholeNeeded && partial(c)))
      || (isWriteTool(c.name) && !wroteNothing(c) && same(c) && (!wholeNeeded || c.name === 'write_file')));
    if (sawIt) {
      if (!wholeNeeded) return allow; // edit_file は当てる所が見つからなければ失敗するので、古い中身で消すことは無い
      // 最後に読んだ・書いたときから中身が替わっていれば、読み直させる（別の担当や run_command の変更を、古い中身で消さない）
      const was = lastPrint(ctx.history, ctx.root, path);
      // 見た中身の指紋が無い（読んでいる間に替わった・大きすぎて指紋を取れなかった）。見た中身が分からないので、読み直させる
      if (was === undefined) {
        return deny(`${path} を読んだときの中身を確かめられません（読んでいる間に替わった可能性があります）。read_file で読み直してから書いてください。`);
      }
      const now = await fingerprint(ctx.root, path);
      if (now === was) return allow;
      if (now === undefined) {
        return deny(`${path} を読めないので、読んだ後で替わっていないかを確かめられません。少し待ってからやり直してください。`);
      }
      return deny(
        `${path} は、最後に読んだ後で中身が替わっています（別の担当や run_command が替えた可能性があります）。` +
        'このまま全文を書くと、その変更が消えます。read_file で読み直してから書いてください。',
      );
    }

    const partly = ctx.history.some((c) =>
      c.name === 'read_file' && same(c) && partial(c));
    if (partly) {
      return deny(
        `${path} は一部しか読んでいません。write_file は全文を置き換えるため、` +
        '読んでいない行が消えます。offset を外して読み直すか、edit_file で直してください。',
      );
    }
    return deny(
      `${path} をまだ読んでいません。write_file は全文を置き換えるため、` +
      '先に read_file で現在の内容を確認してください。',
    );
  },
};

/** 引数の中身を一つの文字列にする（同じ呼び出しかを見るため）。文字列にできないものは、その都度違うものとして扱う。 */
let unsignable = 0;
function signArgs(args: unknown): string {
  // キーの順は揃える（同じ中身をキーの順だけ変えて出し直すと、別の呼び出しとして通ってしまう）
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
      : v;
  try { return JSON.stringify(sorted(args ?? null)); } catch { return `unsignable:${++unsignable}`; }
}

/**
 * 同じ書き込みの繰り返しを止める。
 * 直したつもりで同じ内容を書き続けるのは、行き詰まりの典型。
 */
export const noRepeatedWrites: Rule = {
  name: 'no-repeated-writes',
  description: '同一内容の書き込みの繰り返しを止める',
  pre(call, ctx) {
    if (!isWriteTool(call.name)) return allow;
    // 同じ呼び出しかどうかは、**渡された引数そのもの**で見る。
    // ここで当て直すと、当てるたびに中身が変わる（一度目で書き換わるので、
    // 二度目は「見つからない」になる）。繰り返しを見るには引数の方が正しい。
    // **引数の全部で見る。**名前を挙げた一部（path・content・find・replace）で見ていたので、まとめて直す `edits` だけの
    // edit_file は、中身が違っても二度目から「同じ内容」として止めていた（ツールの説明が勧める、いちばん普通の使い方）
    const sign = (c: ToolCall) => `${c.name}::${signArgs(c.args)}`;
    const signature = sign(call);
    // 失敗した書き込み（何も書いていない）は数えない。「待っている間に変わりました。読み直してもう一度書いて」や EBUSY の後の
    // 出し直しは、同じ引数になるのが普通で、それを止めていた
    const repeats = ctx.history.filter((c) =>
      isWriteTool(c.name) && !isFailedWrite(c) && sign(c) === signature).length;
    return repeats >= 1
      ? deny('同じ内容を再度書こうとしています。別の方法を検討するか、行き詰まりを報告してください。')
      : allow;
  },
};

/**
 * 呼び出しが走らせる命令。run_command の `command` と、外のツール（MCP）の命令を走らせる口（Desktop Commander の
 * `start_process` など）の引数の一段目の `command`・`cmd`・`script`。外のツールに当てていなかったので、
 * `{"command":"git push --force"}` や `pkill -f node` を規則に掛けずに通した。一段目の鍵の名前で絞る
 * （issue の本文などに命令の話を書いただけで止めない）。どちらでもなければ undefined
 */
export function commandOf(call: ToolCall): string | undefined {
  if (call.name === 'run_command') return argString(call, 'command') ?? '';
  if (!isExternalTool(call.name) || call.args === null || typeof call.args !== 'object' || Array.isArray(call.args)) return undefined;
  const args = call.args as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'script']) {
    const v = args[key];
    if (typeof v === 'string' && v.trim() !== '') return v;
    // 命令を語の並びで渡す口（`{"command":["git","push"]}`）も、つないだ形で見る
    if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) return v.join(' ');
  }
  return undefined;
}

/**
 * 危険なコマンドを止める。許可リストはツール側にあるが、
 * 「許可されたコマンドの危険な使い方」はここで見る。
 */
export const dangerousCommands: Rule = {
  name: 'dangerous-commands',
  description: '破壊的・不可逆なコマンドを止める',
  pre(call) {
    const command = commandOf(call);
    if (command === undefined) return allow;
    const patterns: Array<[RegExp, string]> = [
      [/\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s+\.)/i, 'git の破壊的操作'],
      // 旗のどの塊に r があっても（`rm -f -r`・`rm -v -R x` も）。最初の塊だけを見ていたので、旗を分けるとすり抜けた
      [/\brm\b[^|;&\n]*\s-[a-z]*r/i, '再帰削除'],
      [/\brm\b[^|;&\n]*\s--recursive\b/i, '再帰削除'],
      [/\bfind\b[^|;&\n]*\s-(delete\b|exec(dir)?\s+rm\b)/i, '再帰削除'],
      // npm だけでなく、ロックファイルから選ばれうる yarn・pnpm・bun の公開も
      [/\b(npm|yarn|pnpm|bun)\s+publish\b/i, '公開'],
      [/>\s*\/dev\/(sd|nvme)/i, 'デバイスへの書き込み'],
      [/\bdd\b[^|;&\n]*\bof=\/dev\/(sd|nvme|hd|disk|mmcblk)/i, 'デバイスへの書き込み'],
      [/\bchmod\s+-R\s+777/i, '権限の全開放'],
      [/\b(curl|wget)[^|]*\|\s*(sudo\s+)?(ba|z|da|k|fi)?sh\b/i, 'ダウンロードしたスクリプトの実行'],
      // 管を通さずに走らせる形（`bash <(curl …)`・`sh -c "$(curl …)"`）
      [/\b(ba|z|da|k)?sh\s+(-c\s+)?["']?(<\(|\$\(|`)\s*(curl|wget)\b/i, 'ダウンロードしたスクリプトの実行'],
      // ここから Windows。この場所の利用者は Windows で使う。Unix の形だけ
      // 見ていると、同じことを cmd と PowerShell で素通りさせる。
      // `/s` は引数のどこにあってもよい（`rd /q /s C:\x`・`rmdir C:\x /s /q` が通っていた）
      [/\b(rmdir|rd)\b[^|&;\n]*\s(\/s|-r(ecurse)?)\b/i, '再帰削除'],
      [/\bdel\s+(\/[a-z]\s+)*\/s\b/i, '再帰削除'],
      // PowerShell は引数名を頭だけに縮めて書け（`-r`・`-rec`）、Remove-Item には別名（`ri`・`del`・`erase`）がある。`-Recurse` の全部の綴りだけを見ていた
      [/\b(Remove-Item|ri|del|erase)\b[^|;\n]*\s-r(e(c(u(r(s(e)?)?)?)?)?)?\b/i, '再帰削除'],
      [/\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|]*\|\s*(iex|Invoke-Expression)/i, 'ダウンロードしたスクリプトの実行'],
      // 文字列をそのまま命令として走らせる形（`iex (irm …)`・`Invoke-Expression (New-Object Net.WebClient).DownloadString(…)`）。管を通る形しか見ていなかった
      [/\b(iex|Invoke-Expression)\b/i, '文字列を命令として実行'],
      // 中身を符号化して隠した命令（`-EncodedCommand`・縮めた `-enc`・`-e`）。読めないものは通さない（`-ExecutionPolicy` は当たらない）
      [/\b(powershell|pwsh)(\.exe)?\b[^|;\n]*\s-e(nc(o(d(e(d(c(o(m(m(a(n(d)?)?)?)?)?)?)?)?)?)?)?)?\b/i, '中身の読めない命令'],
      [/\bformat\s+[a-z]:/i, 'ドライブの初期化'],
      [/\b(diskpart|reg\s+delete|shutdown)\b/i, '機械そのものへの操作'],
    ];
    // 殻が綴りを組み替える形（cmd の `pu^sh`、sh の `pu''sh`・`pu\sh`・`pu"sh"`）も、組み替えた後の綴りで照らす
    const flat = unshell(command);
    // 語の頭の引用符（`git "p"ush`・`git 'pu'sh`）も組み替えた後は同じ語になる。引用符を全部外した形でも照らす
    const bare = flat.replace(/['"]/g, '');
    for (const [re, label] of patterns) {
      if (re.test(command) || re.test(flat) || re.test(bare)) {
        return deny(`${label}は実行できません: ${command}。必要なら利用者に依頼してください。`);
      }
    }
    const git = gitDanger(command) ?? gitDanger(flat) ?? gitDanger(bare);
    if (git) return deny(`git の破壊的操作（${git}）は実行できません: ${command}。必要なら利用者に依頼してください。`);
    return allow;
  },
};

/** git の全体の選択肢のうち、次の語を値として取るもの（`git -C dir push` の `dir`）。 */
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

/**
 * git の破壊的な操作か。当たればその名前、当たらなければ undefined。
 *
 * 決まった並び（`git clean -f`・`git reset --hard`）を正規表現で見ていたので、並びを変える（`git clean -x -d -f`・`git reset -q --hard`）、
 * 全体の選択肢を挟む（`git -C . push`・`git -c x=y push`）、長い名前にする（`git clean --force`）だけで素通りした。`git clean -x -d -f` は
 * 無視している `.env` まで消し、外で変わった記録（OutsideChanges）にも載らないので「戻す」でも戻らない。
 * 繋いだ命令は一つずつ、語に分けて、全体の選択肢を飛ばしてから、サブコマンドと選択肢を並びに関わらず見る。
 */
/**
 * 殻が組み替えた後の綴りに近づける（照らすためだけ。走らせる命令は変えない）。cmd の `^`、sh の `\` と空の引用符・語の中の引用符を外す。
 */
export function unshell(command: string): string {
  return command
    .replace(/\^(?=.)/g, '')
    .replace(/\\(?=[A-Za-z])/g, '')
    .replace(/''|""/g, '')
    .replace(/(?<=[\w-])(['"])([^'"\s]*)\1/g, '$2');
}

/**
 * 命令が書き込む先の道（照らすためだけ。分からない形は拾わない）。リダイレクト（`>`・`>>`・`>|`・`2>`）の行き先、`tee` の行き先、
 * `cp`・`mv`・`install`・`ln` の行き先（`-t` を含む。フォルダならその中）、`mv`・`rm` の元、`sed -i`・`truncate` の対象、`dd of=` の行き先、
 * PowerShell の `Set-Content`・`Add-Content`・`Out-File` の行き先。変数・`python -c` などの中の書き込みは拾わない。
 */
export function commandWriteTargets(command: string, root?: string): string[] {
  const out: string[] = [];
  const unq = (w: string) => w.replace(/^["']|["']$/g, '');
  // 引用符の中の `>`・`|` は区切りでもリダイレクトでもない（`echo "a > .env"` を書き込みとして止めていた）。`>` の直後の引用符（`> ".env"`）は行き先なので残す
  const masked = unshell(command)
    .replace(/>\|/g, '>') // `>|`（上書きを強いるリダイレクト）。`|` で割って、行き先を見落としていた
    // 引用符の中の別の引用符は、ただの文字（`"it's a -> /b"` の `>` をリダイレクトと読んでいた）
    .replace(/(>\s*)?("[^"]*"|'[^']*')/g, (m, gt: string | undefined, quoted: string) => (gt ? m : quoted.replace(/[>|&;]/g, ' ')));
  for (const part of masked.split(/&&|\|\||;|\n|\|(?!&)/)) {
    // リダイレクトの行き先（`>x`・`> x`・`2>>x`・`&>x`）。`>&2` のような向け先は道ではない
    for (const m of part.matchAll(/\d*>>?\s*(?!&)("[^"]+"|'[^']+'|[^\s;|&<>]+)/g)) out.push(unq(m[1]!));
    const words = part.replace(/\d*>>?\s*(?!&)("[^"]+"|'[^']+'|[^\s;|&<>]+)/g, ' ').trim().split(/\s+/).filter(Boolean).map(unq);
    for (const w of writesOf(words, root)) {
      if (w.only === 'boundary') continue;
      // フォルダへ写す形（`cp x .git/`・`cp -r x .git`）は、その中に書くものとして照らす（`.git/**` はフォルダの名前そのものに当たらない）
      out.push(w.kind === 'into' ? `${w.path.replace(/[\\/]+$/, '')}/_` : w.path);
    }
  }
  return out.filter((t) => t.length > 0);
}

/**
 * 命令が書き込む 1 つの道。`kind` は、何が変わるか。
 *   - `content`: 中身を書く。道がリンクなら、書かれるのは先のファイル
 *   - `name`: 名前を作る・変える・消す。道がリンクなら、変わるのはリンクそのもの
 *   - `into`: 在るフォルダなら、その中へ置く
 * `from` は、道を読む前に移るフォルダ（`git -C`）。`only` は、片方の決まりだけが照らす道（守るファイルの決まりと清掃員が
 * 照らす道は、作業場の外の決まりに合わせて増やさない）。
 */
interface WriteTarget {
  path: string;
  kind: 'content' | 'name' | 'into';
  from?: string[];
  only?: 'protected' | 'boundary';
}

const targets = (kind: WriteTarget['kind'], paths: readonly string[]): WriteTarget[] => paths.map((path) => ({ path, kind }));
/** 二つの決まりで読む道が違う所。同じ選択肢を、片方だけが読める形にする。 */
const split = (forProtected: WriteTarget[], forBoundary: WriteTarget[]): WriteTarget[] => [
  ...forProtected.map((w) => ({ ...w, only: 'protected' as const })), ...forBoundary.map((w) => ({ ...w, only: 'boundary' as const })),
];

/** 選択肢でない語。`takesValue` は、次の語を値に取る選択肢。`--` の後ろは全部。 */
function operands(args: readonly string[], takesValue: readonly string[] = []): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const w = args[i]!;
    if (w === '--') return [...out, ...args.slice(i + 1)];
    if (takesValue.includes(w)) i += 1;
    else if (!w.startsWith('-')) out.push(w);
  }
  return out;
}

/** 選択肢の値（`-o x`・`-ox`・`--output x`・`--output=x`）。 */
function valuesOf(args: readonly string[], short: string, long: string): string[] {
  return args.flatMap((w, i) => {
    if (w === short || w === long) return args[i + 1] === undefined ? [] : [args[i + 1]!];
    if (w.startsWith(`${long}=`)) return [w.slice(long.length + 1)];
    return !w.startsWith('--') && w.startsWith(short) ? [w.slice(short.length)] : [];
  });
}

/**
 * 命令ごとの、書き込む先の読み方。語の並び（名前から）を受け取り、語への分け方は問わない
 * （`commandWriteTargets` と `outsideWriteTarget` が、別の分け方で同じ読み方を使う）。
 */
function writesOf(words: readonly string[], root?: string): WriteTarget[] {
  const head = (words[0] ?? '').toLowerCase().replace(/^.*[\\/]/, '');
  const args = words.slice(1);
  const plain = args.filter((w) => !w.startsWith('-'));
  // git で作業ツリーのファイルを消す・動かす・戻す形（`git rm .env`・`git mv .env x`・`git checkout -- .env`）。`rm`・`mv` だけ見ていたので素通りした
  // `git stash pop`・`git apply x.patch` も書き換える。行き先が道の語に出ないので素通りした（帳簿の B-007）
  if (head === 'git') return gitWriteTargets(args, root);
  if (head === 'tee') return targets('content', plain);
  const copies = ['cp', 'install', 'copy', 'xcopy'].includes(head);
  const moves = ['mv', 'move'].includes(head);
  if (copies || moves || head === 'ln') {
    // `-t X`・`--target-directory=X`（書き込み先が最後の語でない形）
    const given = args.flatMap((w, i) => (w === '-t' ? [args[i + 1] ?? ''] : w.startsWith('--target-directory=') ? [w.slice(19)] : []));
    // 旗をまとめた形（`-rt X`・`-tX`）と、値を次の語に分けた形も
    const all = args.flatMap((w, i) => {
      const m = /^-[A-Za-z]*?t(.*)$/.exec(w);
      if (m || w === '--target-directory') return [m?.[1] || (args[i + 1] ?? '')];
      return w.startsWith('--target-directory=') ? [w.slice(19)] : [];
    });
    // リンクのフォルダを、フォルダとして扱わない旗（`ln -sfn new link` は、リンクそのものを置き換える）
    const whole = args.some((w) => w === '--no-target-directory' || w === '--no-dereference' || /^-[A-Za-z]*T/.test(w) || (head === 'ln' && /^-[A-Za-z]*n/.test(w)));
    const read = (dirs: readonly string[], into: boolean): WriteTarget[] => {
      const to = dirs.length > 0 ? dirs : copies || head === 'ln' ? (plain.length >= 2 ? plain.slice(-1) : []) : plain.slice(-1);
      return [
        // 動かすと元は消える。元の側も書き込み先として照らす（`mv .env y` が通っていた）
        ...(moves ? targets('name', plain.filter((p) => !dirs.includes(p))) : []),
        ...to.flatMap((path): WriteTarget[] => [{ path, kind: copies ? 'content' : 'name' }, ...(into ? targets('into', [path]) : [])]),
      ];
    };
    // `install -d X` は、フォルダを作る
    if (head === 'install' && args.some((w) => w === '--directory' || /^-[A-Za-z]*d/.test(w))) return split(read(given, true), targets('name', plain));
    return split(read(given, true), read(all, !whole));
  }
  if (['rm', 'unlink', 'del', 'erase', 'remove-item', 'ri'].includes(head)) return targets('name', plain);
  if (head === 'sed') {
    // 式は `-e`・`-f` で渡した分（次の語）か、無ければ最初の語。残りがファイル（`-e a -e b x` の二つ目の式をファイルと読んでいた）
    const files = (ws: readonly string[]): WriteTarget[] => targets('content', ws.some((w) => /^(-e|-f|--expression|--file)(=|$)/.test(w))
      ? ws.filter((w, i) => !w.startsWith('-') && !/^(-e|-f|--expression|--file)$/.test(ws[i - 1] ?? ''))
      : ws.filter((w) => !w.startsWith('-')).slice(1));
    return split(
      args.some((w) => /^-i/.test(w) || w === '--in-place') ? files(args) : [],
      // 旗をまとめた形（`-Ei`）も。空の語は、macOS の `sed -i ''` の接尾辞
      args.some((w) => /^-[Enrsuz]*i/.test(w) || w.startsWith('--in-place')) ? files(args.filter((w) => w !== '')) : [],
    );
  }
  if (head === 'truncate') return split(targets('content', plain), targets('content', operands(args, ['-s', '--size', '-r', '--reference'])));
  if (head === 'dd') return targets('content', args.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
  if (['set-content', 'add-content', 'out-file', 'sc', 'ac'].includes(head)) {
    // PowerShell の書き込み。`-Path X`・`-FilePath X`・`-LiteralPath X`、無ければ最初の語
    const named = args.flatMap((w, i) => (/^-(path|filepath|literalpath)$/i.test(w) ? [args[i + 1] ?? ''] : []));
    return targets('content', named.length > 0 ? named : plain.slice(0, 1));
  }
  if (head === 'touch') return split([], targets('content', operands(args, ['-r', '--reference', '-d', '--date', '-t'])));
  if (['mkdir', 'md', 'rmdir', 'rd'].includes(head)) return split([], targets('name', operands(args, ['-m', '--mode'])));
  return [];
}

/** 書き換える先を読めない形を表す値（`git stash pop`・中身を読めないパッチ）。守りはこれを見たら断る。 */
export const UNKNOWN_WRITE = '<書き換える先を確かめられない git の命令>';

/**
 * git が作業ツリーのファイルを書き換える行き先。rm・mv・restore は道の全部、checkout は `--` の後ろ（無ければ全部の語。一つ目はブランチか版か道）。
 * stash は list・show・create・store だけが読むだけで、push は道を付けたときだけ道、ほか（pop・apply・drop・clear・save・branch・道の無い push）は
 * 先を読めないので UNKNOWN_WRITE。apply はパッチの中身から道を読む（`root` が無い・読めないときは UNKNOWN_WRITE）。
 */
/** git の前に付く選択肢のうち、値を次の語で取るもの（git 2.43 の git.c の handle_options）。 */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

function gitWriteTargets(args: readonly string[], root?: string): WriteTarget[] {
  let i = 0;
  const from: string[] = [];
  const boundary: WriteTarget[] = [];
  // 前に付く選択肢（`-C dir`・`-c k=v`・`--git-dir=…`）を飛ばす。値を次の語で取るもの（`--git-dir .git`・`--work-tree .` など）は値も飛ばす（帳簿の B-021）
  while (i < args.length && args[i]!.startsWith('-')) {
    const [name, given] = args[i]!.split(/=(.*)/s) as [string, string | undefined];
    // 別のリポジトリを動かす形。外を指せば、何をする命令でも止める
    if (['-C', '--git-dir', '--work-tree'].includes(name)) {
      const path = given ?? args[i + 1] ?? '';
      boundary.push({ path, kind: 'content', from: [...from] });
      if (name === '-C') from.push(path);
    }
    i += GIT_VALUE_OPTIONS.has(args[i]!) ? 2 : 1;
  }
  const sub = (args[i] ?? '').toLowerCase();
  boundary.push(...gitOutputs(sub, args.slice(i + 1)));
  return [
    ...gitTreeWrites(sub, args.slice(i + 1), root).map((w) => ({ ...w, from })),
    ...split([], boundary.map((w) => ({ ...w, from: w.from ?? from }))),
  ];
}

/** 行き先が命令に書いてある、作業ツリーの外にも書ける形（`git archive -o x`・`git clone a x`・`git config --file x`）。 */
function gitOutputs(sub: string, rest: readonly string[]): WriteTarget[] {
  if (sub === 'archive') return targets('content', valuesOf(rest, '-o', '--output'));
  if (sub === 'format-patch') return targets('content', valuesOf(rest, '-o', '--output-directory'));
  if (sub === 'bundle') return rest[0] === 'create' ? targets('content', operands(rest.slice(1), ['--version']).slice(0, 1)) : [];
  if (sub === 'worktree') return rest[0] === 'add' ? targets('content', operands(rest.slice(1), ['-b', '-B', '--reason']).slice(0, 1)) : [];
  if (sub === 'init' || sub === 'clone') {
    const taken = operands(rest, sub === 'init'
      ? ['-b', '--initial-branch', '--template', '--separate-git-dir', '--object-format', '--ref-format']
      : ['-b', '--branch', '-o', '--origin', '-u', '--upload-pack', '-c', '--config', '-j', '--jobs', '--template', '--separate-git-dir', '--reference',
        '--reference-if-able', '--depth', '--filter', '--shallow-since', '--shallow-exclude', '--server-option', '--bundle-uri', '--ref-format', '--revision']);
    // 行き先の無い形は、今のフォルダに作る
    return targets('content', [taken[sub === 'init' ? 0 : 1] ?? '.', ...valuesOf(rest, '--separate-git-dir', '--separate-git-dir')]);
  }
  if (sub === 'config' && configWrites(rest)) {
    return targets('content', [
      ...valuesOf(rest, '-f', '--file'),
      ...(rest.includes('--global') ? [`${HOME_WORD}/.gitconfig`] : []),
      ...(rest.includes('--system') ? ['/etc/gitconfig'] : []),
    ]);
  }
  return [];
}

/** `git config` が書く形か。読むだけの形（`--get`・`--list`・`get`・`list`・値の無い鍵だけ）は書かない。 */
function configWrites(rest: readonly string[]): boolean {
  if (rest.some((w) => /^(--get.*|--list|-l)$/.test(w))) return false;
  if (rest.some((w) => /^(--add|--replace-all|--unset|--unset-all|--rename-section|--remove-section|--edit|-e)$/.test(w))) return true;
  const plain = operands(rest, ['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url']);
  if (['get', 'list'].includes(plain[0] ?? '')) return false;
  return plain.length >= 2 || plain[0] === 'edit';
}

/** 作業ツリーのファイルの書き換えと、`--output`。 */
function gitTreeWrites(sub: string, rest: readonly string[], root?: string): WriteTarget[] {
  const plain = rest.filter((w, j) => !w.startsWith('-') && !['-s', '--source'].includes(rest[j - 1] ?? ''));
  // `git diff --output=.env`・`git log -p --output .env` は、出力をその道へ書く（どのサブコマンドでも書き込み。帳簿の B-012）
  const output = rest.flatMap((w, j) => (w.startsWith('--output=') ? [w.slice(9)] : w === '--output' ? [rest[j + 1] ?? ''] : []));
  if (output.length > 0) {
    return [...targets('content', output), ...gitTreeWrites(sub, rest.filter((w, j) => !w.startsWith('--output') && rest[j - 1] !== '--output'), root)];
  }
  if (sub === 'rm' || sub === 'mv' || sub === 'restore') return targets('name', plain);
  if (sub === 'checkout') {
    const dash = rest.indexOf('--');
    // `--` が無いと、一つ目の語はブランチか版か道（`git checkout .env` は道として戻す）。分からないので、一つ目の語も道として照らす（帳簿の B-013）
    return targets('name', dash >= 0 ? rest.slice(dash + 1) : plain);
  }
  if (sub === 'stash') return targets('name', stashWriteTargets(rest));
  if (sub === 'apply') return targets('name', applyWriteTargets(rest, root));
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

function applyWriteTargets(rest: readonly string[], root?: string): string[] {
  // 当てずに見るだけの形（`--check`・`--stat`・`--numstat`・`--summary`。`--apply` を足すと当てる）
  if (rest.some((w) => ['--check', '--stat', '--numstat', '--summary'].includes(w)) && !rest.includes('--apply')) return [];
  let strip = 1;
  let directory = '';
  const patches: string[] = [];
  for (let j = 0; j < rest.length; j += 1) {
    const w = rest[j]!;
    if (w === '<' || w === '-') return [UNKNOWN_WRITE];
    if (/^-p\d+$/.test(w)) strip = Number(w.slice(2));
    else if (w === '-p') strip = Number(rest[++j] ?? '1');
    else if (w.startsWith('--directory=')) directory = w.slice(12);
    else if (w === '--directory') directory = rest[++j] ?? '';
    else if (/^--(exclude|include|whitespace)$/.test(w) || w === '-C') j += 1;
    else if (!w.startsWith('-')) patches.push(w);
  }
  if (patches.length === 0 || root === undefined) return [UNKNOWN_WRITE];
  const out: string[] = [];
  const add = (raw: string) => {
    const p = raw.replace(/\t.*$/, '').replace(/^"|"$/g, '').trim();
    if (p === '' || p === '/dev/null') return;
    const parts = p.split('/').slice(strip);
    if (parts.length === 0) return;
    out.push(directory ? `${directory.replace(/\/+$/, '')}/${parts.join('/')}` : parts.join('/'));
  };
  for (const patch of patches) {
    let text: string;
    try { text = readFileSync(isAbsolute(patch) ? patch : join(root, patch), 'utf8'); } catch { return [UNKNOWN_WRITE]; }
    const before = out.length;
    for (const line of text.split(/\r?\n/)) {
      const git = /^diff --git (\S+) (\S+)$/.exec(line);
      if (git) { add(git[1]!); add(git[2]!); continue; }
      const m = /^(?:---|\+\+\+) (.+)$/.exec(line);
      if (m) { add(m[1]!); continue; }
      // rename・copy の行は前の段を落とさない（`rename to .env`）
      const r = /^(?:rename|copy) (?:from|to) (.+)$/.exec(line);
      if (r) out.push(directory ? `${directory.replace(/\/+$/, '')}/${r[1]!}` : r[1]!);
    }
    if (out.length === before) return [UNKNOWN_WRITE];
  }
  return out;
}

/** git を動かした所で命令を走らせる設定の鍵。 */
const CONFIG_RUNS = /^(core\.(hookspath|fsmonitor|pager|sshcommand|editor|askpass|gitproxy)|filter\.|diff\.external|diff\.[^=\s]*\.(textconv|command)|merge\.[^=\s]*\.driver|include\.path|includeif\.[^=\s]*\.path|credential\.helper|credential\.[^=\s]*\.helper|sequence\.editor|gpg\.program|gpg\.[^=\s]*\.program|pager\.|alias\.)/i;

/**
 * `git config` の残りの語が、命令を走らせる設定を書くか。消す（`--unset`）・読む（`--get`・`get`・`list`・値の無い鍵だけ）は書かない。
 * 書くのは、鍵の後ろに値があるとき、`--add`・`--replace-all`・`set` のとき、`--edit` のとき。
 */
function configWritesRunner(rest: readonly string[]): boolean {
  const flags = rest.filter((w) => w.startsWith('-')).map((w) => w.toLowerCase());
  // 値を後ろに取る選択肢（`-f .git/config`）の値は、鍵ではない（鍵として読んでいたので、`git config -f .git/config alias.p push` が通った）
  const TAKES_VALUE = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment']);
  const plain = rest.filter((w, i) => !w.startsWith('-') && !TAKES_VALUE.has((rest[i - 1] ?? '').toLowerCase()));
  if (flags.some((f) => f === '--edit' || f === '-e') || plain[0]?.toLowerCase() === 'edit') return true;
  if (flags.some((f) => /^(--unset(-all)?|--get(-all|-regexp|-urlmatch|-color|colorbool)?|--list|-l|--remove-section|--show-origin|--show-scope|--name-only)$/.test(f))) return false;
  let words = plain;
  const verb = words[0]?.toLowerCase();
  if (verb === 'get' || verb === 'list' || verb === 'unset' || verb === 'remove-section') return false;
  const setting = verb === 'set';
  if (setting) words = words.slice(1);
  const key = words[0];
  if (!key || !CONFIG_RUNS.test(key.replace(/^['"]|['"]$/g, ''))) return false;
  return setting || words.length >= 2 || flags.some((f) => f === '--add' || f === '--replace-all');
}

export function gitDanger(command: string, depth = 0): string | undefined {
  // 別名の中身を見るのは二段まで（別名を何十も並べると、中身を見るたびに残りの別名をまた見るので、数が増えるほど長くなる）
  if (depth > 2) return undefined;
  for (const part of command.split(/\|\||&&|;|\n|\|(?!&)|(?<![>])&(?!&)/)) {
    // 括弧・$( ・` で包んだ形（`(git -C . push)`）も、包みを外して語にする
    const words = part.trim().split(/\s+/).map((w) => w.replace(/^(\$?\(|`)+/, '').replace(/[)`]+$/, '').replace(/^['"]|['"]$/g, '')).filter((w) => w.length > 0);
    const at = words.findIndex((w) => /(^|[\\/])git(\.exe)?$/i.test(w));
    if (at < 0) continue;
    let i = at + 1;
    const aliases: string[] = [];
    while (i < words.length && words[i]!.startsWith('-')) {
      const w = words[i]!;
      // `-c alias.x='reset --hard'` の別名は、中身も見る（別名にすると並びでは見えない）
      if (w === '-c' && /^alias\./i.test(words[i + 1] ?? '')) aliases.push(words.slice(i + 1).join(' '));
      // 別名のほかに、命令を走らせる設定をその場で渡す形（`-c core.pager=…`・`-c core.hooksPath=…`・`--config-env`）
      else if ((w === '-c' || w === '--config-env') && CONFIG_RUNS.test((words[i + 1] ?? '').replace(/^['"]/, ''))) return '命令を走らせる設定をその場で渡す';
      else if (/^--config-env=/i.test(w) && CONFIG_RUNS.test(w.slice('--config-env='.length))) return '命令を走らせる設定をその場で渡す';
      i += GIT_OPTS_WITH_VALUE.has(w) ? 2 : 1;
    }
    for (const a of aliases) {
      const body = a.replace(/^alias\.[^=]*=/i, '').replace(/^['"]/, '');
      const inner = gitDanger(`git ${body}`, depth + 1);
      if (inner) return `別名の ${inner}`;
    }
    const sub = words[i]?.toLowerCase();
    const rest = words.slice(i + 1);
    // 変数で組んだサブコマンド（`git %X%push`・`git ${x:-push}`）は、殻が展開するまで何になるか分からない
    if (sub && /[%$]/.test(sub)) return '変数で組んだサブコマンド';
    // 命令を走らせる設定を書く（`git config alias.p push` の後の `git p`、hooksPath・fsmonitor・pager・filter は git を動かした所で命令を走らせる）
    if (sub === 'config' && configWritesRunner(rest)) return '命令を走らせる設定の書き換え';
    const shortFlag = (ch: string) => rest.some((w) => /^-[a-z]+$/i.test(w) && w.slice(1).includes(ch));
    // git は長い名前の省略を受け付ける（`--har` は `--hard`）。`--` の後ろ 3 字以上の頭が一致すれば同じとみなす
    const long = (name: string) => rest.some((w) => {
      const key = w.split('=')[0]!;
      return key === name || (key.startsWith('--') && key.length >= 5 && name.startsWith(key));
    });
    // `:(top)` は包みを外すときに閉じ括弧が落ちて `:(top` になる。どちらも作業場全体
    const wholeTree = rest.some((w) => w === '.' || w === './' || w === '*' || w === ':/' || w === ':(top)' || w === ':(top');
    if (sub === 'push') return 'push';
    // push と同じことをする別のサブコマンド（`send-pack`・`http-push`・`subtree push`）
    if (sub === 'send-pack' || sub === 'http-push' || (sub === 'subtree' && rest[0]?.toLowerCase() === 'push')) return 'push';
    // 作業ツリーを戻す別のサブコマンド（`checkout-index -f`・`read-tree --reset -u`）。reset --hard と同じく、まだ記録していない直しを消す
    if (sub === 'checkout-index' && (shortFlag('f') || long('--force'))) return 'checkout-index -f';
    if (sub === 'read-tree' && (shortFlag('u') || rest.includes('-u')) && (long('--reset') || shortFlag('m'))) return 'read-tree -u';
    if (sub === 'switch' && (shortFlag('f') || long('--force') || long('--discard-changes'))) return 'switch -f';
    if (sub === 'reset' && long('--hard')) return 'reset --hard';
    if (sub === 'clean' && (shortFlag('f') || long('--force'))) return 'clean -f';
    // restore は --staged（-S）だけなら索引を戻すだけで、作業ツリーには触らない（--worktree・-W が付けば触る）
    const worktree = sub !== 'restore' || !(long('--staged') || shortFlag('S')) || long('--worktree') || shortFlag('W');
    if ((sub === 'checkout' || sub === 'restore') && worktree && (wholeTree || long('--force') || (sub === 'checkout' && shortFlag('f')))) return `${sub} .`;
  }
  return undefined;
}

/**
 * 自分を殺す命令を止める。
 *
 * `pkill -f node` のような形は、**動かしている自分にも当たる**。
 * 当たると、その場で全部終わる。落ちたのか消したのかも分からず、
 * 利用者からは「また止まった」に見える（実際に二度やった）。
 *
 * 止める相手は、控えた PID で名指しする。**当たり判定を文字列に任せない。**
 */
export const noSelfKill: Rule = {
  name: 'no-self-kill',
  description: '自分にも当たる止め方を防ぐ',
  pre(call) {
    const command = commandOf(call);
    if (command === undefined) return allow;
    // 文字列で相手を探して殺す形。ここに自分が入っていると、自分が死ぬ。
    const wide = /\b(pkill|pgrep)\s+(-[a-z]*f|--full)\b|\bkillall\b|\btaskkill\b[^|]*\/(f|im)\b/i;
    if (!wide.test(command)) return allow;
    // 自分の命令行にも入っている語。これらを的にすると、自分に当たる。
    const selfWords = /\b(node|npm|npx|deno|bun|python3?|sh|bash|cmd|powershell)\b|AdaptiveAIStudio|\.ts\b|\.mjs\b/i;
    if (!selfWords.test(command)) return allow;
    return deny(
      `自分にも当たる止め方です: ${command}。`
      + '控えておいた PID を名指しして止めてください（例: kill 12345）。'
      + '文字列で探して殺すと、動かしているこちらごと落ちます。',
    );
  },
};

/**
 * 断りなく CI を回さない。
 *
 * 実行の枠には実費がかかる。使い切ると、その日は何も確かめられなくなる
 * （実際に一日潰した）。手元で確かめられることを、外で確かめない。
 */
export const noCiSpend: Rule = {
  name: 'no-ci-spend',
  description: '断りのない CI 実行を止める',
  pre(call) {
    const command = commandOf(call);
    if (command === undefined) return allow;
    const patterns: Array<[RegExp, string]> = [
      [/\bgh\s+workflow\s+run\b/i, 'CI を手で回す'],
      [/\bgh\s+run\s+(rerun|watch)\b/i, 'CI を回し直す'],
      [/\bact\b\s+(-|push|pull_request)/i, 'CI をこの場で回す'],
    ];
    for (const [re, label] of patterns) {
      if (re.test(command)) {
        return deny(
          `${label}のは、利用者に断ってからにしてください: ${command}。`
          + '枠には実費がかかり、使い切るとその日は何も確かめられなくなります。'
          + '手元で確かめられることは、手元で確かめてください。',
        );
      }
    }
    return allow;
  },
};

/**
 * 変更後に、その場で気づける情報を差し込む。
 * 「書いた直後に型検査の結果を見せる」のような、
 * 後で分かることを早く分からせる仕掛け。
 */
export function afterWriteHint(hint: (path: string) => string | undefined): Rule {
  return {
    name: 'after-write-hint',
    description: '書き込み直後に注意点を差し込む',
    post(call, result) {
      if (!isWriteTool(call.name)) return ok;
      if (/^ERROR/.test(result)) return ok;
      const path = argString(call, 'path');
      const note = path ? hint(path) : undefined;
      return note ? { kind: 'inject' as const, note } : ok;
    },
  };
}

/** 書いた道を、数えるために揃える（`./a.ts` と `a.ts` を一件にする）。範囲の外はそのまま返す。 */
export function normalize(root: string, path: string): string {
  const abs = safeResolve(root, path);
  if (!abs) return path;
  const rel = relative(root, abs);
  // 区切りは、動いている機械のものだけを揃える（Linux・macOS では `\` は名前の一文字で、`sub\a.ts` は `sub/a.ts` とは別のファイル）
  return isAbsolute(rel) ? path : rel.split(sep).join('/');
}

export { isTestFile };

export type { Rule, RuleContext, ToolCall };
