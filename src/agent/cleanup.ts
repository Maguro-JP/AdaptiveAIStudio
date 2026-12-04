/**
 * 清掃員（janitor）の守り — 使われている物を消させない。
 *
 * 片付けで一番悪いのは、使われている関数を「使われていない」と思い込んで消すこと。振る舞いが変わり、しかも
 * 「片付けただけ」と報告される。小さいモデルは検索を一度もせずに「未使用です」と言い切る。頼んでも守られないので、
 * **書く手前で、消える宣言の名前を作業場全体で探し、まだ呼ばれていれば書かせない。**
 *
 * 後の姿は、ハーネスの規則と同じ当て方で作る（`plannedContent`。edit_file と同じ `applyEdit`）。前の姿と後の姿の
 * 宣言を比べ、消えた名前を、後の姿の同じファイルと、ほかの全部のファイルで探す。
 *
 * 見る宣言（行の形で拾う。文法までは解かない。拾い過ぎは「消させない」側に倒れるので構わない）:
 *   広い      関数・クラス・型・メソッド（`foo(a) {` の形）・Python の def、字下げの無い const/let/var
 *             （一つの文で並べた `a = 1, b = 2` と、分割代入の `{ a, b }`・`[c, d]` も）、Python のモジュールの代入
 *             （`HOST, PORT = …`・`a = b = 1`、`if`・`try` の中の代入も）と class の中の代入（属性）。def の中の代入は拾わない
 *             → 同じファイルと、ほかの全部のファイルで探す
 *   モジュール Python の import で受けた名前（`from .util import helper`）。ほかのファイルが `from pkg import helper` で
 *             このモジュールから import できる（ruff の F401 がちょうど指す行）
 *             → 同じファイルと、このモジュールの名前か相対の import（`from . import`）を含むほかのファイルで探す
 *   狭い      JS/TS の import・require で受けた名前・字下げのある const/let/var
 *             → 同じファイルだけで探す（ほかのファイルからは見えない。外へ出すなら export が要り、それは下で見る）
 *
 * 外へ出している口（JS/TS）も、消える・閉じるなら使っている所を探す:
 *   - `export` を外した名前、`export { a }`・`module.exports = { a }`・`exports.a =` から外した名前 → 名前で探す
 *   - `export * from './x'` を外した → `./x` が外へ出している名前で探す（読めない先なら確かめられないので断る）
 *   - default（`export default …`・`module.exports = …`）を外した → 名前では探せない（受け取る側が名前を決める）ので、
 *     このファイルを道で指しているほかのファイル（`'./a'`・`'./a.ts'`）を探す
 */
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, posix } from 'node:path';
import { type Tool, type ToolContext, fail } from './tools/types.ts';
import { isWriteTool, plannedContent, writePath } from './tools/write-kind.ts';
import { workspaceFiles } from './tools/fs.ts';
import { realSafeResolve, safeResolve, toDisplayPath } from './tools/paths.ts';
import { decodeForReading } from './tools/decode.ts';
import { isAbsent, readRegularText } from '../harness/put-back.ts';
import { commandProblem } from './cleanup-commands.ts';

export { commandRewrites, commandProblem } from './cleanup-commands.ts';

export type DeclScope = 'wide' | 'module' | 'local';
const SCOPE_RANK: Record<DeclScope, number> = { local: 0, module: 1, wide: 2 };

const ID = '[A-Za-z_$][\\w$]*';
/** メソッドの形（`name(…) {`）に見えても宣言ではない語 */
const NOT_NAMES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'constructor', 'else', 'do', 'try', 'with',
  'new', 'typeof', 'await', 'super', 'import', 'export', 'class', 'const', 'let', 'var', 'yield', 'void', 'delete',
]);
/** 一度の書き込みで確かめる名前の上限。多すぎるなら分けて消させる（一度に大きく消すほど、取り違えに気づけない）。 */
const MAX_NAMES = 40;
/** これより大きいファイルは中を見ない。ソースの拡張子なら「見ていない」として消させない */
const MAX_SCAN_BYTES = 2_000_000;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|vue|svelte|swift|scala|lua|sh|ps1)$/i;

/** 行の形で拾う宣言。 */
const FUNCTION_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})`);
const CLASS_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?class\\s+(${ID})`);
const TYPE_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+)?(?:enum|interface)\\s+(${ID})`);
const ALIAS_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?type\\s+(${ID})\\s*(?:<[^=]*>)?\\s*=`);
/** 字下げ（1）・export（2）・名前（3）。字下げが無いか export があれば広い */
const VAR_DECL = new RegExp(`^(\\s*)(export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+(${ID})\\s*[=:;,]`);
/**
 * メソッド（`  async foo(a: T): R {`）。呼び出し（`foo('x', () => {`）と分けるため、引数に引用符・`=>`・入れ子の括弧が無く、
 * 行が `{` で終わる形だけを宣言とする
 */
const METHOD_DECL = new RegExp(`^\\s+(?:(?:public|private|protected|static|readonly|async|override|get|set)\\s+)*#?(${ID})\\s*(?:<[^>()]*>)?\\s*\\(([^()'"\`]*)\\)\\s*(?::[^{=]*)?\\{\\s*$`);

