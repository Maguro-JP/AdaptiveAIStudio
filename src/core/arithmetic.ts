/**
 * 問いの中の四則の式を、この機械で正しく計算する。
 *
 * 4B のモデルは 1234 × 5678 を 7001052 と答えた（check-work、docs/knowledge/work-check-2026-11-08.md）。
 * 計算はモデルに任せず、値を system に載せて使わせる。式は数と + - × * ÷ / と括弧だけを読み、eval は使わない。
 *
 * 値は分数（bigint）で運ぶ。倍精度の数で運ぶと、16 桁を超える値が黙って違う値になる（123456789 × 987654321 に
 * 121932631112635260 を、正しい値として載せていた。正しくは 121932631112635269。docs/reports/bugs.md の B-119）。
 */
import { NOTE_HEADS } from './turn-notes.ts';

/** 式に使う演算子の字。 */
const OPS = '+-−×xX*＊÷/／';
/** 読む式の長さの上限（字の数）。これより長い並びは、桁の多い数を並べられると計算に時間がかかるので、読まない。 */
const EXPR_MAX = 20_000;
/** 括弧を重ねてよい深さ。これより深い式は読まない（深い入れ子をたどると、呼び出しが積み重なって例外になる。B-122）。 */
const NEST_MAX = 100;
/** 小数で書き切るのは、小数の桁がここまでのとき。これより長い値と、割り切れない値は丸める。 */
const EXACT_PLACES = 30;
/** 丸めるときの桁（整数の桁と合わせて、ここまで。整数の桁は削らない）。 */
const ROUNDED_DIGITS = 12;

/** 分数。計算の途中は約分しない（約分は、見せる字にするときに 1 回だけ。途中で毎回すると、桁の多い値で遅くなる）。 */
type Frac = { n: bigint; d: bigint };

type Tok = { t: 'n'; v: Frac } | { t: 'o'; v: string };

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

/** 「12.50」のような数の字を、分数にする。 */
function numberOf(x: string): Frac {
  const [whole = '0', part = ''] = x.split('.');
  return { n: BigInt(whole + part), d: 10n ** BigInt(part.length) };
}

/** 2 つの値を、合図（+ - * /）で合わせる。0 で割るときは undefined。 */
function combine(op: string, a: Frac, b: Frac): Frac | undefined {
  if (op === '+') return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
  if (op === '-') return { n: a.n * b.d - b.n * a.d, d: a.d * b.d };
  if (op === '*') return { n: a.n * b.n, d: a.d * b.d };
  return b.n === 0n ? undefined : { n: a.n * b.d, d: a.d * b.n };
}

const isOpen = (c: string | undefined): boolean => c === '(' || c === '（';
const isClose = (c: string | undefined): boolean => c === ')' || c === '）';
const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const isNumberChar = (c: string | undefined): boolean => isDigit(c) || c === ',' || c === '.';
/** 行の中の空白（正規表現の `\s` から、改行の字を除いた物）。1 字ずつ正規表現を通すと、長い日本語の文で遅いので、並べて書く。 */
const isSpace = (c: string | undefined): boolean => {
  if (c === undefined) return false;
  if (c === ' ' || c === '\t' || c === '\v' || c === '\f') return true;
  if (c <= '~') return false;
  return c === '\u00a0' || c === '\u1680' || (c >= '\u2000' && c <= '\u200a')
    || c === '\u202f' || c === '\u205f' || c === '\u3000' || c === '\ufeff';
};
const isLineBreak = (c: string | undefined): boolean => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
/**
 * 数や名前や単位の続きに見える字（英数字、下線、全角の英数字、ラテン文字・ギリシャ文字・キリル文字）。
 * かなと漢字は入れない（「答えは12 × 12です」「3 × 5個」を読むため）。
 */
