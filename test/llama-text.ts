/**
 * ライブラリ（node-llama-cpp）の、会話を文字にする部品の代わり。1 文字を 1 トークン（文字の番号）として数える。
 * これを渡した作り物のライブラリでは、Qwen3.5 の型が公式の並びになる（src/runtime/qwen-official.ts）。
 */
class SpecialTokensText {
  readonly value: string;
  constructor(value: string) { this.value = value; }
  toString(): string { return this.value; }
}
const write = (...values: unknown[]) => ({
  values,
  toString: () => values.join(''),
  tokenize: () => [...values.join('')].map((c) => c.codePointAt(0)!) as unknown[],
});

/** 作り物のライブラリに足す 2 つ。 */
export const textParts = { LlamaText: Object.assign(write, { fromJSON: (json: unknown) => write(json) }), SpecialTokensText };
