/**
 * 配置の計画。大きいモデルを「入らない」で断らず、機械の全部で分け合って動かす。
 *
 * GPU に載るだけ載せ、残りはメモリに置き、メモリにも入り切らない分は SSD から読む。
 * 断るのは、どうやっても動かないときだけ（ディスクに置けない・メモリとページングを足しても届かない）。
 * そのときは、何があれば動くかを言う。
 *
 * **ここは計算だけ。**ファイルも機械も読まない（読むのは呼ぶ側）。だから、機械を並べて試験できる。
 *
 * 前提（前の作業から引き継いだ。測った記録はリポジトリに無く、確かめ直していない。docs/PLACEMENT.md の「分かっていること・確かめていないこと」）:
 *   同梱の llama.cpp は、CPU で動かす重みを読み込むときに並べ直す（repack）。並べ直した重みはファイルの写し（mmap）ではなく
 *   普通のメモリに置かれる。だから「mmap なら SSD から読める」は、CPU の分には当てはまらない。メモリを超えた分は
 *   OS のページング（Windows のページ ファイル、Linux の swap）が SSD へ出し入れする。ページングの空きが無い機械では、
 *   メモリを超えた所で OS に止められる（Linux・swap なし・上限 3GB で 5.3GB の 9B を読ませ、止められるのを見た）。
 *   `weightsNeedRam: false` は、並べ直しの無いエンジン（llama-server の `--no-repack`）のためにある。
 */

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;

/** この機械での具合。合図は英語、見せる言葉は `FIT_LABEL`。 */
export type Fit = 'comfortable' | 'slow' | 'ssd' | 'no';

export const FIT_LABEL: Record<Fit, string> = {
  comfortable: '快適',
  slow: '動く（遅い）',
  ssd: 'SSD から読む（とても遅い）',
  no: '入らない',
};

/** 入らない理由。合図は英語、見せる言葉は `describePlacement` が組む。 */
export type NoReason = 'disk-full' | 'paging-short' | 'tensor-too-big';

export interface PlacementModel {
  ref: string;
  /** GGUF の大きさ。重みの大きさとして使う（量子化済みなので、ほぼそのままメモリに載る）。 */
  fileBytes: number;
  /** 層の数（GGUF の block_count）。無ければ見当で数える。 */
  layers?: number;
  /** モデルが学習したコンテキストウィンドウ。 */
  trainedContext?: number;
  /** 1 トークンあたりの KV（バイト、f16）。無ければ見当で数える。 */
  kvBytesPerToken?: number;
  /** KV の型。無ければ既定（`DEFAULT_KV_CACHE_TYPE`、Q8_0）。kvBytesPerToken は f16 の値なので、型の比で直して数える。 */
  kvCacheType?: KvCacheType;
  /** 1 トークンで実際に使う重みの割合（MoE は小さい）。既定 1。 */
  activeRatio?: number;
  /** いちばん大きいテンソル。分かるときだけ。 */
  largestTensorBytes?: number;
  /** ファイルがもう手元に在るか。無ければ、取ってくる分のディスクも数える。 */
  downloaded?: boolean;
}

export interface PlacementGpu {
  name?: string;
  vramBytes: number;
  /** いま空いている VRAM。分からなければ総量から数える。 */
  freeVramBytes?: number;
}

export interface PlacementMachine {
  ramBytes: number;
  /** ページングの空き（swap・ページ ファイル）。分からなければ undefined。 */
  swapBytes?: number;
  /** OS がページングの場所を自分で広げるか（Windows の既定・macOS）。 */
  swapGrows?: boolean;
  /** ページングが広がる先（システムのドライブ）の空き。 */
  systemDiskFreeBytes?: number;
  /** モデルの保存先の空き。 */
  modelsDiskFreeBytes?: number;
  gpus: PlacementGpu[];
  /** 計算に使えるコアの数。 */
  cores: number;
  /** CPU で動かす重みが、ファイルの写しではなくメモリに置かれるか。同梱のエンジンは true（上の説明）。 */
  weightsNeedRam?: boolean;
  /** メモリの帯域（bytes/s）。無ければ容量から見当。 */
  ramBandwidthBytesPerSec?: number;
  /** VRAM の帯域（bytes/s）。無ければ低めの見当。 */
  vramBandwidthBytesPerSec?: number;
  /** ディスクの読み出し（bytes/s）。無ければ SATA の SSD ほどの見当。 */
  diskBytesPerSec?: number;
}

export interface PlacementWant {
  /** 開きたいコンテキストウィンドウ（1 本あたり）。 */
  context?: number;
  /** これより狭くはしない。既定 4096（モデルがそれより狭ければ、モデルの長さ）。 */
  minContext?: number;
  /** 並列の本数。既定 1。 */
  sequences?: number;
  /** メモリを少なめに使う。コンテキストウィンドウを下限に、並列を 1 本に、バッチを小さくする。 */
  lowRam?: boolean;
  /** GPU に載せる層の上限（やり直しの段で使う）。 */
  maxGpuLayers?: number;
  /**
   * 補助の口のコンテキストウィンドウ（トークン）。会話の口とは別の context に 1 本開くので、その KV も数える
   * （Qwen3-0.6B で 1024 トークン・目安 112MB。前は計画の数字に入れていなかった。docs/DECISIONS.md 速さとメモリ）。
   */
  auxContext?: number;
}

