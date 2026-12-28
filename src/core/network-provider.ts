/**
 * ネットワークの送り口（docs/NETWORK-MODEL.md の段階 1）。
 *
 * id は `network`、モデルは `network` の1つだけ。重みは持たない。今は、受けた依頼を、これが無かったときに使っていた
 * 中の候補へ渡す（候補選び・やり直し・切り替え・失敗の扱いは `ChatOrchestrator` のまま）。
 *
 * 段階 2: 知識の蔵（`knowledge.ts`）に何か入っていれば、頼みの最初の一手（最後の発言が利用者のとき）でだけ、
 * 中のモデルに「答えるのに要る事実」を短い問いの並びで挙げさせ、蔵に当たった分を出どころつきで system に足す。
 * 蔵が空なら挙げさせない（段階 1 と同じ依頼のまま。毎回の頼みを遅くしない）。挙げる段が落ちても、問い無しで続ける。
 *
 * 段階 3: 配布元（`source`）を渡したときだけ、蔵に無い問いを取りに行き、検問を通ったものを蔵に入れて使う。
 * 使うほど賢くする: 文脈に入れた件は、頼みが最後まで通れば効いた回数、落ちれば外れた回数が増える（`recordOutcome`）。
 *
 * 呼ぶ側（Session、Agent、ChatOrchestrator の呼び手）は何も変えない。候補の先頭に `network:network` が来るだけ。
 */
import type { ChatProvider, HealthStatus, ModelDescriptor, ProviderChunk, ProviderRequest } from '../providers/contract.ts';
import { ChatOrchestrator, type ChatEvent, type ChatInput } from './orchestrator.ts';
import type { ProviderRegistry } from './registry.ts';
import { KnowledgeShelf, knowledgeBlock, type KnowledgeEntry } from './knowledge.ts';
import { gather, isLiveQuestion, type Fetched, type KnowledgeSource } from './knowledge-source.ts';
import type { Inspector } from '../harness/inspector.ts';
import { arithmeticBlock } from './arithmetic.ts';
import {
  abilityOn, chunkPrompt, digestMessage, pickExcerpts, splitLong, stackNotes, askHint, parseCritique, type Abilities,
  CRITIQUE_SCHEMA, CRITIQUE_SYSTEM, LONG_READ_CHARS, LONG_READ_MAX_CHUNKS, LONG_READ_SYSTEM,
} from './abilities.ts';
import { steadyNow } from './clock.ts';

export const NETWORK_PROVIDER_ID = 'network';
export const NETWORK_MODEL_ID = 'network:network';
/** 画面に出す名前。 */
export const NETWORK_LABEL = 'ネットワーク';

/** 候補に `network` が入っているか。 */
export function isNetworkModel(id: string | undefined): boolean {
  return id === NETWORK_MODEL_ID;
}

/** 候補から `network` を外したもの（中で使うモデル）。並びはそのまま。 */
export function innerCandidates(candidates: readonly string[]): string[] {
  return candidates.filter((c) => !isNetworkModel(c));
}

/** 中で使うモデルがあれば、先頭に `network` を置く。無ければそのまま（「モデルがありません」の道を変えない）。 */
export function withNetwork(candidates: readonly string[]): string[] {
  const inner = innerCandidates(candidates);
  return inner.length > 0 ? [NETWORK_MODEL_ID, ...inner] : inner;
}

/** 挙げる問いの数の上限と、1つの問いの長さの上限。 */
export const MAX_NEEDS = 5;
const MAX_NEED_CHARS = 80;

/** 「知らないことを挙げる」段。試験では偽物を渡す。 */
export interface NeedLister {
  list(input: ChatInput, signal: AbortSignal): Promise<string[]>;
}

/** 中のモデルの返事から、問いの並び（文字列の配列）だけを取り出す。形が違えば空。 */
export function parseNeeds(text: string): string[] {
  const m = /\[[\s\S]*\]/.exec(text);
  if (!m) return [];
  let raw: unknown;
  try { raw = JSON.parse(m[0]); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim()).filter((x) => x.length > 0 && x.length <= MAX_NEED_CHARS).slice(0, MAX_NEEDS);
}

const NEEDS_SYSTEM = [
  'あなたは、頼みに答えるのに要る事実を挙げる係です。答えそのものは書かない。',
  `答えは JSON の文字列の配列だけ（最大 ${MAX_NEEDS} 個）。1つは事実の名前の短い問い（ライブラリ名、関数名、エラーの型、版）。`,
  'コードや頼みの本文を写さない。要るものが無ければ [] を返す。',
  '例: ["zod の最新の版", "node:test の mock.timers の使い方"]',
].join('\n');

/** 挙げる段の答えの形。文法で縛ると、小さいモデルでも配列の形が崩れない。 */
export const NEEDS_SCHEMA: Record<string, unknown> = {
  type: 'array', items: { type: 'string', maxLength: MAX_NEED_CHARS }, maxItems: MAX_NEEDS,
};

/** 既定の挙げる段。同じ中の候補へ、温度 0・ツール無しで頼む。 */
export class InnerNeedLister implements NeedLister {
  readonly #orchestrator: ChatOrchestrator;
  readonly #shape: () => boolean;
  /** `shape`: 答えの形を文法で縛るか（設定 `abilities.shapeAnswers`）。 */
  constructor(orchestrator: ChatOrchestrator, shape: () => boolean = () => true) {
    this.#orchestrator = orchestrator;
    this.#shape = shape;
  }