const isWordLike = (c: string | undefined): boolean => {
  if (c === undefined) return false;
  if (c <= '~') return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
  if (c === '\u00b5') return true;
  // ラテン文字（間に在る × と ÷ は、文字ではないので外す）
  if ((c >= '\u00c0' && c <= '\u00d6') || (c >= '\u00d8' && c <= '\u00f6') || (c >= '\u00f8' && c <= '\u024f')) return true;
  if ((c >= '\u0370' && c <= '\u03ff') || (c >= '\u0400' && c <= '\u04ff')) return true;
  return (c >= '\uff10' && c <= '\uff19') || (c >= '\uff21' && c <= '\uff3a') || (c >= '\uff41' && c <= '\uff5a');
};
/** 数字と数字の間に在れば、前後が 1 つの物になる字（時刻や比のコロン、桁を区切るアポストロフィと、改行しない空白・細い空白）。 */
const isJoiner = (c: string | undefined): boolean =>
  c === ':' || c === "'" || c === '\u2019' || c === '\u00a0' || c === '\u202f' || c === '\u2009';
/** 上付きの数字（2 乗の ² など）。 */
const isSuperscript = (c: string | undefined): boolean =>
  c !== undefined && (c === '\u00b2' || c === '\u00b3' || c === '\u00b9' || (c >= '\u2070' && c <= '\u2079'));
/** 2 つの値をつなぐ演算子の字（読まない全角の ＋ と － も入れる）。行の終わりに在れば、式は次の行へ続いている。 */
const BINARY = '+-−×*＊÷/／＋－';
/** 式の前後に在ると、式がそこで終わっていないと分かる字（演算子と、演算子に見える字、べき乗、パーセント）。 */
const AROUND = `${BINARY}^%％‐‑‒–—―∕⁄∗⋅·±∓`;
/** 行の頭に在って、後ろに空白が続けば、箇条書きの記号と読む字。 */
const BULLETS = '-*+–—';
/**
 * 行の頭に在ると、箇条書きの記号かもしれない演算子の字。前の行から続く演算子とは読まない
 * （箇条書きの 2 行「- 12 × 12」「- 5 + 5」を、12 × 12 - 5 + 5 と読んでいた。B-123）。
 */
const LINE_HEAD_MARKS = '-+*';
/** 式のすぐ前に在れば、読まない字（小数点、根号、べき乗、パーセント、番号の記号）。 */
const NOT_BEFORE = '.√^%％#＃№';
/** 式のすぐ後ろに在れば、読まない字（べき乗、パーセント、階乗、根号）。 */
const NOT_AFTER = '^%％!√';
const isTimesLetter = (c: string | undefined): boolean => c === 'x' || c === 'X';

/**
 * 式に見える所（数と演算子が 1 つ以上）を、前から 1 回たどって拾う。返すのは、前後の空白を落とした位置。
 *
 * 前は、正規表現で拾っていた。数字やカンマが長く並ぶ貼り付け（数の配列を 1 行にした JSON、長い数字）では、並びのどの字からも
 * 試し直すので、長さの 2 乗の時間がかかり、10 万字で数十秒のあいだ本体が固まった（docs/reports/bugs.md の B-121）。
 *
 * 拾う形は、開き括弧・数・（空白と閉じ括弧・演算子・空白と開き括弧・数）の繰り返し・終わりの閉じ括弧。空白には改行も入る
 * （折り返した式「123456789 ×」「987654321」と、筆算の形「1234」「× 5678」を読むため）。ただし、行の頭の - + * は演算子と読まない。
 * 数の中の「,」と「.」は、後ろに数字が続くときだけ（文の終わりの句点やカンマを、数に入れない。B-125）。
 */
