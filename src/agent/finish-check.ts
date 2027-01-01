/**
 * 終わりの合図を受け取る前に、頼みと、作業場の今の姿を照らす。
 *
 * 小さいモデルは、終わっていないのに終わりの合図を出す。JSON が壊れたまま、2 つ直す頼みの 1 つだけ直して、
 * 名前を変える頼みで古い名前を残したまま（物差しの 9B が、3 巡のうちに 3 回落とした形。docs/CODING.md）。
 * 合図の語だけで「終わった」と読むと、それを完了と出す。
 *
 * ここは、言い回しを読まない。機械で確かめられる事実だけを見て、見つけたら、どのファイルの何が残っているかを
 * モデルに返す（「見直してください」では、小さいモデルは同じ返事をする。どこが、を渡す）。
 *
 * 見るもの（上から順に、最初に見つけた 1 つを返す）:
 *   1. この頼みで書いたファイルの構文が、壊れたまま（.json と .js .mjs .cjs）
 *   2. ファイルを変える頼みなのに、ファイルが 1 つも変わっていない
 *   3. 名前を変える頼みなのに、古い名前が作業場に残っている
 *   4. 頼みに出てくる作業場のファイルを、1 回も読んでも直してもいない
 *   5. コードを書いたあと、1 回も動かしていない（書いた物の動きが頼みと違うまま終える形。物差しの 4B は、
 *      頼みに例が書いてあるのに動かさず、1 字ずつ - に替える slugify を書いて終えた）。本体が自分で試験を回す回は見ない
 *
 * 1 は、残したまま終えたら「済んだ」とは言わない（hard）。2〜5 は、頼みの読み方が外れていることがあるので、
 * 決めた回数まで返したあとは、残っていると添えて受け取る。
 */
import { readFile, stat } from 'node:fs/promises';
import { DONE_MARK } from './done.ts';
import { searchText } from './tools/fs.ts';
import { safeResolve } from './tools/paths.ts';
import { syntaxKind, syntaxProblem } from './tools/syntax.ts';
import { isWriteTool, writePath } from './tools/write-kind.ts';
import { RUN_TOOLS } from './work-style.ts';

/** この頼みで実行した呼び出し 1 つ。 */
export interface DoneCall {
  name: string;
  args: unknown;
  /** ツールが成功したか */
  ok: boolean;
}

export interface FinishProblem {
  /** 同じ指摘を 2 回続けて返さないための鍵 */
  key: string;
  /** 人に見せる 1 行（何が残っているか） */
  summary: string;
  /** モデルに返す文（次の一手が分かる形） */
  text: string;
  /** 残したまま終えたら、済んだとは言わない */
  hard: boolean;
}

export interface FinishInput {
  root: string;
  /** 利用者の頼みの文（押し戻しの文は入れない） */
  ask: string;
  calls: readonly DoneCall[];
  /** 頼みが、ファイルを変えることを求めているか（`asksToChange`）。書くツールを渡してあるときだけ true にする */
  wantsChange: boolean;
  /** ファイルを変えうるツール（書く・直す・コマンド）が、この頼みで 1 回でも成功したか */
  changed: boolean;
  /** コマンドを動かすツールを渡してあり、呼ぶ側が、終わったあとに自分で試験を回さないか（5 を見るのは、このときだけ） */
  selfCheck: boolean;
  /**
   * 終わりの合図が出たか。出ていない回（合図の無いまま手を止めた回）は、2 を見ない。まだ何も変えていないのは、途中では普通のことで、
   * 合図を求める文が、ツールで書くよう添える（`src/agent/loop.ts`）
   */
  declared: boolean;
  signal: AbortSignal;
}

/** 頼みの文から読む長さの上限（字）。長い貼り付けを、頭から終わりまで何度もたどらない。 */
const ASK_LIMIT = 8000;
/** 頼みから拾うファイルの名前の数の上限。 */
const NAMED_LIMIT = 20;
/** 1 回の指摘に並べる数の上限。 */
const SHOWN = 3;