export interface PlacementPlan {
  ref: string;
  possible: boolean;
  fit: Fit;
  fitLabel: string;
  /** 入らない理由。possible が false のときだけ。 */
  noReason?: NoReason;
  /** 何があれば動くか。possible が false のときだけ。 */
  wouldHelp: string[];
  gpuLayers: number;
  totalLayers: number;
  /** 層の数を GGUF から読めず、見当で数えた。 */
  layersGuessed: boolean;
  vramBytes: number;
  ramBytes: number;
  /** メモリに入り切らず、SSD から読む分。 */
  ssdBytes: number;
  contextSize: number;
  sequences: number;
  batchSize: number;
  /** KV をどこに置くか。層と同じ側に置かれる。 */
  kv: 'gpu' | 'ram' | 'split';
  threads: number;
  /** ファイルの写しで読む。常に true（読み込みが速く、GPU へ送る分をメモリに二重に持たない）。 */
  useMmap: true;
  /** メモリに固定しない。常に false（入り切らないものを固定すると、機械ごと固まる）。 */
  useMlock: false;
  /** ライブラリのメモリの見張りを外すか。SSD から読む計画は、見張りが「足りない」と断るので外す。 */
  ignoreMemorySafetyChecks: boolean;
  estimatedTps: number;
  /** 速さが実測か（`estimatedTps` を実測で置き換えた）。無ければ目安。 */
  measured?: { tokensPerSecond: number; loadSeconds?: number; samples: number };
  /** この置き方で、前に読めなかった（実測の覚えから）。次に読むときは、この段を避けて下の段から読む。 */
  failedBefore?: 'memory' | 'timeout';
  /** 何を縮めたか。見せる言葉。 */
  shrunk: string[];
  timeouts: PlacementTimeouts;
}

export interface PlacementTimeouts {
  /** 読み込みを待つ上限。ファイルの大きさとディスクの速さで決める。 */
  loadMs: number;
  /** 最初の 1 トークンまでを待つ上限。 */
  firstTokenMs: number;
  /** トークンが出ない時間の上限。 */
  stallMs: number;
}

/** inproc が KV を持つ型。f16 は元の型（設定 runtime.kvCacheType で戻せる）。 */
export type KvCacheType = 'f16' | 'q8_0';
/**
 * KV の既定の型。Q8_0（利用者の決め、docs/DECISIONS.md）。
 * Qwen3-0.6B で KV が 7183MB から 3818MB に、context を作る時間が 4.5 秒から 2.0 秒に縮む。
 */
export const DEFAULT_KV_CACHE_TYPE: KvCacheType = 'q8_0';
/** f16 に対する大きさの比。Q8_0 は 32 要素を 34 バイト（f16 は 64 バイト）。 */
export const KV_CACHE_RATIO: Record<KvCacheType, number> = { f16: 1, q8_0: 34 / 64 };
/** Q8_0 の一つの塊の要素数。llama.cpp は、ヘッドの次元がこれで割り切れないと Q8_0 の KV を作れない。 */
export const Q8_0_BLOCK = 32;
/**
 * そのモデルで実際に使う KV の型。望んだ型が Q8_0 でも、K・V のヘッドの次元が 32 で割り切れない
 * なら f16 にする。llama.cpp は
 * 「K cache type q8_0 with block size 32 does not divide n_embd_head_k=8」で context を作れず、答えが出ない。
 */
export function kvCacheTypeFor(want: KvCacheType, dims: { keyLength?: number; valueLength?: number; embeddingLength?: number; headCount?: number }): KvCacheType {
  if (want !== 'q8_0') return want;
  const even = dims.embeddingLength && dims.headCount ? dims.embeddingLength / dims.headCount : undefined;
  const k = dims.keyLength && dims.keyLength > 0 ? dims.keyLength : even;
  const v = dims.valueLength && dims.valueLength > 0 ? dims.valueLength : even;
  // 次元が読めないときは望んだ型のまま（読めない GGUF は、型より前に読み込みで止まる）
  if (k === undefined || v === undefined) return want;
  const ok = (n: number) => Number.isInteger(n) && n > 0 && n % Q8_0_BLOCK === 0;
  return ok(k) && ok(v) ? 'q8_0' : 'f16';
}

/** GGUF から読めないときの、層の数の見当。 */
const GUESSED_LAYERS = 32;
/** GGUF から読めないときの、1 層・1 トークンあたりの KV の見当（8 ヘッド × 128 次元 × K と V × f16）。 */
const GUESSED_KV_PER_LAYER_TOKEN = 2 * 8 * 128 * 2;
/** 計算に使う作業の分。 */
const COMPUTE_BYTES = 400 * MIB;
/** これ以上なら「快適」。 */
export const COMFORTABLE_TPS = 8;

/** VRAM のうち、表示とドライバのために空ける分。 */
function vramHeadroom(gpu: PlacementGpu): number {
  return Math.max(600 * MIB, gpu.vramBytes * 0.08);
}

/** メモリのうち、OS とほかのアプリのために空ける分。 */
export function ramReserve(ramBytes: number): number {
  return Math.max(2 * GIB, ramBytes * 0.15);
}

function usableVram(machine: PlacementMachine): number {
  let sum = 0;
  for (const g of machine.gpus) {
    const base = Math.min(g.vramBytes, g.freeVramBytes ?? g.vramBytes);
    sum += Math.max(0, base - vramHeadroom(g));
  }
  return sum;
}

