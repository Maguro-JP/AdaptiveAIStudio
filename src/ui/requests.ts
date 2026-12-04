/**
 * スマホから出した頼みの記録（docs/PHONE.md の「頼み」）。
 *
 * スマホは閉じる・眠る・電波が切れる。頼みを出した頁が閉じても PC の本体は進めるので、開き直したときに
 * 「どれが待ち・作業中・終わった・止まった」と、答えと変えたファイルを見られるように、本体の側で記録する。
 *
 * - 頼みは普通の会話として送る（`/api/send` と同じ道）。承認・守りの規則・検問は何も変えない
 * - 進み具合は、画面へ流す出来事（`UiServer.broadcast`）を横から見て書く。送りの道の中には手を入れない
 * - 記録は `state/requests.json` に置く。本体を起こし直したとき、途中だった頼みは「止まった」にする
 *   （走っていないものを「作業中」と見せない）
 * - 本体の都合で止まった頼み（落ちた・起こし直した・確かめが通らなかった）は、本体がやり残しとして手が空いたら続ける。
 *   やり残しには、どの頼みの回から出たかを書く（呼び手が `ownerOf` で引く）。そのやり残しが在る間は一覧に `resumes` を付け
 *   （呼び手がやり残しを見て渡す）、その続きが始まったら作業中に戻す（`resumed`）。会話だけで結びつけない（PC の画面で
 *   同じ会話を続けて出たやり残しを、終わった頼みの続きと取り違える）。
 *   人が止めた頼み（スマホの「止める」・PC の ■）は、やり残しにしない（呼び手が `runningIn` で見分ける）
 *
 * 状態の名前（waiting・working・done・stopped）は機械が読む合図。画面が日本語に直す。
 */
import { randomBytes } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { writeWhole } from '../core/journal-file.ts';

export type RequestState = 'waiting' | 'working' | 'done' | 'stopped';
/** 止まったわけの種類。user は「止める」を押した、cancelled は PC の画面でまとめて止めた、restart は本体が止まった。 */
export type StopCause = 'user' | 'cancelled' | 'failed' | 'restart';

export interface ChangedFile { path: string; added: number; removed: number; created: boolean }

export interface RequestEntry {
  id: string;
  /** 頼んだ文（打った分）。 */
  text: string;
  conversationId: string;
  state: RequestState;
  askedAt: string;
  startedAt?: string;
  endedAt?: string;
  /** 最後に出た答え（ツールを使ったあとに書いた分）。 */
  answer: string;
  /** 使ったツールの要約。新しい方から数えて `KEPT_STEPS` 個まで。 */
  steps: string[];
  files: ChangedFile[];
  /** 止まったわけ（人が読む文）。 */
  why?: string;
  cause?: StopCause;
  /** 確かめ（試験）が通ったか。確かめを回していなければ無い。 */
  verified?: boolean;
  /** やり直しの元の頼み。 */
  retryOf?: string;
}

/** 記録する数。古い終わった頼みから落とす（途中のものは落とさない）。 */
export const KEPT_REQUESTS = 100;
export const KEPT_STEPS = 30;
export const KEPT_FILES = 200;
/** 文と答えの上限（字）。記録を際限なく大きくしない。 */
export const MAX_TEXT = 4000;
export const MAX_ANSWER = 20_000;
/** 答えの流れで「変わった」を知らせる間隔。一字ごとには知らせない。 */
const TEXT_NOTIFY_MS = 700;

const STOPPED_WITH_APP = 'PC の本体が止まったので、途中で止まりました';
const REQUEST_ID = /^r[a-z0-9]{6,40}$/;
export const isRequestId = (v: unknown): v is string => typeof v === 'string' && REQUEST_ID.test(v);

