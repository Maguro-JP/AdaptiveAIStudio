/**
 * モデルをこのプログラムの中で動かす。
 *
 * これまでは llama-server を**別の実行ファイルとして起こして**いた。
 * 実行ファイルを増やすと、ウイルス対策や実行の制限で止まる場所が増える。
 * 置く実行ファイルは node.exe 一つに保つ。
 *
 * だから、起こすのをやめて **読む**。node-llama-cpp が持っているのは
 * `.dll` と `.node` で、`.exe` は一つも無い。増えるのはライブラリだけ。
 *
 * 上の層（Provider）は OpenAI 互換の口だけを見る作りなので、
 * その口を**自分の中に立てる**。外に出る口は増えない（127.0.0.1 のみ）。
 * こうすると、上の層を一行も変えずに済む。
 *
 * **上の層は必ず `stream: true` で呼ぶ**（src/providers/openai-compatible.ts）。
 * 普通の JSON を返すと一度も動かない。だから SSE で返す。
 * ここを合わせないまま「動くはず」と言いかけた。呼ぶ側を読んでから書く。
 *
 * GGUF は同梱しない。数GBあり、数か月で新しいものが出る。
 * 置き場に置いてあるものを読むだけにする。
 */
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AvailableModel, LoadedModel, LocalRuntime } from './local-runtime.ts';
import { listenOrExplain } from '../core/listen.ts';
import { alsoModelDirs, modelPath, stateDir } from '../core/home.ts';
import { crossSiteReason } from '../ui/origin.ts';
import { chunkReader } from '../core/text.ts';
import { toolPrompt } from './tool-prompt.ts';
import { extractToolCalls, ToolTextFilter } from '../agent/tool-text.ts';
import { readGguf } from './gguf.ts';
import { extractFacts, headDimOf } from './gguf-spec.ts';
import { totalmem } from 'node:os';
import { headStore, type HeadStore } from './head-store.ts';
import { inputTokens, keepHead, TURN_CHECKPOINTS, type SequenceLike, type WrapperLike } from './keep-head.ts';
import { CallHold, readCall, useOfficial, withTools, type Read, type TextParts } from './qwen-official.ts';
import { shapeToolTurns } from './tool-turns.ts';
import { dropNullOptional, nullableOptional } from '../mcp/optional-args.ts';
import { paragraphsOf, standingRules } from '../core/turn-notes.ts';
import { AUX_HEADER, DEFAULT_PRIORITY, isAux, Priority, PRIORITY_HEADER, toPriority } from '../providers/contract.ts';
import { findRunaway, runawayNote, watchParams } from './runaway.ts';
import { OUTPUT_SHARE } from '../agent/window.ts';
import {
  DEFAULT_KV_CACHE_TYPE, KV_CACHE_RATIO, kvCacheTypeFor, describePlacement, isMemoryFailure, optionWant, pickOption, placementOptions, planPlacement, reportedRam, retryLadder, runLadder,
  type KvCacheType, type LadderStep, type PlacementMachine, type PlacementModel, type PlacementPlan,
} from './placement.ts';
import { chosenOption } from './placement-choice.ts';
import { applyHistory, avoidFailed, FAILURE_LABEL, PlacementHistory } from './placement-history.ts';
import { detectPlacementMachine, injectedLoadFailure, loadLimitMs, LoadTimeoutError, placementModelOf } from './placement-machine.ts';
import { steadyNow } from '../core/clock.ts';

/** 暴走を見るときに持っておく直近の長さ。 */
const RUNAWAY_TAIL = 512;
/**
 * ライブラリの名前。文字列の変数にしておく。
 *
 * 名前を直に書くと、型検査がその場で解決しに行き、入っていない場所
 * （CI の npm ci、作業コピー）で「見つからない」と落ちる。実行時に
 * 無いときは、無いと言う道が別にある。型検査には解決させない。
 */
const LLAMA_LIB = 'node-llama-cpp';

/**
 * GPU を使うか。
 *   auto    cuda → vulkan → CPU の順に、動くものを使う（既定）
 *   cuda / vulkan  それだけを試す（動かなければ CPU に落ちず、無いと言う）
 *   off     CPU だけ。前の形。GPU の道で落ちるときの逃げ道として残す
 */
export type GpuMode = 'auto' | 'cuda' | 'vulkan' | 'off';

/**
 * 実際にモデルを動かしている側。`getLlama` が選んだもの。
 *
 * **nvidia-smi に GPU が見えることと、読む側が GPU を使うことは別。**
 * 見えているのに CPU で回し、記憶を使い切って答えない、が実機で起きた
 * （GPU 用の binary を同梱せず、gpu: false で読んでいた）。使っているものを
 * ここに持ち、記録・doctor・選ぶ側の全部がこれを見る。
 */
export interface Backend {
  /** false なら CPU。 */
  gpu: false | 'cuda' | 'vulkan' | 'metal';
  /** GPU の名前。CPU なら空。 */
  devices: string[];
  /** VRAM の総量。CPU なら 0。 */
  vramBytes: number;
  /** CPU になった理由。GPU を使えているときは無い。 */
  reason?: BackendReason;
  /** CPU の素性。ライブラリが報じたものを、そのまま持つ。 */
  cpu?: CpuInfo;
}

/**
 * CPU 側の素性。**遅い理由を、次の回で言えるようにする。**
 *
 * 同じモデル・同じ読み込み時間（12.8 秒 対 13.4 秒）で、**生成だけが 10 倍
 * 違った**（ubuntu で 32 秒の足し算が、Windows のランナーで 342 秒）。
 * ライブラリは CPU 向けの binary を素性ごとに持っていて（`libggml-cpu-haswell`
 * `-sse42` `-x64` など）、動かす機械に合うものを読む。合うものが読めていないと、
 * ここが桁で変わる。**それを記録していなかったので、遅い理由が分からなかった。**
 *
 * `systemInfo` は `CPU : SSE3 = 1 | AVX2 = 1 | …` の形で来る。1 のものだけ拾う。
 */
export interface CpuInfo {
  /** 使える素性の名前（`AVX2` `AVX512` `FMA` など）。 */
  features: string[];
  /** 計算に使える core の数（ライブラリの `cpuMathCores`）。 */
  cores: number;
  /** 使えるスレッドの上限（ライブラリの `maxThreads`）。 */
  threads: number;
}

/** `CPU : SSE3 = 1 | AVX2 = 0 | …` から、1 のものだけ拾う。 */
export function cpuFeatures(systemInfo: string): string[] {
  const out: string[] = [];
  // 頭の `CPU :` は素性ではない。外してから区切る。
  for (const part of String(systemInfo).replace(/^\s*CPU\s*:/i, '').split('|')) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(\d+)\s*$/.exec(part);
    if (m && m[2] !== '0') out.push(m[1]!);
  }
  return out;
}

/** 速さに効く素性。**無いものは無いと言う。** */
const SPEED_FEATURES = ['AVX2', 'AVX512', 'FMA', 'LLAMAFILE', 'REPACK'];
export type BackendReason = 'off' | 'no-binary' | 'load-failed' | 'no-gpu' | 'named-missing';

/** 人に見せる言葉。合図（`BackendReason`）は変えず、ここで引き直す。 */
export const BACKEND_REASON: Record<BackendReason, string> = {
  off: '設定 runtime.gpu が off',
  'no-binary': 'GPU 用の binary が入っていません',
  'load-failed': 'GPU 用の binary は在りますが、この機械では読めませんでした。ドライバが古い形が多いです',
  'no-gpu': '使える GPU が見つかりませんでした',
  // 設定で名指ししたときだけ出る。auto と違い、ライブラリは黙って CPU へ落ちずに投げる。
  'named-missing': '設定 runtime.gpu で名指しした GPU 用の binary が入っていないので、CPU で読みます',
};

/**
 * 読む側が GPU を探すのに要るもの。doctor の案内と docs で同じ文を使う。
 *
 * ライブラリは CUDA を「NVIDIA のドライバ（nvml.dll）と CUDA Toolkit の runtime
 * （cudart64_12.dll・cublas64_12.dll）が PATH に在るとき」だけ試す。Vulkan は
 * vulkan-1.dll（NVIDIA のドライバに入っている）。どちらも無ければ、GPU が
 * 見えていても探さずに CPU になる（実装: node-llama-cpp の detectAvailableComputeLayers）。
 */
export const GPU_NEEDS = 'Vulkan は vulkan-1.dll（NVIDIA のドライバに入っています）、'
  + 'CUDA は CUDA Toolkit の runtime DLL（cudart64_12.dll・cublas64_12.dll）が PATH に要ります。';

/** 記録・doctor に出す一行。同じ文をそれぞれが組まない。 */
export function describeBackend(b: Backend): string {
  if (b.gpu) {
    const name = b.devices.length > 0 ? b.devices.join(', ') : 'GPU';
    const vram = b.vramBytes > 0 ? `、VRAM ${(b.vramBytes / 1024 ** 3).toFixed(1)}GB` : '';
    return `GPU で読みます: ${b.gpu === 'cuda' ? 'CUDA' : b.gpu === 'vulkan' ? 'Vulkan' : b.gpu}（${name}${vram}）`;
  }
  const why = BACKEND_REASON[b.reason ?? 'no-gpu'];
  const cpu = b.cpu;
  if (!cpu) return `CPU で読みます（${why}）`;
  const has = SPEED_FEATURES.filter((f) => cpu.features.includes(f));
  /*
   * **AVX2 が無いことは、名指しで言う。**
   *
   * 在るものを並べるだけだと、無い機械では「短い行」になるだけで、
   * 読む側は遅い理由に辿り着けない。ここがいちばん効く素性なので、
   * 無いときは無いと書く。
   */
  const speed = cpu.features.includes('AVX2')
    ? has.join('・')
    : `AVX2 なし（この機械では何倍も遅くなります）${has.length > 0 ? `・${has.join('・')}` : ''}`;
  const cores = cpu.cores > 0 ? `${cpu.cores} コア` : '';
  const threads = cpu.threads > 0 ? `${cpu.threads} スレッド` : '';
  const machine = [cores, threads].filter(Boolean).join(' / ');
  return `CPU で読みます（${why}・${speed}${machine ? `・${machine}` : ''}）`;
}

/** ライブラリの、こちらが使う分だけの形（`getLlama` が返すもの）。 */
export interface LlamaLike {
  loadModel: (o: {
    modelPath: string; onLoadProgress?: (done: number) => void;
    /** GPU に載せる層。数か、「このコンテキストウィンドウが VRAM に入る範囲で、載るだけ」。渡さなければライブラリが決める。 */
    gpuLayers?: number | { max?: number; fitContext?: { contextSize: number } };
    useMmap?: boolean; useMlock?: boolean; ignoreMemorySafetyChecks?: boolean; loadSignal?: AbortSignal;
  }) => Promise<{
    createContext: (o?: {
      contextSize?: number; sequences?: number; batchSize?: number; ignoreMemorySafetyChecks?: boolean;
      /** KV の型（node-llama-cpp 3.22.4 の名前。GgmlType の名前を文字で渡せる）。 */
      experimentalKvCacheKeyType?: 'Q8_0' | 'F16'; experimentalKvCacheValueType?: 'Q8_0' | 'F16';
    }) => Promise<{
      getSequence: (o?: { tokenPredictor?: unknown; checkpoints?: { max?: number } }) => unknown; dispose?: () => Promise<void>;
    }>;
    /** GPU に載せた層の数。試験のモックには無い。 */
    gpuLayers?: number;
    fileInsights?: { totalLayers?: number };
  }>;
  /** 使っている backend。false なら CPU。試験のモックには無い（＝CPU）。 */
  gpu?: false | 'cuda' | 'vulkan' | 'metal';
  getGpuDeviceNames?: () => Promise<string[]>;
  getVramState?: () => Promise<{ total: number; used: number; free: number }>;
  /** `CPU : SSE3 = 1 | AVX2 = 1 | …`。試験のモックには無い。 */
  systemInfo?: string;
  /** 計算に使える core の数。試験のモックには無い。 */
  cpuMathCores?: number;
  /** 使えるスレッドの上限。試験のモックには無い。 */
  maxThreads?: number;
  /** JSON Schema から文法を作る（答えの形を縛る）。試験のモックには無いことがある（無ければ縛らない）。 */
  createGrammarForJsonSchema?: (schema: unknown) => Promise<unknown>;
  /** 中の llama.cpp の版。試験のモックには無い。 */
  llamaCppRelease?: { repo: string; release: string };
}

/** ライブラリが報じた CPU の素性。報じないものは持たない。 */
function cpuOf(llama: LlamaLike): CpuInfo | undefined {
  const info = typeof llama.systemInfo === 'string' ? llama.systemInfo : '';
  const cores = typeof llama.cpuMathCores === 'number' ? llama.cpuMathCores : 0;
  const threads = typeof llama.maxThreads === 'number' ? llama.maxThreads : 0;
  if (!info && cores === 0 && threads === 0) return undefined;
  return { features: cpuFeatures(info), cores, threads };
}
export interface LlamaLib {
  getLlama: (o?: { gpu?: false | 'auto' | 'cuda' | 'vulkan'; build?: 'never'; logLevel?: 'error' }) => Promise<LlamaLike>;
  LlamaChatSession: new (o: { contextSequence: unknown }) => unknown;
  InputLookupTokenPredictor?: new () => unknown;
  /** ライブラリの版。試験のモックには無い。 */
  getModuleVersion?: () => Promise<string>;
  /** 会話を文字にする部品（`qwen-official.ts`）。試験のモックには無いことがある。 */
  LlamaText?: TextParts['LlamaText'];
  SpecialTokensText?: TextParts['SpecialTokensText'];
}

/**
 * backend を決めて、何を使ったかを持ち帰る。runtime と doctor が同じ道を通る。
 *
 * ライブラリは、GPU 用の binary が無い・読めないときに **console.warn / console.error へ直に**
 * 「A prebuilt binary was not found, falling back to …」と何行も書く（logLevel を通らない。実測）。
 * 利用者にはそのまま貼られ、壊れているようにしか見えない。黙らせて拾い、こちらの言葉で
 * **一行**にする。拾った文から理由（無い／読めない）を引く。
 */
export async function probeBackend(
  lib: LlamaLib, mode: GpuMode = 'auto',
  opts: {
    /**
     * nvidia-smi に GPU が見えているか。見えていない機械では、向こうが何と言おうと
     * 理由は「GPU が無い」（libvulkan だけ在る機械で Vulkan を試して落ちた声を、
     * 「ドライバが古い」と言い直していた。無いものは無い）。分からなければ渡さない。
     */
    gpuSeen?: boolean;
  } = {},
): Promise<{ llama: LlamaLike; backend: Backend }> {
  const heard: string[] = [];
  let llama: LlamaLike;
  try {
    llama = await quietly(heard, () => lib.getLlama({ gpu: mode === 'off' ? false : mode, build: 'never', logLevel: 'error' }));
  } catch (e) {
    /*
     * **名指しで頼まれたときだけ、ライブラリは投げる。**
     *
     * `auto` なら向こうが黙って CPU へ落ちるが、`cuda` / `vulkan` を名指しすると
     * binary が無い機械では `NoBinaryFoundError` を投げる。**文はクラス名だけ**で、
     * 本当の理由（何が足りないか）は拾った console の行の方に在る。
     * ここはそれを外へ出さずに落ちていたので、doctor には
     * `NoBinaryFoundError` だけが残り、見当違いの直し方を出しながら
     * 「動かせます」と言っていた。
     *
     * 名指しが効かないことは言う。**ただし、そこで止めない。**CPU で読める。
     */
    if (mode === 'off') throw e;
    const cpu = await quietly(heard, () => lib.getLlama({ gpu: false, build: 'never', logLevel: 'error' }));
    const info = cpuOf(cpu);
    return {
      llama: cpu,
      backend: { gpu: false, devices: [], vramBytes: 0, reason: 'named-missing', ...(info ? { cpu: info } : {}) },
    };
  }
  const gpu = llama.gpu ?? false;
  if (!gpu) {
    const said = heard.join('\n');
    const reason: BackendReason = mode === 'off' ? 'off'
      : opts.gpuSeen === false ? 'no-gpu'
        : /not found/i.test(said) ? 'no-binary'
          : /not compatible|failed to load/i.test(said) ? 'load-failed'
            : 'no-gpu';
    const info = cpuOf(llama);
    return { llama, backend: { gpu: false, devices: [], vramBytes: 0, reason, ...(info ? { cpu: info } : {}) } };
  }
  const devices = await llama.getGpuDeviceNames?.().catch(() => [] as string[]) ?? [];
  const vram = await llama.getVramState?.().catch(() => undefined);
  const info = cpuOf(llama);
  // GPU でも、載り切らない層は CPU で動く。素性は持ち帰る。
  return { llama, backend: { gpu, devices, vramBytes: vram?.total ?? 0, ...(info ? { cpu: info } : {}) } };
}

/** 呼んでいる間だけ、向こうの console.warn / console.error を拾って黙らせる。 */
async function quietly<T>(into: string[], run: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  const error = console.error;
  const keep = (...args: unknown[]) => { into.push(args.map(String).join(' ')); };
  console.warn = keep;
  console.error = keep;
  try { return await run(); } finally { console.warn = warn; console.error = error; }
}


/**
 * 待つ口。**決め打ちにする。**
 *
 * 空いている口を勝手に使うと、上の層（provider）が繋ぎ先を知る術がない。
 * 設定に書こうにも、毎回変わるので書けない。だから決めておいて、
 * 設定を読むところで同じ番号を入れる（src/config.ts）。
 *
 * 4174 は画面、4175/4176 は preview などに使う。離してある。
 */
export const INPROC_PORT = 4177;

/**
 * その口が空いているか。空いていなければ、次を探す。
 *
 * **決まった口を取り合わない。**もう一つ立ち上がっていたり、前のものが
 * 残っていたりすると、モデルの口（4177）が埋まる。そのとき出るのは
 * 「既に使われています」で、押した人には**モデルが読めない**としか見えない。
 * この機械で三度踏んだ。空いているものを選べば起きない。
 *
 * 探すのは近い番号から。**0（何でもよい）にしない。**繋ぐ側は設定から
 * 番号を組み立てるので、ここで決めた番号を設定へ書き戻す必要がある。
 */
