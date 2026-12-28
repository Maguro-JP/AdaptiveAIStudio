/**
 * 問いの中の四則の式を、この機械で正しく計算する。
 *
 * 4B のモデルは 1234 × 5678 を 7001052 と答えた（check-work、docs/knowledge/work-check-2026-11-08.md）。
 * 計算はモデルに任せず、値を system に載せて使わせる。式は数と + - × * ÷ / と括弧だけを読み、eval は使わない。
 *
 * 値は分数（bigint）で運ぶ。倍精度の数で運ぶと、16 桁を超える値が黙って違う値になる（123456789 × 987654321 に
 * 121932631112635260 を、正しい値として載せていた。正しくは 121932631112635269。docs/reports/bugs.md の B-119）。
 */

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
/** 正規表現の `\s` と同じ字（空白と改行）。1 字ずつ正規表現を通すと、長い日本語の文で遅いので、並べて書く。 */
const isSpace = (c: string | undefined): boolean => {
  if (c === undefined) return false;
  if (c === ' ' || (c >= '\t' && c <= '\r')) return true;
  if (c <= '~') return false;
  return c === '\u00a0' || c === '\u1680' || (c >= '\u2000' && c <= '\u200a') || c === '\u2028' || c === '\u2029'
    || c === '\u202f' || c === '\u205f' || c === '\u3000' || c === '\ufeff';
};

/**
 * 式に見える所（数と演算子が 1 つ以上）を、前から 1 回たどって拾う。
 *
 * 前は、正規表現（`[(（]*\s*-?\d[\d,.]*(?:\s*[)）]*\s*[演算子]\s*[(（]*\s*-?\d[\d,.]*\s*[)）]*)+`）で拾っていた。数字やカンマが長く並ぶ
 * 貼り付け（数の配列を 1 行にした JSON、長い数字）では、並びのどの字からも試し直すので、長さの 2 乗の時間がかかり、10 万字で
 * 数十秒のあいだ本体が固まった（docs/reports/bugs.md の B-121）。拾う形は、正規表現のときと同じにしてある。
 */
export function expressionsIn(text: string): string[] {
  const out: string[] = [];
  const n = text.length;
  const spaces = (i: number): number => { let j = i; while (j < n && isSpace(text[j])) j += 1; return j; };
  const opens = (i: number): number => { let j = i; while (j < n && isOpen(text[j])) j += 1; return j; };
  const closes = (i: number): number => { let j = i; while (j < n && isClose(text[j])) j += 1; return j; };
  /** `i` から数（符号つき）が始まっていれば、その終わり。始まっていなければ -1。 */
  const number = (i: number): number => {
    let j = text[i] === '-' ? i + 1 : i;
    if (!isDigit(text[j])) return -1;
    j += 1;
    while (j < n && isNumberChar(text[j])) j += 1;
    return j;
  };
  let at = 0;
  while (at < n) {
    // 始まり: 開き括弧の並び、空白、数
    const lead = spaces(opens(at));
    const first = number(lead);
    // 数が無ければ、読んだ括弧と空白の先から探し直す（その途中から始めても、同じ所で外れる）
    if (first < 0) { at = lead > at ? lead : at + 1; continue; }
    // 続き: （空白・閉じ括弧・空白）演算子（空白・開き括弧・空白）数（空白・閉じ括弧）を、取れるだけ取る
    let end = first;
    let groups = 0;
    for (;;) {
      let p = spaces(closes(spaces(end)));
      if (p >= n || !OPS.includes(text[p]!)) break;
      p = spaces(opens(spaces(p + 1)));
      const next = number(p);
      if (next < 0) break;
      end = closes(spaces(next));
      groups += 1;
    }
    if (groups > 0) { out.push(text.slice(at, end).trim()); at = end; }
    // 演算子が続かない数は、式ではない。その数の途中から始めても、同じ所で外れるので、数の先から探し直す
    else at = first;
  }
  return out;
}

function tokens(src: string): Tok[] | undefined {
  const s = src.normalize('NFKC').replace(/[−]/g, '-').replace(/[×xX]/g, '*').replace(/÷/g, '/').replace(/(\d),(?=\d{3})/g, '$1');
  const out: Tok[] = [];
  for (const m of s.matchAll(/\d+(?:\.\d+)?|[+\-*/()]|\S/g)) {
    const x = m[0];
    if (/^\d/.test(x)) out.push({ t: 'n', v: numberOf(x) });
    else if ('+-*/()'.includes(x)) out.push({ t: 'o', v: x });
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
  for (const expr of expressionsIn(String(text ?? ''))) {
    if (expr.length > EXPR_MAX) continue;
    // 日付（2026-11-08）や電話番号のような - だけのつながりは式と読まない
    if (/^\d+(?:-\d+)+$/.test(expr)) continue;
    if (work + expr.length ** 2 > EXPR_MAX ** 2) continue;
    work += expr.length ** 2;
    const toks = tokens(expr);
    if (!toks) continue;
    const v = evaluate(toks);
    if (v === undefined) continue;
    out.push({ expr, ...shown(v) });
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
    '## 計算（この機械で計算した正しい値。計算し直さず、この値で答える）',
    ...got.map((g) => `- ${g.expr} = ${g.value}${g.rounded ? '（小数で書き切れないので、丸めた値）' : ''}`),
  ].join('\n');
}
