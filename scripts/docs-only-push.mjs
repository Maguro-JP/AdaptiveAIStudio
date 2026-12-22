/**
 * 文書だけの push を、そのまま出さない。
 *
 * ci.yml の `paths-ignore` は **効かない**。GitHub は `pull_request` の
 * path 判定を「PR 全体の差分（head と base）」で行うので、PR に一度でも
 * コードが入っていれば、そのあと文書だけを押しても当たらない。
 * この repo は push では回さないため、**開いている PR への文書だけの
 * push は毎回 1 回ぶん枠を食う**（実際に食った。docs/HANDOFF.md の
 * 1 ファイルだけのコミットで run が立った）。
 *
 * 通り道は二つ。次のコードの push にまとめるか、`[skip ci]` を付けて
 * 「今回は回さない」と自分で言うか。どちらも一行で済む。
 *
 * 逆の形も止める（`skippedCodePush`）。先頭のコミットに合図が在ると、GitHub は push の回も
 * pull_request の回も起こさない。コードのコミットの後ろに合図の付いた報告のコミットを積んで押し、
 * チェックが 0 件のままコードが PR に載った（2026-12-14）。
 */

/** ci.yml の paths-ignore と同じ並び。片方だけ直すと食い違う。 */
const DOCS = [
  (f) => f.endsWith('.md'),
  (f) => f.startsWith('docs/'),
  (f) => f === '.gitignore',
  (f) => f === '.gitattributes',
  (f) => f.startsWith('.claude/'),
];

/** 文書だけの push に勧める合図。 */
export const SKIP_MARK = '[skip ci]';

/**
 * GitHub が push と pull_request を起こさない合図。コミットのメッセージのどこに在っても効く。
 * 並びはここにだけ置く（`pr-flow.mjs` もここから読む）。
 */
const SKIP_WORDS = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]/i;

/** コミットのメッセージに、CI を飛ばす合図が在るか。 @param {string} message */
export function hasSkipMark(message) {
  return SKIP_WORDS.test(message);
}

/** 文書か。 @param {string} file */
const isDoc = (file) => DOCS.some((is) => is(file));

/**
 * 止める理由を返す。止めなくてよければ undefined。
 *
 * @param {{ files: readonly string[], message: string }} push
 *   files   押す範囲で変わったファイル（repository の根からの path）
 *   message 押す先頭のコミットのメッセージ（題と本文。GitHub が見るのはここだけ）
 * @returns {string | undefined}
 */
export function docsOnlyPush(push) {
  const files = push.files.filter((f) => f.length > 0);
  // 何も変わっていないなら、言うことは無い。
  if (files.length === 0) return undefined;
  if (!files.every(isDoc)) return undefined;
  if (hasSkipMark(push.message)) return undefined;
  return `文書だけの push です（${files.length} ファイル）。このまま出すと CI が 1 回ぶん起きます。\n`
    + `  ・次のコードの push にまとめる\n`
    + `  ・題に ${SKIP_MARK} を足す（git commit --amend）\n`
    + `ci.yml の paths-ignore は、PR に一度でもコードが入っていると当たりません。`;
}

/**
 * コードを、CI を飛ばす合図の付いた先頭で押すなら、止める理由を返す。そうでなければ undefined。
 *
 * @param {{ files: readonly string[], message: string }} push  docsOnlyPush と同じもの
 * @returns {string | undefined}
 */
export function skippedCodePush(push) {
  if (!hasSkipMark(push.message)) return undefined;
  const code = push.files.filter((f) => f.length > 0 && !isDoc(f));
  if (code.length === 0) return undefined;
  return `押す先頭のコミットに CI を飛ばす合図が在り、押す範囲にコードが在ります（${code.length} ファイル。${code[0]} など）。\n`
    + `このまま出すと PR の CI が起きず、押したコードが確かめられないまま PR に載ります。\n`
    + `  ・先頭のコミットのメッセージから合図を外す（git commit --amend）\n`
    + `  ・合図の付いた文書のコミットを先に、コードのコミットを最後に置く`;
}