/** ページングで賄える量。分からなければ undefined（分からないものを「無い」と決めない）。 */
function pagingRoom(machine: PlacementMachine): number | undefined {
  const fixed = machine.swapBytes;
  if (!machine.swapGrows) return fixed;
  if (machine.systemDiskFreeBytes === undefined) return undefined;
  // 広がる先は、空きを全部は当てにしない（OS とほかのファイルの分を 2GB 残す）
  return Math.max(fixed ?? 0, Math.max(0, machine.systemDiskFreeBytes - 2 * GIB));
}

function contextSteps(want: number, min: number): number[] {
  const out: number[] = [];
  for (let c = want; c > min; c = Math.floor(c / 2)) out.push(c);
  out.push(min);
  return out;
}

function gb(n: number): string {
  return `${(n / GIB).toFixed(1)}GB`;
}

/**
 * 計画を立てる。必ず一つ返す。
 *
 * 決める順:
 *   1. 全部を GPU に載せる。コンテキストウィンドウを狭めれば載るなら、狭めて載せる
 *   2. 載る層だけ GPU に載せ、残りはメモリに置く（速さだけが落ちる）
 *   3. メモリに入り切らないなら、コンテキストウィンドウを狭め、並列を減らす（覚えていられる長さが減る）
 *   4. それでも入り切らない分を SSD から読む（とても遅い）
 * 4 でも届かないときだけ「入らない」。
 */
