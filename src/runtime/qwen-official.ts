/**
 * Qwen3.5・3.6 に、モデルに入っている公式の型（GGUF の `tokenizer.chat_template`）のとおりに会話を読ませ、ツールを呼ばせる。
 *
 * ライブラリ（node-llama-cpp 3.22.5）もこのモデルの型を持っているが、ツールの引数を、全部まとめて 1 つの JSON として書かせる。
 * モデルが学んだのは、引数を 1 つずつ、生の文字で書く形。引用符や改行の入ったコードを JSON の文字列に直して書かせると、
 * 本物の 4B は写し間違え、同じ直しを繰り返した。公式の形では、同じ会話で 1 回で正しく書いた（B-141。2027-01-02）。
 *
 * このモデルでは、ライブラリのツールの仕組み（`functions`）を使わず、ここで 3 つを行う。
 * 1. 会話を、公式の並びの文字にする（`officialParts`）。ツールの定義は、決まりの前に文字で置く（`withTools`）
 * 2. 呼び出しは、ただの文字として書かせる。会話に見せてよい分だけを、出来た端から流す（`CallHold`）
 * 3. 書いた文字から、呼び出しを 1 つ読み取る（`readCall`）。引数の型は、ツールの定義で決める
 */
import { readXmlCall } from '../agent/tool-text.ts';
import type { WrapperLike } from './keep-head.ts';
import type { ToolSpec } from './tool-prompt.ts';

/** 会話の一項目（`inproc.ts` の `toHistory` が組む形。ライブラリが足す、考えごとの項目は書かない）。 */
interface Item { type: string; text?: unknown; response?: readonly unknown[] }
interface PastCall { type: 'functionCall'; name: string; params: unknown; result: unknown }

/** 文字の並びの一切れ。`control` は、モデルの区切りの記号（利用者やツールの文字に同じ綴りが在っても、記号としては読ませない）。 */
export type Part = string | { control: '<|im_start|>' | '<|im_end|>' };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 公式の型の `tojson` と同じ書き方（Python の `json.dumps`。区切りのあとに空白が入る）。 */
export function pyJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(pyJson).join(', ')}]`;
  if (isRecord(value)) return `{${Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${pyJson(v)}`).join(', ')}}`;
  return JSON.stringify(value) ?? 'null';
}

/**
 * ツールの定義。文は、公式の型のまま。公式と同じに、決まり（system）の前に置く（ライブラリは後に置く）。
 * 後に置くと、決まりの末尾（作業場の様子・repo map）が変わるたびに、ツールの定義まで読み直しになる。
 */
export function toolsText(tools: readonly ToolSpec[]): string {
  return [
    '# Tools\n\nYou have access to the following functions:\n\n<tools>',
    ...tools.map((t) => pyJson({ type: 'function', function: t })),
    '</tools>\n\nIf you choose to call a function ONLY reply in the following format with NO suffix:\n',
    '<tool_call>\n<function=example_function_name>\n<parameter=example_parameter_1>\nvalue_1\n</parameter>',
    '<parameter=example_parameter_2>\nThis is the value for the second parameter\nthat can span\nmultiple lines\n</parameter>\n</function>\n</tool_call>\n',
    '<IMPORTANT>\nReminder:',
    '- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags',
    '- Required parameters MUST be specified',
    '- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after',
    '- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls',
    '</IMPORTANT>',
  ].join('\n');
}

/** ツールの定義を、履歴の先頭の決まりの前に足す。決まりの回が無ければ、定義だけの回を置く。 */
export function withTools<T extends Item>(history: readonly T[], tools: readonly ToolSpec[]): (T | { type: 'system'; text: string })[] {
  if (tools.length === 0) return [...history];
  const rules = history[0]?.type === 'system' ? String(history[0].text).trim() : undefined;
  return [{ type: 'system', text: [toolsText(tools), ...(rules ? [rules] : [])].join('\n\n') }, ...history.slice(rules === undefined ? 0 : 1)];
}

/** 引数 1 つの書き方。文字はそのまま、並びと入れ物は JSON、真偽は Python の綴り（`True`。公式の型も、4B が自分で書く文字も、こうなる）。 */
const argText = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? 'True' : 'False') : pyJson(v));