  async list(input: ChatInput, signal: AbortSignal): Promise<string[]> {
    const last = input.messages.at(-1);
    if (!last || last.role !== 'user') return [];
    const ask = async (schema: boolean): Promise<string | undefined> => {
      let text = '';
      for await (const ev of this.#orchestrator.run({
        candidates: input.candidates, system: NEEDS_SYSTEM, temperature: 0, maxTokens: 200,
        // 会話の続きではない。会話の口の続き（KV）を上書きしないよう、補助の口で回す
        aux: true,
        ...(schema ? { jsonSchema: NEEDS_SCHEMA } : {}),
        messages: [{ role: 'user', content: last.content }],
      }, signal)) {
        if (ev.type === 'text') text += ev.delta;
        else if (ev.type === 'failed') return undefined;
      }
      return text;
    };
    const shaped = this.#shape();
    let text = await ask(shaped);
    // 形の指定を断る相手が居る。断られたら、形なしで一度だけ頼み直す
    if (text === undefined && shaped && !signal.aborted) text = await ask(false);
    return parseNeeds(text ?? '');
  }
}

export interface NetworkOptions {
  shelf?: KnowledgeShelf;
  lister?: NeedLister;
  /** 蔵に無い問いを取りに行く先。置かなければ取りに行かない（段階 2 のまま）。 */
  source?: KnowledgeSource;
  inspector?: Inspector;
  /**
   * 点を動かすのを、頼みの最後（`settle`）まで待つか。置くと、1 回の返事ごとではなく、呼ぶ側が確かめた結果
   * （ファイルが書けて、確かめが通ったか）で動かす。置かなければ、返事が最後まで来たかで動かす（段階 3 のまま）。
   */
  settleAtEnd?: boolean;
  /** 何を挙げ、何を取り、何を載せたかを書く先（画面の記録、ui.log）。置かなければ書かない。 */
  log?: (level: 'info' | 'warn', message: string) => void;
  /** 今の事実（天気など）を取り損ねたときの、取り直しまでの間（ミリ秒）。1・2 倍と延ばす。試験では 0。 */
  liveRetryWaitMs?: number;
  /** 今の事実の一回目の取得の時間切れ（ミリ秒）。取り直すたびに 2 倍にする。既定 `LIVE_FETCH_TIMEOUT_MS`。 */
  liveTimeoutMs?: number;
  /**
   * 確かめで押し戻された頼みを回す、大きいモデル。置かなければ回さない（今までどおり）。
   * 押し戻しが続いたときに訊く。今の中の候補を渡し、回す先（候補の名前）か、回せない理由を返させる。
   */
  escalate?: EscalateSource;
  /**
   * コードの作業（ツールを渡す頼み）に使うモデル（docs/CODING.md）。置かなければ回さない（今までどおり）。
   * 作業の頼みのたびに訊く。今の中の候補を渡し、回す先（候補の名前）か、置き換えない・回せない理由を返させる。
   */
  coding?: CodingSource;
  /** 足しの力の入り切り（設定 `abilities`、src/core/abilities.ts）。訊かれるたびに読む（切り替えが次の頼みから効く）。 */
  abilities?: () => Abilities | undefined;
}

/** 大きいモデルに回せるか。合図は英語、見せる言葉は `label` と `why`。 */
export type EscalateAnswer =
  /** 設定で切ってある。何も言わない。 */
  | { state: 'off' }
  /** 回す先が在る。`candidate` は `provider:モデル` の名前。 */
  | { state: 'ready'; candidate: string; label: string; fromSsd?: boolean }
  /** 回す先が無い（置いて無い・計画で動かない）。理由を 1 行で言う。 */
  | { state: 'none'; why: string };

export type EscalateSource = (inner: readonly string[]) => Promise<EscalateAnswer>;

/** コードの作業を、どのモデルで行うか。合図は英語、見せる言葉は `label` と `why`。 */
export type CodingAnswer =
  /** 設定で切ってある・置き換えない（今のモデルのまま）。何も言わない。 */
  | { state: 'off' }
  | { state: 'keep' }
  /** 回す先が在る。`candidate` は `provider:モデル` の名前。 */
  | { state: 'ready'; candidate: string; label: string; fromSsd?: boolean }
  /** 指名されたモデルを使えない。理由を 1 行で言う。 */
  | { state: 'none'; why: string };

/** `narrow` は、狭く切った 1 つの仕事（段取りの担当の 1 件）か。 */
export type CodingSource = (inner: readonly string[], about?: { narrow?: boolean }) => Promise<CodingAnswer>;

/** コードの作業に使うモデルが速いメモリ（VRAM と RAM）に入り切らないときの 1 行。断らない。 */
export function codingSsdNote(label: string): string {
  return `コードの作業に使うモデル（${label}）は、この PC の速いメモリ（VRAM と RAM）に入り切らず SSD から読むので、待ちが増えます`;
}

/** コードの作業の頼みか: ツールを渡していて、裏の問い合わせ（aux）でない。会話（問いかけ）にはツールを渡さない。 */
export function isCodingWork(input: Pick<ChatInput, 'tools' | 'aux'>): boolean {
  return (input.tools?.length ?? 0) > 0 && !input.aux;
}

