/** check-github-real.mjs の形。素の JS で書いてあるので、型はここで宣言する。 */

/** 読むだけのツールの名前。検索（search_*）と、書くツールは入っていない。 */
export const READ_ONLY: Set<string>;

/** `owner/name` を読む。形が違えば undefined。 */
export function parseRepo(text: unknown): { owner: string; repo: string } | undefined;

/** 許可してよい呼び出しか。本体の許可の文（`<相手> / <ツール>  <引数>`）から読む。 */
export function decide(
  request: { command?: unknown; [key: string]: unknown } | undefined,
  scope: { owner: string; repo: string },
): { ok: boolean; why: string };
