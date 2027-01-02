/**
 * 文章に紛れたツール呼び出しを拾う。
 *
 * 小さいモデル（1B級）は、ツールを呼ぶ作法を守れないことがある。
 * 呼び出しの枠に入れず、本文へそのまま書いてしまう。
 *
 *   <tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>
 *   ```json
 *   {"name": "read_file", "arguments": {"path": "a.ts"}}
 *   ```
 *
 * このとき二重に困る。
 *   1. 生の JSON が画面に出る（読む人には意味がない）
 *   2. 道具が動かない（呼んだつもりで、何も起きない)
 *
 * ここで拾って、本物の呼び出しへ直す。
 * 作法を守れないモデルを切り捨てるのではなく、こちらが合わせる。
 * 「モデルを自由に交換できる」は、行儀の悪いモデルも含めての話。
 */
import { allowsNull, dropNullOptional } from '../mcp/optional-args.ts';

export interface SalvagedCall {
  name: string;
  args: Record<string, unknown>;
}

export interface Salvage {
  /** 人に見せてよい部分。呼び出しの記述は取り除かれている。 */
  text: string;
  calls: SalvagedCall[];
}

/**
 * 呼び出しらしき記述の始まり。ここから先は、確かめるまで表に出さない。
 *
 * ただの ``` は含めない。含めると普通のコード片まで止めてしまい、
 * 流れて出てくる良さが失われる。中身が JSON なら `{"` の方で捕まる。
 */