/** 回す先が速いメモリ（VRAM と RAM）に入り切らないときの 1 行。 */
export function ssdNote(label: string): string {
  return `回す先（${label}）は、この PC の速いメモリ（VRAM と RAM）に入り切らず SSD から読むので、待ちが増えます`;
}

/** 押し戻しが、これだけ続いたら大きいモデルに回す（私の推測で決めた値。1 回の押し戻しは、小さいモデルでも直ることが多い）。 */
export const ESCALATE_AFTER_NUDGES = 2;

/**
 * この頼みを、大きいモデルに回すか。最後の利用者の一言のあとの押し戻しを見る。
 *
 *   ・押し戻し（確かめていない言い切り・やると言っただけ・合図なしで手を止めた、など）が `ESCALATE_AFTER_NUDGES` 回続いた
 *   ・確かめ（試験）が通らなかった差し戻しが 1 回でも在る（通らないまま終わりそうな頼み）
 * 試験の口 `AAS_TEST_PUSHBACKS=<回数>` は、押し戻しがその回数あったものとして扱う（本物の小さいモデルで、回す道を確かめるため）。
 */
export function pushedBack(messages: ChatInput['messages'], env: Record<string, string | undefined> = process.env): { nudges: number; verifyFailed: boolean; escalate: boolean } {
  let nudges = 0;
  let verifyFailed = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    if (!m.nudge) break;
    nudges += 1;
    if (m.verifyFailed) verifyFailed = true;
  }
  const forced = Number(env.AAS_TEST_PUSHBACKS);
  if (Number.isFinite(forced) && forced > 0) nudges = Math.max(nudges, Math.floor(forced));
  return { nudges, verifyFailed, escalate: verifyFailed || nudges >= ESCALATE_AFTER_NUDGES };
}

/** 今の事実を取りに行く回数（最初の 1 回を含む）。私の推測で決めた値。 */
export const LIVE_FETCH_TRIES = 3;

/**
 * 今の事実の一回目の取得の時間切れ。取り直すたびに 2 倍（8・16・32 秒）。私の推測で決めた値。
 * 同じ 8 秒で取り直すと、つながるまでに 8 秒より掛かる回線では何度やっても落ちる（Windows の work、run 46219196308:
 * 「明日の東京の天気は?」で 8 秒の時間切れが 6 回続き、約 1 分後の「明日の天気は?」は 1 秒で取れた）。
 */
export const LIVE_FETCH_TIMEOUT_MS = 8000;

/** `i` 回目（0 から）の取得の時間切れ。会話とブロックの「天気を取る」が同じ延ばし方を使う。 */
export function liveTimeoutAt(i: number, firstMs: number = LIVE_FETCH_TIMEOUT_MS): number {
  return firstMs * 2 ** i;
}

/**
 * ブロックの「天気を取る」の取得。会話と同じく `LIVE_FETCH_TRIES` 回まで、取り直すたびに時間切れを 2 倍にする
 * （Windows のランナーで、一度の 15 秒の時間切れで止まった。run 46234556618）。投げられた失敗も、返らなかったも取り直す。
 * 最後の失敗は投げる（画面に理由を出すため）。
 */
export async function fetchLiveWithRetry(source: KnowledgeSource, question: string, signal: AbortSignal, firstMs: number = LIVE_FETCH_TIMEOUT_MS): Promise<Fetched | undefined> {
  let last: unknown;
  for (let i = 0; i < LIVE_FETCH_TRIES; i++) {
    if (signal.aborted) break;
    try {
      const got = await source.fetch(question, signal, { timeoutMs: liveTimeoutAt(i, firstMs) });
      if (got) return got;
      last = undefined;
    } catch (e) {
      last = e;
    }
  }
  if (last !== undefined) throw last;
  return undefined;
}

export class NetworkProvider implements ChatProvider {
  readonly id = NETWORK_PROVIDER_ID;
  /** この機械の中で回す口として扱う（失敗で冷やさない。冷やすのは中の外の口）。 */
  readonly locality = 'local' as const;
  readonly #inner: () => readonly string[];
  readonly #orchestrator: ChatOrchestrator;
  readonly #shelf: KnowledgeShelf;
  readonly #lister: NeedLister;
  readonly #source: KnowledgeSource | undefined;
  readonly #inspector: Inspector | undefined;
  readonly #settleAtEnd: boolean;
  /** `settleAtEnd` のとき、頼みの最後まで持っておく、文脈に入れた件の問い。 */
  readonly #pending = new Set<string>();
  readonly #log: (level: 'info' | 'warn', message: string) => void;
  readonly #liveRetryWaitMs: number;
  readonly #liveTimeoutMs: number;
  readonly #escalate: EscalateSource | undefined;
  readonly #coding: CodingSource | undefined;
  /** コードの作業の行き先を、どの頼みについて言ったか（頼みごとに一度だけ言う）。 */
  #codingSaidFor = '';
  /** 回した・回さなかった、を言った頼み（最後の利用者の一言の位置と中身）。同じ頼みの中で、同じ一行を繰り返さない。 */
  #saidFor = '';
  readonly #abilities: () => Abilities | undefined;
  /** 長い文の抜き書き（元の文 → 置き換え）。同じ頼みの続きの回で、読み直さない。 */
  readonly #digests = new Map<string, string>();
  /** 批評しなかったことを言った頼み。同じ一行を繰り返さない。 */
  #critiqueSaidFor = '';
  /** 区切り読みを切ってあることを言った頼み。 */
  #longSaidFor = '';