function spansIn(text: string): [number, number][] {
  const out: [number, number][] = [];
  const n = text.length;
  const isBlank = (c: string | undefined): boolean => isSpace(c) || isLineBreak(c);
  const blanks = (i: number): number => { let j = i; while (j < n && isBlank(text[j])) j += 1; return j; };
  const opens = (i: number): number => { let j = i; while (j < n && isOpen(text[j])) j += 1; return j; };
  /** `i` から数（符号つき）が始まっていれば、その終わり。始まっていなければ -1。 */
  const number = (i: number): number => {
    let j = text[i] === '-' ? i + 1 : i;
    if (!isDigit(text[j])) return -1;
    j += 1;
    while (j < n && (isDigit(text[j]) || ((text[j] === ',' || text[j] === '.') && isDigit(text[j + 1])))) j += 1;
    return j;
  };
  let at = 0;
  while (at < n) {
    // 始まり: 開き括弧の並び、空白、数
    const lead = blanks(opens(at));
    const first = number(lead);
    // 数が無ければ、読んだ括弧と空白の先から探し直す（その途中から始めても、同じ所で外れる）
    if (first < 0) { at = lead > at ? lead : at + 1; continue; }
    // 続き: （空白と閉じ括弧）演算子（空白・開き括弧・空白）数を、取れるだけ取る
    let end = first;
    let groups = 0;
    for (;;) {
      let p = end;
      let crossed = false;
      while (p < n && (isBlank(text[p]) || isClose(text[p]))) { if (isLineBreak(text[p])) crossed = true; p += 1; }
      if (p >= n || !OPS.includes(text[p]!)) break;
      if (crossed && LINE_HEAD_MARKS.includes(text[p]!)) break;
      p = blanks(opens(blanks(p + 1)));
      const next = number(p);
      if (next < 0) break;
      end = next;
      groups += 1;
    }
    if (groups > 0) {
      // 終わりの閉じ括弧（前に空白が在ってもよい）までを、式に入れる
      let to = end;
      for (let q = end; q < n && (isBlank(text[q]) || isClose(text[q])); q++) if (isClose(text[q])) to = q + 1;
      let from = at;
      while (from < to && isBlank(text[from])) from += 1;
      out.push([from, to]);
      at = to;
    }
    // 演算子が続かない数は、式ではない。その数の途中から始めても、同じ所で外れるので、数の先から探し直す
    else at = first;
  }
  return out;
}

/** 式に見える所。試験が、同じ形の正規表現と突き合わせる。 */
export function expressionsIn(text: string): string[] {
  return spansIn(text).map(([from, to]) => text.slice(from, to));
}

/**
 * 見つけた所（`start` から `end`）を、式として読んでよいか。読むなら、片方だけの括弧を外した範囲を返す。読まないなら undefined。
 *
 * 前後が式の続きに見える所は、読まない。数でない物の一部や、式の一部だけを読むと、問いの式とは違う式の値を、正しい値として
 * 載せてしまう（「1e5 + 1」の「5 + 1」、「2 + 3x」の「2 + 3」、「50 × 20%」の「50 × 20」、「ある数 × 2 + 3」の「2 + 3」。B-123）。
 * 読まなければ、モデルが自分で計算する（値を載せる仕組みが無いときと同じ）。迷う形は、読まない側にする。
 *
 * `previousEnd` は前の式の終わり、`nextStart` は次の式の始まり（無ければ -1）。
 */