export async function freePortFrom(
  preferred: number,
  tries = 20,
  listen: (port: number) => Promise<boolean> = probe,
): Promise<number | undefined> {
  for (let i = 0; i < tries; i += 1) {
    if (await listen(preferred + i)) return preferred + i;
  }
  return undefined;
}

/** その口で待てるかを、実際に開いて確かめる。開いたら閉じる。 */
async function probe(port: number): Promise<boolean> {
  const { createServer } = await import('node:net');
  return await new Promise<boolean>((ok) => {
    const s = createServer();
    s.once('error', () => ok(false));
    s.listen(port, '127.0.0.1', () => { s.close(() => ok(true)); });
  });
}

export interface InProcOptions {
  /** GGUF の置き場 */
  modelsDir: string;
  /** 選んだ置き方と、読み込みの実測を置く場所。無ければ AAS_HOME のデータの下（試験では仮のフォルダを渡す）。 */
  stateDir?: string;
  /** 待つ口。0 なら空いているものを使う。 */
  port?: number;
  onLog?: (line: string) => void;
  /**
   * 文脈の大きさ（トークン）。既定 8192。
   *
   * 既定の "auto" は、モデルが学習した長さ（32k〜128k）まで取りに行くことが
   * あり、その分の記憶を最初から確保する。8GB の機械ではそれだけで足りなくなる。
   * そういう機械もある。決めておいて、要るなら設定で広げる。
   */
  contextSize?: number;
  /** KV の型。既定 Q8_0（`DEFAULT_KV_CACHE_TYPE`）。f16 で元に戻す（設定 runtime.kvCacheType）。 */
  kvCacheType?: KvCacheType;
  /**
   * ライブラリの読み込み。試験では差し替える。
   * **本物をbundle として用意できない**ので、ここを開けておく。
   */
  load?: () => Promise<unknown>;
  /**
   * 並列に持つ sequence の本数。会話ごとに一本使うので、これが
   * 「同時に何人に答えられるか」になる。既定 `DEFAULT_SEQUENCES`。
   *
   * **速くはならない。止まらなくなるだけ。**CPU は分け合うので、
   * 二人に同時に答えても一人あたりは遅くなる。狙いは「一人が長く考えて
   * いる間、もう一人が待たされない」こと。
   *
   * KV は本数ぶん要る。コンテキストウィンドウ × 本数 が記憶に収まるよう、`fitWindow` が
   * 数えてコンテキストウィンドウを狭める（諸元が読めないときは 1 本に留める）。
   */
  sequences?: number;
  /**
   * 補助の口のコンテキストウィンドウ（トークン）。既定 `AUX_WINDOW`。0 なら補助の口を作らない。
   *
   * 補助の呼び出し（`x-aas-aux: 1`。要る事実を挙げる・指摘かどうかを判じる・検問）は、会話とは別の
   * 小さな context の口で回す。会話の口で回すと、前の頼みの続き（KV）を毎回上書きし、続けて頼んだ会話を
   * 頭から読み直すことになる。KV はこの長さの分だけ余計に要る（開いたときの記録に目安を出す）。
   * 開くのは最初の補助の呼び出しのとき（補助を使わない間は、メモリを使わない）。
   */
  auxWindow?: number;
  /** 補助の口を使わなくなってから閉じるまで（ミリ秒）。既定 AUX_IDLE_MS。0 なら閉じない。 */
  auxIdleMs?: number;
  /**
   * 前の回に読ませた形を保つか（`carryOver`）。既定は保つ。`false` で切る（直す前の形。対の試験に使う）。
   */
  carry?: boolean;
  /** 頼みの頭（ツールの定義と決まり）を、次の頼みのために残すか（`keep-head.ts`）。既定は残す。`false` で切る（対の試験に使う）。 */
  keepHead?: boolean;
  /** 読んだツールの定義をファイルに残すのは、読むのにこれ以上かかったときだけ（ミリ秒）。既定 `SAVE_AFTER_MS`。試験で短くする。 */
  headSaveAfterMs?: number;
  /**
   * 別のプロセス（inproc-host）で動かすときの、操作の口を開けるか。
   * `/control/*` で一覧・読み込み・降ろす・止めるを受ける。
   * 画面のプロセスは、これ越しにしかモデルに触らない。
   */
  control?: boolean;
  /** `/control/shutdown` で止めたあとに呼ぶ（別のプロセスなら、ここで終わる）。 */
  onExit?: () => void;
  /** 列で待つ間の `: queued` の間隔。既定 `QUEUE_HEARTBEAT_MS`。テストで短くする。 */
  queueHeartbeatMs?: number;
  /** 読み込みの進み具合を流す間隔。既定 `LOAD_BEAT_MS`。試験で短くする。 */
  loadBeatMs?: number;
  /** 降ろすとき、答えている最中の口が戻るのを待つ上限（既定 10 秒）。試験で短くする。 */
  unloadWaitMs?: number;
  /** GPU を使うか。既定 'auto'。設定 `runtime.gpu`。 */
  gpu?: GpuMode;
  /** nvidia-smi に GPU が見えているか（`detectMachine`）。CPU になった理由を言い当てるのに使う。 */
  gpuSeen?: boolean;
}

/** 保存先にある GGUF。名前は問わない。共有の保存先なら、前の保存先に残ったものも同じ一覧に出す（同じ名前は渡された保存先の方）。 */
export async function listGguf(dir: string): Promise<AvailableModel[]> {
  const out: AvailableModel[] = [];
  const seen = new Set<string>();
  for (const from of [dir, ...alsoModelDirs(dir)]) {
    for (const name of await readdir(from).catch(() => [] as string[])) {
      if (!name.toLowerCase().endsWith('.gguf') || seen.has(name)) continue;
      seen.add(name);
      const info = await stat(join(from, name)).catch(() => undefined);
      out.push({ ref: name, ...(info ? { sizeBytes: info.size } : {}) });
    }
  }
  return out.sort((a, b) => a.ref.localeCompare(b.ref));
}

/**
 * 先頭が GGUF の印か。
 *
 * 名前だけ .gguf で、中身が配布元の HTML の案内（同意が要る頁）だった、
 * が実際に起きる形。読みに行くと向こうの言葉で落ちる。先に 4 バイト見る。
 */
export async function looksLikeGguf(path: string): Promise<boolean> {
  const { open } = await import('node:fs/promises');
  try {
    const fh = await open(path, 'r');
    try {
      const buf = Buffer.alloc(4);
      const { bytesRead } = await fh.read(buf, 0, 4, 0);
      return bytesRead === 4 && buf.toString('latin1') === 'GGUF';
    } finally { await fh.close(); }
  } catch { return false; }
}

/**
 * この機械の記憶に載るか。
 *
 * GGUF はほぼそのまま記憶に載る（量子化済みなので圧縮の余地は無い）。
 * 記憶より大きいものを読みに行くと、落ちるか、何十分も固まる。
 * 読む前に止めて、そう言う。少し余裕を見る（OS と文脈の分）。
 */
export function tooBigForRam(sizeBytes: number | undefined, ramBytes: number): string | undefined {
  if (!sizeBytes || !ramBytes) return undefined;
  const room = ramBytes * 0.85;
  if (sizeBytes <= room) return undefined;
  const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
  return `この機械の記憶（${gb(ramBytes)}GB）に対して大きすぎます（${gb(sizeBytes)}GB）。`
    + '小さい量子化（Q4_K_M など）か、小さいモデルを置いてください。';
}

/**
 * どの GGUF を読むか決める。
 *
 * **名前の順で先頭を掴まない。**`listGguf` は名前で並べるので、そのまま
 * 先頭を取ると、検証用に大小いくつも置いてある保存先では、**たまたま名前が
 * 前に来た大きいほう**が選ばれる。記憶に辛うじて載る大きさだと、
 * 追い出しが起きて読み込みが何十分も終わらない。**小さいものが同じ
 * フォルダに在っても見ない。**
 *
 * 決め方:
 *   1. 設定で名指しされているものが在れば、それ（利用者が決めたものが最優先）
 *   2. GPU が在るなら、載るもののうち**いちばん大きいもの**（賢い方が良い）
 *   3. GPU が無いなら、載るもののうち**いちばん小さいもの**（速い方が良い）
 *   4. どれも載らないなら、いちばん小さいものを返して、載らないと言わせる
 *
 * **「載る」を「良い」と読んでいた。**GPU の無い機械では、大きいほど
 * 読み込みも生成も遅くなるだけで、賢さは待ち時間で相殺されるどころか、
 * **返ってこないのと同じになる。**8B・4.7GB を CPU に載せると、最初の
 * 送信で何分も待つ（そのあいだ画面は何も言わない、が今日の出発点だった）。
 * 選ぶ口は設定に在るので、**大きい方を使いたい人は、そこで選べる。**
 */
export function chooseModel(
  models: readonly AvailableModel[],
  ramBytes: number,
  wanted?: string,
  opts: { hasGpu?: boolean; vramBytes?: number; fast?: ReadonlySet<string> } = {},
): { chosen: AvailableModel; fits: boolean; why: ChoiceReason } | undefined {
  if (models.length === 0) return undefined;
  const named = wanted ? models.find((m) => m.ref === wanted) : undefined;
  if (named) return { chosen: named, fits: !tooBigForRam(named.sizeBytes, ramBytes), why: 'named' };
  /*
   * **速いメモリ（VRAM と RAM）に丸ごと入るもののうち、いちばん大きいもの。**（利用者の考え方、DECISIONS 2026-11-28）
   * 入り切るなら、大きい方が賢い。入り切らないもの（SSD から読む）は待ちが増えるので、既定には選ばない。
   * 置き方の計画（`fast`: 具合が「快適」か「動く（遅い）」のもの）を呼ぶ側が渡したときだけ、こちらで決める。
   */
  if (opts.fast && opts.fast.size > 0) {
    const fast = models.filter((m) => opts.fast!.has(m.ref));
    if (fast.length > 0) {
      return { chosen: fast.reduce((a, b) => ((b.sizeBytes ?? 0) > (a.sizeBytes ?? 0) ? b : a)), fits: true, why: 'largest-fast' };
    }
  }

  const fitting = models.filter((m) => !tooBigForRam(m.sizeBytes, ramBytes));
  if (fitting.length > 0) {
    const size = (m: AvailableModel) => m.sizeBytes ?? 0;
    const smallest = fitting.reduce((a, b) => (size(b) < size(a) ? b : a));
    const largest = fitting.reduce((a, b) => (size(b) > size(a) ? b : a));
    if (opts.hasGpu === false) return { chosen: smallest, fits: true, why: 'cpu-smallest' };
    /*
     * **VRAM に丸ごと載るもののうち、大きい方。**
     *
     * 「GPU が在るなら大きい方」は、VRAM を数えていなかった。8GB の GPU に
     * 20GB のモデルを選び、載らない分が CPU に溢れて、記憶を使い切って
     * 答えなくなった（実機）。丸ごと載るものが無ければ、小さい方
     * （溢れる量が少ないほど速い）。
     */
    if (opts.hasGpu && opts.vramBytes) {
      const onGpu = fitting.filter((m) => fitsVram(m.sizeBytes, opts.vramBytes));
      if (onGpu.length > 0) {
        return { chosen: onGpu.reduce((a, b) => (size(b) > size(a) ? b : a)), fits: true, why: 'gpu-largest-in-vram' };
      }
      return { chosen: smallest, fits: true, why: 'gpu-none-in-vram' };
    }
    return { chosen: largest, fits: true, why: 'largest' };
  }
  const smallest = models.reduce((a, b) => ((b.sizeBytes ?? 0) < (a.sizeBytes ?? 0) ? b : a));
  return { chosen: smallest, fits: false, why: 'none-fits-ram' };
}

/** なぜそれを選んだか。表示は `CHOICE_WHY` で引き直す。 */
export type ChoiceReason =
  | 'named' | 'largest-fast' | 'gpu-largest-in-vram' | 'gpu-none-in-vram' | 'largest' | 'cpu-smallest' | 'none-fits-ram';

export const CHOICE_WHY: Record<ChoiceReason, string> = {
  named: '設定で決めてあります',
  'largest-fast': 'この PC の速いメモリ（VRAM と RAM）に丸ごと入るもののうち、いちばん大きいもの',
  'gpu-largest-in-vram': 'VRAM に丸ごと載るもののうち大きい方',
  'gpu-none-in-vram': 'VRAM に丸ごと載るものが無いので、載るもののうち小さい方（大きいほど CPU に溢れて遅くなります）',
  largest: 'GPU があるので、載るもののうち大きい方',
  'cpu-smallest': 'GPU が無いので、載るもののうち小さい方（大きいほど待ちます）',
  'none-fits-ram': 'どれもメモリには載り切らないので、いちばん小さいものを分けて置きます',
};

/**
 * 重みが VRAM に丸ごと載るか。KV と計算の作業領域のぶん、二割は空けておく。
 * 載り切らない分は CPU に置かれ、そこが速さを決めてしまう。
 */
export const VRAM_SHARE = 0.8;
export function fitsVram(sizeBytes: number | undefined, vramBytes: number | undefined): boolean {
  if (!sizeBytes || !vramBytes) return false;
  return sizeBytes <= vramBytes * VRAM_SHARE;
}

/**
 * 窓を、この機械の記憶に合わせて決める。
 *
 * **窓はそのまま記憶（KV）になる。**8B のモデルで窓を 8k から 32k へ広げると、
 * それだけで 3.4GB 増える（重み 5GB + KV 4.5GB = 9.5GB）。
 * 16GB の機械では、他が何も動かなくなる。
 *
 * 「機械が固まって、発熱して、煙をあげる」は実際に言われた形。
 * 広げるのは良いが、**広げた分を数えずに広げない。**
 *
 * **数えられないときは、広げない。**
 *
 * ここは「分からないことを理由に絞ると、読めないモデルほど不利になる」として、
 * 諸元が読めないときに `trained` をそのまま通していた。だが KV の大きさが
 * 計算できないだけで、KV が要らなくなるわけではない。`contextLength` だけ
 * 読めて層数や head 数が読めない GGUF は珍しくなく（アーキテクチャごとに
 * 鍵の名前が違う）、そのとき **32768 を記憶の勘定なしで渡していた。**
 *
 * 8B のモデルなら KV だけで +4.5GB。重みと合わせて 16GB の機械の容量を越え、
 * 追い出しが始まって読み込みが終わらなくなる。
 *
 * GGUF がまったく読めないときは 8192 へ落としているのに、半端に読めたときだけ
 * 無防備、という食い違いでもあった。**分からないなら、安全な側に置く。**
 */
/** createContext に渡す KV の型。f16 はライブラリの既定なので渡さない。 */
export function kvCacheOptions(type: KvCacheType = DEFAULT_KV_CACHE_TYPE): { experimentalKvCacheKeyType?: 'Q8_0'; experimentalKvCacheValueType?: 'Q8_0' } {
  return type === 'q8_0' ? { experimentalKvCacheKeyType: 'Q8_0', experimentalKvCacheValueType: 'Q8_0' } : {};
}

export function fitWindow(opts: {
  /** モデルが持っている窓 */
  trained: number;
  layers?: number;
  embedding?: number;
  heads?: number;
  kvHeads?: number;
  /** 一つのヘッドの K・V の次元（GGUF の `attention.key_length`・`value_length`）。無ければ embedding / heads で代える */
  headDim?: number;
  /** KV の型。既定 Q8_0（`DEFAULT_KV_CACHE_TYPE`）。 */
  kvCacheType?: KvCacheType;
  /** 重みの大きさ（ファイルの大きさでよい） */
  weightBytes?: number;
  ramBytes: number;
  max?: number;
  /** これより狭くはしない。狭すぎると、決まりだけで溢れる。 */
  floor?: number;
  /** 諸元が読めないときに、これ以上は広げない。 */
  unknownCap?: number;
  /**
   * 並列に持つ sequence の本数（既定 1）。KV は本数ぶん要る。
   * コンテキストウィンドウ × 本数 が記憶に収まるよう、まずコンテキストウィンドウを狭め、それでも足りなければ本数を減らす。
   */
  sequences?: number;
}): { window: number; sequences: number; why?: string } {
  const want = Math.min(opts.trained, opts.max ?? MAX_WINDOW);
  const floor = opts.floor ?? 4096;
  const wanted = Math.max(1, Math.floor(opts.sequences ?? 1));
  const { layers, embedding, heads } = opts;
  // 一トークンあたりの KV（バイト）。K と V、f16 なら 2 バイト。型の比（Q8_0 は 34/64）で直す。
  // **諸元が欠けていても、0 でも、計算できない。**`head_count_kv` が
  // 「無い（undefined）」なら heads で代えられるが、「0 として書いてある」
  // （壊れた・読み違えた GGUF）なら代えない（`?? ` は 0 を素通しする）。
  // embedding < heads でも headDim が 0 になる。どれも perToken を 0 にする。
  const headDim = !layers || !heads ? 0 : (opts.headDim && opts.headDim > 0 ? opts.headDim : (embedding ? Math.floor(embedding / heads) : 0));
  const kvDim = headDim * (opts.kvHeads || heads || 0);
  const perToken = 2 * (layers ?? 0) * kvDim * 2 * KV_CACHE_RATIO[opts.kvCacheType ?? DEFAULT_KV_CACHE_TYPE];
  if (perToken <= 0) {
    // **KV の大きさを計算できない。広げない。並列もしない。**
    // 数えられないコンテキストウィンドウを N 倍にするのは、数えずに広げるのと同じ
    // （壊れた GGUF で 32768 × 2 本を記憶の勘定なしに開き、機械が固まる）。
    const safe = Math.min(want, opts.unknownCap ?? SAFE_WINDOW);
    const narrowed = safe < want;
    const noParallel = wanted > 1;
    if (!narrowed && !noParallel) return { window: want, sequences: 1 };
    const why = [
      narrowed
        ? 'このモデルの諸元（層数・head 数）が読めないので、記憶に載るかを'
          + `計算できません。安全な ${safe} にしています。`
        : '',
      noParallel
        ? 'このモデルの諸元が読めないので、KV を数えられません。並列は 1 本にしています。'
        : '',
      '設定 → モデル で広げられます。',
    ].filter(Boolean).join('');
    return { window: safe, sequences: 1, why };
  }

  // OS と、計算に使う分を残す。全部を当てにしない。
  const budget = opts.ramBytes * 0.7 - (opts.weightBytes ?? 0);
  // 全 sequence ぶんで使えるトークンの総数。コンテキストウィンドウ × 本数 が、ここに収まる。
  const maxTotal = Math.floor(budget / perToken);
  const gb = (n: number) => (n / 1024 ** 3).toFixed(1);

  // コンテキストウィンドウ × 本数 が収まるなら、そのまま。
  if (want * wanted <= maxTotal) return { window: want, sequences: wanted };

  // 収まらない。**まずコンテキストウィンドウを狭める**（並列は保つ）。
  const perLane = Math.floor(maxTotal / wanted);
  if (perLane >= floor) {
    return {
      window: perLane,
      sequences: wanted,
      why: `コンテキストウィンドウを ${want} から ${perLane} に狭めました`
        + `（この機械の記憶 ${gb(opts.ramBytes)}GB に、コンテキストウィンドウ × 並列 ${wanted} 本を収めるため）`,
    };
  }
  // floor でも wanted 本は載らない。**並列を減らす。**
  // **モデルのコンテキストウィンドウ（trained）を超えない。**floor は下限だが、trained が floor より
  // 狭いモデル（2048〜4095）では、floor をそのまま返すと trained を超え、
  // 記憶の勘定も超える。so want で最後に頭を抑える（`want` は trained 由来）。
  const seq = Math.max(1, Math.floor(maxTotal / floor));
  const window = Math.min(want, Math.max(floor, Math.floor(maxTotal / seq)));
  return {
    window,
    sequences: seq,
    why: `窓を ${want} から ${window} に狭めました`
      + (seq < wanted ? `。並列も ${wanted} 本から ${seq} 本に減らしました` : '')
      + `（この機械の記憶 ${gb(opts.ramBytes)}GB に対して、`
      + `コンテキストウィンドウ ${want} × 並列 ${wanted} 本は入りません）`,
  };
}

