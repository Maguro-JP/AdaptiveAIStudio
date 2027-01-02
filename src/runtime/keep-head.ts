/**
 * 頼みの頭（ツールの定義と決まり）を、次の頼みでも使えるように残す。
 *
 * KV を途中から消せないモデル（ライブラリの `needsCheckpoints`。qwen35 など）は、前に読んだ並びと食い違うと、食い違いより
 * 手前のチェックポイントまでしか戻れない。ライブラリが自分で置くのは、入力の終わり・答えの終わり・8,192 トークンごとなので、
 * 新しい頼みは、頭が前と同じでも最初から読み直していた（実測: 4B・CPU 4 コアで、GitHub を繋いだ頼みの 5,746 トークンに
 * 146 秒。次の頼みでも 5,751 トークンに 128 秒）。
 *
 * ここでは、ライブラリに渡す前に、同じ並びを頭の終わりまで読ませて、そこにチェックポイントを置く。読む並びは変わらないので、
 * 答えは変わらない。置く所は、上の層に聞かずに決める。
 *
 * - ツールの定義の終わり（型がツールを先に書くモデルだけ。`toolsFirst`）
 * - 前に読んだ並びと食い違う所（前の頼みと同じだった部分の終わり。次の頼みも、同じ所で食い違うことが多い）
 */

import type { HeadStore } from './head-store.ts';

/** これより短い読み直しは、チェックポイントを置くほどの得にならない（トークン。私の推測）。 */
export const HEAD_MIN = 256;
/** 一度に読ませる長さ（トークン）。この区切りごとに、止める合図を見る。ライブラリの 1 回の計算の大きさと同じ。 */
export const HEAD_STEP = 512;

/**
 * 1 つの口が持つチェックポイントの数。入力と答えの終わりの分（`TURN_CHECKPOINTS`）と、頭の分（`HEAD_CHECKPOINTS`）を別に数える。
 *
 * 1 つが、Qwen3.5-4B でおよそ 50MB のメモリを使う（実測: 4 つで 201MB、5 つで 251MB）。ライブラリの既定は 32 なので、ツールを
 * 続けて呼ぶ回で 1.6GB になりうる。要るのは、直前の数手の終わりと、頭の終わりだけ。一緒に数えると、古い順に捨てるので、頭の分から消える。
 */
export const TURN_CHECKPOINTS = 3;
export const HEAD_CHECKPOINTS = 2;
const HEAD_NAME = 'aas-head';

type Tokens = readonly unknown[];
interface ContextState { contextText: { tokenize: (tokenizer: unknown) => unknown[] } }

/** ライブラリの会話の型（ChatWrapper）の、こちらが使う分だけ。 */
export interface WrapperLike {
  wrapperName?: string;
  /** Qwen の型の版（'3' / '3.5'）。 */
  variation?: string;
  generateContextState?: (o: { chatHistory: unknown[]; availableFunctions?: unknown }) => ContextState;
  generateAvailableFunctionsSystemText?: (functions: unknown, o: { documentParams?: boolean }) => { toJSON: () => unknown };
  addAvailableFunctionsSystemMessageToHistory?: (history: readonly unknown[], functions?: unknown, o?: { documentParams?: boolean }) => readonly unknown[];
}

/** ライブラリの sequence の、こちらが使う分だけ。試験のモックには無い物がある。 */
export interface SequenceLike {
  nextTokenIndex?: number;
  needsCheckpoints?: boolean;
  compareContextTokens?: (tokens: unknown[]) => { firstDifferentIndex: number };
  adaptStateToTokens?: (tokens: unknown[], allowShift?: boolean) => Promise<void>;
  evaluateWithoutGeneratingNewTokens?: (tokens: unknown[]) => Promise<void>;
  takeCheckpoint?: () => Promise<void>;
  /** 名前ごとに数を限るチェックポイント（ライブラリの公開していない口。3.22.4 で見た）。無ければ `takeCheckpoint` を使う。 */
  _takeNamedCheckpoint?: (name: string, max: number) => Promise<void>;
  /** いま読んである並び。 */
  contextTokens?: readonly unknown[];
  clearHistory?: () => Promise<void>;
  /** 読んだ所までの状態を、ファイルに書く・ファイルから戻す（`head-store.ts`）。 */
  saveStateToFile?: (path: string) => Promise<unknown>;
  loadStateFromFile?: (path: string, acceptRisk: { acceptRisk: true }) => Promise<void>;
}

export interface HeadLane {
  chatWrapper?: WrapperLike;
  sequence?: SequenceLike;
  model?: { tokenizer?: unknown };
}

