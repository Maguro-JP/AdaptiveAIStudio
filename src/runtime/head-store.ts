/**
 * 読んだツールの定義を、ファイルに残す。アプリを立ち上げ直したあとの最初の頼みで、読み直さないため。
 *
 * `keep-head.ts` のチェックポイントはメモリの中なので、アプリを閉じると消える。次に立ち上げた最初の頼みは、ツールの定義
 * （2,000〜5,000 トークン）を読むところから始まり、GPU の無い機械では、それだけで 1〜2 分待っていた。
 *
 * ここでは、ツールの定義の終わりまで読んだ所の状態（ライブラリの `saveStateToFile`）をファイルに書き、次の起動では、同じ並びの
 * ファイルを読み込む。残すのは、ツールの定義の分だけ。決まり・会話・利用者の文は入らない。
 *
 * 同じ並びかは、トークンの列と、読んだ条件（モデルのファイル・ライブラリ・KV の型など）のハッシュで決める。ライブラリは、別の
 * モデルの状態を読むと落ちうると書いているので、条件が 1 つでも違えば、別のファイルにする。
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isAbsent } from '../harness/put-back.ts';
import type { SequenceLike } from './keep-head.ts';

/** 残しておく数。使った順に新しい物から（ツールの組み合わせ・モデルを替えて戻したときの分。私の推測）。 */
export const KEEP_HEADS = 3;
/** 読むのにこれより短い時間しかかからないなら、ファイルに残さない（GPU のある機械では、読み直す方が早い。私の推測）。 */
export const SAVE_AFTER_MS = 5_000;
/** 空きがこれより少ないディスクには書かない（私の推測）。 */
const SPARE_BYTES = 2 * 1024 ** 3;

const STATE = '.state';
const NOTE = '.json';

export interface HeadStore {
  /** 同じ並びのファイルが在れば、口に読み込む。読み込めたら true。読めなかったときは、口を空にして false。 */
  load: (seq: SequenceLike, tokens: readonly unknown[]) => Promise<boolean>;
  /** いまの口の状態（ちょうど `tokens` まで読んだ所）を残す。`readMs` は、そこまで読むのにかかった時間。 */
  save: (seq: SequenceLike, tokens: readonly unknown[], readMs: number) => Promise<void>;
}

interface Note { bytes: number; sha256: string; tokens: number }

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** 無いだけなら `otherwise`。読めないほかの理由は、呼ぶ側へ投げる。 */
const orAbsent = <T>(otherwise: T) => (e: unknown): T => { if (isAbsent(e)) return otherwise; throw e; };
const timeOf = (path: string): Promise<number> => stat(path).then((s) => s.mtimeMs).catch(orAbsent(0));

async function digestOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const piece of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(piece as Buffer);
  return hash.digest('hex');
}

/** 消す。消せなかったら、その理由を返す（呼ぶ側が記録に出す）。 */
async function drop(...paths: string[]): Promise<string> {
  const failed = (await Promise.allSettled(paths.map((p) => rm(p, { force: true })))).filter((r) => r.status === 'rejected');
  return failed.length === 0 ? '' : `。消せなかったファイルがあります（${failed.map((r) => reason(r.reason)).join('、')}）`;
}

/** フォルダの中を、覚え書きのある物（使った時刻つき）と、覚え書きの無い物（書いている途中か、途中で止まった物）に分ける。 */
async function shelved(dir: string): Promise<{ whole: { base: string; at: number }[]; partial: string[] }> {
  const names = await readdir(dir).catch(orAbsent<string[]>([]));
  const bases = names.filter((n) => n.endsWith(NOTE)).map((n) => n.slice(0, -NOTE.length));
  return {
    whole: await Promise.all(bases.map(async (n) => ({ base: join(dir, n), at: await timeOf(join(dir, n + NOTE)) }))),
    partial: names.filter((n) => !bases.some((b) => n === b + NOTE || n === b + STATE)).map((n) => join(dir, n)),
  };
}

/** 新しい物から `KEEP_HEADS` 個だけ残す。途中で止まって残った物も、1 時間より古ければ消す（新しい物は、別の本体が書いている最中かもしれない）。 */
async function prune(dir: string): Promise<string> {
  const { whole, partial } = await shelved(dir);
  const old = whole.sort((a, b) => b.at - a.at).slice(KEEP_HEADS).flatMap((h) => [h.base + STATE, h.base + NOTE]);
  const times = await Promise.all(partial.map(timeOf));
  return drop(...old, ...partial.filter((_, i) => Date.now() - times[i]! > 60 * 60 * 1000));
}