/**
 * 「合う型が見つからなかった」ときに落ちてくる先。
 *
 * ライブラリの既定の受け皿で、どのモデルでも一応動く。動くが、
 * **道具の呼び方までは合っていない。**そこを黙らせない。
 */
const GUESSED_WRAPPERS = new Set(['General', 'Llama2Chat']);

/**
 * 窓の上限。
 *
 * 窓はそのまま記憶（KV）の大きさになる。青天井にすると、
 * 大きいモデルで機械が固まる（「打っても返事が来ない」に戻る）。
 */
export const MAX_WINDOW = 32_768;

/**
 * 記憶に載るかを計算できないときの上限。
 *
 * GGUF がまったく読めないときに落とす先（8192）と揃える。
 * **分からないときの振る舞いを、二通りにしない。**
 */
export const SAFE_WINDOW = 8192;

/**
 * 並列に持つ sequence の既定の本数。
 *
 * **1 本だと、同時に一人にしか答えられない**（それが直したかった形）。
 * 2 本にすると、一人が長く考えている間、もう一人の依頼が待たされない。
 *
 * ここを増やすほど、コンテキストウィンドウ（一会話が覚えていられる長さ）は狭くなる
 * （KV は本数ぶん要り、記憶は決まっているため）。16GB・CPU の機械で
 * いくつが良いかは実機で測る。設定 `runtime.parallel` で変えられる。
 * **速さのための数ではない。**CPU は分け合うので、増やすと一人あたりは遅くなる。
 */
export const DEFAULT_SEQUENCES = 2;
/**
 * 補助の口のコンテキストウィンドウの既定（トークン）。開いた会話のコンテキストウィンドウより広くはしない。
 *
 * 補助の呼び出しは短い（決まりと 1 つの問いで、数百トークン）。広くすると KV の分だけメモリが要るので、小さく持つ。
 * これより長い補助の呼び出しは、会話の口へ回す（切り詰めて答えを変えるより、読み直すほうを取る）。
 */
export const AUX_WINDOW = 1024;
/** 前の回の形を保つために、上の層の形より余計に持ってよい長さ（文字）は、コンテキストウィンドウ（トークン）のこの分の 1 まで。 */
export const CARRY_SHARE = 8;
/** 口が前の回に読ませた形（`sent`）と、そのとき上の層から来た形（`plain`）、渡したツールの定義（`tools`）。 */
export interface Carried { sent: ChatMessage[]; plain: ChatMessage[]; tools?: string }
/**
 * 続けて頼まれた会話を、前の回に読ませた形の続きとして組む。
 *
 * 上の層は、決まり（system）の末尾に、回ごとに変わるもの（今の時刻・計算した値・知識の蔵から）を載せる。会話の履歴はその後ろに
 * 在るので、末尾が変わると履歴の手前で前の回と食い違う。KV を途中から消せるモデルは、食い違った所から先だけを読み直す。
 * 消せないモデル（qwen35 など。ライブラリの `needsCheckpoints`）は、チェックポイント（前の回の入力の終わり）まで戻るしかなく、
 * 食い違いがその手前に在ると、会話を頭から全部読み直す（実測: 9B で 2 回目の入力 253 トークンを全部）。
 *
 * だから、前の回の続きである間は、前の回に読ませた形（決まりも含めて）をそのまま置き、そこからの履歴を足し、
 * 決まりの変わった分（段落で比べ、最初に違う段落から後ろ）を、いまの問いの直前に system として足す。
 * ツールを続けて呼ぶ回も同じに扱う。ツールの結果のあとには、続きを促す一言（`CONTINUE`）を読ませている。次の手の履歴に
 * それが無いと、そこで食い違い、会話の最初の入力の終わりまで戻って、前の手までの結果を毎回読み直す（実測: 4B で、手ごとに
 * 読む量が 128、191、254 … 840 トークンと増え、待ちが 7 秒から 47 秒になった）。だから `sent` には、その一言も入れて渡す。
 * 消えた資料（計算した値、短い一言の読み方）は、読ませたまま残るので、外れたことを、足す決まりの最初に書く（B-135）。
 * 資料より前の段落（だれとして答えるか、利用者の決まり、二度としないこと）が消えたか変わったときは、外れたと伝えても、
 * 手元のモデルは古い文に従い続けるので、続きとして組まない（問いかけのあとの作業も、ここで分かれる。B-134）。足しただけなら続ける。
 * 続きでない（履歴が刈られた・縮められた・別の会話）とき、余計に持つ長さが `capChars` を超えるときも、`undefined` を返す
 * （上の層の形のまま読む。読み直しになるだけ）。
 */
export function carryOver(
  prev: Carried | undefined, incoming: ChatMessage[], capChars: number,
): { messages: ChatMessage[]; moved: number } | undefined {
  if (!prev || prev.plain.length < 2 || incoming.length < prev.plain.length + 2) return undefined;
  if (incoming[0]!.role !== 'system' || prev.plain[0]!.role !== 'system') return undefined;
  const face = (m: ChatMessage): string => JSON.stringify([m.role, m.content, m.tool_calls ?? [], m.tool_call_id ?? '']);
  for (let i = 1; i < prev.plain.length; i += 1) {
    if (face(incoming[i]!) !== face(prev.plain[i]!)) return undefined;
  }
  const last = incoming.at(-1)!;
  if (incoming[prev.plain.length]!.role !== 'assistant' || (last.role !== 'user' && last.role !== 'tool')) return undefined;
  const was = paragraphsOf(prev.plain[0]!.content);
  const now = paragraphsOf(incoming[0]!.content);
  if (was[0] !== now[0] || standingRules(prev.plain[0]!.content).some((p) => !now.includes(p))) return undefined;
  let same = 0;
  while (same < was.length && same < now.length && was[same] === now[same]) same += 1;
  const title = (p: string): string => [...p.trim().split('\n', 1)[0]!].slice(0, 40).join('');
  const titles = new Set(now.map(title));
  // 同じ見出しで書き直した段落は、後ろに足す分で分かるので、数えない
  const gone = was.slice(same).map(title).filter((t) => t !== '' && !titles.has(t));
  const delta = [
    ...(gone.length > 0 ? [`前に渡した決まりのうち、次で始まる段落は外れました（いまの問いには当てはめないでください）: ${gone.map((t) => `「${t}」`).join('')}`] : []),
    ...now.slice(same),
  ].join('\n\n');
  // ツールの結果で終わる手では、問いが無い（続きを促す一言は、呼ぶ側が足す）。変わった決まりは結果の後ろに置く
  const changed = delta ? [{ role: 'system', content: delta }] : [];
  const added = incoming.slice(prev.plain.length);
  const messages = last.role === 'user'
    ? [...prev.sent, ...added.slice(0, -1), ...changed, last]
    : [...prev.sent, ...added, ...changed];
  // ツールを呼んだだけの返事は、本文を null で送る相手が居る（OpenAI の形）
  const chars = (ms: ChatMessage[]): number => ms.reduce((n, m) => n + (m.content ?? '').length, 0);
  if (chars(messages) - chars(incoming) > capChars) return undefined;
  return { messages, moved: delta.length };
}
/** 補助の呼び出しが補助の口に入るかの見当。日本語は 1 文字がおよそ 1 トークンなので、文字数で見て半分までを入るとする。 */
export function fitsAux(chars: number, auxWindow: number): boolean {
  return auxWindow > 0 && chars <= auxWindow / 2;
}
/**
 * 列で待っている間、何 ms ごとに `: queued` を打つか。
 * 上の層は最初のトークンまでの上限（10 分）を数えているが、**並んでいる時間は停滞ではない**。
 * 打ち続ければ、上の層は待ちを延ばせる（`openai-compatible.ts`）。
 */
export const QUEUE_HEARTBEAT_MS = 15_000;
/** 読み込みの進み具合を流す間隔。 */
export const LOAD_BEAT_MS = 2_000;