/** 宣言の文の始まり（字下げ（1）・export（2））。文の中身は `bindingNames` で読む */
const VAR_STATEMENT = /^([ \t]*)(export[ \t]+)?(?:declare[ \t]+)?(?:const|let|var)[ \t]+/gm;
const IDENT_AT = /^[A-Za-z_$][\w$]*/;
const IDENT_ONLY = /^[A-Za-z_$][\w$]*$/;
/** 宣言の名前の後ろに来てよい字（`a =`・`a: T`・`a!: T`・`a,`・`a;`・行の終わり） */
const AFTER_BINDING = /^[ \t]*(?:[=:;,!\n]|$)/;
/** 行の終わりでも文が続くと分かる、行末の字と次の行の頭の字 */
const CONTINUES_AFTER = /[,=+\-*/%&|^!~?:<>.([{]$/;
const CONTINUES_BEFORE = /^[,.?:=+\-*/%&|^<>]/;

/** 総称のアロー関数の型引数（`<T,>`・`<T extends Map<K, V>>`）。すぐ後ろに `(` が来る形だけ */
const GENERIC_ARROW_PARAMS = /^<[^<>;\n()]*(?:<[^<>;\n()]*>[^<>;\n()]*)*>(?=\s*\()/;
/** この語の後ろは値が始まる（`return /x/`・`typeof <T>`） */
const BEFORE_EXPRESSION_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'yield', 'await', 'delete', 'new', 'throw', 'instanceof']);

/**
 * `i` の位置で値が始まるか（前の字が演算子・開き括弧・`,`・`=` などか、上の語）。`a / b` の割り算と `a < b` の比較を、
 * 正規表現や型引数と取り違えないため
 */
function expressionStarts(text: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && /[ \t\r\n]/.test(text[j]!)) j -= 1;
  if (j < 0) return true;
  const p = text[j]!;
  if (/[\w$]/.test(p)) {
    let k = j;
    while (k >= 0 && /[\w$]/.test(text[k]!)) k -= 1;
    return BEFORE_EXPRESSION_WORDS.has(text.slice(k + 1, j + 1));
  }
  // `)`・`]`・`}` の後ろは割り算・比較として読む（`(a) / 2`）。迷う形は今までどおり
  return /[=(,:[!&|?{};+\-*%<>~^]/.test(p);
}

/** 正規表現のリテラルの終わり（閉じの `/` と、後ろのフラグの最後の字）。`[...]` の中の `/` と、`\` の後ろの字は閉じにしない */
function regexEnd(text: string, i: number): number {
  let inClass = false;
  for (let e = i + 1; e < text.length; e += 1) {
    const c = text[e]!;
    if (c === '\n') return e - 1;
    if (c === '\\') { e += 1; continue; }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      while (/[a-z]/i.test(text[e + 1] ?? '')) e += 1;
      return e;
    }
  }
  return text.length;
}

/**
 * 文字列・注釈・括弧を飛ばしながら、深さ 0 の字を一つずつ渡す。`at(i, depth)` が数を返せば、そこで止める。
 * `angle` が真の間は `<` `>` も括弧として数える（型の `Map<string, number>` の `,` で割らない）。
 */
function scan(text: string, from: number, at: (i: number, depth: number, angle: { on: boolean }) => number | undefined): number {
  const stack: string[] = [];
  const angle = { on: false };
  let angles = 0;
  for (let i = from; i < text.length; i += 1) {
    const c = text[i]!;
    const top = stack[stack.length - 1];
    if (top === '`') {
      if (c === '\\') { i += 1; continue; }
      if (c === '`') stack.pop();
      else if (c === '$' && text[i + 1] === '{') { stack.push('${'); i += 1; }
      continue;
    }
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < text.length && text[e] !== c && text[e] !== '\n') e += text[e] === '\\' ? 2 : 1;
      // 閉じない引用符は行の終わりまで。改行は次の回で渡す（文の終わりを見るため）
      i = text[e] === '\n' ? e - 1 : e;
      continue;
    }
    if (c === '`') { stack.push('`'); continue; }
    if (c === '/' && text[i + 1] === '/') { while (i + 1 < text.length && text[i + 1] !== '\n') i += 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 1; continue; }
    // 正規表現のリテラル（`/'/`・`/[,)]/g`）。中の引用符・括弧・`,` を読まない（値の後ろに並べた名前を落としていた）
    // JSX の閉じ（`</div>`）は正規表現にしない
    if (c === '/' && text[i - 1] !== '<' && expressionStarts(text, i)) { i = regexEnd(text, i); continue; }
    // 総称のアロー関数（`<T,>(x: T) => x`・`<A, B>(a: A) =>`）の型引数。`,` を宣言の区切りに読まない
    if (c === '<' && !angle.on && expressionStarts(text, i)) {
      const m = text.slice(i, i + 300).match(GENERIC_ARROW_PARAMS);
      if (m) { i += m[0].length - 1; continue; }
    }
    if (c === '(' || c === '[' || c === '{') { stack.push(c); continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (stack.length === 0) { const r = at(i, -1, angle); if (r !== undefined) return r; continue; }
      stack.pop();
      continue;
    }
    if (stack.length > 0) continue;
    if (angle.on && c === '<') { angles += 1; continue; }
    if (angle.on && c === '>' && text[i - 1] !== '=') { if (angles > 0) angles -= 1; continue; }
    if (!angle.on) angles = 0;
    if (angles > 0) continue;
    const r = at(i, 0, angle);
    if (r !== undefined) return r;
  }
  return text.length;
}

/** 深さ 0 の `,` で割る（`{ a, b: { c } }` の中身を割るため） */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  scan(text, 0, (i, depth) => {
    if (depth === 0 && text[i] === ',') { parts.push(text.slice(start, i)); start = i + 1; }
    return undefined;
  });
  parts.push(text.slice(start));
  return parts;
}

/** 深さ 0 で最初に出る字の位置（無ければ -1）。`=` は `==`・`=>`・`<=`・`>=`・`!=` を除く */
function firstTop(text: string, ch: '=' | ':'): number {
  let found = -1;
  scan(text, 0, (i, depth) => {
    if (depth !== 0 || text[i] !== ch) return undefined;
    if (ch === '=' && (/[=>]/.test(text[i + 1] ?? '') || /[=!<>]/.test(text[i - 1] ?? ''))) return undefined;
    found = i;
    return text.length;
  });
  return found;
}