function isolated(text: string, start: number, end: number, previousEnd: number, nextStart: number): [number, number] | undefined {
  /** `breakAt` の改行の前の行の、最後の字の位置（空白は飛ばす）。前の行が空なら -1。 */
  const lastOfLineBefore = (breakAt: number): number => {
    let j = breakAt - 1;
    if (text[breakAt] === '\n' && text[j] === '\r') j -= 1;
    while (j >= 0 && isSpace(text[j])) j -= 1;
    return j >= 0 && !isLineBreak(text[j]) ? j : -1;
  };
  /** `at` の在る行が、`mark` で始まっているか（行の頭の空白は飛ばす）。 */
  const lineStartsWith = (at: number, mark: string): boolean => {
    let q = at;
    while (q >= 0 && !isLineBreak(text[q])) q -= 1;
    q += 1;
    while (isSpace(text[q])) q += 1;
    return text[q] === mark;
  };
  /** `at` の字は、値の終わりか（数字か、前の式の終わり）。 */
  const endsValue = (at: number): boolean => isDigit(text[at]) || at + 1 === previousEnd;

  const before = text[start - 1];
  const after = text[end];
  // すぐ前に、名前や数の続き、小数点、根号、べき乗、パーセント、番号の記号が在る（「a2 + 3」「.5 + 1」「√16 + 1」「2^3 + 1」「#12 + 3」）
  if (isWordLike(before) || (before !== undefined && NOT_BEFORE.includes(before))) return undefined;
  // すぐ前が、数字に続くコロンや桁の区切り（「10:30 - 9」の「30 - 9」、「1 500 × 3」を改行しない空白で書いた形）
  if (isJoiner(before) && isDigit(text[start - 2])) return undefined;
  // すぐ前の閉じ括弧は、番号（「（1）12 × 12」「1)12 × 12」）なら読む。値や名前の括弧（「(x + 1)3 + 4」「f(2)3 + 4」）は、掛け算を省いた形
  if (isClose(before)) {
    let j = start - 2;
    while (j >= 0 && isDigit(text[j]) && start - 2 - j < 3) j -= 1;
    // 番号は、1〜3 桁の数字だけ（4 桁めが在れば、下の「名前が付いている」で外れる）
    if (j === start - 2) return undefined;
    const opened = isOpen(text[j]);
    let q = opened ? j - 1 : j;
    const lead = q >= 0 ? text[q] : undefined;
    // 番号の前に、名前や閉じ括弧が付いている（「f(2)」「x1)」）。開き括弧の無い番号（「1)」）の前は、文の頭か空白だけ
    if (isWordLike(lead) || isClose(lead)) return undefined;
    if (!opened && !(lead === undefined || isSpace(lead) || isLineBreak(lead))) return undefined;
    // 番号の前に演算子が在れば、番号ではなく、式の中の値（「(x + 1)3 + 4」の 1）
    while (q >= 0 && isSpace(text[q])) q -= 1;
    if (q >= 0 && AROUND.includes(text[q]!)) return undefined;
  }
  // すぐ後ろに、名前や単位や数の続き、べき乗、パーセント、階乗、根号が在る（「2 + 3x」「3 × 5km」「2 + 3^2」「50 × 20%」「2 + 3!」）
  if (isWordLike(after) || isSuperscript(after) || (after !== undefined && NOT_AFTER.includes(after))) return undefined;
  if (isJoiner(after) && isDigit(text[end + 1])) return undefined;
  // すぐ後ろの括弧が、数で始まる（掛け算を省いた形。「2 + 3(4)」）。言葉で始まる括弧は、添え書きなので読む（「12 × 12（概算）」）
  if (isOpen(after)) {
    let j = end + 1;
    while (isSpace(text[j])) j += 1;
    if (isDigit(text[j]) || text[j] === '-' || isOpen(text[j])) return undefined;
  }

  // 同じ行の前を、空白を飛ばして見る
  let i = start - 1;
  while (i >= 0 && isSpace(text[i])) i -= 1;
  const left = i >= 0 ? text[i] : undefined;
  if (left !== undefined && AROUND.includes(left)) {
    // 演算子が在れば、式の途中から読んでいる（「ある数 × 2 + 3」「5 % 3 + 1」）。行の頭の「- 」「* 」「+ 」は、箇条書きなので読む
    let j = i - 1;
    while (j >= 0 && isSpace(text[j])) j -= 1;
    const bullet = BULLETS.includes(left) && i < start - 1 && (j < 0 || isLineBreak(text[j]));
    if (!bullet) return undefined;
    // 前の行が値で終わっていれば、その記号は、前の行から続く演算子かもしれない（「100」の次の行の「- 12 + 7」）。
    // 前の行も同じ記号で始まっていれば、箇条書きの並び
    if (j >= 0) {
      const last = lastOfLineBefore(j);
      if (last >= 0 && endsValue(last) && !lineStartsWith(last, left)) return undefined;
    }
  }
  // 掛け算の x が、1 字で前に在る（「a x 2 + 3」）
  if (isTimesLetter(left) && !isWordLike(text[i - 1])) return undefined;
  // 式でない数が、空白を挟んで前に在る（「1 500 × 3」。桁を空白で区切った数の、後ろ側かもしれない）。前の式の終わりなら、式の並び
  if (isDigit(left) && i + 1 !== previousEnd) return undefined;
  if (isLineBreak(left)) {
    // 前の行が、値と演算子で終わっていれば、式は前の行から続いている（「1000 -」の次の行の「712 - 51」）。
    // 記号だけの行（区切りの「---」）は、演算子ではない
    let j = i;
    while (j >= 0 && (isLineBreak(text[j]) || isSpace(text[j]))) j -= 1;
    if (j >= 0 && BINARY.includes(text[j]!)) {
      let v = j - 1;
      while (v >= 0 && isSpace(text[v])) v -= 1;
      if (v >= 0 && !isLineBreak(text[v]) && text[v] !== text[j]) return undefined;
    }
    // 符号で始まる式の、前の行が値で終わっていれば、その符号は引き算かもしれない（「100」の次の行の「-12 + 7」）
    if (text[start] === '-') {
      const last = lastOfLineBefore(i);
      if (last >= 0 && endsValue(last)) return undefined;
    }
  }
  // 符号で始まる式の前に、値や名前が在れば、その符号は引き算（「a -3 + 2」）
  if (text[start] === '-' && (isWordLike(left) || isClose(left))) return undefined;

  // 同じ行の後ろを、空白を飛ばして見る
  let k = end;
  while (isSpace(text[k])) k += 1;
  const right = text[k];
  // 演算子が在れば、式はそこで終わっていない（「2 + 3 × ある数」「100 - 20 %」）。1 字の x も同じ（「2 + 3 x y」）
  if (right !== undefined && AROUND.includes(right)) return undefined;
  if (isTimesLetter(right) && !isWordLike(text[k + 1])) return undefined;
  // 式でない数が、空白を挟んで後ろに在る（「3 × 1 500」）。次の式の始まりなら、式の並び。
  // 次の項目の番号（「12×12 2) 5+5」の「2)」、「2. 」。1〜2 桁）も、式の続きではない
  if (isDigit(right) && k !== nextStart) {
    let m = k;
    while (m - k < 3 && isDigit(text[m])) m += 1;
    const numbered = m - k < 3 && (isClose(text[m]) || (text[m] === '.' && (text[m + 1] === undefined || isSpace(text[m + 1]))));
    if (!numbered) return undefined;
  }
  if (isLineBreak(right)) {
    // 次の行が演算子で始まっていれば、式は次の行へ続いている（「2 + 3」の次の行の「× ある数」。続きが数なら、拾うときにつないである）。
    // 行の頭の - + * は、後ろに値が続くときだけ、続きかもしれないと見る（「100 + 200」の次の行の「+ 300」）。
    // 自分の行も同じ記号で始まっていれば、箇条書きの並び
    let m = k + 1;
    if (right === '\r' && text[m] === '\n') m += 1;
    while (isSpace(text[m])) m += 1;
    const mark = text[m];
    let v = m + 1;
    while (isSpace(text[v])) v += 1;
    const value = isDigit(text[v]) || isOpen(text[v]);
    if (mark !== undefined && BINARY.includes(mark)) {
      const listed = v > m + 1 && lineStartsWith(start, mark);
      if (!LINE_HEAD_MARKS.includes(mark) || (value && !listed)) return undefined;
    }
  }

  // 式を囲む括弧の片方だけが付いていたら、外す（「（例: 12 × 12）」の閉じ括弧、「(12 × 12 を計算」の開き括弧。B-125）
  let s = start;
  let e = end;
  let depth = 0;
  for (let j = s; j < e; j++) { if (isOpen(text[j])) depth += 1; else if (isClose(text[j])) depth -= 1; }
  while (depth < 0 && isClose(text[e - 1])) { e -= 1; depth += 1; while (e > s && isSpace(text[e - 1])) e -= 1; }
  while (depth > 0 && isOpen(text[s])) { s += 1; depth -= 1; while (s < e && isSpace(text[s])) s += 1; }
  return [s, e];
}