  /** `inner`: 依頼に中の候補が添えられていないときに使う候補（これが無かったときの候補）。 */
  constructor(registry: ProviderRegistry, inner: () => readonly string[], opts: NetworkOptions = {}) {
    this.#inner = inner;
    this.#orchestrator = new ChatOrchestrator(registry);
    this.#shelf = opts.shelf ?? new KnowledgeShelf();
    this.#abilities = opts.abilities ?? (() => undefined);
    this.#lister = opts.lister ?? new InnerNeedLister(this.#orchestrator, () => abilityOn(this.#abilities(), 'shapeAnswers'));
    this.#source = opts.source;
    this.#inspector = opts.inspector;
    this.#settleAtEnd = opts.settleAtEnd ?? false;
    this.#log = opts.log ?? (() => undefined);
    this.#liveRetryWaitMs = opts.liveRetryWaitMs ?? 1000;
    this.#liveTimeoutMs = opts.liveTimeoutMs ?? LIVE_FETCH_TIMEOUT_MS;
    this.#escalate = opts.escalate;
    this.#coding = opts.coding;
  }

  /**
   * コードの作業の頼みなら、コードの作業に使うモデルを先頭にした候補を返す。回さないときは、渡された候補のまま。
   * 回したこと・指名されたモデルを使えない理由は、頼みごとに一度だけ言う（記録と、画面の会話に出る出来事）。
   * 会話（ツールを渡さない問いかけ）と裏の問い合わせは、ここでは動かさない。
   */
  async #routeCoding(input: ChatInput, candidates: string[]): Promise<{ candidates: string[]; events: ChatEvent[] }> {
    if (!this.#coding || !isCodingWork(input)) return { candidates, events: [] };
    const answer = await this.#coding(candidates, input.narrow ? { narrow: true } : undefined).catch((e: unknown): CodingAnswer => ({ state: 'none', why: `コードの作業に使うモデルを調べられませんでした（${errorText(e)}）` }));
    if (answer.state === 'off' || answer.state === 'keep') return { candidates, events: [] };
    let at = input.messages.length;
    for (let i = input.messages.length - 1; i >= 0; i--) {
      if (input.messages[i]!.role === 'user' && !input.messages[i]!.nudge) { at = i; break; }
    }
    const key = `${at}:${lastUserSaid(input.messages).slice(0, 80)}:${answer.state === 'ready' ? answer.candidate : answer.why}`;
    const first = this.#codingSaidFor !== key;
    this.#codingSaidFor = key;
    if (answer.state === 'none') {
      if (!first) return { candidates, events: [] };
      const text = `${answer.why}。今のモデルで続けます`;
      this.#log('info', `ネットワーク: ${text}`);
      return { candidates, events: [{ type: 'notice', text }] };
    }
    // もう先頭なら、回す必要が無い（何も言わない）
    if (candidates[0] === answer.candidate) return { candidates, events: [] };
    const next = [answer.candidate, ...candidates.filter((c) => c !== answer.candidate)];
    if (!first) return { candidates: next, events: [] };
    this.#log('info', `ネットワーク: コードの作業なので、${answer.label} に回します`);
    const events: ChatEvent[] = [{ type: 'fallback', from: candidates[0] ?? '', to: answer.candidate, reason: 'コードの作業なので、コードの作業に使うモデルに回します' }];
    if (answer.fromSsd) {
      const text = codingSsdNote(answer.label);
      this.#log('info', `ネットワーク: ${text}`);
      events.push({ type: 'notice', text });
    }
    return { candidates: next, events };
  }

  /**
   * 確かめで押し戻された頼みなら、大きいモデルを先頭にした候補を返す。回さないときは、渡された候補のまま。
   * 回したこと・回せなかった理由は、頼みごとに一度だけ言う（記録と、画面の会話に出る出来事）。
   */
  async #routeUp(input: ChatInput, candidates: string[]): Promise<{ candidates: string[]; events: ChatEvent[] }> {
    if (!this.#escalate) return { candidates, events: [] };
    const pushed = pushedBack(input.messages);
    if (!pushed.escalate) return { candidates, events: [] };
    const answer = await this.#escalate(candidates).catch((e: unknown): EscalateAnswer => ({ state: 'none', why: `回す先を調べられませんでした（${errorText(e)}）` }));
    if (answer.state === 'off') return { candidates, events: [] };
    // 頼みの見分け: 最後の利用者の一言（押し戻しでないもの）の位置と中身
    let at = input.messages.length;
    for (let i = input.messages.length - 1; i >= 0; i--) {
      if (input.messages[i]!.role === 'user' && !input.messages[i]!.nudge) { at = i; break; }
    }
    const key = `${at}:${lastUserSaid(input.messages).slice(0, 80)}:${answer.state === 'ready' ? answer.candidate : answer.why}`;
    const first = this.#saidFor !== key;
    this.#saidFor = key;
    const why = pushed.verifyFailed ? '確かめ（試験）が通らなかった' : `押し戻しが ${pushed.nudges} 回続いた`;
    if (answer.state === 'none') {
      if (!first) return { candidates, events: [] };
      const text = `大きいモデルに回しませんでした（${answer.why}）。今のモデルで続けます`;
      this.#log('info', `ネットワーク: ${why}頼みですが、${text}`);
      return { candidates, events: [{ type: 'notice', text }] };
    }
    // もう先頭なら、回す必要が無い（何も言わない）
    if (candidates[0] === answer.candidate) return { candidates, events: [] };
    const next = [answer.candidate, ...candidates.filter((c) => c !== answer.candidate)];
    if (!first) return { candidates: next, events: [] };
    this.#log('info', `ネットワーク: ${why}ので、大きいモデル（${answer.label}）に回します`);
    const events: ChatEvent[] = [{ type: 'fallback', from: candidates[0] ?? '', to: answer.candidate, reason: `${why}ので、大きいモデルに回します` }];
    if (answer.fromSsd) {
      const text = ssdNote(answer.label);
      this.#log('info', `ネットワーク: ${text}`);
      events.push({ type: 'notice', text });
    }
    return { candidates: next, events };
  }