/** 分割代入の形（`{ a, b: c, d = 1, ...e }`・`[f, , g = 2, ...h]`）から、宣言される名前を取る */
function patternNames(pattern: string): string[] {
  const p = pattern.trim();
  if (IDENT_ONLY.test(p)) return [p];
  if (!/^[{[]/.test(p)) return [];
  const object = p.startsWith('{');
  const out: string[] = [];
  for (const raw of splitTop(p.slice(1, -1))) {
    let el = raw.trim();
    if (el === '') continue;
    if (el.startsWith('...')) { out.push(...patternNames(el.slice(3))); continue; }
    if (object) {
      const colon = firstTop(el, ':');
      const eq = firstTop(el, '=');
      if (colon >= 0 && (eq < 0 || colon < eq)) el = el.slice(colon + 1);
    }
    const eq = firstTop(el, '=');
    out.push(...patternNames(eq >= 0 ? el.slice(0, eq) : el));
  }
  return out;
}

/**
 * `const`・`let`・`var` の文（`from` は種類の語の後ろ）が宣言する名前。一つの文で並べた形（`a = 1, b = 2`）と、
 * 分割代入（`{ a, b }`・`[c, d]`）も読み、行を越えて続く形（`export const {\n  a,\n} = x;`）も読む。
 */
export function bindingNames(text: string, from: number): string[] {
  const out: string[] = [];
  let i = from;
  for (let guard = 0; guard < 1000 && i < text.length; guard += 1) {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
    // 名前か、分割代入の形
    let end: number;
    if (text[i] === '{' || text[i] === '[') {
      end = scan(text, i + 1, (j, depth) => (depth < 0 ? j + 1 : undefined));
    } else {
      const m = text.slice(i).match(IDENT_AT);
      if (!m) break;
      end = i + m[0].length;
    }
    const binding = text.slice(i, end);
    // `const enum E`・`let x of`（for の中）は、名前の後ろが宣言の形でないので拾わない
    const newline = text.indexOf('\n', end);
    if (!AFTER_BINDING.test(text.slice(end, newline < 0 ? undefined : newline + 1))) break;
    out.push(...patternNames(binding));
    // 型（`: Map<string, number>`）と初めの値を飛ばし、深さ 0 の `,`（次の宣言）か文の終わりまで進む
    let inType = /^[ \t]*!?[ \t]*:/.test(text.slice(end));
    let next = -1;
    let stop = text.length;
    scan(text, end, (j, depth, angle) => {
      angle.on = inType;
      if (depth < 0) { stop = j; return j; }
      const c = text[j]!;
      if (inType && c === '=' && text[j + 1] !== '>') { inType = false; angle.on = false; return undefined; }
      if (c === ',') { next = j + 1; return j; }
      if (c === ';') { stop = j; return j; }
      if (c === '\n') {
        // 行の終わりでも、行末か次の行の頭が続きの形（`=`・`,`・`.` など）なら同じ文
        const before = text.slice(Math.max(end, text.lastIndexOf('\n', j - 1) + 1), j).replace(/(?:^|\s)\/\/[^\n]*$/, '').trimEnd();
        const after = text.slice(j + 1, j + 200).trimStart();
        if (CONTINUES_AFTER.test(before) || CONTINUES_BEFORE.test(after)) return undefined;
        stop = j;
        return j;
      }
      return undefined;
    });
    if (next < 0 || stop < next) break;
    i = next;
  }
  return out;
}

/** 文の始まりごとに、字下げ・export の有無と宣言する名前。外へ出さない `require(` の受け口は除く（上で狭いとして拾う） */
function varStatements(body: string): Array<{ indent: string; exported: boolean; names: string[] }> {
  const out: Array<{ indent: string; exported: boolean; names: string[] }> = [];
  for (const m of body.matchAll(VAR_STATEMENT)) {
    const lineEnd = body.indexOf('\n', m.index!);
    const line = body.slice(m.index!, lineEnd < 0 ? undefined : lineEnd);
    if (!m[2] && /\brequire\(/.test(line)) continue;
    out.push({ indent: m[1]!, exported: Boolean(m[2]), names: bindingNames(body, m.index! + m[0].length) });
  }
  return out;
}

/**
 * Python の論理行。括弧の中・行末の `\`・文字列（三重引用符も）は一つの行につなぎ、文字列は `""` に、注釈は空に置き換える
 * （文字列の中の `=`・`#`・字下げを読まないため）。字下げ（タブは 8 の倍数まで）と、深さ 0 の代入の `=` の位置を返す。
 */
function pythonLogicalLines(body: string): Array<{ indent: number; text: string; eqs: number[] }> {
  const out: Array<{ indent: number; text: string; eqs: number[] }> = [];
  const n = body.length;
  let i = 0;
  while (i < n) {
    let indent = 0;
    while (i < n && (body[i] === ' ' || body[i] === '\t')) {
      indent = body[i] === '\t' ? (Math.floor(indent / 8) + 1) * 8 : indent + 1;
      i += 1;
    }
    let text = '';
    const eqs: number[] = [];
    let depth = 0;
    while (i < n) {
      const c = body[i]!;
      if (c === '#') { while (i < n && body[i] !== '\n') i += 1; continue; }
      if (c === '"' || c === "'") {
        const quote = body.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
        let e = i + quote.length;
        while (e < n && !body.startsWith(quote, e) && (quote.length === 3 || body[e] !== '\n')) e += body[e] === '\\' ? 2 : 1;
        // 閉じない一重の文字列は行の終わりまで（改行は次の回で見る）
        i = body.startsWith(quote, e) ? e + quote.length : Math.min(e, n);
        text += '""';
        continue;
      }
      if (c === '\\' && body[i + 1] === '\n') { text += ' '; i += 2; continue; }
      if (c === '\r') { i += 1; continue; }
      if (c === '\n') {
        i += 1;
        if (depth > 0) { text += ' '; continue; }
        break;
      }
      // `;` で並べた文（`import os; HOST = "h"`）は、同じ字下げの別の文
      if (c === ';' && depth === 0) {
        if (text.trim() !== '') out.push({ indent, text, eqs: [...eqs] });
        text = '';
        eqs.length = 0;
        i += 1;
        continue;
      }
      if ('([{'.includes(c)) depth += 1;
      else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
      else if (c === '=' && depth === 0 && body[i + 1] !== '=' && !/[=!<>:+\-*/%&|^@]/.test(body[i - 1] ?? '')) eqs.push(text.length);
      text += c;
      i += 1;
    }
    if (text.trim() !== '') out.push({ indent, text, eqs });
  }
  return out;
}

/** 一行に書いた複合文の頭（`if DEBUG: LEVEL = 1`・`else: LEVEL = 2`）。`:` より後ろが左辺（`else` を名前として拾わない） */
const PY_COMPOUND = /^(?:if|elif|else|try|except|finally|with|for|while)\b/;

/** 深さ 0 の `:` の位置（`x: dict[str, int]`・`if d[1:2]: X` の `[1:2]` は数えない） */
function pythonColons(text: string): number[] {
  const out: number[] = [];
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    else if (c === ':' && depth === 0) out.push(i);
  }
  return out;
}

/**
 * Python のモジュールの名前になる代入の左辺（`HOST, PORT = …`・`a = b = 1`・`(x, *rest) = …`・`n: int = 1`）。
 * 字下げの無い代入のほか、`if`・`try`・`with` などの中の代入（`if sys.platform == "win32":` の下の `PATH = …`）も
 * モジュールの名前になる。class の中の代入はクラスの属性（`Conf.RETRIES`）として、ほかのファイルから使える。
 * def の中の代入は、その関数の中の名前なので拾わない。
 */
export function pythonTargets(body: string): string[] {
  const out: string[] = [];
  /** 囲んでいる def・class（字下げと、def か） */
  const blocks: Array<{ indent: number; fn: boolean }> = [];
  for (const line of pythonLogicalLines(body)) {
    while (blocks.length > 0 && blocks[blocks.length - 1]!.indent >= line.indent) blocks.pop();
    const header = line.text.match(/^(?:async[ \t]+)?(def|class)\b/);
    if (header) { blocks.push({ indent: line.indent, fn: header[1] === 'def' }); continue; }
    if (blocks.some((b) => b.fn)) continue;
    // `=` を使わずに名前を作る形: `for PORT in …:`・`with open(…) as FH:`・代入式 `(PORT := 8080)`
    const head = line.text.match(/^(?:async[ \t]+)?for\b(.+?)\bin\b/);
    if (head) out.push(...pythonTargetNames(head[1]!));
    if (/^(?:async[ \t]+)?with\b/.test(line.text)) {
      const colons = pythonColons(line.text);
      const header = colons.length > 0 ? line.text.slice(0, colons[0]) : line.text;
      for (const m of header.matchAll(/\bas[ \t]+([A-Za-z_]\w*|\([^()]*\)|\[[^[\]]*\])/g)) out.push(...pythonTargetNames(m[1]!));
    }
    for (const m of line.text.matchAll(/([A-Za-z_]\w*)[ \t]*:=/g)) out.push(m[1]!);
    let start = 0;
    for (const at of line.eqs) {
      let target = line.text.slice(start, at).trim();
      start = at + 1;
      const colons = pythonColons(target);
      // 一行の複合文（`if DEBUG: LEVEL = 1`）は `:` より後ろ、型を書いた形（`n: int`）は `:` より前
      if (colons.length > 0) {
        target = PY_COMPOUND.test(target) ? target.slice(colons[colons.length - 1]! + 1) : target.slice(0, colons[0]);
      }
      out.push(...pythonTargetNames(target));
    }
  }
  return out;
}

/** 左辺の一つ（`a`・`a, b`・`(a, [b, *c])`）の名前。属性・添字（`x.y`・`d['k']`）は名前を作らない */
function pythonTargetNames(target: string): string[] {
  let t = target.trim().replace(/^\*\s*/, '');
  if (/^[A-Za-z_]\w*$/.test(t)) return [t];
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of t) {
    if ('([{'.includes(c)) depth += 1;
    if (')]}'.includes(c)) depth -= 1;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  if (parts.length > 1) return parts.flatMap((p) => (p.trim() === '' ? [] : pythonTargetNames(p)));
  t = t.trim();
  if (/^[([].*[)\]]$/s.test(t)) return pythonTargetNames(t.slice(1, -1));
  return [];
}

/** import の受け口（`a, { b as c, type d }`・`* as e`）から名前を取る。 */
function importNames(clause: string): string[] {
  return clause.replace(/[{}]/g, ',').split(',')
    .map((s) => s.trim().replace(/^type\s+/, ''))
    .filter((s) => s !== '')
    .map((s) => s.match(/(?:^|\s)as\s+([A-Za-z_$][\w$]*)$/)?.[1] ?? s)
    .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s) && s !== 'type');
}