/** 掛け算の x が、数字と数字にはさまれていて、前後の空け方もそろっているか。そうでない x は、名前か、16 進の数の頭（0x10）。 */
function timesLetterOk(expr: string): boolean {
  for (let i = 0; i < expr.length; i++) {
    if (!isTimesLetter(expr[i])) continue;
    let a = i - 1;
    while (a >= 0 && (isSpace(expr[a]) || isLineBreak(expr[a]))) a -= 1;
    let b = i + 1;
    while (b < expr.length && (isSpace(expr[b]) || isLineBreak(expr[b]))) b += 1;
    const tight = a === i - 1 && b === i + 1;
    const loose = a < i - 1 && b > i + 1;
    if (!(tight || loose) || !isDigit(expr[a]) || !isDigit(expr[b])) return false;
    if (tight && expr[a] === '0' && !isNumberChar(expr[a - 1])) return false;
  }
  return true;
}

/** 日付や番号に見える並びか（- だけ・/ だけで数をつないだ物。外側の括弧と空白は外して見る）。 */
function looksLikeDate(expr: string): boolean {
  let a = 0;
  while (a < expr.length && (isOpen(expr[a]) || isSpace(expr[a]))) a += 1;
  let b = expr.length;
  while (b > a && (isClose(expr[b - 1]) || isSpace(expr[b - 1]))) b -= 1;
  // 行の途中で折り返した日付（「2026-」「12-28」）も、同じに見る
  const core = expr.slice(a, b).replace(/[\n\r\u2028\u2029]/g, '');
  // 2026-11-08、電話番号、郵便番号（- だけのつながり）
  if (/^\d+(?:-\d+)+$/.test(core)) return true;
  // 2026/12/28（/ だけで 3 つ）と、2026/12（年と月）
  return /^\d{1,4}\/\d{1,2}\/\d{1,4}$/.test(core) || /^(?:19|20)\d\d\/(?:0?[1-9]|1[0-2])$/.test(core);
}