const STATES: readonly RequestState[] = ['waiting', 'working', 'done', 'stopped'];
const open = (e: RequestEntry): boolean => e.state === 'waiting' || e.state === 'working';
/** 人が止めた頼み。本体が自分から続けても、作業中に戻さない（止めたものを勝手に動いていると見せない）。 */
const stoppedByPerson = (e: RequestEntry): boolean => e.state === 'stopped' && (e.cause === 'user' || e.cause === 'cancelled');
const STOPPED_RESUME = 'スマホで「止める」を押しました（PC は続きを始めません）';

/** 終わり方（`settled.reason`）を、止まったわけの文に直す。 */
function whyOf(reason: string | undefined, detail: string | undefined): string {
  const head = reason === 'maxTurns' ? '手数の上限に達したので止まりました'
    : reason === 'noProgress' ? '進まなくなったので止まりました'
    : reason === 'failed' ? 'うまくいかずに止まりました'
    : '始められずに止まりました';
  return detail ? `${head}（${detail.slice(0, 300)}）` : head;
}

/**
 * 走っている（走り出しを待っている）頼みの途中の様子。`stopAsked` はスマホの「止める」、`cancelAsked` は PC の画面の ■（まとめて止める）が、
 * 走り出す前に押されたこと。走り出した所で呼び手に止めさせる（`observe` の戻り値）。
 */
interface Running {
  fresh: boolean; settled?: { reason: string; verified: boolean; checked?: string }; detail?: string; error?: string;
  stopAsked?: boolean; cancelAsked?: boolean;
}

export class Requests {
  readonly #file: string | undefined;
  readonly #now: () => number;
  #list: RequestEntry[];
  /** 走っている頼みの、記録に置かない途中の様子。 */
  readonly #running = new Map<string, Running>();
  #onChange: (() => void) | undefined;
  /** 記録を書けなかったときに言う先（黙って失わない）。同じわけは続けて言わない。 */
  #onProblem: ((why: string) => void) | undefined;
  #lastProblem = '';
  #saving: Promise<void> = Promise.resolve();
  #textTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * 本体を止めたとき（`shutdown`）に作業中だった頼み（会話 → 頼み）。止めたあとに届く、その回の終わり（やり残しを書く所）が
   * どの頼みの回だったかを引く（`ownerOf`。止めた時点で頼みは「止まった」にしてあり、作業中では引けない）。
   */
  readonly #haltedWorking = new Map<string, string>();

  constructor(opts: { file?: string; now?: () => number; saved?: RequestEntry[]; onChange?: () => void; onProblem?: (why: string) => void } = {}) {
    this.#file = opts.file;
    this.#now = opts.now ?? Date.now;
    this.#list = opts.saved ?? [];
    this.#onChange = opts.onChange;
    this.#onProblem = opts.onProblem;
  }

  /**
   * 置いた記録を読む。無い・壊れているときは空から始める。
   * 途中だった頼み（待ち・作業中）は「止まった」にする。本体が止まった時点で走っていないため。
   */
  static async load(file: string, opts: { now?: () => number; onChange?: () => void; onProblem?: (why: string) => void } = {}): Promise<Requests> {
    const now = opts.now ?? Date.now;
    let saved: RequestEntry[] = [];
    try {
      const raw = JSON.parse(await readFile(file, 'utf8')) as { requests?: unknown };
      if (Array.isArray(raw.requests)) saved = raw.requests.filter(valid);
    } catch { /* 無い・壊れている */ }
    let touched = false;
    for (const e of saved) {
      if (!open(e)) continue;
      e.state = 'stopped';
      e.cause = 'restart';
      e.why = STOPPED_WITH_APP;
      e.endedAt = new Date(now()).toISOString();
      touched = true;
    }
    const made = new Requests({
      file, now, saved,
      ...(opts.onChange ? { onChange: opts.onChange } : {}), ...(opts.onProblem ? { onProblem: opts.onProblem } : {}),
    });
    if (touched) await made.#saveOrSay();
    return made;
  }