/**
 * 宣言の名前と広さ。同じ名前が二つの広さで出たら、広い方を取る（探す範囲を狭めない）。
 * `path` は拡張子で書き方（Python かそれ以外か）を決めるためだけに使う。
 */
export function declarations(text: string, path: string): Map<string, DeclScope> {
  const out = new Map<string, DeclScope>();
  const put = (name: string | undefined, scope: DeclScope) => {
    if (!name || NOT_NAMES.has(name)) return;
    const was = out.get(name);
    if (was === undefined || SCOPE_RANK[scope] > SCOPE_RANK[was]) out.set(name, scope);
  };
  const body = text.replace(/\r\n/g, '\n');

  if (extname(path).toLowerCase() === '.py') {
    for (const m of body.matchAll(/^[ \t]*(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)/gm)) put(m[1], 'wide');
    for (const m of body.matchAll(/^[ \t]*class[ \t]+([A-Za-z_]\w*)/gm)) put(m[1], 'wide');
    // 字下げの無い代入は、ほかのファイルから import できる（`HOST, PORT = …`・`a = b = 1` の左辺も）
    for (const m of body.matchAll(/^([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)/gm)) put(m[1], 'wide');
    for (const name of pythonTargets(body)) put(name, 'wide');
    // `from x import a, b as c`（括弧で複数行に分けた形も）・`import a.b as c`。
    // import した名前は、ほかのファイルがこのモジュールから import できる（`pkg/__init__.py` の `from .util import helper` を
    // main.py が `from pkg import helper` で使う）。字下げのある import も、`try:`・`if TYPE_CHECKING:` の中ならモジュールの名前になる
    for (const m of body.matchAll(/^[ \t]*from[ \t]+[\w.]+[ \t]+import[ \t]+(\([\s\S]*?\)|[^\n]+)/gm)) {
      for (const part of m[1]!.replace(/[()]/g, '').split(',')) {
        const name = part.trim().match(/(?:^|\s)as\s+(\w+)\s*$/)?.[1] ?? part.trim().split(/\s+/)[0];
        if (name && name !== '*' && /^\w+$/.test(name)) put(name, 'module');
      }
    }
    for (const m of body.matchAll(/^[ \t]*import[ \t]+([^\n]+)/gm)) {
      for (const part of m[1]!.split(',')) {
        const p = part.trim();
        const name = p.match(/\sas\s+(\w+)$/)?.[1] ?? p.split('.')[0];
        if (name && /^\w+$/.test(name)) put(name, 'module');
      }
    }
    return out;
  }

  // import（複数行に分けた `{ … }` も。副作用だけの `import './x'` は受け口が無い）
  for (const m of body.matchAll(/^[ \t]*import[ \t]+(?:type[ \t]+)?([\w$\s,{}*]+?)\s+from\s*['"]/gm)) {
    const clause = m[1]!.replace(/\*\s*as\s+/g, '');
    for (const name of importNames(clause)) put(name, 'local');
  }
  // まとめて外へ出す形（`export { a, b as c } from './x'`・`export { a }`）。ほかのファイルが import するので広い
  for (const m of body.matchAll(/^[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]*)\}/gm)) {
    for (const name of importNames(m[1]!)) put(name, 'wide');
  }
  for (const m of body.matchAll(new RegExp(`^[ \\t]*import[ \\t]+(${ID})[ \\t]*=[ \\t]*require\\(`, 'gm'))) put(m[1], 'local');
  for (const m of body.matchAll(new RegExp(`^[ \\t]*(?:const|let|var)[ \\t]+(${ID})[ \\t]*=[ \\t]*require\\(`, 'gm'))) put(m[1], 'local');
  for (const m of body.matchAll(/^[ \t]*(?:const|let|var)[ \t]*\{([^}]*)\}[ \t]*=[ \t]*require\(/gm)) {
    for (const part of m[1]!.split(',')) put(part.match(/:\s*([A-Za-z_$][\w$]*)\s*$/)?.[1] ?? part.trim(), 'local');
  }

  for (const line of body.split('\n')) {
    if (/\brequire\(/.test(line) && /^\s*(?:const|let|var)\b/.test(line)) continue; // 上で狭いとして拾った
    put(line.match(FUNCTION_DECL)?.[1], 'wide');
    put(line.match(CLASS_DECL)?.[1], 'wide');
    put(line.match(TYPE_DECL)?.[1], 'wide');
    put(line.match(ALIAS_DECL)?.[1], 'wide');
    const v = line.match(VAR_DECL);
    if (v) put(v[3], v[1] === '' || v[2] ? 'wide' : 'local');
    const method = line.match(METHOD_DECL);
    if (method && !method[2]!.includes('=>')) put(method[1], 'wide');
  }
  // 一つの文で並べた形（`export const a = 1, b = 2`）と分割代入（`export const { a, b } = obj`）。行の形では一つ目しか拾えない
  for (const s of varStatements(body)) {
    for (const name of s.names) put(name, s.indent === '' || s.exported ? 'wide' : 'local');
  }
  return out;
}

const EXPORT_DECL = new RegExp(`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\s*\\*?|(?:abstract\\s+)?class|const\\s+enum|const|let|var|enum|interface|type)\\s+(${ID})`);

/**
 * default を外へ出していることを表す名前。名前では探せない（受け取る側が `import h from './a'` と名前を決める）ので、
 * 外したときは、このファイルを道で指しているほかのファイルを探す。
 */
export const DEFAULT_EXPORT = 'default';

/** `module.exports = { a, b: c, d() {} }` の `{` から対になる `}` までの、一番上の鍵。`...x` はほかの所の名前なので数えない */
function objectKeys(text: string, open: number): string[] {
  let depth = 0;
  let quote = '';
  let part = '';
  const parts: string[] = [];
  for (let i = open; i < text.length; i += 1) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') { part += c + (text[i + 1] ?? ''); i += 1; continue; }
      if (c === quote) quote = '';
      part += c;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; part += c; continue; }
    if (c === '{' || c === '(' || c === '[') { depth += 1; if (depth === 1) continue; }
    if (c === '}' || c === ')' || c === ']') {
      depth -= 1;
      if (depth === 0) { parts.push(part); break; }
    }
    if (c === ',' && depth === 1) { parts.push(part); part = ''; continue; }
    part += c;
  }
  const keys: string[] = [];
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    if (p.startsWith('...')) continue;
    const key = p.match(/^(?:async\s+)?(?:[gs]et\s+)?\*?\s*\[?\s*['"]?([A-Za-z_$][\w$]*)/)?.[1];
    if (key) keys.push(key);
  }
  return keys;
}

/**
 * 外へ出している名前（JS/TS の `export`・CommonJS の `module.exports`・`exports.x`）。宣言を残したまま外へ出すのをやめても、
 * ほかのファイルからは使えなくなる。default は `DEFAULT_EXPORT` で表す。`export * from` は `starExports` で別に見る。
 * Python には外へ出す書き方が無いので空（import した名前は、宣言の側で「モジュール」として見る）。
 */
export function exportsOf(text: string, path: string): Set<string> {
  const out = new Set<string>();
  if (extname(path).toLowerCase() === '.py') return out;
  const body = text.replace(/\r\n/g, '\n');
  for (const line of body.split('\n')) {
    const m = line.match(EXPORT_DECL);
    if (m && !NOT_NAMES.has(m[1]!)) out.add(m[1]!);
    if (/^\s*export\s+default\b/.test(line) || /^\s*export\s*=/.test(line)) out.add(DEFAULT_EXPORT);
    const ns = line.match(new RegExp(`^\\s*export\\s+(?:type\\s+)?\\*\\s+as\\s+(${ID})\\s+from\\b`));
    if (ns) out.add(ns[1]!);
    const named = line.match(new RegExp(`^\\s*(?:module\\.)?exports\\.(${ID})\\s*=(?!=)`));
    if (named) out.add(named[1] === 'default' ? DEFAULT_EXPORT : named[1]!);
  }
  // `export { a, b as c }`・`export { x as default }`・`export { default } from './y'`
  for (const m of body.matchAll(/^[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]*)\}/gm)) {
    for (const name of importNames(m[1]!)) out.add(name);
  }
  // `export const a = 1, b = 2`・`export const { a, b: c } = obj`・`export const [d, e] = pair`
  for (const s of varStatements(body)) {
    if (s.exported) for (const name of s.names) if (!NOT_NAMES.has(name)) out.add(name);
  }
  // `module.exports = …` は、まるごと default として受け取られる（`const a = require('./a')`）。中の鍵は名前でも使われる
  for (const m of body.matchAll(/^[ \t]*module\.exports[ \t]*=(?!=)[ \t]*/gm)) {
    out.add(DEFAULT_EXPORT);
    const at = m.index! + m[0].length;
    if (body[at] === '{') for (const key of objectKeys(body, at)) out.add(key);
  }
  return out;
}