  /**
   * 長い利用者の一言（`LONG_READ_CHARS` を超えるもの）を区切って読み、抜き書きを積んだ文に置き換える。
   * 切ってある・画像つき・短いときは、そのまま。読めなかった区切りがあれば、元の文のまま進む（悪くしない）。
   */
  async #readLong(input: ChatInput, candidates: string[], signal: AbortSignal): Promise<{ messages: ChatInput['messages']; events: ChatEvent[] }> {
    const events: ChatEvent[] = [];
    const long = input.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.length > LONG_READ_CHARS);
    if (!long) return { messages: input.messages, events };
    if (!abilityOn(this.#abilities(), 'longRead')) {
      const key = `off:${lastUserSaid(input.messages).slice(0, 80)}`;
      if (this.#longSaidFor !== key) {
        this.#longSaidFor = key;
        const text = '長い文の区切り読みは切ってあるので、そのまま渡します（入り切らない分はモデルが読めません）';
        this.#log('info', `ネットワーク: ${text}`);
        events.push({ type: 'notice', text });
      }
      return { messages: input.messages, events };
    }
    const messages: ChatInput['messages'] = [];
    for (const m of input.messages) {
      if (m.role !== 'user' || typeof m.content !== 'string' || m.content.length <= LONG_READ_CHARS) { messages.push(m); continue; }
      const kept = this.#digests.get(m.content);
      if (kept) { messages.push({ ...m, content: kept }); continue; }
      const chunks = splitLong(m.content);
      const reading = chunks.slice(0, LONG_READ_MAX_CHUNKS);
      const hint = askHint(m.content);
      let notes = '';
      let broken = false;
      const started = steadyNow();
      for (let i = 0; i < reading.length; i++) {
        if (signal.aborted) return { messages: input.messages, events };
        let out = '';
        for await (const ev of this.#orchestrator.run({
          candidates, system: LONG_READ_SYSTEM, temperature: 0, maxTokens: 300, aux: true,
          messages: [{ role: 'user', content: chunkPrompt(hint, notes, reading[i]!, i + 1, chunks.length) }],
        }, signal)) {
          if (ev.type === 'text') out += ev.delta;
          else if (ev.type === 'failed') { broken = true; break; }
        }
        if (broken) break;
        notes = stackNotes(notes, out);
      }
      if (broken) {
        const text = '長い文を区切って読めませんでした。そのまま渡します';
        this.#log('warn', `ネットワーク: ${text}`);
        events.push({ type: 'notice', text });
        messages.push(m);
        continue;
      }
      const digest = digestMessage(m.content, notes, reading.length, chunks.length - reading.length, pickExcerpts(m.content, askHint(m.content, 150)));
      if (this.#digests.size >= 8) this.#digests.delete(this.#digests.keys().next().value!);
      this.#digests.set(m.content, digest);
      const text = `長い文（${m.content.length} 字）を ${reading.length} 区切りで読み、抜き書きを積みました（${((steadyNow() - started) / 1000).toFixed(1)} 秒）`;
      this.#log('info', `ネットワーク: ${text}`);
      events.push({ type: 'notice', text });
      messages.push({ ...m, content: digest });
    }
    return { messages, events };
  }

  /**
   * 批評させるか。入りで、ツールを使わない頼みで、大きいモデルが在るときだけ、その候補を返す。
   * 大きいモデルが無ければ批評せず、そう 1 行言う（頼みごとに一度）。
   */
  async #criticFor(input: ChatInput, candidates: string[]): Promise<{ candidate?: string; events: ChatEvent[] }> {
    if (!abilityOn(this.#abilities(), 'critique')) return { events: [] };
    if ((input.tools?.length ?? 0) > 0 || input.aux || input.messages.at(-1)?.role !== 'user') return { events: [] };
    const answer: EscalateAnswer = this.#escalate
      ? await this.#escalate(candidates).catch((e: unknown): EscalateAnswer => ({ state: 'none', why: errorText(e) }))
      : { state: 'none', why: '大きいモデルを選ぶ口がありません' };
    if (answer.state === 'ready' && answer.candidate !== candidates[0]) return { candidate: answer.candidate, events: [] };
    const key = lastUserSaid(input.messages).slice(0, 80);
    if (this.#critiqueSaidFor === key) return { events: [] };
    this.#critiqueSaidFor = key;
    const why = answer.state === 'none' ? answer.why : answer.state === 'off' ? '大きいモデルに回すのが切ってあります' : '今のモデルがいちばん大きいモデルです';
    const text = `批評しませんでした（${why}）。今のモデルの答えをそのまま出します`;
    this.#log('info', `ネットワーク: ${text}`);
    return { events: [{ type: 'notice', text }] };
  }

  /** 大きいモデルに批評させる。直した答えがあればそれを、無い・読めない・落ちたなら undefined（元の答えを出す）。 */
  async #critique(input: ChatInput, said: string, critic: string, signal: AbortSignal): Promise<string | undefined> {
    let out = '';
    for await (const ev of this.#orchestrator.run({
      candidates: [critic], system: CRITIQUE_SYSTEM, temperature: 0, aux: true,
      ...(abilityOn(this.#abilities(), 'shapeAnswers') ? { jsonSchema: CRITIQUE_SCHEMA } : {}),
      messages: [{ role: 'user', content: `頼み:\n${lastUserSaid(input.messages).slice(0, 4000)}\n\n答え:\n${said.slice(0, 6000)}` }],
    }, signal)) {
      if (ev.type === 'text') out += ev.delta;
      else if (ev.type === 'failed') { this.#log('warn', 'ネットワーク: 批評が落ちました。元の答えを出します'); return undefined; }
    }
    const got = parseCritique(out);
    this.#log('info', `ネットワーク: 批評 ${got === undefined ? '読めませんでした（元の答えを出します）' : got.ok ? '直す所なし' : '直しました'}`);
    return got && !got.ok ? got.fixed : undefined;
  }

  /** 知識の蔵（呼ぶ側が経験を置くのに使う）。 */
  get shelf(): KnowledgeShelf { return this.#shelf; }

  /** 頼みの最後に呼ぶ。持っておいた件の点を、確かめた結果で動かす。止めた頼みは `ok` を渡さず捨てる。 */
  async settle(ok: boolean | undefined): Promise<void> {
    const qs = [...this.#pending];
    this.#pending.clear();
    if (ok === undefined || qs.length === 0) return;
    await this.#shelf.recordOutcome(qs, ok).catch(() => undefined);
  }

  /** 蔵に当たった分を足した system。当たりが無ければ元のまま（undefined なら undefined のまま）。 */
  async #withKnowledge(input: ChatInput, signal: AbortSignal, used: KnowledgeEntry[]): Promise<string | undefined> {
    if (input.messages.at(-1)?.role !== 'user') return input.system;
    // 問いの中の式は、この機械で計算した値を載せる（モデルに掛け算をさせない）。押し戻しの回は、押し戻しの文ではなく、その前の利用者の一言で決める
    const calc = arithmeticBlock(lastUserSaid(input.messages));
    const base = calc ? (input.system ? `${input.system}\n\n${calc}` : calc) : input.system;
    const facts = await this.#facts({ ...input, ...(base !== undefined ? { system: base } : {}) }, signal, used);
    return facts;
  }

  async #facts(input: ChatInput, signal: AbortSignal, used: KnowledgeEntry[]): Promise<string | undefined> {
    if (!this.#source && await this.#shelf.isEmpty().catch(() => true)) return input.system;
    /*
     * 天気・Node.js の版のような今の事実の問いは、挙げる段にも前の回にも頼らず、利用者の一言そのままで毎回取りに行く。
     * 押し戻し（nudge）の回でも、押し戻しの文ではなく、その前の利用者の一言で決める（取り直しの機会にもなる）。
     * 蔵の言葉の重なり（`find`）で、経験の件（「明日の天気を確認する依頼…」）に当てない。取り損ねたら間を置いて取り直す
     * （Windows の work、run 42466889666: 二つ目の「明日の天気は?」で、取る段が 8 秒の時間切れで黙って落ち、何も載らなかった）
     */
    const said = lastUserSaid(input.messages);
    const live = Boolean(this.#source) && isLiveQuestion(said) ? said.slice(0, 200) : undefined;
    const listed = await this.#lister.list(input, signal).catch((e: unknown) => {
      this.#log('warn', `ネットワーク: 要る事実を挙げられませんでした: ${errorText(e)}`);
      return [] as string[];
    });
    const needs = (Array.isArray(listed) ? listed.slice(0, MAX_NEEDS) : []).filter((q): q is string => typeof q === 'string');
    // 挙げた問いの中の今の事実は、利用者の一言に置き換える（重ねない。挙げる段は「2026年11月9日の天気」と言い換える）
    if (live) for (let i = needs.length - 1; i >= 0; i--) if (isLiveQuestion(needs[i]!)) needs.splice(i, 1);
    this.#log('info', `ネットワーク: 要る事実 ${JSON.stringify(needs)}${live ? `、今の事実 ${JSON.stringify(live)}` : ''}`);
    const found: KnowledgeEntry[] = [];
    const ephemeral = new Set<KnowledgeEntry>();
    if (live) {
      const e = await this.#fetchLive(live, signal);
      if (e) { found.push(e); ephemeral.add(e); }
    }
    for (const q of needs) {
      let e = await this.#shelf.find(q).catch(() => undefined);
      if (e) this.#log('info', `ネットワーク: 蔵に当たりました: ${JSON.stringify(q)} → ${JSON.stringify(e.question)}`);
      if (!e && this.#source) {
        const got = await gather(q, this.#source, this.#shelf, signal, this.#inspector ? { inspector: this.#inspector } : {})
          .catch((err: unknown) => ({ status: 'failed' as const, reason: errorText(err) }));
        if (got.status === 'stored') { e = got.entry; if (got.ephemeral) ephemeral.add(e); }
        this.#log(got.status === 'stored' ? 'info' : 'warn', `ネットワーク: 取りました ${JSON.stringify(q)}: ${got.status === 'stored' ? got.entry.sourceUrl : `${got.status}（${got.reason}）`}`);
      }
      if (e && !found.includes(e)) found.push(e);
    }
    this.#log('info', `ネットワーク: 載せた事実 ${found.length} 件${found.length ? `: ${found.map((e) => JSON.stringify(e.question)).join(', ')}` : ''}`);
    // 蔵に無い件（今の事実）は、点を動かす相手にしない
    used.push(...found.filter((e) => !ephemeral.has(e)));
    const block = knowledgeBlock(found);
    if (!block) return input.system;
    return input.system ? `${input.system}\n\n${block}` : block;
  }

  /** 今の事実を、蔵を見ずに取りに行く。投げられた失敗も、取れなかったも、間を置いて取り直す。 */
  async #fetchLive(question: string, signal: AbortSignal): Promise<KnowledgeEntry | undefined> {
    for (let i = 0; i < LIVE_FETCH_TRIES; i++) {
      if (signal.aborted) return undefined;
      // 取り直すたびに時間切れを延ばす（遅い回線で、同じ長さのまま落ち続けないように）
      const timeoutMs = liveTimeoutAt(i, this.#liveTimeoutMs);
      const got = await gather(question, this.#source!, this.#shelf, signal, { timeoutMs, ...(this.#inspector ? { inspector: this.#inspector } : {}) })
        .catch((err: unknown) => ({ status: 'failed' as const, reason: errorText(err) }));
      if (got.status === 'stored') {
        this.#log('info', `ネットワーク: 今の事実を取りました（${i + 1} 回目）: ${got.entry.sourceUrl}`);
        return got.entry;
      }
      this.#log('warn', `ネットワーク: 今の事実を取れませんでした（${i + 1} 回目）: ${got.status}（${got.reason}）`);
      // 検問で止めたものと、答えの無いもの（天気でない）は、取り直しても変わらない
      if (got.status === 'blocked') return undefined;
      if (i + 1 < LIVE_FETCH_TRIES && this.#liveRetryWaitMs > 0) {
        await new Promise((r) => setTimeout(r, this.#liveRetryWaitMs * (i + 1)));
      }
    }
    return undefined;
  }

  async health(): Promise<HealthStatus> {
    return innerCandidates(this.#inner()).length > 0
      ? { ok: true }
      : { ok: false, reason: '中で使うモデルがありません' };
  }

  async listModels(): Promise<ModelDescriptor[]> {
    return [{
      id: NETWORK_MODEL_ID, providerId: NETWORK_PROVIDER_ID, model: 'network',
      displayName: NETWORK_LABEL, locality: 'local', verified: true,
    }];
  }

  /**
   * 中の候補へ渡し、出来事をそのまま返す（試し・切り替え・本文・ツールの呼び出し・失敗・どのモデルが答えたか）。
   * `candidates` が空なら、作ったときに渡された候補を使う。
   */
  async *relay(input: ChatInput, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const given = innerCandidates(input.candidates);
    const candidates = given.length > 0 ? given : innerCandidates(this.#inner());
    // 長い文は、区切って読み、抜き書きに置き換えてから先へ進む（入り切らない文を、ライブラリが黙って古い方から落とさないように）
    const read = await this.#readLong(input, candidates, signal);
    for (const ev of read.events) yield ev;
    input = { ...input, messages: read.messages };
    const used: KnowledgeEntry[] = [];
    // 要る事実を挙げる段は、今までどおり普段のモデルで（大きいモデルは、答える所にだけ使う）
    const system = await this.#withKnowledge({ ...input, candidates }, signal, used);
    // 確かめで押し戻された頼みだけ、大きいモデルを先頭にする。行き先を選ぶ所は、ここ一つ（専用の別経路は作らない）
    // コードの作業の頼みは、最初からコードの作業に使うモデルで（押し戻しを待たない。docs/CODING.md）
    const coded = await this.#routeCoding(input, candidates);
    for (const ev of coded.events) yield ev;
    const routed = await this.#routeUp(input, coded.candidates);
    for (const ev of routed.events) yield ev;
    const next: ChatInput = { ...input, candidates: routed.candidates };
    if (system !== undefined) next.system = system;
    let ok = false;
    let failed = false;
    const critic = await this.#criticFor(input, candidates);
    for (const ev of critic.events) yield ev;
    const held: ChatEvent[] = [];
    let said = '';
    // 「JSON だけを返して」と頼まれた答えも持っておき、包み（```）を剥がしてから出す（裏の問い合わせには手を入れない）
    const bare = !input.aux && wantsBareJson(lastUserSaid(input.messages));
    const hold = Boolean(critic.candidate) || bare;
    let calledTool = false;
    for await (const ev of this.#orchestrator.run(next, signal)) {
      if (ev.type === 'done') ok = true;
      else if (ev.type === 'failed') failed = true;
      else if (ev.type === 'toolCall') calledTool = true;
      // 批評するときは、本文と終わりを持っておき、批評のあとで出す（ほかの出来事はそのまま流す）
      if (hold && (ev.type === 'text' || ev.type === 'done')) {
        if (ev.type === 'text') said += ev.delta;
        held.push(ev);
        continue;
      }
      yield ev;
    }
    if (hold) {
      const fixed = critic.candidate && ok && !failed && said.trim() ? await this.#critique(input, said, critic.candidate, signal) : undefined;
      if (fixed !== undefined) yield { type: 'notice', text: '大きいモデルが答えを批評し、直した答えを出します' };
      // ツールを呼んだ回の本文（途中経過）は剥がさない。答えの全部が 1 つの囲みで、中身が JSON のときだけ
      const peeled = bare && !calledTool && ok && !failed ? peelJsonFence(fixed ?? said) : undefined;
      if (peeled !== undefined) this.#log('info', 'ネットワーク: JSON だけを頼まれたので、答えの囲み（```）を剥がして出します');
      const out = peeled ?? fixed;
      if (out !== undefined) {
        yield { type: 'text', delta: out };
        for (const ev of held) if (ev.type !== 'text') yield ev;
      } else {
        for (const ev of held) yield ev;
      }
    }
    // 文脈に入れた件の点を、通ったか落ちたかで動かす（途中で止めたときは動かさない）
    if (used.length > 0 && this.#settleAtEnd) {
      for (const e of used) this.#pending.add(e.question);
    } else if (used.length > 0 && (ok || failed)) {
      await this.#shelf.recordOutcome(used.map((e) => e.question), ok && !failed).catch(() => undefined);
    }
  }

  /** 送り口の契約の形。`ChatOrchestrator` を通さずに呼ばれたとき用。失敗は中の失敗をそのまま投げる。 */
  async *chat(req: ProviderRequest, signal: AbortSignal): AsyncIterable<ProviderChunk> {
    const { model: _model, ...rest } = req;
    for await (const ev of this.relay({ ...rest, candidates: [] }, signal)) {
      if (ev.type === 'text') yield { type: 'text', delta: ev.delta };
      else if (ev.type === 'toolCall') yield { type: 'toolCall', call: ev.call };
      else if (ev.type === 'usage') yield ev;
      else if (ev.type === 'done') yield { type: 'done', finishReason: ev.finishReason ?? 'unknown' };
      else if (ev.type === 'failed') throw ev.error;
    }
  }

  async canSeeImages(_model: string, signal?: AbortSignal): Promise<boolean> {
    return this.#orchestrator.canSeeImages(innerCandidates(this.#inner())[0], signal);
  }
}

/**
 * 利用者が「JSON だけを返して」と頼んだか（囲みを書かないで・JSON だけ・JSON のみ）。
 * 小さいモデルは、そう頼まれても答えを ```json で包む（物差しの say-json で 0.6B・2B・4B が毎回落ちた。docs/CODING.md）。
 * 言葉で見るだけ（当たらなければ何もしない）。
 * ファイルの名前の拡張子（`config.json だけ直して`・`package.json のみ`）と、「JSON だけでなく」は数えない。
 * 当たると答えを最後まで持ってから出す（流さない）ので、JSON を頼んでいない頼みでは当てない。
 */
export function wantsBareJson(text: string): boolean {
  // 拡張子でない「JSON」（前が字・点・区切りでない）
  const json = /(?<![\w./\\-])json/i;
  if (!json.test(text)) return false;
  const noFence = /(囲み|```|コードブロック|code ?block|フェンス|fence)[^。\n]{0,24}(書かない|使わない|付けない|つけない|なし|無し|不要|いらない|要らない|without|no\b)/i.test(text)
    || /(without|no)\s+(code ?blocks?|fences?|```|markdown)/i.test(text);
  const only = /(?<![\w./\\-])json[^。\n]{0,16}(だけ|のみ)(?!でな|じゃな|ではな|なら)/i.test(text)
    || /only\s+(the\s+)?json|(?<![\w./\\-])json\s+only/i.test(text);
  return noFence || only;
}

/**
 * 答えの全部が 1 つの囲み（```）で、その中身が JSON として読めるときだけ、中身を返す。
 * 囲みの外に文が在る・囲みが 2 つ在る・中身が JSON でないなら undefined（答えには手を入れない）。
 */
export function peelJsonFence(said: string): string | undefined {
  const m = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(said);
  if (!m || m[1]!.includes('```')) return undefined;
  const inner = m[1]!.trim();
  try { JSON.parse(inner); } catch { return undefined; }
  return inner;
}

/** 最後の利用者の一言。押し戻し（`nudge`）の文は飛ばす。 */
function lastUserSaid(messages: ChatInput['messages']): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'user' && !m.nudge) return String(m.content ?? '');
  }
  return '';
}

/** `fetch failed` だけでは分からないので、下の原因（ECONNRESET など）を添える。 */
function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = (e as { cause?: { code?: string; message?: string } }).cause;
  const why = cause?.code ?? cause?.message;
  return why && !e.message.includes(why) ? `${e.message}: ${why}` : e.message;
}