const OPENER = /<tool[_▁]call>|```json|```tool_call|<\|tool_calls_begin\|>|\{\s*"/;

/** 切れ端の末尾が、始まりの途中かどうかを見るための文字列。 */
const OPENER_LITERALS = [
  '<think>',
  '<tool_call>', '<tool▁call>', '```json', '```tool_call', '<|tool_calls_begin|>',
] as const;

/** 名前として認めるもの。何でも通すと、ただの JSON を呼び出しと誤認する。 */
const NAME = /^[a-z][a-z0-9_]{1,40}$/i;

/** 引数の入れ物として使われる呼び名。モデルによって違う。 */
const ARG_KEYS = ['arguments', 'args', 'parameters', 'input'] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** JSON らしき塊を呼び出しとして読む。読めなければ undefined。 */
export function toCall(value: unknown): SalvagedCall | undefined {
  if (!isRecord(value)) return undefined;
  // OpenAI の形のまま書いたもの（`{"type":"function","function":{"name":…,"arguments":"…"}}`）は、中の `function` を読む
  if (isRecord(value.function)) return toCall(value.function);

  const name = value.name ?? value.tool ?? value.tool_name ?? value.function;
  if (typeof name !== 'string' || !NAME.test(name)) return undefined;

  for (const key of ARG_KEYS) {
    const raw = value[key];
    // 引数を文字列で二重に包んでくるモデルがある。
    const parsed = typeof raw === 'string' ? tryParse(raw) : raw;
    if (isRecord(parsed)) return { name, args: parsed };
  }
  // 引数の入れ物が無い場合、name 以外の項目を引数とみなす。
  const rest = Object.fromEntries(
    Object.entries(value).filter(([k]) => !['name', 'tool', 'tool_name', 'function', 'type'].includes(k)),
  );
  return { name, args: rest };
}

function tryParse(s: string): unknown {
  try { return JSON.parse(s); } catch { /* 崩れている。下で直してみる */ }
  try { return JSON.parse(repairControlChars(s)); } catch { return undefined; }
}

/**
 * 文字列の中に生の改行やタブを書いてしまった JSON を直す。
 *
 * 小さいモデルは、書き込む内容を素直に改行して入れてくる。
 * JSON としては壊れているが、言いたいことは明らかなので、
 * こちらで逃がし記号に直してから読む。厳しさより通ることを採る。
 */
export function repairControlChars(json: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) { escaped = false; out += ch; continue; }
      if (ch === '\\') { escaped = true; out += ch; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

/**
 * 先頭が `{` の位置から、対応する `}` までを切り出す。
 * 文字列の中の括弧に釣られないよう、引用符と逃がし記号を見る。
 */
export function sliceJsonObject(text: string, from: number): string | undefined {
  if (text[from] !== '{') return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  return undefined; // 閉じていない = まだ途中
}

/** ツールの定義のうち、引数を読むのに要る分。 */
interface ToolShape { readonly name: string; readonly parameters?: unknown }

/** 引数の形（JSON Schema）が受ける型。分からなければ空。 */
function typesOf(shape: unknown): string[] {
  if (!isRecord(shape)) return [];
  const own = [shape.type].flat().filter((t): t is string => typeof t === 'string');
  return [...own, ...[shape.oneOf, shape.anyOf].flat().flatMap(typesOf)];
}

/** 書かれた文字を、引数の型の値にする。読めなければ、文字のまま返す（何が違うかは、ツールが言う）。付けなかったのと同じなら undefined。 */
function valueOf(raw: string, shape: unknown): unknown {
  const types = typesOf(shape);
  const text = raw.trim();
  // 外のツールの付けない引数は、null を書ける形で見せている（`nullableOptional`）。文字の "null" として、相手に送らない
  if ((text === 'null' || text === 'None') && allowsNull(shape)) return null;
  if (types.includes('string')) return isRecord(shape) && Array.isArray(shape.enum) ? text : raw;
  // 型の書いていない引数は、入れ物か並びに見えるときだけ JSON として読む
  if (types.length === 0 && !(isRecord(shape) && /^[[{]/.test(text))) return raw;
  if (text === '' || text === 'null' || text === 'None') return undefined;
  if (types.includes('boolean') && /^(?:true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  const parsed = tryParse(text);
  return parsed === undefined ? raw : parsed;
}

const XML_OPEN = /(?:<tool[_▁]call>\s*)?<function=([^>\n]+)>\n?/g;
const XML_PARAMETER = /\s*<parameter=([^>\n]+)>\n?/y;
/** 引数の終わり。次の引数か、呼び出しの終わりが続く物だけを見る（書き込む中身に、同じ綴りが在りうる）。引数だけを閉じ忘れた物も受ける。 */
const XML_PARAMETER_END = /\n?<\/parameter>(?=\s*(?:<parameter=|<\/function>|<\/tool[_▁]call>|$))|(?=\n<\/function>\s*(?:<\/tool[_▁]call>|$))/g;
const XML_CLOSE = /\s*(?:<\/function>\s*<\/tool[_▁]call>|<\/function>|<\/tool[_▁]call>)/y;

/** `from` から読めれば、その結果と、読み終えた所を返す。 */
function readAt(pattern: RegExp, text: string, from: number): { m: RegExpExecArray; end: number } | undefined {
  pattern.lastIndex = from;
  const m = pattern.exec(text);
  return m ? { m, end: m.index + m[0].length } : undefined;
}

export interface XmlCall {
  name: string;
  /** 呼び出しの始まり、名前を読み終えた所、呼び出しを読み終えた所（文字の位置）。 */
  start: number;
  body: number;
  end: number;
  /** 引数。最後まで読めなかった呼び出しには無い。 */
  args?: Record<string, unknown>;
}

/**
 * Qwen の XML の形の呼び出し（`<tool_call><function=名前><parameter=鍵>値</parameter></function></tool_call>`）を、`from` から 1 つ読む。
 *
 * 値は、ツールの定義の型で読む。文字の引数は、書いたまま受ける（JSON として読むと、`"Hello, "` の引用符が外れ、`123` が数になって、
 * 直す場所に当たらなかった）。`cut` は、言い終える前に切れたか（閉じていない呼び出しは、まだ続きが在りうる）。
 */
export function readXmlCall(text: string, tools: readonly ToolShape[], { from = 0, cut = false } = {}): XmlCall | undefined {
  const open = readAt(XML_OPEN, text, from);
  if (!open) return undefined;
  const name = open.m[1]!.trim();
  const unread: XmlCall = { name, start: open.m.index, body: open.end, end: text.length };
  const given = tools.find((t) => t.name === name)?.parameters;
  const schema = isRecord(given) ? given : undefined;
  const shapes = isRecord(schema?.properties) ? schema.properties : {};
  const args: Record<string, unknown> = {};
  let at = open.end;
  for (let p = readAt(XML_PARAMETER, text, at); p; p = readAt(XML_PARAMETER, text, at)) {
    const end = readAt(XML_PARAMETER_END, text, p.end);
    if (!end) return unread;
    const key = p.m[1]!.trim();
    const value = valueOf(text.slice(p.end, end.m.index), shapes[key]);
    if (value !== undefined) args[key] = value;
    at = end.end;
  }
  const close = readAt(XML_CLOSE, text, at);
  // 閉じる記号を書き忘れて言い終えた物は、引数が全部そろっていれば受ける
  if (!close && (cut || text.slice(at).trim() !== '')) return unread;
  return { ...unread, end: close?.end ?? text.length, args: dropNullOptional(args, schema) };
}

/** XML の形の呼び出しを全部抜き出す。読めない物と、ツールに無い名前は、本文に残す。 */
function extractXmlCalls(text: string, tools: readonly ToolShape[], known?: (name: string) => boolean): Salvage {
  const calls: SalvagedCall[] = [];
  let rest = '';
  let at = 0;
  for (let got = readXmlCall(text, tools); got; got = readXmlCall(text, tools, { from: at })) {
    const taken = got.args && (!known || known(got.name)) ? { name: got.name, args: got.args } : undefined;
    const next = taken ? got.end : got.body;
    rest += text.slice(at, taken ? got.start : next);
    if (taken) calls.push(taken);
    at = next;
  }
  return { text: rest + text.slice(at), calls };
}

/**
 * 本文からツール呼び出しを抜き出す。
 * 抜き出せた分だけを本文から取り除き、残りは人に見せる。`tools` は、XML の形の引数を読むための定義。
 */
export function extractToolCalls(text: string, known?: (name: string) => boolean, tools: readonly ToolShape[] = []): Salvage {
  /*
   * **考えの中は呼び出しではない。**`<think>` の中で「例えば … と書ける」と書いた形を本物の呼び出しとして拾い、実行に回していた。
   * 考えの部分（閉じないまま終わったものは終わりまで）は、呼び出しを探す前に外し、本文にも残さない
   */
  const thinking = /<think>[\s\S]*?(?:<\/think>|$)/g;
  if (thinking.test(text)) {
    const inner = extractToolCalls(text.replace(thinking, ''), known, tools);
    return { text: inner.calls.length > 0 ? inner.text : text.replace(thinking, '').trim(), calls: inner.calls };
  }
  // Qwen の XML の形。JSON の形しか読まず、呼び出しにならないまま生の記述が本文に出ていた
  const xml = extractXmlCalls(text, tools, known);
  if (xml.calls.length > 0) {
    const tail = extractToolCalls(xml.text, known, tools);
    return { text: tail.calls.length > 0 ? tail.text : tidy(xml.text), calls: [...xml.calls, ...tail.calls] };
  }
  const calls: SalvagedCall[] = [];
  let out = '';
  let i = 0;

  while (i < text.length) {
    const start = text.indexOf('{', i);
    if (start < 0) { out += text.slice(i); break; }

    const json = sliceJsonObject(text, start);
    const parsed = json ? toCall(tryParse(json)) : undefined;
    // ツールに無い名前は呼び出しと見ない（`{"name":"demo","version":"1.0.0"}` のような答えの中の JSON を、呼び出しとして拾って消していた）
    const call = parsed && (!known || known(parsed.name)) ? parsed : undefined;
    if (!json || !call) {
      out += text.slice(i, start + 1);
      i = start + 1;
      continue;
    }

    calls.push(call);
    // 呼び出しより前の本文は残す。飾り（<tool_call> や ```json）だけを落とす。
    out = stripWrapperBefore(out + text.slice(i, start));
    i = skipWrapperAfter(text, start + json.length);
  }

  return { text: calls.length > 0 ? tidy(out) : text, calls };
}

const BEFORE = /(?:<tool[_▁]call>|```(?:json|tool_call)?|<\|tool_calls_begin\|>)\s*$/;
const AFTER = /^\s*(?:<\/tool[_▁]call>|```|<\|tool_calls_end\|>)/;

function stripWrapperBefore(s: string): string {
  return s.replace(BEFORE, '');
}

function skipWrapperAfter(text: string, from: number): number {
  const m = AFTER.exec(text.slice(from));
  return from + (m ? m[0].length : 0);
}

/** 呼び出しを抜いた跡の、余った空白と空行を整える。 */
function tidy(s: string): string {
  // 配列で並べた呼び出しを抜いた跡（`[,]`）も落とす
  const t = s.replace(/\[\s*(?:,\s*)+\]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return t === '[]' ? '' : t;
}

/**
 * 流れてくる本文の関所。
 *
 * 呼び出しらしき記述が始まったら、そこから先は溜めておく。
 * 途中まで出してしまうと、画面に生の JSON の断片が残る。
 */
export class ToolTextFilter {
  #held = '';
  #holding = false;
  /** 考えの中（`<think>` の後、`</think>` の前）。中は表に出さず、呼び出しも探さない */
  #thinking: string | undefined;

  /** いま表に出してよい分を返す。 */
  push(delta: string): string {
    if (this.#thinking !== undefined) {
      this.#thinking += delta;
      const close = this.#thinking.indexOf('</think>');
      if (close < 0) return '';
      const rest = this.#thinking.slice(close + '</think>'.length);
      this.#thinking = undefined;
      return this.push(rest);
    }
    if (this.#holding) { this.#held += delta; return ''; }

    const combined = this.#held + delta;
    const at = firstOpener(combined);
    // 考えが呼び出しより先に始まったら、そこから先は考えとして溜めて捨てる（考えの中の呼び出しの形を拾っていた）
    const think = combined.indexOf('<think>');
    if (think >= 0 && (at < 0 || think < at)) {
      this.#held = '';
      this.#thinking = '';
      return combined.slice(0, think) + this.push(combined.slice(think + '<think>'.length));
    }
    if (at < 0) {
      // 記述の始まりが、次の切れ端にまたがっているかもしれない。
      const keep = danglingPrefixLength(combined);
      this.#held = keep > 0 ? combined.slice(combined.length - keep) : '';
      return combined.slice(0, combined.length - keep);
    }

    this.#holding = true;
    this.#held = combined.slice(at);
    return combined.slice(0, at);
  }

  /** 終わり。溜めた分から呼び出しを拾い、残った本文を返す。`known` を渡すと、ツールに在る名前だけを拾う。`tools` は引数を読むための定義。 */
  end(known?: (name: string) => boolean, tools?: readonly ToolShape[]): Salvage {
    const held = this.#held;
    this.#held = '';
    this.#holding = false;
    // 閉じないまま終わった考えは、捨てる
    this.#thinking = undefined;
    if (held === '') return { text: '', calls: [] };
    return extractToolCalls(held, known, tools);
  }

  /** 溜めている分をそのまま吐き出す。拾わずに見せると決めたとき用。 */
  drain(): string {
    const held = this.#held;
    this.#held = '';
    this.#holding = false;
    return held;
  }
}

function firstOpener(s: string): number {
  return s.search(OPENER);
}

/** 末尾が、記述の始まりの途中かもしれない長さ。 */
function danglingPrefixLength(s: string): number {
  // `{` のあとに空白だけ、あるいは `{ "` の手前まで来ている場合。
  const brace = /\{\s*$/.exec(s);
  if (brace) return brace[0].length;

  const max = Math.max(...OPENER_LITERALS.map((o) => o.length)) - 1;
  for (let len = Math.min(max, s.length); len > 0; len -= 1) {
    const tail = s.slice(s.length - len);
    if (OPENER_LITERALS.some((o) => o.startsWith(tail))) return len;
  }
  return 0;
}