export function planPlacement(model: PlacementModel, machine: PlacementMachine, want: PlacementWant = {}): PlacementPlan {
  const layersGuessed = !(model.layers && model.layers > 0);
  const layers = layersGuessed ? GUESSED_LAYERS : Math.floor(model.layers!);
  const kvPerToken = (model.kvBytesPerToken && model.kvBytesPerToken > 0
    ? model.kvBytesPerToken
    : layers * GUESSED_KV_PER_LAYER_TOKEN) * KV_CACHE_RATIO[model.kvCacheType ?? DEFAULT_KV_CACHE_TYPE];
  const weights = Math.max(0, model.fileBytes);
  // 層の外（埋め込みと出口）も一つ分として数える。GPU に全部載せるときだけ一緒に載る
  const perLayer = weights / (layers + 1);
  const trained = model.trainedContext && model.trainedContext > 0 ? Math.floor(model.trainedContext) : 8192;
  const floor = Math.min(trained, Math.max(1, Math.floor(want.minContext ?? 4096)));
  const wantContext = Math.max(floor, Math.min(trained, Math.floor(want.context ?? 8192)));
  const wantSequences = Math.max(1, Math.floor(want.sequences ?? 1));
  const cores = Math.max(1, Math.floor(machine.cores || 1));
  const auxTokens = Math.max(0, Math.floor(want.auxContext ?? 0));
  const needRam = machine.weightsNeedRam ?? true;

  const vram = usableVram(machine);
  const ram = Math.max(0, machine.ramBytes - ramReserve(machine.ramBytes));
  const shrunk: string[] = [];

  const base = {
    ref: model.ref, totalLayers: layers, layersGuessed, threads: cores,
    useMmap: true as const, useMlock: false as const,
  };

  // ディスクに置けないものは、取ってこられない
  if (!model.downloaded && machine.modelsDiskFreeBytes !== undefined && weights * 1.1 > machine.modelsDiskFreeBytes) {
    const short = weights * 1.1 - machine.modelsDiskFreeBytes;
    return refuse(base, model, machine, 'disk-full', [
      `モデルの保存先の空きを、あと ${gb(short)} 増やす（要るのは ${gb(weights * 1.1)}、空きは ${gb(machine.modelsDiskFreeBytes)}）`,
      '小さい量子化か、小さいモデルを選ぶ',
    ], wantContext, wantSequences);
  }

  /** その条件での置き方。メモリに入り切らない分は ssd に出る。 */
  const place = (context: number, sequences: number, cap: number) => {
    const kv = kvPerToken * (context * sequences + auxTokens);
    let gpuLayers = 0;
    let vramUsed = 0;
    if (vram > 0 && cap > 0) {
      if (cap >= layers && weights + kv + COMPUTE_BYTES <= vram) {
        return { gpuLayers: layers, vramUsed: weights + kv + COMPUTE_BYTES, ramUsed: 0, ssd: 0, kv, full: true };
      }
      // KV は層と同じ側に置かれる。層を一つ載せるごとに、その層の KV も VRAM に要る
      const each = perLayer + kv / layers;
      gpuLayers = Math.max(0, Math.min(layers, cap, Math.floor((vram - COMPUTE_BYTES) / each)));
      // 全部の層が載っても、層の外の分が載らないなら「全部」とは言わない（上の判定で落ちている）
      vramUsed = gpuLayers > 0 ? gpuLayers * each + COMPUTE_BYTES : 0;
    }
    const cpuWeights = weights - gpuLayers * perLayer;
    const cpuKv = kv * (1 - gpuLayers / layers);
    const need = cpuWeights + cpuKv + COMPUTE_BYTES;
    const ssd = Math.max(0, need - ram);
    return { gpuLayers, vramUsed, ramUsed: Math.min(need, ram), ssd, kv, full: false };
  };

  const cap = Math.max(0, Math.min(layers, Math.floor(want.maxGpuLayers ?? layers)));
  let context = want.lowRam ? floor : wantContext;
  let sequences = want.lowRam ? 1 : wantSequences;
  let placed = place(context, sequences, cap);
  if (vram > 0 && cap >= layers && !placed.full) {
    // コンテキストウィンドウを狭めれば全部を GPU に載せられるなら、狭めて載せる（一部でもメモリに回ると、速さが桁で落ちる）
    search: for (const n of sequences > 1 ? [sequences, 1] : [1]) {
      for (const c of contextSteps(context, floor)) {
        const tried = place(c, n, cap);
        if (!tried.full) continue;
        context = c; sequences = n; placed = tried;
        break search;
      }
    }
  }
  if (placed.ssd > 0) {
    // メモリに入り切らない。先にコンテキストウィンドウと並列を縮める（SSD から読むより、ずっとまし）
    for (const c of contextSteps(context, floor)) {
      const tried = place(c, sequences, cap);
      context = c; placed = tried;
      if (tried.ssd === 0) break;
    }
    if (placed.ssd > 0 && sequences > 1) {
      sequences = 1;
      placed = place(context, 1, cap);
    }
  }
  if (context < wantContext) shrunk.push(`コンテキストウィンドウを ${wantContext} から ${context} に狭めました`);
  if (sequences < wantSequences) shrunk.push(`並列を ${wantSequences} 本から ${sequences} 本に減らしました`);
  if (cap < layers && vram > 0) shrunk.push(`GPU に載せる層を ${cap} 層までにしました`);

  // 一つのテンソルが、メモリとページングを足した全部より大きいと、読む場所が無い
  const paging = pagingRoom(machine);
  if (model.largestTensorBytes !== undefined && paging !== undefined
    && model.largestTensorBytes > ram + paging + placed.vramUsed) {
    return refuse(base, model, machine, 'tensor-too-big', [
      `メモリかページングの空きを、あと ${gb(model.largestTensorBytes - ram - paging)} 増やす`,
      '小さい量子化か、小さいモデルを選ぶ',
    ], context, sequences);
  }

  if (placed.ssd > 0 && needRam && paging !== undefined && placed.ssd > paging) {
    const short = placed.ssd - paging;
    const help = [
      machine.swapGrows
        ? `システムのドライブの空きを、あと ${gb(short)} 増やす（ページ ファイルが広がる先です）`
        : `ページングの場所（swap・ページ ファイル）を、あと ${gb(short)} 増やす`,
      `メモリを ${gb(short)} 足す`,
      ...(machine.gpus.length === 0 ? ['GPU のある機械で動かす（載る分はメモリを使いません）'] : []),
      '小さい量子化か、小さいモデルを選ぶ',
    ];
    return refuse(base, model, machine, 'paging-short', help, context, sequences);
  }

  const estimatedTps = estimateTps(model, machine, { ...placed, layers, weights });
  const fit: Fit = placed.ssd > 0 ? 'ssd' : estimatedTps >= COMFORTABLE_TPS ? 'comfortable' : 'slow';
  const lowRam = Boolean(want.lowRam) || fit === 'ssd';
  if (fit === 'ssd') shrunk.push(`メモリに入り切らない ${gb(placed.ssd)} を、SSD から読みます`);
  // 長い入力は、まとめて読むほど速い（GPU のとき）。メモリが苦しいときは小さく刻む
  const batchSize = Math.min(context, lowRam ? 256 : placed.full ? 2048 : placed.gpuLayers > 0 ? 1024 : 512);
  const plan: PlacementPlan = {
    ...base,
    possible: true, fit, fitLabel: FIT_LABEL[fit], wouldHelp: [],
    gpuLayers: placed.gpuLayers,
    vramBytes: Math.round(placed.vramUsed), ramBytes: Math.round(placed.ramUsed), ssdBytes: Math.round(placed.ssd),
    contextSize: context, sequences, batchSize,
    kv: placed.gpuLayers === 0 ? 'ram' : placed.gpuLayers >= layers ? 'gpu' : 'split',
    ignoreMemorySafetyChecks: fit === 'ssd',
    estimatedTps, shrunk,
    timeouts: { loadMs: 0, firstTokenMs: 0, stallMs: 0 },
  };
  plan.timeouts = timeoutsFor(plan, model, machine);
  return plan;
}

function refuse(
  base: Pick<PlacementPlan, 'ref' | 'totalLayers' | 'layersGuessed' | 'threads' | 'useMmap' | 'useMlock'>,
  model: PlacementModel, machine: PlacementMachine, noReason: NoReason, wouldHelp: string[],
  context: number, sequences: number,
): PlacementPlan {
  const plan: PlacementPlan = {
    ...base, possible: false, fit: 'no', fitLabel: FIT_LABEL.no, noReason, wouldHelp,
    gpuLayers: 0, vramBytes: 0, ramBytes: 0, ssdBytes: 0,
    contextSize: context, sequences, batchSize: Math.min(context, 256), kv: 'ram',
    ignoreMemorySafetyChecks: false, estimatedTps: 0, shrunk: [],
    timeouts: { loadMs: 0, firstTokenMs: 0, stallMs: 0 },
  };
  plan.timeouts = timeoutsFor(plan, model, machine);
  return plan;
}

/**
 * 速さの見当（tok/s）。
 *
 * 1 トークンごとに、使う重みを全部読み直す。だから速さは、重みの在る場所の帯域でほぼ決まる。
 * CPU はコアの数でも頭打ちになる（4 コア・GPU なしで 9B Q4_K_M が 2 tok/s 台。同じ日に測った値に合わせた）。
 * SSD から読む分は、ディスクの速さで決まる。**当たらない。桁を見るためのもの。**
 */