/** `before` より前に使ったきりのファイル（`npm run clean` が挙げる）。使うたびに新しくなるのは覚え書きの時刻なので、状態の古さもそちらで見る。 */
export async function staleHeads(dir: string, before: number): Promise<{ path: string; bytes: number; at: number }[]> {
  const { whole, partial } = await shelved(dir);
  const all = [
    ...whole.flatMap((h) => [STATE, NOTE].map((end) => ({ path: h.base + end, at: h.at }))),
    ...await Promise.all(partial.map(async (path) => ({ path, at: await timeOf(path) }))),
  ].filter((f) => f.at < before);
  return Promise.all(all.map(async (f) => ({ ...f, bytes: await stat(f.path).then((s) => s.size).catch(orAbsent(0)) })));
}

/** `conditions` は、読んだ条件（モデルのファイル・ライブラリ・KV の型など）。1 つでも変われば、前のファイルは使わない。 */
export function headStore(o: {
  dir: string; conditions: unknown; saveAfterMs?: number; onLog?: (line: string) => void;
}): HeadStore {
  const conditions = JSON.stringify(o.conditions);
  const baseOf = (tokens: readonly unknown[]): string =>
    join(o.dir, createHash('sha256').update(`${conditions}\n${tokens.join(',')}`).digest('hex').slice(0, 32));
  /** 一度書けなかったら、この本体では書かない（頼みのたびに同じ失敗で待たせない）。 */
  let writable = true;

  return {
    async load(seq, tokens) {
      if (!seq.loadStateFromFile || !seq.clearHistory) return false;
      const base = baseOf(tokens);
      const began = performance.now();
      try {
        const text = await readFile(base + NOTE, 'utf8').catch(orAbsent(''));
        if (text === '') return false;
        const note = JSON.parse(text) as Partial<Note> | null;
        // 途中で切れた・書き換わったファイルを渡さない。違う中身でも読めてしまうと、答えだけがおかしくなり、理由が分からない
        if ((await stat(base + STATE)).size !== note?.bytes || await digestOf(base + STATE) !== note.sha256) throw new Error('書いたときと中身が違います');
        await seq.loadStateFromFile(base + STATE, { acceptRisk: true });
        const held = seq.contextTokens ?? [];
        if (held.length !== tokens.length || held.some((t, i) => t !== tokens[i])) throw new Error('読み込んだ並びが違います');
      } catch (e) {
        await seq.clearHistory();
        o.onLog?.(`残してあったツールの定義を使えませんでした（${reason(e)}）。読み直します${await drop(base + STATE, base + NOTE)}`);
        return false;
      }
      o.onLog?.(`ツールの定義（${tokens.length} トークン）を、前に読んだ分から戻しました（${((performance.now() - began) / 1000).toFixed(1)} 秒）`);
      const now = new Date();
      // 使った順に残すため。付けられなくても、読み込みは済んでいる
      await utimes(base + NOTE, now, now).catch((e: unknown) => o.onLog?.(`使った時刻を付けられませんでした（${reason(e)}）`));
      return true;
    },

    async save(seq, tokens, readMs) {
      if (!writable || !seq.saveStateToFile || readMs < (o.saveAfterMs ?? SAVE_AFTER_MS)) return;
      const base = baseOf(tokens);
      const temp = `${base}.${randomUUID()}.tmp`;
      try {
        await mkdir(o.dir, { recursive: true });
        const disk = await statfs(o.dir);
        if (disk.bavail * disk.bsize < SPARE_BYTES) throw new Error('ディスクの空きが足りません');
        await seq.saveStateToFile(temp);
        const note: Note = { bytes: (await stat(temp)).size, sha256: await digestOf(temp), tokens: tokens.length };
        // 状態を先に、覚え書きを後に置く。間で落ちても、覚え書きの無い状態は読まれない
        await rename(temp, base + STATE);
        await writeFile(base + NOTE, JSON.stringify(note));
        const left = await prune(o.dir).catch((e: unknown) => `。古い分を片づけられませんでした（${reason(e)}）`);
        o.onLog?.(`ツールの定義（${tokens.length} トークン）を、次の起動のために残しました（${Math.max(1, Math.round(note.bytes / 1024 ** 2))}MB）${left}`);
      } catch (e) {
        writable = false;
        o.onLog?.(`ツールの定義を、次の起動のために残せませんでした（${reason(e)}）。次の起動の最初の頼みで、読み直します${await drop(temp)}`);
      }
    },
  };
}