/** 終わりの合図を受け取ってよいか。残っている物が在れば、最初の 1 つを返す。 */
export async function finishProblem(input: FinishInput): Promise<FinishProblem | undefined> {
  const ask = input.ask.slice(0, ASK_LIMIT);
  return await brokenSyntax(input)
    ?? nothingChanged(input)
    ?? await staleName(input, ask)
    ?? await untouchedFiles(input, ask)
    ?? notRunYet(input, ask);
}

/** 1. この頼みで書いたファイルの構文が、壊れたまま。 */
async function brokenSyntax(input: FinishInput): Promise<FinishProblem | undefined> {
  const seen = new Set<string>();
  for (const call of input.calls) {
    if (!call.ok || !isWriteTool(call.name)) continue;
    const path = writePath(call.args);
    if (path === undefined || seen.has(path) || syntaxKind(path) === undefined) continue;
    seen.add(path);
    const abs = safeResolve(input.root, path);
    if (!abs) continue;
    let body: string;
    try {
      body = await readFile(abs, 'utf8');
    } catch {
      // 消した・読めないファイルは、構文を言えない（言えないものを、壊れているとは言わない）
      continue;
    }
    const problem = await syntaxProblem(abs, body);
    if (problem === undefined) continue;
    return {
      key: `syntax:${path}:${problem}`,
      summary: `${path} の構文が壊れたままです（${problem}）`,
      text: `${path} の構文が壊れたままです（${problem}）。このままでは動きません。`
        + `read_file で ${path} を読み直し、壊れた所を直してから、${DONE_MARK} を出してください。`,
      hard: true,
    };
  }
  return undefined;
}

/** 2. ファイルを変える頼みなのに、ファイルが 1 つも変わっていない。 */
function nothingChanged(input: FinishInput): FinishProblem | undefined {
  if (!input.declared || !input.wantsChange || input.changed) return undefined;
  return {
    key: 'unchanged',
    summary: 'ファイルが 1 つも変わっていません',
    text: 'この頼みで、ファイルはまだ 1 つも変わっていません（ファイルを書くツールが 1 回も成功していません）。'
      + '頼みは、ファイルを作る・直すことを求めています。write_file か edit_file で実際に書いてから、'
      + `${DONE_MARK} を出してください。変える所が無いと確かめたのなら、その訳を 1 行書いてから ${DONE_MARK} を出してください。`,
    hard: false,
  };
}

/**
 * その場所を含む文の範囲。切れ目は、句点・改行・問いと感嘆の符号。英語の . は、後ろが空白か終わりのときだけ切れ目と読む
 * （a.js の . で切らない）。`loose` は、句点と改行だけで切る（コードの例の中の ! ? . で切らない）。
 */
function sentenceBounds(text: string, at: number, length: number, loose = false): [number, number] {
  const isEnd = (i: number): boolean => {
    const c = text[i]!;
    if (c === '。' || c === '\n') return true;
    if (loose) return false;
    if (c === '！' || c === '？' || c === '!' || c === '?') return true;
    return c === '.' && (i + 1 >= text.length || text[i + 1] === ' ' || text[i + 1] === '\n');
  };
  let from = at;
  while (from > 0 && at - from < 200 && !isEnd(from - 1)) from -= 1;
  let to = at + length;
  while (to < text.length && to - at < 200 && !isEnd(to)) to += 1;
  return [from, to];
}

function sentenceAround(text: string, at: number, length: number): string {
  const [from, to] = sentenceBounds(text, at, length);
  return text.slice(from, to);
}

/** 「変えないで」「そのまま」など、手を付けないよう言っている語。 */
const HANDS_OFF = /変えない|変えず|変更しない|変更せず|触らない|触らず|さわらない|直さない|直さず|書き換えない|編集しない|消さない|そのまま|残して|残す|do not|don't|dont|never|without (?:changing|modifying|touching|editing)|unchanged|as[- ]is|leave /i;

