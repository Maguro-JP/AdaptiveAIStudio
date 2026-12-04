/**
 * コードを書く力の物差し（check-code.mjs）の判定。言い回しではなく、出来たコードを動かした結果で見る。
 *
 * 課題ごとに作業場を 1 つ分ける（`prepare`）。答えのあとで、判定のファイルを作業場に置いて node で動かし、0 で終われば通す（`judgeCode`）。
 * 判定のファイルは課題の前には置かない（モデルに見せない）。時刻も乱数も使わないので、同じ答えなら何度動かしても同じ結果になる。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 判定のファイルの名前。課題のファイルとぶつからない名前にする。 */
export const JUDGE_FILE = 'aas-judge.cjs';

/** 答えの文を置くファイルの名前（答えの文を見る課題の判定が読む）。 */
export const ANSWER_FILE = 'aas-answer.txt';

/** 課題の組。narrow: 狭く切った 1 つの仕事。multi: 何手も続く・複数のファイルにまたがる作業。 */
export const GROUPS = ['narrow', 'multi'];

/** 判定を待つ上限（ミリ秒）。終わらないコード（無限ループ）は落とす。 */
export const JUDGE_TIMEOUT_MS = 20_000;

/** ファイルの組を `dir` に置く（下の階層も作る）。 */
export function putFiles(dir, files) {
  for (const f of files ?? []) {
    const at = join(dir, f.file);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, f.content);
  }
}

/** 課題の作業場を空にして作り、前に置くファイル（setup）を置く。 */
export function prepare(dir, check) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  putFiles(dir, check.setup);
}

/** 落ちた理由の 1 行（assert の文か、最初の意味のある行）。 */
function firstLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // 誤りの名前の付いた行（`AssertionError [ERR_ASSERTION]: …`・`SyntaxError: …`）を先に。場所の行（`node:assert:150`）は理由にならない
  const hit = lines.find((l) => /^\w*Error\b/.test(l)) ?? lines.find((l) => /を出していません/.test(l)) ?? lines[0] ?? '';
  return hit.slice(0, 200);
}

/**
 * 作業場の今の中身を判定する。返すのは { ok, why }。
 * 判定のファイルは動かしたあとに消す（次の課題・やり直しに残さない）。
 */
export function judgeCode(dir, check, node = process.execPath) {
  const file = join(dir, JUDGE_FILE);
  writeFileSync(file, check.judge);
  try {
    const r = spawnSync(node, [file], { cwd: dir, encoding: 'utf8', timeout: JUDGE_TIMEOUT_MS, windowsHide: true });
    if (r.error) return { ok: false, why: r.error.code === 'ETIMEDOUT' ? `判定が ${JUDGE_TIMEOUT_MS / 1000} 秒で終わりませんでした` : `判定を動かせませんでした: ${r.error.message}` };
    if (r.status === 0) return { ok: true, why: '判定が通りました' };
    return { ok: false, why: `判定が落ちました: ${firstLine(r.stderr || r.stdout) || `終了 ${r.status}`}` };
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * 一覧を読んで、形を確かめる（id・頼み・判定・組が在る）。
 * `fallbackGroup` は、組の書いていない課題の組（その回だけ足す自分の一覧のため。既定の一覧には渡さない）。
 */
export function readChecks(json, fallbackGroup) {
  const list = JSON.parse(json).checks;
  for (const c of list) {
    if (fallbackGroup && c.group === undefined) c.group = fallbackGroup;
    if (!c.id || !c.ask || !c.judge) throw new Error(`課題の形が違います: ${JSON.stringify(c).slice(0, 80)}`);
    if (!GROUPS.includes(c.group)) throw new Error(`課題の組（group）が narrow でも multi でもありません: ${c.id}`);
  }
  return list;
}

/**
 * 課題ごとの通った回数の表（`== 表 <id>: k/n`）。何回か回したときに出す。
 * 回していない回（途中で落ちた）は、通っていないものとして数える（分母は回すと決めた回数）。
 */
export function table(results, ids, runs) {
  return ids.map((id) => `== 表 ${id}: ${results.filter((r) => r.id === id && r.ok).length}/${runs}`);
}

/**
 * 組ごとの通った数（`{ narrow: { passed, total }, multi: { passed, total } }`）。
 * 分母は、その組の課題の数 × 回すと決めた回数（回していない回は、通っていないものとして数える）。
 */
export function groupCounts(results, checks, runs = 1) {
  const out = {};
  for (const g of GROUPS) {
    const ids = new Set(checks.filter((c) => c.group === g).map((c) => c.id));
    out[g] = { passed: results.filter((r) => ids.has(r.id) && r.ok).length, total: ids.size * runs };
  }
  return out;
}

/** 数字の 1 行（`== 結果: n/m`）。 */
export function summary(results, total) {
  return `== 結果: ${results.filter((r) => r.ok).length}/${total}`;
}