export function estimateTps(
  model: PlacementModel, machine: PlacementMachine,
  placed: { gpuLayers: number; ssd: number; layers: number; weights: number },
): number {
  const active = Math.min(1, Math.max(0.01, model.activeRatio ?? 1));
  const perLayer = placed.weights / (placed.layers + 1);
  const gpuBytes = Math.min(placed.weights, placed.gpuLayers >= placed.layers ? placed.weights : placed.gpuLayers * perLayer) * active;
  const cpuAll = (placed.weights - gpuBytes / active) * active;
  const ssdBytes = Math.min(cpuAll, placed.ssd * active);
  const ramBytes = cpuAll - ssdBytes;
  const ramBw = machine.ramBandwidthBytesPerSec ?? (machine.ramBytes >= 32 * GIB ? 70 * GIB : 45 * GIB);
  const vramBw = machine.vramBandwidthBytesPerSec ?? 200 * GIB;
  const diskBw = machine.diskBytesPerSec ?? 0.5 * GIB;
  // CPU の計算の頭打ち。1 コアが 1 秒に通せる重みの量（測った値からの見当）
  const cpuBw = Math.min(ramBw * 0.65, Math.max(1, machine.cores) * 3.2 * GIB);
  const seconds = (gpuBytes > 0 ? gpuBytes / (vramBw * 0.65) : 0)
    + (ramBytes > 0 ? ramBytes / cpuBw : 0)
    // ページングは行ったり来たりするので、読み出しの速さの半分も出ない
    + (ssdBytes > 0 ? ssdBytes / (diskBw * 0.4) : 0);
  if (!(seconds > 0) || !Number.isFinite(seconds)) return 0;
  const tps = 1 / seconds;
  // 極端に遅い値を 0 に丸めない（0 は「動かない」と読まれる）
  if (tps >= 10) return Math.round(tps);
  if (tps >= 1) return Math.round(tps * 10) / 10;
  return Math.max(0.01, Math.round(tps * 100) / 100);
}

/**
 * 待つ長さを、計画に合わせる。
 *
 * 決め打ちの上限は、小さいモデルに合わせた長さになる。大きいモデルは、読み込みに何分もかかり、
 * 1 トークンに何十秒もかかる。動いているものを「停滞」で止めないよう、計画の速さから延ばす。短くはしない。
 */
export function timeoutsFor(
  plan: Pick<PlacementPlan, 'fit' | 'contextSize' | 'estimatedTps' | 'ssdBytes'>,
  model: Pick<PlacementModel, 'fileBytes'>, machine: Pick<PlacementMachine, 'diskBytesPerSec'>,
): PlacementTimeouts {
  // 読み込み: 遅いディスク（HDD の 60MB/s）でも読み切れる長さの 2 倍。SSD から読む計画は、並べ直しながらページングするのでさらに 4 倍
  const disk = Math.max(20 * MIB, Math.min(machine.diskBytesPerSec ?? 60 * MIB, 60 * MIB));
  const readSeconds = model.fileBytes / disk;
  const loadMs = Math.round(Math.max(600, readSeconds * 2 * (plan.fit === 'ssd' ? 4 : 1)) * 1000);
  const tps = plan.estimatedTps > 0 ? plan.estimatedTps : 0.05;
  // 入力を読む速さは、書く速さの数倍（まとめて読める）。SSD から読むときは、ほぼ同じ
  const readTps = tps * (plan.fit === 'ssd' ? 1.5 : 4);
  const firstTokenMs = Math.round(Math.max(600, (plan.contextSize / readTps) * 2) * 1000);
  // 1 トークンにかかる時間の 30 倍は待つ
  const stallMs = Math.round(Math.max(120, 30 / tps) * 1000);
  return { loadMs, firstTokenMs, stallMs };
}

/** 一行で言う。モデルを選ぶ画面と、読み込むときの記録に出す。 */
export function describePlacement(plan: PlacementPlan): string {
  if (!plan.possible) {
    const why = plan.noReason === 'disk-full' ? 'ディスクの空きが足りません'
      : plan.noReason === 'tensor-too-big' ? '一つのテンソルが、メモリとページングを足した全部より大きいです'
        : 'メモリとページングの空きを足しても届きません';
    return `この PC では: 入りません（${why}）。${plan.wouldHelp[0] ? `動かすには: ${plan.wouldHelp[0]}` : ''}`;
  }
  const parts: string[] = [];
  if (plan.gpuLayers >= plan.totalLayers) parts.push('全部を GPU に載せます');
  else if (plan.gpuLayers > 0) parts.push(`GPU に ${plan.gpuLayers}/${plan.totalLayers} 層、残りはメモリ`);
  else parts.push('GPU は使わず、メモリに載せて CPU で動かします');
  if (plan.ssdBytes > 0) parts.push(`足りない分（${gb(plan.ssdBytes)}）は SSD から読みます`);
  const speed = plan.estimatedTps > 0 ? speedText(plan) : '';
  const slow = plan.fit === 'ssd' ? '。とても遅いですが、動きます' : plan.fit === 'slow' ? '。遅いですが、動きます' : '';
  return `この PC では: ${parts.join('、')}。${speed}${slow}`;
}