/** 節の切れ目（読点・カンマ・括弧・セミコロン）。 */
const CLAUSE_END = new Set(['、', ',', '，', '（', '）', '(', ')', ';', '；']);
/** 名前を並べるときの繋ぎ。 */
const JOINER_JA = /と|や|および|及び|または|か|・|＆/g;
const JOINER_EN = new Set(['and', 'or']);

/** ファイルの名前に見える並びか（拡張子が英字を含む）。 */
function isFileName(run: string): boolean {
  const dot = run.lastIndexOf('.');
  if (dot <= 0 || dot === run.length - 1) return false;
  const ext = run.slice(dot + 1);
  return ext.length <= 8 && /[A-Za-z]/.test(ext) && /^[A-Za-z0-9]+$/.test(ext);
}

/** 名前と繋ぎだけの節か（「a.js、」「b.js と」「or c.js」。並べている途中の一つ分）。 */
function isListOnly(clause: string): boolean {
  let rest = '';
  let run = '';
  for (let i = 0; i <= clause.length; i += 1) {
    if (i < clause.length && isPathChar(clause.charCodeAt(i))) { run += clause[i]; continue; }
    if (run !== '' && !isFileName(trimDots(run)) && !JOINER_EN.has(run.toLowerCase())) return false;
    run = '';
    if (i < clause.length) rest += clause[i];
  }
  return rest.replace(JOINER_JA, '').replace(/[\s`'"「」『』]/g, '') === '';
}

/** 文の終わりの . を落とす。 */
function trimDots(run: string): string {
  let to = run.length;
  while (to > 0 && run[to - 1] === '.') to -= 1;
  return run.slice(0, to);
}

/** 節の終わりが、ファイルの名前か（「Do not modify a.js」の次の「b.js」へ、並びが続いている形）。 */
function endsWithFileName(clause: string): boolean {
  const text = clause.trimEnd();
  let from = text.length;
  while (from > 0 && isPathChar(text.charCodeAt(from - 1))) from -= 1;
  return isFileName(trimDots(text.slice(from)));
}

/**
 * その場所の名前に、手を付けないよう言っているか。
 *
 * 同じ文ではなく、同じ節で読む（「settings.json に retries を足してください（今ある値は変えない）」の「変えない」は、
 * ファイルの話ではない）。名前を並べている途中の節は、並びの終わりの節まで（日本語は、述語が並びの後ろに来る）と、
 * 並びの始まりの節まで（英語は、述語が並びの前に来る）を、一つ分として読む。
 */
function handsOff(ask: string, at: number, length: number): boolean {
  const [from, to] = sentenceBounds(ask, at, length);
  const clauses: Array<[number, number]> = [];
  let start = from;
  for (let i = from; i <= to; i += 1) {
    if (i < to && !CLAUSE_END.has(ask[i]!)) continue;
    clauses.push([start, i]);
    start = i + 1;
  }
  const own = clauses.findIndex(([a, b]) => at >= a && at < b);
  if (own < 0) return HANDS_OFF.test(ask.slice(from, to));
  const text = (i: number): string => ask.slice(clauses[i]![0], clauses[i]![1]);
  let hi = own;
  while (hi + 1 < clauses.length && isListOnly(text(hi))) hi += 1;
  let lo = own;
  while (lo > 0 && isListOnly(text(lo)) && endsWithFileName(text(lo - 1))) lo -= 1;
  return HANDS_OFF.test(ask.slice(clauses[lo]![0], clauses[hi]![1]));
}

/** 名前を変える頼みの合図（同じ文に在るときだけ、名前の変更と読む）。 */
const RENAME_WORD = /名前|リネーム|改名|rename/i;
/** 「A を B に」「A の名前を B に」「A という名前を B に」。識別子は英字で始まる 3〜64 字。 */
const RENAME_JA = /([A-Za-z_$][A-Za-z0-9_$]{2,63})[`'"」）)]{0,2}\s{0,3}(?:という名前|の名前|という名|の名)?\s{0,3}を\s{0,3}[`'"「（(]{0,2}([A-Za-z_$][A-Za-z0-9_$]{2,63})[`'"」）)]{0,2}\s{0,3}[にへ]/g;
/** 「rename A to B」「rename the function A to B」。 */
const RENAME_EN = /rename\s{1,3}(?:the\s{1,3})?(?:[A-Za-z]{1,20}\s{1,3})?[`'"]{0,2}([A-Za-z_$][A-Za-z0-9_$]{2,63})[`'"]{0,2}\s{1,3}(?:to|into|as)\s{1,3}[`'"]{0,2}([A-Za-z_$][A-Za-z0-9_$]{2,63})/gi;

/** 頼みが名前の変更なら、古い名前と新しい名前。 */
export function renameIn(ask: string): { from: string; to: string } | undefined {
  for (const pattern of [RENAME_JA, RENAME_EN]) {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(ask); m; m = pattern.exec(ask)) { // code-check: ignore RegExp の exec（命令は走らない）
      const [whole, from, to] = m as unknown as [string, string, string];
      if (from === to) continue;
      const sentence = sentenceAround(ask, m.index, whole.length);
      if (!RENAME_WORD.test(sentence)) continue;
      return { from, to };
    }
  }
  return undefined;
}

/** 識別子の一部ではない所に、その名前が在るか（calcTotal を探して calcTotalWithTax に当てない）。 */
function hasWord(line: string, word: string): boolean {
  const isPart = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_$]/.test(c);
  for (let at = line.indexOf(word); at >= 0; at = line.indexOf(word, at + word.length)) {
    if (!isPart(line[at - 1]) && !isPart(line[at + word.length])) return true;
  }
  return false;
}