  /** 新しい方から。 */
  list(): RequestEntry[] { return [...this.#list].reverse(); }
  /**
   * 一覧に出す形で、新しい方から。「止める」を押してまだ止まっていないものには `stopping` を付ける
   * （画面は押した札を「止めています」のまま見せる。付けないと、止まるまでの間に「止める」が押せる形へ戻り、押せていないように見える）。
   */
  summaries(resuming: ReadonlySet<string> = new Set()): Array<RequestSummary & { stopping?: true; resumes?: true }> {
    return this.list().map((e) => ({
      ...summaryOf(e),
      ...(open(e) && this.#stopPending(e.id) ? { stopping: true as const } : {}),
      ...(this.resumes(e.id, resuming) ? { resumes: true as const } : {}),
    }));
  }

  /**
   * 本体がやり残しとして、この頼みの続きを手が空いたら始めるか。`resuming` は、やり残しに在る（続ける予定の）頼みの名前
   * （やり残しを書いたときに、その回が受け持っていた頼み。`ownerOf`）。
   * 続きを始めると作業中に戻す頼み（`resumed` が戻すもの）だけ。会話の中では最後の頼みが、その会話の作業を受け持つ。
   */
  resumes(id: string, resuming: ReadonlySet<string>): boolean {
    const e = this.get(id);
    if (!e || open(e) || stoppedByPerson(e) || !resuming.has(e.id)) return false;
    return this.#lastIn(e.conversationId) === e;
  }

  /**
   * この会話で走った回が受け持っていた頼み（やり残しに、どの頼みの回から出たかを書くため）。作業中の頼みか、
   * 本体を止めたとき（`shutdown`）にこの会話で作業中だった頼み。無ければ、頼みの回ではない（PC の画面から続けた分など）。
   */
  ownerOf(conversationId: string): string | undefined {
    const working = this.#list.find((e) => e.conversationId === conversationId && e.state === 'working');
    if (working) return working.id;
    const halted = this.#haltedWorking.get(conversationId);
    const e = halted ? this.get(halted) : undefined;
    return e && e.state === 'stopped' && e.cause === 'restart' ? e.id : undefined;
  }

  get(id: string): RequestEntry | undefined { return this.#list.find((e) => e.id === id); }
  /** 待ち・作業中の数。 */
  get openCount(): number { return this.#list.filter(open).length; }
  /** この会話で、いま作業中の頼みがあるか（人が止めた頼みを、やり残しにしないために呼び手が見る）。 */
  runningIn(conversationId: string): boolean {
    return this.#list.some((e) => e.conversationId === conversationId && e.state === 'working');
  }

  #lastIn(conversationId: string): RequestEntry | undefined {
    return [...this.#list].reverse().find((e) => e.conversationId === conversationId);
  }

  /** 頼みを記録する。「待ち」から始まる。 */
  add(text: string, conversationId: string, retryOf?: string): RequestEntry {
    const entry: RequestEntry = {
      id: `r${this.#now().toString(36)}${randomBytes(4).toString('hex')}`,
      text: text.slice(0, MAX_TEXT),
      conversationId,
      state: 'waiting',
      askedAt: new Date(this.#now()).toISOString(),
      answer: '',
      steps: [],
      files: [],
      ...(retryOf && this.get(retryOf) ? { retryOf } : {}),
    };
    this.#list.push(entry);
    // 古い終わった頼みから落とす。途中のものは数を超えても残す
    while (this.#list.length > KEPT_REQUESTS) {
      const at = this.#list.findIndex((e) => !open(e));
      if (at < 0) break;
      this.#list.splice(at, 1);
    }
    this.#changed();
    return entry;
  }

  /**
   * 画面へ流す出来事を見て、記録を進める。
   * 戻り値は、走り出した時点で「止める」が押されていた会話（呼び手が止める）。無ければ undefined。
   */
  observe(event: { type: string; [k: string]: unknown }): string | undefined {
    const conversationId = typeof event['conversationId'] === 'string' ? event['conversationId'] : undefined;
    if (!conversationId) return undefined;
    if (event.type === 'busy') {
      if (event['busy'] === true) return this.#began(conversationId);
      this.#ended(conversationId);
      return undefined;
    }
    if (event.type !== 'session') return undefined;
    const entry = this.#list.find((e) => e.conversationId === conversationId && e.state === 'working');
    const run = entry ? this.#running.get(entry.id) : undefined;
    if (!entry || !run) return undefined;
    const ev = (event['event'] ?? {}) as { type?: string; [k: string]: unknown };
    if (ev.type === 'text') {
      const delta = typeof ev['delta'] === 'string' ? ev['delta'] : '';
      if (!delta) return undefined;
      // ツールを使ったあとの最初の字で、前の分を捨てる（最後に書いた分を答えとして残す）
      if (run.fresh) { entry.answer = ''; run.fresh = false; }
      const next = entry.answer ? delta : delta.trimStart();
      if (entry.answer.length < MAX_ANSWER) entry.answer = (entry.answer + next).slice(0, MAX_ANSWER);
      this.#textChanged();
    } else if (ev.type === 'toolStart') {
      run.fresh = true;
      // ツールの名前と、何に使ったか（要約は道の名前だけのことがあり、それだけでは読んだのか書いたのかが分からない）
      const name = String(ev['name'] ?? '');
      const summary = typeof ev['summary'] === 'string' ? ev['summary'] : '';
      const label = summary && name && !summary.includes(name) ? `${name} ${summary}` : (summary || name);
      if (label) {
        entry.steps.push(label.slice(0, 200));
        if (entry.steps.length > KEPT_STEPS) entry.steps.splice(0, entry.steps.length - KEPT_STEPS);
        this.#changed();
      }
    } else if (ev.type === 'diff' && typeof ev['path'] === 'string') {
      const path = ev['path'];
      const before = entry.files.find((f) => f.path === path);
      const added = Number(ev['added']) || 0;
      const removed = Number(ev['removed']) || 0;
      if (before) { before.added += added; before.removed += removed; }
      else if (entry.files.length < KEPT_FILES) entry.files.push({ path, added, removed, created: ev['created'] === true });
      this.#changed();
    } else if (ev.type === 'settled') {
      run.settled = {
        reason: String(ev['reason'] ?? ''), verified: ev['verified'] === true,
        ...(typeof ev['checked'] === 'string' ? { checked: ev['checked'] } : {}),
      };
      if (typeof ev['detail'] === 'string') run.detail = ev['detail'];
    } else if (ev.type === 'finished' && typeof ev['detail'] === 'string') {
      run.detail = ev['detail'];
    } else if (ev.type === 'log' && ev['level'] === 'error' && typeof ev['text'] === 'string') {
      run.error = ev['text'];
    }
    return undefined;
  }

  #began(conversationId: string): string | undefined {
    // 会話の中では一つずつ走る。待っている中でいちばん古いものが、いま走り出した
    const entry = this.#list.find((e) => e.conversationId === conversationId && open(e));
    if (!entry) return undefined;
    const kept = this.#running.get(entry.id);
    this.#running.set(entry.id, {
      fresh: true, ...(kept?.stopAsked ? { stopAsked: true } : {}), ...(kept?.cancelAsked ? { cancelAsked: true } : {}),
    });
    if (entry.state !== 'working') {
      entry.state = 'working';
      entry.startedAt = new Date(this.#now()).toISOString();
      this.#changed();
    }
    return kept?.stopAsked || kept?.cancelAsked ? conversationId : undefined;
  }

  #ended(conversationId: string): void {
    const entry = this.#list.find((e) => e.conversationId === conversationId && e.state === 'working');
    if (!entry) return;
    const run = this.#running.get(entry.id);
    this.#running.delete(entry.id);
    const reason = run?.settled?.reason;
    entry.endedAt = new Date(this.#now()).toISOString();
    if (reason === 'completed') {
      // 止めるを押していても、止まる前に終わっていたら「終わった」と言う（起きたことをそのまま出す）
      entry.state = 'done';
      // 確かめを回していないときは、通ったとも落ちたとも言わない
      if (run?.settled?.checked === 'passed' || run?.settled?.checked === 'failed') entry.verified = run.settled.verified;
    } else if (reason === 'aborted') {
      entry.state = 'stopped';
      entry.cause = run?.stopAsked ? 'user' : 'cancelled';
      entry.why = run?.stopAsked ? 'スマホで「止める」を押しました' : 'PC の画面で止められました';
    } else {
      entry.state = 'stopped';
      entry.cause = 'failed';
      entry.why = whyOf(reason, run?.detail ?? run?.error);
    }
    this.#changed();
  }

  /**
   * 「止める」を押した。待ちなら、その場で止まったにする（呼び手が順番待ちから外したあとに呼ぶ）。
   * 作業中なら押されたことだけを覚える。止まったかどうかは、本体の終わり方（`settled`）で決める。
   */
  askStop(id: string, opts: { dequeued: boolean }): RequestEntry | undefined {
    const entry = this.get(id);
    if (!entry || !open(entry)) return entry;
    if (entry.state === 'waiting' && opts.dequeued) {
      this.#stopNow(entry, 'user', 'スマホで「止める」を押しました');
      return entry;
    }
    const run = this.#running.get(entry.id) ?? { fresh: true };
    run.stopAsked = true;
    this.#running.set(entry.id, run);
    return entry;
  }

  /** 止めるを押してあるか（走り出しを待っているもの）。 */
  stopAsked(id: string): boolean { return this.#running.get(id)?.stopAsked === true; }

  /** スマホの「止める」か PC の画面の ■ が押されて、まだ止まっていないか。 */
  #stopPending(id: string): boolean {
    const run = this.#running.get(id);
    return run?.stopAsked === true || run?.cancelAsked === true;
  }

  /**
   * PC の画面の ■（まとめて止める）。いま待ち・作業中の頼みは、走り出した所で止めると覚える（呼び手が順番待ちを外し、走っているものを
   * 止めたあとに呼ぶ）。受け取ったがまだ走り出していない頼み（本体の支度の間・読み込みを待つ間）は、止める先がまだ無い。
   * 覚えずにいたので、■ のあとに走り出して終わりまで進んでいた。止まったわけは「PC の画面で止められました」（`cancelled`）。
   */
  cancelOpen(): void {
    for (const e of this.#list) {
      if (!open(e)) continue;
      const run = this.#running.get(e.id) ?? { fresh: true };
      run.cancelAsked = true;
      this.#running.set(e.id, run);
    }
    this.#onChange?.();
  }

  /** 走り出す前に外れた頼み（順番待ちから取り消された・始められなかった）を、止まったにする。 */
  dropWaiting(conversationId: string, text: string, cause: StopCause, why: string): void {
    const said = text.slice(0, MAX_TEXT);
    const entry = this.#list.find((e) => e.conversationId === conversationId && e.state === 'waiting' && e.text === said)
      ?? this.#list.find((e) => e.conversationId === conversationId && e.state === 'waiting');
    if (entry) this.#stopNow(entry, cause, why);
  }

  /** 名前で止まったにする（受け取った直後に落ちたとき）。 */
  fail(id: string, why: string): void {
    const entry = this.get(id);
    if (entry && open(entry)) this.#stopNow(entry, 'failed', why);
  }

  /**
   * 本体が、頼み `id` の回から出たやり残し（`ownerOf`）の続きを、会話 `conversationId` で自分から再開した。本体の都合で止まっていた頼み
   * （落ちた・起こし直した）と、確かめが通らずに終わった頼み（本体は終わっていないと見て続ける）は、作業中に戻す。
   * 人が止めたもの・別の会話で走る続き（段に割った続きは、いま載っている会話で走る）・会話の最後の頼みでないものは戻さない。
   */
  resumed(id: string, conversationId: string): void {
    const entry = this.get(id);
    if (!entry || entry.conversationId !== conversationId || this.#lastIn(conversationId) !== entry) return;
    if (open(entry) || stoppedByPerson(entry)) return;
    entry.state = 'waiting';
    delete entry.why;
    delete entry.cause;
    delete entry.endedAt;
    delete entry.verified;
    this.#changed();
  }

  /**
   * 本体が続ける予定だった頼み（`resumes`）の「止める」。呼び手がやり残しを取り消したあとに呼ぶ。止まっていた頼みは、
   * 人が止めたにする（もう続けない）。確かめが通らずに終わっていた頼みは、終わったのまま（続けないだけ）。
   */
  stopResuming(id: string): RequestEntry | undefined {
    const entry = this.get(id);
    if (!entry || entry.state !== 'stopped' || stoppedByPerson(entry)) return entry;
    entry.cause = 'user';
    entry.why = STOPPED_RESUME;
    this.#changed();
    return entry;
  }

  /** 本体を止める。途中の頼みは止まったにして、書き終えてから返る。 */
  async shutdown(): Promise<void> {
    for (const e of this.#list) {
      if (!open(e)) continue;
      if (e.state === 'working') this.#haltedWorking.set(e.conversationId, e.id);
      this.#stopNow(e, 'restart', STOPPED_WITH_APP);
    }
    await this.flush();
  }

  #stopNow(entry: RequestEntry, cause: StopCause, why: string): void {
    this.#running.delete(entry.id);
    entry.state = 'stopped';
    entry.cause = cause;
    entry.why = why.slice(0, 600);
    entry.endedAt = new Date(this.#now()).toISOString();
    this.#changed();
  }

  #textChanged(): void {
    if (this.#textTimer) return;
    this.#textTimer = setTimeout(() => { this.#textTimer = undefined; this.#onChange?.(); }, TEXT_NOTIFY_MS);
    this.#textTimer.unref?.();
  }

  #changed(): void {
    this.#saving = this.#saving.then(() => this.#saveOrSay());
    this.#onChange?.();
  }

  /** 書く。書けなかったら、わけを言う（記録は手元に残っているので、次に変わったときにまた書く）。 */
  async #saveOrSay(): Promise<void> {
    try {
      await this.#save();
      this.#lastProblem = '';
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (why !== this.#lastProblem) this.#onProblem?.(why);
      this.#lastProblem = why;
    }
  }

  /** 書き終わるのを待つ（止めるとき・試験）。 */
  async flush(): Promise<void> {
    if (this.#textTimer) { clearTimeout(this.#textTimer); this.#textTimer = undefined; }
    await this.#saving;
    await this.#saveOrSay();
  }

  async #save(): Promise<void> {
    if (!this.#file) return;
    await mkdir(dirname(this.#file), { recursive: true });
    await writeWhole(this.#file, JSON.stringify({ requests: this.#list }, null, 1));
  }
}

function valid(e: unknown): e is RequestEntry {
  const v = e as Partial<RequestEntry> | null;
  return !!v && isRequestId(v.id) && typeof v.text === 'string' && typeof v.conversationId === 'string'
    && typeof v.state === 'string' && STATES.includes(v.state) && typeof v.askedAt === 'string'
    && typeof v.answer === 'string' && Array.isArray(v.steps) && Array.isArray(v.files);
}

export type RequestSummary = Omit<RequestEntry, 'answer' | 'steps'> & { answerHead: string; lastStep?: string };

/** 一覧に出す形（答えは頭だけ）。全部は名前で取る。 */
export function summaryOf(e: RequestEntry): RequestSummary {
  const { answer, steps, ...rest } = e;
  const last = steps[steps.length - 1];
  return { ...rest, answerHead: answer.slice(0, 240), ...(last ? { lastStep: last } : {}) };
}