/** 前に書いた呼び出し。読み取れなかった呼び出しは、モデルが書いた文字のまま見せる（`readCall` の `broken`）。 */
function callText(name: string, args: unknown): string {
  if (isRecord(args) && args.__parseError === true) return `<tool_call>\n<function=${name}>\n${String(args.__raw)}`;
  const given = Object.entries(isRecord(args) ? args : {}).filter(([, v]) => v !== null && v !== undefined);
  const lines = given.map(([key, v]) => `<parameter=${key}>\n${argText(v)}\n</parameter>\n`);
  return `<tool_call>\n<function=${name}>\n${lines.join('')}</function>\n</tool_call>`;
}

const START = { control: '<|im_start|>' } as const;
const END = { control: '<|im_end|>' } as const;
/** 返事の始まり。考えごとをさせないときの公式の形で、空の考えごとを先に置く。 */
const ANSWER = 'assistant\n<think>\n\n</think>\n\n';

const isCall = (part: unknown): part is PastCall => isRecord(part) && part.type === 'functionCall';

/**
 * 会話を、公式の並びにする。`nudge` は、ツールの結果のあとに続きを書かせるために `prompt()` へ渡している一言で、並びには入れない。
 *
 * 公式と違えてあるのは 2 つ。どちらも、読んだ分を読み直さないため（このモデルは、KV を途中から消せない）。
 * - 前の問いの返事にも、空の考えごとを残す（公式は、次の問いが来ると外す）。書いたときの並びのまま続けられる
 * - 途中に足した決まり（`carryOver`）は、その場所に、決まりの回として書く（公式は、途中の決まりを受けない）
 */
export function officialParts(history: readonly Item[], nudge: string): Part[] {
  const parts: Part[] = [];
  const turn = (text: string): void => { parts.push(START, text, END, '\n'); };
  const rules: string[] = [];
  let answered = false; // ツールの結果で終わっているか
  history.forEach((item, i) => {
    if (item.type === 'system') { rules.push(String(item.text).trim()); return; }
    if (rules.length > 0) turn(`system\n${rules.splice(0).filter(Boolean).join('\n\n')}`);
    if (item.type === 'user') {
      if (answered && item.text === nudge) return;
      turn(`user\n${String(item.text).trim()}`);
      answered = false;
      return;
    }
    const last = i === history.length - 1;
    const said = (item.response ?? []).filter((p) => typeof p === 'string').join('');
    const calls = (item.response ?? []).filter(isCall);
    answered = calls.length > 0;
    if (answered) {
      turn(`${ANSWER}${said.trim() ? `${said.trim()}\n\n` : ''}${calls.map((c) => callText(c.name, c.params)).join('\n')}`);
      turn(`user${calls.map((c) => `\n<tool_response>\n${String(c.result).trim()}\n</tool_response>`).join('')}`);
      if (last) parts.push(START, ANSWER);
    } else if (last) parts.push(START, `${ANSWER}${said}`);
    else turn(`${ANSWER}${said.trim()}`);
  });
  return parts;
}

/** ライブラリの、会話を文字にする部品。 */
export interface TextParts {
  LlamaText?: ((...values: unknown[]) => unknown) & { fromJSON?: (json: unknown) => { toString: () => string } };
  SpecialTokensText?: new (value: string) => unknown;
}