/** 「計画を見る」の中身。一行ずつ。 */
export function placementDetail(plan: PlacementPlan, model: Pick<PlacementModel, 'fileBytes'>): string[] {
  const lines = [
    `具合: ${plan.fitLabel}`,
    `モデルの大きさ: ${gb(model.fileBytes)}`,
  ];
  if (!plan.possible) {
    lines.push(describePlacement(plan));
    for (const h of plan.wouldHelp) lines.push(`動かすには: ${h}`);
    return lines;
  }
  lines.push(
    `GPU: ${plan.gpuLayers}/${plan.totalLayers} 層${plan.layersGuessed ? '（層の数は見当）' : ''}・VRAM ${gb(plan.vramBytes)}`,
    `メモリ: ${gb(plan.ramBytes)}`,
    `SSD から読む分: ${plan.ssdBytes > 0 ? gb(plan.ssdBytes) : 'なし'}`,
    `コンテキストウィンドウ: ${plan.contextSize} × 並列 ${plan.sequences} 本（KV は${plan.kv === 'gpu' ? ' GPU' : plan.kv === 'ram' ? 'メモリ' : ' GPU とメモリに分けて'}）`,
    `バッチ: ${plan.batchSize}・スレッド: ${plan.threads}`,
    plan.measured
      ? `速さの実測: ${plan.estimatedTps} tok/s（${plan.measured.samples} 回の平均${plan.measured.loadSeconds !== undefined ? `・読み込み ${plan.measured.loadSeconds} 秒` : ''}）`
      : `速さの目安: ${plan.estimatedTps} tok/s`,
    `待つ上限: 読み込み ${Math.round(plan.timeouts.loadMs / 60000)} 分・最初の 1 トークン ${Math.round(plan.timeouts.firstTokenMs / 60000)} 分・無音 ${Math.round(plan.timeouts.stallMs / 1000)} 秒`,
  );
  for (const s of plan.shrunk) lines.push(`縮めたもの: ${s}`);
  if (plan.failedBefore) lines.push(`前の読み込み: ${plan.failedBefore === 'timeout' ? '時間切れになりました' : 'メモリが足りずに落ちました'}。次は、この段を避けて下の段から読みます`);
  return lines;
}

/** やり直しの一段。 */
export interface LadderStep {
  /** 合図。 */
  id: 'as-planned' | 'fewer-gpu-layers' | 'smaller-context' | 'cpu-only';
  /** 見せる一行。 */
  say: string;
  plan: PlacementPlan;
}

/**
 * 読み込みに失敗したときの、やり直しの段。上から順に試す。
 *
 *   1. 計画どおり
 *   2. GPU の層を半分に（VRAM の確保で落ちる機械がある。見積もりは外れる）
 *   3. コンテキストウィンドウを下限に・並列を 1 本に
 *   4. GPU を使わず、メモリと SSD で
 * 同じ中身の段は並べない（GPU の無い機械で、同じ読み込みを 4 回繰り返さない）。
 */
export function retryLadder(model: PlacementModel, machine: PlacementMachine, want: PlacementWant = {}): LadderStep[] {
  const first = planPlacement(model, machine, want);
  const steps: LadderStep[] = [{ id: 'as-planned', say: '計画どおりに読みます', plan: first }];
  if (!first.possible) return steps;
  // バッチだけが違う段は、同じものとして並べない（数GBを読み直すほどの差が無い）
  const same = (a: PlacementPlan, b: PlacementPlan) => a.gpuLayers === b.gpuLayers && a.contextSize === b.contextSize
    && a.sequences === b.sequences;
  const add = (id: LadderStep['id'], say: (p: PlacementPlan) => string, plan: PlacementPlan) => {
    if (!plan.possible || steps.some((s) => same(s.plan, plan))) return;
    steps.push({ id, say: say(plan), plan });
  };
  if (first.gpuLayers > 0) {
    const half = Math.floor(first.gpuLayers / 2);
    add('fewer-gpu-layers', (p) => `GPU に載せる層を ${first.gpuLayers} から ${p.gpuLayers} に減らして、読み直します`,
      planPlacement(model, machine, { ...want, maxGpuLayers: half }));
  }
  const fewer = steps.at(-1)!.plan;
  // コンテキストウィンドウがもう下限なら、変わるのは並列だけ。変わらないものを「狭めて」と言わない
  add('smaller-context', (p) => (p.contextSize < fewer.contextSize
    ? `コンテキストウィンドウを ${p.contextSize} に狭めて、読み直します`
    : `並列を ${fewer.sequences} 本から ${p.sequences} 本に減らして、読み直します`),
    planPlacement(model, machine, { ...want, lowRam: true, maxGpuLayers: fewer.gpuLayers }));
  add('cpu-only', () => 'GPU を使わず、メモリと SSD で読み直します',
    planPlacement(model, { ...machine, gpus: [] }, { ...want, lowRam: true }));
  return steps;
}

/** メモリか VRAM が足りなくて落ちたか。やり直す値打ちがあるのは、このときだけ（ファイルが壊れているなら、何度読んでも同じ）。 */
export function isMemoryFailure(e: unknown): boolean {
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /InsufficientMemory|too large for the available|out of memory|failed to allocate|alloc(ation)? fail|bad_alloc|ErrorOutOfDeviceMemory|CUDA error|VRAM|メモリが足りません|Failed to create context|failed to (create|load) (the )?(context|model)/i.test(text);
}

