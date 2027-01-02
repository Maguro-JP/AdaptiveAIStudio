/**
 * ツールを続けて呼ぶ会話を、モデルが学んだ並びで書かせる。
 *
 * 会話を文字にするのは、ライブラリ（node-llama-cpp）の型（ChatWrapper）です。そのまま使うと、ツールの結果のあとの並びが、
 * モデルに入っている公式の型（GGUF の `tokenizer.chat_template`）と 3 つ違った（Qwen3.5 の 4B で、2 つの出力を並べて見た。2027-01-02）。
 * - 結果が、引用符で囲んだ 1 行の文字になる（改行は `\n`、タブは `\t`、引用符は `\"`）。公式の型は、そのまま書く。
 *   ファイルを読んだ結果を 1 行の文字列として読まされたモデルは、直す場所を写し間違える（B-139）
 * - 結果のあとに、続きを促す利用者の一言が入る。ライブラリの `prompt()` は人の言葉を必ず要るので、こちらが足していた。
 *   公式の型には無い。4B は、その一言をそのまま答えとして返した（B-140）
 * - その一言や、足した決まりの前に、空の返事が入る
 *
 * 直すのは、並びを作る所（`generateContextState`）1 つ。入力の長さを数える所（`inputTokens`）も、頭を残す所（`keepHead`）も、
 * ライブラリの生成も、同じ所を通る。渡す履歴の形は変えないので、型を直せない相手では、今までどおり一言が効く。
 *
 * Qwen3.5・3.6 は、会話を丸ごと公式の型で書くので、ここを通らない（`qwen-official.ts`）。通るのは、ライブラリの型で呼ばせる、ほかのモデル。
 */
import type { WrapperLike } from './keep-head.ts';

interface Item { type: string; text?: unknown; response?: readonly unknown[] }

/** 空の返事。Qwen の型は、ツールの結果で終わる回を閉じるときに、次の回の始まりを書いてから閉じる。 */
const EMPTY_TURN = '<|im_start|>assistant\n<|im_end|>\n';

const isCall = (part: unknown): boolean =>
  typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'functionCall';
const endsWithCall = (item: Item | undefined): boolean => item?.type === 'model' && isCall(item.response?.at(-1));

/**
 * 結果のあとの促しの一言を外し、前後の返事を 1 つの続きにする（ライブラリが、自分でツールを続けて呼ばせるときの形）。
 * 続きの最初の呼び出しには、別の回の呼び出しだと付ける。付けないと、並べて呼んだ物として 1 つの返事にまとめて書かれる。
 */
export function joinToolTurns(history: readonly unknown[], nudge: string): unknown[] {
  const out: Item[] = [];
  for (const item of history as readonly Item[]) {
    // 一言の手前に、足した決まり（system）が在ることがある
    if (item.type === 'user' && item.text === nudge && endsWithCall(out.findLast((i) => i.type !== 'system'))) continue;
    const before = out.at(-1);
    if (item.type === 'model' && before && endsWithCall(before)) {
      const response = [...item.response ?? []];
      const first = response.findIndex(isCall);
      if (first >= 0) response[first] = { ...(response[first] as object), startsNewChunk: true };
      out[out.length - 1] = { ...before, response: [...before.response ?? [], ...response] };
      continue;
    }
    out.push(item);
  }
  return out;
}

/** 記号の並びから、空の返事を除く。利用者やツールの文字は、ただの文字列で来るので触らない。 */
function withoutEmptyTurns(text: unknown): unknown {
  const t = text as { mapValues?: (map: (value: unknown) => unknown) => unknown };
  if (typeof t.mapValues !== 'function') return text;
  return t.mapValues((value) => {
    const mark = value as { value?: unknown; constructor: new (text: string) => unknown };
    if (typeof value !== 'object' || value === null || typeof mark.value !== 'string' || !mark.value.includes(EMPTY_TURN)) return value;
    return new mark.constructor(mark.value.replaceAll(EMPTY_TURN, ''));
  });
}

/**
 * 型を、ツールを続けて呼ぶ会話が公式の並びになるように直す。直したら true。
 * `nudge` は、結果のあとに続きを書かせるために `prompt()` へ渡している一言。
 */
export function shapeToolTurns(wrapper: WrapperLike | undefined, nudge: string): boolean {
  const original = wrapper?.generateContextState;
  if (!wrapper || !original) return false;
  const qwen = wrapper.wrapperName === 'Qwen';
  // 結果の文字をそのまま書く選択。ライブラリが Qwen の型に持っている（公開していない口。無ければ何も変わらない）
  if (qwen && typeof wrapper._flatFunctionResultString === 'boolean') wrapper._flatFunctionResultString = true;
  wrapper.generateContextState = (o) => {
    const state = original.call(wrapper, { ...o, chatHistory: joinToolTurns(o.chatHistory, nudge) });
    return qwen ? { ...state, contextText: withoutEmptyTurns(state.contextText) as typeof state.contextText } : state;
  };
  return true;
}