/** 行をまたぐ式を、1 行にする（改行の入った空白を、空白 1 つに。system の計算の行が、途中で折れないように）。 */
function oneLine(expr: string): string {
  let out = '';
  let i = 0;
  while (i < expr.length) {
    let j = i;
    let crossed = false;
    while (j < expr.length && (isSpace(expr[j]) || isLineBreak(expr[j]))) { if (isLineBreak(expr[j])) crossed = true; j += 1; }
    if (j === i) { out += expr[i]; i += 1; continue; }
    out += crossed ? ' ' : expr.slice(i, j);
    i = j;
  }
  return out;
}

function tokens(src: string): Tok[] | undefined {
  const s = src.normalize('NFKC').replace(/[−]/g, '-').replace(/[×xX]/g, '*').replace(/÷/g, '/');
  const out: Tok[] = [];
  for (const m of s.matchAll(/\d[\d,]*(?:\.\d+)?|[+\-*/()]|\S/g)) {
    const x = m[0];
    if (/^\d/.test(x)) {
      // カンマは、3 桁ごとの区切りのときだけ数に入れる（「1,2」「1234,5678」は、数の並びかもしれない）
      if (x.includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(x)) return undefined;
      const plain = x.replaceAll(',', '');
      // 頭に 0 を付けた数（000、007、08）は、番号か、日付の一部か、空白で区切った桁の後ろ側（1 000 の 000）。値にしない
      if (/^0\d/.test(plain)) return undefined;
      out.push({ t: 'n', v: numberOf(plain) });
    } else if ('+-*/()'.includes(x)) out.push({ t: 'o', v: x });
    else return undefined;
  }
  return out;
}

/** 字句の並びを計算する（掛け算・割り算が先）。形が違えば undefined。 */
function evaluate(toks: Tok[]): Frac | undefined {
  // 括弧の深さを先に数える
  let depth = 0;
  for (const k of toks) {
    if (k.t !== 'o') continue;
    if (k.v === '(') { depth += 1; if (depth > NEST_MAX) return undefined; }
    else if (k.v === ')') depth -= 1;
  }
  let i = 0;
  const peek = () => toks[i];
  const factor = (): Frac | undefined => {
    const k = toks[i++];
    if (!k) return undefined;
    if (k.t === 'n') return k.v;
    if (k.v === '-') { const v = factor(); return v === undefined ? undefined : { n: -v.n, d: v.d }; }
    if (k.v === '(') { const v = expr(); if (peek()?.v !== ')') return undefined; i += 1; return v; }
    return undefined;
  };
  const term = (): Frac | undefined => {
    let v = factor();
    while (v !== undefined && (peek()?.v === '*' || peek()?.v === '/')) {
      const op = toks[i++]!.v as string;
      const r = factor();
      if (r === undefined) return undefined;
      v = combine(op, v, r);
    }
    return v;
  };
  const expr = (): Frac | undefined => {
    let v = term();
    while (v !== undefined && (peek()?.v === '+' || peek()?.v === '-')) {
      const op = toks[i++]!.v as string;
      const r = term();
      if (r === undefined) return undefined;
      v = combine(op, v, r);
    }
    return v;
  };
  const v = expr();
  return i === toks.length ? v : undefined;
}

/** 小数点を後ろから `places` 桁目に置いた整数を、10 進の字にする（末尾の 0 は落とす）。 */
function decimal(scaled: bigint, places: number): string {
  const digits = (scaled < 0n ? -scaled : scaled).toString().padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  // 末尾の 0 は、後ろから数えて落とす（正規表現の 0+$ は、0 の長い並びの途中から試し直すので、長さの 2 乗の時間がかかる）
  let end = digits.length;
  while (end > digits.length - places && digits[end - 1] === '0') end -= 1;
  const part = digits.slice(digits.length - places, end);
  const text = part ? `${whole}.${part}` : whole;
  return scaled < 0n && /[1-9]/.test(text) ? `-${text}` : text;
}