/** 3. 名前を変える頼みなのに、古い名前が作業場に残っている。 */
async function staleName(input: FinishInput, ask: string): Promise<FinishProblem | undefined> {
  if (!input.wantsChange) return undefined;
  const rename = renameIn(ask);
  if (!rename) return undefined;
  const found = await searchText(input.root, rename.from, '.', input.signal);
  // 探せなかった・途中で止めた回は、残っているとも、残っていないとも言わない
  if (found.error !== undefined || found.aborted) return undefined;
  const left = found.hits.filter((h) => hasWord(h.text, rename.from));
  if (left.length === 0) return undefined;
  const where = left.slice(0, SHOWN).map((h) => `${h.path}（${h.line} 行目）`).join('、');
  const more = left.length > SHOWN ? ` ほか ${left.length - SHOWN} か所` : '';
  return {
    key: `rename:${rename.from}:${left.map((h) => `${h.path}:${h.line}`).join(',')}`,
    summary: `${rename.from} が残っています: ${where}${more}`,
    text: `頼みは ${rename.from} を ${rename.to} に変えることですが、${rename.from} がまだ残っています: ${where}${more}。`
      + `残っている所も直してから、${DONE_MARK} を出してください。`,
    hard: false,
  };
}

/** ファイルの名前に使う字か（頼みの文を、この字の並びごとに切る）。 */
function isPathChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    || code === 95 || code === 45 || code === 46 || code === 47;
}

/** 頼みに出てくる、ファイルの名前に見える並び（拡張子が英字を含む。重なりは 1 つに）。前から 1 回たどる。 */
export function namedFiles(ask: string): { name: string; at: number }[] {
  const out: { name: string; at: number }[] = [];
  const seen = new Set<string>();
  let start = -1;
  for (let i = 0; i <= ask.length && out.length < NAMED_LIMIT; i += 1) {
    const inside = i < ask.length && isPathChar(ask.charCodeAt(i));
    if (inside) { if (start < 0) start = i; continue; }
    if (start < 0) continue;
    let from = start;
    let to = i;
    start = -1;
    // Windows の区切り（\）の後ろは、道の途中（dir\a.js の a.js を、作業場の根のファイルと読まない）
    if (ask[from - 1] === '\\') continue;
    // 文の終わりの . と、頭の ./ は名前に入れない
    while (to > from && ask[to - 1] === '.') to -= 1;
    while (ask.startsWith('./', from)) from += 2;
    const name = ask.slice(from, to);
    // 頭が / の並びは、絶対の道か、URL の中（https://example.com/a.js の //example.com/a.js）
    if (name.length < 3 || name.length > 200 || name.startsWith('/') || name.split('/').includes('..')) continue;
    if (!isFileName(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, at: from });
  }
  return out;
}