/**
 * 段を順に試す。メモリの失敗なら次の段へ、それ以外はその場で投げる。
 * 一段ごとに `say` を呼ぶ（記録と画面に一行）。
 */
export async function runLadder<T>(
  steps: readonly LadderStep[],
  load: (step: LadderStep) => Promise<T>,
  say: (line: string) => void,
): Promise<{ value: T; step: LadderStep }> {
  let last: unknown;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    if (i > 0) say(`やり直し ${i}/${steps.length - 1}: ${step.say}`);
    try {
      return { value: await load(step), step };
    } catch (e) {
      last = e;
      if (!isMemoryFailure(e)) throw e;
      say(`読み込めませんでした（${e instanceof Error ? e.message : String(e)}）`);
    }
  }
  throw last;
}

/**
 * 機械のメモリ。試験の口: `AAS_TEST_RAM_BYTES` が在れば、その量として扱う
 * （大きいモデルの計画を、小さいモデルで確かめるため。本物のメモリは変わらない）。
 */
export function reportedRam(real: number, env: Record<string, string | undefined> = process.env): number {
  const forced = Number(env.AAS_TEST_RAM_BYTES);
  return Number.isFinite(forced) && forced > 0 ? Math.min(real, forced) : real;
}

/* ---------- 置き方を選ぶ ---------- */

/** 置き方の合図。見せる言葉は `OPTION_LABEL`。 */
export type OptionId = 'auto' | 'short' | 'long';
export const OPTION_IDS: readonly OptionId[] = ['auto', 'short', 'long'];
export const OPTION_LABEL: Record<OptionId, string> = {
  auto: 'おまかせ',
  short: '速さを取る',
  long: '長く覚える',
};
/** 「長く覚える」で開くコンテキストウィンドウの上限（私の推測で決めた値。モデルが学習した長さより長くはしない）。 */
export const LONG_CONTEXT_CAP = 32768;

export function isOptionId(x: unknown): x is OptionId {
  return typeof x === 'string' && (OPTION_IDS as readonly string[]).includes(x);
}

/** 置き方を、計画に渡す望みに直す。`auto` は何も変えない。 */
export function optionWant(id: OptionId, model: Pick<PlacementModel, 'trainedContext'>, want: PlacementWant = {}): PlacementWant {
  if (id === 'short') return { ...want, lowRam: true };
  if (id === 'long') {
    const trained = model.trainedContext && model.trainedContext > 0 ? Math.floor(model.trainedContext) : 8192;
    const long = Math.max(Math.floor(want.context ?? 8192), Math.min(trained, LONG_CONTEXT_CAP));
    return { ...want, context: long, minContext: long, lowRam: false };
  }
  return want;
}

/** 選べる置き方の一つ。 */
export interface PlacementOption {
  id: OptionId;
  label: string;
  /** 既定（選んでいないときに使うもの）。 */
  isDefault: boolean;
  plan: PlacementPlan;
  /** 速さ・使うメモリ・短所を 1 行で。 */
  line: string;
}

/** 速さの言い方。実測が在れば「実測」、無ければ「目安」。 */
export function speedText(plan: Pick<PlacementPlan, 'estimatedTps' | 'measured'>): string {
  return `${plan.measured ? '実測' : '目安'} ${plan.estimatedTps} tok/s`;
}

function memoryText(plan: PlacementPlan): string {
  const parts: string[] = [];
  if (plan.vramBytes > 0) parts.push(`VRAM ${gb(plan.vramBytes)}`);
  if (plan.ramBytes > 0 || parts.length === 0) parts.push(`メモリ ${gb(plan.ramBytes)}`);
  if (plan.ssdBytes > 0) parts.push(`SSD ${gb(plan.ssdBytes)}`);
  return parts.join('・');
}

function optionLine(id: OptionId, plan: PlacementPlan, auto: PlacementPlan): string {
  if (!plan.possible) return describePlacement(plan);
  let bad: string;
  if (id === 'short') bad = `長い会話やファイルは ${plan.contextSize} トークンで切れます`;
  else if (id === 'long') {
    bad = plan.ssdBytes > auto.ssdBytes ? 'SSD から読む分が増えて、とても遅くなります'
      : plan.estimatedTps < auto.estimatedTps ? 'おまかせより遅くなります'
        : 'メモリを多く使います';
  } else {
    bad = plan.fit === 'ssd' ? 'SSD から読むので、とても遅いです'
      : plan.fit === 'slow' ? '遅いです'
        : 'ありません';
  }
  return `${speedText(plan)}・${memoryText(plan)}・コンテキストウィンドウ ${plan.contextSize}。短所: ${bad}${failedNote(plan)}`;
}

/** 前に読めなかった置き方に添える一言。 */
function failedNote(plan: Pick<PlacementPlan, 'failedBefore'>): string {
  if (!plan.failedBefore) return '';
  return `。前に${plan.failedBefore === 'timeout' ? '時間切れになった' : 'メモリが足りずに落ちた'}置き方なので、次は段を下げて読みます`;
}

/** 計画を、実測で直す口（placement-history.ts の `applyHistory`）。渡さなければ、見当のまま。 */
export type PlanTune = (plan: PlacementPlan, model: PlacementModel) => PlacementPlan;

/**
 * 同じモデルの、動く置き方を並べる。先頭が既定（おまかせ）。
 *
 * 動かない置き方と、おまかせと変わらない置き方は並べない（選んでも何も変わらないものを見せない）。
 * おまかせが入らないときは、おまかせだけを返す（別の版は `placementAlternatives`）。
 */