/** `export * from './x'`（`export type * from` も）の行き先。名前を持たないので、行き先が外へ出している名前を読んで確かめる */
export function starExports(text: string, path: string): Set<string> {
  const out = new Set<string>();
  if (extname(path).toLowerCase() === '.py') return out;
  for (const m of text.replace(/\r\n/g, '\n').matchAll(/^[ \t]*export[ \t]+(?:type[ \t]+)?\*[ \t]*from[ \t]*(['"])([^'"\n]+)\1/gm)) out.add(m[2]!);
  return out;
}

const RESOLVE_EXT = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];

/**
 * `export * from` の行き先が外へ出している名前（default は除く。`export *` は default を渡さない）。行き先の中の `export *` も辿る。
 * 読めない行き先（包みの名前・無いファイル・深すぎる）があれば、その理由を返す（確かめられないので、消させない）。
 */
async function starNames(
  root: string, from: string, spec: string, depth = 0,
): Promise<{ names: Set<string>; files: Set<string> } | { why: string }> {
  if (depth > 4) return { why: `export * from '${spec}' の先が深すぎて辿り切れません` };
  if (!spec.startsWith('.')) return { why: `export * from '${spec}' は作業場の外（包み）を指しているので、外へ出す名前を数えられません` };
  const base = posix.normalize(posix.join(posix.dirname(from), spec));
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/, '');
  const candidates = [base, ...RESOLVE_EXT.map((e) => `${stem}${e}`), ...RESOLVE_EXT.map((e) => `${base}/index${e}`)];
  for (const rel of candidates) {
    const abs = await realSafeResolve(root, rel);
    if (!abs) continue;
    let text: string;
    try {
      text = await readRegularText(abs);
    } catch (e) {
      // 無い・フォルダ（`'./lib'` は `lib/index.ts` を指す）なら次の形を当てる
      if (isAbsent(e) || (e as { code?: unknown }).code === 'ENOTFILE') continue;
      return { why: `export * from '${spec}' の先（${rel}）を読めません` };
    }
    const shown = toDisplayPath(root, abs);
    const names = exportsOf(text, shown);
    names.delete(DEFAULT_EXPORT);
    const files = new Set([shown]);
    for (const inner of starExports(text, shown)) {
      const r = await starNames(root, shown, inner, depth + 1);
      if ('why' in r) return r;
      for (const n of r.names) names.add(n);
      for (const f of r.files) files.add(f);
    }
    return { names, files };
  }
  return { why: `export * from '${spec}' の先が見つからないので、外へ出す名前を数えられません` };
}

/** 語として当たる形（`foo` は `foobar`・`$foo` に当てない）。 */
function wordPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
}

/** 文の中で、その名前が出てくる最初の行（1 から）。無ければ 0。 */
function firstLineOf(text: string, name: string): number {
  const re = wordPattern(name);
  const lines = text.split('\n');
  const i = lines.findIndex((l) => re.test(l));
  return i + 1;
}

export interface References {
  /** 問いの鍵 → 見つかった所（`path:行`。鍵ごとに 3 件まで） */
  hits: Map<string, string[]>;
  /** 作業場を全部は見られなかった理由。在れば「使われていない」とは言えない */
  incomplete?: string;
}

/** 作業場で探す一つの問い */
export interface ReferenceQuery {
  /** 結果の鍵（名前か `DEFAULT_EXPORT`） */
  key: string;
  /** 行に当てる形 */
  test: RegExp;
  /** 速く外すため、ファイルが文字として含むかを先に見る語（無ければ全部の行を当てる） */
  quick?: string;
  /** 探さないファイル（作業場からの道） */
  except: ReadonlySet<string>;
  /** ファイルの中に、これも在るときだけ数える（Python のモジュールの名前の import） */
  needs?: RegExp;
}

/** 名前で探す問い */
export function nameQuery(name: string, except: Iterable<string>, needs?: RegExp): ReferenceQuery {
  return { key: name, test: wordPattern(name), quick: name, except: new Set(except), ...(needs ? { needs } : {}) };
}

/** Python のファイルのモジュールの名前（`pkg/util.py` → `util`、`pkg/__init__.py` → `pkg`） */
function pythonModuleName(path: string): string {
  const stem = basename(path).replace(/\.py$/i, '');
  if (stem !== '__init__') return stem;
  const dir = basename(dirname(path));
  return dir === '' || dir === '.' ? stem : dir;
}

/**
 * Python のモジュールが import で受けた名前を、ほかのファイルが使えるのは、そのファイルがこのモジュールを指すとき
 * （`from pkg import helper`・`import pkg` の `pkg.helper`・`from . import helper`）。そう見える行を含むファイルだけで数える。
 */
function viaModule(path: string): RegExp {
  const name = pythonModuleName(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w$])${name}(?![\\w$])|^[ \\t]*from[ \\t]+\\.`, 'm');
}

/**
 * このファイルを道で指す文字列（`'./a'`・`'../src/a.ts'`・`require('./a.js')`）。道の形（`/` の後ろ）だけを見る
 * （ただの `"a"` は包みの名前か文字で、このファイルではない）。`index.ts` は、フォルダの名前（`'./lib'`）と `'.'`・`'..'` でも指される。
 */
export function moduleQuery(path: string, except: Iterable<string>): ReferenceQuery {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ext = '(?:\\.(?:[cm]?[jt]sx?|d\\.ts))?';
  const stem = basename(path).replace(/\.(?:d\.ts|[cm]?[jt]sx?)$/i, '');
  const names = [`${esc(stem)}${ext}`];
  const dir = basename(dirname(path));
  if (stem === 'index' && dir !== '' && dir !== '.') names.push(`${esc(dir)}(?:/index${ext})?`);
  const here = stem === 'index' ? '|\\.{1,2}(?:/\\.\\.)*/?' : '';
  const test = new RegExp(`(['"\`])(?:[^'"\`\\n]*/(?:${names.join('|')})${here})\\1`);
  return { key: DEFAULT_EXPORT, test, ...(stem === 'index' ? {} : { quick: stem }), except: new Set(except) };
}

/**
 * 問いが、ほかのファイルで当たるか。作業場を一度だけ見て回り、全部の問いをまとめて探す。
 * 注釈・文字列・文書の中に出てくる名前も「使われている」に数える（消したら文書が古くなる。消させない側に倒す）。
 */
export async function findReferences(
  root: string, queries: ReferenceQuery[], signal?: AbortSignal,
): Promise<References> {
  const hits = new Map<string, string[]>();
  if (queries.length === 0) return { hits };
  const listed = await workspaceFiles(root);
  const skipped: string[] = listed.incomplete ? [listed.incomplete] : [];
  for (const rel of listed.files) {
    if (signal?.aborted) { skipped.push('止めたので、途中までしか探していません'); break; }
    if (queries.every((q) => q.except.has(rel))) continue;
    const abs = await realSafeResolve(root, rel);
    if (!abs) continue;
    let text: string;
    try {
      const info = await stat(abs);
      if (info.size > MAX_SCAN_BYTES) {
        if (SOURCE_EXT.test(rel)) skipped.push(`大きすぎて中を見ていないソース: ${rel}`);
        continue;
      }
      const decoded = decodeForReading(await readFile(abs));
      if (decoded.kind === 'binary') continue;
      text = decoded.text;
    } catch (e) {
      if (!isAbsent(e)) skipped.push(`読めずに見ていないファイル: ${rel}`);
      continue;
    }
    const lines = text.split('\n');
    for (const q of queries) {
      if (q.except.has(rel)) continue;
      // 速く外すため、まず文字として含むかだけを見る
      if (q.quick !== undefined && !text.includes(q.quick)) continue;
      if (q.needs && !q.needs.test(text)) continue;
      const found = hits.get(q.key) ?? [];
      if (found.length >= 3) continue;
      for (let i = 0; i < lines.length && found.length < 3; i += 1) {
        if (q.test.test(lines[i]!)) found.push(`${rel}:${i + 1}`);
      }
      if (found.length > 0) hits.set(q.key, found);
    }
  }
  return skipped.length > 0 ? { hits, incomplete: skipped.slice(0, 3).join('。') } : { hits };
}

/**
 * 書き込みで消える宣言のうち、まだ使われているもの。消してよければ undefined、止めるならその理由。
 * 前の姿・後の姿が分からない（作るファイル、当たらない edit）は、書くツール自身が断るか、消える宣言が無いので通す。
 */
export async function removalProblem(
  name: string, args: Record<string, unknown>, ctx: Pick<ToolContext, 'root' | 'signal'>,
): Promise<string | undefined> {
  const path = writePath(args);
  if (!path) return undefined;
  const abs = safeResolve(ctx.root, path);
  if (!abs) return undefined; // 作業場の外は、書くツールが断る
  let before: string;
  try {
    before = (await readRegularText(abs)).replace(/\r\n/g, '\n');
  } catch (e) {
    if (isAbsent(e)) return undefined; // 新しく作る。消える物は無い
    return `${path} を読めないので、消える宣言を確かめられません。書いていません（${e instanceof Error ? e.message : String(e)}）`;
  }
  let after: string | undefined;
  try {
    after = await plannedContent(name, args, ctx.root);
  } catch (e) {
    // 前の姿は読めたのに後の姿を作れない。確かめられないまま書かせない（黙って通すと、守りの抜け道になる）
    return `${path} の書いた後の姿を作れないので、消える宣言を確かめられません。書いていません（${e instanceof Error ? e.message : String(e)}）`;
  }
  if (after === undefined) return undefined; // 当たらない edit。書くツールが「見つかりません」と返す
  after = after.replace(/\r\n/g, '\n');

  const shown = toDisplayPath(ctx.root, abs);
  const was = declarations(before, path);
  const now = declarations(after, path);
  const gone = [...was].filter(([n]) => !now.has(n));
  const goneNames = new Set(gone.map(([n]) => n));

  // 外へ出す口。閉じた名前は、宣言を残しても、ほかのファイルからは使えなくなる
  const exportedBefore = exportsOf(before, path);
  const exportedAfter = exportsOf(after, path);
  // 外した `export * from` の先が外へ出していた名前（名前を持たない行なので、先を読んで数える）
  const starsAfter = starExports(after, path);
  const fromStar = new Set<string>();
  const starFiles = new Set<string>();
  for (const spec of starExports(before, path)) {
    if (starsAfter.has(spec)) continue;
    const r = await starNames(ctx.root, shown, spec);
    if ('why' in r) return `${r.why}。書いていません`;
    for (const n of r.names) {
      if (!exportedBefore.has(n)) fromStar.add(n);
      exportedBefore.add(n);
    }
    for (const f of r.files) starFiles.add(f);
  }
  const shut = [...exportedBefore].filter((n) => !exportedAfter.has(n));
  if (gone.length === 0 && shut.length === 0) return undefined;
  const named = new Set([...goneNames, ...shut.filter((n) => !fromStar.has(n))]);
  if (named.size > MAX_NAMES) {
    return `一度に消す宣言が多すぎます（${named.size} 個）。${MAX_NAMES} 個以下に分けて、一つずつ使われていないことを確かめながら消してください。書いていません`;
  }

  const problems: string[] = [];
  for (const [n] of gone) {
    const line = firstLineOf(after, n);
    if (line > 0) problems.push(`${n}: 書いた後の ${shown} の ${line} 行目でまだ使われています`);
  }
  const queries: ReferenceQuery[] = [];
  const asked = new Set<string>();
  for (const n of shut) {
    if (goneNames.has(n) && firstLineOf(after, n) > 0) continue; // 同じファイルでまだ使っている（上で言った）
    // default は受け取る側が名前を決めるので、このファイルを道で指している所を探す
    if (n === DEFAULT_EXPORT) queries.push(moduleQuery(shown, [shown]));
    else queries.push(nameQuery(n, fromStar.has(n) ? [shown, ...starFiles] : [shown]));
    asked.add(n);
  }
  for (const [n, scope] of gone) {
    if (asked.has(n) || scope === 'local' || firstLineOf(after, n) > 0) continue;
    queries.push(nameQuery(n, [shown], scope === 'module' ? viaModule(shown) : undefined));
    asked.add(n);
  }
  const refs = await findReferences(ctx.root, queries, ctx.signal);
  for (const q of queries) {
    const at = refs.hits.get(q.key);
    if (!at) continue;
    if (q.key === DEFAULT_EXPORT) {
      problems.push(`default: export default（module.exports）を外すと、このファイルを読んでいるほかのファイルが壊れます（${at.join(', ')}）`);
    } else if (goneNames.has(q.key)) {
      problems.push(`${q.key}: ほかのファイルでまだ使われています（${at.join(', ')}）`);
    } else {
      problems.push(`${q.key}: export を外すと、使っているほかのファイルが読めなくなります（${at.join(', ')}）`);
    }
  }
  if (problems.length > 0) {
    return [
      '使われている物を消そうとしているので、書いていません（清掃員は、使われていないと検索で確かめた物だけを消します）。',
      ...problems.map((p) => `  - ${p}`),
      '呼んでいる所を先に直すか、消すのをやめてください。注釈や文書に名前が残っているだけなら、そちらを先に直してください。',
    ].join('\n');
  }
  if (refs.incomplete && queries.length > 0) {
    return `作業場を全部は探せなかったので、${queries.map((q) => q.key).join(', ')} が使われていないとは確かめられません（${refs.incomplete}）。書いていません`;
  }
  return undefined;
}

/**
 * 清掃員のツールを包む。書くツールは消える宣言を確かめてから通し、命令は確かめの命令と読むだけの命令だけを通す
 * （`cleanup-commands.ts`）。ほかのツール（読む・探す・協議）はそのまま。
 */
export function guardRemovals(tool: Tool): Tool {
  const name = tool.schema.name;
  if (isWriteTool(name)) {
    return {
      schema: tool.schema,
      async run(args, ctx) {
        const problem = await removalProblem(name, args, ctx);
        if (problem) return fail(problem);
        return tool.run(args, ctx);
      },
    };
  }
  if (name === 'run_command') {
    return {
      schema: tool.schema,
      async run(args, ctx) {
        const command = typeof args.command === 'string' ? args.command : '';
        const why = await commandProblem(command, ctx.root);
        if (why) {
          return fail(`清掃員は、この命令を走らせません（${why}）: ${command}\n`
            + '片付けは edit_file / write_file で行ってください（消す前に、使われていないかを確かめるため）。'
            + '走らせられるのは、試験・型・lint を直さない形で確かめる命令（npm test、node --test、pytest、tsc --noEmit、'
            + 'eslint、ruff check --no-fix、prettier --check など）と、読むだけの命令です');
        }
        return tool.run(args, ctx);
      },
    };
  }
  return tool;
}