export class InProcRuntime implements LocalRuntime {
  readonly id = 'inproc';
  readonly #opts: InProcOptions;
  #server?: Server;
  #url = '';
  /** 読み込んだもの。ref ごとに一つ。 */
  readonly #sessions = new Map<string, Held>();
  /** 降ろしたあと。読み込みの途中だったものが口を立て直さないためのフラグ。 */
  #down = false;
  /**
   * 読み込んでいる最中のもの。
   *
   * 数GBを10〜60秒かけて読む。その間に二人目が来ると、**同じものを
   * もう一度読み始める**。二重に持つので、メモリが足りない機械では
   * そこで落ちる。落ちなくても倍の時間待たされる。
   * 二人目には、一人目の約束をそのまま渡す。
   */
  readonly #loading = new Map<string, Promise<Held>>();
  /** 降ろしている最中のもの（降ろし終えるまで、同じものをもう一度読まない・二つ載せない）。 */
  readonly #unloading = new Map<string, Promise<void>>();
  /** 試験の口（AAS_TEST_LOAD_FAILS）で、何段落としたか。 */
  readonly #injected = { used: 0 };
  /**
   * 読み込みと生成の実測を覚える口（docs/PLACEMENT.md の「使うほど計画が当たる」）。
   * 試験（node --test の中）では、置く所を渡されたときだけ覚える（試験どうしが、前の試験の「読めなかった」を引きずらない）。
   */
  #historyStore?: PlacementHistory | null;
  get #history(): PlacementHistory | undefined {
    if (this.#historyStore === undefined) {
      this.#historyStore = this.#opts.stateDir !== undefined ? new PlacementHistory(this.#opts.stateDir)
        : process.env.NODE_TEST_CONTEXT === undefined ? new PlacementHistory() : null;
    }
    return this.#historyStore ?? undefined;
  }
  /** 読み込みの進み具合（%）。別のプロセスから訊かれたときに答える。 */
  readonly #progress = new Map<string, number>();
  /** 切り替え（降ろして読む）を一つずつ通す列。 */
  #switching: Promise<void> = Promise.resolve();
  /** KV の型。既定 Q8_0。設定 runtime.kvCacheType で f16 に戻せる。 */
  get #kvType(): KvCacheType { return this.#opts.kvCacheType ?? DEFAULT_KV_CACHE_TYPE; }
  /** モデルごとに実際に使う KV の型（ヘッドの次元が 32 で割り切れないモデルは f16）。 */
  readonly #kvTypes = new Map<string, KvCacheType>();
  async #kvTypeOf(ref: string): Promise<KvCacheType> {
    const want = this.#kvType;
    if (want === 'f16') return want;
    const known = this.#kvTypes.get(ref);
    if (known) return known;
    const facts = await readGguf(modelPath(this.#opts.modelsDir, ref)).then(extractFacts).catch(() => undefined);
    const type = facts ? kvCacheTypeFor(want, facts) : want;
    if (type !== want) this.#opts.onLog?.(`${ref}: ヘッドの次元が 32 で割り切れないので、KV は f16 で持ちます（Q8_0 では context を作れません）`);
    this.#kvTypes.set(ref, type);
    return type;
  }
  /**
   * ライブラリの本体（`getLlama` の結果）と、選ばれた backend。**一度だけ作る。**
   * モデルごとに作ると、backend の初期化（CUDA なら数秒）を毎回やり直す。
   */
  #llama?: Promise<{ llama: LlamaLike; backend: Backend }>;

  constructor(opts: InProcOptions) {
    this.#opts = opts;
  }

  list(): Promise<AvailableModel[]> {
    return listGguf(this.#opts.modelsDir);
  }

  /** 口を先に立てる（読み込みはしない）。別のプロセスで動かすときの入口。 */
  async serve(): Promise<string> {
    await this.#serve();
    return this.#url;
  }

  loaded(): string[] {
    return [...this.#sessions.keys()];
  }

  /**
   * 読んだものの「道具の呼び方」。当てずっぽうなら、そう分かる形で返す。
   * 画面と `doctor` から見る。**確かめる先が無いと、疑う先だけが増える。**
   */
  /**
   * 実際に開いた窓。
   *
   * **開く側と、見積もる側が別の数字を持たない。**上の層は設定から
   * 見積もっていたので、狭められたときは溢れ（返事が来なくなる）、
   * 広げたときは刈りすぎる（窓を余らせる）。
   */
  windowOf(ref: string): number | undefined {
    return this.#sessions.get(ref)?.window;
  }

  wrappers(): { ref: string; wrapper: string; guessed: boolean }[] {
    return [...this.#sessions.entries()].map(([ref, h]) => ({
      ref, wrapper: h.wrapper, guessed: GUESSED_WRAPPERS.has(h.wrapper),
    }));
  }

  /**
   * 実際に使う backend。**読む前に分かる**（ライブラリを起こすだけで、モデルは読まない）。
   * 選ぶ側はこれを見る。nvidia-smi に見えるかどうかでは決めない。
   */
  async backend(): Promise<Backend> {
    return (await this.#llamaInstance()).backend;
  }

  /** どう置いても入らないものか（読まずに分かる範囲で）。計画を立てられないときは、断らない。 */
  async #canPlace(ref: string): Promise<boolean> {
    try {
      const { backend } = await this.#llamaInstance();
      const machine = await detectPlacementMachine({
        modelsDir: this.#opts.modelsDir,
        ...(backend.gpu && backend.vramBytes > 0 ? { gpu: { vramBytes: backend.vramBytes } } : {}),
      });
      return planPlacement(await placementModelOf(modelPath(this.#opts.modelsDir, ref), ref), machine).possible;
    } catch { return true; }
  }

  /** 読んだモデルの、実際の配置。画面に出す。 */
  placementOf(ref: string): PlacementPlan | undefined {
    return this.#sessions.get(ref)?.placement;
  }

  /** 読み込みの進み具合（%）。読んでいなければ undefined。 */
  progressOf(ref: string): number | undefined {
    return this.#progress.get(ref);
  }

  #llamaInstance(): Promise<{ llama: LlamaLike; backend: Backend }> {
    if (!this.#llama) {
      const made = (async () => {
        const lib = await this.#lib();
        const got = await probeBackend(lib, this.#opts.gpu ?? 'auto',
          this.#opts.gpuSeen !== undefined ? { gpuSeen: this.#opts.gpuSeen } : {});
        this.#opts.onLog?.(describeBackend(got.backend));
        return got;
      })();
      // 失敗を覚えたままにしない。次に呼ばれたときに、済んだ失敗をもう一度返すことになる。
      made.catch(() => { if (this.#llama === made) this.#llama = undefined; });
      this.#llama = made;
    }
    return this.#llama;
  }

  async ensureLoaded(ref: string): Promise<LoadedModel> {
    const began = steadyNow();
    if (this.#down) throw new Error('止めています');
    // 同じものを降ろしている最中なら、済んでから読む（古い重みと二重に載せない）
    await this.#unloading.get(ref);
    if (!this.#sessions.has(ref)) {
      let load = this.#loading.get(ref);
      if (!load) {
        load = this.#load(ref);
        this.#loading.set(ref, load);
        // 失敗したら覚えたままにしない。次に呼ばれたときに、
        // 済んだ失敗をもう一度返すことになる。
        load.catch(() => undefined).finally(() => { this.#loading.delete(ref); });
      }
      const held = await load;
      // 読んでいる最中に降ろされた。**読み終えた側が口を立て直さない。**
      // 立て直すと、止めたはずのプロセスが口を開いたまま生き続ける。
      if (this.#down) {
        await held.context.dispose?.().catch(() => undefined);
        await held.model?.dispose?.().catch(() => undefined);
        throw new Error('止めています');
      }
      this.#sessions.set(ref, held);
    }
    if (this.#down) throw new Error('止めています');
    await this.#serve();
    const placement = this.#sessions.get(ref)?.placement;
    return { baseUrl: this.#url, model: ref, loadSeconds: (steadyNow() - began) / 1000, ...(placement ? { placement } : {}) };
  }

  /** 実際に読む。**必ず #loading 越しに呼ぶ。** */
  async #load(ref: string): Promise<Held> {
    const lib = await this.#lib();
    /*
     * build: 'never' — 同梱の binary が無い・読めないとき、既定では
     * llama.cpp を GitHub から取ってきて手元で組もうとする（実測）。
     * 網の無い機械では固まり、あっても何十分もかかる。**組まずに、無いと言う。**
     *
     * gpu は既定 'auto'（cuda → vulkan → CPU）。**ここは gpu: false で読んでいた。**
     * 「同梱しているのは CPU の binary だけだから、探させない」という理由だったが、
     * その結果 RTX の機械でも CPU で回り、記憶を使い切って答えなかった（実機）。
     * いまは GPU 用の binary も同梱する（release.yml）。探すときの向こうの声は
     * probeBackend が拾って、こちらの一行（describeBackend）にする。
     */
    const first = await this.#llamaInstance();
    try {
      return await this.#loadOn(ref, lib, first);
    } catch (e) {
      /*
       * GPU で読めなかったら、CPU で読み直す。
       *
       * GPU の部品が起きても、ドライバや VRAM の都合で、重みや KV を載せる所で落ちる機械がある。
       * そこで止めると「動かない」になる（CPU だけで読む CharacterDesigner は動いていた）。
       * 遅くても答える方を取る。以後この本体は CPU のまま使う（落ちた GPU を毎回試さない）。
       */
      // 時間切れは GPU のせいとは限らない。同じ長さをもう一度待たせない
      if (!first.backend.gpu || this.#down || e instanceof LoadTimeoutError) throw e;
      this.#opts.onLog?.(`GPU で読めなかったので、CPU で読み直します（${e instanceof Error ? e.message : String(e)}）`);
      const cpu = await probeBackend(lib, 'off');
      const fallback = { llama: cpu.llama, backend: { ...cpu.backend, reason: 'load-failed' as const } };
      this.#llama = Promise.resolve(fallback);
      this.#opts.onLog?.(describeBackend(fallback.backend));
      return this.#loadOn(ref, lib, fallback);
    }
  }

  /**
   * 選んだ本体（GPU か CPU）で読む。
   *
   * **先に配置の計画を立て、その計画で読む。**ここは、ライブラリの既定に任せて読み、そのあとで
   * コンテキストウィンドウを決めていた。GPU の層とコンテキストウィンドウを別々に決めるので、層で VRAM を使い切ったあとに
   * KV が入らず落ち、CPU で丸ごと読み直していた。メモリより大きいモデルは、読む前に断っていた。
   * いまは、GPU に載るだけ・残りはメモリ・入り切らない分は SSD、を一つの計画で決め、落ちたら段を下げて読み直す。
   */
  async #loadOn(ref: string, lib: LlamaLib, { llama, backend }: { llama: LlamaLike; backend: Backend }): Promise<Held> {
    const at = modelPath(this.#opts.modelsDir, ref);
    // **窓は、モデルが持っているぶんを使う。**
    // 8192 の決め打ちだったので、32k 使えるモデルでも 8k しか使えなかった。
    // 覚えや決まりを載せると、それだけで埋まる。切り詰める前に、窓を広げる。
    //
    // **並列に持つ本数（sequences）も、ここで決まる。**KV は本数ぶん要るので、
    // コンテキストウィンドウ × 本数 が記憶に収まるよう #windowFor（fitWindow）が数えてある。
    const wanted = await this.#windowFor(ref, backend);
    const free = backend.gpu ? await llama.getVramState?.().then((v) => v.free).catch(() => undefined) : undefined;
    const machine = await detectPlacementMachine({
      modelsDir: this.#opts.modelsDir,
      ...(backend.gpu && backend.vramBytes > 0
        ? { gpu: { vramBytes: backend.vramBytes, ...(backend.devices[0] ? { name: backend.devices[0] } : {}), ...(typeof free === 'number' ? { freeVramBytes: free } : {}) } }
        : {}),
      ...(backend.cpu?.cores ? { cores: backend.cpu.cores } : {}),
    });
    const facts = await placementModelOf(at, ref);
    const kvType = await this.#kvTypeOf(ref);
    facts.kvCacheType = kvType;
    // コンテキストウィンドウを利用者が決めたなら、縮めない（本人の選択）。モデルの長さでも切らない
    const fixed = this.#opts.contextSize;
    if (fixed) facts.trainedContext = Math.max(facts.trainedContext ?? 0, fixed);
    // 選んである置き方（docs/PLACEMENT.md の「置き方を選ぶ」）。コンテキストウィンドウを設定で決めてあるなら、そちらが先（本人が数で決めた）
    // 補助の口の KV も計画に入れる（開くのは最初の補助の呼び出しのときだが、開いたときに足りなくならないように）
    const base = {
      context: wanted.window, sequences: wanted.sequences, ...(fixed ? { minContext: fixed } : {}),
      auxContext: Math.max(0, Math.floor(this.#opts.auxWindow ?? AUX_WINDOW)),
    };
    const picked = pickOption(placementOptions(facts, machine, base), fixed ? 'auto' : await chosenOption(ref, this.#opts.stateDir));
    if (picked.id !== 'auto') this.#opts.onLog?.(`${ref}: 選んである置き方（${picked.label}）で読みます`);
    const ladder = retryLadder(facts, machine, optionWant(picked.id, facts, base));
    if (!ladder[0]!.plan.possible) {
      const no = ladder[0]!.plan;
      throw new Error([`${ref}: ${describePlacement(no)}`, ...no.wouldHelp.slice(1).map((h) => `動かすには: ${h}`)].join('\n'));
    }
    // 使うほど当てる: 前に読めなかった段は最初から避け、速さの目安と待つ長さは実測で置き換える（実測が無ければ見当のまま）
    const history = this.#history;
    const past = history ? await history.read() : [];
    const avoided = avoidFailed(ladder, facts, machine, past);
    for (const { step, why } of avoided.skipped) {
      this.#opts.onLog?.(`${ref}: 前に${FAILURE_LABEL[why]}置き方（コンテキストウィンドウ ${step.plan.contextSize} × ${step.plan.sequences} 本・GPU ${step.plan.gpuLayers} 層）を避けて、次の段から読みます`);
    }
    // 覚えるときの鍵は、見当のままの計画（実測で置き換えた後の値では引かない）
    const asPlanned = new Map<LadderStep, PlacementPlan>();
    const steps = avoided.steps.map((s) => {
      const next = { ...s, plan: applyHistory(s.plan, facts, machine, past) };
      asPlanned.set(next, s.plan);
      return next;
    });
    const planned = steps[0]!.plan;
    // 大きいモデルのときだけ言う（どれも載る小さいモデルで、毎回一行増やさない）
    if (planned.fit !== 'comfortable' || planned.shrunk.length > 0 || planned.gpuLayers > 0) {
      this.#opts.onLog?.(`配置の計画（${planned.fitLabel}）: ${describePlacement(planned)}`);
      for (const line of planned.shrunk) this.#opts.onLog?.(`配置の計画: ${line}`);
    }

    // 数GBを読むので、10〜60秒かかる。**黙って待たせない。**
    // 進み具合を出さないと、また「固まった」に見える。
    let last = -1;
    const onLoadProgress = (done: number): void => {
      const pct = Math.floor(done * 100);
      this.#progress.set(ref, pct);
      // 1% ごとに言うと流れが埋まる。10% ごとに一度。**読み終えた 100% は必ず言う**
      // （99% で止まった記録は、読み終えたのか固まったのかが分からない。本物のライブラリで 74% → 99% で終わっていた）
      if (pct < last + 10 && !(pct >= 100 && last < 100)) return;
      last = pct;
      this.#opts.onLog?.(`読み込み中 ${pct}%: ${ref}`);
    };
    type Loaded = Awaited<ReturnType<LlamaLike['loadModel']>>;
    let kept: { model: Loaded; key: string } | undefined;
    const drop = async (): Promise<void> => {
      const model = kept?.model;
      kept = undefined;
      await (model as { dispose?: () => Promise<void> } | undefined)?.dispose?.().catch(() => undefined);
    };
    const loadStep = async (step: LadderStep): Promise<{ model: Loaded; context: Awaited<ReturnType<Loaded['createContext']>>; plan: PlacementPlan }> => {
      const plan = step.plan;
      // 試験の口: 最初の N 段を、メモリが足りない形で落とす（立てなければ何もしない）
      const injected = injectedLoadFailure(this.#injected);
      if (injected) throw new Error(injected);
      // GPU の層: 計画どおりの段では「このコンテキストウィンドウが VRAM に入る範囲で、載るだけ」とライブラリに頼む
      // （ライブラリはテンソルごとの本当の大きさと、今の空きで数える。こちらの層の数は見当）。段を下げたら、上限を付ける。
      // GPU を使わない本体では渡さない（今までどおり）
      const gpuLayers = !backend.gpu ? undefined
        : step.id === 'cpu-only' ? 0
          : {
              ...(step.id === 'as-planned' ? {} : { max: plan.gpuLayers }),
              fitContext: { contextSize: plan.contextSize * plan.sequences },
            };
      const key = JSON.stringify(gpuLayers ?? 'auto');
      // 層の載せ方が変わらない段（コンテキストウィンドウだけ狭める）では、読んだ重みをそのまま使う（数GBを読み直さない）
      if (kept && kept.key !== key) await drop();
      if (!kept) {
        last = -1;
        /*
         * **待つ上限は、こちらの時計で切る。**
         *
         * 合図（loadSignal）を渡すだけだと、ライブラリが合図を見ない所（ファイルを読む呼び出しの中）で固まったときに、
         * いつまでも返らない。こちらで競わせ、上限で必ず返す。遅れて読み終えた重みは、届いたときに解く（置きっぱなしにしない）。
         */
        const limitMs = loadLimitMs(plan.timeouts.loadMs);
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => { stop.abort(); reject(new LoadTimeoutError(ref, limitMs)); }, limitMs);
        });
        const loading = llama.loadModel({
          modelPath: at,
          onLoadProgress,
          ...(gpuLayers !== undefined ? { gpuLayers } : {}),
          // メモリに入り切らない計画では、ファイルの写しで読み、メモリには固定しない。ライブラリの見張り（足りないと断る）も外す
          ...(plan.ignoreMemorySafetyChecks ? { useMmap: true, useMlock: false, ignoreMemorySafetyChecks: true } : {}),
          loadSignal: stop.signal,
        });
        const model = await Promise.race([loading, late]).catch((e: unknown) => {
          if (!stop.signal.aborted) throw e;
          void loading.then((m) => (m as { dispose?: () => Promise<void> }).dispose?.()).catch(() => undefined);
          throw new LoadTimeoutError(ref, limitMs);
        }).finally(() => clearTimeout(timer));
        kept = { model, key };
        // 読み終えた。ライブラリが最後の 100% を言わなくても、記録には残す
        onLoadProgress(1);
      }
      const model = kept.model;
      // GPU に何層載ったか。**載り切らなかったときは、それが遅い理由。**言わないと、
      // 「GPU で読んでいるのに遅い」の原因を別の所に探すことになる。
      if (backend.gpu && typeof model.gpuLayers === 'number') {
        const total = model.fileInsights?.totalLayers;
        this.#opts.onLog?.(typeof total === 'number' && model.gpuLayers < total
          ? `GPU に ${model.gpuLayers}/${total} 層を載せました（載り切らない分は CPU で動くので、遅くなります）`
          : `GPU に ${model.gpuLayers}${typeof total === 'number' ? `/${total}` : ''} 層を載せました`);
      }
      // バッチは、ライブラリの既定（512 まで）と違うときだけ渡す
      const usual = Math.min(plan.contextSize, 512);
      const context = await model.createContext({
        contextSize: plan.contextSize, sequences: plan.sequences,
        ...(plan.batchSize !== usual ? { batchSize: plan.batchSize } : {}),
        ...(plan.ignoreMemorySafetyChecks ? { ignoreMemorySafetyChecks: true } : {}),
        ...kvCacheOptions(kvType),
      });
      return { model, context, plan };
    };
    // context を作れなかったら（KV が入らない等）、段を下げて読み直す。どの段でも駄目なら、読んだ重みを解いてから投げる
    // （解かないと、次に読むたびに重みが一つずつ増えていた）
    // 一段ごとに、読めた秒数か、読めなかった理由（メモリの不足・時間切れ）を覚える。壊れたファイルのような失敗は覚えない
    const tracked = async (step: LadderStep): ReturnType<typeof loadStep> => {
      const began = steadyNow();
      const key = asPlanned.get(step) ?? step.plan;
      try {
        const loaded = await loadStep(step);
        await history?.recordLoad(facts, machine, key, (steadyNow() - began) / 1000);
        return loaded;
      } catch (e) {
        const why = e instanceof LoadTimeoutError ? 'timeout' : isMemoryFailure(e) ? 'memory' : undefined;
        if (why) await history?.recordFailure(facts, machine, key, why);
        throw e;
      }
    };
    const got = await runLadder(steps, tracked, (line) => this.#opts.onLog?.(`${ref}: ${line}`)).catch(async (e: unknown) => {
      await drop();
      throw e;
    });
    const { model, context } = got.value;
    const placement: PlacementPlan = {
      ...got.value.plan,
      ...(backend.gpu && typeof model.gpuLayers === 'number' ? { gpuLayers: model.gpuLayers } : {}),
    };
    const contextSize = placement.contextSize;
    const sequences = placement.sequences;
    if (contextSize !== wanted.window || sequences !== wanted.sequences) {
      this.#opts.onLog?.(`コンテキストウィンドウ: ${contextSize}・並列 ${sequences} 本で開きました（配置の計画に合わせました）`);
    }
    /*
     * 先読み（token predictor、prompt lookup）は使わない。
     *
     * ライブラリは「当てが外れれば生成し直すので出力は変わらない」と書いているが、本物の重みでは変わった。
     * 「1 から 15 までの数を…」と頼むと、Qwen3.5 の 4B も 9B も `for (let i = 15; …)` と書いた（入力の 15 を採った）。
     * 先読みを切ると、同じ 9B が `for (let i = 1; …)` と書き、作る・直すの両方が通った（2026-10-31、DECISIONS 202）。
     * 速さより正しさを取る。CharacterDesigner（同じ機械で動いている）も先読みを使っていない。
     */
    /*
     * **会話ごとに一本、sequence と LlamaChatSession を持つ。**
     *
     * ここが「同時に一人にしか答えられない」を直した本体。node-llama-cpp は
     * 一つの context から sequences 本の sequence を取れて、llama.cpp が同じ
     * batch に載せて並列に評価する。LlamaChatSession は履歴を持つので、一本を
     * 二人で使うと混ざる。だから **本数ぶん別々に持ち**、依頼ごとに空いた一本を
     * 貸す（LanePool）。
     */
    const lanes: ChatLane[] = [];
    try {
      for (let i = 0; i < sequences; i += 1) {
        const sequence = context.getSequence({ checkpoints: { max: TURN_CHECKPOINTS } });
        lanes.push(openLane(lib, sequence));
      }
    } catch (e) {
      // context を作れた後で落ちても、context と重みを解いてから投げる（解かないと、読むたびに溜まる）
      await (context as { dispose?: () => Promise<void> }).dispose?.().catch(() => undefined);
      await (model as { dispose?: () => Promise<void> }).dispose?.().catch(() => undefined);
      throw e;
    }
    const wrapper = lanes[0]!.chatWrapper?.wrapperName ?? '不明';
    this.#opts.onLog?.(`読み込みました: ${ref}（道具の呼び方: ${wrapper}${lanes[0]!.official ? ' の公式の型' : ''}、並列 ${sequences} 本）`);
    if (GUESSED_WRAPPERS.has(wrapper)) {
      this.#opts.onLog?.(
        `${ref} に合う道具の呼び方が分からず、当てずっぽうの型（${wrapper}）にしました。`
        + '道具は本文で渡して、本文から拾います（型に頼りません）。'
        + '守れないモデルもあるので、うまく呼べないときは道具呼び出しを学んだモデル（Qwen など）を置いてください。',
      );
    }
    return {
      context, model: model as Held['model'], wrapper, window: contextSize, lanes: new LanePool(lanes), active: new Set(), placement,
      // 補助の口は、最初の補助の呼び出しで開く（補助を使わない間は、KV の分のメモリを使わない）
      openAux: () => this.#openAux(ref, lib, model, contextSize, facts.kvBytesPerToken),
      ...await this.#headsFor(ref, at, lib, llama, { kvType, sequences }),
      measure: { model: facts, machine, plan: asPlanned.get(got.step) ?? got.step.plan },
    };
  }

  /**
   * 読んだツールの定義を残すファイル（`head-store.ts`）。条件には、状態の形が変わりうる物を全部入れる（1 つでも違えば使わない）。
   * 試験（node --test の中）では、フォルダを渡されたときだけ使う（`#history` と同じ）。
   */
  async #headsFor(ref: string, path: string, lib: LlamaLib, llama: LlamaLike, opened: { kvType: KvCacheType; sequences: number }): Promise<{ heads?: HeadStore }> {
    const root = this.#opts.stateDir ?? (process.env.NODE_TEST_CONTEXT === undefined ? stateDir() : undefined);
    if (this.#opts.keepHead === false || root === undefined) return {};
    try {
      const file = await stat(path);
      return {
        heads: headStore({
          dir: join(root, 'heads'),
          conditions: {
            ref, bytes: file.size, at: file.mtimeMs, ...opened, gpu: llama.gpu ?? false,
            lib: await lib.getModuleVersion?.(), llama: llama.llamaCppRelease,
          },
          ...(this.#opts.headSaveAfterMs === undefined ? {} : { saveAfterMs: this.#opts.headSaveAfterMs }),
          onLog: (line) => this.#opts.onLog?.(`${ref}: ${line}`),
        }),
      };
    } catch (e) {
      // 残せなくても答えは作れる（起動のたびに、最初の頼みで読み直すだけ）
      this.#opts.onLog?.(`${ref}: 読んだツールの定義を、次の起動のために残せません（${e instanceof Error ? e.message : String(e)}）`);
      return {};
    }
  }

  /** 補助の口。最初に要るときに 1 度だけ開く。開けなかったら、以後は開き直さない（毎回の呼び出しを遅くしない）。 */
  #auxOf(held: Held): Promise<AuxLanes | undefined> {
    held.aux ??= held.openAux ? held.openAux() : Promise.resolve(undefined);
    return held.aux;
  }

  /** 補助の口を使い始めた。閉じる予定を取り消す。 */
  #auxBegin(held: Held): void {
    held.auxBusy = (held.auxBusy ?? 0) + 1;
    if (held.auxIdle) { clearTimeout(held.auxIdle); delete held.auxIdle; }
  }

  /**
   * 補助の口を使い終えた。しばらく（auxIdleMs、既定 5 分）使わなければ閉じて、KV の分のメモリを返す
   * （Qwen3-0.6B で RSS が約 114MB 減った。docs/DECISIONS.md 速さとメモリ）。次に要れば開き直す（開くのは 1 秒足らず）。
   */
  #auxDone(held: Held): void {
    held.auxBusy = Math.max(0, (held.auxBusy ?? 1) - 1);
    const idle = this.#opts.auxIdleMs ?? AUX_IDLE_MS;
    if (held.auxBusy > 0 || !(idle > 0) || !Number.isFinite(idle)) return;
    if (held.auxIdle) clearTimeout(held.auxIdle);
    held.auxIdle = setTimeout(() => { this.#closeAux(held).catch(() => { /* 閉じ損ねても、降ろすときに解く */ }); }, idle);
    held.auxIdle.unref();
  }

  async #closeAux(held: Held): Promise<void> {
    delete held.auxIdle;
    if ((held.auxBusy ?? 0) > 0 || !held.aux || !held.openAux) return;
    const was = held.aux;
    // 先に外す。閉じている間に来た補助の呼び出しは、新しい口を開く（閉じかけの口は貸さない）
    delete held.aux;
    const aux = await was;
    if (!aux) return;
    await aux.lanes.close();
    await aux.context.dispose?.().catch(() => { /* すでに解けている */ });
    this.#opts.onLog?.('補助の口を閉じました（しばらく使わなかったので、KV の分のメモリを返しました）');
  }

  /**
   * 補助の口を開く。会話の context とは別の、小さな context に 1 本。
   *
   * 開けなければ（メモリが足りない等）、補助の口は無しで続ける。補助の呼び出しは会話の口で回り、
   * 続けて頼むと読み直しになるが、答えは変わらない。読み込みは落とさない。
   */
  async #openAux(
    ref: string, lib: LlamaLib, model: Awaited<ReturnType<LlamaLike['loadModel']>>, window: number, kvBytesPerToken: number | undefined,
  ): Promise<AuxLanes | undefined> {
    const size = Math.min(window, Math.max(0, Math.floor(this.#opts.auxWindow ?? AUX_WINDOW)));
    if (size <= 0) return undefined;
    let context: Awaited<ReturnType<typeof model.createContext>> | undefined;
    const kvType = await this.#kvTypeOf(ref);
    try {
      context = await model.createContext({ contextSize: size, sequences: 1, ...kvCacheOptions(kvType) });
      const lane = openLane(lib, context.getSequence());
      const kv = kvBytesPerToken && kvBytesPerToken > 0 ? `・KV の目安 ${Math.max(1, Math.round((kvBytesPerToken * KV_CACHE_RATIO[kvType] * size) / 1024 ** 2))}MB` : '';
      this.#opts.onLog?.(`${ref}: 補助の口を開きました（コンテキストウィンドウ ${size}${kv}）。補助の呼び出しは、会話の続きを上書きしません`);
      return { context, lanes: new LanePool([lane]), window: size };
    } catch (e) {
      await context?.dispose?.().catch(() => undefined);
      this.#opts.onLog?.(`${ref}: 補助の口を開けませんでした（${e instanceof Error ? e.message : String(e)}）。補助の呼び出しは会話の口で回します`);
      return undefined;
    }
  }

  /** 並列に持ちたい本数。設定が無ければ既定。 */
  #wantedSequences(): number {
    return Math.max(1, Math.floor(this.#opts.sequences ?? DEFAULT_SEQUENCES));
  }

  /**
   * このモデルで使うコンテキストウィンドウと、並列に持つ本数。
   *
   * 設定が在ればそれ（本数はそのまま honor する。コンテキストウィンドウは利用者が決めたので）。
   * 無ければ **GGUF に書いてある本来のコンテキストウィンドウ**を読み、コンテキストウィンドウ × 本数 が記憶に収まるよう
   * 数える（fitWindow）。読めなければ 8192・1 本（諸元を数えられないので広げない）。
   *
   * 上限は置く。大きい窓は、そのぶん記憶（KV）を食う。機械が固まると
   * 「打っても返事が来ない」に戻るので、青天井にはしない。
   */
  async #windowFor(ref: string, backend: Backend): Promise<{ window: number; sequences: number }> {
    const wanted = this.#wantedSequences();
    if (this.#opts.contextSize) {
      // コンテキストウィンドウは利用者が決めた。本数はそのまま。KV は数えないが、本人の選択。
      if (wanted > 1) this.#opts.onLog?.(`コンテキストウィンドウ ${this.#opts.contextSize} × 並列 ${wanted} 本（設定のコンテキストウィンドウをそのまま使います）`);
      return { window: this.#opts.contextSize, sequences: wanted };
    }
    try {
      const at = modelPath(this.#opts.modelsDir, ref);
      const file = await readGguf(at);
      const facts = extractFacts(file);
      const trained = facts.contextLength;
      if (typeof trained === 'number' && trained >= 2048) {
        const weightBytes = await stat(at).then((x) => x.size).catch(() => undefined);
        // **KV を数える器は、重みが在る場所。**丸ごと VRAM に載るなら KV も VRAM に置かれる。
        // RAM（32GB）で数えると、8GB の GPU に 32GB ぶんのコンテキストウィンドウを開けようとして落ちる。
        const onVram = Boolean(backend.gpu) && fitsVram(weightBytes, backend.vramBytes);
        // **広げた分を数える。**コンテキストウィンドウはそのまま記憶（KV）になる。並列の本数ぶんも。
        const fit = fitWindow({
          trained,
          ...(facts.layers !== undefined ? { layers: facts.layers } : {}),
          ...(facts.embeddingLength !== undefined ? { embedding: facts.embeddingLength } : {}),
          ...(facts.headCount !== undefined ? { heads: facts.headCount } : {}),
          ...(facts.headCountKv !== undefined ? { kvHeads: facts.headCountKv } : {}),
          ...(headDimOf(facts) !== undefined ? { headDim: headDimOf(facts)! } : {}),
          ...(weightBytes !== undefined ? { weightBytes } : {}),
          ramBytes: onVram ? backend.vramBytes : reportedRam(totalmem()),
          sequences: wanted,
          kvCacheType: kvCacheTypeFor(this.#kvType, facts),
        });
        const where = onVram ? `。KV は VRAM（${(backend.vramBytes / 1024 ** 3).toFixed(1)}GB）で数えました` : '';
        this.#opts.onLog?.(fit.why
          ? `コンテキストウィンドウ: ${fit.window}・並列 ${fit.sequences} 本（このモデルは ${trained} まで持っています）。${fit.why}${where}`
          : `コンテキストウィンドウ: ${fit.window}・並列 ${fit.sequences} 本（このモデルは ${trained} まで持っています）${where}`);
        return { window: fit.window, sequences: fit.sequences };
      }
    } catch {
      // 読めなくても止めない。既定へ落とす。
    }
    // 諸元が読めない → KV を数えられない → 広げず、並列もしない。
    return { window: 8192, sequences: 1 };
  }

  /**
   * 操作の口。別のプロセスから、一覧・読み込み・降ろす・止める。
   * 画面のプロセスが CPU に食われて固まらないよう、モデルはこちらで動かす。
   */
  async #control(url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const readJson = async (): Promise<Record<string, unknown>> => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>; } catch { return {}; }
    };
    const op = url.pathname.slice('/control/'.length);
    try {
      if (op === 'list') return reply(200, await this.list());
      if (op === 'loaded') return reply(200, this.loaded());
      if (op === 'wrappers') return reply(200, this.wrappers());
      if (op === 'backend') return reply(200, await this.backend());
      if (op === 'load' && req.method === 'POST') {
        const { ref } = await readJson();
        if (typeof ref !== 'string') return reply(400, { error: 'ref が要ります' });
        /*
         * **読んでいる間、返事を流し続ける。**
         *
         * ここは読み終えてから一度に返していた。Node の fetch は、返事の頭が 300 秒来ないと切る。
         * 大きいモデルは読み込みに 5 分を超えるので、読めているのに「読み込めませんでした」で落ちる
         * （docs/PLACEMENT.md の「待つ長さ」）。
         * 頭をすぐ返し、進み具合を一行ずつ流し、最後の一行で結果を言う。
         */
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const line = (o: unknown): void => { if (!res.writableEnded) res.write(`${JSON.stringify(o)}\n`); };
        this.#progress.delete(ref);
        line({ progress: 0 });
        const beat = setInterval(() => line({ progress: this.#progress.get(ref) ?? 0 }), this.#opts.loadBeatMs ?? LOAD_BEAT_MS);
        try {
          const got = await this.ensureLoaded(ref);
          line({ done: { ...got, window: this.windowOf(ref) ?? null } });
        } catch (e) {
          line({ error: (e as Error).message });
        } finally {
          clearInterval(beat);
          this.#progress.delete(ref);
          res.end();
        }
        return;
      }
      if (op === 'unload' && req.method === 'POST') {
        const { ref } = await readJson();
        if (typeof ref !== 'string') return reply(400, { error: 'ref が要ります' });
        await this.unload(ref);
        return reply(200, { ok: true });
      }
      if (op === 'shutdown' && req.method === 'POST') {
        reply(200, { ok: true });
        // 返事を出し切ってから止める。
        // 止めるのに失敗しても、終わりは知らせる（受け手が無いと、失敗がプロセスごと落とす）
        setTimeout(() => { void this.shutdown().catch(() => undefined).then(() => this.#opts.onExit?.()); }, 50).unref?.();
        return;
      }
      return reply(404, { error: 'そこはありません' });
    } catch (e) {
      return reply(500, { error: (e as Error).message });
    }
  }

  async unload(ref: string): Promise<void> {
    // 同じものを降ろしている最中なら、それが済むのを待つ（二つ目が解き終わる前に返っていた）
    const already = this.#unloading.get(ref);
    if (already) return already;
    const held = this.#sessions.get(ref);
    if (!held) return;
    const job = this.#unloadHeld(ref, held).finally(() => { this.#unloading.delete(ref); });
    this.#unloading.set(ref, job);
    return job;
  }

  async #unloadHeld(ref: string, held: Held): Promise<void> {
    // 先に外して新しい依頼を受けない。答えている最中の口が戻るのを待ち、並んでいる人は断ってから解く
    // （待たずに解くと、生成中の口が解いた context の上で続いていた）
    this.#sessions.delete(ref);
    // 補助の口は、もう開かない（開いている最中なら、開き終わるのを待ってから閉じる）
    delete held.openAux;
    if (held.auxIdle) { clearTimeout(held.auxIdle); delete held.auxIdle; }
    const aux = await held.aux;
    const closed = Promise.all([held.lanes.close(), aux?.lanes.close()]);
    const waited = await Promise.race([closed.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), this.#opts.unloadWaitMs ?? UNLOAD_WAIT_MS).unref())]);
    if (!waited) {
      // 上限まで待っても返らない生成は、止めてから解く（止めずに解くと、次の一歩で落ちて「止まりました」の答えになる）
      for (const ac of held.active) ac.abort();
      await Promise.race([closed, new Promise((r) => setTimeout(r, this.#opts.unloadWaitMs ?? UNLOAD_WAIT_MS).unref())]);
    }
    // ファイルの読み書きは、ライブラリの解く処理が待たない。終わってから解く（最中に解くと、解いたメモリに触ってプロセスごと落ちる）
    await held.heads?.settled();
    await aux?.context.dispose?.().catch(() => { /* すでに解けている */ });
    await held.context.dispose?.().catch(() => { /* すでに解けている */ });
    // 重みも解く（context を解いても重みは残り、切り替えるたびに数 GB ずつ溜まっていた）
    await held.model?.dispose?.().catch(() => { /* すでに解けている */ });
  }

  async shutdown(): Promise<void> {
    this.#down = true;
    for (const ref of this.loaded()) await this.unload(ref);
    // 書きかけの実測を、書き終えてから止める
    await this.#history?.settled();
    this.#server?.close();
    this.#server = undefined;
    this.#url = '';
  }

  /** ライブラリ。無いときは、無いとだけ言う。黙って別のことをしない。 */
  async #lib(): Promise<LlamaLib> {
    const load = this.#opts.load ?? (() => import(LLAMA_LIB));
    try {
      return await load() as never;
    } catch (e) {
      throw new Error(
        'モデルを読むライブラリ（node-llama-cpp）がありません。'
        + `setup.exe や portable には入っています。作業コピーで使うときは npm install してください。（${(e as Error).message}）`,
      );
    }
  }

  /** OpenAI 互換の口を、自分の中に立てる。外へは出さない。 */
  async #serve(): Promise<void> {
    if (this.#server) return;
    this.#server = createServer((req, res) => {
      // **拾い手のない例外で、プロセスごと落とさない。**`void` で投げっぱなし
      // にしていたので、一つの要求が失敗しただけで全体が消えた。
      this.#handle(req, res).catch((e: unknown) => {
        const why = e instanceof Error ? e.message : String(e);
        try {
          if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: why } }));
        } catch { /* もう切れている */ }
      });
    });
    const port = this.#opts.port ?? INPROC_PORT;
    let bound: number;
    try {
      bound = await listenOrExplain(this.#server, { port, what: 'モデル' });
    } catch (e) {
      // 開かなかった器を持ったままにしない。次に呼ばれたときに
      // 「もう立てた」と勘違いして、空の宛先を返してしまう。
      this.#server = undefined;
      throw e;
    }
    this.#url = `http://127.0.0.1:${bound}/v1`;
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 画面の口と同じ。よその頁・よその名前から叩かせない。
    // 127.0.0.1 にしか開いていなくても、ブラウザは何処の頁からでも届く。
    const refused = crossSiteReason(req.headers, req.method ?? 'GET');
    if (refused) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: refused } }));
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (this.#opts.control && url.pathname.startsWith('/control/')) return this.#control(url, req, res);
    if (url.pathname.endsWith('/models')) {
      // 繋がるかの確認に使われる。読み込んでいるものを答える。
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: this.loaded().map((id) => ({ id, object: 'model' })),
      }));
      return;
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"そこはありません"}');
      return;
    }

    // **降ろしている最中は、新しい依頼を始めない。**
    // 読み込みの入口（ensureLoaded）は #down を見るが、既に読んであるモデルへの
    // 依頼はそこを通らない。止めている最中に来た依頼をそのまま prompt に流すと、
    // 解いている最中の context の上で生成することになり、ライブラリ（C++）ごと
    // 落ちうる（JS の try では拾えない）。断る。
    if (this.#down) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"止めています"}}');
      return;
    }

    // 本文の上限。上の層が送るのは履歴の JSON で、数MB で十分。
    const LIMIT = 16 * 1024 * 1024;
    const raw = await new Promise<string | undefined>((resolve) => {
      let text = '';
      let total = 0;
      const read = chunkReader();
      req.on('data', (c: Buffer) => {
        total += c.length;
        // 際限なく抱えない。上限を超えたら読むのをやめて断る。
        if (total > LIMIT) { req.destroy(); resolve(undefined); return; }
        text += read(c);
      });
      req.on('end', () => resolve(text));
    });
    if (raw === undefined) {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"本文が大きすぎます"}}');
      return;
    }
    let body: ChatRequest;
    try {
      body = JSON.parse(raw || '{}') as ChatRequest;
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":"読めない中身です"}');
      return;
    }

    // 上の層が言ってくる名前は、候補の決め方によって GGUF の名前と
    // 一致しないことがある。読んでいるものが一つしか無いなら、それを使う。
    // **黙って替えない。**替えたことは記録に出す。
    let ref = body.model ?? '';
    let held = this.#sessions.get(ref);
    // 置き場に在る別の GGUF を名指しされたら、そちらへ切り替える。
    // 二つ同時に持たない（数GBを二重に載せると足りない機械がある）。
    // 候補の決め方が名前で選んでいるのに、常に最初の一つで答えるのはおかしい。
    if (!held && ref && /\.gguf$/i.test(ref)) {
      const listed = (await this.list()).find((m) => m.ref === ref);
      // 読めないと分かっているもの（GGUF でない・どう置いても入らない）のために、今のモデルを先に降ろさない。
      // メモリより大きいだけでは断らない（入り切らない分は SSD から読む。placement.ts）
      const unreadable = listed && (!(await looksLikeGguf(modelPath(this.#opts.modelsDir, ref)))
        || !(await this.#canPlace(ref)));
      if (listed && unreadable) {
        // 404 と model の語で返す（上の層は「モデルが無い」と読み、やり直さずに次の候補へ回す。503 だと毎回 3 回打っていた）
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `model not readable: ${ref}（GGUF でないか、この機械の記憶に載りません）` } }));
        return;
      }
      // 一覧に無い名前は切り替えない（列にも入れない。読んでいる一つへ、下で回す）
      if (listed) {
        // 切り替えは一つずつ通す。別の読み込みが走っている間に切り替えると、二つのモデルが同時に記憶に載っていた
        const turn = this.#switching;
        let done!: () => void;
        this.#switching = new Promise<void>((r) => { done = r; });
        await turn;
        try {
          // 待っている間に依頼が切れていたら、切り替えない（誰も読まない切り替えで、今のモデルを降ろして往復していた）
          if (res.destroyed || res.writableEnded) return;
          if (this.#down) {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"止めています"}}');
            return;
          }
          held = this.#sessions.get(ref);
          // 待っている間に読み込み中・降ろし中だった別のモデルは、済んでから扱う（読み込み中のものは #sessions に居ないので、閉じる相手から漏れていた）
          if (!held) {
            await Promise.all([
              ...[...this.#loading].filter(([r]) => r !== ref).map(([, p]) => p.catch(() => undefined)),
              ...this.#unloading.values(),
            ]);
            held = this.#sessions.get(ref);
          }
          if (!held) {
            // 答えている最中のものを解かない。**以後は貸さず、並んでいる人は断り**、出ている分が戻るのを待つ（上限まで。unload が止める）
            for (const other of this.loaded()) {
              this.#opts.onLog?.(`${other} を解いて ${ref} に切り替えます`);
              await this.unload(other);
            }
            if (this.#down) {
              res.writeHead(503, { 'content-type': 'application/json' });
              res.end('{"error":{"message":"止めています"}}');
              return;
            }
            try {
              await this.ensureLoaded(ref);
              held = this.#sessions.get(ref);
            } catch (e) {
              this.#opts.onLog?.(`${ref} を読めませんでした: ${(e as Error).message}`);
            }
          }
        } finally {
          done();
        }
      }
    }
    if (!held && this.loaded().length === 1) {
      const only = this.loaded()[0]!;
      if (ref && ref !== only) this.#opts.onLog?.(`${ref} は無いので ${only} で答えます`);
      ref = only;
      held = this.#sessions.get(ref);
    }
    if (!held) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        error: { message: `読み込んでいません: ${body.model ?? '(名前なし)'}` },
      }));
      return;
    }

    /*
     * **繋がったことを、先に返す。**
     *
     * 上の層は、ヘッダが来るまでを 10 秒で見切る（接続の失敗と区別が
     * つかないため）。順番待ちの間ヘッダを返さずにいると、前の返事が
     * 長いだけで「接続に失敗」になり、しかも再試行が同じ列に並んで
     * 3 回とも同じ理由で落ちる（33.7 秒 = 10 秒 × 3 回、と実際に出た）。
     * ヘッダを返してから並ぶ。そこから先は、上の層が長く待ってくれる。
     */
    if (body.stream !== false) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': queued\n\n');
    }

    // 画面が「やめる」を押すと、上の層は fetch を切る。切れたら生成も止める。
    // 止めないと、誰も読まない答えを作りながら口を塞ぎ続ける。
    // 切れたことは**返す側**で分かる。req は本文を読み切った時点で
    // 閉じることがあり、切断の合図には使えない（使って空振りした）。
    const gone = new AbortController();
    const onClose = () => gone.abort();
    res.on('close', onClose);
    // **空いている口（lane）を一本借りる。**空いていなければ、空くまで待つ。
    // 一本ごとに別の LlamaChatSession なので、二人が同じ履歴を混ぜ合わない。
    // 全部塞がっていても、ヘッダは既に返してあるので上の層は待てる。
    // 待っている間に切られたら（gone）、借りずに戻る。
    // 優先度はヘッダで受ける（`x-aas-priority: 0〜4`）。無ければ中。
    // 上（最優先・優先）が待っていれば、高・中・低はその後ろ。
    const priority = toPriority(req.headers[PRIORITY_HEADER]);
    // 列で待つ間は `: queued` を打ち続ける。上の層の「最初のトークンまで 10 分」を、
    // 並んでいる時間で使い切らせないため（並んでいるのは停滞ではない）。
    const streaming = body.stream !== false;
    const beat = streaming
      ? setInterval(() => { if (!res.writableEnded) res.write(': queued\n\n'); },
        this.#opts.queueHeartbeatMs ?? QUEUE_HEARTBEAT_MS)
      : undefined;
    // 補助の呼び出し（`x-aas-aux: 1`）は、補助の口で回す。会話の口の続き（KV）を上書きしないため。
    // 補助の口が無い・入り切らない長さのときは、会話の口で回す（答えは変わらない。読み直しになるだけ）
    const chars = (body.messages ?? []).reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0);
    const auxAsk = isAux(req.headers[AUX_HEADER]) && (body.tools?.length ?? 0) === 0 ? this.#auxOf(held) : undefined;
    const aux = await auxAsk;
    // 待つ間に閉じ始めた口（held.aux が外れた・別の口に替わった）は使わない。会話の口で回す
    const viaAux = aux !== undefined && held.aux === auxAsk && fitsAux(chars, aux.window);
    if (viaAux) this.#auxBegin(held);
    const pool = viaAux ? aux.lanes : held.lanes;
    const window = viaAux ? aux.window : held.window;
    // 補助の呼び出しが会話の口に回るときは、会話が最後に使った口を避ける（`LanePool.acquire` の `cold`）
    const cold = !viaAux && isAux(req.headers[AUX_HEADER]);
    let lane: ChatLane | undefined;
    try {
      lane = await pool.acquire({ signal: gone.signal, priority, cold });
    } finally {
      if (beat) clearInterval(beat);
    }
    try {
      // 並んでいる間に切られた依頼は、始めない。誰も読まない答えを
      // 作りながら、口を塞ぐことになる。
      if (res.destroyed || res.writableEnded) return;
      if (!lane) {
        // 借りられなかった（切り替えで口を閉じた）。**黙って放置しない。**
        // 放置すると上の層は 10 分の停滞で落とし、やり直しもしない。
        // 落ちたと分かる形で閉じれば、上の層は unavailable としてやり直す。
        this.#refuse(res, streaming, ref);
        return;
      }
      if (streaming) res.write(': started\n\n');
      // 計画の待つ長さを、送り側に言う。遅い計画（SSD から読む）では、送り側の決め打ちの長さでは足りない。
      // 送り側は、自分の長さより長いときだけ延ばす（短くはしない。openai-compatible.ts）
      if (streaming && held.placement) {
        res.write(`: waits ${held.placement.timeouts.firstTokenMs} ${held.placement.timeouts.stallMs}\n\n`);
      }
      held.active.add(gone);
      await this.#respond(held, lane, ref, body, res, gone.signal, window);
    } finally {
      held.active.delete(gone);
      res.off('close', onClose);
      if (lane) pool.release(lane);
      if (viaAux) this.#auxDone(held);
    }
  }

  /** 口を借りられなかった依頼を、落ちたと分かる形で閉じる。 */
  #refuse(res: ServerResponse, streaming: boolean, ref: string): void {
    if (streaming) {
      res.write(`data: ${JSON.stringify({
        id: 'inproc', object: 'chat.completion.chunk', model: ref,
        choices: [{ index: 0, delta: {}, finish_reason: 'error' }],
      })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"切り替えています"}}');
  }

  /** `response_format` の JSON Schema から文法を作る。無い・作れないときは undefined（縛らずに答える。作れなかったことは記録に出す）。 */
  async #grammarFor(format: ChatRequest['response_format'], ref: string): Promise<unknown> {
    const schema = format?.type === 'json_schema' ? format.json_schema?.schema : undefined;
    if (!schema || typeof schema !== 'object' || !this.#llama) return undefined;
    try {
      const { llama } = await this.#llama;
      if (typeof llama.createGrammarForJsonSchema !== 'function') return undefined;
      return await llama.createGrammarForJsonSchema(schema);
    } catch (e) {
      this.#opts.onLog?.(`${ref}: 答えの形（JSON Schema）の文法を作れませんでした。縛らずに答えます（${e instanceof Error ? e.message : String(e)}）`);
      return undefined;
    }
  }

  async #respond(
    held: Held, lane: ChatLane, ref: string, body: ChatRequest,
    res: ServerResponse, signal: AbortSignal, window: number = held.window,
  ): Promise<void> {
    // 上の層は毎回すべての履歴を送ってくる。こちらは持ち越さず、
    // **渡されたものだけ**で組み直す。持ち越すと二重になる。
    const messages = body.messages ?? [];
    const last = messages[messages.length - 1];
    // いちばん後ろが人の言葉なら、それが「いま訊いていること」。
    // そうでない（道具の結果で終わっている）なら、訊くことは無い。
    // **前の user を引っ張り出さない。**引っ張ると、道具を呼んだ跡ごと
    // 履歴から落ちて、モデルは同じ道具をもう一度呼ぶ。
    const fromUser = last?.role === 'user';
    const asked = fromUser ? last.content : CONTINUE;
    // KV を途中から消せないモデル（ライブラリの `needsCheckpoints`）では、前の回に読ませた形を保ち、変わった決まりは後ろに足す（`carryOver`）
    // 型が当てずっぽうでツールを本文で渡す回（下の `asText`）は、組み方が別なので当てない
    const asText = GUESSED_WRAPPERS.has(held.wrapper) && (body.tools?.length ?? 0) > 0;
    const keeps = this.#opts.carry !== false && !asText && lane.sequence?.needsCheckpoints === true;
    // 渡すツールが変わった回は、定義の在る頭から読み直しになる。前の形を保っても得が無いので、上の層の形のまま読む
    const tools = JSON.stringify(body.tools ?? []);
    const before = lane.carried?.tools === tools ? lane.carried : undefined;
    const carried = keeps ? carryOver(before, messages, Math.floor(window / CARRY_SHARE)) : undefined;
    const shown = carried?.messages ?? messages;
    lane.carried = keeps ? { sent: fromUser ? shown : [...shown, { role: 'user', content: CONTINUE }], plain: messages, tools } : undefined;
    if (carried && carried.moved > 0) {
      this.#opts.onLog?.(`${ref}: 決まりの変わった分（${carried.moved} 字）を、会話の後ろに足しました（前の続きを読み直さないため）`);
    }
    const specs = (body.tools ?? []).flatMap((t) => (t.function?.name
      ? [{
          name: t.function.name,
          ...(t.function.description ? { description: t.function.description } : {}),
          ...(t.function.parameters ? { parameters: t.function.parameters } : {}),
        }]
      : []));
    // 公式の型で書く口では、ツールの定義も、呼び出しも、ただの文字として渡し、書かせる
    const written = lane.official ? specs : [];
    const history = withTools(toHistory(fromUser ? shown.slice(0, -1) : shown), written);
    lane.setChatHistory(history);

    // 道具。**受け口の中で止めて、呼ぼうとしたことを持ち帰る。**
    // ライブラリは受け口の返り値を答えとして続きを作るが、実際に道具を
    // 動かすのは上の層（承認も検問所もそちらに在る）。ここでは動かさない。
    const calls: { id: string; name: string; args: unknown }[] = [];
    const stop = new AbortController();
    const functions: Record<string, LibFunction> = {};

    // **型が当てずっぽうなら、道具は本文で渡す。**
    // ライブラリ経由で渡しても、その型ではモデルに何も届かない。
    // 届かないので一度も呼ばず、「動いているが何もしない」だけが残る（`asText`）。
    // 本文から拾う呼び出しは、渡したツールの名前だけ（説明文の中の例や、ツールに無い名前を呼び出しとして拾い、実行に回していた）
    const knownTool = (name: string): boolean => specs.some((t) => t.name === name);
    if (asText) {
      lane.setChatHistory([
        ...toHistory(fromUser ? messages.slice(0, -1) : messages),
        { type: 'system', text: toolPrompt(specs) },
      ]);
    }

    for (const { name, description, parameters } of asText || lane.official ? [] : specs) {
      // ライブラリの文法は、付けなくてよい引数も全部書かせる。「付けない」と書けるように、値か null で見せる
      const shape = parameters as Record<string, unknown> | undefined;
      functions[name] = {
        ...(description ? { description } : {}),
        ...(shape ? { params: nullableOptional(shape) } : {}),
        handler: (args: unknown) => {
          calls.push({ id: `call_${calls.length}`, name, args: dropNullOptional(args ?? {}, shape) });
          stop.abort();
          return '';
        },
      };
    }
    const byLibrary = Object.keys(functions).length > 0 ? functions : undefined;
    const useTools = written.length > 0 || byLibrary !== undefined;
    // 答えの形（JSON Schema）を文法で縛る。ツールを渡すときは縛らない（ライブラリは両方を一緒に受けない）。作れなければ縛らずに続ける
    /** この回の入力の長さ（トークン）。読んでいる間の進みを「どこまで/全部で」で言うために数える。数えられなければ 0。 */
    let inputLength = 0;
    const readHead = async (onRead?: () => void): Promise<void> => {
      const keep = useTools && this.#opts.keepHead !== false;
      // 型が当てずっぽうの回（`asText`）は、履歴の組み方が別なので数えない
      if (asText || !(keep || onRead)) return;
      try {
        const full = inputTokens(lane, history, asked, byLibrary);
        if (!full) return;
        // 入り切らない並びは、ライブラリが履歴を縮めて読む。長さが変わるので、言わない
        if (full.length < window) inputLength = full.length;
        if (!keep) return;
        const sample = inputTokens(lane, withTools([{ type: 'system', text: '.' }], written), '.', byLibrary) ?? [];
        const placed = await keepHead(lane, full, { sample, signal, contextSize: window, store: held.heads, onRead });
        if (placed.length > 0) this.#opts.onLog?.(`${ref}: 頼みの頭（${placed.at(-1)} トークンまで）を、次の頼みのために残しました`);
      } catch (e) {
        // 残せなくても答えは作れる（次の頼みで読み直しになるだけ）。黙らずに続ける
        this.#opts.onLog?.(`${ref}: 頼みの頭を残せませんでした（${e instanceof Error ? e.message : String(e)}）`);
      }
    };
    const grammar = useTools ? undefined : await this.#grammarFor(body.response_format, ref);

    // **窓に対して、出せる長さを決め直す。**
    //
    // 上の層は既定で 4096 を送ってくる。窓も 4096 のとき、出力だけで窓を
    // 使い切る。実際にそうなった。止まらずに 4096 まで書き続け、
    // 溢れてライブラリが落ちる。CPU で動かすと、その間ずっと 100% を使う。
    // **「打っても返事が来ない、機械が固まる」の正体がこれ。**
    //
    // 決まり（system）と履歴が入る場所を残す。残さないと、必ず溢れる。
    // **実際に開いた窓で数える。**設定の値で数えていたので、モデルの窓が
    // 広くても狭いつもりで刈っていた（逆に、狭いのに広いつもりで溢れる）。
    const room = Math.max(256, Math.floor(window * OUTPUT_SHARE));
    const wanted = typeof body.max_tokens === 'number' ? body.max_tokens : room;
    const capped = Math.min(wanted, room);

    const opts: PromptOptions = {
      /*
       * 止める合図は**いつも**繋ぐ。前はツールを使うときだけだったので、
       * ただの会話で暴走したとき（同じ並びを吐き続ける）に切る手が無かった。
       */
      signal: AbortSignal.any([signal, stop.signal]),
      ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
      maxTokens: capped,
      /*
       * **考えごと（<think>）をさせない。**
       *
       * Qwen3 は答える前に考えごとを書く。ライブラリの既定はその予算が
       * コンテキストウィンドウの 75%（32k なら 24k トークン）で、しかも考えごとは onTextChunk に
       * 流れてこない。CPU の機械で「1+1=」に 18 分かけて、画面には一文字も
       * 出ず、出力 0 で「完了」と出た（実機の記録）。
       * 考えごとは GPU の無い機械では払えない。答えだけ書かせる。
       */
      budgets: { thoughtTokens: 0 },
      // 止めたときに投げられると、何を呼ぼうとしたのかが例外に化けて消える。
      // 切ったときに投げられると、書けていた分まで例外に化けて消える。
      stopOnAbortSignal: true,
      ...(byLibrary ? { functions: byLibrary } : {}),
      ...(grammar !== undefined ? { grammar } : {}),
    };
    /** 読み取れなかった呼び出しが在るか。 */
    let unread = false;
    /** 書いた文字から読み取った呼び出しを、持ち帰る物に足す。読み取れなかった分も、書いた文字のまま渡す（何が起きたかを、上の層がモデルに言う）。 */
    const take = ({ call, broken }: Read): void => {
      unread = call === undefined && broken !== undefined;
      if (call) calls.push({ id: 'call_0', ...call });
      else if (broken) calls.push({ id: 'call_0', name: broken.name, args: { __raw: broken.raw, __parseError: true } });
    };

    if (body.stream === false) {
      // 道具を呼ぼうとして止めた道は、**投げて返ることがある**。
      // そのときも、呼ぼうとしたことは持ち帰る（例外に化けさせない）。
      let text = '';
      let cutOff = false;
      /*
       * **まとめて返す道でも、暴走を切る。**
       *
       * 切る所を流して返す道にしか入れていなかったので、ここでは止まらず、
       * maxTokens まで吐き切るまで終わらなかった。実機で 4 分 36 秒かかったのは
       * 流す道だが、判じるための呼び出し（指摘かどうか・要約）はこちらを通る。
       * **片方だけ直すのは、直したうちに入らない。**
       *
       * ここは流さないので、出来た端から見るのは切る位置を知るためだけ。
       */
      let saw = '';
      let cutAt = -1;
      let paramsRunaway = false;
      const params = watchParams((note) => { paramsRunaway = true; this.#opts.onLog?.(note); stop.abort(); });
      const hold = written.length > 0 ? new CallHold(written) : undefined;
      try {
        await readHead();
        ({ text, cutOff } = await askLane(lane, asked, {
          ...opts,
          onTextChunk: (t: string) => {
            if (cutAt >= 0) return;
            saw += t;
            hold?.push(t);
            if (hold?.calling) {
              params({ callIndex: 0, paramsChunk: t });
              if (hold.done) stop.abort();
              return;
            }
            const at = findRunaway(saw);
            if (at < 0) return;
            cutAt = at;
            this.#opts.onLog?.(runawayNote(saw, at));
            stop.abort();
          },
          // ツールの呼び出しの引数の中の暴走も切る（本文に出ないので、上の見張りには掛からない）
          onFunctionCallParamsChunk: params,
        }));
      } catch (e) {
        if (calls.length === 0 && !hold?.done) throw e;
        if (hold) text = saw;
      }
      // 切ったなら、こちらが見ていた分だけを返す（返り値は切った後を含みうる）。
      if (cutAt >= 0) text = saw.slice(0, cutAt);
      // 繰り返しで切った答えは、言い終えていない（`length` で終える。`stop` で返すと上の層が完了と読んでいた）
      if (cutAt >= 0 || paramsRunaway) cutOff = true;
      // 本文で渡したときは、本文から拾う。
      if (asText) {
        const salvaged = extractToolCalls(text, knownTool, specs);
        text = salvaged.text;
        salvaged.calls.forEach((c, i) => calls.push({ id: `call_${i}`, name: c.name, args: c.args }));
      }
      if (hold) {
        const read = readCall(text, written, cutOff);
        text = read.said.trim();
        if (!paramsRunaway) take(read);
      }
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'inproc', object: 'chat.completion', model: ref,
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: text,
            ...(calls.length > 0 ? { tool_calls: calls.map(toWire) } : {}),
          },
          finish_reason: calls.length > 0 && !(unread && cutOff) ? 'tool_calls' : cutOff ? 'length' : 'stop',
        }],
      }));
      return;
    }

    if (!res.headersSent) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
    }
    /**
     * 最後に何かを書いた時（単調な時計）。生きている合図を、要るときだけ打つため。
     * 機械の時計の差で数えると、時計が戻った分だけ合図が止まり、送り側が停滞と読んで、動いているものを落とす。
     */
    let wroteAt = steadyNow();
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) => {
      wroteAt = steadyNow();
      res.write(`data: ${JSON.stringify({
        id: 'inproc', object: 'chat.completion.chunk', model: ref,
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`);
    };
    /** 呼ぼうとした道具を流して終える。呼んでいなければ、ただ終える。 */
    /** 上限で切れたか。切れたものを `stop`（言い終えた）で終えない。 */
    let cutOff = false;
    const finish = () => {
      if (calls.length === 0) { chunk({}, cutOff ? 'length' : 'stop'); return; }
      calls.forEach((c, index) => chunk({ tool_calls: [{ index, ...toWire(c) }] }));
      chunk({}, unread && cutOff ? 'length' : 'tool_calls');
    };
    // 呼び出しらしき記述は、確かめるまで流さない。
    // 流してしまうと、画面に生の JSON が残る。
    const filter = asText ? new ToolTextFilter() : undefined;
    const hold = written.length > 0 ? new CallHold(written) : undefined;
    const params = watchParams((note) => { runaway = true; this.#opts.onLog?.(note); stop.abort(); });
    // **最初の 1 トークンまでの時間を測る。**
    // CPU では、入力を読む（prompt evaluation）だけで分単位かかる。
    // その間、画面には何も出ない。「遅い」のがどこかを、記録で分かるようにする。
    const started = steadyNow();
    // 入力として読んだトークンの数（ライブラリの数え）。最初の 1 トークンまでに増えた分が、この回に新しく読んだ分。
    // 前の続きを使えた回は、入力の全部より少ない（待ちの秒数は機械の具合で揺れるので、数で言う）
    const readBefore = lane.sequence?.tokenMeter?.usedInputTokens;
    /** 暴走を見るための直近の文字。全部は持たない。 */
    let tail = '';
    let runaway = false;
    let firstAt = 0;
    let seen: number | undefined;
    let generated = 0;
    /*
     * **入力を読んでいる間も、黙らない。**
     *
     * ここは最初のトークンまで一バイトも書かなかった。Node の fetch（undici）は
     * 本文の無音が 300 秒続くと切る（実測 300.9 秒、`TypeError: terminated`）。
     * 上の層の「最初のトークンまで 10 分」は、その手前で切られて一度も効いて
     * いなかった。CPU で 2887 トークンを読むのに 1298 秒かかった実機では、
     * 308 / 619 / 930 秒の三回ともここで切れ、「やり直します」を繰り返して落ちた。
     * 並んでいる間の `: queued` と同じ間隔で `: working` を打つ。上の層は
     * 最初のトークン前に届いたバイトで待ちを延ばす（読んでいるのは停滞ではない）。
     */
    /*
     * **最初のトークンが出た後も、打ち続ける。**
     *
     * ここは最初の 1 トークンで打つのをやめていた。ツールの呼び出しを組んでいる間は
     * 本文が一文字も出ないので、遅い機械ではそこから何分も黙る。送り側はその無音を
     * 停滞と読んで落とす。Windows のランナーで本物の重みを読ませたとき、足し算は
     * 通り、ツールを渡した回だけ「120秒 応答しませんでした（停滞）」で落ちた。
     * **動いていたのに落としている。**
     *
     * 打つのは黙っているときだけ（直前に何か書いていれば要らない）。
     * 送り側は、この合図で待ちを延ばすが、上限（`quietCeilingMs`）は超えない。
     */
    const beatMs = this.#opts.queueHeartbeatMs ?? QUEUE_HEARTBEAT_MS;
    const beat = (): void => {
      if (res.writableEnded) return;
      // 進んだ数を添える（本文に出ない間も、数が増えていれば進んでいる。送り側はそれで「停滞ではない」と分かる）。
      // 数が取れない間は、今までどおり数を付けない
      // 数は、読み書きした位置（入力を読む間も、ツールの呼び出しを組む間も進む）。取れなければ、出したトークンの数
      const at = lane.sequence?.nextTokenIndex;
      const made = typeof at === 'number' && at > 0 ? at : generated;
      // 入力の長さが分かれば添える。数がそれより小さい間は、入力を読んでいる（画面が「どこまで/全部で」を出す）
      const of = typeof at === 'number' && at > 0 && inputLength > 0 ? ` of ${inputLength}` : '';
      res.write(made > 0 ? `: working ${made}${of}\n\n` : ': working\n\n');
      wroteAt = steadyNow();
    };
    const working = setInterval(() => { if (steadyNow() - wroteAt >= beatMs) beat(); }, beatMs);
    try {
      chunk({ role: 'assistant' });
      let thought = 0;
      await readHead(beat);
      ({ cutOff } = await askLane(lane, asked, {
        ...opts,
        // 考えごとの分も含めて、最初の 1 トークンを測る。本文だけ見ていると、
        // 考えごとの間は「何も出ていない」としか分からない。
        onResponseChunk: (c) => {
          if (!firstAt) {
            firstAt = steadyNow();
            seen = lane.sequence?.nextTokenIndex;
            const readNow = lane.sequence?.tokenMeter?.usedInputTokens;
            const fresh = typeof readBefore === 'number' && typeof readNow === 'number' ? Math.max(0, readNow - readBefore) : undefined;
            this.#opts.onLog?.(`最初の 1 トークンまで ${((firstAt - started) / 1000).toFixed(1)} 秒`
              + (typeof seen === 'number' ? `（入力 ${seen} トークン${fresh !== undefined ? `・新しく読んだのは ${fresh} トークン` : ''}）` : ''));
          }
          generated += c.tokens?.length ?? 0;
          if (c.type === 'segment' && c.segmentType === 'thought') thought += c.text.length;
        },
        // 一気に返さず、出来た端から流す。長い返事のときに
        // 「止まっている」ように見えるのが、いちばん困る。
        onTextChunk: (text: string) => {
          const show = (filter ?? hold)?.push(text) ?? text;
          if (hold?.calling) {
            params({ callIndex: 0, paramsChunk: text });
            // 1 つ書いたら止めて、結果を見せる（ライブラリのツールの仕組みで、受け口の中で止めるのと同じ）
            if (hold.done) stop.abort();
          }
          if (!show || runaway) return;
          /*
           * 同じ並びを吐き続けていたら、そこで切る。
           * 直近だけを持つ（返事の全部を繋いで毎回見ると、長い返事で二乗になる）。
           */
          const all = tail + show;
          const at = findRunaway(all);
          if (at < 0) { tail = all.slice(-RUNAWAY_TAIL); chunk({ content: show }); return; }
          runaway = true;
          const keep = Math.max(0, at - tail.length);
          if (keep > 0) chunk({ content: show.slice(0, keep) });
          this.#opts.onLog?.(runawayNote(all, at));
          stop.abort();
        },
        // ツールの呼び出しの引数の中の暴走も切る（本文に出ないので、上の見張りには掛からない）
        onFunctionCallParamsChunk: params,
      }));
      // 返り値は上限で切れたかしか知らない。繰り返しで切ったことは、こちらで立て直す
      if (runaway) cutOff = true;
      // 繰り返しで切った分は、読み取らずに捨てる（モデルに見せ直すと、同じ繰り返しを呼ぶ）
      if (hold && !runaway) {
        const read = hold.end(cutOff);
        if (read.said.trim()) chunk({ content: read.said });
        take(read);
      }
      if (filter) {
        const salvaged = filter.end(knownTool, specs);
        if (salvaged.text) chunk({ content: salvaged.text });
        salvaged.calls.forEach((c, i) => calls.push({ id: `call_${i}`, name: c.name, args: c.args }));
      }
      // 切ったのは向こう。書き戻す先はもう無い。
      // **投げずに返る道**（stopOnAbortSignal）を通ることがあるので、
      // ここでも見る。見ていなかったので、やめた後に 'stop' を送っていた。
      if (signal.aborted) { res.end(); return; }
      if (thought > 0) this.#opts.onLog?.(`考えごとに ${thought} 文字使いました（答えには出しません）`);
      // **速さを数字で残す。**「遅い」が、読む側（入力）なのか書く側（出力）なのか、
      // GPU が効いているのか、記録だけで分かるようにする。
      const ended = steadyNow();
      /*
       * 上限で切れたこと、本文に出ない分（ツールの呼び出しを組んだ分）を残す。work（run 46225635501）で、出力 2 トークンに
       * 633 秒かかり、上限で切れたのか記録から言えなかった（呼び出しを組む分は onResponseChunk に来ない）
       */
      const at = lane.sequence?.nextTokenIndex;
      const hidden = typeof at === 'number' && typeof seen === 'number' ? Math.max(0, at - seen - generated) : 0;
      if (cutOff) {
        this.#opts.onLog?.(`出力の上限（${capped} トークン）で切れました` + (hidden ? `（本文に出ない分 ${hidden} トークン。ツールの呼び出しを組んでいた分）` : ''));
      }
      // 出力の速さは、書いた全部で数える（本文の分だけだと、ツールを呼んだ回が「2 トークン・0.2 tok/s」になり、遅く見える）
      const made = generated + hidden;
      this.#opts.onLog?.(describeSpeed({ started, firstAt, ended, seen, generated: made }));
      // 生成の速さを覚える（次の計画の目安を、実測で置き換える）。数トークンの生成は入れない
      if (held.measure && firstAt) void this.#history?.recordSpeed(held.measure.model, held.measure.machine, held.measure.plan, made, (ended - firstAt) / 1000);
      finish();
    } catch (e) {
      if (signal.aborted) { res.end(); return; }
      // **呼ぼうとした道具を、例外に化けさせない。**
      // こちらは受け口の中で生成を止める。ライブラリがそれを「止められた」
      // として投げてくると、何を呼ぼうとしたのかが消え、画面には
      // 「止まりました」だけが出る。持っているなら、そちらを返す。
      if (filter) {
        // 途中で落ちても、溜めた分を握り潰さない。
        const salvaged = filter.end(knownTool, specs);
        if (salvaged.text) chunk({ content: salvaged.text });
        salvaged.calls.forEach((c, i) => calls.push({ id: `call_${i}`, name: c.name, args: c.args }));
      }
      if (hold && !runaway) {
        const { said, call } = hold.end(true);
        if (said.trim()) chunk({ content: said });
        if (call) take({ said, call });
      }
      if (calls.length > 0) { finish(); }
      // 途中で落ちたことを、黙って握り潰さない。
      // **`stop` で終えない。**`stop` は「言い終えた」の意味なので、上の層は
      // 成功として扱い、画面には「完了・検証済み」と出る。実際にそう出ていた。
      // 落ちたものを完了と記録するのが、いちばん質が悪い。
      else chunk({ content: `\n[止まりました: ${(e as Error).message}]` }, 'error');
    } finally {
      clearInterval(working);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  }
}

/**
 * 道具の結果で終わっているときに、代わりに渡す一言。
 *
 * ライブラリの prompt() は「人が言ったこと」を必ず要る。道具の結果は
 * 履歴の側に畳んであるので、ここでは続きを促すだけにする。
 * モデルには読ませない（会話を文字にする所で外す。`shapeToolTurns`）。読ませるのは、型が当てずっぽうのモデルだけ。
 */
const CONTINUE = '道具の結果を踏まえて、続けてください。';

/** 呼び出しを OpenAI の形に直す。 */
function toWire(c: { id: string; name: string; args: unknown }): WireToolCall {
  const args = (c.args ?? {}) as { __raw?: unknown; __parseError?: unknown };
  // 読み取れなかった引数は、モデルが書いた文字のまま流す（`openai-compatible.ts` が、読めなかった物として受け、同じ文字で送り返す）
  const raw = args.__parseError === true && typeof args.__raw === 'string' ? args.__raw : undefined;
  return { id: c.id, type: 'function', function: { name: c.name, arguments: raw ?? JSON.stringify(args) } };
}

/** 口を 1 本開き、会話を文字にする型を、モデルが学んだ並びに直す。 */
function openLane(lib: LlamaLib, sequence: unknown): ChatLane {
  const lane = new lib.LlamaChatSession({ contextSequence: sequence }) as ChatLane;
  lane.official = useOfficial(lane.chatWrapper, lib, CONTINUE);
  // 型が当てずっぽうのモデルには、ツールを本文で渡す（`asText`）。公式の並びが無いので、促しの一言を残す
  if (!lane.official && !GUESSED_WRAPPERS.has(lane.chatWrapper?.wrapperName ?? '')) shapeToolTurns(lane.chatWrapper, CONTINUE);
  return lane;
}

/** ライブラリの、こちらが使う分だけの形。 */
interface PromptOptions {
  temperature?: number;
  maxTokens?: number;
  onTextChunk?: (text: string) => void;
  /** 本文でも考えごとでも、出た端から来る。最初の 1 トークンの時間と tok/s はこちらで測る。 */
  onResponseChunk?: (chunk: { type?: string; segmentType?: string; text: string; tokens?: unknown[] }) => void;
  /** ツールの呼び出しの引数が、組まれた端から来る（本文には出ない）。暴走を見るために受ける。 */
  onFunctionCallParamsChunk?: (chunk: { callIndex: number; functionName?: string; paramsChunk: string; done?: boolean }) => void;
  /** 考えごと（<think>）などに使ってよいトークン数。0 で書かせない。 */
  budgets?: { thoughtTokens?: number };
  /** 画面が「やめる」を押したら、生成そのものを止める。 */
  signal?: AbortSignal;
  /** 道具の一覧。名前 → 説明・引数の形・受け口。 */
  functions?: Record<string, LibFunction>;
  /**
   * 止められたときに、投げずに**そこまでを返す**。
   *
   * 道具を呼ばせるとき、こちらは受け口の中で止める。投げられると、
   * 何を呼ぼうとしたのかが例外に化けて消える。
   */
  stopOnAbortSignal?: boolean;
  /** 答えの形を縛る文法（`createGrammarForJsonSchema` の結果）。ツールとは一緒に渡さない。 */
  grammar?: unknown;
}

/** ライブラリに渡す道具ひとつ。 */
interface LibFunction {
  description?: string;
  params?: unknown;
  handler: (args: unknown) => unknown;
}
/**
 * 一本の口（会話一つに一本貸す）。中身は LlamaChatSession。
 *
 * LlamaChatSession は履歴を**持っている**。答えている最中に別の依頼が
 * setChatHistory を呼ぶと、いま答えているほうの足元が入れ替わる。
 * 混ざった答えが返り、しかも落ちないので気づけない。だから **一本ずつ
 * 別に持ち**、依頼ごとに空いた一本を貸して、返すまで他へ回さない（LanePool）。
 */
export interface ChatLane {
  prompt: (text: string, opts?: PromptOptions) => Promise<string>;
  /**
   * 止まった理由も返す口（本物の `prompt` はこれの本文だけを返す）。`maxTokens` なら上限で切れた。
   * 試験のモックには無いことがあるので、無ければ `prompt` を使う。
   */
  promptWithMeta?: (text: string, opts?: PromptOptions) => Promise<{ responseText: string; stopReason?: string }>;
  setChatHistory: (history: unknown[]) => void;
  /** ライブラリが選んだ型。試験の差し替えには無いので、あってもなくてもよい。 */
  chatWrapper?: WrapperLike;
  /** 会話を、モデルに入っている公式の型のとおりに書く口（`qwen-official.ts`）。ツールは文字で渡し、書いた文字から呼び出しを読み取る。 */
  official?: boolean;
  /** 読み終えた入力の数。試験のモックには無い。 */
  sequence?: SequenceLike & { tokenMeter?: { usedInputTokens?: number } };
  /** 読み込んだモデル（トークンに分けるため）。試験のモックには無い。 */
  model?: { tokenizer?: unknown };
  /** この口が前の回に読ませた形（`carryOver`）。前の続きを使えるかを、次の回に見る。 */
  carried?: Carried;
}

/** ここから下（高・中・低）は取り分 0。上に待ち手が居ないときだけ借りる。 */
const OPPORTUNISTIC: Priority = Priority.high;

interface Waiter {
  rank: Priority;
  /** 来た順。同じ級の中では、先に来た人から。 */
  seq: number;
  give: (lane: ChatLane) => void;
  /** 貸さずに返す（切られた・閉じた）。 */
  drop: () => void;
}

/**
 * 口の貸し出し。**空いた一本を上から順に貸し、無ければ空くまで待つ。**
 *
 * 断らずに待たせる（上の層は待てる。断られると諦めてしまう）。
 * 待っている間に依頼が切られたら（signal）、貸さずに返す。
 */
export class LanePool {
  readonly #all: ChatLane[];
  readonly #free: ChatLane[];
  /** 待ち手。**級（数が小さいほど先）、同じ級なら来た順**で並べて持つ。 */
  readonly #waiters: Waiter[] = [];
  #seq = 0;
  /** 貸している口が、どの級に貸したものか。返るときに取り分の数を戻すため。 */
  readonly #lentTo = new Map<ChatLane, Priority>();
  /** 高・中・低が今いくつ借りているか。上のために空ける本数と突き合わせる。 */
  #lowHeld = 0;
  /** close() のあと。以後は貸さない。 */
  #closed = false;
  /**
   * これまでに口を返した回数。**「今この場で動いているぶんが片づくまで」を
   * 数で測る**ために持つ。全部空くのを待つと、次々に依頼が来るあいだ
   * `#free` が一度も満ちず、`whenAllIdle` が永久に返らない（切り替えが固まる）。
   */
  #released = 0;
  /** 会話の続きではない呼び出し（`acquire` の `cold`）に貸している口。返ってきたら、空きの頭に戻す。 */
  readonly #coldLent = new Set<ChatLane>();
  /** いま動いているぶんが片づくのを待っている人（`target` 回まで返るのを待つ）。 */
  #drainWaiters: Array<{ target: number; resolve: () => void }> = [];

  constructor(lanes: ChatLane[]) {
    this.#all = lanes;
    this.#free = [...lanes];
  }

  /** 何本あるか。 */
  get size(): number { return this.#all.length; }
  /** いま貸し出している本数。 */
  get busy(): number { return this.#all.length - this.#free.length; }
  /** 高・中・低が今いくつ借りているか。 */
  get lowHeld(): number { return this.#lowHeld; }
  /**
   * 上（最優先・優先）のために空けておく本数。**本数で決まる。設定ではない。**
   *
   * 2 本以上なら半分（切り上げ）。高・中・低は残りを借りる。
   * 1 本しか無ければ 0（空けると、高・中・低が永久に借りられない）。
   */
  get reserve(): number { return this.#all.length >= 2 ? Math.ceil(this.#all.length / 2) : 0; }

  /** この級が、いま一本借りてよいか。上は常に。高・中・低は取り分の内なら。 */
  #allowed(rank: Priority): boolean {
    if (rank < OPPORTUNISTIC) return true;
    return this.#lowHeld < this.#all.length - this.reserve;
  }

  #lend(lane: ChatLane, rank: Priority): ChatLane {
    this.#lentTo.set(lane, rank);
    if (rank >= OPPORTUNISTIC) this.#lowHeld += 1;
    return lane;
  }

  /**
   * 一本借りる。無ければ空くまで待つ。**上から順に回る。**
   *
   * 空いているのに借りられないのは、高・中・低が上のぶんを残しているとき
   * （その場合も待つ。断らない）。待っている間に signal が上がったら、
   * `undefined` を返す（借りない）。
   */
  acquire(
    { signal, priority = DEFAULT_PRIORITY, cold = false }: { signal?: AbortSignal; priority?: Priority; cold?: boolean } = {},
  ): Promise<ChatLane | undefined> {
    if (this.#closed || signal?.aborted) return Promise.resolve(undefined);
    if (this.#free.length > 0 && this.#allowed(priority)) {
      /*
       * 空きは、最後に返された口が末尾。会話の続きは末尾から借りる（前と同じ口に戻るので、読んだ分をそのまま使える）。
       * `cold` は、会話の続きではない呼び出し（補助の口に入り切らなかった補助の呼び出し）。頭から借りて、返すときも頭に戻す。
       * 末尾から貸していたので、会話が最後に使った口を上書きし、会話の次の回は全部を読み直していた
       */
      const lane = cold ? this.#free.shift()! : this.#free.pop()!;
      if (cold) this.#coldLent.add(lane);
      return Promise.resolve(this.#lend(lane, priority));
    }
    return new Promise<ChatLane | undefined>((resolve) => {
      const waiter: Waiter = {
        rank: priority,
        seq: this.#seq++,
        give: (lane) => { cleanup(); if (cold) this.#coldLent.add(lane); resolve(lane); },
        drop: () => { cleanup(); resolve(undefined); },
      };
      const onAbort = (): void => {
        const at = this.#waiters.indexOf(waiter);
        if (at >= 0) this.#waiters.splice(at, 1);
        waiter.drop();
      };
      const cleanup = (): void => signal?.removeEventListener('abort', onAbort);
      // 級の小さい順、同じ級なら来た順。後ろから見て、自分より級の大きい人を越える。
      let at = this.#waiters.length;
      while (at > 0 && this.#waiters[at - 1]!.rank > priority) at -= 1;
      this.#waiters.splice(at, 0, waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * 借りた一本を返す。**上から順に見て、いま借りてよい最初の人へ回す。**
   * 高・中・低しか待っておらず、その取り分が塞がっていれば、誰にも渡さず
   * 空けておく（上が来たら、その場で渡せるように）。
   */
  release(lane: ChatLane): void {
    const rank = this.#lentTo.get(lane);
    this.#lentTo.delete(lane);
    // 会話の続きではない呼び出しに貸した口は、空きの頭に戻す（会話が最後に使った口を、末尾に残す）
    const wasCold = this.#coldLent.delete(lane);
    if (rank !== undefined && rank >= OPPORTUNISTIC) this.#lowHeld -= 1;
    // **一本返るたびに数える。**待っている切り替えは、この数で「片づいた」を見る。
    this.#released += 1;
    this.#drainWaiters = this.#drainWaiters.filter((w) => {
      if (this.#released >= w.target) { w.resolve(); return false; }
      return true;
    });
    // 閉じたあとは誰にも渡さない（待ち手は close() で全員返してある）。
    const at = this.#closed ? -1 : this.#waiters.findIndex((w) => this.#allowed(w.rank));
    if (at >= 0) {
      const [next] = this.#waiters.splice(at, 1);
      next!.give(this.#lend(lane, next!.rank));
      return;
    }
    if (wasCold) this.#free.unshift(lane); else this.#free.push(lane);
  }

  /**
   * **以後は貸さない。**並んでいる人は全員 `undefined` で返し（断る）、
   * いま出ている分が戻るのを待つ。降ろす・切り替える前に呼ぶ。
   *
   * `whenAllIdle` だけでは足りない。返った口をその場で次の待ち手へ渡すので、
   * 待っていた側が「片づいた」と受け取った直後に、その口の上で context を解くことになる。
   */
  close(): Promise<void> {
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) w.drop();
    return this.whenAllIdle();
  }

  /**
   * **いま動いているぶんが片づくまで**待つ。降ろす前・切り替える前に呼ぶ。
   *
   * 「全部の口が空く」を待つと、次々に依頼が来るあいだ永久に返らない
   * （返した口がすぐ次の待ち手へ回り、`#free` が満ちない）。そこで
   * **呼んだ時点で出ている本数ぶん、返るのを待つ**。以後に来た依頼は待たない。
   */
  whenAllIdle(): Promise<void> {
    const outstanding = this.#all.length - this.#free.length;
    if (outstanding === 0) return Promise.resolve();
    const target = this.#released + outstanding;
    return new Promise<void>((resolve) => this.#drainWaiters.push({ target, resolve }));
  }
}

/** 補助の呼び出しに貸す口（会話とは別の小さな context に 1 本）。 */
interface AuxLanes { context: { dispose?: () => Promise<void> }; lanes: LanePool; window: number }

/** 降ろすとき、答えている最中の口が戻るのを待つ上限。 */
const UNLOAD_WAIT_MS = 10_000;
/** 補助の口を、使わなくなってから閉じるまで。 */
export const AUX_IDLE_MS = 5 * 60_000;

interface Held {
  /** 実測を覚えるときの鍵（モデル・機械・読んだ段の計画）。 */
  measure?: { model: PlacementModel; machine: PlacementMachine; plan: PlacementPlan };
  context: { dispose?: () => Promise<void> };
  /** 読んだモデル（重み）。context を解いても重みは解けないので、降ろすときはこちらも解く。 */
  model?: { dispose?: () => Promise<void> };
  /**
   * ライブラリが選んだ「道具の呼び方」の型。
   *
   * ライブラリはモデルの中身から型を選ぶ。選び損ねると、当てずっぽうの型
   * （Llama2Chat / General）に落ちる。落ちても**文法としては成立する**ので、
   * 何も起きない。モデルはその呼び方を習っていないので、道具を一度も呼ばない。
   * 画面からは「雑談しかしない」に見える。**見えるようにする。**
   */
  wrapper: string;
  /** 実際に開いた窓。刈る量は、設定ではなくこちらで数える。 */
  window: number;
  /** 会話ごとに貸す口。ここが「同時に何人に答えられるか」を決める。 */
  lanes: LanePool;
  /** 補助の口を開く手。降ろし始めたら外す（降ろしている最中に開かない）。 */
  openAux?: () => Promise<AuxLanes | undefined>;
  /** 補助の呼び出しに貸す口。最初の補助の呼び出しで開く。開けなかった・切ってあるときは undefined に解ける。 */
  aux?: Promise<AuxLanes | undefined>;
  /** 補助の口を使っている最中の数。0 の間だけ、閉じる予定を置く。 */
  auxBusy?: number;
  /** 補助の口を閉じる予定。 */
  auxIdle?: ReturnType<typeof setTimeout>;
  /** 答えている最中の依頼の止める合図（降ろすときに、待っても返らない生成を止める）。 */
  active: Set<AbortController>;
  /** 実際に読めた配置の計画。 */
  placement?: PlacementPlan;
  /** 読んだツールの定義を残すファイル。残さないときは無い。 */
  heads?: HeadStore;
}

/** OpenAI の形の、道具の呼び出し一つ。 */
export interface WireToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}
export interface ChatMessage {
  role: string;
  content: string;
  /** assistant が呼ぼうとしたもの */
  tool_calls?: WireToolCall[];
  /** tool の返事が、どの呼び出しに対するものか */
  tool_call_id?: string;
}
interface ToolSpec {
  type?: string;
  function?: { name?: string; description?: string; parameters?: unknown };
}
interface ChatRequest {
  model?: string;
  messages?: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  /** 使ってよい道具。**無視していたので、GGUF だけでは何も出来なかった。** */
  tools?: ToolSpec[];
  /** 答えの形（OpenAI の `response_format`）。`json_schema` だけを見る。 */
  response_format?: { type?: string; json_schema?: { schema?: unknown } };
}

/** ライブラリの履歴の一項目。 */
export type HistoryItem =
  | { type: 'system'; text: string }
  | { type: 'user'; text: string }
  | { type: 'model'; response: (string | ModelFunctionCall)[] };

/** 履歴の中の、道具を呼んだ跡。 */
export interface ModelFunctionCall {
  type: 'functionCall';
  name: string;
  params: unknown;
  result: unknown;
}

/**
 * OpenAI の形を、ライブラリの形に直す。
 *
 * **道具のやりとりを落とさない。**ここまで assistant の中身だけを拾って
 * いたので、何を呼んで何が返ったかが履歴から消えていた。消えると、モデルは
 * 同じ道具をもう一度呼ぶ（同じところを延々と回る）。
 *
 * 呼び出しと結果は、OpenAI では二つの行に分かれて来る
 * （assistant.tool_calls と、role:'tool' の行）。ライブラリは一つの塊で
 * 持つので、id で結び直す。
 */
export function toHistory(messages: ChatMessage[]): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (const [at, m] of messages.entries()) {
    if (m.role === 'system') { out.push({ type: 'system', text: m.content }); continue; }
    if (m.role === 'user') { out.push({ type: 'user', text: m.content }); continue; }
    // 道具の返事は、呼び出しの側に畳んである。単独では置かない。
    if (m.role === 'tool') continue;
    if (m.role !== 'assistant') continue;
    const response: (string | ModelFunctionCall)[] = [];
    if (m.content) response.push(m.content);
    /*
     * 結果は、この呼び出しの直後に続く tool の行からだけ引く。id は返事ごとに `call_0` から数え直すので、会話全体で引くと
     * 後の回の `call_0` の結果が前の回の呼び出しに付き、「a を読んだら b の中身が返った」履歴になっていた
     */
    const results = new Map<string, string>();
    for (const next of messages.slice(at + 1)) {
      if (next.role !== 'tool') break;
      if (next.tool_call_id && !results.has(next.tool_call_id)) results.set(next.tool_call_id, next.content);
    }
    for (const call of m.tool_calls ?? []) {
      const name = call.function?.name;
      if (!name) continue;
      response.push({
        type: 'functionCall',
        name,
        params: parseArgs(call.function?.arguments),
        result: call.id !== undefined ? results.get(call.id) ?? '' : '',
      });
    }
    // 空の返事は置かない（何も言わずに道具も呼んでいない行）。
    if (response.length > 0) out.push({ type: 'model', response });
  }
  return out;
}

/**
 * 引数の JSON。**壊れていても落とさない。**
 * 小さいモデルは平気で壊れた JSON を出す。ここで落とすと会話ごと終わる。
 */
function parseArgs(raw: string | undefined): unknown {
  if (!raw || !raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return { __raw: raw, __parseError: true }; }
}

/**
 * 開いた時点の、先の一言。
 *
 * GPU の無い機械で大きなモデルを読むと、最初の答えに何分もかかる。
 * それを**送ってから**知らせていたので、送った人には無視されたようにしか
 * 見えなかった（実機でそうなった）。開いた時点で、どれを読むか・どれだけ
 * 待つか・小さいものが在るかを言う。読み込みは始めない。
 */
export const HEAVY_ON_CPU_BYTES = 3 * 1024 ** 3;

/** 先の一言を組むのに要る、この機械の事情。 */
export interface HeadsUpContext {
  /** 読む側が実際に GPU を使うか（`Backend.gpu`）。nvidia-smi の結果ではない。 */
  hasGpu: boolean;
  /** VRAM の総量。GPU を使うときだけ。 */
  vramBytes?: number;
  /** nvidia-smi に見えている GPU の名前。読む側が使えていないときに、そう言うため。 */
  seenGpu?: string;
}

export function headsUp(
  models: readonly AvailableModel[],
  ramBytes: number,
  wanted: string | undefined,
  on: HeadsUpContext,
): string | undefined {
  // 1GB 未満は MB で言う（「0.0GB」は無いのと同じに読める）。
  const gb = (n: number) => (n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2)}MB` : `${(n / 1024 ** 3).toFixed(1)}GB`);
  // 選び方は本番と同じにする。違う選び方で脅さない。
  const picked = chooseModel(models, ramBytes, wanted, { hasGpu: on.hasGpu, vramBytes: on.vramBytes });
  if (on.hasGpu) {
    // GPU で読む。丸ごと VRAM に載るなら、言うことは無い。
    // 載り切らないなら、遅くなることと、載るものが在るなら在ることを言う。
    if (!on.vramBytes || !picked || !picked.fits) return undefined;
    const size = picked.chosen.sizeBytes ?? 0;
    if (fitsVram(size, on.vramBytes)) return undefined;
    const inVram = models
      .filter((m) => m.ref !== picked.chosen.ref && fitsVram(m.sizeBytes, on.vramBytes))
      .sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))[0];
    const alt = inVram
      ? `VRAM に丸ごと載るものもあります: ${inVram.ref}（${gb(inVram.sizeBytes ?? 0)}）。⚙ 設定 → モデル で選べます。`
      : '';
    return `${picked.chosen.ref}（${gb(size)}）は VRAM（${gb(on.vramBytes)}）に丸ごとは載りません。`
      + `載る分だけ GPU に置き、残りは CPU で動くので遅くなります。${alt}`;
  }
  // **GPU が見えているのに使えていない**は、大きさに関わらず言う。
  // 黙っていると、遅い理由を機械の性能に探すことになる（実機で、そう探した）。
  const unused = on.seenGpu
    ? `GPU（${on.seenGpu}）は見えていますが、読む側が使えていません（理由は記録の「CPU で読みます」の行に出ています）。`
    : '';
  if (!picked || !picked.fits) return unused || undefined;
  const size = picked.chosen.sizeBytes ?? 0;
  if (size < HEAVY_ON_CPU_BYTES) return unused || undefined;
  const smaller = models
    .filter((m) => m.ref !== picked.chosen.ref && (m.sizeBytes ?? 0) < size && !tooBigForRam(m.sizeBytes, ramBytes))
    .sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0))[0];
  const alt = smaller
    ? `小さいものもあります: ${smaller.ref}（${gb(smaller.sizeBytes ?? 0)}）。⚙ 設定 → モデル で選べます。`
    : '';
  return `${unused}${picked.chosen.ref}（${gb(size)}）を GPU なしで読みます。最初の答えまで数分かかることがあります。${alt}`;
}

/**
 * 一回の答えの速さを、一行にする。
 *
 * 「遅い」だけでは直せない。入力を読む側（prompt evaluation）が遅いのか、
 * 書く側（generation）が遅いのかで、打つ手が違う（前者はコンテキストウィンドウ、後者は GPU と量子化）。
 */
export function describeSpeed(t: {
  started: number; firstAt: number; ended: number; seen?: number; generated: number;
}): string {
  const sec = (ms: number) => Math.max(ms, 1) / 1000;
  const rate = (n: number, ms: number) => (n / sec(ms)).toFixed(1);
  const input = t.firstAt && typeof t.seen === 'number'
    ? `入力 ${t.seen} トークン（${sec(t.firstAt - t.started).toFixed(1)} 秒・${rate(t.seen, t.firstAt - t.started)} tok/s）`
    : `最初の 1 トークンまで ${sec((t.firstAt || t.ended) - t.started).toFixed(1)} 秒`;
  const outMs = t.firstAt ? t.ended - t.firstAt : 0;
  return `答えました: ${input}、出力 ${t.generated} トークン（${sec(outMs).toFixed(1)} 秒・${rate(t.generated, outMs)} tok/s）`;
}

/**
 * 答えさせ、上限で切れたかも返す。**上限で切れたものを `stop`（言い終えた）で返さない。**
 * 上の層は `stop` を「言い終えた」と読むので、切れた答えを完了にしていた。
 */
async function askLane(lane: ChatLane, text: string, opts: PromptOptions): Promise<{ text: string; cutOff: boolean }> {
  if (!lane.promptWithMeta) return { text: await lane.prompt(text, opts), cutOff: false };
  const r = await lane.promptWithMeta(text, opts);
  return { text: r.responseText, cutOff: r.stopReason === 'maxTokens' };
}