export function placementOptions(model: PlacementModel, machine: PlacementMachine, want: PlacementWant = {}, tune?: PlanTune): PlacementOption[] {
  const plan = (w: PlacementWant): PlacementPlan => { const p = planPlacement(model, machine, w); return tune ? tune(p, model) : p; };
  const auto = plan(want);
  const out: PlacementOption[] = [{ id: 'auto', label: OPTION_LABEL.auto, isDefault: true, plan: auto, line: optionLine('auto', auto, auto) }];
  if (!auto.possible) return out;
  const short = plan(optionWant('short', model, want));
  if (short.possible && short.contextSize < auto.contextSize) {
    // 速くならない機械（狭めても GPU に載る層も SSD から読む分も変わらない）では、「速さを取る」と言わない
    const label = short.estimatedTps > auto.estimatedTps ? OPTION_LABEL.short : 'メモリを少なめに';
    out.push({ id: 'short', label, isDefault: false, plan: short, line: optionLine('short', short, auto) });
  }
  const long = plan(optionWant('long', model, want));
  if (long.possible && long.contextSize > auto.contextSize) {
    out.push({ id: 'long', label: OPTION_LABEL.long, isDefault: false, plan: long, line: optionLine('long', long, auto) });
  }
  return out;
}

/** 選んだ置き方。並びに無いもの（その機械では動かない・変わらない）は、おまかせに戻す。 */
export function pickOption(options: readonly PlacementOption[], chosen: OptionId | undefined): PlacementOption {
  return options.find((o) => o.id === chosen) ?? options[0]!;
}

/** doctor と記録に出す形。一つ一行。選んであるものに「選択中」、既定に「既定」を付ける。 */
export function optionLines(options: readonly PlacementOption[], chosen: OptionId | undefined): string[] {
  const now = pickOption(options, chosen).id;
  return options.map((o) => `${o.label}${o.isDefault ? '（既定）' : ''}${o.id === now ? '（選択中）' : ''}: ${o.line}`);
}

/** 別の版の候補（取ってくる一覧に在るもの）。 */
export interface PlacementCandidate {
  /** 取ってくるときの id。 */
  id: string;
  /** 同じモデルかを見る名前（配布元）。 */
  family: string;
  quant: string;
  model: PlacementModel;
}

export interface PlacementAlternative {
  id: string;
  /** 合図。同じモデルの小さい量子化か、別の小さいモデルか。 */
  kind: 'smaller-quant' | 'smaller-model';
  quant: string;
  fileBytes: number;
  downloaded: boolean;
  plan: PlacementPlan;
  line: string;
}

const FIT_RANK: Record<Fit, number> = { no: 0, ssd: 1, slow: 2, comfortable: 3 };

/**
 * 今の版より具合の良い、別の版。**候補に在るものだけ**を返す（無いものは出さない）。
 *
 *   1. 同じモデルの、1 つ小さい量子化（具合が上がるもののうち、いちばん大きいもの）
 *   2. それが無く、今の版が入らないときは、動くもののうち、いちばん大きい別のモデル
 * 今の版が快適なら、何も返さない。
 */
export function placementAlternatives(
  current: { family?: string; quant?: string; fileBytes: number; plan: PlacementPlan },
  candidates: readonly PlacementCandidate[], machine: PlacementMachine, want: PlacementWant = {}, tune?: PlanTune,
): PlacementAlternative[] {
  if (current.plan.fit === 'comfortable') return [];
  const smaller = candidates
    .filter((c) => c.model.fileBytes < current.fileBytes)
    .map((c) => { const p = planPlacement(c.model, machine, want); return { c, plan: tune ? tune(p, c.model) : p }; })
    .filter((x) => x.plan.possible && FIT_RANK[x.plan.fit] > FIT_RANK[current.plan.fit])
    .sort((a, b) => b.c.model.fileBytes - a.c.model.fileBytes);
  const make = (x: { c: PlacementCandidate; plan: PlacementPlan }, kind: PlacementAlternative['kind']): PlacementAlternative => {
    const where = x.plan.gpuLayers >= x.plan.totalLayers ? '全部 GPU に載ります'
      : x.plan.ssdBytes === 0 ? '全部メモリに入ります' : '動きます';
    const head = kind === 'smaller-quant'
      ? `1 つ小さい量子化（${x.c.quant}・${gb(x.c.model.fileBytes)}）なら、${where}`
      : `小さいモデル（${x.c.id}・${gb(x.c.model.fileBytes)}）なら、${where}`;
    const bad = kind === 'smaller-quant' ? '量子化が粗い分、答えの質が落ちることがあります' : '別のモデルなので、答えの質が変わります';
    return {
      id: x.c.id, kind, quant: x.c.quant, fileBytes: x.c.model.fileBytes, downloaded: Boolean(x.c.model.downloaded), plan: x.plan,
      line: `${head}。${speedText(x.plan)}・${memoryText(x.plan)}。短所: ${bad}`,
    };
  };
  const quant = current.family
    ? smaller.find((x) => x.c.family === current.family && x.c.quant !== current.quant)
    : undefined;
  if (quant) return [make(quant, 'smaller-quant')];
  if (current.plan.possible) return [];
  const other = smaller.find((x) => x.c.family !== current.family);
  return other ? [make(other, 'smaller-model')] : [];
}
