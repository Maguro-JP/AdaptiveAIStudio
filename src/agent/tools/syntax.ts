/**
 * 書いたあとに、構文を確かめる。壊れていたら、どこがどう壊れているかを 1 行で返す（モデルに返して直させる）。
 *
 * 小さいモデルは、括弧の閉じ忘れや、JSON の最後の余分なカンマを書いたまま「出来ました」と言う。
 * 書いた直後に言えば、その回のうちに直せる。言わなければ、動かすまで誰も気付かない。
 *
 * 見るのは、何も入れ足さずに確かめられるものだけ:
 *   ・JSON（.json）: `JSON.parse`
 *   ・JavaScript（.js .mjs .cjs）: 同梱の Node の `--check`（動かさずに構文だけを見る）
 * ほかの種類は見ない（見ていないものを「正しい」とは言わない。何も足さない）。
 * 確かめそのものが動かせなかったとき（Node を起こせない・時間切れ）も、何も言わない。書き込みは止めない。
 */
import { execFile } from 'node:child_process';
import { extname } from 'node:path';

/** 構文を見る種類か。 */
export function syntaxKind(path: string): 'json' | 'js' | undefined {
  const ext = extname(path).toLowerCase();
  if (ext === '.json') return 'json';
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'js';
  return undefined;
}

/** JSON の誤り。正しければ undefined。空のファイルは誤りとしない（これから書く途中のことがある）。 */
export function jsonProblem(body: string): string | undefined {
  if (body.trim() === '') return undefined;
  try {
    JSON.parse(body.charCodeAt(0) === 0xfeff ? body.slice(1) : body);
    return undefined;
  } catch (e) {
    return oneLine(e instanceof Error ? e.message : String(e));
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** `node --check` の stderr から、行と誤りの文を 1 行にする。 */
export function readNodeCheck(stderr: string): string {
  const lines = stderr.split(/\r?\n/);
  const at = /:(\d+)\s*$/.exec(lines.find((l) => /:\d+\s*$/.test(l)) ?? ''); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
  const err = lines.find((l) => /^\s*\w*Error\b/.test(l)) ?? lines.find((l) => l.trim()) ?? '';
  return oneLine(`${at ? `${at[1]} 行目: ` : ''}${err.trim()}`);
}

/** 構文を待つ上限（ミリ秒）。 */
const CHECK_TIMEOUT_MS = 10_000;

/**
 * 書いたファイルの構文の誤り。正しい・見ない種類・確かめられなかった、はどれも undefined。
 * `node` は試験が別のものを渡す（既定は、いま動いている Node）。
 */
export async function syntaxProblem(abs: string, body: string, node: string = process.execPath): Promise<string | undefined> {
  const kind = syntaxKind(abs);
  if (kind === undefined) return undefined;
  if (kind === 'json') return jsonProblem(body);
  if (body.trim() === '') return undefined;
  return new Promise((resolve) => {
    execFile(node, ['--check', abs], { timeout: CHECK_TIMEOUT_MS, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) return resolve(undefined);
      // 起こせない・時間切れ（終了コードが数でない）は、確かめられなかったものとして黙る
      if (typeof (error as { code?: unknown }).code !== 'number' || (error as { killed?: boolean }).killed) return resolve(undefined);
      const text = String(stderr ?? '');
      // 構文の誤りだけを言う（ほかの理由で落ちたものを、構文の誤りと言わない）
      if (!/SyntaxError/.test(text)) return resolve(undefined);
      resolve(readNodeCheck(text));
    });
  });
}

/** ツールの結果に足す 1 行。 */
export function syntaxNote(shown: string, problem: string): string {
  return `**${shown} は構文が壊れています（${problem}）。**このままでは動きません。read_file で読み直し、壊れた所を直してから先へ進んでください。`;
}