/**
 * Qwen3.5 の型で、ツールの定義を決まりより先に書かせる。書き換えたら true。
 *
 * モデルに入っている公式の型（GGUF の `tokenizer.chat_template`。2B・4B・9B で見た）は、ツールの定義を先、決まりを後に書く。
 * ライブラリ（3.22.4）の型は逆に書く。逆だと、決まりの末尾（作業場の様子・repo map）が変わるたびに、後ろのツールの定義まで
 * 読み直しになる。Qwen3 の公式の型は、決まりが先なので、そのままにする。
 */
export function toolsFirst(wrapper: WrapperLike | undefined): boolean {
  if (wrapper?.wrapperName !== 'Qwen' || wrapper.variation !== '3.5') return false;
  if (!wrapper.generateAvailableFunctionsSystemText || !wrapper.addAvailableFunctionsSystemMessageToHistory) return false;
  wrapper.addAvailableFunctionsSystemMessageToHistory = (history, functions, { documentParams = true } = {}) => {
    if (!functions || Object.keys(functions).length === 0) return history;
    return [{ type: 'system', text: wrapper.generateAvailableFunctionsSystemText!(functions, { documentParams }).toJSON() }, ...history];
  };
  return true;
}

function commonLength(a: Tokens, b: Tokens): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

/**
 * 次の頼みで、ライブラリが口に読ませる並び（トークン）。`history` は問いの手前まで、`asked` は問い（ライブラリの `prompt` に渡す物と同じ）。
 * 数えられない相手（試験のモックなど）では undefined。
 */
export function inputTokens(lane: HeadLane, history: readonly unknown[], asked: string, functions: unknown): unknown[] | undefined {
  const tokenizer = lane.model?.tokenizer;
  if (!tokenizer || !lane.chatWrapper?.generateContextState) return undefined;
  const chatHistory = [...history, { type: 'user', text: asked }, { type: 'model', response: [] }];
  return lane.chatWrapper.generateContextState({ chatHistory, availableFunctions: functions }).contextText.tokenize(tokenizer);
}

/**
 * 頭を読ませて、チェックポイントを置く。置いた位置（トークンの数）を返す。要らない・できないときは、何もせずに空を返す。
 * `full` は、次に読ませる並び（`inputTokens`）。
 */
export async function keepHead(lane: HeadLane, full: readonly unknown[], o: {
  functions: unknown; signal: AbortSignal; contextSize: number;
  /** ツールの定義の分を、ファイルから戻し、ファイルに残す（立ち上げ直したあとの最初の頼みのため）。 */
  store?: HeadStore | undefined;
  /** 一区切り読むごとに呼ぶ（画面の進みのため）。 */
  onRead?: (() => void) | undefined;
}): Promise<number[]> {
  const { sequence: seq } = lane;
  if (seq?.needsCheckpoints !== true) return [];
  if (!seq.compareContextTokens || !seq.adaptStateToTokens || !seq.evaluateWithoutGeneratingNewTokens || !seq.takeCheckpoint) return [];
  // 入り切らない並びは、ライブラリが履歴を縮めて組み直す。こちらの並びとは違う物になるので、手を出さない
  if (full.length >= o.contextSize) return [];
  const tools = commonLength(full, inputTokens(lane, [{ type: 'system', text: '.' }], '.', o.functions) ?? []);
  const held = seq.nextTokenIndex ?? 0;
  const same = seq.compareContextTokens([...full]).firstDifferentIndex;

  // ライブラリが次にするのと同じ巻き戻し。ここでしておくと、どこから読み直しになるかが分かる
  await seq.adaptStateToTokens([...full], false);
  o.onRead?.(); // 前の続きから使える分を、読み始める前に言う
  const placed: number[] = [];
  for (const mark of [tools, same < held ? same : 0].sort((a, b) => a - b)) {
    if (mark >= full.length || mark - (seq.nextTokenIndex ?? 0) < HEAD_MIN) continue;
    // 何も読んでいない口で、ツールの定義を頭から読むときだけ、ファイルを使う
    const shelf: HeadStore | undefined = mark === tools && (seq.nextTokenIndex ?? 0) === 0 ? o.store : undefined;
    const restored = await shelf?.load(seq, full.slice(0, mark)) ?? false;
    if (restored) o.onRead?.();
    const began = performance.now();
    while ((seq.nextTokenIndex ?? 0) < mark) {
      if (o.signal.aborted) return placed;
      const at = seq.nextTokenIndex ?? 0;
      await seq.evaluateWithoutGeneratingNewTokens(full.slice(at, Math.min(mark, at + HEAD_STEP)));
      if ((seq.nextTokenIndex ?? 0) <= at) return placed; // 進まない相手で回り続けない
      o.onRead?.();
    }
    if (!restored) await shelf?.save(seq, full.slice(0, mark), performance.now() - began);
    if (seq._takeNamedCheckpoint) await seq._takeNamedCheckpoint(HEAD_NAME, HEAD_CHECKPOINTS);
    else await seq.takeCheckpoint();
    placed.push(mark);
  }
  return placed;
}