/** 4. 頼みに出てくる作業場のファイルを、1 回も読んでも直してもいない。 */
async function untouchedFiles(input: FinishInput, ask: string): Promise<FinishProblem | undefined> {
  const used = input.calls.map((c) => JSON.stringify(c.args ?? '').replaceAll('\\\\', '/'));
  const left: string[] = [];
  for (const { name, at } of namedFiles(ask)) {
    if (used.some((args) => args.includes(name))) continue;
    if (handsOff(ask, at, name.length)) continue;
    const abs = safeResolve(input.root, name);
    if (!abs) continue;
    try {
      if (!(await stat(abs)).isFile()) continue;
    } catch {
      // 作業場に無い名前（Node.js のような物の名前、これから作るファイル）は、ここでは見ない
      continue;
    }
    left.push(name);
    if (left.length >= SHOWN) break;
  }
  if (left.length === 0) return undefined;
  const names = left.join('、');
  return {
    key: `untouched:${left.join(',')}`,
    summary: `頼みに出てくる ${names} を、読んでも直してもいません`,
    text: `頼みに ${names} が出てきますが、この頼みでは、まだ 1 回も読んでも直してもいません。`
      + `頼みを読み直し、${names} に要る作業が残っていないかを確かめてください。`
      + `残っていれば進め、残っていなければ ${DONE_MARK} を出してください。`,
    hard: false,
  };
}

/** 動かして確かめられる種類（node か python で、そのまま動かせる物）。 */
const RUNNABLE = /\.(?:js|mjs|cjs|py)$/i;

/**
 * 頼みの中の、例や、そうなるはずの結果を言っている文（「例: f(1) は 2」「この例は 6.5」「f(2) は 275 になるはずです」）。
 * 無ければ undefined。コードの例の中の ! ? . で切らないよう、句点と改行だけで切る。
 */
export function exampleIn(ask: string): string | undefined {
  for (const mark of ['例:', '例：', '例えば', 'たとえば', 'この例', 'Example:', 'example:', 'e.g.', 'はず']) {
    const at = ask.indexOf(mark);
    if (at < 0) continue;
    const [from, to] = sentenceBounds(ask, at, mark.length, true);
    const sentence = ask.slice(from, to).trim();
    if (sentence.length > mark.length + 2) return sentence.slice(0, 240);
  }
  return undefined;
}

/** 5. コードを書いたあと、1 回も動かしていない。 */
function notRunYet(input: FinishInput, ask: string): FinishProblem | undefined {
  if (!input.selfCheck || !input.wantsChange) return undefined;
  let written: string | undefined;
  let ranAfter = false;
  for (const call of input.calls) {
    if (!call.ok) continue;
    if (isWriteTool(call.name)) {
      const path = writePath(call.args);
      if (path !== undefined && RUNNABLE.test(path)) { written = path; ranAfter = false; }
    } else if (RUN_TOOLS.has(call.name)) {
      ranAfter = true;
    }
  }
  if (written === undefined || ranAfter) return undefined;
  const example = exampleIn(ask);
  const how = /\.py$/i.test(written)
    ? `python ${written} に頼みの例の引数を付ける`
    : `関数なら node -e "const m = require('./${written}'); console.log(m.関数の名前(頼みの例の引数))"、コマンドなら node ${written} に頼みの例の引数を付ける`;
  return {
    key: `notrun:${written}`,
    summary: `${written} を書いたあと、動かして確かめていません`,
    text: `${written} を書いたあと、まだ 1 回も動かして確かめていません。run_command で実際に動かしてください（${how}）。`
      + '頼みに書かれた入力を渡し、出てきた結果が、頼みに書かれた結果と同じかを見比べてください。'
      + (example ? `\n頼みの例: ${example}\n` : '')
      + `違っていたら直し、同じだったら ${DONE_MARK} を出してください。`,
    hard: false,
  };
}