/** この型のモデル（Qwen3.5・3.6）なら、会話を公式の並びで書かせるように直す。直したら true。 */
export function useOfficial(wrapper: WrapperLike | undefined, lib: TextParts, nudge: string): boolean {
  const original = wrapper?.generateContextState;
  const { LlamaText, SpecialTokensText } = lib;
  if (wrapper?.wrapperName !== 'Qwen' || wrapper.variation !== '3.5' || !original || !LlamaText || !SpecialTokensText) return false;
  // 空の考えごとはこちらが置く。ライブラリに、書き始めを考えごとの続きだと思わせない
  const thought = wrapper.settings?.segments?.thought;
  if (thought) thought.openOnResponseStart = false;
  // 履歴が長くてライブラリが縮めた文は、文字ではなく、ライブラリの形で来る
  const plain = (text: unknown): unknown => (typeof text === 'string' || !LlamaText.fromJSON ? text : LlamaText.fromJSON(text).toString());
  wrapper.generateContextState = (o) => {
    const history = (o.chatHistory as readonly Item[]).map((item) => ('text' in item ? { ...item, text: plain(item.text) } : item));
    const parts = officialParts(history, nudge).map((p) => (typeof p === 'string' ? p : new SpecialTokensText(p.control)));
    return { ...original.call(wrapper, { chatHistory: [{ type: 'model', response: [] }] }), contextText: LlamaText(...parts) as ReturnType<typeof original>['contextText'] };
  };
  return true;
}

export interface Read {
  /** 呼び出しの手前の文。呼び出しが無ければ全部。 */
  said: string;
  /** 読み取れた呼び出し。 */
  call?: { name: string; args: Record<string, unknown> };
  /** 書き始めたが、最後まで読めなかった呼び出し。`raw` は、ツールの名前のあとに書いた文字。途中までの中身は、ツールに渡さない。 */
  broken?: { name: string; raw: string };
}

/**
 * 書いた文字から、最初の呼び出しを読み取る。`cut` は、言い終える前に切れたか（閉じていない呼び出しは、まだ続きが在りうる）。
 * 読むのは 1 つだけ。1 つ書いたら、そこで止めて結果を見せる（ライブラリのツールの仕組みでも、1 回に 1 つだった）。
 */
export function readCall(written: string, tools: readonly ToolSpec[], cut: boolean): Read {
  const got = readXmlCall(written, tools, { cut });
  // 名前を書き終える前に終わった分は、見せても何も伝わらないので落とす
  if (!got) return { said: written.replace(/<tool_call>\s*(?:<f[^>\n]*)?$/, '') };
  const said = written.slice(0, got.start);
  return got.args ? { said, call: { name: got.name, args: got.args } } : { said, broken: { name: got.name, raw: written.slice(got.body) } };
}

const MARKS = ['<tool_call>', '<function='];

/** 出来た端から届く文字のうち、会話に見せてよい分だけを返す。呼び出しが始まったら、そこから先は溜める。 */
export class CallHold {
  #held = '';
  #calling = false;
  readonly #tools: readonly ToolSpec[];

  constructor(tools: readonly ToolSpec[]) { this.#tools = tools; }

  /** 呼び出しを書いている最中か。 */
  get calling(): boolean { return this.#calling; }

  /** 呼び出しを 1 つ、書き終えたか。 */
  get done(): boolean {
    return this.#calling && this.#held.trimEnd().endsWith('</tool_call>') && readCall(this.#held, this.#tools, true).call !== undefined;
  }

  push(delta: string): string {
    this.#held += delta;
    if (this.#calling) return '';
    const starts = MARKS.map((m) => this.#held.indexOf(m)).filter((i) => i >= 0);
    this.#calling = starts.length > 0;
    // 記号の書きかけかもしれない終わりと、呼び出しの前の空行かもしれない空白は、次が来るまで見せない
    const edge = this.#held.lastIndexOf('<');
    const partial = edge >= 0 && MARKS.some((m) => m.startsWith(this.#held.slice(edge)));
    const until = this.#calling ? Math.min(...starts) : partial ? edge : this.#held.length;
    const shown = this.#held.slice(0, until).trimEnd();
    this.#held = this.#held.slice(shown.length);
    return shown;
  }

  /** 終わり。溜めている分から、呼び出しを読み取る。 */
  end(cut: boolean): Read {
    const held = this.#held;
    this.#held = '';
    this.#calling = false;
    return readCall(held, this.#tools, cut);
  }
}
