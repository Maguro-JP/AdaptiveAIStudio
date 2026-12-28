/**
 * 別のプロセスとの間で、同じファイルへの「読み直して合わせて書く」を一つずつにする錠。
 *
 * 同じプロセスの中は `inOrder` で並ぶ。ところが画面（server）と端末（CLI）は別々に読み込んで持つので、
 * 両方がほぼ同時に読み直すと、後から付け替えた方が先の書き込みを知らないまま上書きした
 * （却下した提案が開いたまま戻る、済ませた当番がもう一度「やるべき」になる）。
 *
 * - 取る: `<名前>.lock` を排他で作る（`wx`）。在れば少し待って取り直す。
 * - 古い錠: 作られてから `staleMs` を過ぎたものは、落ちたプロセスが残したものとして消して取り直す。
 *   中でするのは小さなファイルを読んで書くだけなので、既定の 5 秒を超えて持つことは無い。
 *   古さは、錠の更新時刻と今の差に加えて、同じ錠を見続けた長さ（単調な時計）でも見る。
 * - 取れない: `timeoutMs`（既定 2 秒）待っても取れなければ投げる。画面の採否はこの間返らないので、長くしない。呼ぶ側は「書けなかった」として扱う（黙って上書きしない）。
 * - 返す: 自分が作った錠のときだけ消す（古いとして消された後に、ほかが取り直した錠を消さない）。
 */
import { mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { steadyNow } from './clock.ts';

/** 待っても錠を取れなかった。中身は何も変えていない。 */
export class FileLockBusy extends Error {}

export interface FileLockOptions {
  /** これより古い錠は残骸として消す。 */
  staleMs?: number;
  /** これだけ待っても取れなければ投げる。 */
  timeoutMs?: number;
}

export async function withFileLock<T>(path: string, run: () => Promise<T>, opts: FileLockOptions = {}): Promise<T> {
  const lock = `${path}.lock`;
  const token = `${process.pid} ${randomUUID()}`;
  await acquire(lock, token, opts.staleMs ?? 5_000, opts.timeoutMs ?? 2_000);
  try {
    return await run();
  } finally {
    await release(lock, token);
  }
}

/**
 * 錠の古さは、置いた機械の時計で付いた更新時刻と、この機械の時計を比べて出す。Z: の向こうの時計がずれていると、遅れていれば今できた錠を古いと見て消し
 * （二つが同時に書き、後の書き込みが前を消す）、進んでいれば落ちた錠を長く古くないと見た。同じフォルダに仮のファイルを一つ書いて、向こうの時計との
 * ずれを測り、その分を差し引く。測れないときは、ずれを 0 とみなす（前と同じ）
 *
 * 測ったずれは、どちらかの時計が合わせ直されると合わなくなる。この機械の時計が進んだ（か、向こうが戻った）分だけ、ほかが今持っている錠を
 * 古い錠と見て消し、逆の分だけ、落ちた錠を消せなかった。この機械の時計が合わせ直されたとき（機械の時計と単調な時計の差が、測ったときから
 * 1 秒より大きく動いた）と、測ってから `SKEW_KEPT_MS` が過ぎたとき（向こうの時計が合わせ直されたのには、この機械からは気づけない）に、測り直す
 */
const skews = new Map<string, { skew: number; drift: number; at: number }>();
/** 測ったずれを使い続ける長さ。 */
const SKEW_KEPT_MS = 10 * 60_000;

async function skewOf(dir: string): Promise<number> {
  const drift = Date.now() - steadyNow();
  const known = skews.get(dir);
  if (known !== undefined && Math.abs(drift - known.drift) <= 1000 && steadyNow() - known.at < SKEW_KEPT_MS) return known.skew;
  const probe = join(dir, `.clock-${process.pid}-${randomUUID()}`);
  let skew = 0;
  try {
    await writeFile(probe, '');
    skew = Date.now() - (await stat(probe)).mtimeMs;
    skews.set(dir, { skew, drift, at: steadyNow() });
  } catch {
    // 書けない・測れないフォルダ。ずれは 0 とみなし、覚えない（次にまた測る）
    skews.delete(dir);
  }
  try { await unlink(probe); } catch { /* 無い・消せない仮のファイル。中身は空で、錠としては使われない */ }
  return skew;
}

/**
 * 同じ錠を見続けた長さ（単調な時計）。更新時刻が今より先の錠（機械の時計が進んでいた間に置かれ、持ち主が落ちた錠）は、時刻の差では
 * 古さが分からず、時計が追いつくまで消せなかった。`staleMs` より長く見続けた錠は、置かれてからそれ以上経っているので、古い錠として消す
 */
const watched = new Map<string, { id: string; since: number }>();

function watchedTooLong(lock: string, id: string, staleMs: number): boolean {
  const seen = watched.get(lock);
  if (seen?.id !== id) { watched.set(lock, { id, since: steadyNow() }); return false; }
  return steadyNow() - seen.since > staleMs;
}

async function acquire(lock: string, token: string, staleMs: number, timeoutMs: number): Promise<void> {
  // 待つ長さは、単調な時計で数える（機械の時計が戻ると、戻った分だけ待ち続けた）
  const deadline = steadyNow() + timeoutMs;
  for (let tries = 0; ; tries++) {
    try {
      const fh = await open(lock, 'wx');
      try {
        try { await fh.writeFile(token, 'utf8'); } finally { await fh.close(); }
      } catch (e) {
        // 持ち主の書けない錠を残すと、古くなるまで誰も書けない。作った錠を消してから投げる
        await unlink(lock).catch(() => undefined);
        throw e;
      }
      watched.delete(lock);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // まだ一度も書いていない保存先（初めての保存）。フォルダを作って取り直す
      if (code === 'ENOENT' && tries === 0) { await mkdir(dirname(lock), { recursive: true }); continue; }
      // Windows では、消している途中の錠を開こうとすると EPERM になる。在るのと同じく待って取り直す
      if (code !== 'EEXIST' && code !== 'EPERM') throw e;
    }
    const skew = await skewOf(dirname(lock));
    // 同じ錠かは、番号と更新時刻で見分ける。番号は bigint で読む（Windows の番号は 2^53 を超え、数で読むと隣の番号と同じ値に丸められる）
    const held = await stat(lock, { bigint: true }).catch(() => undefined); // no-fake: ignore（無い・見られない錠は、消さずに下の待ちと期限へ回す）
    if (!held) watched.delete(lock);
    // 古い錠は消して取り直す。消せなければ（読み取り専用・掴まれている）、待ちと期限の側へ回す（前は待たずに回り続けた）
    if (held && (Date.now() - Number(held.mtimeMs) - skew > staleMs || watchedTooLong(lock, `${held.ino} ${held.mtimeNs}`, staleMs)) && await unlink(lock).then(() => true, () => false)) {
      watched.delete(lock);
      continue;
    }
    if (steadyNow() >= deadline) throw new FileLockBusy(`ほかのプロセスが ${lock} を持ったままです`);
    await new Promise((r) => setTimeout(r, Math.min(20 * (tries + 1), 200)));
  }
}

async function release(lock: string, token: string): Promise<void> {
  // 一瞬掴まれて読めない（Windows の EBUSY）ときは、少し待って読み直す。読めないまま残した錠は、古くなるまで誰も書けない
  for (let tries = 0; tries < 3; tries++) {
    const now = await readFile(lock, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? '' : undefined));
    if (now !== undefined) {
      if (now === token) await unlink(lock).catch(() => undefined);
      return;
    }
    await new Promise((r) => setTimeout(r, 50 * (tries + 1)));
  }
}
