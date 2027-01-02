/** 画面側の素の JS に、型だけ添える。中身は doing.js が持つ。 */
export const TOOL_VERB: Record<string, string>;
/** いま何を触っているかの、一行。知らない名前はそのまま出す。 */
export function doingText(name: string, summary?: string): string;
/** 待っている間の進み（入力を読んだ割合、答えの何トークン目）。まだ何も届いていなければ空。 */
export function progressText(tokens: number, input?: number): string;
/** 入力を読んでいる間の割合（1〜99）。読んでいない・長さが分からないときは 0。 */
export function readPart(tokens: number, input?: number): number;