/** 分数を、見せる字にする。書き切れる値はそのまま書き、書き切れない値は丸めて、丸めたと言う。 */
function shown(value: Frac): { value: string; rounded?: true } {
  if (value.d === 1n) return { value: value.n.toString() };
  // 約分して、分母を正にする
  const g = gcd(value.n, value.d);
  const v = value.d < 0n ? { n: -value.n / g, d: -value.d / g } : { n: value.n / g, d: value.d / g };
  if (v.d === 1n) return { value: v.n.toString() };
  // 分母が 2 と 5 だけでできていれば、小数で書き切れる（書き切る桁の上限を超えたら、そこで数えるのをやめる）
  let rest = v.d;
  let twos = 0;
  let fives = 0;
  while (twos <= EXACT_PLACES && rest % 2n === 0n) { rest /= 2n; twos += 1; }
  while (fives <= EXACT_PLACES && rest % 5n === 0n) { rest /= 5n; fives += 1; }
  const places = Math.max(twos, fives);
  if (rest === 1n && places <= EXACT_PLACES) return { value: decimal(v.n * 10n ** BigInt(places) / v.d, places) };
  const size = v.n < 0n ? -v.n : v.n;
  const whole = size / v.d;
  let keep = Math.max(0, ROUNDED_DIGITS - whole.toString().length);
  if (whole === 0n) {
    // 1 より小さい値は、0 でない最初の桁から数える。小数点のすぐ後ろに並ぶ 0 の数は、桁の数の差か、それより 1 つ少ない
    const gap = v.d.toString().length - size.toString().length;
    keep = ROUNDED_DIGITS + (size * 10n ** BigInt(gap) < v.d ? gap : gap - 1);
  }
  const nearest = (2n * size * 10n ** BigInt(keep) + v.d) / (2n * v.d);
  return { value: decimal(v.n < 0n ? -nearest : nearest, keep), rounded: true };
}

/** 計算した 1 件。`rounded` は、小数で書き切れずに丸めた値のときだけ付く。 */
export interface Computed { expr: string; value: string; rounded?: true }

/** 問いの中の式と、その値。式が無ければ空。 */
export function arithmeticIn(text: string): Computed[] {
  const out: Computed[] = [];
  // 計算の手間は、多くても式の長さの 2 乗で増える（桁の多い数どうしの掛け算）。1 回の呼び出しで使う手間を、長さの 2 乗の合計で数え、
  // 長さがいっぱいの式 1 つ分を超える式は飛ばす（桁の多い式をいくつも並べた貼り付けで、固まらないように。B-121）
  let work = 0;
  const src = String(text ?? '');
  const spans = spansIn(src);
  for (let index = 0; index < spans.length; index++) {
    const [start, end] = spans[index]!;
    const range = isolated(src, start, end, spans[index - 1]?.[1] ?? -1, spans[index + 1]?.[0] ?? -1);
    if (!range) continue;
    const expr = src.slice(range[0], range[1]);
    if (expr.length > EXPR_MAX) continue;
    // 日付（2026-11-08、2026/11/08）や電話番号は、式と読まない。x は、数字と数字の間の掛け算だけを読む
    if (looksLikeDate(expr) || !timesLetterOk(expr)) continue;
    if (work + expr.length ** 2 > EXPR_MAX ** 2) continue;
    work += expr.length ** 2;
    const toks = tokens(expr);
    if (!toks) continue;
    const v = evaluate(toks);
    if (v === undefined) continue;
    out.push({ expr: oneLine(expr), ...shown(v) });
    // 載せるのは、最初の 5 つまで
    if (out.length === 5) break;
  }
  return out;
}

/** system に足す塊。式が無ければ空の文字列。 */
export function arithmeticBlock(text: string): string {
  const got = arithmeticIn(text);
  if (got.length === 0) return '';
  return [
    NOTE_HEADS.calc,
    ...got.map((g) => `- ${g.expr} = ${g.value}${g.rounded ? '（小数で書き切れないので、丸めた値）' : ''}`),
  ].join('\n');
}
