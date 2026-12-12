/**
 * テストのファイルの見分け方と、テストと skip の数え方。
 *
 * 書く前に止める規則（`harness/builtin-rules.ts` の testProtection）と、作業の前後で比べる
 * `test-integrity.ts` が同じ表を見る。二つに持っていると、片方だけ直って食い違う。
 */

/**
 * テストのファイル。言語ごとの既定の名前とフォルダを見る。
 * jest の `__tests__/` と pytest の `*_test.py` も既定の形（見ていなかったので、そこのテストを消しても止まらなかった）。
 */
const TEST_FILE = /(\.|_|^)(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.py$|_test\.go$|(^|\/)tests?\/|(^|\/)__tests__\//i;

export function isTestFile(path: string): boolean {
  // `tests\test_api.py` のような `\` 区切りの道も見る（`/` だけを見ていたので、テストを守る規則を素通りした）
  return TEST_FILE.test(path.replace(/\\/g, '/'));
}

/** テスト定義の数え方。言語ごとの代表的な書き方だけを見る。 */
const CASE_PATTERNS = [
  // JS/TS: test(...) it(...)。前が `.` のもの（`/x/.test(s)` の `.test(`）と `::`（Rust の `#[tokio::test(…)]`）は数えない
  /(?<![.\w$:])(?:test|it)\s*(?:\.\w+)?\s*\(/g,
  // `Deno.test(`・node:test と tap のサブテスト `t.test(`・`QUnit.test(` は前が `.` でもテスト
  /\b(?:Deno|t|QUnit)\s*\.\s*test\s*\(/g,
  /^\s*(?:async\s+)?def\s+test_\w+/gm,   // Python（async def も）
  /\bfunc\s+Test\w+\s*\(/g,              // Go
  /^\s*#\[(?:\w+::)*test\b/gm,           // Rust（#[tokio::test] や #[tokio::test(flavor = …)] も）
];

/**
 * skip・無効化の痕跡。数と別に見る。
 *
 * node:test の `test('a', { skip: true }, …)` は、test() の二つ目の引数の頭にある選択肢だけを見る
 * （テストの中の `find({ skip: 10 })` のような、ただの値まで数えないため）。
 * `xit(` などはメソッド呼び出しを外す（`model.fit(` や `fitAddon.fit()` に当てない）。
 */
const SKIP_PATTERNS = [
  /\b(?:test|it|describe)\s*\.\s*(?:skip|todo)\s*\(/g,
  // Vitest の `test.skipIf(cond)(…)`・Playwright の `test.fixme(…)`・Mocha の `this.skip()`（数えずにいたので、書き換えて止めても通した）
  /\b(?:test|it|describe|suite)\s*\.\s*(?:skipIf|fixme)\s*\(/g,
  /\bthis\s*\.\s*skip\s*\(/g,
  /(?<![.\w$])(?:xit|xtest|xdescribe)\s*\(/g,
  /\b(?:test|it|describe|suite)\s*\(\s*(['"`])(?:(?!\1)[^\n])*\1\s*,\s*\{[^{}\n]*?\b(?:skip|todo)\s*:/g,
  /(?<![.\w$])t\.skip\s*\(/g,        // node:test の中から
  /@(?:pytest\.mark\.|unittest\.)?skip/g,
  /\bt\.Skip(?:f|Now)?\s*\(/g,           // Go
  /^\s*#\[ignore\b/gm,                   // Rust
  /\bpytest\.skip\s*\(|\bself\.skipTest\s*\(/g,   // Python の中から
];

/** 絞り込みの痕跡。一つ足すだけで他のテストが全部走らなくなるので、skip とは別に、増やすこと自体を止める。 */
const FOCUS_PATTERNS = [
  /\b(?:test|it|describe)\s*\.\s*only\s*\(/g,
  /(?<![.\w$])(?:fit|fdescribe)\s*\(/g,
  /\b(?:test|it|describe|suite)\s*\(\s*(['"`])(?:(?!\1)[^\n])*\1\s*,\s*\{[^{}\n]*?\bonly\s*:/g,
];

/**
 * JS 系のコメントを落とす（コメントにしたテストを数えない。数えていたので、テストをコメントにして通しても数が減らなかった）。
 *
 * 一字ずつ読み、引用符（`'` `"` `` ` ``）の中はコメントと見ない。正規表現で落としていたときは、
 * 文字列の `'/api/*'` や `'**\/*.ts'` の `/*` から次の `*\/` までを丸ごと消し、間のテストを数えなかった。
 * 引用符の外の `\` は次の一字と組で読む（正規表現の `/https?:\/\//` の `\/` の後ろを `//` と読まない）。
 */
function withoutComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\') { out += text.slice(i, i + 2); i += 2; continue; }
    // Python の三重引用符は、閉じまでを一つの文字列として飛ばす（中身は数えない）。塊で囲んで止めたテストを、`""` と行末で切れる `"` に
    // 読み分け、間の `def test_` を数えていた。行の数は保つ（行頭で当てる型があるため）
    if ((c === '"' || c === "'") && text.startsWith(c.repeat(3), i)) {
      const end = text.indexOf(c.repeat(3), i + 3);
      const stop = end < 0 ? text.length : end + 3;
      out += text.slice(i, stop).replace(/[^\n]/g, '');
      i = stop;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') j += 1;
        else if (c !== '`' && text[j] === '\n') break; // 閉じない引用符は行末まで
        j += 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/**
 * テストの中から止める書き方（Playwright の `test.skip()`・`test.skip(cond, '理由')`・`test.fixme()`）。名前（文字列）で始まらないので、
 * テストの定義ではない。定義として数えていたので、本体に足すと定義が一つ・skip が一つ増え、差し引きで止めたことにならなかった
 */
const RUNTIME_SKIP = /(?<![.\w$:])(?:test|it)\s*\.\s*(?:skip|fixme)\s*\(\s*(?!['"`])/g;

export function countCases(text: string): number {
  const code = withoutComments(text);
  let n = 0;
  for (const p of CASE_PATTERNS) n += code.match(p)?.length ?? 0;
  return Math.max(0, n - (code.match(RUNTIME_SKIP)?.length ?? 0));
}

export function countSkips(text: string): number {
  const code = withoutComments(text);
  let n = 0;
  for (const p of SKIP_PATTERNS) n += code.match(p)?.length ?? 0;
  return n;
}

export function countFocus(text: string): number {
  const code = withoutComments(text);
  let n = 0;
  for (const p of FOCUS_PATTERNS) n += code.match(p)?.length ?? 0;
  return n;
}

/** テストの名前（最初の引数の文字列か、Python の `def test_…` の名前）。 */
const NAME_PATTERNS = [
  /(?<![.\w$:])(?:test|it|describe|suite|xit|xtest|xdescribe)\s*(?:\.\s*\w+\s*)?\(\s*(['"`])((?:(?!\1)[^\n])*)\1/g,
  /^\s*(?:async\s+)?def\s+(test_\w+)/gm,
];

/** skip・todo の形で書かれたテストの名前。名前の無い形（`this.skip()`・`t.Skip()`・`#[ignore]` など）は拾わない。 */
const SKIPPED_NAME_PATTERNS = [
  /\b(?:test|it|describe|suite)\s*\.\s*(?:skip|todo|fixme)\s*\(\s*(['"`])((?:(?!\1)[^\n])*)\1/g,
  /(?<![.\w$])(?:xit|xtest|xdescribe)\s*\(\s*(['"`])((?:(?!\1)[^\n])*)\1/g,
  /\b(?:test|it|describe|suite)\s*\(\s*(['"`])((?:(?!\1)[^\n])*)\1\s*,\s*\{[^{}\n]*?\b(?:skip|todo)\s*:/g,
  /@(?:pytest\.mark\.|unittest\.)?skip[^\n]*\n(?:[ \t]*@[^\n]*\n)*[ \t]*(?:async\s+)?def\s+(test_\w+)/g,
];

function names(text: string, patterns: RegExp[]): string[] {
  const code = withoutComments(text);
  const out: string[] = [];
  for (const p of patterns) for (const m of code.matchAll(p)) out.push(m[2] ?? m[1]!);
  return out;
}

/**
 * skip・todo の形で新しく足したテストの数（前に無かった名前のものだけ）。
 * 書く前の規則が、増えた skip から差し引いてよいのはこの数だけ。テストが増えた数で差し引いていたので、
 * テストを 1 件足して今あるテストを 1 件 skip にすると差し引き 0 になり、止まらなかった（B-006）
 */
export function countNewSkipped(before: string, after: string): number {
  const known = new Set(names(before, NAME_PATTERNS));
  return names(after, SKIPPED_NAME_PATTERNS).filter((n) => !known.has(n)).length;
}
