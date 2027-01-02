/**
 * 画面を出すための入れ物。
 *
 * 外に公開するものではない。手元の一台のためだけに立てる。
 * だから待つのは 127.0.0.1 だけで、認証も暗号化も入れない。
 * 入れないのではなく、**外に出さないから要らない**。
 *
 * 枠組み（React など）も持ち込まない。
 * この場所は「何年も動き続ける」ことを目的にしているので、
 * 数年で作法が変わるものに画面を預けたくない。
 * 素の HTML と ES モジュールなら、組み立ての手順すら要らない。
 */
import { ABILITY_DEFAULT, ABILITY_IDS, ABILITY_LABEL, abilityOn, isAbilityId } from '../core/abilities.ts';
import { fetchLiveWithRetry, innerCandidates, isNetworkModel, type CodingAnswer, type EscalateAnswer } from '../core/network-provider.ts';
import { markSuits, namedSlowNote, pickLargeModel, suitsHere } from '../runtime/large-model.ts';
import { codingFitness } from '../runtime/coding-fitness.ts';
import { codingLine, codingMode, pickCodingModel, type CodingPick } from '../runtime/coding-model.ts';
import { how } from '../cli/how.ts';
import { placeKey } from '../memory/memory.ts';
import { proposalHere, actionRequest } from '../agent/proposals.ts';
import { listDir, resolveInside } from './files.ts';
import { describeNet, withoutPlaces } from '../runtime/net-why.ts';
import { UnfinishedWork, type Unfinished, resumePrompt, whyText, MAX_OPEN } from '../core/unfinished.ts';
import { githubLaunch } from '../core/github-mcp.ts';
import { CATALOG, BUILTIN, findEntry, specFrom, needsNpx } from '../mcp/catalog.ts';
import { connectService, disconnectService, probeService, connectHint, connectedTest, type ConnectTest } from '../core/mcp-connect.ts';
import { isStarting } from '../core/mcp-setup.ts';
import { stat } from 'node:fs/promises';
import { Goals, progressOf, isSettled, type Goal } from '../core/goals.ts';
import { StrideBook, strideText } from '../agent/stride.ts';
import { decompose, stepPrompt } from '../agent/decompose.ts';
import { Conversations, ID_SHAPE } from '../core/conversations.ts';
import { loadJournals, type Journals } from '../core/journals.ts';
import { UndoStore, UndoStale, UndoConflict, restoreWarnings } from '../core/undo.ts';
import { unifiedDiff, diffStat } from '../agent/diff.ts';
import { revertLines, type RevertPick } from '../agent/hunks.ts';
import { buildCompletionInput, cleanCompletion } from '../core/completion.ts';
import { writeEnvValue } from '../core/env.ts';
import { canRun } from '../core/which.ts';
import { saveAbility, saveCoding, saveEscalate, saveExtensionEnabled, saveLocation, saveBlocksDirection, saveMcpServer, saveWorkRoot, savedWorkRoot } from './settings.ts';
import { extensionById, extensionDataDir, extensionEnabled, extensionForPath, listExtensions, offPanelKinds } from '../extensions/registry.ts';
import { IdeaService, IdeasError } from '../extensions/ideas/service.ts';
import { autoThemes } from '../extensions/ideas/themes.ts';
import { FeedError, FeedStore } from '../extensions/ideas/feeds.ts';
import { POLISH_SYSTEM, parsePolish, polishPrompt } from '../extensions/ideas/polish.ts';
import { DEFAULT_LOCATION, WeatherSource } from '../core/knowledge-source.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, writeFile, mkdir, realpath, rename, rm, chmod } from 'node:fs/promises';
import { protectedHit, isGitPattern } from '../core/harness-setup.ts';
import { readJournal, writeWhole, type JournalRead } from '../core/journal-file.ts';
import { createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { revealCommand } from '../core/opener.ts';
import { join, dirname, basename, extname, normalize, resolve as resolvePath, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir } from '../core/autopilot-setup.ts';
import { AckStore, ACK_TEXT, isAckId } from '../core/acks.ts';
import { contentOf, readPrior, isAbsent } from '../harness/put-back.ts';
import { aasHome, binDir, modelsDir, modelPath, isPortable, productRoot, installRoot, defaultWorkRoot } from '../core/home.ts';
import { currentVersion, describeVersion } from '../core/version.ts';
import { LogFile } from '../core/logfile.ts';
import { checkUpdate, applyUpdate } from '../core/update.ts';
import { findInstalled } from '../runtime/llama-install.ts';
import { findNewerOllama, findNewerGguf } from '../runtime/model-updates.ts';
import { AVAILABLE_MODELS, catalogMatch, catalogVersions, lookupCatalog, lookupVariant, STARTER_ID } from '../runtime/model-catalog.ts';
import {
  describePlacement, isOptionId, pickOption, placementAlternatives, placementDetail, placementOptions, planPlacement, reportedRam,
  type OptionId, type PlacementAlternative, type PlacementCandidate, type PlacementMachine, type PlacementOption, type PlacementPlan, type PlanTune,
} from '../runtime/placement.ts';
import { applyHistory, readHistory } from '../runtime/placement-history.ts';
import { chosenOption, setChoice } from '../runtime/placement-choice.ts';
import { detectPlacementMachine, placementModelOf, planHere, refusalText } from '../runtime/placement-machine.ts';
import { installModel, describeFetch, type FetchStatus } from '../runtime/model-install.ts';
import { buildRuntime } from '../core/runtime-setup.ts';
import { MachineCache } from '../runtime/machine.ts';
import { usesGguf, type LocalRuntime } from '../runtime/local-runtime.ts';
import { realSafeResolve, safeResolve, isSymlink, outsideRel } from '../agent/tools/paths.ts';
import { searchText, OPAQUE_LINE, toLf, matchLineEndings } from '../agent/tools/fs.ts';
import { pullModel } from '../runtime/ollama-pull.ts';
import { repairLayout, preset, PRESETS, PANEL_KINDS, type Layout, DEFAULT_LAYOUT_ID } from './layout.ts';
import { repairTheme, baseTheme, THEMES, TOKENS, toCssVars, type Theme } from './theme.ts';
import { collectState } from './state.ts';
import { editorHere, describeEditorHere, type EditorHere } from './editor-here.ts';
import { Attachments, MAX_BYTES } from './attachments.ts';
import type { McpServerSpec } from '../mcp/client.ts';
import { expandMentions, mentionBudget } from '../agent/mention.ts';
import { expandCommand, listCommands } from '../agent/commands.ts';
import { buildReport } from '../cli/report.ts';
import { saveReport } from '../cli/report-file.ts';
import { PreviewServer } from './preview.ts';
import { configPath, wireInProc, type AasConfig } from '../config.ts';
import { TaskRunner } from './tasks.ts';
import { describeServers, deliverableCount } from '../mcp/tools.ts';
import { listenOrExplain } from '../core/listen.ts';
import { crossSiteReason } from './origin.ts';
import { PhoneAccess, isLoopback, isPrivateAddress, canListenOn, lanAddresses, openWithoutToken, PHONE_ROUTES, cookieFor } from './phone.ts';
import { Requests, isRequestId } from './requests.ts';
import { qrSvg } from './qr.ts';
import {
  RUNTIME_KINDS, KIND_LABELS, isRuntimeKind, readSavedRuntime, saveRuntime,
  inspectModelsDir, ensureDefaultModelsDir, savedModelsDir, unquotePath, readSavedMcpServers,
} from './settings.ts';
import {
  listGguf, chooseModel, looksLikeGguf, freePortFrom, INPROC_PORT, headsUp, CHOICE_WHY,
  type Backend,
} from '../runtime/inproc.ts';
import { totalmem } from 'node:os';
import { Session } from '../core/session.ts';
import { Conversation } from '../core/conversation.ts';
import type { ApprovalRequest, ApprovalAnswer } from '../agent/tools/types.ts';
import { ForgetShelf, forgetAndSave, restoreAndSave } from '../memory/forget-shelf.ts';
import type { ProviderImage } from '../providers/contract.ts';
import { steadyNow } from '../core/clock.ts';

/** 送るものを組み立てた結果。画像は、画像を読めるモデルのときだけ入る。 */
interface Composed { text: string; images: ProviderImage[] }

/**
 * 画面から回せる点検。
 *
 * 立ち上げたあとは cmd の窓が塞がるので、そこでしか見られないものがあった。
 * **窓は入口であって、道具ではない。**道具は画面側に置く。
 *
 * ここに書いた名前だけを受け取る。package.json の scripts をそのまま
 * 実行できる作りにすると、書き換えた者が何でも走らせられる口になる。
 */
const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), 'web');
const LAYOUT_PATH = () => join(stateDir(), 'layout.json');
// 配置と見た目は分けて持つ。「配置はそのままで色だけ変えたい」が一番多いから。
const THEME_PATH = () => join(stateDir(), 'theme.json');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * 立ち上げ直したいときの終了コード。
 *
 * 画面から「立ち上げ直す」を押したら、この番号で終わる。start.cmd は
 * この番号を見たら、もう一度同じものを起こす。番号は他の失敗と
 * ぶつからないものにしてある（75 = 一時的な失敗、の慣例）。
 */
export const RESTART_EXIT = 75;

/** 一つの画面に溜めてよい未送信の量。超えたら、その相手は読んでいない。 */
export /** 繋ぎ直した画面に渡し直すために溜める出来事の数。 */
const RECENT_EVENTS = 500;
const MAX_CLIENT_BACKLOG = 4 * 1024 * 1024;

/**
 * 本体が持っておく記録の行数。画面は開いたときにここから取り直す。
 *
 * 行を画面の DOM にしか持っていなかったので、配置を変える・パネルを出し入れする・
 * 設定を閉じる（描き直す）たびに全部消えた。既定の配置にログのパネルは無いので、
 * 後から開いても空だった（実機でそうなった）。ファイル（ui.log）には在るが、
 * 画面はそこを読まない。**本体が最近の分を持ち、画面はそれを取り直す。**
 */
export const RECENT_LOGS = 500;
/** 覚えておく「変更したファイル」の数。画面が作り直されたときに配る分。 */
export const KEPT_CHANGES = 200;

/**
 * 手で書くのを断った。呼ぶ側は `status` で返す（ここまで 500 で「落ちた」ように見えていた）。
 * `extra` は返事に添える（読み直した今の中身など）。
 */
class HandWriteRefused extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(message: string, status: number, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export interface UiServerOptions {
  /** 立ち上げ直しを頼まれたとき。止めて、RESTART_EXIT で終わる側が持つ。 */
  onRestart?: () => void;
  /**
   * 終わりを頼まれたとき（画面の「終了」）。ウィンドウを閉じても裏で動き続ける作りなので、
   * 止める道を画面に置く。止めて終わる側が持つ。
   */
  onQuit?: () => void;
  /** 入口（start.cmd）が起こし直してくれるか。画面の案内が変わる。 */
  relaunches?: boolean;
  /**
   * 設定が読めなかった理由。**画面にも出す。**
   *
   * 読めなければ既定で開く作りにしてあるが、理由は端末にしか出していなかった。
   * `start.cmd` から起こすとその端末は隠れる（閉じていることもある）ので、
   * 開いた人は**既定で動いていることに気づけない**。直すのは画面の「設定」から。
   */
  configProblem?: string;
  /** モデルを読むライブラリの差し替え。試験で使う。 */
  inprocLoad?: () => Promise<unknown>;
  /**
   * モデルを取ってくるときの通信の差し替え。試験で使う。
   *
   * **画面から押して、落ちて、置かれて、使えるところまで**を通すのに要る。
   * ここまで installModel 単体しか確かめておらず、**画面から押す道は
   * 誰も通していなかった。**
   */
  modelFetch?: typeof fetch;
  /** 困ったときの報告の中身を作る係のモック。試験で使う（本物は doctor を回して分単位）。 */
  buildReport?: () => Promise<string>;
  /** OS でファイルやフォルダを見せる係。試験でモックにできる（本物は explorer / open / xdg-open）。 */
  opener?: (command: string, args: string[]) => Promise<void>;
  /**
   * 手で書くとき、作業場の錠を取った直後に呼ぶ。試験で使う（読んでから書くまでの間に、
   * 別の所がファイルを書き換える形を作るため。本物では割り込みの隙間が短く、確実には作れない）。
   */
  afterHandLock?: () => Promise<void>;
  /**
   * 更新を見る・取り込む場所（製品が入っている場所）。既定は `installRoot()`。試験で渡す（渡さないと、試験を走らせている
   * リポジトリそのものに git fetch がかかり、ネットワークの有無で振る舞いが変わる）。
   */
  updateRoot?: string;
  config: AasConfig;
  port?: number;
  host?: string;
  /**
   * スマホから使うときに開ける LAN の住所（docs/PHONE.md）。既定はこの PC の私用の範囲の住所（`AAS_PHONE_ADDRESS` で名指しもできる）。
   * 試験では 127.0.0.1 を渡す（ネットワークの形に頼らないため）。私用の範囲と自分の機械の中のほかは開けない。
   */
  phoneAddresses?: string[];
  /** LAN の口の番号。既定は画面の口と同じ番号。試験では 0（空いているもの）。 */
  phonePort?: number;
}

/** 画面へ流す出来事。CLI 側から呼んで、動いているものを見せる。 */
export type UiEvent =
  /** 記録の一行。seq は本体が振る（過去分の取り直しと、届いた分を重ねないため）。 */
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string; seq?: number; at?: string }
  /** 回している間の進み（何トークン目か）。本文が出ない間も届く。画面の「動いています」の横に出す。`input` は入力の長さ（分かるときだけ）。 */
  | { type: 'progress'; tokens: number; input?: number }
  | { type: 'report'; state: 'running' | 'done' | 'failed' }
  | { type: 'plan'; items: unknown[] }
  | { type: 'stateChanged' }
  | { type: 'themeChanged' }
  /** 対話の出来事。そのまま画面へ流す。 */
  | { type: 'session'; event: unknown; conversationId?: string; seq?: number }
  /** 承認待ち。答えが来るまで作業は止まっている。 */
  | { type: 'approval'; id: string; request: ApprovalRequest }
  | { type: 'approvalDone'; id: string; approved: boolean }
  | { type: 'busy'; busy: boolean; conversationId?: string }
  /** 順番待ちの数。0 なら空。 */
  | { type: 'queue'; waiting: number }
  /** 会話の一覧が変わった。画面は取り直す。 */
  | { type: 'conversations' }
  /** スマホから出した頼みの記録が動いた。スマホの画面は取り直す（docs/PHONE.md の「頼み」）。 */
  | { type: 'requests' }
  /** やり残しの控えが動いた。画面に取り直させる。 */
  | { type: 'unfinished' }
  /** 戻り先が増えた・減った。画面の一覧を取り直させる。 */
  | { type: 'undo' }
  /** 暇なときの考えごと。送りは止めないが、動いていることは見せる。 */
  | { type: 'musing'; on: boolean }
  /** 分解して並列に働かせているときの出来事。 */
  | { type: 'planEvent'; event: unknown }
  /** 暇なときに考えたこと。放っておいても動いていることが見える。 */
  | { type: 'thinkEvent'; event: unknown }
  /** 点検の出来事。cmd の窓でしか見られなかったものを、画面へ出す。 */
  | { type: 'task'; name: string; text: string }
  | { type: 'taskDone'; name: string; code: number }
  /** AI が「ここを見てください」と言った。画面はエディタで開く（`show_file`）。 */
  | { type: 'show'; path: string; line?: number }
  /**
   * AI が「選んでいる所をこう書き換えて」と言った（`replace_selection`）。
   * 画面は欄の中だけ入れ替える。**保存はしない。**`text` は選んでいた字で、
   * そこがまだ在るかを画面で見てから入れ替える。
   */
  | { type: 'patch'; path: string; from: number; to: number; text: string; replacement: string }
  /** 裏で動いているものの、いまの状態（流れではなく、状態そのもの）。 */
  | { type: 'jobs'; jobs: Job[] };

/**
 * 裏で動いているもの一つ。**最新の状態だけ。**
 *
 * 取得の進み具合は 1.5 秒ごとに記録へ流れていて、記録が埋まって読めなかった（実機）。
 * 仕事ごとに一つの状態を持ち、変わったときに全部を流す。画面は並べるだけ。
 */
export interface Job {
  kind: 'fetch' | 'load' | 'task' | 'report' | 'resume';
  id: string;
  title: string;
  state: 'running' | 'done' | 'failed';
  /** 最新の一言。 */
  detail: string;
  /** 始めた時刻（ISO）。経った秒は画面が数える。 */
  startedAt?: string;
  progress?: { pct: number };
}


/** 段・続きを進めた結果。走らせた（started）・走らせずに済ませた（取り消された・止めた・閉じた・読めない。settled） */
type StepOutcome = 'started' | 'settled';

/**
 * 画面と確かめ（check-work）が読む「本体が動いているか」。
 *
 * 本体（Session）がまだ無い間も、支度（モデルの読み込み・本体の組み立て）をしていれば動いている。ここは本体がある
 * ときだけ見ていたので、作業場を変えた直後（本体を畳んだ直後）に送った依頼が、モデルを読んでいる 1 分のあいだ
 * 「空いている」と返していた。Windows の check-work で、最初の質問を送って 5 秒で空の答えを読み、落ちた（答えは 1 分後に出ていた）。
 */
export function screenBusy(session: { busy: boolean } | undefined, thinking: boolean, prep: number): boolean {
  return Boolean(session?.busy) || thinking || prep > 0;
}

export class UiServer {
  readonly #opts: UiServerOptions;
  readonly #clients = new Set<ServerResponse>();
  /**
   * 直近の出来事。番号（`id:`）を付けて溜め、繋いだ画面に、抜けた分を渡し直す
   * （流れを開く前・繋ぎ直す間の出来事を取りこぼしていた。承認の問い合わせが見えないまま 10 分後に断られた）。
   */
  #eventSeq = 0;
  readonly #recent: Array<{ id: number; line: string }> = [];
  /** 最近の記録。画面が開き直したときに取り直す分。`RECENT_LOGS` 行まで。 */
  readonly #recentLogs: Array<{ seq: number; level: 'info' | 'warn' | 'error'; text: string; at: string }> = [];
  /**
   * 書き換えたファイルの差分。**画面が作り直されたときに取り直す分。**
   *
   * 「変更したファイル」のパネルは、差分を DOM とパネルの中の Map にしか持っていなかった。
   * パネルを一枚出し入れするだけで `render()` が全部を作り直すので、中身が消え、
   * そのうえ「まだ何も書き換えていません。」と**事実と違うこと**を出す。
   * 塊ごと・行ごとに戻す道はこのパネルから入るので、直したものに辿り着けなくなる。
   * 記録のパネルと同じく、本体が持って `/api/changes` で配る。
   */
  readonly #changes = new Map<string, { path: string; diff: string; added: number; removed: number; created: boolean }>();
  #logSeq = 0;
  /** 画面で忘れた覚え。押し間違えを「戻す」ためにしばらく取っておく（`src/memory/forget-shelf.ts`）。 */
  readonly #forgotten = new ForgetShelf();
  /** 立ち上げた時刻（機械の時計）と、そのときの単調な時計。やめたやり残しのうち、立ち上げたあとの分を「戻す」に並べる（`#sinceBoot`） */
  readonly #bootAt = Date.now();
  readonly #bootSteady = steadyNow();
  /**
   * 立ち上げた時刻を、今の機械の時計で言い直す。動いている間に機械の時計が戻ると、そのあとでやめた分の時刻が、立ち上げたときの時刻より前になり、
   * 「戻す」に並ばなかった。今から、立ち上げてからの長さ（単調な時計）を引いた時刻と、立ち上げたときの時刻の、早い方を返す
   * （時計が進んだときは、進む前にやめた分を落とさないよう、立ち上げたときの時刻のまま）
   */
  #sinceBoot(): number {
    return Math.min(this.#bootAt, Date.now() - (steadyNow() - this.#bootSteady));
  }
  #server?: ReturnType<typeof createServer>;
  /** スマホから使うときのパスフレーズとトークン（docs/PHONE.md）。立ち上げで読む。 */
  #phone?: PhoneAccess;
  /** LAN に開けた口。閉じているときは空。 */
  #phoneServers: Array<ReturnType<typeof createServer>> = [];
  /** LAN に開けた住所と番号（スマホに見せる URL を組むため）。 */
  #phoneWhere: Array<{ host: string; port: number }> = [];
  #phoneProblem = '';
  /** スマホから出した頼みの記録（docs/PHONE.md の「頼み」）。立ち上げで読む。 */
  #requests?: Requests;
  /** 点検を回す係。状態（走っている子）はそちらが持つ。 */
  /** 記録をファイルにも残す。困ったときの報告に、ここから直近を入れる。 */
  readonly #logFile = new LogFile(join(stateDir(), 'logs', 'ui.log'));
  readonly #tasks = new TaskRunner({
    root: join(dirname(WEB_DIR), '..', '..'),
    reportsDir: join(stateDir(), 'reports'),
    onEvent: (e) => {
      this.broadcast(e.text !== undefined
        ? { type: 'task', name: e.name, text: e.text }
        : { type: 'taskDone', name: e.name, code: e.code ?? 1 });
      if (e.text === undefined) this.#jobsChanged();
    },
  });
  #url = '';
  #session?: Session;
  /**
   * 順番待ち。動いている間に書かれたものを、ここに積む。
   *
   * 断って書き直させない。利用者は「終わったらこれをやって」と
   * 思って書いているので、預かって順に流すのが素直。
   */
  readonly #queue: Array<{ text: string; attached: string[]; conversationId: string; editor?: EditorHere; failures?: number }> = [];
  /**
   * いま動いている依頼で、画面が選んでいる所。
   *
   * `replace_selection` はここを見て書き換える先を決める。**範囲は利用者が
   * 選んだ所**で、モデルには文だけを出させる（範囲まで決めさせると、
   * 選んでいない所を書き換えられる）。依頼が終わったら捨てる。
   */
  #editorNow: EditorHere | undefined;
  /**
   * 最後に答えたモデル。
   *
   * **横の一覧の足元が「ollama · —」のままだった。**答えの札には
   * `local:local-model` と出ているのに、いま動かしているものを出す所が
   * 空のままで、壊れているように見える（撮って見つけた）。設定で固定して
   * いなければ名前は答えてみるまで決まらないので、答えたものを覚えておく。
   */
  #lastAnswered = '';
  /**
   * 残してある会話。**窓を閉じても消えないように。**
   * ここまでメモリの中だけだったので、立ち上げ直すと無かったことになっていた。
   */
  readonly #conversations = new Conversations(join(stateDir(), 'conversations'));
  /**
   * やり残し。**ファイルに残す。**窓を閉じても、機械を落としても残る。
   * 記憶の中だけだと、いちばん続きが要るとき（長い作業の途中で落ちた）に
   * きれいに消える。
   */
  readonly #unfinished = new UnfinishedWork(join(stateDir(), 'unfinished.jsonl'));
  /** 段取り。落ちた依頼を、歩ける大きさに割って一段ずつ進む。 */
  readonly #goals = new Goals(join(stateDir(), 'goals.jsonl'));
  /** そのモデルが実際にこなせた歩幅。**言い訳ではなく、通った跡で測る。** */
  readonly #stride = new StrideBook(join(stateDir(), 'stride.json'));
  /** いま進めている段。終わったときに結果を書き戻すために持つ。 */
  #step?: { goalId: string; stepId: string; model: string };
  /**
   * 通った段の次（`#recordUnfinished` が決め、その回の `#drive` が後始末を終えてから始める）。
   * 時計（100ms 後）で始めていたので、前の回の後始末（会話の書き込み）が遅い機械では次の段が前の回の終わりと重なり、
   * 前の回の片づけが次の段の `#step` を消して、次の段の終わりを依頼全体の終わりと読み、残りの段ごとやり残しを閉じていた（Windows の CI）
   */
  #nextStep?: { session: Session; item: Unfinished };
  /** `#nextStep` を取り出して空にする（`#drive` の頭で空にした型の絞り込みを、後始末の所へ持ち込まないため）。 */
  #takeNextStep(): { session: Session; item: Unfinished } | undefined {
    const next = this.#nextStep;
    this.#nextStep = undefined;
    return next;
  }
  /** いま続きとして流しているやり残し。片づいたら外すために持つ。 */
  #resuming?: string;
  /** いま支度している・流している続き（`#resuming`）が、どのスマホの頼みの回から出たやり残しか（`#continuingRequest`）。 */
  #resumingFor: { item: string; request: string } | undefined;
  /**
   * スマホの頼みの「止める」「やり直す」で、続きをやめた頼み（頼みの名前）。続きを始める直前（`#resumeHeld`・`#driveStep` の
   * `#withdrawnResume`）に、await を挟まずに見て始めない。やり残しを取り消す書き込み（`#dropResumes`）は await を挟むので、
   * それだけを当てにしていたときは、その間に見回りが続きを始め、やり直しと 2 本で走っていた。
   * PC の画面の「戻す」でそのやり残しを戻したら外す。
   */
  readonly #withdrawn = new Set<string>();
  /** いま話している会話。最初の依頼のときに決まる。 */
  /** 画面が見ている会話。動いている会話とは別に持つ。 */
  #conversationId?: string;
  /**
   * いま本体（session）の履歴に載っている会話。
   *
   * 見ている会話と、動いている会話を分けた。前は一つの id しか無く、動いて
   * いる間は別の会話へ切り替えられなかった（「終わってから」と断っていた）。
   * 手が一つしか無いのは、使う側からすると有り得ない。
   * 履歴の載せ替えは、手が空いているときにだけやる。
   */
  #loadedId?: string;
  /** いま動いている会話。動いていなければ undefined。 */
  #runningId?: string;
  /**
   * 動いている一言の、ここまで。
   *
   * 動いている間に別の会話を見て戻ってくると、途中までの答えが**無かった**。
   * 出来事は見ている会話のものしか描かないので、離れていた間の分が消える。
   * 終わるまで「hi」だけが並び、終わった瞬間に答えが出る。
   * 戻ったとき（と、開き直したとき）にここを写す。`seq` は写した分と、
   * その後に流れてくる分を二度描かないための番号。
   */
  #inFlight?: { conversationId: string | undefined; asked: string; text: string; seq: number };
  /** どこまで残したか。ここから先を足す。 */
  #saved = 0;
  /**
   * 横で走っている会話（本体に載っている会話とは別に、並べて走らせているもの）。
   *
   * 前は、動いている間の別の会話への送りを順番待ちに積んでいた。モデルの口は会話ごとに並列なのに、
   * 手が一つしか無いように見える。別の会話への送りは、その会話専用の `Conversation` で並べて走らせる
   * （DECISIONS 09-26 の 2d）。作業場へ書くところは作業場の錠で一つずつになる。
   */
  /** `stopAsked` は、走り出す前（会話の記録を読み、送る文を組んでいる間）に止められたこと。走り出す所で見て、送らずに止める。 */
  readonly #side = new Map<string, { conv: Conversation; saved: number; inFlight: { asked: string; text: string; seq: number }; stopAsked?: boolean }>();

  /**
   * 続きから読むときに、後ろから読む量。
   *
   * 半年ひとつの会話を続けると 16MB になる。丸ごと読むと 137ms かかり、
   * 10,800 通を抱えたまま動くことになるが、**窓に入るのは数十通**。
   * 残りは読んでも刈られて捨てられる。窓がいちばん広い形（32k）でも
   * 2MB あれば足りる。
   */
  static readonly RESTORE_TAIL = 2 * 1024 * 1024;
  /** 止めるとき、止めた依頼のやり残しを書き終えるのを待つ上限（ミリ秒）。書き込みが詰まっても、止めるのは止める。 */
  static readonly STOP_RECORD_WAIT_MS = 10_000;
  /** 本体で走っている依頼の、やり残しを書き終えるまでの約束（`#drive` が足して、書き終えたら外す）。 */
  readonly #recording = new Set<Promise<void>>();
  /** 順番待ちの依頼を、始められないまま何回まで戻すか。超えたら外して送り直しを頼む（見回りのたびに同じ失敗を言い続けない）。 */
  static readonly QUEUE_TRIES = 3;
  #idleTimer?: ReturnType<typeof setInterval>;
  #thinking = false;
  /**
   * 受け付けてから走り出すまでの間。
   *
   * `session.busy` を見てから実際に走り出すまでに、モデルの読み込みで
   * 数十秒空くことがある。その間はまだ busy ではないので、二つ目の
   * 依頼が**同じ関門を通り抜ける**。押しても何も起きないように見えて、
   * 実は二つ走っている。見てから走り出すまでを、ここで塞ぐ。
   */
  /**
   * 本体の手を、会話の外のこと（読み込み・組み直し・採用の書き込み）で塞いでいる数。真偽値で持っていたので、
   * ある道の `finally` が、ほかの道の立てた「塞いでいる」まで倒し、同時に来た送りが同じ本体を取り合っていた
   * （負けた側は「いま別の作業をしています」で消え、勝った側も別の会話の履歴で走ることがあった）。数で持ち、各道は自分の分だけ戻す。
   */
  #prep = 0;
  get #preparing(): boolean { return this.#prep > 0; }
  /**
   * 止めたあとは、裏で動いていたものがセッションを作り直さない。
   *
   * 読み込みの最中に止めると、読み終えた側が `session()` から新しい
   * セッション（inproc の口）を立てて、止めたはずのプロセスが生き続けた
   * （テストの走りが終わらないことで見つけた）。
   */
  #stopped = false;
  /**
   * 畳んでいる最中の本体の close（記憶・自律の保存を含む）。
   *
   * 畳むときは `#session` を先に空けてから close を待つので、その間に `session()` が新しい本体を組むと、
   * 新しい本体が記憶を読んだ後で古い本体の保存が上書きしていた（古い本体の最後の変更や、新しい本体で忘れたものが戻る）。
   * 新しい本体は、これが終わってから組む。
   */
  readonly #closing = new Set<Promise<unknown>>();

  /**
   * 起動したときに始めた読み込み。
   *
   * 送るときに読み始めると、最初の送信で数分待つ（CPU で本物を読むと
   * それだけかかる）。**起動したら裏で読んでおく。**その間も画面は使える。
   * 送りが来たらこれを待ってから答える。二重には読まない。
   */
  #preloading?: Promise<void>;
  /** いま読んでいるモデル。画面が後から繋いでも「読んでいる」と出せるように持つ。`began` は始めた時刻、`since` は経過を数える始まり（単調な時計）。 */
  #loading?: { ref: string; began: number; since: number };

  /**
   * 裏でモデルを読んでおく（常時ロード）。
   *
   * `runtime.warm.enabled: false` なら読まない。この中で読む道（inproc）と、
   * llama.cpp の道（llamacpp）が対象。Ollama は自前でモデルを保持するので触らない。
   * 読めなかった理由は流れに出し、送ったときにもう一度、会話に出る。
   */
  async preload(): Promise<void> {
    if (this.#opts.config.runtime?.warm?.enabled === false) return;
    const kind = this.#opts.config.runtime?.kind ?? 'inproc';
    if (kind !== 'inproc' && kind !== 'llamacpp') return;
    if (this.#preloading) return this.#preloading;
    const run = (kind === 'llamacpp' ? this.#warmLlamacpp() : this.#readyToThink(true))
      .then((notReady) => {
        if (notReady && notReady !== NOT_LOADED_YET) {
          this.broadcast({ type: 'log', level: 'warn', text: `先に読んでおけませんでした: ${notReady.split('\n')[0]}` });
          return this.#fetchIfNothing();
        }
      })
      .catch((e: unknown) => {
        this.broadcast({ type: 'log', level: 'warn', text: `先に読んでおけませんでした: ${e instanceof Error ? e.message : String(e)}` });
      })
      .finally(() => { this.#preloading = undefined; });
    this.#preloading = run;
    return run;
  }

  /**
   * llama.cpp の道も、起動の裏で読んでおく。
   *
   * ここが inproc だけだったので、llama-server の読み込み（実測 40〜161 秒、
   * 機械の混み具合で変わる）は起動時ではなく、最初の送信の待ちの中に入っていた。読む相手は、送ったときに
   * 読むものと同じ選び方（`#modelToRead`）にし、読むこと自体は `ensureLoaded` に
   * 任せる。読み終えた llama-server はランタイムが保持するので、送りが来ても
   * 二重には読まず、読み込みの待ちは消える。
   */
  async #warmLlamacpp(): Promise<string | undefined> {
    const runtime = await this.#localRuntime();
    if (runtime.loaded().length > 0) return undefined;
    const models = await runtime.list();
    /*
     * **GGUF が1つも無いときは、黙って終わらない。**
     *
     * ここは `ref` が決まらなければそのまま戻っていた。inproc の道は
     * `#readyToThink` が「GGUF がありません」の理由を返し、`preload` が
     * 流れに出すので、起動した時点で分かる。llama.cpp の道だけ黙って
     * 終わるので、**最初の送信の 503 で初めて分かる**非対称があった。
     * 理由の組み立ては `#readyToThink` の末尾（保存した設定との食い違い
     * まで見る）に寄せ、同じ文を返す。
     */
    if (models.length === 0) return this.#readyToThink(false);
    const ref = await this.#modelToRead(models);
    if (!ref) return undefined;
    this.#loading = { ref, began: Date.now(), since: steadyNow() };
    this.#jobsChanged();
    try {
      await runtime.ensureLoaded(ref);
    } finally {
      this.#loading = undefined;
      this.#jobsChanged();
    }
    return undefined;
  }
  /** モデルの土台。要るときに一度だけ組み立てる。 */
  #runtime?: LocalRuntime;
  /** 承認待ちの返事先。画面が答えるまで、ここで待っている。 */
  /**
   * 待っている承認。**答える手だけでなく、訊いている内容も持つ。**
   *
   * ここは答える手（resolve）だけを持っていた。押す札は画面の DOM にしか
   * 無いので、**パネルを一枚出し入れするだけで押す口が消える**
   * （`render()` が全部作り直す）。本体はここに残ったまま 10 分待ち、
   * その間どの依頼も進まない。取り直せるように、内容もここに置く。
   */
  readonly #pending = new Map<string, { finish: (ok: ApprovalAnswer) => void; request: ApprovalRequest }>();
  /**
   * 裏で動いている問い合わせ（やり残しの続きで依頼を段に割る等）を止める口。■（`/api/abort`）で全部止める。
   * 誰も止めない signal を渡していたので、■を押しても割り終わるまでモデルの口を塞ぎ続けた。
   */
  readonly #background = new Set<AbortController>();

  /** 裏の問い合わせを、■で止められる形で走らせる。`stopped` は ■ で止めたか（止めた結果の空を「割れなかった」と読まないため）。 */
  async #stoppable<T>(run: (signal: AbortSignal) => Promise<T>): Promise<{ value: T; stopped: boolean }> {
    const ac = new AbortController();
    this.#background.add(ac);
    try {
      const value = await run(ac.signal);
      return { value, stopped: ac.signal.aborted };
    } finally {
      this.#background.delete(ac);
    }
  }
  /** 渡されたファイルの預かり所。 */
  readonly #attachments = new Attachments();
  /** 作っているものを見せる口。操作用とは**別の口**にする。 */
  #preview?: PreviewServer;
  /** 支度中（モデルを読んでいる間）の送り先の会話。消させない */
  readonly #preparingFor = new Set<string>();
  /** プレビューを立ち上げている間の約束。立ち上げ中に来た呼び手もこれを待つ */
  #previewStarting?: Promise<unknown>;
  /** いま配っている作業場。変わったら立て直す。 */
  #previewRoot?: string;
  #seq = 0;
  /**
   * 承認の名前に付ける、起動ごとのタグ。番号は起動のたびに 1 から数え直すので、タグが無いと、立ち上げ直す前の画面に
   * 残った承認の箱（同じ番号）を押したとき、立ち上げ直した後の別の承認を通していた（見て許可した中身と、
   * 通した中身が違う）。
   */
  readonly #approvalTag = randomBytes(4).toString('hex');
  /** 計画を動かしている間。計画は会話の名前を付けずに「作業中」を流すので、繋ぎ直した画面はここを見る。 */
  #planning = false;

  constructor(opts: UiServerOptions) {
    this.#opts = opts;
  }

  get url(): string { return this.#url; }

  /**
   * 待たずに走らせるものを、受け止める。
   *
   * **`void this.#drive(...)` と書いていた。**返事を待たない代わりに、
   * そこで例外が出たときの受け手も居ない。Node は拾い手のない例外で
   * プロセスごと落とすので、**書き込みが一度失敗しただけで画面が消える。**
   * `#drive` の中の `finally`（やり残しの控え・保存）は try の外なので、
   * 保存が失敗すれば必ずここへ抜けてくる。
   *
   * 落とさず、黙らせもしない。画面に理由を出して、走り続ける。
   */
  #bg(work: Promise<unknown>, what: string): void {
    void work.catch((e: unknown) => {
      const why = e instanceof Error ? e.message : String(e);
      this.broadcast({ type: 'log', level: 'error', text: `${what}: ${why}` });
    });
  }

  /** 画面へ流す。誰も見ていなくても落ちない。 */
  /** `root` は、差分を出した本体の作業場（渡さなければ、いまの本体の作業場）。差分から戻すとき、別の作業場へ当てないために覚える。 */
  broadcast(event: UiEvent, root?: string): void {
    // スマホから出した頼みの記録を進める（送りの道の中には手を入れず、流す出来事を横から見る）
    if (event.type === 'busy' || event.type === 'session') {
      const stopNow = this.#requests?.observe(event);
      // 走り出す前に「止める」が押されていた頼み。走り出した所で止める（出来事を流し終えてから）
      if (stopNow) queueMicrotask(() => this.#stopRun(stopNow));
    }
    // 画面に流すものの一部を、ファイルにも残す（記録・会話の終わり・落ちた理由）。
    if (event.type === 'log') {
      void this.#logFile.append(`[${event.level}] ${event.text}`).catch(() => undefined);
      // 番号を振って持っておく。画面は開いたとき取り直し、届いた分は番号で重ねない。
      const seq = ++this.#logSeq;
      const kept = { seq, level: event.level, text: event.text, at: new Date().toISOString() };
      this.#recentLogs.push(kept);
      if (this.#recentLogs.length > RECENT_LOGS) this.#recentLogs.splice(0, this.#recentLogs.length - RECENT_LOGS);
      event = { ...event, seq, at: kept.at };
    } else if (event.type === 'session' || event.type === 'planEvent') {
      const ev = event.event as { type?: string };
      if (ev.type === 'diff') {
        const d = ev as unknown as { path: string; diff: string; added: number; removed: number; created?: boolean };
        // どの作業場で出た差分かを覚える（差分から戻すとき、別の作業場へ当てない）。際限なく持たない。
        // 配った時点の設定の作業場ではなく、差分を出した本体の作業場で覚える（作業場を変えても、走っている本体は前の作業場で書き続ける）
        const from = root ?? (this.#session ? resolvePath(this.#session.root) : this.#workRoot());
        this.#diffRoots.set(diffKey(d.path, d.diff), from);
        while (this.#diffRoots.size > 500) {
          const oldest = this.#diffRoots.keys().next().value;
          if (oldest === undefined) break;
          this.#diffRoots.delete(oldest);
        }
        const before = this.#changes.get(d.path);
        this.#changes.set(d.path, {
          path: d.path, diff: d.diff, added: d.added, removed: d.removed,
          created: before?.created ?? d.created === true,
        });
        // 際限なく持たない。古い方から落とす（Map は入れた順）。
        while (this.#changes.size > KEPT_CHANGES) {
          const oldest = this.#changes.keys().next().value;
          if (oldest === undefined) break;
          this.#changes.delete(oldest);
        }
      }
      if (ev.type === 'log' || ev.type === 'settled' || ev.type === 'finished') {
        void this.#logFile.append(`[session ${ev.type}] ${JSON.stringify(event.event).slice(0, 2000)}`).catch(() => undefined);
      }
    }
    const id = ++this.#eventSeq;
    const line = `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`;
    this.#recent.push({ id, line });
    if (this.#recent.length > RECENT_EVENTS) this.#recent.shift();
    for (const res of this.#clients) {
      // 読まない相手に溜め続けない。閉じたタブや固まった頁があると、
      // その分の出来事が本体の記憶に積み上がる。4MB 溜まったら切る。
      if (res.writableLength > MAX_CLIENT_BACKLOG) {
        this.#clients.delete(res);
        try { res.destroy(); } catch { /* もう切れている */ }
        continue;
      }
      try { res.write(line); } catch { this.#clients.delete(res); }
    }
  }

  /** 繋がっている画面の数。読まない相手を切ったことを検査で見るため。 */
  get clientCount(): number { return this.#clients.size; }

  async start(): Promise<string> {
    const host = this.#opts.host ?? '127.0.0.1';
    const port = this.#opts.port ?? 4174;
    const server = createServer((req, res) => this.#serve(req, res, false));
    this.#server = server;

    // 0 を渡すと空いている口を選ぶ。実際に決まった番号を使う。
    // 塞がっていたら、番号だけでなく**次の一手**まで言う。
    const actual = await listenOrExplain(server, { port, host, what: '画面' });
    this.#url = `http://${host}:${actual}/`;
    this.#phone = await PhoneAccess.load(join(stateDir(), 'phone.json'));
    this.#requests = await Requests.load(join(stateDir(), 'requests.json'), {
      onChange: () => this.broadcast({ type: 'requests' }),
      onProblem: (why) => this.broadcast({ type: 'log', level: 'warn', text: `スマホからの頼みの記録を書けませんでした（${why}）` }),
    });
    if (this.#phone.enabled) await this.#openPhone();
    await this.#pickInProcPort();
    // 前に消した会話を本当に消す。消した直後は「戻す」で戻せるよう `trash/` に移してあるだけ（`Conversations.remove`）。
    void this.#conversations.purgeTrash().then((n) => {
      if (n > 0) this.broadcast({ type: 'log', level: 'info', text: `前に消した会話を ${n} 件、本当に消しました` });
    }, () => undefined);
    // 前に渡された添付を片づける。その依頼が終われば要らない。
    // 溜めない。消したら、消した量を言う（黙って消さない）。
    const sweepAttachments = (): void => {
      void this.#attachments.sweep().then((freed) => {
        if (freed > 0) this.broadcast({ type: 'log', level: 'info', text: `前の添付を片づけました（${Math.round(freed / 1024)} KB）` });
      }).catch(() => undefined);
    };
    sweepAttachments();
    // 立ち上げのときだけでなく、一時間ごとにも片づける（立ち上げたまま使い続けると、渡した添付が溜まる一方だった）
    this.#sweepTimer = setInterval(sweepAttachments, 60 * 60 * 1000);
    this.#sweepTimer.unref();
    return this.#url;
  }

  /**
   * モデルの口を、**始める前に決める。**
   *
   * この中で読む道は 4177 で待つ。もう一つ立ち上がっていたり、前のものが
   * 残っていたりすると埋まっていて、**モデルを読むところで初めて失敗する。**
   * 押した人には「モデルが読めない」としか見えない（この機械で三度踏んだ）。
   *
   * 空いている番号をここで選び、**設定へ書き戻す。**繋ぐ側は設定から
   * 組み立てるので、書き戻さないと待つ側と繋ぐ側が別の番号を向く。
   */
  async #pickInProcPort(): Promise<void> {
    const rc = this.#opts.config.runtime;
    if (rc?.kind !== 'inproc') return;
    const preferred = rc.basePort ?? INPROC_PORT;
    const free = await freePortFrom(preferred);
    if (free === undefined || free === preferred) return;
    rc.basePort = free;
    wireInProc(this.#opts.config);
    this.broadcast({
      type: 'log', level: 'info',
      text: `モデルの口 ${preferred} が埋まっていたので、${free} で待ちます`,
    });
  }

  /**
   * 対話の本体を用意する。
   * 承認は画面へ投げて、答えが返るまで待つ。
   * 誰も見ていない画面へ投げっぱなしにならないよう、待ち時間には上限を置く。
   */
  /**
   * 溜めておくもの（提案・当番・暇の配分）。**セッションより先に持つ。**
   *
   * 画面はこれを読むためだけに `session()` を呼んでいた。呼ぶと、モデルの
   * 一覧を取り・MCP の相手を起こし・先読みを始め・記憶を読み込む。
   * **利用者は画面を開いただけで、何も頼んでいない。**
   * MCP の相手が立ち上がらなければ 1 台につき最大 20 秒、その間この
   * やりとりを受ける入口が全部止まる。
   */
  #journals?: Journals;

  async journals(): Promise<Journals> {
    // セッションが在るなら、そちらと同じものを使う（二つ持つと食い違う）。
    if (this.#session) {
      return {
        proposals: this.#session.proposals,
        idle: this.#session.idle,
        duties: this.#session.duties,
      };
    }
    this.#journals ??= await loadJournals(this.#opts.config);
    return this.#journals;
  }

  /**
   * 組んでいる途中の本体。同時に呼ばれたら、同じ約束を返す。まとめずにいたので、本体が無いところへ同時に来た呼び手の数だけ
   * Session を組み、遅れて組み終えた分が、先に走り出した依頼の載せた会話（`#loadedId`・`#saved`）を上書きしていた
   * （その依頼の行が会話に残らなかった。組んだ Session は閉じられずに残った）
   */
  #building: Promise<Session> | undefined;

  async session(): Promise<Session> {
    if (this.#session) await this.#retireIfRootMoved();
    if (this.#session) return this.#session;
    if (this.#stopped) throw new Error('止めています');
    if (this.#building) return this.#building;
    const building = this.#buildSession();
    this.#building = building;
    try {
      return await building;
    } finally {
      if (this.#building === building) this.#building = undefined;
    }
  }

  async #buildSession(): Promise<Session> {
    // 畳んでいる本体の保存を待ってから読む（先に読むと、後から来た古い保存が新しい本体の変更を上書きする）
    while (this.#closing.size > 0) await Promise.all([...this.#closing]);
    if (this.#session) return this.#session;
    if (this.#stopped) throw new Error('止めています');
    const built = await Session.create(await this.#configForSession(), {
      journals: await this.journals(),
      approve: (req, meta) => this.#ask(req, meta),
      onLog: (level, text) => this.broadcast({ type: 'log', level, text }),
      // 回している間の進み。待ちの長いモデル（SSD から読む）でも、止まっていないことが数で分かる
      onProgress: (tokens, input) => this.broadcast({ type: 'progress', tokens, ...(input === undefined ? {} : { input }) }),
      // 確かめで押し戻された頼みを回す、大きいモデル。訊かれるたびに、いまの設定と手元のモデルで答える（切り替えが次の頼みから効く）
      escalate: (inner) => this.#escalateTarget(inner),
      // コードの作業に使うモデル。訊かれるたびに、いまの設定と手元のモデルで答える（切り替えが次の頼みから効く）
      coding: (inner, about) => this.#codingAnswer(inner, about),
      // 足しの力の入り切り。訊かれるたびに今の設定を読む（画面で切り替えたら、次の頼みから効く）
      abilities: () => this.#opts.config.abilities,
      /*
       * **実際に開いたコンテキストウィンドウを、訊かれるたびに答える。**
       *
       * コンテキストウィンドウはモデルを開いたときに決まる（プランナが機械に合わせて縮める）。
       * セッションを組むときに写す方式（`#configForSession` の inproc の写し込み）は、
       * 読む前に組まれたセッションには届かない。llama.cpp の道では写す先すら無く、
       * セッションは希望値（desiredContext）で見積り続けていた。ここは全ての道で
       * 同じ形にする: 読んでいるモデルの `windowOf` を、その場で引く。
       * まだ何も読んでいなければ undefined（セッションは設定の見積りで動く）。
       */
      actualWindow: () => {
        const rt = this.#runtime;
        if (!rt?.windowOf) return undefined;
        const ref = rt.loaded()[0];
        return ref === undefined ? undefined : rt.windowOf(ref);
      },
      // AI が「ここを見てください」と言ったら、画面のエディタで開く。
      // 画面が無い入口（端末）では置かない（`show_file` はそこでは使えない）。
      onShow: ({ path, line }) => this.broadcast({ type: 'show', path, ...(line === undefined ? {} : { line }) }),
      // いま選んでいる所（画面から来たもの）と、そこを書き換える受け手。
      editorSelection: () => {
        const at = this.#editorNow;
        if (!at || at.selection === undefined || at.selectionFrom === undefined || at.selectionTo === undefined) {
          return undefined;
        }
        return { path: at.path, from: at.selectionFrom, to: at.selectionTo, text: at.selection };
      },
      onPatch: (at) => this.broadcast({ type: 'patch', ...at }),
    });
    // 組んでいる間に止めたら、組んだものを閉じて渡さない（渡すと、MCP の子や見回りの時計が止めた後も残る）
    if (this.#stopped) {
      await built.close().catch(() => undefined);
      throw new Error('止めています');
    }
    this.#session = built;
    // 続きから話す。**土台は作り直しても、話は続ける。**
    // 会話を選んでいない（トップ）なら、ここでは作らない。作ると、補完・戻す・提案の採否などで本体が組まれるたびに
    // 空の会話が一覧に増えていた。会話は送るときに作る
    if (this.#conversationId === undefined) {
      this.#session.restore([]);
      this.#loadedId = undefined;
      this.#saved = 0;
      this.#startThinking(this.#session);
      return this.#session;
    }
    const id = this.#conversationId;
    // 本体を組む所では投げない（投げると、読めない会話が一つあるだけで画面ごと使えなくなる）。読めなかったことは言う
    const past = await this.#conversations.load(id, { tailBytes: UiServer.RESTORE_TAIL }).catch((e: unknown) => {
      this.broadcast({ type: 'log', level: 'warn', text: `会話の記録を読めませんでした（${(e as Error).message}）。次に送るときに読み直します` });
      return undefined;
    });
    // 読めなかったときは「載っていない」ままにする。空で載ったことにすると、次の送りで読み直さず、文脈なしで続いていた
    this.#session.restore(past ?? []);
    this.#loadedId = past ? id : undefined;
    this.#saved = past?.length ?? 0;
    this.#startThinking(this.#session);
    return this.#session;
  }

  /**
   * 会話の土台に渡す設定。
   *
   * この中で読む道では、**いま読んでいるものを、そのまま候補にする。**
   * 名前から規模を当てる仕組みしか無いと、`tiny.gguf` のような名前で
   * 「使えるモデルがありません」と言って 500 で止まる（実際に止まった）。
   * 読めている以上、使えるかどうかを名前で決め直す必要はない。
   */
  async #configForSession(): Promise<AasConfig> {
    /*
     * 外のツールの一覧は、組み直すたびに設定のファイルから取り直す。会話の `connect_service`・`disconnect_service` はファイルと
     * いまの本体だけを変えるので、画面が持つ設定は古いまま残り、組み直すと外したものが戻り、繋いだものが消えていた。
     * 読めないときは、持っている設定のまま
     */
    const saved = await readSavedMcpServers();
    if (saved !== undefined) {
      this.#opts.config = { ...this.#opts.config, mcp: { ...(this.#opts.config.mcp ?? {}), servers: saved as never } };
    }
    const config = this.#opts.config;
    if (config.candidates && config.candidates.length > 0) return config;
    if ((config.runtime?.kind ?? 'inproc') !== 'inproc') return config;
    const loaded = this.#runtime?.id === 'inproc' ? this.#runtime.loaded() : [];
    const ref = loaded[0];
    if (!ref) return config;

    // **候補は `provider名:モデル名`。**名前だけを渡していたので、
    // どの provider のことか決まらず「全Providerが未登録」で即座に落ちた。
    // 画面には何も出ず、打っても返事が来ない。**それがこの不具合。**
    const local = config.providers.find(
      (pr) => pr.kind === 'openai-compatible' && pr.locality === 'local',
    );
    if (!local) return config;
    // 繋いだ先の一覧にも入れる。既定の名前（qwen3.6:35b… など）のままだと、
    // 置いてある GGUF がどこにも無いことになる。
    const providers = config.providers.map((pr) => (
      pr === local ? { ...pr, models: [ref] } : pr
    ));
    // **実際に開いた窓を渡す。**設定から見積もらせない。
    // 狭められたときは溢れ（返事が来なくなる）、広げたときは刈りすぎる。
    const window = this.#runtime?.windowOf?.(ref);
    const runtime = window
      ? { ...config.runtime, kind: 'inproc' as const, contextSize: window }
      : config.runtime;
    return { ...config, providers, candidates: [`${local.id}:${ref}`], runtime };
  }

  /**
   * 候補の無い土台を抱えていたら、組み直す。
   *
   * モデルを読む前に土台が組まれると（画面を開いただけでも組まれる）、
   * 候補が空のまま固定される。読み込んだ後も直らないので、
   * **打っても打っても即座に「使えるモデルがありません」で終わる。**
   */
  /**
   * いま待っている承認。**画面を作り直しても、押す口を取り直せるように。**
   *
   * 会話ごとには分けていない（一人で使い、訊くのは一度に一つ）。
   */
  #waitingApprovals(): Array<{ id: string; request: ApprovalRequest }> {
    return [...this.#pending].map(([id, { request }]) => ({ id, request }));
  }

  /** この会話で動いている一言の、ここまで。動いていなければ null。 */
  #inFlightFor(id: string): { asked: string; text: string; seq: number } | null {
    const side = this.#side.get(id)?.inFlight;
    if (side) return { asked: side.asked, text: side.text, seq: side.seq };
    const f = this.#inFlight;
    return f && f.conversationId === id ? { asked: f.asked, text: f.text, seq: f.seq } : null;
  }

  /**
   * 横で並べて走らせてよいか。
   *
   * 次のときは今までどおり順番待ちに積む。同じ会話への二つ目（会話の中では一つずつ）。
   * 考え中・読み込み中（本体の手が会話ではないことで塞がっている）。エディタの選んだ所を
   * 伴う送り（書き換える先は画面で一つなので、本体の依頼と取り合う）。横の数がモデルの口の
   * 本数を使い切っているとき（それ以上並べても、口が空くまで待つだけ）。
   */
  #canRunBeside(session: Session, conversationId: string, editor: EditorHere | undefined, mine = 0): boolean {
    // `mine` は、呼ぶ側が自分で塞いでいる数（それは理由に断らない）
    if (editor || this.#thinking || this.#prep > mine) return false;
    // 本体が空いていれば本体に載せる（横に並べるのは、本体が別の会話で塞がっているときだけ）。
    if (!session.busy) return false;
    if (this.#runningId === conversationId || this.#loadedId === conversationId) return false;
    if (this.#side.has(conversationId)) return false;
    // 順番待ちに同じ会話の分が残っていれば、その後ろに並ぶ（会話の中で順番を入れ替えない）。
    if (this.#queue.some((q) => q.conversationId === conversationId)) return false;
    const mouths = Math.max(1, ...session.lanes.map((l) => l.parallel ?? 1));
    return this.#side.size < mouths - 1;
  }

  /** 横で並べて走らせる。本体の履歴には載せず、その会話専用の `Conversation` で送る。 */
  async #driveBeside(session: Session, conversationId: string, text: string, attached: string[]): Promise<void> {
    const conv = new Conversation();
    const run: { conv: Conversation; saved: number; inFlight: { asked: string; text: string; seq: number }; stopAsked?: boolean } =
      { conv, saved: 0, inFlight: { asked: text, text: '', seq: 0 } };
    // 先に席を取る（読み込みの間に同じ会話への二つ目が来ても、横で二つ走らせない）。
    this.#side.set(conversationId, run);
    this.broadcast({ type: 'busy', busy: true, conversationId });
    let settled: { reason: string; verified: boolean; checked: string; denied?: boolean } | undefined;
    let didSomething = false;
    try {
      const past = await this.#conversations.load(conversationId, { tailBytes: UiServer.RESTORE_TAIL }).catch((e: unknown) => {
        // 始める前に落ちた。依頼の文を添えて、送り直しを頼む（やり残しにも残らない）
        throw new Error(`この会話の記録を読めないので、依頼を始められませんでした（${(e as Error).message}）。送り直してください: ${text}`);
      });
      conv.restore(past);
      run.saved = past.length;
      const full = await this.#compose(session, text, attached, undefined);
      /*
       * 読み込みと組み立ての間（`conv.running` がまだ無い）に止められていたら、送らずに止める。止める口（`#stopRun`）は
       * この間は止められたことを覚えるだけにする。見ずに送っていたので、作業中の頼みを止めても 200 を返したまま、頼みは終わりまで走っていた。
       * ここから `session.send` が `conv.running` を立てるまでの間に待ちは無い（立てた後は、止める口がそのまま止める）
       */
      if (run.stopAsked) {
        settled = { reason: 'aborted', verified: false, checked: 'notRun' };
        this.broadcast({ type: 'session', event: { type: 'settled', reason: 'aborted', verified: false, checked: 'notRun', seconds: 0, detail: '始める前に止めました' }, conversationId });
      } else for await (const event of session.send(full.text, { said: text, conversation: conv, images: full.images })) {
        if (event.type === 'settled') {
          settled = { reason: event.reason, verified: event.verified, checked: event.checked, ...(event.denied ? { denied: true } : {}) };
          if (event.model) this.#lastAnswered = event.model;
        }
        if (event.type === 'toolEnd' && event.ok) didSomething = true;
        let seq: number | undefined;
        if (event.type === 'text') {
          run.inFlight.text += event.delta;
          seq = ++run.inFlight.seq;
        }
        this.broadcast({ type: 'session', event, conversationId, ...(seq !== undefined ? { seq } : {}) }, resolvePath(session.root));
      }
    } catch (e) {
      this.broadcast({ type: 'log', level: 'error', text: (e as Error).message });
    } finally {
      await this.#recordUnfinished(text, settled, undefined, didSomething, { beside: conversationId, said: text });
      // **残してから、席を空ける。**空けてから残すと、その間に来た同じ会話への送りが古い履歴で走る。
      const fresh = conv.history.slice(run.saved);
      if (fresh.length > 0) {
        await this.#conversations.append(conversationId, fresh).catch((e: unknown) => {
          // 横で走らせた会話は、ここで手元の履歴ごと手放す。書き直す次の機会が無いので、残っていないことをはっきり言う
          this.broadcast({ type: 'log', level: 'error', text: `会話を残せませんでした（この会話の今回のやりとりは、ファイルに残っていません）: ${(e as Error).message}` });
        });
        const firstAsked = fresh.find((m) => m.role === 'user');
        if (firstAsked) await this.#conversations.titleIfUnset(conversationId, firstAsked.content).catch(() => undefined);
        this.broadcast({ type: 'conversations' });
      }
      this.#side.delete(conversationId);
      await this.#retireIfRootMoved();
      this.broadcast({ type: 'undo' });
      this.broadcast({ type: 'busy', busy: false, conversationId });
      this.broadcast({ type: 'stateChanged' });
      // 本体が空いていれば、順番待ちを流す（本体の依頼の終わりでも流れる）。考えごと・準備の最中は流さない（`#maybeDrain` と同じ。その道の終わりが流す）
      if (!this.#mainBusy(session) && this.#prep === 0 && !this.#thinking) await this.#drainQueue(session);
    }
  }

  /**
   * 受け取ったあとの続き。読んでいなければ読み、セッションを組み直し、走らせる。
   * 読んでいる間は #preparing で「手が塞がっている」ことにする（次の送信は積まれる）。
   */
  async #loadThenDrive(text: string, attached: string[], conversationId: string, editor?: EditorHere): Promise<void> {
    this.#prep += 1;
    // 支度の間は、送り先の会話を消させない（本体がまだ無く走ってもいないので、消す口が通っていた）
    this.#preparingFor.add(conversationId);
    // 走り出せたら、その依頼の終わりが順番待ちを流す。走り出せなかったら、ここで流す（読み込みの間に積まれた分が残る）
    let started = false;
    try {
      const notReady = await this.#readyToThink();
      if (notReady) {
        // 会話にも出す。流れ（log）のパネルは既定の配置に無い。
        this.broadcast({ type: 'log', level: 'error', text: notReady });
        this.broadcast({ type: 'session', event: { type: 'log', level: 'error', text: notReady }, conversationId });
        this.broadcast({ type: 'stateChanged' });
        this.#requests?.dropWaiting(conversationId, text, 'failed', `始められませんでした（${notReady.split('\n')[0]}）`);
        return;
      }
      // **読み込む前に組んだセッションを、抱えたままにしない。**
      // 候補が決まる前に組まれると、候補が空のまま固定される。
      // 以後どれだけ打っても 0.01 秒で「使えるモデルがありません」で終わる。
      await this.#rebuildIfCandidatesMissing();
      const session = await this.session();
      await this.#loadInto(session, conversationId);
      // 添付は依頼の前に置く。後ろに置くと、長い中身のせいで
      // 肝心の指示が末尾に押しやられて、モデルが取りこぼす。
      const full = await this.#compose(session, text, attached, editor);
      this.#bg(this.#drive(session, full.text, undefined, { said: text, images: full.images, ...(editor ? { editor } : {}) }),
        '依頼の実行が落ちました');
      started = true;
    } catch (e) {
      this.#requests?.dropWaiting(conversationId, text, 'failed', `始められませんでした（${e instanceof Error ? e.message : String(e)}）`);
      throw e;
    } finally {
      this.#prep -= 1;
      this.#preparingFor.delete(conversationId);
      if (!started && !this.#stopped) this.#bg(this.#maybeDrain(), '順番待ちの実行が落ちました');
    }
  }

  async #rebuildIfCandidatesMissing(): Promise<void> {
    // 作業中に作業場を変えて畳めずに残った本体は、ここで畳む（次の session() が変えた作業場で組む）
    if (await this.#retireIfRootMoved({ mine: true })) return;
    const live = this.#session;
    if (!live || live.candidates.length > 0) return;
    // 走っている・考えている間は組み直さない（#preparing は読んでいるだけなので構わない）。
    // 横で走っている会話も数える（組み直すと、その会話の送りが途中で切れる）。
    if (live.anyBusy || this.#side.size > 0 || this.#thinking) return;
    const fixed = await this.#configForSession();
    if (!fixed.candidates || fixed.candidates.length === 0) return;
    await this.#retireSession(live);
  }

  /**
   * 手が空いていて、本体が前の作業場で組んだままなら畳む。畳んだら true。
   *
   * 作業中に作業場を変えると、その場では畳めない（設定の口は「立ち上げ直しが要る」と返す）。前は、
   * 作業が終わってもその本体が残り続けた。手で書く口は道を変えた作業場で解くのに、「戻す」の記録は
   * 前の作業場の本体に積むので、戻すと前の作業場の同じ名前のファイルを書き換えていた。
   * `mine` は、呼ぶ側が自分で「準備中」を立てているとき（そのときは準備中を理由に断らない）。
   */
  async #retireIfRootMoved(opts: { mine?: boolean } = {}): Promise<boolean> {
    const live = this.#session;
    if (!live || !this.#rootMoved(live)) return false;
    if (live.busy || live.anyBusy || live.lock.held || this.#side.size > 0 || this.#thinking) return false;
    if (this.#prep > (opts.mine ? 1 : 0)) return false;
    await this.#retireSession(live);
    this.broadcast({ type: 'log', level: 'info', text: `前の作業が終わったので、変えた作業場に切り替えました: ${this.#workRoot()}` });
    this.broadcast({ type: 'undo' });
    this.broadcast({ type: 'stateChanged' });
    return true;
  }

  /** 本体が、いまの作業場とは別の場所で組まれているか。 */
  #rootMoved(live: Session): boolean {
    return resolvePath(live.root) !== this.#workRoot();
  }

  /**
   * いま話している会話。
   *
   * **開いた直後は、どれも開いていない（トップ）。**書き始めた時点で、
   * その一言のために新しい会話ができる。
   *
   * 前は、立ち上げ直すといちばん新しいものを勝手に続きとして開いていた。
   * 話しかけると、意図しない古い話の続きとして繋がる。**別の話を始める
   * ための場所が、どこにも無かった。**（横の一覧に古いものは並んでいるので、
   * 続きから話したいときは、そこから開く）
   */
  async #currentConversation(): Promise<string> {
    if (this.#conversationId) return this.#conversationId;
    this.#conversationId = (await this.#conversations.create()).id;
    return this.#conversationId;
  }

  /**
   * 本体の履歴に、その会話を載せる。**手が空いているときにだけ呼ぶ。**
   * 既に載っていれば何もしない。
   */
  async #loadInto(session: Session, id: string): Promise<void> {
    if (this.#loadedId === id) return;
    await this.#flushBeforeLeaving(session);
    const past = await this.#conversations.load(id, { tailBytes: UiServer.RESTORE_TAIL });
    session.restore(past);
    this.#loadedId = id;
    this.#saved = past.length;
  }

  /**
   * 本体から会話を降ろす前に（載せ替える・選び直す・トップへ戻る）、いま載っている会話の書けていない分をもう一度書いてみる。
   * 降ろすと手元の分は手放すので、それでも書けなければ、残っていないと言う。
   */
  async #flushBeforeLeaving(session: Session): Promise<void> {
    if (this.#loadedId === undefined || this.#saved >= session.history.length) return;
    await this.#persist(session);
    if (this.#saved < session.history.length) {
      this.broadcast({ type: 'log', level: 'error', text: '書けなかったやりとりを残せないまま、本体から会話を降ろしました（その分はファイルに残っていません）' });
    }
  }

  /**
   * 本体を畳む（候補の作り直し・外のツールの繋ぎ直し・作業場やモデルの変更）。畳む前に、書けていないやりとりをもう一度書く
   * （次に組む本体はファイルから読み直すので、手元の分は手放す）。それでも書けなければ、残っていないと言う。
   */
  async #retireSession(live: Session): Promise<void> {
    // 書き直しを待つ間も「手が塞がっている」ことにする（その隙に来た送りが、畳む本体で走り出す・同じ分を二重に書く）。
    // 送る道の中（既に塞いでいる）からも呼ばれるので、終わったら元の値に戻す
    this.#prep += 1;
    try {
      if (this.#session === live) await this.#flushBeforeLeaving(live);
    } finally {
      this.#prep -= 1;
    }
    if (this.#session === live) {
      this.#session = undefined;
      // 見回りも止める（次に組む本体が自分の見回りを立てる。止めないと、畳んだ本体でやり残しを続け、前の作業場を触る）
      if (this.#idleTimer) clearInterval(this.#idleTimer);
      this.#idleTimer = undefined;
    }
    const closing = live.close().catch(() => undefined);
    this.#closing.add(closing);
    try { await closing; } finally { this.#closing.delete(closing); }
  }

  /**
   * 済んだ分を残す。
   *
   * **一往復ごとに書く。**終わりにまとめて書くと、途中で落ちたときに
   * その回のやりとりが丸ごと消える。道具の呼び出しと結果も残す
   * （続きを話すときに、その対応が要る）。
   */
  async #persist(session: Session): Promise<void> {
    // 残す先は、**本体に載っている会話**。画面が見ている会話ではない
    // （動いている間に別の会話を見に行けるので、二つは別）。
    const fresh = session.history.slice(this.#saved);
    // 残すものが無ければ、会話を作らない（作ると、トップのまま本体が組まれるたびに空の会話が一覧に増えていた）
    if (fresh.length === 0 && this.#loadedId === undefined) return;
    // 載っている会話が無い（トップで組んだ本体で、提案の採用や段取りが走った）なら、新しい会話に残す。画面が見ている会話
    // （`#conversationId`）へ書くと、その会話の過去が本体に載っていないまま、別の回のやりとりが混ざっていた
    const id = this.#loadedId ?? (await this.#conversations.create()).id;
    this.#loadedId = id;
    if (fresh.length === 0) return;
    try {
      await this.#conversations.append(id, fresh);
    } catch (e) {
      // 「ここまで残した」を進めない。次のターンで、書けなかった分から書き直す（前は進めてしまい、そのターンが抜け落ちた）
      this.broadcast({ type: 'log', level: 'error', text: `会話を残せませんでした。同じ会話で次にやりとりしたときに書き直します: ${(e as Error).message}` });
      return;
    }
    this.#saved = session.history.length;
    const firstAsked = fresh.find((m) => m.role === 'user');
    if (firstAsked) await this.#conversations.titleIfUnset(id, firstAsked.content).catch(() => undefined);
    this.broadcast({ type: 'conversations' });
  }

  /**
   * 暇なら考える。
   *
   * 画面を開いたまま席を立っても、この場所は動き続ける。
   * 何を考えるかも、考えてよいかも、核の中のスケジューラが決める。
   * ここがやるのは「そろそろどうか」と声をかけることだけ。
   */
  #startThinking(session: Session): void {
    const cfg = this.#opts.config.initiative ?? {};
    // **思いつきを切っても、見回りは止めない。**
    // 「勝手に考え始めないでほしい」と「頼んだことを途中で放り出してよい」は
    // まったく別の話。ここを一つの栓にしていたので、思いつきを切った人は
    // やり残しの拾い上げごと失っていた。考えるかどうかは、下で決める。
    const every = Math.max(5, cfg.idleSeconds ?? 30) * 1000;

    this.#idleTimer = setInterval(() => { this.#bg(this.idleTick(session), '手すきの見回りが落ちました'); }, every);
    this.#idleTimer.unref?.();
  }

  /** モデルが無くて考えられなかったとき、次に試すまで待つ間（単調な時計。機械の時計だと、時計が戻った分だけ待ちが延びる）。 */
  #idleHoldUntil = 0;

  /**
   * 暇なときの一回分。
   *
   * 何をしたかを符丁で返す（検査で見るため）。
   *   BUSY     作業中か支度中。人の依頼が先
   *   RESUMED  やり残しの続きを始めた
   *   HELD     前にモデルが無かったので、しばらく試さない
   *   MISSING  モデルが無い。次はしばらく試さない
   *   THOUGHT  考えた（考えなかったことも含む。決めるのは中のスケジューラ）
   *
   * **考える前に、モデルの支度をする。**この中で読む道では、読むまで口が
   * 立たない。支度せずに考えに行くと、30秒ごとに「繋がりません」を作る。
   */
  async idleTick(session: Session): Promise<'BUSY' | 'HELD' | 'MISSING' | 'THOUGHT' | 'RESUMED'> {
    // 畳んだ本体では動かない（前の作業場を触る）
    if (session !== this.#session) return 'HELD';
    // 作業中は考えない。人の依頼が先。支度の最中も、人の依頼のうち。
    if (this.#busyNow(session)) return 'BUSY';
    // **順番待ちがあるなら、暇ではない。**ここで考え始めると、
    // 待っている依頼が、その分だけ後ろへ押しやられる。
    if (this.#queue.length > 0) { this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました'); return 'BUSY'; }

    // **やり残しが先。**考えごとより、頼まれて終わっていない方が先。
    // ここが無いと、40往復で切れた作業は、人が言い直すまで誰も続けない。
    if (await this.#resumeUnfinished(session)) return 'RESUMED';

    // 思いつきはここで切る。やり残しの拾い上げは、その手前で済んでいる。
    //
    // **既定は切る。**ローカルの小さいモデルでは、一回の思いつきが数分
    // 機械を占有する。頼んでいない仕事にそれを使われると、頼んだ仕事が
    // そのぶん待たされる。使いたい人が `initiative.enabled: true` で入れる。
    if ((this.#opts.config.initiative ?? {}).enabled !== true) return 'HELD';

    if (steadyNow() < this.#idleHoldUntil) return 'HELD';
    this.#prep += 1;
    try {
      // **読み込みは始めない。**頼まれてもいないのに数GBを読むと、
      // 立ち上げて30秒後に機械が塞がる。
      const missing = await this.#readyToThink(false);
      if (missing) {
        // 10分は黙る。30秒ごとに同じことを言われても、保存先は変わらない。
        this.#idleHoldUntil = steadyNow() + 10 * 60_000;
        return 'MISSING';
      }
      this.#thinking = true;
      // 暇なときの考えごとも、動いていることに変わりはない。**黙って動かない。**
      // ただし送りは止めない（人の依頼はいつでも受ける）。
      this.broadcast({ type: 'musing', on: true });
      try {
        for await (const event of session.think()) {
          // 勝手に動く分は、断った理由を出さない。30秒ごとに同じ一行で記録が埋まる。
          // 押されたときは出す（下の /api/think）。
          if (event.type === 'declined') continue;
          this.broadcast({ type: 'thinkEvent', event });
        }
      } catch { /* 考えに失敗しても、この場所は止まらない */ }
      return 'THOUGHT';
    } finally {
      this.#thinking = false;
      this.#prep -= 1;
      this.broadcast({ type: 'musing', on: false });
      // **手が空いたら、待っているものを流す。**
      // ここを忘れると、考えごとの最中に来た依頼が、誰にも拾われない。
      await this.#maybeDrain();
    }
  }

  /** 手が空いていて、待っているものがあれば流す。 */
  async #maybeDrain(): Promise<void> {
    await this.#retireIfRootMoved();
    if (this.#queue.length === 0) return;
    // ほかの道が手を持っている間は流さない（その道の終わりが流す）。ここで本体を組むと、読み込みを終える前の候補の無い本体ができ、
    // 読み終えた側がそれを受け取って「使えるモデルがありません」で落ちる
    if (this.#prep > 0 || this.#thinking) return;
    // 畳んだ直後は本体が無い。待っている依頼があるなら組む（組まずに帰ると、次の送りが来るまで誰も流さない）
    const session = this.#session ?? await this.session().catch(() => undefined);
    if (!session || this.#busyNow(session)) return;
    await this.#drainQueue(session);
  }

  /**
   * この依頼のあいだ、書き込みをもう訊かない。
   *
   * 一度「残りも全部通す」と答えたら、その依頼が終わるまで立つ。
   * **依頼が変わったら倒す**（`#drive` の頭）。次の依頼まで持ち越さない。
   */
  /**
   * 「この依頼のあいだは訊かない」を選んだ依頼。**番号で持つ。**
   *
   * 真偽の旗にして入口ごとに倒していたので、段取り（`/plan`）の入口で倒し
   * 忘れていた（一度押したあとの段取りが、札を一枚も出さずに全部書いていた）。
   * どの依頼で選ばれたかを覚えておけば、新しい依頼が始まった時点で外れる。
   */
  #allWritesFor?: { session: object; key: string };

  #ask(req: ApprovalRequest, meta?: { requestKey: string }): Promise<ApprovalAnswer> {
    const approval = this.#opts.config.agent?.approval ?? 'autoEdit';
    // 協議は自動承認の対象にしない。重大な変更は必ず人の目を通す。
    if (approval === 'auto' && req.kind !== 'deliberation') return Promise.resolve(true);
    if (approval === 'autoEdit' && req.kind === 'write') return Promise.resolve(true);
    /*
     * **一度そう言われたら、同じ依頼のあいだは訊き直さない。**
     *
     * 5 ファイル直すと 5 回訊かれる。1 回目で中身を見て納得しているのに、
     * 残り 4 回も同じ手を動かすことになる。人はそこで中身を見ずに押す
     * ようになり、承認そのものが形だけになる。
     *
     * 効くのは書き込みだけ。コマンドも、外へ出るのも、協議も、毎回訊く。
     */
    const now = this.#session;
    /*
     * どの依頼か。会話と依頼の番号の組（`meta.requestKey`）で見る。全会話で共通の番号で見ると、
     * 並べて走る別の会話の依頼にも「訊かない」が漏れ、逆に別の会話が始まると外れる。
     */
    const key = meta?.requestKey ?? (now ? `seq:${now.requestSeq}` : '');
    if (req.kind === 'write' && now !== undefined
      && this.#allWritesFor?.session === now && this.#allWritesFor.key === key) {
      this.broadcast({
        type: 'log', level: 'info',
        text: `${req.path} を書きました（この依頼のあいだは訊かない、を選んでいます）`,
      });
      return Promise.resolve(true);
    }

    const id = `a${this.#approvalTag}-${++this.#seq}`;
    return new Promise<ApprovalAnswer>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (ok: ApprovalAnswer) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        // 「残りも全部」を受け取ったら、ここで旗を立てる。返す答えは通常の許可。
        // 旗は訊いた時点の本体に立てる（答える間に本体を組み直すと、新しい本体の同じ番号の依頼にまで漏れていた）
        const mark = () => {
          if (now) this.#allWritesFor = { session: now, key };
        };
        if (ok === 'all') { mark(); ok = true; }
        // 塊を選びつつ「以降訊かない」も選べる。選んだ塊はそのまま通す。
        else if (typeof ok === 'object' && ok !== null && ok.all === true) mark();
        this.#pending.delete(id);
        this.broadcast({ type: 'approvalDone', id, approved: ok !== false });
        resolve(ok);
      };
      this.#pending.set(id, { finish, request: req });
      this.broadcast({ type: 'approval', id, request: req });
      // 誰も答えないまま待ち続けない。返事が無いことは、許可ではない。
      timer = setTimeout(() => finish(false), 10 * 60_000);
      timer.unref?.();
    });
  }

  /**
   * 止める。
   *
   * **どの段で時間がかかったかを言う。**止まらないときに黙っていると、
   * 「Ctrl-C が効かない」としか見えない（check:bundle が最後で固まって、
   * 何を待っているのか分からなかった）。2 秒を超えた段だけ名前を出す。
   */
  /** 添付を一時間ごとに片づける時計。 */
  #sweepTimer: ReturnType<typeof setInterval> | undefined;

  async stop(say: (line: string) => void = () => undefined): Promise<void> {
    if (this.#sweepTimer) clearInterval(this.#sweepTimer);
    // 点検（test・selftest・doctor）の子も止める。止めずに抜けると、Windows では子が残り、立ち上げ直した本体とぶつかる
    this.#tasks.stop();
    this.#stopped = true;
    if (this.#idleTimer) clearInterval(this.#idleTimer);
    // 待っている承認は、答えが無いまま終わる。許可はしない。
    for (const { finish } of this.#pending.values()) finish(false);
    this.#pending.clear();
    const timed = async (what: string, run: () => Promise<unknown>) => {
      const began = steadyNow();
      await run().catch(() => undefined);
      const took = steadyNow() - began;
      if (took > 2000) say(`${what}に ${(took / 1000).toFixed(1)} 秒かかりました`);
    };
    // 止める前に、書けていないやりとりをもう一度書く（止めると手元の分は消える）
    // 動いている依頼の分は、その依頼の終わりの書き込みに任せる（ここでも書くと、同じ分を二重に書く）
    await timed('書けていないやりとりを書くの', async () => {
      if (this.#session && !this.#mainBusy(this.#session)) await this.#flushBeforeLeaving(this.#session);
    });
    // 途中の頼みは、止まったと記録してから閉じる（閉じると走っている依頼が止まる。それを「人が止めた」と書かない）
    await timed('頼みの記録を書くの', async () => this.#requests?.shutdown());
    await timed('会話を閉じるの', async () => this.#session?.close());
    /*
     * **止めた依頼のやり残しを書き終えてから先へ進む。**close は走っている依頼を止めるだけで、その依頼の終わり（`#drive` の finally）が
     * やり残しを書くのを待たない。待たずに返ると、書く前にプロセスが終わって続きが消えるか、起こし直した本体が先に読んで
     * 「やり残しなし」に見える（Windows の CI で、起こし直したあとのやり残しが空になって出た）。待つのは上限まで
     */
    await timed('やり残しを書くの', async () => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((r) => { timer = setTimeout(r, UiServer.STOP_RECORD_WAIT_MS); timer.unref(); });
      await Promise.race([Promise.allSettled([...this.#recording]), late]).finally(() => clearTimeout(timer));
    });
    // 自分の中に立てた口（inproc）も閉じる。閉じないと、画面を止めても
    // プロセスが生き続ける（検査が終わらないことで気づいた）。
    const runtime = this.#runtime as { shutdown?: () => Promise<void> } | undefined;
    await timed('モデルを降ろすの', async () => runtime?.shutdown?.());
    this.#runtime = undefined;
    /*
     * **配る口も閉じる。**
     *
     * ここは閉じていなかった。一度プレビューを開くと、画面を止めても
     * その口が立ったままになり、**プロセスが終わらない**（同じことを inproc で
     * 踏んで、すぐ上に書いてある）。試験でも、止めたのに走りが終わらない形で出た。
     */
    this.#preview?.stop();
    this.#preview = undefined;
    this.#previewRoot = undefined;
    for (const res of this.#clients) { try { res.end(); } catch { /* 切れている */ } }
    this.#clients.clear();
    // 開いたままの繋ぎ（keep-alive）も切る。close() は新しい繋ぎを断るだけで、
    // 残っている繋ぎが終わるまで返らない。
    await timed('LAN の口を閉じるの', () => this.#closePhone());
    this.#server?.closeAllConnections?.();
    await timed('口を閉じるの', () => new Promise<void>((resolve) => this.#server?.close(() => resolve()) ?? resolve()));
  }

  /** 受けた要求を捌く。画面の不具合で本体を落とさない。`viaPhone` は LAN の口から来たもの。 */
  #serve(req: IncomingMessage, res: ServerResponse, viaPhone: boolean): void {
    this.#handle(req, res, viaPhone).catch((e: unknown) => {
      if (e instanceof BodyTooLarge) return refuseTooLarge(res, e.message);
      if (e instanceof HandWriteRefused) return send(res, e.status, { error: e.message, ...e.extra });
      send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    });
  }

  /** スマホに見せる URL（パスフレーズは # の後ろに置く。# の後ろは送られないので、記録にも残らない）。 */
  #phoneUrls(): string[] {
    return this.#phoneWhere.map((w) => `http://${w.host.includes(':') ? `[${w.host}]` : w.host}:${w.port}/phone.html`);
  }

  /** LAN に口を開ける。私用の範囲の住所だけ。開けなかった理由は設定の画面に出す。 */
  async #openPhone(): Promise<void> {
    await this.#closePhone();
    const named = process.env['AAS_PHONE_ADDRESS']?.split(',').map((s) => s.trim()).filter(Boolean);
    const wanted = this.#opts.phoneAddresses ?? named ?? lanAddresses();
    const refused = wanted.filter((a) => !canListenOn(a));
    const usable = wanted.filter((a) => canListenOn(a));
    this.#phoneProblem = refused.length ? `公の住所には開けません: ${refused.join(', ')}` : '';
    if (usable.length === 0) {
      this.#phoneProblem ||= 'この PC に LAN の住所が見つかりません（Wi-Fi か有線に繋がっているか見てください）';
      return;
    }
    const mainPort = Number(new URL(this.#url).port);
    for (const host of usable) {
      const s = createServer((req, res) => this.#serve(req, res, true));
      try {
        const port = await listenOrExplain(s, { port: this.#opts.phonePort ?? mainPort, host, what: 'スマホ用' });
        this.#phoneServers.push(s);
        this.#phoneWhere.push({ host, port });
      } catch (e) {
        this.#phoneProblem = e instanceof Error ? e.message : String(e);
      }
    }
  }

  async #closePhone(): Promise<void> {
    const all = this.#phoneServers;
    this.#phoneServers = [];
    this.#phoneWhere = [];
    await Promise.all(all.map((s) => new Promise<void>((resolve) => { s.closeAllConnections?.(); s.close(() => resolve()); })));
  }

  /**
   * LAN の口（か、自分の機械の外）から来た要求の関所。止めたら true。
   * 開いていなければ断る。私用の範囲の外からは断る。トークンの無い要求は、画面の頁とパスフレーズの口のほかは 401。
   * トークンが在っても、スマホの画面が使う口（`PHONE_ROUTES`）のほかは 403（拡張機能の API は 404）。
   */
  async #phoneGate(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const from = req.socket.remoteAddress ?? '';
    const phone = this.#phone;
    if (!phone?.enabled) { send(res, 403, { error: 'スマホから使う設定が入っていません' }); return true; }
    if (!isPrivateAddress(from) && !isLoopback(from)) { send(res, 403, { error: '家や会社の中（LAN）の外からの繋ぎは受けません' }); return true; }
    const method = req.method ?? 'GET';
    if (path === '/' || path === '/index.html') {
      res.writeHead(302, { location: '/phone.html' });
      res.end();
      return true;
    }
    if (path === '/api/phone/pair' && method === 'POST') {
      const body = await readBodyStrict(req);
      const typed = body !== UNREADABLE && body && typeof body === 'object' ? (body as { passphrase?: unknown }).passphrase : undefined;
      const got = await phone.pair(from, typed);
      if (!got.ok) {
        res.writeHead(got.status, { 'content-type': 'application/json; charset=utf-8', ...(got.retryAfterSec ? { 'retry-after': String(got.retryAfterSec) } : {}) });
        res.end(JSON.stringify({ error: got.error }));
        return true;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': cookieFor(got.token), 'cache-control': 'no-store' });
      res.end(JSON.stringify({ paired: true }));
      return true;
    }
    if (openWithoutToken(path, method)) return false;
    if (!phone.allows(req.headers.cookie)) { send(res, 401, { error: 'パスフレーズで繋いでください', pair: '/phone.html' }); return true; }
    // スマホの設定（パスフレーズを見る・作り直す・閉じる）は PC の画面からだけ
    if (path === '/api/phone' || path.startsWith('/api/phone/')) { send(res, 403, { error: 'スマホの設定は PC の画面から変えてください' }); return true; }
    if (extensionForPath(path)) { send(res, 404, { error: 'この口には、拡張機能はありません' }); return true; }
    // 通すのは、スマホの画面が使う口だけ。設定・作業場・ファイル・更新・終了の口は、トークンが正しくても断る
    if (PHONE_ROUTES.has(`${method} ${path}`)) return false;
    send(res, 403, { error: 'スマホからは使えない口です。PC の画面から使ってください' });
    return true;
  }

  async #handle(req: IncomingMessage, res: ServerResponse, viaPhone = false): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    // よその頁から叩かれた要求は、口に入る前に断る。中身は読まない。
    if (path.startsWith('/api/')) {
      const refused = crossSiteReason(req.headers, req.method ?? 'GET', {
        ownHosts: [...(this.#opts.host ? [this.#opts.host] : []), ...(viaPhone ? this.#phoneWhere.map((w) => w.host) : [])],
        guardReads: true,
      });
      if (refused) return send(res, 403, { error: refused });
    }

    // LAN の口から来たもの、自分の機械の外から来たものは、パスフレーズのトークンを見る（docs/PHONE.md）。127.0.0.1 の画面は今までどおり
    if (viaPhone || !isLoopback(req.socket.remoteAddress)) {
      if (await this.#phoneGate(req, res, path)) return;
    }

    if (path === '/api/phone' && req.method === 'GET') {
      const phone = this.#phone;
      const urls = this.#phoneUrls();
      return send(res, 200, {
        enabled: phone?.enabled ?? false,
        listening: urls.length > 0,
        urls,
        passphrase: phone?.passphrase ?? '',
        qr: urls[0] && phone ? qrSvg(`${urls[0]}#p=${phone.passphrase}`, 'スマホで読むと、繋ぎ先とパスフレーズが入ります') : '',
        problem: this.#phoneProblem,
      });
    }

    if (path === '/api/phone' && req.method === 'POST') {
      const body = await readBodyStrict(req);
      const on = body !== UNREADABLE && body && typeof body === 'object' ? (body as { enabled?: unknown }).enabled : undefined;
      if (typeof on !== 'boolean' || !this.#phone) return send(res, 400, { error: 'enabled（true か false）を送ってください' });
      await this.#phone.setEnabled(on);
      if (on) await this.#openPhone();
      else { await this.#closePhone(); this.#phoneProblem = ''; }
      return send(res, 200, { enabled: on, listening: this.#phoneServers.length > 0, urls: this.#phoneUrls(), problem: this.#phoneProblem });
    }

    if (path === '/api/phone/regenerate' && req.method === 'POST') {
      if (!this.#phone) return send(res, 503, { error: 'まだ立ち上げの途中です' });
      const passphrase = await this.#phone.regenerate();
      return send(res, 200, { passphrase });
    }

    if (path === '/api/layout' && req.method === 'GET') {
      const { layout, repairs } = await loadLayout();
      // 切ってある拡張機能のパネルは、種類の一覧から外す。画面は `off` の種類を表示の一覧に出さず、並びに在れば閉じる
      const off = offPanelKinds(this.#opts.config);
      return send(res, 200, {
        layout, repairs, presets: PRESETS.map((p) => ({ id: p.id, name: p.name })),
        kinds: PANEL_KINDS.filter((k) => !off.includes(k)), off,
      });
    }

    if (path === '/api/layout' && req.method === 'PUT') {
      const body = await readBodyStrict(req);
      if (body === UNREADABLE || body === null || typeof body !== 'object') return send(res, 400, { error: '本文を読めませんでした（途中で切れたか、JSON の形ではありません）。保存していません' });
      // 送られてきた配置も必ず直してから保存する。
      // 壊れたまま保存すると、次の起動で画面が出なくなる。
      const { layout, repairs } = repairLayout(body);
      await saveLayout(layout);
      this.broadcast({ type: 'stateChanged' });
      return send(res, 200, { layout, repairs });
    }

    if (path === '/api/layout/preset' && req.method === 'POST') {
      const raw = await readBodyStrict(req);
      if (raw === UNREADABLE) return send(res, 400, { error: '本文を読めませんでした（途中で切れたか、JSON の形ではありません）。保存していません' });
      const body = raw as { id?: string };
      // 知らない名前で既定の配置に上書きしない
      if (!PRESETS.some((p) => p.id === String(body?.id ?? ''))) return send(res, 400, { error: `その並びはありません: ${String(body?.id ?? '')}` });
      const layout = preset(String(body?.id ?? ''));
      await saveLayout(layout);
      this.broadcast({ type: 'stateChanged' });
      return send(res, 200, { layout, repairs: [] });
    }

    // 渡されたファイルを預かる。
    // 中身はそのまま body に流す（多分割の解析器を持ち込まないため。
    // 名前は問い合わせ部分で渡す）。
    // 見る口の場所。まだ立ち上げていなければ、ここで立ち上げる。
    // 使わない人のために口を開けっぱなしにしない。
    if (path === '/api/preview' && req.method === 'GET') {
      // **作業場の根を知るためだけに、セッションを作らない。**
      const root = this.#workRoot();
      /*
       * **作業場を変えたら、配る先も変える。**
       *
       * ここは一度立てたものを使い回していた。作業場は後から変えられる
       * （横の 📂・設定）のに、配っているのは**最初に開いたときの作業場**のまま。
       * 返事の `root` は新しい方を名乗るので、画面は新しい場所を見ている顔をして、
       * 中身は前の場所を出す。どちらが本当かが分からない形がいちばん困る。
       */
      if (this.#preview && this.#previewRoot !== root) {
        this.#preview.stop();
        this.#preview = undefined;
      }
      if (!this.#preview) {
        const preview = new PreviewServer({ root });
        this.#preview = preview;
        this.#previewRoot = root;
        // 立ち上げ中の約束を持ち、同時に来た呼び手も同じものを待つ（在ると見て `127.0.0.1:0` を返していた）。立たなければ外す
        this.#previewStarting = preview.start().catch((e: unknown) => {
          if (this.#preview === preview) this.#preview = undefined;
          throw e;
        });
      }
      await this.#previewStarting;
      if (!this.#preview) return send(res, 503, { error: 'プレビューを立てられませんでした' });
      return send(res, 200, { url: this.#preview.url, root });
    }

    if (path === '/api/attach' && req.method === 'POST') {
      const name = url.searchParams.get('name') ?? 'file';
      // 上限を超えたら、溜めるのをやめて読み捨てる（`readWithin`）。
      // **壊さない。**壊すと断りの文ごと捨てられる。
      const taken = await readWithin(req, MAX_BYTES);
      if (taken === 'tooLarge') {
        return refuseTooLarge(res, `大きすぎます（${MAX_BYTES / 1024 / 1024}MB まで）`);
      }
      // 途中で切れたものを、全部として置かない（半分のファイルが残る）。
      if (taken === 'cut') return;
      try {
        const item = await this.#attachments.add(name, taken);
        return send(res, 200, {
          id: item.id, name: item.name, bytes: item.bytes, kind: item.kind,
        });
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
    }

    if (path === '/api/attach' && req.method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      return send(res, 200, await this.#attachments.drop(id));
    }

    if (path === '/api/send' && req.method === 'POST') {
      const body = await readBody(req) as { text?: string; attachments?: unknown; editor?: unknown; conversationId?: unknown; request?: unknown; retryOf?: unknown };
      /*
       * どの会話へ送るかは、送った画面が言う（`conversationId`。null はトップ＝新しい会話）。本体の「見ている会話」は一つで、
       * 別のタブで選び直す・見回りがやり残しを再開する・送ってすぐ別の会話を押す、のどれでも書き換わる。それを見て送り先を
       * 決めていたので、打った会話ではない会話に入り、その答えが今の欄に描かれていた。言わない呼び手（curl・試験）は今までどおり
       */
      const named = body?.conversationId;
      if (named !== undefined && named !== null && (typeof named !== 'string' || !ID_SHAPE.test(named))) {
        return send(res, 400, { error: '会話の名前が正しくありません' });
      }
      if (typeof named === 'string') {
        // 「無い」と「読めない」を分ける（読めないだけ（掴まれている・権限）でも 404 にしていたので、画面は消されたと読んで会話から抜け、
        // 送り直すと新しい会話ができて話が二つに割れた）。会話を選ぶ口と同じ
        const gone = await this.#conversations.head(named).then(() => false, (e: unknown) => (isAbsent(e) ? true : e as Error));
        if (gone === true) return send(res, 404, { error: 'その会話はありません（消されたようです）' });
        if (gone) return send(res, 503, { error: `その会話の記録をいま読めません（${gone.message}）。少し置いてから送り直してください` });
      }
      const typed = typeof body?.text === 'string' ? body.text.trim() : '';
      const attached = Array.isArray(body?.attachments)
        ? body.attachments.filter((a): a is string => typeof a === 'string')
        : [];
      // いま開いている所（画面のエディタ）。無ければ付かない。
      const editor = editorHere(body?.editor);
      if (!typed && attached.length === 0) return send(res, 400, { error: '指示が空です' });
      // 頼みの「やり直す」。元の頼みが進んでいる間（本体がやり残しとして続けている間・続きを支度している間も）は、2 本で同じ作業をさせない。
      // ここで一度見て、await のあと（頼みを足す直前）にもう一度見る（その間に見回りが続きを始めることがある）
      const retried = body?.request === true && isRequestId(body.retryOf) ? this.#requests?.get(body.retryOf) : undefined;
      /** 断ったら true（409 を返してある）。 */
      const retryBlocked = (): boolean => {
        if (!retried) return false;
        const progressing = retried.state === 'waiting' || retried.state === 'working';
        if (!progressing && this.#continuingRequest() !== retried.id) return false;
        send(res, 409, { error: '元の頼みは、いま PC が進めています。止めてから、やり直してください', state: progressing ? retried.state : 'waiting' });
        return true;
      };
      if (retryBlocked()) return;

      // 打ち込みのコマンド（/fix …）と作業場の skill。指示に置き換えてから送る。
      // 知らない名前は送らない。打ち間違いを、そのままモデルに渡さない。
      const expanded = await expandCommand(typed, this.#workRoot());
      if (expanded.kind === 'unknown') {
        return send(res, 400, {
          error: `コマンドがありません: /${expanded.name}（使えるのは ${expanded.known.map((n) => `/${n}`).join(' ')}）`,
        });
      }
      const text = expanded.text;
      if (expanded.kind === 'command') {
        const where = expanded.command.source === 'skill' ? `（${expanded.command.path}）` : '';
        this.broadcast({ type: 'log', level: 'info', text: `/${expanded.command.name} を使います${where}` });
      }

      // **モデルの有無を、いちばん先に見る。**
      // 会話の土台を組む段でも候補を決めるので、モデルが無いと
      // そこで落ちて 500 になる。利用者には「サーバの不具合」に見えるが、
      // 実際は「まだ置いていない」だけ。順番を逆にすると、そう言えなくなる。
      /*
       * **読み込みを待たせない。**
       *
       * ここは返事を返す前にモデルを読んでいた（`#readyToThink()`）。CPU で本物を
       * 読むと分単位かかり、送った側は 60 秒で時間切れになる（Windows の smoke で
       * 「送ったときの返り方」が落ちた）。読まないと分からないこと（GGUF が無い、
       * 載らない、別物）だけは先に見て 503 で断り、読むこと自体は受け取ってから
       * 裏でやる。進み具合は流れに出て、読めなければ会話に理由が出る。
       */
      // 手を確保したまま、会話を決めて渡すところまで離さない。読み込みの確かめの後に一度離していたので、会話を決める
      // 間（await）に来た別の送りが空いた本体を見て素通りし、二つが同じ本体を取り合っていた
      this.#prep += 1;
      let held = true;
      const release = (): void => { if (held) { held = false; this.#prep -= 1; } };
      // スマホの「頼み」として記録する分の名前（docs/PHONE.md）。送りの道は同じで、記録するかどうかだけが違う
      let requestId: string | undefined;
      try {
      let mustLoad = false;
      const notReady = await this.#readyToThink(false);
      if (notReady && notReady !== NOT_LOADED_YET) return send(res, 503, { error: notReady });
      mustLoad = notReady === NOT_LOADED_YET;

      // どの会話への依頼か。トップからなら、ここで新しい会話ができる。
      // 見出しは**送った時点で**最初の一言から付ける。答えが返るまで
      // 「新しい会話」のまま並ぶと、どれがどれか分からない。
      if (typeof named === 'string') this.#conversationId = named;
      else if (named === null) this.#conversationId = undefined;
      const conversationId = typeof named === 'string' ? named : await this.#currentConversation();
      if (typed) await this.#conversations.titleIfUnset(conversationId, typed).catch(() => undefined);
      this.broadcast({ type: 'conversations' });
      /*
       * やり直すなら、元の頼みの続き（本体が手が空いたら始めるもの）はやめる。新しい会話で初めからやるので、同じ作業を 2 本で走らせない。
       * 見るのと、続きをやめたと覚える（`#withdrawn` に入れる）のは、await を挟まずに続けて行う。見回りは続きを始める直前に同期でそれを見るので、
       * どちらか先に来た方だけが進む（やり残しを取り消す書き込みだけを当てにしていたので、その間に続きが始まり 2 本で走った）
       */
      if (retryBlocked()) return;
      const retrying = retried && typed ? retried : undefined;
      if (retrying) this.#withdrawn.add(retrying.id);
      if (body?.request === true && typed) {
        requestId = this.#requests?.add(typed, conversationId, isRequestId(body.retryOf) ? body.retryOf : undefined).id;
      }
      if (retrying) await this.#dropResumes(retrying.id);
      const asRequest = requestId ? { requestId } : {};
      // **断らない。**書いたものを突き返されるのがいちばん不快で、
      // しかも書き直させることになる。動いている間は順番に積む。
      // 別の会話への依頼も積める（手が一つでも、口は会話ごと）。
      const live = this.#session;
      if (live && this.#canRunBeside(live, conversationId, editor, 1)) {
        send(res, 202, { accepted: true, conversationId, loading: false, ...asRequest });
        this.#bg(this.#driveBeside(live, conversationId, text, attached), '依頼の実行が落ちました');
        return;
      }
      // 横で走っている会話への二つ目も、本体が空いていても順番待ち（会話の中では一つずつ）。
      // 本体がまだ無い（立ち上げた直後・畳んだ直後）ときも、ほかの道が手を持っていれば積む。`live` があるときだけ
      // 見ていたので、立ち上げ直後に同時に来た送りが互いの手を見ずに、同じ本体を取り合っていた
      if (this.#prep > 1 || (live && (this.#mainBusy(live, 1) || this.#side.has(conversationId)))) {
        this.#queue.push({ text, attached, conversationId, ...(editor ? { editor } : {}) });
        this.broadcast({ type: 'queue', waiting: this.#queue.length });
        return send(res, 202, { queued: this.#queue.length, conversationId, ...asRequest });
      }

      if (mustLoad) {
        // 受け取ったことだけ先に返し、読み込みと答えは出来事として流す。
        send(res, 202, { accepted: true, conversationId, loading: true, ...asRequest });
        this.#bg(this.#loadThenDrive(text, attached, conversationId, editor), '依頼の実行が落ちました');
        return;
      }

      try {
        await this.#rebuildIfCandidatesMissing();
        const session = await this.session();
        await this.#loadInto(session, conversationId);
        // 添付は依頼の前に置く。後ろに置くと、長い中身のせいで
        // 肝心の指示が末尾に押しやられて、モデルが取りこぼす。
        const full = await this.#compose(session, text, attached, editor);
        // 受け取ったことだけ先に返し、続きは出来事として流す。
        send(res, 202, { accepted: true, conversationId, loading: false, ...asRequest });
        // 判じるのは、利用者が打った分だけ（差し込んだ中身は利用者の言葉ではない）。
        this.#bg(this.#drive(session, full.text, undefined, { said: text, images: full.images, ...(editor ? { editor } : {}) }),
          '依頼の実行が落ちました');
      } finally {
        release();
      }
      return;
      } catch (e) {
        // 記録したあとで落ちた頼みを「待ち」のまま残さない
        if (requestId) this.#requests?.fail(requestId, `始められませんでした（${e instanceof Error ? e.message : String(e)}）`);
        throw e;
      } finally {
        release();
        // 手を持っている間に積まれた分は、走り出した依頼の終わりが流す。走り出さずに離した（断った・落ちた）ときは、ここで流す
        if (this.#queue.length > 0 && !this.#stopped) this.#bg(this.#maybeDrain(), '順番待ちの実行が落ちました');
      }
    }

    if (path === '/api/plan' && req.method === 'POST') {
      const body = await readBody(req) as { text?: string; attachments?: unknown; editor?: unknown };
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      // 添えたファイル・開いている所も読む。読まずにいたので、画面は「📎 名前」を出すのに、段取りは添付を見ないまま組まれていた
      const attached = Array.isArray(body?.attachments)
        ? body.attachments.filter((a): a is string => typeof a === 'string')
        : [];
      const editor = editorHere(body?.editor);
      if (!text) return send(res, 400, { error: '依頼が空です' });

      const session0 = await this.session();
      if (this.#busyNow(session0)) return send(res, 409, { error: 'いま別の作業をしています' });

      this.#prep += 1;
      let planStarted = false;
      try {
        // **先に確かめる。**モデルが無いまま送ると、繋ぎ先を待ち続けて
        // 画面は「考え中」のまま止まる。利用者からは固まったようにしか見えない。
        const missing = await this.#readyToThink();
        if (missing) return send(res, 503, { error: missing });
        // 読み終えた後に、候補の無いまま組んだ本体を組み直す（送る口と同じ。組み直さず「使えるモデルがありません」で止まっていた）
        await this.#rebuildIfCandidatesMissing();
        const session = await this.session();

        // 送り口と同じ組み立て（添付・開いている所・@ の指名）。返事の前に組む（返した後に投げると、受け手の無い失敗になる）
        const full = await this.#compose(session, text, attached, editor, { imagesWithheld: '段取りでは画像を渡しません' });
        send(res, 202, { accepted: true });
        planStarted = true;
        // 段取りは担当が並列に動くので、画像は渡さない（本文の「添付（画像）」の行と保存先は届く）
        this.#bg(this.#drivePlan(session, full.text, text), '段取りが落ちました');
      } finally {
        this.#prep -= 1;
        // 始めずに抜けた（断った・組めなかった）なら、支度の間に積まれた送りを流す（始めた回は、段取りの終わりで流す）
        if (!planStarted) this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました');
      }
      return;
    }

    /*
     * 了解した警告（作業場ごと）。**ここではセッションを作らない。**ファイルから読める。
     * Session が出す前に絞るので、画面と CLI で食い違わない（`src/core/session.ts`）。
     * 取り消せる（DELETE）。閉じたら開けない、を作らない。
     */
    if (path === '/api/acks' && req.method === 'GET') {
      // 警告を出しているのは生きている Session。設定を変えた直後で畳めていないときは、そちらの作業場。
      const root = this.#session?.root ?? this.#workRoot();
      const key = resolvePath(root);
      const acks = (await new AckStore(join(stateDir(), 'acks.json')).list())
        .filter((a) => a.root === key)
        .map((a) => ({ id: a.id, text: ACK_TEXT[a.id], at: a.at }));
      return send(res, 200, { root, acks });
    }
    if (path === '/api/acks' && (req.method === 'POST' || req.method === 'DELETE')) {
      const body = await readBody(req) as { id?: unknown; root?: unknown };
      if (!isAckId(body?.id)) return send(res, 400, { error: '了解できる警告の名前ではありません' });
      const store = new AckStore(join(stateDir(), 'acks.json'));
      // 警告に添えた作業場があればそちら。会話に残った警告を、作業場を変えた後に押しても、出た作業場に結びつく。
      const root = typeof body.root === 'string' && body.root.length > 0 ? body.root : (this.#session?.root ?? this.#workRoot());
      try {
        if (req.method === 'POST') await store.add(body.id, root);
        else await store.remove(body.id, root);
      } catch (e) {
        // 読めない記録を空から書き直さない（それまでの了解を消す）。書けなかったことを言う
        return send(res, 500, { error: (e as Error).message });
      }
      return send(res, 200, { id: body.id, acked: req.method === 'POST' });
    }

    if (path === '/api/proposals' && req.method === 'GET') {
      // **ここでセッションを作らない。**画面が開いた直後に読む所で、
      // 中身はどれもファイルから読めるもの。モデルは要らない。
      const { proposals, duties, idle } = await this.journals();
      return send(res, 200, {
        // いまの作業場の提案だけ（作業場の分からない古い提案は今までどおり出す）
        open: proposals.open().filter((p) => proposalHere(p, placeKey(this.#session?.root ?? this.#workRoot()))),
        duties: duties.status(Date.now()),
        due: duties.due(Date.now()).map((d) => d.duty.codename),
        idle: idle.stats(),
        spent: idle.spentThisHour(Date.now()),
        // **落としたことを、見る所へ出す。**数えて保存までしていたが、
        // 出す道が無かった。上限で古い提案が消えるのに、人には分からない。
        dropped: proposals.dropped,
      });
    }

    if (path === '/api/proposal' && req.method === 'POST') {
      const body = await readBody(req) as { id?: string; verdict?: string };
      // 採否は決めた二つのどちらかだけ。それ以外（壊れた本文・綴りの違い）を「採用」と読むと、モデルが書いた文を走らせる側へ倒れる
      if (body?.verdict !== 'accepted' && body?.verdict !== 'rejected') {
        return send(res, 400, { error: 'verdict は accepted か rejected です' });
      }
      const verdict = body.verdict;
      const session = await this.session();
      // 作業中は採用を受けない。先に採用済みにしてから走らせずにいたので、提案が一覧から消えたまま二度と走らなかった。
      // 断れば提案は開いたまま残り、作業が終わってから押し直せる
      if (verdict === 'accepted' && this.#busyNow(session)) {
        return send(res, 409, { error: '作業中です。終わってから採用してください（提案はそのまま残っています）' });
      }
      // 採用を書き込む間も「手が塞がっている」ことにする（その間に来た送りに本体を取られ、採用済みのまま走らない、を作らない）
      const holding = verdict === 'accepted';
      if (holding) this.#prep += 1;
      let target;
      try {
        target = await session.decide(String(body?.id ?? ''), verdict);
      } finally {
        if (holding) this.#prep -= 1;
      }
      if (!target) return send(res, 404, { error: 'その提案は見つからないか、もう決まっているか、別の作業場の提案です' });
      this.broadcast({ type: 'stateChanged' });
      // 採用したなら、その内容をそのまま依頼として流す（手を放してから、間に await を挟まずに）。
      // 提案の実行文は、モデルが書いたもの。利用者の言葉として判じない。
      if (verdict === 'accepted') {
        this.#bg(this.#drive(session, actionRequest(target), undefined, { fromUser: false }), '提案の実行が落ちました');
      }
      return send(res, 200, { proposal: target });
    }

    // 更新は「見てから押す」の2段。押した瞬間に取ってくると、
    // 何が入るのか分からないまま新しくなる。
    // モデルの面倒。端末でしかできない状態だと、
    // 画面から使う人はモデルを用意することも乗り換えることもできない。
    if (path === '/api/models' && req.method === 'GET') {
      /*
       * **ここで session を作らない。**
       *
       * `session()` は、使えるモデルが一つも無いと投げる。この板は
       * **モデルが無いときにこそ開く板**なので、そこで 500 を返していた。
       * しかも session は、この先で一度も使っていなかった。
       *
       * 今までは、繋がらない Ollama の名前が「モデルがある」ことにして
       * いたので、この道が通らなかった。名前を消したら出てきた。
       */
      const runtime = await this.#localRuntime();
      const [installed, llama] = await Promise.all([
        runtime.list().catch(() => []),
        findInstalled(),
      ]);
      const dir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
      /*
       * **保存先の .gguf は、動かし方に関わらず数える。**
       *
       * Ollama のときは `runtime.list()` が Ollama のモデルを返すので、
       * 保存先に .gguf を入れても画面には一つも出ず、「まだありません」とだけ出る。
       * 落として置いた人には、**何が起きているのか分からない**（ブラウザでしか
       * ブラウザでしか落とせないので、置く道がいちばん使われる）。
       * 数だけ返して、画面で「在るが、いまの動かし方では使わない」と言えるようにする。
       */
      const localGguf = usesGguf(runtime.id) ? 0 : (await listGguf(dir).catch(() => [])).length;
      // この機械でどう置くか。**取ってくる前・読む前に見せる。**GGUF を読む道だけ（Ollama は自分で決める）
      const placing = usesGguf(runtime.id);
      // backend は、少しだけ待つ。初めて訊くと読む側を起こすので、秒の単位で掛かる（設定を開いた直後の一覧が空のまま出ていた）。
      // 間に合わなければ、最後に分かったもので数えて返す。訊いた答えは次の一覧から効く
      const asked = placing && runtime.id === 'inproc' ? this.#backendOf(runtime) : undefined;
      const backend = asked
        ? await Promise.race([asked, new Promise<undefined>((r) => setTimeout(() => r(undefined), 300).unref())]) ?? this.#lastBackend
        : undefined;
      const machine = placing ? await this.#placementMachine(dir, backend).catch(() => undefined) : undefined;
      const have = new Set(installed.map((m) => m.ref.toLowerCase()));
      return send(res, 200, {
        runtime: runtime.id,
        localGguf,
        // GGUF を置く道では、絶対の道も返す。画面で開く・コピーするため（Ollama にはファイルが無い）。
        // この PC に合うか（速いメモリに丸ごと入る）と、合うものの中でいちばん大きいものの勧め（DECISIONS 2026-11-28）
        installed: markSuits(await Promise.all(installed.map(async (m) => ({
          ref: m.ref, sizeBytes: m.sizeBytes,
          // コードの作業がまともに通るか（測った数字が在るものだけ。無ければ「測っていない」。docs/CODING.md）
          coding: codingFitness(m.ref).line,
          ...(usesGguf(runtime.id) ? { path: join(dir, m.ref) } : {}),
          ...(placing ? await this.#placementFor(dir, m.ref, m.sizeBytes, backend, installed.map((x) => x.ref)) : {}),
        }))), (m) => m.sizeBytes ?? 0),
        // どの部品で動かすか（CUDA・Vulkan・CPU）。計画の前提なので、同じ所に出す
        engine: backend ? (backend.gpu === false ? 'CPU' : `${backend.gpu.toUpperCase()}${backend.devices[0] ? `（${backend.devices[0]}）` : ''}`) : null,
        llamaServer: llama ?? null,
        // 用意する一手。配った形には npm が無いので、置かれ方に合う形で渡す（画面が `npm run llama` と決め打ちしていた）
        llamaHint: how('llama'),
        // どこを見ているか。「置いたのに出ない」を、画面の上で切り分けられる。
        modelsDir: dir,
        // 取ってきている最中か、失敗したか。**押した板に出すために返す。**
        fetching: this.#fetching ?? null,
        catalog: markSuits(AVAILABLE_MODELS.map((m) => ({
          id: m.id, note: m.note, approxGB: m.approxGB,
          coding: codingFitness(m.id).line,
          ...(machine ? (() => {
            const bytes = m.facts?.bytes ?? m.approxGB * 1024 ** 3;
            // もう手元に在るものは、ディスクの空きを数えない
            const plain = (x: string): string => x.replace(/[^a-z0-9.]/g, '');
            const downloaded = [...have].some((ref) => plain(ref).includes(plain(m.id)));
            const plan = planPlacement({
              ref: m.id, fileBytes: bytes, downloaded,
              ...(m.facts ? { layers: m.facts.layers, kvBytesPerToken: m.facts.kvBytesPerToken, ...(m.facts.activeRatio ? { activeRatio: m.facts.activeRatio } : {}) } : {}),
            }, machine);
            // 入らない・SSD から読むものには、動く形（一覧に在る別の版）を付ける。「入りません」で終わらせない
            const alternatives = placementAlternatives(
              { family: m.repo, quant: m.quant, fileBytes: bytes, plan }, this.#placementCandidates(installed.map((x) => x.ref)), machine,
            );
            return {
              ...this.#placementView(plan, bytes), needDiskBytes: Math.round(bytes * 1.1),
              alternatives: alternatives.map((a) => ({ id: a.id, kind: a.kind, line: a.line, downloaded: a.downloaded })),
            };
          })() : {}),
          // GGUF を自分で置く道（llamacpp / inproc）では、保存先に入れる元を出す。
          // Ollama の名前を出しても、そちらでは使えない。
          ref: runtime.id === 'ollama' ? m.ollama : m.repo,
        })), (m) => m.approxGB),
      });
    }

    /*
     * 置き方を選ぶ（docs/PLACEMENT.md の「置き方を選ぶ」）。選んだものは覚えて、次に読むときから使う。
     * `auto`（おまかせ）を選ぶと、覚えを消して既定に戻る。読んであるモデルなら解いて、次の送信で選んだ置き方で読み直す。
     */
    if (path === '/api/models/placement' && req.method === 'PUT') {
      const body = await readBody(req) as { ref?: unknown; option?: unknown };
      if (typeof body.ref !== 'string' || !isOptionId(body.option)) return send(res, 400, { error: 'ref と option（auto・short・long）が要ります' });
      const runtime = await this.#localRuntime();
      if (!usesGguf(runtime.id)) return send(res, 400, { error: '置き方を選べるのは、GGUF を読む動かし方のときだけです' });
      const dir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
      const found = (await runtime.list()).find((m) => m.ref === body.ref);
      if (!found) return send(res, 404, { error: `${body.ref} は手元にありません` });
      const machine = await this.#placementMachine(dir);
      const options = placementOptions(await placementModelOf(join(dir, found.ref), found.ref, found.sizeBytes), machine);
      const picked = options.find((o) => o.id === body.option);
      if (!picked) return send(res, 409, { error: 'この PC では、その置き方は選べません（動かないか、おまかせと変わりません）' });
      await setChoice(found.ref, picked.id);
      // 起動時の読み込みが走っているなら、済むのを待つ（待たないと、前の置き方で読み終えたものが残り、選んだ置き方が次の送信に効かない）
      if (this.#preloading) await this.#preloading.catch(() => undefined);
      const wasLoaded = runtime.id === 'inproc' && runtime.loaded().includes(found.ref);
      // 答えている最中のものは解かない（終わってから効く）
      const working = screenBusy(this.#session, this.#thinking, this.#prep);
      if (wasLoaded && !working) await runtime.unload(found.ref).catch(() => undefined);
      this.broadcast({ type: 'log', level: 'info', text: `${found.ref} の置き方を「${picked.label}」にしました（${picked.line}）` });
      this.broadcast({ type: 'stateChanged' });
      return send(res, 200, {
        ok: true, chosen: picked.id, label: picked.label,
        note: picked.isDefault ? '既定の置き方に戻しました。' : `「${picked.label}」で置きます。`,
        when: wasLoaded && working ? '作業中なので、立ち上げ直すか、モデルを選び直すと効きます。' : '次の送信で、この置き方で読みます。',
      });
    }

    if (path === '/api/models/newer' && req.method === 'GET') {
      // ここでも session を作らない。使っていないうえに、作ると外の
      // ツールまで立ち上がる。**新しい版が出ていないか訊くだけで、
      // そこまでしない。**
      const runtime = await this.#localRuntime();
      const installed = (await runtime.list().catch(() => [])).map((m) => m.ref);
      if (installed.length === 0) return send(res, 200, { findings: [] });
      try {
        // GGUF の名前で Ollama に訊いても、何も出ない。保存先に合わせて訊く先を変える。
        const findings = usesGguf(runtime.id)
          ? await findNewerGguf({ installed })
          : await findNewerOllama({ installed });
        return send(res, 200, { findings });
      } catch (e) {
        return send(res, 502, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (path === '/api/models/get' && req.method === 'POST') {
      // **セッションが無いなら、何も動いていない。**取ってくるために作らない。
      const live = this.#session;
      if (live && this.#busyNow(live)) {
        return send(res, 409, { error: 'いま作業中です。終わってからにしてください' });
      }
      const session = live ?? await this.session();
      const body = await readBody(req) as { id?: string };
      const id = String(body?.id ?? '');
      if (!id) return send(res, 400, { error: '名前がありません' });

      /*
       * **取っている間に二つ目を始めない。**断らずに始めていたので、二度押すと同じ `.part` へ二本が数GBずつ書き、先に終わった方が
       * 名前を付け替えると、もう一本は「GGUF として読めませんでした」で失敗と言っていた（取れているのに）。見てから記すまでに
       * 待ちを挟まない（挟むと、その間に来た二つ目も通る）
       */
      if (this.#fetching?.state === 'running') {
        return send(res, 409, { error: `いま別のモデル（${this.#fetching.id}）を取ってきています。終わってからにしてください` });
      }
      this.#startFetch(session, id);
      return send(res, 202, { started: id });
    }

    if (path === '/api/update' && req.method === 'GET') {
      // 新しい版が出ていないか見るだけ。**セッションは要らない。**
      // 見るのは製品が入っている場所。作業場（利用者のプロジェクト）を見ていたので、その上流の変更を「製品の更新」として出していた
      return send(res, 200, await checkUpdate(this.#opts.updateRoot ?? installRoot()));
    }

    if (path === '/api/update' && req.method === 'POST') {
      const session = await this.session();
      // 作業中に足元のコードを入れ替えない。
      if (this.#busyNow(session)) return send(res, 409, { error: 'いま作業中です。終わってから更新してください' });
      // 早送りするのも製品が入っている場所（作業場を早送りすると、利用者のブランチが動き、製品は新しくならない）
      const result = await applyUpdate(this.#opts.updateRoot ?? installRoot());
      return send(res, result.ok ? 200 : 409, result);
    }

    if (path === '/api/think' && req.method === 'POST') {
      const session = await this.session();
      if (this.#busyNow(session)) return send(res, 409, { error: 'いま別の作業をしています' });
      send(res, 202, { accepted: true });
      this.#thinking = true;
      void (async () => {
        try {
          // **押されたときは、断った理由も出す。**黙ると、押しても何も起きない。
          for await (const event of session.think()) this.broadcast({ type: 'thinkEvent', event });
        } catch (e) {
          this.broadcast({
            type: 'thinkEvent',
            event: { type: 'declined', reason: `考えられませんでした: ${e instanceof Error ? e.message : String(e)}` },
          });
        } finally {
          this.#thinking = false;
          this.broadcast({ type: 'stateChanged' });
          // 考えている間に順番待ちに積まれた送りを流す（見回りの考えごとと同じ。流さずにいたので、次の見回り（既定 30 秒）まで誰も拾わなかった）
          if (this.#queue.length > 0 && !this.#stopped) this.#bg(this.#maybeDrain(), '順番待ちの実行が落ちました');
        }
      })();
      return;
    }

    if (path === '/api/abort' && req.method === 'POST') {
      /*
       * **待っている承認も解く。**
       *
       * ここは `abort()` だけを呼んでいた。承認を待っている間は、止めても
       * `#pending` がそのまま残るので、**10 分経つまでどの依頼も進まない。**
       * 押した人には「■ が効かない」としか見えない。答えが無いのは許可ではない
       * ので、拒否として解く。
       */
      const dropped = this.#cancelAll();
      return send(res, 200, { ok: true, dropped });
    }

    /*
     * 待っている承認と、本体が動いているか。承認は会話によらないので、画面がどこを見ていても、欄を空にした後や
     * 出来事の流れを繋ぎ直した後に、ここから出し直す（出さないと押す口が無く、本体は 10 分待ってから断る）
     */
    if (path === '/api/approvals' && req.method === 'GET') {
      const live = this.#session;
      /*
       * `planning` は名前の無い「作業中」（計画）。画面は、見ている会話が動いておらず計画も動いていなければ止まったと読む。
       * 本体の動き全部（順番待ちの別の会話・考えごと）を返すと、見ている会話が終わっていても「作業中」から戻らなかった
       */
      return send(res, 200, {
        approvals: this.#waitingApprovals(),
        busy: screenBusy(live, this.#thinking, this.#prep),
        planning: this.#planning,
      });
    }

    if (path === '/api/approve' && req.method === 'POST') {
      const body = await readBody(req) as { id?: string; approved?: boolean; hunks?: unknown; all?: boolean };
      const waiting = this.#pending.get(String(body?.id ?? ''));
      if (!waiting) return send(res, 404, { error: 'その承認は既に終わっています' });
      const resolveIt = waiting.finish;
      // 一部だけ通すときは、通す塊の番号が来る。
      const picked = Array.isArray(body?.hunks)
        ? body.hunks.filter((n): n is number => Number.isInteger(n) && (n as number) >= 0)
        : undefined;
      // 「この依頼のあいだは訊かない」。書き込みだけに効く。
      // 書き込みの承認のときだけ受ける（画面は書き込みにしかこの押しボタンを出さないが、本体は種類を見ずに受けていた）
      const wantAll = body?.approved === true && (body as { all?: unknown }).all === true && waiting.request.kind === 'write';
      /*
       * **塊を選んでから「以降訊かない」を押せる。**
       *
       * ここは `all` を先に見て `'all'` を返していたので、**外した塊まで
       * 書かれていた**（画面は「許可（この依頼は以降訊かない）」と出す）。
       * 選んだ塊が来ているなら、それを通す側として返し、旗だけ一緒に立てる。
       */
      if (body?.approved === true && picked && picked.length > 0) {
        resolveIt(wantAll ? { hunks: picked, all: true } : { hunks: picked });
      } else if (wantAll) resolveIt('all');
      else resolveIt(body?.approved === true);
      return send(res, 200, { ok: true });
    }

    if (path === '/api/theme' && req.method === 'GET') {
      const { theme, repairs } = await loadTheme();
      return send(res, 200, {
        theme, repairs, vars: toCssVars(theme), tokens: TOKENS,
        themes: THEMES.map((t) => ({ id: t.id, name: t.name, scheme: t.scheme })),
      });
    }

    if (path === '/api/theme' && req.method === 'PUT') {
      const body = await readBodyStrict(req);
      if (body === UNREADABLE || body === null || typeof body !== 'object') return send(res, 400, { error: '本文を読めませんでした（途中で切れたか、JSON の形ではありません）。保存していません' });
      const { theme, repairs } = repairTheme(body);
      await saveTheme(theme);
      this.broadcast({ type: 'themeChanged' });
      return send(res, 200, { theme, repairs, vars: toCssVars(theme) });
    }

    if (path === '/api/theme/preset' && req.method === 'POST') {
      const raw = await readBodyStrict(req);
      if (raw === UNREADABLE) return send(res, 400, { error: '本文を読めませんでした（途中で切れたか、JSON の形ではありません）。保存していません' });
      const body = raw as { id?: string };
      if (!THEMES.some((t) => t.id === String(body?.id ?? ''))) return send(res, 400, { error: `その見た目はありません: ${String(body?.id ?? '')}` });
      const theme = baseTheme(String(body?.id ?? ''));
      await saveTheme(theme);
      this.broadcast({ type: 'themeChanged' });
      return send(res, 200, { theme, repairs: [], vars: toCssVars(theme) });
    }

    /*
     * 話せる状態か。**開いた時点で訊けるようにする。**
     *
     * ここまで、モデルが無い機械では、送って初めて 503 の一行が返っていた。
     * 開いた人からは、書いて、送って、はじめて「まだ使えません」と分かる。
     * 開いた時点で手を引く。読み込みは始めない（頼まれるまで起こさない）。
     */
    if (path === '/api/ready' && req.method === 'GET') {
      const missing = await this.#readyToThink(false).catch(
        (e: unknown) => `見に行けませんでした: ${(e as Error).message}`);
      /*
       * **「まだ読んでいない」は、使えないことではない。**
       *
       * モデルは頼まれたときに読む（立ち上げた直後に数GBを読むと、何も
       * 頼んでいないのに機械が塞がる）。その状態をここで「まだ話せません」
       * として出していたので、**モデルを置いてある機械でも、開くたびに
       * 使えないと言われる。**言われた側は、置いたはずのものを疑いに行く。
       */
      const notReady = missing === NOT_LOADED_YET ? undefined : missing;
      // 読む前に、どれをどれだけ待って読むかを言う（GPU なしで大きいときだけ）。
      const heads = missing === NOT_LOADED_YET ? await this.#headsUp().catch(() => undefined) : undefined;
      /*
       * **初めて開いた人が、その場で使い始められるようにする。**
       *
       * 既定は「この中で読む」で、GGUF が一つも無ければ話せない。
       * 「設定 → モデル で決めてください」と言うだけでは、何を置けばいいか
       * 分からない。取ってこられるもの（最初の一つ）を一緒に返し、
       * 画面は一押しで取ってこられる形で出す。
       */
      const kindNow = this.#opts.config.runtime?.kind ?? 'inproc';
      const starter = lookupCatalog(STARTER_ID);
      const canFetch = notReady && kindNow === 'inproc' && starter
        ? {
          id: starter.id, approxGB: starter.approxGB,
          fetching: this.#fetching?.state === 'running',
          // 取ってきている最中なら、最新の一言も。押しボタンにそのまま出す。
          message: this.#fetching?.state === 'running' ? this.#fetching.message : '',
          // 取ってこられなかったなら、その理由と置き方も一緒に。ログを開かなくても分かるように。
          failed: this.#fetching?.state === 'failed' ? this.#fetching.message : '',
        }
        : null;
      return send(res, 200, {
        ready: !notReady, why: notReady ?? '', heads: heads ?? '', canFetch,
        // 設定が読めなかったなら、開いた時点で言う（既定で動いていることに気づけるように）。
        configProblem: this.#opts.configProblem ?? '',
      });
    }

    if (path === '/api/config' && req.method === 'GET') {
      // **ここで落ちない。**落ちると画面は何も言わずに空欄のまま出る。
      // 利用者からは「選択肢が一つも無い」としか見えず、理由が分からない。
      try {
        return await this.#configView(res);
      } catch (e) {
        return send(res, 200, {
          path: configPath(),
          kinds: RUNTIME_KINDS.map((id) => ({ id, name: KIND_LABELS[id] })),
          kind: this.#opts.config.runtime?.kind ?? 'inproc',
          modelsDir: '',
          model: null,
          active: { kind: this.#opts.config.runtime?.kind ?? 'inproc', modelsDir: '' },
          restartNeeded: false,
          gguf: [],
          dirState: 'OK',
          error: `設定を読めませんでした: ${(e as Error).message}`,
        });
      }
    }

    /*
     * 拡張機能（docs/EXTENSIONS.md）。一覧と入り切り。保存したら、いま動いている設定にも入れる（その場で効く）。
     * 切ってある拡張機能の API は、ここより下へ行く前に 404 で返す。LAN の口（スマホ）には、拡張機能の API を出さない（`#phoneGate`）。
     */
    if (path === '/api/extensions' && (req.method === 'GET' || req.method === 'PUT')) {
      if (req.method === 'PUT') {
        const body = (await readBody(req) ?? {}) as { id?: unknown; enabled?: unknown };
        const spec = typeof body.id === 'string' ? extensionById(body.id) : undefined;
        if (!spec) return send(res, 400, { error: 'id（拡張機能の名前）が要ります' });
        if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled（true か false）が要ります' });
        await saveExtensionEnabled(spec.id, body.enabled);
        this.#opts.config.extensions = {
          ...this.#opts.config.extensions,
          [spec.id]: { ...this.#opts.config.extensions?.[spec.id], enabled: body.enabled },
        };
      }
      return send(res, 200, {
        extensions: listExtensions(this.#opts.config).map((e) => ({ id: e.id, name: e.name, description: e.description, panel: e.panel, enabled: e.enabled })),
      });
    }
    const extension = extensionForPath(path);
    if (extension) {
      if (!extensionEnabled(this.#opts.config, extension.id)) {
        return send(res, 404, { error: `拡張機能「${extension.name}」は切ってあります（設定 → 拡張機能 で入れられます）` });
      }
      if (extension.id === 'ideas') return this.#ideasApi(path, req, res);
    }

    /*
     * 確かめで押し戻された頼みを、大きいモデルに回すか。保存したら、いま動いている設定にも入れる（次の頼みから効く）。
     * `target` は、いま回すとしたらどこへ回るか（回せないなら、その理由）。切り替える前に見える。
     */
    if (path === '/api/escalate' && (req.method === 'GET' || req.method === 'PUT')) {
      if (req.method === 'PUT') {
        const body = (await readBody(req) ?? {}) as { enabled?: unknown };
        if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled（true か false）が要ります' });
        await saveEscalate(body.enabled);
        const next = { ...this.#opts.config.escalate };
        if (body.enabled) delete next.enabled; else next.enabled = false;
        if (Object.keys(next).length > 0) this.#opts.config.escalate = next; else delete this.#opts.config.escalate;
      }
      const enabled = this.#opts.config.escalate?.enabled !== false;
      const target = await this.#escalateTarget(innerCandidates(this.#session?.candidates ?? []), true).catch((e: unknown): EscalateAnswer => ({
        state: 'none', why: `調べられませんでした（${e instanceof Error ? e.message : String(e)}）`,
      }));
      return send(res, 200, {
        enabled,
        target: target.state === 'ready' ? { ready: true, label: target.label } : { ready: false, why: target.state === 'none' ? target.why : '' },
      });
    }

    /*
     * コードの作業に使うモデル（docs/CODING.md）。GET は今の選び方と、いまコードの作業をどのモデルで行うか（この PC での具合つき）。
     * PUT は { choice }（auto おまかせ・off 使わない・置いてあるモデルの名前）。保存したら、いま動いている設定にも入れる（次の頼みから効く）。
     */
    if (path === '/api/coding' && (req.method === 'GET' || req.method === 'PUT')) {
      const runtime = await this.#localRuntime();
      const models = await runtime.list().catch(() => []); // no-fake: ignore（守りだけ。inproc・llamacpp・ollama の list は読めない所を [] で返し、投げない）
      if (req.method === 'PUT') {
        const body = (await readBody(req) ?? {}) as { choice?: unknown };
        const choice = typeof body.choice === 'string' ? body.choice : '';
        if (choice !== 'auto' && choice !== 'off' && !models.some((m) => m.ref === choice)) {
          return send(res, 400, { error: 'choice（auto・off・置いてあるモデルの名前）が要ります' });
        }
        await saveCoding(choice);
        if (choice === 'auto') delete this.#opts.config.coding;
        else this.#opts.config.coding = choice === 'off' ? { enabled: false } : { model: choice };
      }
      const cfg = this.#opts.config.coding;
      const mode = codingMode(cfg);
      const got = await this.#codingTarget(innerCandidates(this.#session?.candidates ?? [])).catch((e: unknown) => ({
        pick: { state: 'keep', why: `調べられませんでした（${e instanceof Error ? e.message : String(e)}）` } as CodingPick, current: undefined as string | undefined,
      }));
      return send(res, 200, {
        choice: mode === 'named' ? cfg!.model : mode,
        models: models.map((m) => m.ref),
        state: got.pick.state,
        ...(got.pick.state === 'ready' ? { model: got.pick.ref, fit: got.pick.fit ?? '' } : {}),
        line: codingLine(got.pick, got.current),
      });
    }

    /*
     * 足しの力（答えの形を縛る・長い文の区切り読み・批評）の入り切り。GET は今の状態、PUT は { id, enabled } で 1 つ切り替える。
     * 批評は、いま批評に使える大きいモデルが在るか（無ければ理由）も返す。
     */
    if (path === '/api/abilities' && (req.method === 'GET' || req.method === 'PUT')) {
      if (req.method === 'PUT') {
        const body = (await readBody(req) ?? {}) as { id?: unknown; enabled?: unknown };
        if (!isAbilityId(body.id) || typeof body.enabled !== 'boolean') return send(res, 400, { error: 'id（shapeAnswers・longRead・critique）と enabled（true か false）が要ります' });
        await saveAbility(body.id, body.enabled);
        const next: Record<string, boolean> = { ...this.#opts.config.abilities };
        if (body.enabled === ABILITY_DEFAULT[body.id]) delete next[body.id]; else next[body.id] = body.enabled;
        if (Object.keys(next).length > 0) this.#opts.config.abilities = next; else delete this.#opts.config.abilities;
      }
      const target = await this.#escalateTarget(innerCandidates(this.#session?.candidates ?? []), true).catch((e: unknown): EscalateAnswer => ({
        state: 'none', why: `調べられませんでした（${e instanceof Error ? e.message : String(e)}）`,
      }));
      return send(res, 200, {
        abilities: ABILITY_IDS.map((id) => ({ id, label: ABILITY_LABEL[id], enabled: abilityOn(this.#opts.config.abilities, id) })),
        critic: target.state === 'ready' ? { ready: true, label: target.label } : { ready: false, why: target.state === 'none' ? target.why : '' },
      });
    }

    // 天気の既定の場所。保存したら、いま動いている設定にも入れる（立ち上げ直さずに次の問いから効く）
    if (path === '/api/location' && req.method === 'GET') {
      return send(res, 200, { location: this.#opts.config.location ?? DEFAULT_LOCATION, default: DEFAULT_LOCATION });
    }
    if (path === '/api/location' && req.method === 'PUT') {
      const body = (await readBody(req) ?? {}) as { location?: unknown };
      const place = typeof body.location === 'string' ? body.location.trim().slice(0, 60) : '';
      await saveLocation(place);
      if (place) this.#opts.config.location = place;
      else delete this.#opts.config.location;
      return send(res, 200, { location: this.#opts.config.location ?? DEFAULT_LOCATION });
    }

    if (path === '/api/config' && req.method === 'PUT') {
      return this.#saveConfig(req, res);
    }

    /*
     * ブロックでつくる画面（docs/BLOCKS.md）。向き・天気・AI に頼む。ファイルは /api/file を使う（作業場の中だけ、戻すに残る）。
     */
    if (path === '/api/blocks/direction' && req.method === 'GET') {
      // 前の「左上から右下」（diag）は「左上から右（折り返し）」（wrap）として返す。覚えた設定は壊さない
      const saved = this.#opts.config.blocksDirection;
      return send(res, 200, { direction: saved === 'diag' ? 'wrap' : (saved ?? 'ltr') });
    }
    if (path === '/api/blocks/direction' && req.method === 'PUT') {
      const body = (await readBody(req) ?? {}) as { direction?: unknown };
      // diag は前の名前。受けたら wrap として覚える
      const asked = body.direction === 'diag' ? 'wrap' : body.direction;
      const dir = typeof asked === 'string' && ['ltr', 'ttb', 'wrap'].includes(asked) ? asked : '';
      if (!dir) return send(res, 400, { error: '向きは ltr・ttb・wrap のどれかです' });
      await saveBlocksDirection(dir);
      this.#opts.config.blocksDirection = dir;
      return send(res, 200, { direction: dir });
    }
    if (path === '/api/blocks/weather' && req.method === 'POST') {
      const body = (await readBody(req) ?? {}) as { place?: unknown; day?: unknown };
      const place = typeof body.place === 'string' && body.place.trim() ? body.place.trim().slice(0, 60) : (this.#opts.config.location ?? DEFAULT_LOCATION);
      const day = body.day === 0 ? '今日' : body.day === 2 ? 'あさって' : '明日';
      try {
        // 会話と同じく、取り直すたびに時間切れを延ばす（8・16・32 秒）。全体は画面が待てる 1 分の内に収める
        const got = await fetchLiveWithRetry(new WeatherSource({ location: () => place }), `${day}の${place}の天気`, AbortSignal.timeout(58_000));
        if (!got) return send(res, 200, { error: '天気を取れませんでした（予報が返りませんでした）' });
        const word = /天気は([^、（]+)/.exec(got.answer)?.[1] ?? '';
        return send(res, 200, { text: got.answer, rain: /雨|雪/.test(word) });
      } catch (e) {
        return send(res, 200, { error: `天気を取れませんでした: ${(e as Error).message}` });
      }
    }
    if (path === '/api/blocks/ask' && req.method === 'POST') {
      const body = (await readBody(req) ?? {}) as { prompt?: unknown; system?: unknown };
      const prompt = typeof body.prompt === 'string' ? body.prompt.slice(0, 8000) : '';
      if (!prompt.trim()) return send(res, 400, { error: '頼みが空です' });
      const missing = await this.#readyToThink(false).catch((e: unknown) => `見に行けませんでした: ${(e as Error).message}`);
      if (missing) return send(res, 200, { error: missing === NOT_LOADED_YET ? 'モデルをまだ読んでいません（会話で一度話しかけると読みます）' : missing });
      const session = await this.session();
      if (this.#busyNow(session)) return send(res, 200, { error: 'いま作業中です。終わってから動かしてください' });
      let text = '';
      try {
        for await (const ev of session.orchestrator.run({
          candidates: session.candidates,
          system: typeof body.system === 'string' ? body.system.slice(0, 8000) : '短く日本語で答えてください。',
          messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 1024,
        }, AbortSignal.timeout(120_000))) {
          if (ev.type === 'text') text += ev.delta;
          else if (ev.type === 'failed') return send(res, 200, { error: ev.error.message });
        }
      } catch (e) {
        return send(res, 200, { error: (e as Error).message });
      }
      return send(res, 200, { text: text.trim() });
    }



    if (path === '/api/info' && req.method === 'GET') {
      // cmd の窓でしか見られなかったものを、画面から見られるようにする。
      // 版が分からないまま検証すると、古いものを新しいと思って確かめてしまう。
      const v = await currentVersion();
      return send(res, 200, {
        version: describeVersion(v),
        // 読んでいる最中なら、その名前と経った秒数。画面はこれを帯に出す。
        // 流れの合図だけだと、繋ぐ前に流れた分は見えない（起動時の読み込みで実際にそうなる）。
        ...(this.#loading
          ? { loading: { ref: this.#loading.ref, seconds: Math.round((steadyNow() - this.#loading.since) / 1000) } }
          : {}),
        node: process.version,
        // 立ち上げ直したかを画面が見分けるため（止まる途中の古い本体から頁を読み直さない）
        pid: process.pid,
        // 二つ目の起動が、動いている本体を見分けるための名前（同じ口に別のものが居るときに開き直さない）
        app: 'AdaptiveAIStudio',
        platform: `${process.platform} ${process.arch}`,
        portable: isPortable(),
        productRoot: productRoot(),
        home: aasHome(),
        stateDir: stateDir(),
        /*
         * **見ている場所を言う。既定を言わない。**
         *
         * ここは `modelsDir()`（AAS_HOME の下の既定）を返していた。設定で
         * `runtime.modelsDir` を変えていると、画面が言う場所と、読みにいく場所が
         * 食い違う。言われた場所へ置いた人は、押しても何も出てこない
         * （**ブラウザで落として置く道**が、これで塞がる）。
         * 読むのと同じ決め方にする（`/api/models` と同じ）。
         */
        modelsDir: this.#opts.config.runtime?.modelsDir ?? modelsDir(),
        binDir: binDir(),
        url: this.#url,
        runtime: this.#opts.config.runtime?.kind ?? '未設定',
        // 外の道具（MCP）。繋がらなかったものを黙らせない。
        mcp: this.#session
          ? describeServers(this.#session.mcpClients)
          : '（最初の依頼のときに立ち上がります）',
        // 決めていなくても、この中で読んでいるなら「いま読んでいるもの」を出す。
        // 「—」だけだと、動いているのに何も無いように見える。
        /*
         * **いま動かしているものを出す。**
         *
         * 固定していなければ、名前は答えてみるまで決まらない（速い方へ乗り換える）。
         * 分からないからと「—」を出していたので、答えの札に名前が出ているのに
         * 足元は空、という形になっていた。**答えたのなら、もう分かっている。**
         * 一度も答えていないうちは「—」のまま（まだ何も動かしていない）。
         */
        model: this.#opts.config.runtime?.model
          ?? (this.#runtime?.id === 'inproc' ? this.#runtime.loaded()[0] : undefined)
          ?? (this.#lastAnswered || undefined)
          ?? '—',
        // **なぜそれなのかも出す。**速い方へ勝手に乗り換える作りなので、
        // 名前だけ出しても「いつのまにか変わっている」に見える。
        why: this.#session?.modelReason ?? '',
        // ネットワークの送り口を通しているか。画面は「ネットワーク（動かし方 · 中のモデル）」と出す
        // 最初の頼みまでは会話の本体がまだ無い。中で使うモデルがあれば（まだ読んでいなくても）、そのときも network を通す（Session が必ず先頭に置く）
        network: this.#session
          ? isNetworkModel(this.#session.candidates[0])
          : await this.#readyToThink(false).then((m) => m === undefined || m === NOT_LOADED_YET, () => false),
      });
    }

    if (path === '/api/restart' && req.method === 'POST') {
      const session = this.#session;
      // 本体を組む前の支度（最初の送りでモデルを読んでいる間）と順番待ちも作業中に数える（本体が無いので塞がっていないと見て止め、
      // 受け付けた依頼がやり残しにも残らずに消えた）
      if ((session && this.#busyNow(session)) || this.#prep > 0 || this.#queue.length > 0) {
        return send(res, 409, { error: 'いま作業中です。終わってから立ち上げ直してください' });
      }
      // 起こし直してもらえない入口では、**止めない**。止めると誰も起こさない。
      if (!this.#opts.onRestart) {
        return send(res, 501, {
          error: 'この入口からは立ち上げ直せません。'
            + '窓を閉じて、AdaptiveAIStudio を開き直してください。',
        });
      }
      const relaunches = this.#opts.relaunches === true;
      this.broadcast({ type: 'log', level: 'info', text: '立ち上げ直します' });
      send(res, 200, { restarting: true, relaunches });
      // 返事を出し切ってから止める。先に止めると、押した側に何も返らない。
      setTimeout(() => this.#opts.onRestart?.(), 200).unref?.();
      return;
    }

    if (path === '/api/quit' && req.method === 'POST') {
      const session = this.#session;
      if (!this.#opts.onQuit) return send(res, 501, { error: 'この入口からは終了できません' });
      // 「終了」は必ず効く。作業中なら、承認待ちを拒否で解き、作業と子の処理を止めてから終わる
      // （作業中に 409 で断ると、承認待ちのまま終われなかった。記録の書き出しは stop() が行う）
      const busy = (session && this.#busyNow(session)) || this.#prep > 0 || this.#queue.length > 0;
      // 誰が終了を頼んだかを記録に残す（作業の途中で本体が止まったとき、画面からか・別のプログラムからかを後から言えるように）
      this.broadcast({ type: 'log', level: 'info', text: `終了を頼まれました（${String(req.headers['user-agent'] ?? '名乗りなし').slice(0, 80)}）` });
      if (busy) {
        // スマホの頼みは、止める前に「本体が止まった」と書く（終了は、その頼みを人が止めたのではない。起こし直したあと本体が続ける。
        // 書かずに止めると、■ と同じ「人が止めた」になり、やり残しにも書かず、起こし直しても続けなかった。docs/PHONE.md の「続き」）
        await this.#requests?.shutdown();
        this.#cancelAll();
        this.broadcast({ type: 'log', level: 'warn', text: '作業中の依頼を止めて終了します' });
      } else this.broadcast({ type: 'log', level: 'info', text: '終了します' });
      send(res, 200, { quitting: true });
      // 返事を出し切ってから止める
      setTimeout(() => this.#opts.onQuit?.(), 200).unref?.();
      return;
    }

    if (path === '/api/report' && req.method === 'GET') {
      return send(res, 200, { report: this.#report ?? null });
    }

    if (path === '/api/report' && req.method === 'POST') {
      if (this.#report?.state === 'running') return send(res, 409, { error: 'いま、まとめています' });
      this.#bg(this.#makeReport(), '報告のまとめが落ちました');
      return send(res, 202, { started: true });
    }

    if (path === '/api/commands' && req.method === 'GET') {
      const list = await listCommands(this.#workRoot());
      return send(res, 200, {
        commands: list.map((c) => ({ name: c.name, description: c.description, source: c.source, ...(c.path ? { path: c.path } : {}) })),
      });
    }

    if (path === '/api/jobs' && req.method === 'GET') {
      // 裏で動いているもの。開いた瞬間に、いまの状態が分かる（流れを遡らない）。
      return send(res, 200, { jobs: this.#jobs() });
    }

    if (path === '/api/logs' && req.method === 'GET') {
      // 最近の記録。画面のログのパネルが開いたときに取り直す。`after` より新しい分だけも取れる。
      // 数でない値は 0 から（NaN だと何とも比べられず、黙って空の一覧を返していた）
      const afterRaw = Number(url.searchParams.get('after') ?? '0');
      const after = Number.isFinite(afterRaw) ? afterRaw : 0;
      return send(res, 200, { lines: this.#recentLogs.filter((l) => l.seq > after) });
    }

    if (path === '/api/changes' && req.method === 'GET') {
      // 書き換えたファイル。画面の「変更したファイル」のパネルが、開いたときに取り直す。
      return send(res, 200, { files: [...this.#changes.values()] });
    }

    /*
     * スマホから出した頼みの記録（docs/PHONE.md の「頼み」）。出すのは `/api/send` に `request: true` を付けて送る（道は会話と同じ）。
     * ここは見る口と、一つだけ止める口。PC の画面の口からも同じものが見える。
     */
    if (path === '/api/requests' && req.method === 'GET') {
      const requests = this.#requests;
      if (!requests) return send(res, 503, { error: 'まだ立ち上げの途中です' });
      const id = url.searchParams.get('id');
      // 本体がやり残しとして続ける頼みには `resumes` が付く（スマホは「待ち」と見せ、「止める」で続きをやめられる）
      const resuming = await this.#resumingRequests();
      if (id === null) {
        const list = requests.summaries(resuming);
        return send(res, 200, { requests: list, open: list.filter((e) => e.state === 'waiting' || e.state === 'working' || e.resumes).length });
      }
      const one = isRequestId(id) ? requests.get(id) : undefined;
      if (!one) return send(res, 404, { error: 'その頼みはありません（古いものは一覧から外れます）' });
      return send(res, 200, { request: { ...one, ...(requests.resumes(one.id, resuming) ? { resumes: true } : {}) } });
    }

    if (path === '/api/requests/stop' && req.method === 'POST') {
      const requests = this.#requests;
      if (!requests) return send(res, 503, { error: 'まだ立ち上げの途中です' });
      const body = await readBody(req) as { id?: unknown };
      const one = isRequestId(body?.id) ? requests.get(body.id) : undefined;
      if (!one) return send(res, 404, { error: 'その頼みはありません' });
      const head = one.text.split('\n')[0]?.slice(0, 60) ?? '';
      if (one.state === 'done' || one.state === 'stopped') {
        // 本体が手が空いたら続ける頼み（起こし直した・落ちた・確かめが通らなかった）は、続きをやめる。それ以外は、もう終わっている
        const resuming = await this.#resumingRequests();
        const now = requests.get(one.id) ?? one;
        // 読む間に続きが走り出していたら（作業中に戻った）、走っている頼みとして止める（下へ）
        if (now.state === 'done' || now.state === 'stopped') {
          // ここから続きをやめたと覚える（`#withdrawn` に入れる）までは await を挟まない（見回りは、続きを始める直前に同期でそれを見る）
          const continuing = this.#continuingRequest() === one.id;
          if (!continuing && !requests.resumes(one.id, resuming)) return send(res, 409, { error: 'その頼みは、もう終わっています', state: now.state });
          this.#withdrawn.add(one.id);
          requests.stopResuming(one.id);
          /*
           * 続きを支度している・別の会話で走らせている（段に割った続きは、いま載っている会話で走るので、頼みは作業中に戻らない）。
           * 支度の側は始める直前に `#withdrawn` を見てやめる。走っていれば止める（続きを流している間、本体はその続きしか走らせていない。
           * 支度の間は本体の手を押さえているので、走っているものは無く、止めても何も起きない）
           */
          if (continuing) this.#session?.abortMain();
          await this.#dropResumes(one.id);
          this.broadcast({ type: 'log', level: 'info', text: `スマホから、頼みの続きをやめました: ${head}` });
          return send(res, 200, { ok: true, state: requests.get(one.id)?.state ?? now.state });
        }
      }
      let dequeued = false;
      if (one.state === 'waiting') {
        // 順番待ちから外す。同じ会話の同じ文を一つだけ（ほかの順番待ちには触らない）
        const at = this.#queue.findIndex((q) => q.conversationId === one.conversationId && q.text.slice(0, one.text.length) === one.text);
        if (at >= 0) {
          this.#queue.splice(at, 1);
          dequeued = true;
          this.broadcast({ type: 'queue', waiting: this.#queue.length });
          this.broadcast({ type: 'log', level: 'info', text: `スマホから、順番待ちの頼みを取り消しました: ${head}` });
        }
      }
      requests.askStop(one.id, { dequeued });
      // 走っていれば止める。まだ走り出していない（読み込みの途中）なら、走り出した所で止める（`broadcast` が見る）
      const stopping = one.state === 'working' ? this.#stopRun(one.conversationId) : false;
      if (stopping) this.broadcast({ type: 'log', level: 'info', text: `スマホから、頼みを止めました: ${head}` });
      return send(res, 200, { ok: true, state: requests.get(one.id)?.state ?? one.state });
    }

    if (path === '/api/tasks' && req.method === 'GET') {
      // running は動いているものの名前の一覧（同じ名前は二重に回さない）。
      return send(res, 200, { tasks: TaskRunner.list(), running: this.#tasks.running });
    }

    if (path === '/api/task' && req.method === 'POST') {
      const body = await readBody(req) as { name?: string };
      const name = String(body?.name ?? '');
      const refused = this.#tasks.start(name);
      if (refused) return send(res, refused.includes('ありません') ? 400 : 409, { error: refused });
      this.#jobsChanged();
      // モデルが答えている最中に回すと、どちらも遅くなる（CPU は一つ）。
      // 診断の側は CPU を譲る（tasks.ts）。黙って遅くなるより、そう言う。
      const live = this.#session;
      if ((live && this.#busyNow(live)) || this.#preloading) {
        this.broadcast({ type: 'task', name, text: '（モデルが動いている最中です。診断は CPU を譲るので、いつもより時間がかかります）\n' });
      }
      return send(res, 200, { started: name });
    }

    if (path === '/api/task' && req.method === 'DELETE') {
      // 名前を渡せばそれだけ止める。渡さなければ全部（今までどおり）。
      const name = url.searchParams.get('name');
      return send(res, 200, { stopped: this.#tasks.stop(name ?? undefined) });
    }

    // 作業場の中身。**横の板に出すため。**どこで何を触っているのかが
    // 見えないまま指示を書くのは、暗い所で手探りをするのと同じ。
    /*
     * 画面の中でファイルを開いて、直して、保存する。
     *
     * ここまでは「ファイルは指示を通してだけ触る」と決めていた。触るのは
     * モデルで、人は見るだけ、という作りは、**直したい一行のために依頼を
     * 書かせる。**Cursor はその場で直せる。並べて劣る所を、そのまま残さない。
     *
     * 手で直したものも、モデルが直したものと同じ扱いにする。戻り先に残し、
     * 差分を「変更したファイル」へ出す。
     */
    if (path === '/api/file' && req.method === 'GET') {
      const asked = url.searchParams.get('path') ?? '';
      const real = await resolveInside(this.#workRoot(), asked);
      if (!real) {
        // 中を指しているが無い（404）のと、外を指している（400）のは別のこと。
        const lexical = relative(this.#workRoot(), resolvePath(this.#workRoot(), asked));
        const inside = asked !== '' && !isAbsolute(asked) && !outsideRel(lexical);
        // 綴りは中でも、辿ると外へ出る（外を指すリンク越し）なら、外と言う（在るのに「ありません」と言っていた）
        const viaLink = inside && await stat(resolvePath(this.#workRoot(), asked)).then(() => true, () => false);
        return inside && !viaLink
          ? send(res, 404, { error: 'そのファイルはありません' })
          : send(res, 400, { error: '作業場の外は開けません' });
      }
      const info = await stat(real).catch(() => undefined);
      if (!info || !info.isFile()) return send(res, 404, { error: 'そのファイルはありません' });
      if (info.size > EDIT_MAX_BYTES) {
        return send(res, 413, { error: `大きすぎて画面では開けません（${Math.round(info.size / 1024)} KB。上限 ${EDIT_MAX_BYTES / 1024} KB）` });
      }
      const bytes = await readFile(real);
      // 途中に NUL があるものは文字のファイルではない。開いても壊すだけ。全体を見る（「戻す」の判じ方 `contentOf` と同じ線）。
      if (bytes.includes(0)) return send(res, 415, { error: '文字のファイルではないので、画面では開けません' });
      /*
       * **utf8 でないもの（Shift_JIS 等）も開かない。**化けた字で開いて保存すると、直した一行の外まで
       * 全部が化けた字で書き戻される（「戻す」の記録も同じ化けた字なので、戻しても元に戻らない）。
       */
      const text = contentOf(bytes);
      if (typeof text !== 'string') {
        return send(res, 415, { error: 'utf8 ではないので、画面では開けません（化けた字で保存すると壊れるため）。AI に読ませれば、その文字コードで読みます' });
      }
      // どの作業場から読んだか。画面は預かりの鍵と保存に使う（作業場を変えたあとで、前の作業場の直しを書かせない）。
      return send(res, 200, { path: asked, content: text, bytes: info.size, stamp: stampOf(text), root: this.#workRoot() });
    }

    if (path === '/api/file' && req.method === 'PUT') {
      const body = await readBody(req) as { path?: unknown; content?: unknown; stamp?: unknown; root?: unknown; absent?: unknown; confirmProtected?: unknown };
      const asked = typeof body?.path === 'string' ? body.path : '';
      const content = typeof body?.content === 'string' ? body.content : undefined;
      // 開いたときの stamp。送ってきたときだけ見る（持っていない相手は今までどおり）。
      const stamp = typeof body?.stamp === 'string' ? body.stamp : undefined;
      if (!asked || content === undefined) return send(res, 400, { error: 'path と content が要ります' });
      /*
       * **開いたあとで作業場が変わっていたら、書かない。**名前だけで書くと、前の作業場で直したものが
       * 新しい作業場の同じ名前のファイルへ入る（同じ中身なら stamp も同じなので、stamp では止まらない）。
       */
      if (typeof body?.root === 'string' && body.root !== this.#workRoot()) {
        return send(res, 409, { error: '開いたあとで作業場が変わりました。前の作業場のファイルの直しなので、保存しません（直しは預かっています。開き直してください）', moved: true });
      }
      /*
       * **まだ無いファイルも書ける。**
       *
       * `resolveInside` は実体（realpath）で比べるので、まだ無い道は必ず「外」になり、
       * 新しいファイルを保存すると「作業場の外には書けません」と嘘を言っていた。
       * 無い道は、在る所まで遡って実体を見る（`realSafeResolve`。モデル側の write_file と同じ）。
       */
      const real = await this.#writablePath(asked);
      if (!real) return send(res, 400, { error: '作業場の外には書けません' });
      if (await this.#isLinkAt(asked)) return send(res, 400, { error: `リンク越しには書きません: ${asked}（実体を開いて直してください）` });
      const reserved = windowsReserved(asked);
      if (reserved) return send(res, 400, { error: reserved });
      const guarded = await this.#guardProtected(asked, body?.confirmProtected === true);
      if (guarded) return send(res, guarded.status, guarded.body);
      const session = this.#session;
      if (session && (this.#busyNow(session) || session.lock.held)) {
        return send(res, 409, { error: 'いま作業中です。終わってから保存してください' });
      }
      let beforeBytes: Buffer | undefined;
      try {
        beforeBytes = await readPrior(real);
      } catch (e) {
        // 在るのに読めないものを「新しいファイル」として書かない。「戻す」に「前は無かった」と残り、戻すと消していた
        return send(res, 409, { error: `いまの中身を読めないので、保存しません（${(e as Error).message}）` });
      }
      const beforeContent = beforeBytes === undefined ? undefined : contentOf(beforeBytes);
      // utf8 でないファイルには書かない（開く口が断っているので、ここへ来るのは画面を通らない呼び出しだけ）。
      if (beforeContent !== undefined && typeof beforeContent !== 'string') {
        return send(res, 415, { error: beforeBytes!.includes(0)
          ? '文字のファイルではないので、画面から書きません（壊さないため）'
          : 'utf8 ではないファイルには、画面から書きません（壊さないため）' });
      }
      const before = beforeContent;
      /*
       * **黙って上書きさせない。**
       *
       * 画面で直している最中に AI が同じファイルを書くと、ファイルは AI の版、
       * 欄は人の版、という二つに割れる。保存は先に書いた方を**何も言わずに
       * 消していた**（人が保存すれば AI の直しが消える）。開いたときの stamp と
       * 今の中身が違うなら、断る。どうするかは画面で選ばせる。
       */
      // 開いたあとで消されていたら、黙って作り直さない（錠の後で消えたときと同じく、消されたと言う）。
      if (stamp !== undefined && before === undefined) {
        return send(res, 409, {
          error: '開いたあとで、このファイルは別の所で消されました。画面で、作り直すか選んでください',
          conflict: true, path: asked, gone: true,
        });
      }
      /*
       * 「消されたので、自分の版で作り直す」は、無いはずだという前提で送る（`absent`）。stamp を外して送っていたので、その間に
       * AI が同じ名前で作った中身を、確かめずに上書きしていた
       */
      if (body?.absent === true && before !== undefined) {
        return send(res, 409, {
          error: '消されたあとで、同じ名前のファイルが別の所で作られました。画面で、どちらを残すか選んでください',
          conflict: true, path: asked, content: before, stamp: stampOf(before),
        });
      }
      if (stamp !== undefined && before !== undefined && stampOf(before) !== stamp) {
        return send(res, 409, {
          error: '開いたあとで、このファイルは別の所で変わりました（AI の書き換えなど）。'
            + '画面で、どちらを残すか選んでください',
          conflict: true, path: asked, content: before, stamp: stampOf(before),
        });
      }
      /*
       * **書けたら、新しい stamp を返す。**
       *
       * ここは返していなかったので、画面は**開いたときの stamp を持ったまま**に
       * なり、続けて二度目を保存すると「別の所で変わりました（AI の書き換えなど）」と
       * 断られていた。嘘だし、直すたびに押し直させることになる（押して実測）。
       */
      if (before === content) return send(res, 200, { saved: false, path: asked, stamp: stampOf(content) });
      const { added, removed } = await this.#writeByHand(asked, real, before, content, `手で直した: ${asked}`);
      return send(res, 200, { saved: true, path: asked, added, removed, stamp: stampOf(content) });
    }

    /*
     * Tab 補完。
     *
     * エディタで手が止まったら、前後を渡して続きを数行もらう。
     * **読み込んでいないモデルを、補完のために読みに行かない**（数GBを
     * 読むのに何分もかかる。それは頼まれたときにやる）。作業中も出さない
     * （同じモデルを取り合う）。一度に一つだけ。上限で諦めて、そこまでを返す。
     */
    if (path === '/api/complete' && req.method === 'POST') {
      const body = await readBody(req) as { path?: unknown; prefix?: unknown; suffix?: unknown };
      const asked = typeof body?.path === 'string' ? body.path : '';
      const prefix = typeof body?.prefix === 'string' ? body.prefix : '';
      const suffix = typeof body?.suffix === 'string' ? body.suffix : '';
      if (!asked) return send(res, 400, { error: 'path が要ります' });
      const missing = await this.#readyToThink(false).catch((e: unknown) => `見に行けませんでした: ${(e as Error).message}`);
      if (missing) return send(res, 200, { text: '', why: missing === NOT_LOADED_YET ? 'モデルをまだ読んでいません（一度話しかけると読みます）' : missing });
      const session = await this.session();
      if (this.#busyNow(session)) return send(res, 200, { text: '', why: '作業中です' });
      if (this.#completing) return send(res, 200, { text: '', why: '前の補完を待っています' });
      this.#completing = true;
      const ac = new AbortController();
      const giveUp = setTimeout(() => ac.abort(), UiServer.COMPLETE_WAIT_MS);
      let raw = '';
      let model = '';
      try {
        const input = buildCompletionInput(asked, prefix, suffix);
        for await (const ev of session.orchestrator.run({
          candidates: session.candidates, system: input.system, messages: input.messages,
          temperature: 0, maxTokens: 96,
        }, ac.signal)) {
          if (ev.type === 'text') raw += ev.delta;
          else if (ev.type === 'done') model = ev.modelId;
          else if (ev.type === 'failed') return send(res, 200, { text: '', why: ev.error.message });
          // 空行が来たら、そこで切って待たない。
          if (/\n\s*\n/.test(raw)) ac.abort();
        }
      } catch (e) {
        if (!ac.signal.aborted) return send(res, 200, { text: '', why: (e as Error).message });
      } finally {
        clearTimeout(giveUp);
        this.#completing = false;
      }
      return send(res, 200, { text: cleanCompletion(prefix, raw), model });
    }

    /*
     * 当てた変更を、塊ごと・行ごとに戻す。
     *
     * 「戻す」は 1 ターンまるごとしか戻せなかった。半分は良くて半分は要らない、
     * が扱えない。Cursor は当てたあとに Reject できる。差分の札から、
     * その塊・その行だけを戻す。
     */
    if (path === '/api/revert' && req.method === 'POST') {
      const body = await readBody(req) as { path?: unknown; diff?: unknown; picks?: unknown; confirmProtected?: unknown };
      const asked = typeof body?.path === 'string' ? body.path : '';
      const diff = typeof body?.diff === 'string' ? body.diff : '';
      const picks = Array.isArray(body?.picks)
        ? body.picks.filter((p): p is RevertPick => typeof p === 'object' && p !== null && typeof (p as { hunk?: unknown }).hunk === 'number')
        : [];
      if (!asked || !diff || picks.length === 0) return send(res, 400, { error: 'path・diff・picks が要ります' });
      // 前が utf8 で読めない中身だった差分は、中身の代わりに仮の一行を持つ。当てるとその文字が書かれる。
      if (diff.split('\n').some((l) => l.startsWith('-') && OPAQUE_LINE.test(l.slice(1)))) {
        return send(res, 409, { error: 'utf8 で読めない中身だったので、差分からは戻せません（履歴の「戻す」で戻してください）' });
      }
      // 別の作業場で出た差分は当てない（作業場を変えたあとで、前の作業場の差分を同じ名前のファイルへ当てていた）
      const from = this.#diffRoots.get(diffKey(asked, diff));
      if (from !== undefined && from !== this.#workRoot()) {
        return send(res, 409, { error: 'この差分は別の作業場で出たものなので、いまの作業場には当てません', moved: true });
      }
      const real = await resolveInside(this.#workRoot(), asked);
      if (!real) return send(res, 400, { error: '作業場の外には書けません' });
      if (await this.#isLinkAt(asked)) return send(res, 400, { error: `リンク越しには書きません: ${asked}（実体の差分から戻してください）` });
      const guardedRevert = await this.#guardProtected(asked, body?.confirmProtected === true);
      if (guardedRevert) return send(res, guardedRevert.status, guardedRevert.body);
      const session = this.#session;
      if (session && (this.#busyNow(session) || session.lock.held)) {
        return send(res, 409, { error: 'いま作業中です。終わってから戻してください' });
      }
      let currentBytes: Buffer | undefined;
      try {
        currentBytes = await readPrior(real);
      } catch (e) {
        return send(res, 409, { error: `いまの中身を読めないので、戻しません（${(e as Error).message}）` });
      }
      if (currentBytes === undefined) return send(res, 404, { error: 'そのファイルはもうありません' });
      const current = contentOf(currentBytes);
      // utf8 でないファイルを文字として書き戻すと、戻した行の外まで化けた字になる。
      if (typeof current !== 'string') {
        return send(res, 415, { error: `${currentBytes.includes(0) ? '文字のファイルではない' : 'utf8 ではない'}ので、行ごとには戻せません。「戻す」の一覧から丸ごと戻してください` });
      }
      /*
       * **CRLF のファイルは LF に揃えて当て、元の改行に戻して書く。**AI の書き込みは差分を LF で作り、ファイルは CRLF のまま書く
       * （`matchLineEndings`）。そのまま当てると行の末の `\r` で一致せず、Windows の普通のファイルでは塊ごとの「戻す」が必ず
       * 「その後に中身が変わっている」で断られていた。そのまま当たるものは今までどおり（改行の混ざったファイルを揃え直さない）
       */
      let after = revertLines(current, diff, picks);
      if (after === undefined && current.includes('\r\n')) {
        const lf = revertLines(toLf(current), diff.replace(/\r(?=\n|$)/g, ''), picks);
        if (lf !== undefined) after = lf === toLf(current) ? current : matchLineEndings(lf, current);
      }
      if (after === undefined) {
        return send(res, 409, { error: 'その後に中身が変わっているので、この差分では戻せません（エディタで直してください）' });
      }
      if (after === current) return send(res, 200, { reverted: false, path: asked });
      const { added, removed } = await this.#writeByHand(asked, real, current, after, `戻した: ${asked}`,
        '差分を出したあとで、このファイルは別の所で変わりました（AI の書き換えなど）。差分を開き直してから戻してください');
      return send(res, 200, { reverted: true, path: asked, added, removed });
    }

    /*
     * 道を OS で開く。
     *
     * 画面に道は出ていたが、開いて確かめる手が無く、打ち直すか貼り直すかしか
     * 無かった。開けるのは**このプログラムが使っている場所の中**だけ（作業場・モデル・
     * 記録・プログラム）。外の道を渡されても開かない（画面の口は、よその頁から
     * 叩けないようにしてあるが、それでも何でも開く口は作らない）。
     */
    if (path === '/api/open' && req.method === 'POST') {
      const body = await readBody(req) as { path?: unknown };
      const asked = typeof body?.path === 'string' ? body.path.trim() : '';
      if (!asked) return send(res, 400, { error: 'path が要ります' });
      if (foreignPath(asked) || !isAbsolute(asked)) return send(res, 400, { error: `この機械の絶対の道だけ開けます: ${asked}` });
      let real: string;
      try { real = await realpath(asked); } catch { return send(res, 404, { error: `ありません: ${asked}` }); }
      const roots = await Promise.all([
        this.#workRoot(), this.#opts.config.runtime?.modelsDir ?? modelsDir(), stateDir(), aasHome(), productRoot(), installRoot(),
      ].map((r) => realpath(r).catch(() => undefined)));
      const within = (root: string) => {
        const rel = relative(root, real);
        return rel === '' || !outsideRel(rel);
      };
      if (!roots.some((r) => r !== undefined && within(r))) {
        return send(res, 403, { error: '開けるのは、このプログラムが使っている場所（作業場・モデル・記録・プログラム）の中だけです' });
      }
      const isDir = (await stat(real)).isDirectory();
      const { command, args } = revealCommand(process.platform, real, isDir);
      if (!this.#opts.opener && !canRun(command)) {
        return send(res, 501, { error: `この機械には開く命令（${command}）がありません。道をコピーして、手で開いてください` });
      }
      try {
        await (this.#opts.opener ?? revealWithOs)(command, args);
      } catch (e) {
        return send(res, 500, { error: `開けませんでした: ${(e as Error).message}` });
      }
      return send(res, 200, { opened: real, dir: isDir });
    }

    /*
     * 横の一覧から、ファイル・フォルダを作る。
     *
     * 作る道が無かった。エディタで新しい名前を保存しても「作業場の外」と断られ、
     * 画面からは一つも作れなかった。ファイルは空で作って、戻り先（undo）に
     * 「元々無かった」と控える（戻せば消える）。フォルダは戻り先に載らない
     * （空のフォルダを消すだけなので、消し方は普通のファイル操作に任せる）。
     */
    if (path === '/api/files/new' && req.method === 'POST') {
      const body = await readBody(req) as { path?: unknown; kind?: unknown; confirmProtected?: unknown };
      const asked = typeof body?.path === 'string' ? body.path.trim().replace(/\\/g, '/') : '';
      const kind = body?.kind === 'dir' ? 'dir' : body?.kind === 'file' ? 'file' : undefined;
      if (!asked || !kind) return send(res, 400, { error: 'path と kind（file か dir）が要ります' });
      if (asked.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
        return send(res, 400, { error: `その名前では作れません: ${asked}` });
      }
      const real = await this.#writablePath(asked);
      if (!real) return send(res, 400, { error: '作業場の外には作れません' });
      if (await this.#isLinkAt(asked)) return send(res, 400, { error: `そこにはリンクがあります: ${asked}` });
      const reservedNew = windowsReserved(asked);
      if (reservedNew) return send(res, 400, { error: reservedNew });
      const guardedNew = await this.#guardProtected(asked, body?.confirmProtected === true);
      if (guardedNew) return send(res, guardedNew.status, guardedNew.body);
      const session = this.#session;
      if (session && (this.#busyNow(session) || session.lock.held)) {
        return send(res, 409, { error: 'いま作業中です。終わってから作ってください' });
      }
      // 見られないのを「無い」と読まない（フォルダなら、既に在るのに「作った」と返していた）
      const there = await stat(real).then(() => true, (e: unknown) => (isAbsent(e) ? false : e as Error));
      if (there instanceof Error) return send(res, 409, { error: `そこを確かめられません: ${asked}（${there.message}）` });
      if (there) return send(res, 409, { error: `既にあります: ${asked}` });
      if (kind === 'dir') {
        await mkdir(real, { recursive: true });
        this.broadcast({ type: 'stateChanged' });
        return send(res, 200, { created: asked, kind });
      }
      await this.#writeByHand(asked, real, undefined, '', `作った: ${asked}`, `既にあります: ${asked}`);
      return send(res, 200, { created: asked, kind });
    }

    if (path === '/api/files' && req.method === 'GET') {
      // **会話の土台を組まない。**組むとモデルの用意まで要ることになり、
      // モデルが無い機械では、ただの一覧が 500 で返る。
      const root = this.#workRoot();
      const asked = url.searchParams.get('path') ?? '';
      try {
        /*
         * **その機械のものでない道を、名前として作らない。**
         *
         * `C:\\Users\\...` のような Windows の道を linux で `resolve` すると、
         * 絶対の道ではなく**そういう名前のフォルダ**になる。無ければ作る、が
         * ここで効いて、いま居る所に `C:\\Users\\...` という名前のフォルダが
         * 出来た（実際に作った）。作った本人にも、何が起きたか分からない。
         */
        if (foreignPath(this.#opts.config.agent?.root)) {
          return send(res, 400, {
            error: `作業場に、この機械のものでない道が書かれています: ${this.#opts.config.agent?.root}\n`
              + '設定の agent.root を、この機械の道に直してください。',
          });
        }
        // **無ければ作る。**入れた版の既定（根の下の work）は初回には無い。
        // 会話を始める前に横の板が一覧を読むので、そこで
        // 「そんな場所は無い」が出る。開いた瞬間に赤が出るのが、いちばん困る。
        await mkdir(root, { recursive: true }).catch(() => { /* 作れないなら listDir が言う */ });
        /*
         * **前の作業場の中の道で訊かれたら、根を出す。**
         *
         * 画面は開いている場所（`filesAt`）を持っている。作業場を変えると
         * その道は新しい作業場の外になるので、ここで断っていた。画面には
         * 赤い字が出て、一覧は前のまま。**変えたのに変わっていないように見える。**
         * 外を出すわけではない（根の一覧を出すだけ）ので、断る理由が無い。
         */
        let at = asked;
        let got;
        try {
          got = await listDir(root, asked);
        } catch (e) {
          if (asked === '') throw e;
          // 根へ戻すのは、作業場の外か、もう無いときだけ。読めない（権限・掴まれている）ものを黙って根の一覧にすり替えると、
          // 押したフォルダが開かずに根が出て、なぜかが分からなかった
          const outside = /作業場の外/.test((e as Error).message);
          if (!outside && !isAbsent(e)) {
            return send(res, 409, { error: `そのフォルダを読めません（${(e as NodeJS.ErrnoException).code ?? (e as Error).message}）`, unreadable: true });
          }
          at = '';
          got = await listDir(root, '');
        }
        // `total` は切る前の数。画面は「ほかに N 件」を出す。
        return send(res, 200, { root, path: at, entries: got.entries, total: got.total });
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
    }

    /*
     * 探す。
     *
     * **画面には、探す口が一つも無かった。**モデルは `search_text` を持って
     * いるのに、使う側は「あの文字がどこに在るか」を見る手段が無い。
     * 開いて直すための画面として、これは無いと使えない。
     *
     * 探すのはツールと同じ処理（`searchText`）。二度書くと、片方だけ直る日が来る。
     * 打ち切ったことも、大きすぎて開いていないことも、そのまま画面へ渡す
     * （**見ていない分を、無かったことにしない**）。
     */
    if (path === '/api/search' && req.method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      if (!q) return send(res, 400, { error: '探す文字がありません。' });
      const at = url.searchParams.get('path') ?? '.';
      const found = await searchText(this.#workRoot(), q, at || '.', AbortSignal.timeout(20_000));
      if (found.error) return send(res, 400, { error: found.error });
      return send(res, 200, {
        query: q, path: at,
        hits: found.hits, capped: found.capped,
        walkCapped: found.walkCapped, walkDeep: found.walkDeep === true, walkDots: found.walkDots ?? 0,
        tooBig: found.tooBig, unreadable: found.unreadable,
        failed: found.failed ?? 0, unreadableDirs: found.unreadableDirs ?? 0, aborted: found.aborted === true,
      });
    }

    // 会話。**残してあるものを出して、開き直せるようにする。**
    if (path === '/api/conversations' && req.method === 'GET') {
      // 会話の保存先が読めない（権限・掴まれている）のを、「一つも無い」と見せない。理由（符丁）を返して画面に出す
      let list: Awaited<ReturnType<Conversations['list']>> = [];
      let total = 0;
      let listError: string | undefined;
      try {
        list = await this.#conversations.list();
        // **一覧を見ただけでは作らないし、勝手に開きもしない。**
        // どれも開いていない状態がトップで、そこから書けば新しい会話になる。
        // **出していない分を、黙って隠さない。**古いものは消えていない。
        total = await this.#conversations.count();
      } catch (e) {
        listError = `会話の保存先を読めません（${(e as NodeJS.ErrnoException).code ?? '理由不明'}）。少し置いてから開き直してください`;
      }
      // 在るのに読めなかった会話は、「古いので出していない」に混ぜない
      const unreadable = listError ? 0 : this.#conversations.lastUnreadable;
      return send(res, 200, {
        current: this.#conversationId ?? null, running: this.#runningId ?? null,
        // 動いている会話の全部（本体と、横で並べて走らせているもの）。一覧の「動いています」はこちらで付ける。
        runningAll: [...(this.#runningId ? [this.#runningId] : []), ...this.#side.keys()],
        list, total, hidden: Math.max(0, total - list.length - unreadable), unreadable,
        ...(listError ? { listError } : {}),
        // 消して、まだ戻せるもの（立ち上げ直すと本当に消える）。新しい順。
        // 読めなくても、生きている会話の一覧まで道連れにしない（画面は一覧ごと出さなくなる）。読めないことは言う
        ...await this.#conversations.trashList().then(
          (trash) => ({ trash }),
          (e: unknown) => ({ trash: [], trashError: `消した会話を読めません（${(e as Error).message}）` }),
        ),
      });
    }

    if (path === '/api/conversations' && req.method === 'POST') {
      const session = this.#session;
      /*
       * **「新しい会話」は、トップへ戻ること。**ここでは作らない。
       *
       * 押すたびに作っていたので、書かずに閉じた分だけ空の見出しが並んだ。
       * 会話が要るのは最初の一言が来たときで、そこで作れば見出しも
       * その一言から付く（`#currentConversation`）。
       */
      this.#conversationId = undefined;
      // 動いている間は本体に触らない（見ている所だけトップへ）。横で走る会話は本体の履歴に触らないので数えない。
      if (session && !this.#mainBusy(session)) {
        // 書き直しを待つ間も「手が塞がっている」ことにする（その隙に来た送りが、同じ分を二重に書く・入れ替えた後の本体を走らせる）
        this.#prep += 1;
        try {
          await this.#flushBeforeLeaving(session);
          session.reset();
          this.#loadedId = undefined;
          this.#saved = 0;
        } finally {
          this.#prep -= 1;
        }
        // 書き直しの間に積まれた送りを流す（流さないと、見回りが来るまで誰も拾わない）
        if (this.#queue.length > 0 && !this.#stopped) this.#bg(this.#maybeDrain(), '順番待ちの実行が落ちました');
      }
      this.broadcast({ type: 'conversations' });
      return send(res, 200, { current: null, messages: [], running: this.#runningId ?? null });
    }

    // 段取り。**どこまで進んだかを、常に見えるところに置く。**
    // 一段ずつ進むので、見えないと「止まっている」のか
    // 「一段ずつ進んでいる」のかが区別できない。
    if (path === '/api/goals' && req.method === 'GET') {
      // 読めないのを「段取りなし」と見せない（無いだけを空にする）
      let list;
      try {
        list = await this.#goals.list({ strict: true });
      } catch (e) {
        return send(res, 200, { list: [], error: `段取りの記録を読めません（${(e as Error).message}）` });
      }
      return send(res, 200, {
        list: list.map((g) => ({
          id: g.id,
          request: g.request,
          progress: progressOf(g),
          steps: g.steps.map((st) => ({ instruction: st.instruction, state: st.state, attempts: st.attempts })),
        })),
        stride: await this.#stride.all(),
      });
    }

    // やり残しの控え。**見えないところで動かさない。**
    // 知らないうちに作業場が変わるのが、いちばん怖い。見えて、やめられること。
    if (path === '/api/unfinished' && req.method === 'GET') {
      // 読めないのを「やり残しなし」と見せない（無いだけを空にする）
      let list;
      try {
        list = await this.#unfinished.list({ strict: true });
      } catch (e) {
        return send(res, 200, { list: [], error: `やり残しの記録を読めません（${(e as Error).message}）` });
      }
      // 立ち上げてからやめて、まだ戻せるもの（新しい順）。記憶・会話と同じく、立ち上げ直す前の分は並べない。
      // 並べられなかったら、訳を言う（空の「戻す」を、「やめたものは無い」と見せない）。抱えているものの一覧は、そのまま返す
      const canceled = await this.#unfinished.canceledSince(this.#sinceBoot())
        .catch((e: unknown) => `やめたものを並べられません（${e instanceof Error ? e.message : String(e)}）`);
      return send(res, 200, {
        list: list.map((u) => ({
          id: u.id,
          request: u.request,
          why: u.why,
          whyText: whyText(u.why),
          attempts: u.attempts,
          nextAt: u.nextAt,
          running: u.id === this.#resuming,
        })),
        ...(typeof canceled === 'string' ? { canceled: [], error: canceled } : { canceled }),
      });
    }

    if (path === '/api/unfinished' && req.method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      if (!id) return send(res, 400, { error: 'id がありません' });
      await this.#unfinished.cancel(id, { byUser: true });
      await this.#settleGoals();
      this.broadcast({ type: 'unfinished' });
      return send(res, 200, { canceled: id });
    }

    // やめたやり残しを戻す（押し間違え）。元の依頼の文は、やり残しの記録にしか残っていない
    if (path === '/api/unfinished/reopen' && req.method === 'POST') {
      const body = await readBody(req) as { id?: unknown };
      if (typeof body?.id !== 'string' || body.id.length === 0) return send(res, 400, { error: 'id がありません' });
      // 走っている回の最中は戻さない。やめたときに段取りを閉じているので、その回の終わりが「片づいた」と取り違える
      if (this.#resuming === body.id) return send(res, 409, { error: 'いま走っている回が終わってから戻してください' });
      let got;
      try {
        got = await this.#unfinished.reopen(body.id);
      } catch (e) {
        return send(res, 500, { error: `やり残しの記録を読めませんでした（${(e as Error).message}）` });
      }
      if (got === 'full') return send(res, 409, { error: `やり残しが上限（${MAX_OPEN} 件）まで溜まっているので、戻していません`, gone: true });
      if (got === 'gone') return send(res, 404, { error: 'やめたものの中にありません（記録を畳んだ後は戻せません）', gone: true });
      if (got === 'duplicate') return send(res, 409, { error: '同じ依頼を、やめた後にもう一度やり残しに入れています。二つにしないよう、戻していません', gone: true });
      // スマホの頼みの続きを戻したなら、続きをやめたという覚え（`#withdrawn`）も外す（外さないと、戻したのに見回りが始める直前でまたやめる）
      const back = (await this.#unfinished.list().catch(() => [] as Unfinished[])).find((u) => u.id === body.id);
      if (back?.requestId) this.#withdrawn.delete(back.requestId);
      this.broadcast({ type: 'unfinished' });
      return send(res, 200, { reopened: body.id });
    }

    /*
     * 戻せるようにする。
     *
     * **手元の小さいモデルは、間違った直しを当てる。**そのとき利用者に
     * できることが「自分で書き戻す」しか無いなら、任せられない。
     * git があってもコミット前は戻せないし、git の無い環境もある。
     */
    if (path === '/api/undo' && req.method === 'GET') {
      // 戻せるものの一覧は、ファイルから読める。**セッションは要らない。**
      // ここは画面が開いた直後に読む所（横の一覧に出る）。
      await this.#retireIfRootMoved();
      const undo = this.#session?.undo ?? new UndoStore(this.#workRoot(), join(stateDir(), 'undo'));
      // 読めなくても 500 にしない（画面は前に描いた古い一覧を出したままになる）。空の一覧と、読めないことを返す
      return send(res, 200, await undo.list().then(
        (list) => ({ list }),
        (e: unknown) => ({ list: [], error: (e as Error).message }),
      ));
    }

    if (path === '/api/undo' && req.method === 'POST') {
      const body = await readBody(req) as { id?: unknown; latest?: unknown; force?: unknown };
      const id = typeof body?.id === 'string' ? body.id : '';
      if (!id) return send(res, 400, { error: 'id がありません' });
      // 画面が見ていた一番新しい戻り先（古い一覧のまま戻させない）と、後から変わったファイルがあっても戻すか
      const latest = typeof body?.latest === 'string' ? body.latest : undefined;
      const force = body?.force === true;
      const session = await this.session();
      // 動いている最中に戻すと、書いている途中のものと噛み合わない。
      if (this.#busyNow(session)) {
        return send(res, 409, { error: 'いま作業中です。終わってから戻してください' });
      }
      // 「戻す」も作業場を書く。錠を通す（会話ごとに走らせる段でも、書いている依頼と混ざらない）。
      // 札は一回ごとに作る（同じ名前だと二度押しの二つ目も通り、先に終わった方が錠を外してしまう）。
      const owner = `hand:${++this.#handSeq}`;
      if (!session.lock.tryAcquire(owner)) {
        return send(res, 409, { error: 'いま AI が作業場に書いています。終わってから戻してください' });
      }
      let done: Awaited<ReturnType<typeof session.undo.restore>>;
      try {
        done = await session.undo.restore(id, { ...(latest !== undefined ? { latest } : {}), force });
      } catch (e) {
        if (e instanceof UndoStale) return send(res, 409, { error: e.message, stale: true });
        if (e instanceof UndoConflict) return send(res, 409, { error: e.message, conflict: e.paths });
        session.handChanged(); // 途中まで書き戻したかもしれない。作業前の結果は使えない
        throw e;
      } finally {
        session.lock.release(owner);
      }
      if (!done) return send(res, 404, { error: 'その戻り先はもうありません' });
      session.handChanged();
      this.broadcast({
        type: 'log', level: 'info',
        text: done.points > 1
          ? `${done.paths.length} 件のファイルを戻しました（${done.points} 回ぶん）: ${done.paths.join(', ')}`
          : `${done.paths.length} 件のファイルを戻しました: ${done.paths.join(', ')}`,
      });
      // 戻せなかった道と、片づけられなかった戻り先を黙らない（戻ったつもりで半分だけ戻った作業場を見せない）。
      // log は既定の画面には出ないので、返事にも載せて押した画面が出す
      const warnings = restoreWarnings(done, { withFailed: true });
      for (const text of warnings) this.broadcast({ type: 'log', level: 'warn', text });
      /*
       * **戻したことを、開いている画面へ配る。**
       *
       * ここまで配っていたのは一覧の作り直し（`undo`）だけだったので、
       * エディタは**戻す前の中身のまま**「保存してあります」と出していた
       * （画面を押して実測）。書き込んだときと同じ形で差分を配れば、
       * エディタは読み直し、直している最中なら帯で断る。
       */
      for (const c of done.changed) {
        const diff = unifiedDiff(c.path, c.before ?? '', c.after ?? '');
        const { added, removed } = diffStat(diff);
        this.broadcast({
          type: 'session',
          event: { type: 'diff', path: c.path, diff, added, removed, created: c.before === undefined },
        });
      }
      this.broadcast({ type: 'undo' });
      return send(res, 200, { paths: done.paths, points: done.points, failed: done.failed, warnings });
    }

    if (path === '/api/conversations/select' && req.method === 'POST') {
      const body = await readBody(req) as { id?: unknown };
      const id = typeof body?.id === 'string' ? body.id : '';
      if (!ID_SHAPE.test(id)) return send(res, 400, { error: '会話の名前が正しくありません' });
      /*
       * 無い会話（別のタブで消した）へは切り替えない。無い会話の読みは空として返るので、切り替えて打った分が消した会話の行き先
       * （`trash/`）へ書かれ、次に立ち上げたときに片づけで消えていた。読めないだけの会話は下で扱う
       */
      const missing = await this.#conversations.head(id).then(() => false, (e: unknown) => isAbsent(e));
      if (missing) return send(res, 404, { error: 'この会話はありません（消されています。消した会話は「戻す」から戻せます）', gone: true });
      const session = this.#session;
      const loaded = await this.#conversations.load(id, { tailBytes: UiServer.RESTORE_TAIL })
        .then((m) => ({ m }), (e: unknown) => ({ error: e as Error }));
      // 読めない会話。本体に載っている会話なら、手元の履歴のまま続ける（空で上書きしない）。載っていなければ切り替えない
      const keepHere = 'error' in loaded && session !== undefined && this.#loadedId === id;
      if ('error' in loaded && !keepHere) {
        return send(res, 409, { error: `この会話の記録を読めません（${loaded.error.message}）` });
      }
      if ('error' in loaded) {
        this.broadcast({ type: 'log', level: 'warn', text: `この会話の記録を読めません（${loaded.error.message}）。本体に載っている分で続けます` });
      }
      const past = 'error' in loaded ? [...(session?.history ?? [])] : loaded.m;
      // 画面へ返す中身（押し直しで書き直した・書けなかったときは、本体の今の履歴に合わせる）
      let shown = past;
      // **動いている間も切り替えられる。**見るだけなら本体には触らない。
      // 手が空いているなら、その場で本体にも載せる。
      this.#conversationId = id;
      // 横で走っている会話は本体に載せない（横の走者が自分の履歴を持っている。終われば残す）。
      if (session && !this.#mainBusy(session) && !this.#side.has(id)) {
        // 書き直しを待つ間も「手が塞がっている」ことにする（トップへ戻る所と同じ）
        this.#prep += 1;
        try {
          if (this.#loadedId !== id) {
            await this.#flushBeforeLeaving(session);
            session.restore(past);
            this.#loadedId = id;
            this.#saved = past.length;
          } else if (this.#saved < session.history.length) {
            // 載っている会話を押し直した。書けていない分を先に書き、それでも書けなければファイルの中身で上書きしない
            // （前はファイルから読み直して、書き直し待ちのやりとりを黙って消した）
            await this.#persist(session);
            const fresh = this.#saved >= session.history.length && !keepHere
              ? await this.#conversations.load(id, { tailBytes: UiServer.RESTORE_TAIL }).catch(() => undefined)
              : undefined;
            if (fresh) {
              session.restore(fresh);
              this.#saved = fresh.length;
              shown = fresh;
            } else {
              // 画面にも手元の履歴を出す（ファイルの中身だけを出すと、書けていないやりとりが見えない）
              shown = [...session.history];
            }
          } else if (!keepHere) {
            session.restore(past);
            this.#saved = past.length;
          }
        } finally {
          this.#prep -= 1;
        }
        if (this.#queue.length > 0 && !this.#stopped) this.#bg(this.#maybeDrain(), '順番待ちの実行が落ちました');
      }
      this.broadcast({ type: 'conversations' });
      return send(res, 200, {
        current: id, messages: shown, running: this.#runningId ?? null,
        inFlight: this.#inFlightFor(id), approvals: this.#waitingApprovals(),
      });
    }

    // 見出しを付け替える。**消して作り直させない。**
    if (path === '/api/conversations/title' && req.method === 'POST') {
      const body = await readBody(req) as { id?: unknown; title?: unknown };
      const id = typeof body?.id === 'string' ? body.id : '';
      if (!ID_SHAPE.test(id)) return send(res, 400, { error: '会話の名前が正しくありません' });
      if (typeof body?.title !== 'string') return send(res, 400, { error: '見出しがありません' });
      const renamed = await this.#conversations.rename(id, body.title)
        .then((t) => ({ title: t }), (e: unknown) => ({ error: e as Error }));
      // 無い会話は 404。読めなかった理由の文にはファイルの道が入るので、そのまま画面へ返さない
      if ('error' in renamed && isAbsent(renamed.error)) return send(res, 404, { error: 'この会話はありません（消されています）' });
      if ('error' in renamed) return send(res, 400, { error: '見出しを付け替えられませんでした' });
      this.broadcast({ type: 'conversations' });
      return send(res, 200, { id, title: renamed.title });
    }

    if (path === '/api/conversations' && req.method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      if (!ID_SHAPE.test(id)) return send(res, 400, { error: '会話の名前が正しくありません' });
      const session = this.#session;
      /*
       * 走っている会話・順番待ちの会話・本体に載ったまま動いている会話は消さない。見ている会話（`#conversationId`）だけを
       * 見ていたので、動いている間に別の会話を開いてから、動いている方を消せた。終わった答えが消した名前へ書かれて、
       * 見出しの無い切れ端の会話ができていた。
       */
      const busy = session !== undefined && this.#mainBusy(session);
      if ((busy && (id === this.#conversationId || id === this.#loadedId)) || id === this.#runningId
        || this.#side.has(id) || this.#queue.some((q) => q.conversationId === id) || this.#preparingFor.has(id)) {
        return send(res, 409, { error: 'いま作業中です。消すのは、終わってからにしてください' });
      }
      // 消している間は本体の手を押さえる（その間に来た送りが、まだ在る会話を見て通り、消し終えた会話へ走った）
      this.#prep += 1;
      try {
        await this.#conversations.remove(id);
      } finally {
        this.#prep -= 1;
        this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました');
      }
      // 見ている会話を消したら、見ている所だけトップへ。本体を空にするのは、消した会話が本体に載っているときだけ（下）。
      // 前は本体に別の会話が載っていても空にし、その会話の書けていないやりとりまで黙って消した
      if (id === this.#conversationId) this.#conversationId = undefined;
      // 本体に載っている会話を消したら、載せたままにしない（次に載せた名前へ書く道が、消した会話へ書く）
      if (id === this.#loadedId) {
        this.#loadedId = undefined;
        this.#saved = 0; // 空にした履歴と合わせる（残したままだと、次に書く分の切り出しがずれる）
        this.#session?.reset();
      }
      this.broadcast({ type: 'conversations' });
      return send(res, 200, { removed: id });
    }

    // 消した会話を戻す（押し間違え）。立ち上げ直すまでは `trash/` に在る
    if (path === '/api/conversations/restore' && req.method === 'POST') {
      const body = await readBody(req) as { id?: unknown };
      if (typeof body?.id !== 'string' || !ID_SHAPE.test(body.id)) return send(res, 400, { error: '会話の名前が正しくありません' });
      const got = await this.#conversations.restore(body.id);
      if (got === 'gone') return send(res, 404, { error: '戻せる会話がありません（立ち上げ直すと、消した会話は本当に消えます）', gone: true });
      // 別のタブで戻した。戻っているので、失敗ではない
      if (got === 'already') return send(res, 200, { restored: body.id, already: true });
      this.broadcast({ type: 'conversations' });
      // 同じ名前が在ったときは、別の名前で戻している
      return send(res, 200, { restored: got.id });
    }

    if (path === '/api/conversations/messages' && req.method === 'GET') {
      const id = url.searchParams.get('id') ?? '';
      if (!ID_SHAPE.test(id)) return send(res, 400, { error: '会話の名前が正しくありません' });
      // **画面へ 16MB を投げない。**丸ごと返すと、開いた瞬間に固まる
      // （半年続けた会話で JSON が 5.5MB になった）。後ろから読む。
      // 無い（消された）会話を空の会話として返さない。読めない会話の理由に、ファイルの道を入れない（`/select` と同じ答え方）
      const lookup = await this.#conversations.head(id).then(() => undefined, (e: unknown) => e as NodeJS.ErrnoException);
      if (lookup && isAbsent(lookup)) return send(res, 404, { error: 'この会話はありません（消されています。消した会話は「戻す」から戻せます）', gone: true });
      if (lookup) return send(res, 503, { error: `この会話の記録を読めません（${lookup.code ?? '理由不明'}）。少し置いてからもう一度開いてください` });
      const shown = await this.#conversations.load(id, { tailBytes: UiServer.RESTORE_TAIL });
      return send(res, 200, { id, messages: shown, inFlight: this.#inFlightFor(id), approvals: this.#waitingApprovals() });
    }

    /*
     * 外の道具（MCP）。GitHub をここから繋げるようにする。
     *
     * 合言葉は**保存先の .env** に書く（設定ファイルには名前だけ）。
     * 値は返さない。**入っているかどうか**だけを返す。
     */
    if (path === '/api/mcp' && req.method === 'GET') {
      const servers = Object.entries(this.#opts.config.mcp?.servers ?? {}).map(([name, spec]) => {
        const client = this.#session?.mcpClients.find((c) => c.name === name);
        const wants = Object.values(spec.envFrom ?? {});
        // 遠くに繋ぐものは、見出しの名前も「要る合言葉」に数える。
        const heads = Object.values(spec.headersFrom ?? {});
        return {
          name,
          command: spec.url ?? `${spec.command ?? ''} ${(spec.args ?? []).join(' ')}`.trim(),
          remote: spec.url !== undefined,
          enabled: spec.enabled !== false,
          // 合言葉は名前だけ。値は決して出さない。
          secrets: [...wants, ...heads].map((from) => ({ name: from, set: process.env[from] !== undefined })),
          // 遠くに繋ぐものは、立ち上げるものが要らない。
          canRun: spec.url !== undefined || (spec.command !== undefined && canRun(spec.command)),
          running: client?.running ?? false,
          // 立ち上げの途中（繋がったか・繋がらなかったかが、まだ決まっていない）。無いと、その間を「つながりませんでした: 理由は不明」と出す
          starting: client !== undefined && isStarting(client),
          // 配る数で数える（検問所で止めたツールは配らない。繋がり具合の表示と同じ数にする）
          tools: client ? deliverableCount(client) : 0,
          // 既定の組・設定の `tools` で絞って、配っていない数
          withheld: client?.withheld.length ?? 0,
          failure: client?.failure ?? null,
          // 理由から分かる次の手（トークンを入れ直す・ネットワークを確かめる）。理由だけ出して、手は読む人に考えさせていた
          hint: client?.failure ? connectHint(client.failure, spec) ?? null : null,
          // **まだ試していない**のと、**試して駄目だった**のは違う。
          // 一緒にすると「つながりませんでした（理由は不明）」になる（実際になった）。
          tried: client !== undefined,
        };
      });
      return send(res, 200, { servers, envPath: join(aasHome(), '.env') });
    }

    /**
     * 繋ぎ先の見本帳。**形が決まっているものは、こちらが持っておく。**
     * 値は返さない（要る合言葉の名前と、入っているかどうかだけ）。
     */
    if (path === '/api/mcp/catalog' && req.method === 'GET') {
      const have = this.#opts.config.mcp?.servers ?? {};
      return send(res, 200, {
        // **元から入っているものは、繋ぐ先に並べない。**
        // 並べると、自前で持っている機能を npm 経由で入れ直させることになる。
        builtin: BUILTIN.map((b) => ({ id: b.id, name: b.name, about: b.about, tools: [...b.tools] })),
        entries: CATALOG.map((e) => ({
          id: e.id,
          name: e.name,
          about: e.about,
          remote: e.url !== undefined,
          hasLocal: e.local !== undefined || e.command !== undefined,
          // 同梱してある GitHub のツールは node で直に起こす（npm は要らない）。カタログの既定（npx）のまま「npm が要る」と出していた
          needsNpx: e.id === 'github-local' ? githubLaunch().command === 'npx' : needsNpx(e),
          unverified: e.unverified === true,
          retired: e.retired ?? null,
          connected: have[e.id] !== undefined,
          secrets: (e.secrets ?? []).map((sec) => ({
            env: sec.env, about: sec.about, where: sec.where ?? null, hint: sec.hint ?? null,
            set: (process.env[sec.env] ?? '').trim() !== '',
          })),
        })),
      });
    }

    /**
     * 見本帳から一つ繋ぐ。
     *
     * 名前を一つ言えば繋がる。合言葉が要るものは、それだけ受け取る
     * （保存先の .env に書く。設定にも画面にも、値は出さない）。
     */
    if (path === '/api/mcp/connect' && req.method === 'POST') {
      const body = await readBody(req) as {
        id?: unknown; secrets?: unknown; enabled?: unknown; prefer?: unknown;
      };
      const entry = typeof body?.id === 'string' ? findEntry(body.id) : undefined;
      if (!entry) return send(res, 404, { error: `見本帳にありません: ${String(body?.id ?? '')}` });

      const given = (body?.secrets ?? {}) as Record<string, unknown>;
      const secrets: Record<string, string> = {};
      for (const [k, v] of Object.entries(given)) if (typeof v === 'string') secrets[k] = v;

      // 中身は会話からの道と同じものを使う。二つに書くと、片方だけ直る。
      const prefer = body?.prefer === 'local' ? 'local' as const : undefined;
      const got = await connectService(entry.id, {
        root: this.#workRoot(), secrets, enabled: body?.enabled !== false,
        ...(prefer ? { prefer } : {}),
      });
      if (!got.ok) return send(res, 400, { error: got.error ?? '繋げませんでした' });

      /*
       * **書いたものを、そのまま動いている設定にも入れる。**
       *
       * ここは `specFrom(entry, …)` でもう一度組み立てていた。カタログの既定は
       * `npx -y …` なので、`github-local`（同梱してあるものを node で直に起こす）
       * を繋ぐと、**ファイルは node 直起動、動いている側は npx** になる。
       * npx の無い機械では、立ち上げ直すまで繋がらない。
       * 書いた側（`connectService`）が返す spec を使う。
       */
      const spec = got.spec ?? specFrom(entry, { root: this.#workRoot(), ...(prefer ? { prefer } : {}) });
      this.#opts.config.mcp = {
        ...this.#opts.config.mcp,
        servers: {
          ...this.#opts.config.mcp?.servers,
          [entry.id]: { ...spec, enabled: body?.enabled !== false },
        },
      };

      /*
       * **畳まずに、その場で足す。**
       *
       * ここは「手が空いているときだけ」セッションを畳んでいた。外のツールは
       * セッションを組むときにだけ立ち上がるので、**作業中に押すと、そのセッションの
       * 間ずっと繋がらない。**しかも返事には一言も無い。
       * いまは足す口（`session.services`）が在るので、畳まずに起こす。
       */
      let live: string | undefined;
      /*
       * 押した答えに、繋がったか・なぜ駄目かを返す（画面は verify を付けて頼む）。
       *
       * ここは設定に書いて「次の依頼のときから使えます」と返すだけだった。トークンが違っても、外へ出られなくても同じ文で、
       * 分かるのは次に頼んだときだった。動いているセッションが無ければ一度だけ起こして確かめ、在ればそこへ足した結果を返す。
       * トークンがまだ足りないときは試さない（足りないと分かっているものを起こして「起こせませんでした」と言わない）。
       */
      let test: ConnectTest | undefined;
      const verify = (body as { verify?: unknown } | undefined)?.verify === true;
      const lacking = got.missing.length > 0;
      const now = this.#session;
      if (now && body?.enabled !== false && !(verify && lacking)) {
        const up = await now.services.onConnected?.(entry.id, spec as McpServerSpec);
        live = up === false ? '起こせませんでした（立ち上げ直すと繋がることがあります）' : undefined;
        if (verify && up === true) {
          const client = now.mcpClients.find((c) => c.name === entry.id);
          const remote = (spec as McpServerSpec).url !== undefined;
          test = client ? connectedTest(client, remote) : { ok: true, tools: 0, remote };
        } else if (verify && up === false) {
          // 足せなかった理由は、もう一度だけ起こして聞く（足す口は、繋がったかどうかしか返さない）
          test = await probeService(entry.id, spec as McpServerSpec);
          if (test.ok) test = { ok: false, remote: test.remote, failure: live!, hint: 'アプリを立ち上げ直してから、もう一度「繋ぎ直す」を押してください。' };
          else live = undefined; // 理由が分かったので、理由のほうを出す
        }
      } else if (verify && !lacking && body?.enabled !== false) {
        test = await probeService(entry.id, spec as McpServerSpec);
      }
      return send(res, 200, {
        id: got.id, path: got.path, missing: got.missing, notes: got.notes,
        ...(live ? { note: live } : {}),
        ...(test ? { test } : {}),
      });
    }

    /** 繋いだものを外す。設定から消すだけで、合言葉は残す。 */
    if (path === '/api/mcp/connect' && req.method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      const servers = { ...this.#opts.config.mcp?.servers };
      // 自分の持ち物だけを見る（`constructor`・`toString` は継いだもので、在ると見ていた）
      if (!Object.hasOwn(servers, id)) return send(res, 404, { error: `繋いでいません: ${id}` });
      delete servers[id];
      const got = await disconnectService(id);
      // 設定を書き換えられなかった（壊れている・読めない）なら、外したと言わない。動いている設定からも外さない
      // （外すと、画面は外れたと言うのに、次に立ち上げるとまた繋がる）。path が無いのは、書き換えで断られたとき
      if (!got.ok && got.path === undefined) return send(res, 400, { error: got.error ?? '外せませんでした' });
      // 繋ぐ側と同じく、畳まずにその場で止める。作業中でも効く。
      this.#session?.services.onDisconnected?.(id);
      // 待つ間に別のタブが繋いだ分を消さないよう、今の設定から外す（待つ前に写した入れ物を書き戻していた）
      const now = { ...this.#opts.config.mcp?.servers };
      delete now[id];
      this.#opts.config.mcp = { ...this.#opts.config.mcp, servers: now };
      return send(res, 200, { id, removed: true });
    }

    /** GitHub を繋ぐ。合言葉を保存先へ書き、設定に一つ足す。 */
    if (path === '/api/mcp/github' && req.method === 'POST') {
      const body = await readBody(req) as { token?: unknown; enabled?: unknown };
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      const enabled = body?.enabled !== false;
      try {
        if (token) await writeEnvValue(join(aasHome(), '.env'), 'GITHUB_TOKEN', token);
        // 書いたものを、この場でも使えるようにする（立ち上げ直しを待たせない）。
        if (token) process.env.GITHUB_TOKEN = token;
        // **npx に頼らない。**npx は npm に付いてくるが、入れる版には node
        // しか入っていない。`-y` は毎回ネットから取ってくるので、外へ出られない
        // 機械では動かない。つまり「GitHub と繋ぐ」は口があるだけで、
        // **一度も繋がらなかった。**同梱してあるなら、それを直に起こす。
        const launch = githubLaunch();
        const at = await saveMcpServer('github', {
          command: launch.command,
          args: launch.args,
          envFrom: { GITHUB_PERSONAL_ACCESS_TOKEN: 'GITHUB_TOKEN' },
          enabled,
        });
        // **いまの土台を畳む。**外の道具は土台を組むときに立ち上がるので、
        // 畳まないと、繋いだのに次も繋がらない。会話は残してあるので続きから話せる。
        const live = this.#session;
        if (live && !this.#busyNow(live)) await this.#retireSession(live);
        // いま動いている設定にも入れる。次の依頼から使える。
        this.#opts.config.mcp = {
          ...this.#opts.config.mcp,
          servers: {
            ...this.#opts.config.mcp?.servers,
            github: {
              command: launch.command,
              args: launch.args,
              envFrom: { GITHUB_PERSONAL_ACCESS_TOKEN: 'GITHUB_TOKEN' },
              enabled,
            },
          },
        };
        return send(res, 200, {
          path: at,
          // **値は返さない。**入っているかどうかだけ。
          tokenSet: process.env.GITHUB_TOKEN !== undefined,
          // **起こせるかどうかを、そのまま返す。**
          // npx が在るかを見ていたので、同梱してあっても「無い」と言い、
          // 同梱していなくても npx さえ在れば「在る」と言っていた。
          canRun: launch.why === undefined,
          ...(launch.why ? { note: launch.why } : {}),
          restartNeeded: this.#session !== undefined,
        });
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
    }

    if (path === '/api/state' && req.method === 'GET') {
      const state = await collectState(this.#opts.config);
      // 忘れて戻せるもの。本体が手元に持っている分（立ち上げ直すと消える）なので、ファイルからは読めない
      const session = this.#session;
      return send(res, 200, { ...state, memoryForgotten: session ? this.#forgotten.list(session.memory.era) : [] });
    }

    /**
     * 覚え違いを消す。
     *
     * **人が消せない記憶は、溜まる一方になる。**重みで下げるだけでは、
     * 「そもそも間違っている」ものが残り続ける。
     */
    if (path === '/api/memory' && req.method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      const session = this.#session;
      if (!session) return send(res, 409, { error: 'まだ土台がありません。一度何か送ってください' });
      const r = await forgetAndSave(session.memory, this.#forgotten, id);
      if (!r.ok) return send(res, r.status, { error: r.error });
      this.broadcast({ type: 'stateChanged' });
      return send(res, 200, { id, title: r.title, forgotten: true });
    }

    if (path === '/api/memory/restore' && req.method === 'POST') {
      const body = await readBody(req) as { id?: unknown };
      if (typeof body?.id !== 'string') return send(res, 400, { error: '戻す覚えの番号がありません' });
      const session = this.#session;
      // セッションを作り直すと記憶も読み直すので、前のセッションで忘れた分は戻せない（押しても戻らない口を残さない）
      if (!session) return send(res, 409, { error: '忘れた後にセッションが変わったので、戻せません', gone: true });
      const r = await restoreAndSave(session.memory, this.#forgotten, body.id);
      if (!r.ok) return send(res, r.status, { error: r.error, gone: r.gone === true });
      this.broadcast({ type: 'stateChanged' });
      return send(res, 200, { id: r.id, title: r.title, restored: true });
    }

    if (path === '/api/events/seq' && req.method === 'GET') return send(res, 200, { seq: this.#eventSeq });

    if (path === '/api/events') {
      // 流れを開くのは GET だけ。止めた後に来たものは開かない（止めるときに閉じる一覧から漏れ、閉じられずに残っていた）
      if (req.method !== 'GET') return send(res, 405, { error: 'GET で開いてください' });
      if (this.#stopped) return send(res, 503, { error: '止めています' });
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': つながりました\n\n');
      // 抜けた分を渡し直してから一覧に入れる（同じ流れの中で続けて書くので、間に出来事が割り込まない）。
      // 繋ぎ直しは Last-Event-ID、最初に開くときは ?since=（画面が立ち上げの前に取った番号）
      const since = Number(req.headers['last-event-id'] ?? new URL(req.url ?? '/', 'http://x').searchParams.get('since') ?? NaN);
      if (Number.isInteger(since) && since >= 0 && since < this.#eventSeq) {
        const oldest = this.#recent[0]?.id ?? this.#eventSeq + 1;
        // 溜めた分より前から抜けているなら、渡し直せない。全部を取り直すよう言う
        if (since + 1 < oldest) res.write(`data: ${JSON.stringify({ type: 'stateChanged', resync: true })}\n\n`);
        for (const e of this.#recent) if (e.id > since) res.write(e.line);
      }
      this.#clients.add(res);
      req.on('close', () => this.#clients.delete(res));
      return;
    }

    return this.#static(path, res, req);
  }

  /**
   * モデルが使えるか。使えないなら、その理由と次の一手を返す。
   *
   * 無いことを黙って待たない。**待っている間、利用者は何も分からない。**
   * 繋ぎ先の応答待ちは数十秒になることがあり、その間ずっと「考え中」になる。
   */
  /** いま何かしているか。走り出す前の支度も「している」に数える。 */

  /**
   * 設定の見え方を組み立てる。
   *
   * **落ちる所を一箇所にまとめる。**呼ぶ側が包めるようにしておかないと、
   * 途中で落ちたときに画面が空欄のまま出て、理由が誰にも分からない。
   */
  /** 保存先を読む。上限を過ぎたら、読めた分で返す（`slow`）。 */
  static readonly DIR_WAIT_MS = 4000;
  /** 補完を待つ上限。これを超えたら、そこまでを返す（無ければ空）。 */
  static readonly COMPLETE_WAIT_MS = 8000;
  #completing = false;

  async #readModelsDir(liveDir: string): Promise<{
    gguf: unknown[]; dirState: string; slow: boolean;
  }> {
    const read = (async () => ({
      gguf: markSuits(await Promise.all((await listGguf(liveDir)).map(async (m, _i, all) => ({
        ...m,
        // コードの作業がまともに通るか（測った数字が在るものだけ。無ければ「測っていない」）
        coding: codingFitness(m.ref).line,
        // 絶対の道。画面で開く・コピーするため。
        path: join(liveDir, m.ref),
        // どう置いても入らないときだけ付く（メモリより大きいだけなら、SSD から読む計画になる）。計画は `plan` に一行で
        ...(await this.#placementFor(liveDir, m.ref, m.sizeBytes, undefined, all.map((x) => x.ref))),
        // 名前だけ .gguf の別物も、一覧で分かるように。
        notGguf: !(await looksLikeGguf(join(liveDir, m.ref))),
      }))), (m) => m.sizeBytes ?? 0),
      // GGUF が0件のとき、保存先そのものが無いのか、空なのかで打つ手が違う。
      dirState: await inspectModelsDir(liveDir),
      slow: false,
    }))();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<{ gguf: unknown[]; dirState: string; slow: boolean }>((ok) => {
      timer = setTimeout(() => ok({ gguf: [], dirState: 'SLOW', slow: true }), UiServer.DIR_WAIT_MS);
      timer.unref?.();
    });
    // 読み切れなかった側は捨てる。落ちても、この応答を巻き込ませない。
    read.catch(() => undefined);
    return await Promise.race([read, late]).finally(() => clearTimeout(timer));
  }

  async #configView(res: ServerResponse): Promise<void> {
    // **保存してあるもの**を読む。立ち上げたときのものを見せると、
    // 保存した直後に古い値が出て「効いていない」ように見える。
    const saved = await readSavedRuntime();
    const active = this.#opts.config.runtime ?? {};
    // 書いてあるものが無ければ、いま読み込んだ既定（設定が無ければ inproc）を見せる。
    // ここだけ 'ollama' と決め打つと、既定で動いているものと画面の表示が食い違う。
    const kind = String(saved.kind ?? this.#opts.config.runtime?.kind ?? 'inproc');
    const dir = await savedModelsDir();
    // いま実際に読まれている保存先。保存した方と違うことがある。
    const liveDir = active.modelsDir ?? dir;
    return send(res, 200, {
      path: configPath(),
      kinds: RUNTIME_KINDS.map((id) => ({ id, name: KIND_LABELS[id] })),
      kind,
      modelsDir: dir,
      // 使うと決めた GGUF。無ければ保存先の最初の一つを読む。
      model: typeof saved.model === 'string' ? saved.model : null,
      // いま動いているもの。保存したものと違えば、立ち上げ直しが要る。
      active: {
        kind: active.kind ?? 'inproc', modelsDir: active.modelsDir ?? modelsDir(),
        // いま使っているモデル。保存した方（model）と違うことがある（選んだ直後・自動で選んだとき）。
        model: active.model ?? (this.#runtime?.id === 'inproc' ? this.#runtime.loaded()[0] : undefined) ?? null,
      },
      restartNeeded: kind !== (active.kind ?? 'inproc')
        || dir !== (active.modelsDir ?? modelsDir()),
      /*
       * 保存先にある GGUF。「置いたのに認識しない」を画面で確かめるための一覧。
       *
       * **いま読まれている保存先を見る。**保存した方（まだ効いていない）を
       * 見ていたので、設定に別の場所を書いてある機械では、取ってきたものが
       * 一覧に出なかった。落とす先と一覧が割れると、
       * 「用意できました」と出たのに使えない、になる。
       */
      /*
       * **保存先を読むのに、いつまでも待たない。**
       *
       * ここは保存先の中を一つずつ開いて中身まで見る（`looksLikeGguf`）。
       * 手元の SSD なら一瞬だが、繋がっていないドライブや、必要になるまで
       * 実体を持たない置き方（OneDrive など）だと、返ってこないことがある。
       * その間この応答が出ないので、**画面は選択肢が一つも無いまま止まる**
       * （動かし方の一覧まで空になる。実際にそう出た）。
       *
       * 待つのをやめて、読めた分だけ返す。読み切れなかったことは `slow` で言う。
       */
      ...(await this.#readModelsDir(liveDir)),
      // 作業場。**入れた版では、これが無いと何も始まらない。**
      // 書いてなければ既定（根の下の work）が出る。
      workRoot: await savedWorkRoot(),
      workRootNow: this.#workRoot(),
    });
  }

  /** 画面から設定を書き換える。 */
  async #saveConfig(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req) as {
      kind?: string; modelsDir?: string; model?: string; workRoot?: string;
    };
    /*
     * **送られてこなかった項目は、触らない。**
     *
     * ここは `kind` が必ず来るものとして書いてあり、どの保存でも
     * `saveRuntime(kind, dir, model)` を通していた。横の「フォルダを変える」は
     * 作業場だけを変えるつもりで `kind` と `modelsDir` も一緒に送るが、
     * 設定の頁を一度も開いていないと**その二つは空**。空の `kind` は inproc に、
     * 空の `modelsDir` は「消す」と読まれるので、**llamacpp や Ollama を選び、
     * 保存先を別のドライブへ向けていた人が、作業場を変えただけでそれを失う。**
     * 画面は何も言わないので、立ち上げ直したあとに「モデルが無い」で気づく。
     * 実際に消した。
     */
    const kind = body?.kind;
    const touchesRuntime = kind !== undefined;
    if (touchesRuntime && !isRuntimeKind(kind)) {
      return send(res, 400, { error: 'そういう動かし方はありません' });
    }
    if (!touchesRuntime && typeof body?.workRoot !== 'string') {
      return send(res, 400, { error: '何を変えるのか分かりません' });
    }
    const dir = typeof body?.modelsDir === 'string' ? unquotePath(body.modelsDir) : '';
    // 使う GGUF。名前に道を混ぜさせない（保存先の中の名前だけ）。
    const model = typeof body?.model === 'string' ? body.model.trim() : undefined;
    if (model && /[\\/]/.test(model)) return send(res, 400, { error: 'モデルは保存先の中の名前で指定してください' });
    // `..` や点だけの名前は、保存先の外（上のフォルダ）を指す
    if (model && /^[.\s]+$/.test(model)) return send(res, 400, { error: 'モデルは保存先の中のファイルの名前で指定してください' });
    // 打った場所は見るだけ。既定の場所は、無ければ作る。
    // 「GGUF を置くだけ」と言っておいて保存先が無いのは、案内になっていない。
    const dirState = !touchesRuntime
      ? undefined
      : dir
        ? await inspectModelsDir(dir)
        : await ensureDefaultModelsDir(modelsDir());
    const at = touchesRuntime ? await saveRuntime(kind, dir, model) : configPath();
    // 作業場。**打った場所は見るだけ。**無い場所を打っても保存はできる
    // （打ち間違いは、保存したときに言う）。
    let workNote: string | undefined;
    let workRestart = false;
    if (typeof body?.workRoot === 'string') {
      const want = unquotePath(body.workRoot);
      const before = this.#workRoot();
      await saveWorkRoot(want);
      if (want) {
        // 見られないのを「無い」と言わない（権限で塞がれたフォルダを打ち間違いだと思わせる）
        const seen = await stat(want).then((st) => (st.isDirectory() ? 'dir' : 'notDir'), (e: unknown) => (isAbsent(e) ? 'absent' : (e as Error)));
        if (seen === 'absent') workNote = `そこは見つかりません: ${want}（保存はしました）`;
        else if (seen === 'notDir') workNote = `そこはフォルダではありません: ${want}（保存はしました）`;
        else if (seen instanceof Error) workNote = `そこを開けません: ${want}（保存はしました。${seen.message}）`;
      }

      // **いま動いている設定にも入れる。**
      // ここまで、書き込むだけで動いている側を直していなかった。保存したのに
      // 画面は古い作業場を見たまま、しかも立ち上げ直しが要るとも言わない。
      // 「保存したのに変わらない」で終わる形だった。
      const agent = { ...(this.#opts.config.agent ?? {}) };
      if (want) agent.root = want;
      else delete agent.root;
      this.#opts.config.agent = agent;

      if (this.#workRoot() !== before) {
        // **いまの土台を畳む。**作業場は土台を組むときに決まるので、畳まないと
        // 変えたのに道具は前の場所を触り続ける。会話は残してあるので続きから話せる。
        const live = this.#session;
        if (live && !this.#busyNow(live)) {
          await this.#retireSession(live);
        } else if (live) {
          // 作業中は畳めない。**黙って効いた顔をしない。**
          workRestart = true;
        }
        this.broadcast({ type: 'log', level: 'info', text: `作業場を変えました: ${this.#workRoot()}` });
        this.broadcast({ type: 'stateChanged' });
      }
    }
    /*
     * **選んだモデルは、その場で効かせる。**
     *
     * ここまで「これを使う」は設定ファイルに書くだけで、動いている側には
     * 入れず、読んでいるものも降ろさなかった。画面は前のモデルを出したまま
     * 「立ち上げ直すと効きます」と言う。作業場を変えたときは既にその場で
     * 効かせているのに、モデルだけ違っていた（Windows で実際にそうなった）。
     * 動かし方とモデルのフォルダが同じなら、いま読んでいるものを降ろし、セッションを畳んで、
     * 次の送信で選んだものを読む。作業中は畳めないので、そのときだけ立ち上げ直しを言う。
     */
    let modelRestart = false;
    const rcNow = this.#opts.config.runtime ?? {};
    if (touchesRuntime) {
    const sameRuntime = kind === (rcNow.kind ?? 'inproc') && (dir || modelsDir()) === (rcNow.modelsDir ?? modelsDir());
    if (model !== undefined && sameRuntime && (model || undefined) !== rcNow.model) {
      const live = this.#session;
      // 読み込みの最中（起動時の先読み・最初の送りの支度）も作業中に数える。読み終えるまで降ろす先に載らないので、降ろせないまま
      // 前のモデルが載り、次の送信も前のモデルで答えた（画面は選んだモデルを名乗った）
      if ((live && this.#busyNow(live)) || this.#prep > 0 || this.#preloading || this.#loading) {
        modelRestart = true;
      } else {
        // 降ろして畳むまで本体の手を押さえる（降ろす待ちの間に来た送りが、古い本体で走り出し、直後に畳まれて途中で切れた）
        this.#prep += 1;
        try {
          this.#opts.config.runtime = { ...rcNow, ...(model ? { model } : {}) };
          if (!model) delete this.#opts.config.runtime.model;
          const runtime = this.#runtime;
          if (runtime?.id === 'inproc') {
            for (const ref of runtime.loaded()) await runtime.unload(ref).catch(() => undefined);
          }
          if (live) await this.#retireSession(live);
        } finally {
          this.#prep -= 1;
          this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました');
        }
        this.broadcast({ type: 'log', level: 'info', text: model ? `モデルを ${model} にしました。次の送信で読みます` : 'モデルの指定を外しました。次の送信で選び直します' });
        this.broadcast({ type: 'stateChanged' });
      }
    }
    }
    this.broadcast({ type: 'log', level: 'info', text: `設定を書きました: ${at}` });
    return send(res, 200, {
      path: at,
      // 触っていないものを「保存した」と言わない。**書いていないなら出さない。**
      ...(touchesRuntime
        ? { saved: { kind, modelsDir: dir || null, ...(model !== undefined ? { model: model || null } : {}) } }
        : {}),
      // 打ち間違えても保存はできる。だから**保存したときに言う。**
      ...(dirState !== undefined ? { dirState } : {}),
      ...(workNote ? { workNote } : {}),
      // いまどこを見ているか。**保存の返事に入れる。**入っていないと、
      // 効いたのかどうかを画面が確かめられない。
      workRootNow: this.#workRoot(),
      // 動かし方の切り替えは、立ち上げ直すまで効かない。黙って効いた顔をしない。
      restartNeeded: workRestart || modelRestart
        || (touchesRuntime && (kind !== (this.#opts.config.runtime?.kind ?? 'inproc')
          || (dir || modelsDir()) !== (this.#opts.config.runtime?.modelsDir ?? modelsDir()))),
    });
  }

  /** いま使っている設定。検査から、同じ設定で立ち上げ直すのに要る。 */
  get config(): AasConfig { return this.#opts.config; }

  /** 作業場の根。会話の土台を組まずに知りたいときに使う。 */
  #workRoot(): string {
    return resolvePath(this.#opts.config.agent?.root ?? defaultWorkRoot());
  }

  /**
   * 何かが動いているか（本体の依頼・考え中・読み込み中・横で走っている会話）。
   * 立ち上げ直し・モデルの切り替え・「戻す」・保存など、作業場や本体を止める口はこれで断る。
   */
  /** 動いている作業を全部止める（承認待ちは拒否として解き、順番待ちも取り消す）。取り消した順番待ちの件数を返す。 */
  #cancelAll(): number {
    for (const { finish } of this.#pending.values()) finish(false);
    this.#pending.clear();
    for (const ac of this.#background) ac.abort();
    // モデルの取得も止める（取りかけた分は残るので、もう一度押せば続きから取る）
    this.#fetchAbort?.abort();
    // 順番待ちも取り消す。残すと、止めた依頼の終わりで次が「続けます」で走り出す（■ が効かないと見える）
    const gone = this.#queue.splice(0);
    for (const q of gone) this.#requests?.dropWaiting(q.conversationId, q.text, 'cancelled', 'PC の画面で止められました（順番待ちごと取り消し）');
    const dropped = gone.length;
    if (dropped > 0) {
      this.broadcast({ type: 'queue', waiting: 0 });
      this.broadcast({ type: 'log', level: 'warn', text: `順番待ちの依頼 ${dropped} 件も取り消しました` });
    }
    /*
     * 走り出す前の横の会話（会話の記録を読み、送る文を組んでいる間）は、止める先（`conv.running`）がまだ無い。止められたことを覚え、
     * 走り出す所で止める（`#driveBeside`。スマホの「止める」の `#stopRun` と同じ）。覚えずにいたので、■ のあとに走り出して終わりまで進んでいた
     */
    for (const side of this.#side.values()) if (!side.conv.running) side.stopAsked = true;
    // 受け取ったがまだ走り出していない頼み（本体の支度の間・読み込みを待つ間）も、走り出した所で止める
    this.#requests?.cancelOpen();
    this.#session?.abort();
    return dropped;
  }

  /**
   * 一つの会話で走っている依頼だけを止める（スマホの頼みの「止める」）。順番待ちの次は、今までどおり続く。
   * ほかに走っているものが無ければ、待っている承認も拒否として解く（答えが無いのは許可ではない。■ と同じ）。
   * ほかに走っているものがあるときは、どの依頼の承認かを見分けられないので解かない（押すか、10 分で拒否になる）。
   */
  #stopRun(conversationId: string): boolean {
    const side = this.#side.get(conversationId);
    const main = this.#runningId === conversationId;
    if (!side && !main) return false;
    const others = this.#side.size + (this.#runningId !== undefined ? 1 : 0) - 1;
    if (others === 0) {
      for (const { finish } of [...this.#pending.values()]) finish(false);
    }
    if (side) {
      // 走り出す前（会話の記録を読み、送る文を組んでいる間）なら、止める先がまだ無い。止められたことを覚え、走り出す所で止める（`#driveBeside`）
      if (side.conv.running) side.conv.running.abort();
      else side.stopAsked = true;
    } else this.#session?.abortMain();
    return true;
  }

  /**
   * 本体が手が空いたら続きを始めるスマホの頼み（その頼みの回から出たやり残しが在り、今の作業場の分。見回りが拾うのと同じ範囲
   * `UnfinishedWork.due`）。「止める」「やり直す」で続きをやめた頼みは入れない。
   * 読めなければ空（続けると言わない。言って続かないより、言わずに続く方が、スマホでは「作業中」に変わって見える）。
   */
  async #resumingRequests(): Promise<Set<string>> {
    try {
      const root = resolvePath(this.#session?.root ?? this.#workRoot());
      const ids = (await this.#unfinished.list())
        .filter((u) => u.root === undefined || u.root === root)
        .map((u) => u.requestId)
        .filter((id): id is string => typeof id === 'string' && !this.#withdrawn.has(id));
      return new Set(ids);
    } catch {
      return new Set();
    }
  }

  /** いま支度している・流している続きが、どのスマホの頼みの続きか（頼みの続きでなければ undefined）。 */
  #continuingRequest(): string | undefined {
    const at = this.#resumingFor;
    return at && this.#resuming === at.item ? at.request : undefined;
  }

  /**
   * 続きを始める直前に呼ぶ（呼んでから `#drive` までの間に await を挟まない）。スマホの頼みの「止める」「やり直す」で続きをやめた頼み
   * （`#withdrawn`）のやり残しなら、始めずに、そのやり残しをやめて true を返す。
   */
  #withdrawnResume(item: { id: string; requestId?: string }): boolean {
    if (!item.requestId || !this.#withdrawn.has(item.requestId)) return false;
    this.#resuming = undefined;
    this.broadcast({ type: 'log', level: 'info', text: 'スマホで続きをやめた頼みなので、やり残しの続きは始めません' });
    // やめる側（`#dropResumes`）が書き損じていても、見回りのたびに同じ一件で止まらないよう、こちらでもやめる（やめられなければ後へ回す）
    this.#bg((async () => {
      await this.#unfinished.cancel(item.id, { byUser: true }).catch(() => this.#unfinished.postpone(item.id).catch((e: unknown) => {
        // 後へも回せなければ、続きの見回りは止めずに、何が起きたかだけ画面へ出す（黙って捨てない）
        this.broadcast({ type: 'log', level: 'error', text: `スマホでやめた頼みのやり残しを、やめることも後へ回すこともできませんでした: ${e instanceof Error ? e.message : String(e)}` });
      }));
      await this.#settleGoals();
      this.broadcast({ type: 'unfinished' });
    })(), 'やり残しの取り消しが落ちました');
    return true;
  }

  /**
   * スマホの頼みの回から出たやり残し（本体が手が空いたら続けるもの）をやめる。頼みの「止める」「やり直す」から呼ぶ（やめずにやり直すと、
   * 元の会話の自動の続きと、新しい会話のやり直しの 2 本で同じ作業が走る）。利用者がやめた扱いにする（PC の画面の「戻す」で戻せる）。
   * やめるのは、その頼みの名前が付いたやり残しだけ（同じ会話を PC の画面で続けて出たやり残しには触らない）。
   * 呼ぶ前に `#withdrawn` に入れておく（この書き込みの間に見回りが続きを始めないよう、始める直前の `#withdrawnResume` が見る）。
   */
  async #dropResumes(requestId: string): Promise<number> {
    let mine: Unfinished[];
    try {
      mine = (await this.#unfinished.list({ strict: true })).filter((u) => u.requestId === requestId);
    } catch (e) {
      this.broadcast({ type: 'log', level: 'warn', text: `やり残しの記録を読めないので、頼みの続きをやめられませんでした（${(e as Error).message}）` });
      return 0;
    }
    for (const u of mine) await this.#unfinished.cancel(u.id, { byUser: true });
    if (mine.length > 0) {
      await this.#settleGoals();
      this.broadcast({ type: 'unfinished' });
    }
    return mine.length;
  }

  #busyNow(session: Session): boolean {
    return this.#mainBusy(session) || this.#side.size > 0 || session.anyBusy;
  }

  /** 本体（既定の会話）の手が塞がっているか。送りを本体に載せるか、横に並べるかを決めるのに使う。 */
  #mainBusy(session: Session, mine = 0): boolean {
    return session.busy || this.#thinking || this.#prep > mine;
  }

  /**
   * 話せる状態か。話せないなら、その理由。
   *
   * `load: false` のときは、**読み込みを始めない。**
   * 見回り（暇なときの一回分）から呼ぶときはこちら。
   *
   * ここまで、見回りからも読み込ませていた。数GBを読むあいだ機械は塞がり、
   * **利用者が何も頼んでいないのに、立ち上げて30秒後に固まる。**
   * 「起動したらずっとフリーズしている」の正体がこれ。
   * 読むのは、頼まれたときだけでよい（`/api/send` が同じ道を通る）。
   */
  /**
   * 人の手で書く（エディタの保存・塊や行の戻し）。
   *
   * モデルの直しと同じ扱いにする。戻り先に残し、差分を「変更したファイル」と
   * 会話へ流す。ここを通らずに書くと、戻せない直しができる。
   */
  /**
   * 画面の手書きも守りを通す。守りは AI のツール呼び出しにだけ掛かっていたので、横の一覧の「新しいファイル」で
   * `.git/hooks/pre-commit` を作れ、AI が開かせて欄を書き換えた `.git/config` を人の Ctrl+S が承認なしで書いていた。
   * `.git` の中は画面からも書かない。ほかの守る道（`.env` など）は本人が直すのが正当な使い方なので、確かめてから書く
   * （`confirmProtected` を付けて送り直す）。返すのは断りの返事（通すなら undefined）。
   */
  async #guardProtected(asked: string, confirmed: boolean): Promise<{ status: number; body: Record<string, unknown> } | undefined> {
    const hit = await protectedHit(this.#workRoot(), asked, this.#opts.config);
    if (!hit) return undefined;
    if (isGitPattern(hit)) {
      return { status: 403, body: { error: `${asked} は .git の中なので、画面からは書きません（${hit}）`, protected: hit } };
    }
    if (confirmed) return undefined;
    return { status: 409, body: { error: `${asked} は守っているファイルです（${hit}）。本当に書きますか`, protected: hit, confirm: true } };
  }

  /**
   * 画面から書く先。在れば実体で、無ければ在る所まで遡った実体で、作業場の中かを見る。
   * 外・リンク越しの外・絶対の道は undefined。
   */
  async #writablePath(asked: string): Promise<string | undefined> {
    if (isAbsolute(asked) || foreignPath(asked)) return undefined;
    const root = this.#workRoot();
    return (await resolveInside(root, asked)) ?? await realSafeResolve(root, asked);
  }

  /**
   * 書く先そのものがリンクか（AI の write_file・edit_file と同じ守り）。辿って書くと、戻り先はリンクの名前で残すので、
   * 「戻す」でリンクが普通のファイルに変わり、実体は直したまま残る。切れたリンクなら、辿った先の作業場の外に作る。
   */
  async #isLinkAt(asked: string): Promise<boolean> {
    const at = safeResolve(this.#workRoot(), asked);
    return at !== undefined && await isSymlink(at);
  }

  /** 手書きの錠の持ち主の札。名前で作ると、同じ名前の手書きが二つ重なったとき両方が取れてしまう。 */
  #handSeq = 0;
  /** 配った差分が、どの作業場で出たものか（鍵は道と差分のハッシュ）。 */
  readonly #diffRoots = new Map<string, string>();

  async #writeByHand(
    asked: string, real: string, before: string | undefined, content: string, request: string,
    /** 読んだあとで変わっていたときの断りの文言。呼ぶ口ごとに、画面でできることが違う。 */
    changed = '読んだあとで、このファイルは別の所で変わりました（AI の書き換えなど）。画面で、どちらを残すか選んでください',
  ): Promise<{ added: number; removed: number }> {
    await this.#retireIfRootMoved();
    const session = this.#session;
    // 畳めずに残っている（前の作業場の作業がまだ走っている）なら書かない。道は変えた作業場で解いてあり、記録と食い違う
    if (session && this.#rootMoved(session)) {
      throw new HandWriteRefused('作業場を変える前の作業がまだ終わっていません。終わってからもう一度押してください', 409);
    }
    const undo = session?.undo ?? new UndoStore(this.#workRoot(), join(stateDir(), 'undo'));
    /*
     * **作業場の錠を通す。**AI の依頼が書いている間に手で書くと、その依頼の「戻す」の記録と
     * 巻き戻しに手の分が混ざる。呼ぶ側は作業中なら先に断っているが、会話ごとに走らせる段で
     * 「作業中」の意味が会話ごとに変わっても、ここで守る。待たずに断る（手は AI の作業を待たせない）。
     */
    const owner = `hand:${++this.#handSeq}`;
    if (session && !session.lock.tryAcquire(owner)) {
      throw new HandWriteRefused('いま AI が作業場に書いています。終わってからもう一度押してください', 409);
    }
    try {
      await this.#opts.afterHandLock?.();
      /*
       * **錠を取ってから、前の中身を読み直す。**呼ぶ側は錠の手前で読んでいるので、その間に AI が書くと、
       * AI の書き換えを黙って上書きし、「戻す」の記録も古い中身になる。違っていれば書かずに断る
       * （今の中身を添えて、画面でどちらを残すか選ばせる。保存の口の stamp の断りと同じ形）。
       */
      const nowBytes = await readPrior(real).catch((e: unknown) => {
        throw new HandWriteRefused(`いまの中身を読めないので、保存しません（${(e as Error).message}）`, 409);
      });
      const now = nowBytes === undefined ? undefined : contentOf(nowBytes);
      if (now !== before) {
        // 消えていた・文字でなくなっていたときは、そう言う（画面は「AI の版」を出せない）。
        throw new HandWriteRefused(changed, 409,
          typeof now === 'string' ? { conflict: true, path: asked, content: now, stamp: stampOf(now) }
            : now === undefined ? { conflict: true, path: asked, gone: true }
              : { conflict: true, path: asked, binary: true });
      }
      await undo.begin(request);
      undo.capture(asked, before);
      try {
        // 無い階層ごと作る（新しいファイルは、無いフォルダの中に置きたいことが多い）。
        await mkdir(dirname(real), { recursive: true });
        /*
         * 隣の一時ファイルに書いてから名前を付け替える（原子的に置き換える）。その場で書いていたので、ディスクが一杯・同期ソフトが
         * 掴む等で途中で落ちると、切り詰められた空のファイルが残り、戻す記録も捨てていた（元の中身がどこにも無かった）。
         * 付け替えるので、作業場の中のハードリンクを通して外のファイルを書き換えることもない（リンクの名前だけが新しいファイルになる）
         */
        await replaceAtomically(real, content);
      } catch (e) {
        // 書けなかった分を戻り先に残さない（残すと、押したときに在るものを消しに行く）。
        undo.discard();
        throw e;
      }
      await undo.end().catch((e: unknown) => {
        // 書き込みは済んでいる。戻り先だけが残っていないことを言う（黙ると「戻す」で戻せるつもりのままになる）
        this.broadcast({ type: 'log', level: 'warn', text: `この保存の戻り先を残せませんでした（${(e as Error).message}）。「戻す」からは戻せません` });
      });
    } finally {
      session?.lock.release(owner);
    }
    session?.handChanged();
    const diff = unifiedDiff(asked, before ?? '', content);
    const { added, removed } = diffStat(diff);
    this.broadcast({ type: 'session', event: { type: 'diff', path: asked, diff, added, removed, created: before === undefined } }, this.#workRoot());
    this.broadcast({ type: 'undo' });
    this.broadcast({ type: 'stateChanged' });
    return { added, removed };
  }

  /** 開いた時点の先の一言。中身は `headsUp`。ここは材料を揃えるだけ。 */
  async #headsUp(): Promise<string | undefined> {
    const runtime = await this.#localRuntime();
    if (runtime.id !== 'inproc') return undefined;
    const models = await runtime.list();
    const machine = await new MachineCache(join(stateDir(), 'machine.json')).get();
    const backend = await this.#backendOf(runtime);
    return headsUp(models, totalmem(), this.#candidateModel(models) ?? this.#opts.config.runtime?.model, {
      hasGpu: backend ? backend.gpu !== false : machine.gpuName !== undefined,
      ...(backend?.vramBytes ? { vramBytes: backend.vramBytes } : {}),
      ...(machine.gpuName !== undefined ? { seenGpu: machine.gpuName } : {}),
    });
  }

  /**
   * 読む側が実際に使う backend。**nvidia-smi に見えるかどうかでは決めない。**
   * 見えているのに CPU で回り、大きい方を選んで記憶を使い切った（実機）。
   * 取れなければ undefined（呼ぶ側が nvidia-smi の結果で代える）。
   * 起こせない・ライブラリが無い、はここで断らない。断るのは読むときの口。
   */
  async #backendOf(runtime: LocalRuntime): Promise<Backend | undefined> {
    if (!runtime.backend) return undefined;
    const got = await runtime.backend().catch(() => undefined);
    if (got) this.#lastBackend = got;
    return got;
  }

  /**
   * 確かめで押し戻された頼みを回す先（`Session` に渡す。訊かれるのは、押し戻しが続いたときだけ）。
   * 取ってある中で、今のモデルより大きく、この機械の計画で動くもののうち、いちばん大きいもの。`evenIfOff` は、切ってあっても回す先を調べる（設定の画面に見せるため）。
   */
  /** アイデアの拡張機能の本体。最初に呼ばれたときに作る（切ってある間は作らない）。 */
  #ideas: IdeaService | undefined;
  #ideasService(): IdeaService {
    this.#ideas ??= new IdeaService(extensionDataDir('ideas'));
    return this.#ideas;
  }
  /** アイデアの材料にするフィード（docs/IDEAS-DESIGN.md）。既定は切。拡張機能を切ってある間は、口ごと 404 なので取りに行かない。 */
  #feeds: FeedStore | undefined;
  #feedStore(): FeedStore {
    this.#feeds ??= new FeedStore(extensionDataDir('ideas'));
    return this.#feeds;
  }

  /** 自動で採るテーマの語。今の作業場のフォルダの名前と、見ている会話の直近の依頼（新しいものが先）から採る。 */
  #ideaThemes(): string[] {
    const asked: string[] = [];
    for (const m of this.#session?.history ?? []) {
      if (m.role === 'user' && !m.nudge && typeof m.content === 'string') asked.push(m.content.slice(0, 2000));
    }
    return autoThemes({ workRoot: this.#workRoot(), recentRequests: asked.slice(-6).reverse() });
  }

  /**
   * アイデアの拡張機能の API（docs/IDEAS.md）。口の名前は IDEAMAN のツールの名前に寄せてある
   * （receive・browse・follow_chain・rate・register_theme・list_themes・stock_status）。
   * 札は語の掛け合わせで作るので、モデルもネットワークも要らない。磨き（polish）だけが、手元のモデルを使う。
   */
  async #ideasApi(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ideas = this.#ideasService();
    const name = path.slice('/api/ideas/'.length);
    const seedOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : undefined);
    try {
      if (req.method === 'GET') {
        if (name === 'list_themes') return send(res, 200, await ideas.listThemes(this.#ideaThemes()));
        if (name === 'browse') return send(res, 200, { saved: await ideas.browse() });
        if (name === 'threads') return send(res, 200, { threads: await ideas.threads() });
        if (name === 'stock_status') return send(res, 200, { ...(await ideas.status()), polish: await ideas.polishEnabled() });
        if (name === 'feeds') return send(res, 200, await this.#feedStore().view());
        return send(res, 404, { error: 'その口はありません' });
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'GET か POST で呼んでください' });
      const body = (await readBody(req) ?? {}) as Record<string, unknown>;
      const auto = this.#ideaThemes();
      const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '');
      if (name === 'receive') {
        const seed = seedOf(body.seed);
        const count = seedOf(body.count);
        const focus = text(body.focus);
        // フィードが入りなら、古いときだけ取り直してから、取ってある項目を材料に渡す。取れなくても、札は手元のデータだけで出す
        const feeds = this.#feedStore();
        await feeds.refreshIfStale();
        const sparks = await feeds.items();
        const cards = await ideas.receive({ auto, sparks, ...(seed !== undefined ? { seed } : {}), ...(count !== undefined ? { count } : {}), ...(focus ? { focus } : {}) });
        return send(res, 200, { cards, ...(await ideas.listThemes(auto)), polish: await ideas.polishEnabled(), feeds: await feeds.view() });
      }
      if (name === 'feeds') return send(res, 200, await this.#feedStore().saveSettings({ enabled: body.enabled, urls: body.urls }));
      if (name === 'feeds_fetch') {
        const feeds = this.#feedStore();
        await feeds.refresh();
        return send(res, 200, await feeds.view());
      }
      // 思いつきを 1 行で置いて広げる・札を育てて筋に残す（筋は threads で開き直せる）
      if (name === 'plant') {
        const seed = seedOf(body.seed);
        return send(res, 200, await ideas.plant(typeof body.text === 'string' ? body.text.slice(0, 2000) : '', { auto, ...(seed !== undefined ? { seed } : {}) }));
      }
      if (name === 'grow') {
        const seed = seedOf(body.seed);
        return send(res, 200, await ideas.grow(text(body.thread), text(body.id) || undefined, { auto, ...(seed !== undefined ? { seed } : {}) }));
      }
      if (name === 'follow_chain') {
        const seed = seedOf(body.seed);
        return send(res, 200, { card: await ideas.followChain(text(body.id), { auto, ...(seed !== undefined ? { seed } : {}) }) });
      }
      if (name === 'combine') {
        const seed = seedOf(body.seed);
        return send(res, 200, { card: await ideas.combineTwo(text(body.a), text(body.b), seed !== undefined ? { seed } : {}) });
      }
      if (name === 'rate') {
        if (typeof body.value !== 'number') return send(res, 400, { error: 'value（1 で残す、0 でやめる）が要ります' });
        return send(res, 200, await ideas.rate(text(body.id), body.value));
      }
      if (name === 'register_theme' || name === 'remove_theme' || name === 'restore_theme') {
        const term = name === 'register_theme' ? await ideas.registerTheme(text(body.term))
          : name === 'remove_theme' ? await ideas.removeTheme(text(body.term)) : await ideas.restoreTheme(text(body.term));
        return send(res, 200, { term, ...(await ideas.listThemes(auto)) });
      }
      if (name === 'polish_enabled') {
        if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled（true か false）が要ります' });
        return send(res, 200, { polish: await ideas.setPolishEnabled(body.enabled) });
      }
      if (name === 'polish') return send(res, 200, await this.#polishIdeas(ideas, Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 5) : []));
      if (name === 'unpolish') {
        const id = text(body.id);
        await ideas.setPolished({ [id]: '' });
        return send(res, 200, { cards: await ideas.cards([id]) });
      }
      return send(res, 404, { error: 'その口はありません' });
    } catch (e) {
      // 利用者に言える断り（語でない・札を覚えていない・上限）は、理由をそのまま返す
      if (e instanceof IdeasError || e instanceof FeedError) return send(res, 400, { error: e.message });
      throw e;
    }
  }

  /**
   * 手元のモデルで、札の文を磨き、いちばん試す値打ちのある 1 枚を選ばせる。
   * モデルが無い・まだ読んでいない・作業中・切ってあるときは、何もせずに理由を返す（札は元の文のまま使える）。
   * 磨くためにモデルを読みには行かない（札を見るだけの人の機械を、読み込みで塞がない）。
   */
  async #polishIdeas(ideas: IdeaService, ids: string[]): Promise<{ cards?: unknown[]; best?: string; skipped?: string }> {
    if (!(await ideas.polishEnabled())) return { skipped: '磨きは切ってあります' };
    const cards = (await ideas.cards(ids)).filter((c) => !c.polished);
    if (cards.length === 0) return { cards: [] };
    const missing = await this.#readyToThink(false).catch((e: unknown) => `見に行けませんでした: ${(e as Error).message}`);
    if (missing) return { skipped: missing === NOT_LOADED_YET ? 'モデルをまだ読んでいません（会話で一度話しかけると、次から磨きます）' : missing };
    const session = await this.session();
    if (this.#busyNow(session)) return { skipped: 'いま作業中です（終わってから磨きます）' };
    const asked = cards.map((c) => ({ id: c.id, text: c.original, ...(c.material ? { material: c.material } : {}) }));
    let out = '';
    try {
      for await (const ev of session.orchestrator.run({
        candidates: session.quiet, system: POLISH_SYSTEM,
        messages: [{ role: 'user', content: polishPrompt(asked) }], temperature: 0.3, maxTokens: 700,
        // 会話の続きではない。会話の口の続き（KV）を上書きしないよう、補助の口で回す
        aux: true,
      }, AbortSignal.timeout(120_000))) {
        if (ev.type === 'text') out += ev.delta;
        else if (ev.type === 'failed') return { skipped: ev.error.message };
      }
    } catch (e) {
      return { skipped: (e as Error).message };
    }
    const read = parsePolish(out, asked);
    await ideas.setPolished(read.texts);
    return { cards: await ideas.cards(Object.keys(read.texts)), ...(read.best ? { best: read.best } : {}) };
  }

  /**
   * コードの作業を、どのモデルで行うか（docs/CODING.md）。選ぶのは `pickCodingModel`、動くか・具合は置き方の計画（`planHere`）。
   * 返すのは、選んだ結果と、いま会話に使っているモデル（設定の画面の 1 行に使う）。
   */
  async #codingTarget(inner: readonly string[], about?: { narrow?: boolean }): Promise<{ pick: CodingPick; current: string | undefined; provider: string }> {
    const cfg = this.#opts.config.coding;
    const head = inner[0];
    const cut = head ? head.indexOf(':') : -1;
    const provider = cut > 0 ? head!.slice(0, cut) : 'inproc';
    if (codingMode(cfg) === 'off') return { pick: { state: 'off' }, current: cut > 0 ? head!.slice(cut + 1) : this.#opts.config.runtime?.model, provider };
    const runtime = await this.#localRuntime();
    if (runtime.id !== 'inproc') return { pick: { state: 'keep', why: 'この中で読む動かし方（inproc）のときだけ、コードの作業に別のモデルを使えます' }, current: undefined, provider };
    const models = await runtime.list();
    const backend = this.#lastBackend;
    const current = (cut > 0 ? head!.slice(cut + 1) : undefined) ?? this.#opts.config.runtime?.model ?? runtime.loaded()[0]
      ?? await this.#modelToRead(models, backend);
    const dir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
    const pick = await pickCodingModel({
      models,
      ...(current ? { current } : {}),
      ...(cfg ? { config: cfg } : {}),
      chatNamed: Boolean(this.#opts.config.runtime?.model),
      ...(about?.narrow ? { narrow: true } : {}),
      // 測った段（数字の在るモデルだけ。docs/CODING.md）
      tier: (ref) => codingFitness(ref).tier,
      plan: async (m) => {
        if (!(await looksLikeGguf(modelPath(dir, m.ref)))) return { possible: false };
        const { plan } = await planHere({
          modelsDir: dir, ref: m.ref, path: modelPath(dir, m.ref),
          ...(m.sizeBytes !== undefined ? { sizeBytes: m.sizeBytes } : {}), ...(backend ? { backend } : {}),
        });
        return { possible: plan.possible, fit: plan.fit };
      },
    });
    return { pick, current, provider };
  }

  /** ネットワークの送り口に返す形にする。 */
  async #codingAnswer(inner: readonly string[], about?: { narrow?: boolean }): Promise<CodingAnswer> {
    const { pick, provider } = await this.#codingTarget(inner, about);
    if (pick.state === 'off') return { state: 'off' };
    if (pick.state === 'keep') return { state: 'keep' };
    if (pick.state === 'none') return { state: 'none', why: pick.why };
    return { state: 'ready', candidate: `${provider}:${pick.ref}`, label: pick.ref, ...(pick.fit === 'ssd' ? { fromSsd: true } : {}) };
  }

  async #escalateTarget(inner: readonly string[], evenIfOff = false): Promise<EscalateAnswer> {
    const cfg = this.#opts.config.escalate;
    if (cfg?.enabled === false && !evenIfOff) return { state: 'off' };
    const runtime = await this.#localRuntime();
    if (runtime.id !== 'inproc') return { state: 'none', why: 'この中で読む動かし方（inproc）のときだけ回せます' };
    // 今のモデル: 候補の先頭（`口の名前:モデル`）。まだ読んでいなければ、読んであるもの・設定で選んだもの
    const head = inner[0];
    const cut = head ? head.indexOf(':') : -1;
    const provider = cut > 0 ? head!.slice(0, cut) : 'inproc';
    // 候補がまだ無いとき（選び直した直後・設定の画面）は、選んであるもの。それも無ければ、読んであるもの
    const models = await runtime.list();
    const backend = this.#lastBackend;
    // それも無い（立ち上げ直した直後で、まだ何も読んでいない）なら、送ったときに読むもの（`#readyToThink` と同じ選び方）。
    // **今のモデルが分からないまま選ばない。**分からないと、今のモデル自身を「大きい」と言ってしまう（設定の画面と記録が食い違った）
    const current = (cut > 0 ? head!.slice(cut + 1) : undefined) ?? this.#opts.config.runtime?.model ?? runtime.loaded()[0]
      ?? await this.#modelToRead(models, backend);
    const dir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
    const ssd = new Set<string>();
    const picked = await pickLargeModel({
      models,
      ...(current ? { current } : {}),
      ...(cfg?.model ? { wanted: cfg.model } : {}),
      canRun: async (m) => {
        if (!(await looksLikeGguf(modelPath(dir, m.ref)))) return false;
        const { plan } = await planHere({
          modelsDir: dir, ref: m.ref, path: modelPath(dir, m.ref),
          ...(m.sizeBytes !== undefined ? { sizeBytes: m.sizeBytes } : {}), ...(backend ? { backend } : {}),
        });
        if (plan.possible && plan.fit === 'ssd') ssd.add(m.ref);
        return plan.possible;
      },
    });
    if (picked.ref === undefined) return { state: 'none', why: picked.why };
    // 回す先が速いメモリに入り切らず SSD から読むなら、そう言う（待ちが増える）
    return { state: 'ready', candidate: `${provider}:${picked.ref}`, label: picked.ref, ...(ssd.has(picked.ref) ? { fromSsd: true } : {}) };
  }

  /**
   * 候補の先頭が指す、手元のモデル。
   *
   * 会話は候補の先頭のモデルで進む（`#configForSession` は、候補が書いてあれば
   * そのまま使う）。ところが読む側は `runtime.model` しか見ていなかったので、
   * 候補と `runtime.model` が食い違うと、**温めたモデルは使われず、使うモデルは
   * 温まっていなかった**。llama.cpp の道では温めた方を llama-server が配るので、
   * 選んだつもりと違うモデルが黙って答えていた。
   * 大きい方へ回す先の決め方（`#escalateTarget`）と同じく、候補を先に見る。
   * 候補が手元に無いもの（クラウドのモデル等）を指すときは、次に譲る。
   */
  #candidateModel(models: readonly { ref: string }[]): string | undefined {
    const available = new Set(models.map((m) => m.ref));
    const providerIds = new Set(this.#opts.config.providers.map((p) => p.id));
    for (const c of innerCandidates(this.#opts.config.candidates ?? [])) {
      const sep = c.indexOf(':');
      const ref = sep > 0 && providerIds.has(c.slice(0, sep)) ? c.slice(sep + 1) : c;
      if (available.has(ref)) return ref;
    }
    return undefined;
  }

  /** 何も読んでいないときに、送ったら読むモデル（`#readyToThink` と同じ `chooseModel`）。モデルのプロセスは起こさない。 */
  async #modelToRead(models: Awaited<ReturnType<LocalRuntime['list']>>, backend?: Backend): Promise<string | undefined> {
    if (models.length === 0) return undefined;
    const machine = await new MachineCache(join(stateDir(), 'machine.json')).get();
    const hasGpu = backend ? backend.gpu !== false : machine.gpuName !== undefined;
    const wanted = this.#candidateModel(models) ?? this.#opts.config.runtime?.model;
    const picked = chooseModel(models, reportedRam(totalmem()), wanted, {
      hasGpu, ...(backend?.vramBytes ? { vramBytes: backend.vramBytes } : {}),
      // 名前の指定が在る（が手元に無い）ときは、`#readyToThink` と同じく速いメモリの計画を渡さない。渡すと、先読みと最初の送信で読むモデルがずれる
      ...(wanted ? {} : { fast: await this.#fastRefs(models, backend) }),
    });
    return picked?.chosen.ref;
  }

  /**
   * この PC の速いメモリ（VRAM と RAM）に丸ごと入るモデル（置き方の計画で「快適」か「動く（遅い）」）。
   * 何も選んでいないときの既定は、この中でいちばん大きいもの（利用者の考え方、DECISIONS 2026-11-28）。計画を立てられないものは入れない。
   */
  async #fastRefs(models: Awaited<ReturnType<LocalRuntime['list']>>, backend?: Backend): Promise<Set<string>> {
    const dir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
    const fast = new Set<string>();
    for (const m of models) {
      try {
        const { plan } = await planHere({
          modelsDir: dir, ref: m.ref, path: modelPath(dir, m.ref),
          ...(m.sizeBytes !== undefined ? { sizeBytes: m.sizeBytes } : {}), ...(backend ? { backend } : {}),
        });
        if (suitsHere(plan.fit, plan.possible)) fast.add(m.ref);
      } catch { /* 計画を立てられないものは、合うと言わない */ }
    }
    return fast;
  }

  /** 最後に分かった backend。一覧を出すだけのときは、これを使う（一覧のために、モデルのプロセスを起こさない）。 */
  #lastBackend?: Backend;
  #placementMachineAt?: { at: number; dir: string; gpu: number; machine: PlacementMachine };

  /**
   * 配置の計画に使う、この機械。少しの間は使い回す（一覧の一行ごとに、ディスクとメモリを読み直さない）。
   * GPU は、読む側が実際に使うもの（backend）で数える。nvidia-smi に見えるだけの GPU では数えない。
   */
  async #placementMachine(dir: string, backend?: Backend): Promise<PlacementMachine> {
    const b = backend ?? this.#lastBackend;
    const gpu = b && b.gpu !== false ? b.vramBytes : 0;
    const kept = this.#placementMachineAt;
    if (kept && kept.dir === dir && kept.gpu === gpu && steadyNow() - kept.at < 15_000) return kept.machine;
    const machine = await detectPlacementMachine({
      modelsDir: dir,
      ...(b && gpu > 0 ? { gpu: { vramBytes: gpu, ...(b.devices[0] ? { name: b.devices[0] } : {}) } } : {}),
      ...(b?.cpu?.cores ? { cores: b.cpu.cores } : {}),
    });
    this.#placementMachineAt = { at: steadyNow(), dir, gpu, machine };
    return machine;
  }

  /** 画面に出す形の計画。 */
  #placementView(plan: PlacementPlan, fileBytes: number): {
    fit: string; fitLabel: string; plan: string; detail: string[]; possible: boolean;
  } {
    return {
      fit: plan.fit, fitLabel: plan.fitLabel, possible: plan.possible,
      plan: describePlacement(plan), detail: placementDetail(plan, { fileBytes }),
    };
  }

  /** 別の版の候補: 取ってくる一覧と、量子化の違う版。手元に在るものは、ディスクの空きを数えない。 */
  #placementCandidates(have: readonly string[]): PlacementCandidate[] {
    return catalogVersions().map((v) => {
      const downloaded = have.some((ref) => {
        const hit = catalogMatch(ref);
        return hit?.family === v.family && hit.quant === v.quant;
      });
      return {
        id: v.id, family: v.family, quant: v.quant,
        model: {
          ref: v.id, fileBytes: v.bytes, downloaded,
          ...(v.facts ? { layers: v.facts.layers, kvBytesPerToken: v.facts.kvBytesPerToken, ...(v.facts.activeRatio ? { activeRatio: v.facts.activeRatio } : {}) } : {}),
        },
      };
    });
  }

  /** 画面に出す形の、選べる置き方と別の版。 */
  #choicesView(options: readonly PlacementOption[], chosen: OptionId, alternatives: readonly PlacementAlternative[], fileBytes: number): {
    chosen: OptionId;
    options: Array<{ id: OptionId; label: string; line: string; isDefault: boolean; chosen: boolean; fitLabel: string; detail: string[] }>;
    alternatives: Array<{ id: string; kind: string; line: string; downloaded: boolean }>;
  } {
    const now = pickOption(options, chosen).id;
    return {
      chosen: now,
      options: options.map((o) => ({
        id: o.id, label: o.label, line: o.line, isDefault: o.isDefault, chosen: o.id === now,
        fitLabel: o.plan.fitLabel, detail: placementDetail(o.plan, { fileBytes }),
      })),
      alternatives: alternatives.map((a) => ({ id: a.id, kind: a.kind, line: a.line, downloaded: a.downloaded })),
    };
  }

  /**
   * 手元の一つの .gguf を、この機械でどう置くか。計画を立てられないときは、何も付けない（一覧は出す）。
   * 一行と「計画を見る」は、選んである置き方のもの。選べる置き方（`options`）と、別の版（`alternatives`）も付ける。
   */
  async #placementFor(dir: string, ref: string, sizeBytes?: number, backend?: Backend, have: readonly string[] = [ref]): Promise<{
    tooBig: string | null; fit?: string; fitLabel?: string; plan?: string; detail?: string[];
    chosen?: OptionId; options?: unknown[]; alternatives?: unknown[];
  }> {
    try {
      const machine = await this.#placementMachine(dir, backend);
      const model = await placementModelOf(join(dir, ref), ref, sizeBytes);
      // 実測が在れば、速さの目安を実測で置き換える（一行には「実測」か「目安」かが出る）。読めなかった置き方には、そう添える
      const past = await readHistory();
      const tune: PlanTune = (p, of) => applyHistory(p, of, machine, past);
      const options = placementOptions(model, machine, {}, tune);
      const chosen = pickOption(options, await chosenOption(ref));
      const plan = chosen.plan;
      const view = this.#placementView(plan, model.fileBytes);
      const alternatives = placementAlternatives(
        { ...catalogMatch(ref), fileBytes: model.fileBytes, plan }, this.#placementCandidates(have), machine, {}, tune,
      );
      return {
        tooBig: plan.possible ? null : refusalText(ref, plan, model, machine), fit: view.fit, fitLabel: view.fitLabel, plan: view.plan, detail: view.detail,
        ...this.#choicesView(options, chosen.id, alternatives, model.fileBytes),
      };
    } catch {
      return { tooBig: null };
    }
  }

  async #readyToThink(load = true): Promise<string | undefined> {
    const kind = this.#opts.config.runtime?.kind ?? 'inproc';
    // 起動時の読み込みが走っているなら、それを待つ。**二重に読まない。**
    // 待ったあとは、読めていればそのまま通り、読めていなければここで読み直す。
    if (load && this.#preloading) await this.#preloading.catch(() => undefined);
    try {
      const runtime = await this.#localRuntime();
      const models = await runtime.list();
      if (models.length > 0) {
        // この中で読む道では、**読むまで口が立たない。**
        // 先に読ませておかないと、上の層は繋がらない先を叩くことになる。
        /*
         * **llama.cpp の道も、同じ所で送る前に読む。**
         *
         * 起動は `preload`（`#warmLlamacpp`）が唯一の担い手だったので、warm を切った（または先読みが失敗した）機械では、
         * 送りの入口が「準備完了」を返し、llama-server が立っていない繋ぎ先へ会話がそのまま流れていた。
         * llamacpp だけを見る別の分岐で読んでいたのを、GGUF の道（`usesGguf`）として inproc と同じ所にまとめた
         * （片方だけを見る分岐は、もう片方を足したときに置き去りになる。test/inproc.test.ts）。読んでいなければ
         * `NOT_LOADED_YET` を返し、読む段では選び方・入らないときの断り・中身が GGUF かの確かめ・読んでいる間の知らせも同じにする
         */
        if (usesGguf(runtime.id) && runtime.loaded().length === 0) {
          /*
           * **名前の順で先頭を掴まない。**
           *
           * ここは `models[0]`（名前で並べた先頭）を無条件で選んでいた。
           * 検証用に大小いくつも置いてある保存先では、たまたま名前が前に
           * 来た大きいほうが選ばれる。記憶に辛うじて載る大きさだと、
           * 追い出しが起きて読み込みが終わらない。**小さいものが同じ
           * フォルダに在っても見なかった。**
           */
          // 会話が使うのは候補の先頭。読むものも、そちらを先に見る（`#candidateModel`）。
          const wanted = this.#candidateModel(models) ?? this.#opts.config.runtime?.model;
          /*
           * **GPU が無いなら、小さい方を選ぶ。**
           *
           * ここは「載るもののうち、いちばん大きいもの」を選んでいた。
           * GPU の無い機械では、大きいほど読み込みも生成も遅いだけで、
           * 最初の送信で何分も待つことになる（返ってこないのと変わらない）。
           * 大きい方を使いたいときは、設定 → モデル で選べる。
           */
          const machine = await new MachineCache(join(stateDir(), 'machine.json')).get();
          // **読む側が実際に使う backend と VRAM で選ぶ。**nvidia-smi に見えるだけでは
          // GPU で読むとは限らず、VRAM を数えないと載り切らないものを選ぶ。
          const backend = await this.#backendOf(runtime);
          const hasGpu = backend ? backend.gpu !== false : machine.gpuName !== undefined;
          const picked = chooseModel(models, reportedRam(totalmem()), wanted, {
            hasGpu, ...(backend?.vramBytes ? { vramBytes: backend.vramBytes } : {}),
            // 何も選んでいなければ、速いメモリに丸ごと入るもののうち、いちばん大きいもの（選んだものは変えない）
            ...(wanted ? {} : { fast: await this.#fastRefs(models, backend) }),
          });
          if (!picked) return undefined;
          // 利用者が指名したモデルは、合うかどうかに関わらずそのまま使う。合わない（速いメモリに入り切らない）ときは 1 行言うだけ
          if (picked.why === 'named' && !(await this.#fastRefs([picked.chosen], backend)).has(picked.chosen.ref)) {
            this.broadcast({ type: 'log', level: 'info', text: namedSlowNote(picked.chosen.ref) });
          }
          const ref = picked.chosen.ref;
          // メモリより大きいだけでは断らない。GPU に載るだけ載せ、残りはメモリ、入り切らない分は SSD から読む（placement.ts）。
          // 断るのは、どう置いても入らないときだけ。そのときは、何があれば動くかを言う
          let placedLine = '';
          if (!picked.fits) {
            const at = this.#opts.config.runtime?.modelsDir ?? modelsDir();
            const { plan, model: facts, machine: here } = await planHere({
              modelsDir: at, ref, path: modelPath(at, ref),
              ...(picked.chosen.sizeBytes !== undefined ? { sizeBytes: picked.chosen.sizeBytes } : {}),
              ...(backend ? { backend } : {}),
            });
            if (!plan.possible) {
              const others = models.length > 1
                ? `\nこの保存先には ${models.length} 個ありますが、どれも入りません。`
                : '';
              return `${refusalText(ref, plan, facts, here)}${others}\n保存先: ${at}`;
            }
            placedLine = describePlacement(plan);
          }
          // 名前だけ .gguf で中身が別物（配布元の HTML の案内など）を、読みに行かない。
          // 一覧と同じ場所（動いている側の保存先）を見る。保存側を見ると、
          // 立ち上げ直す前の設定とずれて「読めない」と嘘をつく。
          if (!(await looksLikeGguf(modelPath(this.#opts.config.runtime?.modelsDir ?? modelsDir(), ref)))) {
            return `${ref} は GGUF として読めません（先頭に GGUF の印がありません）。`
              + '配布元の同意頁の HTML を落としてしまった形が多いです。ブラウザで開き直して、本物を置いてください。\n'
              + `保存先: ${this.#opts.config.runtime?.modelsDir ?? modelsDir()}`;
          }
          // 読まずに分かることはここまで。読むのは頼まれたときだけ。
          if (!load) return NOT_LOADED_YET;
          const gb = ((picked.chosen.sizeBytes ?? 0) / 1024 ** 3).toFixed(1);
          this.broadcast({
            type: 'log', level: 'info',
            text: `モデルを読み込んでいます: ${ref}（${gb}GB・${CHOICE_WHY[picked.why]}`
              + `${hasGpu ? '' : '・GPU を使わないので、初回は時間がかかります'}）`,
          });
          // メモリより大きいモデルは、どう置くかを先に一行で言う（黙って何分も待たせない）
          if (placedLine) this.broadcast({ type: 'log', level: 'info', text: `${ref} はメモリより大きいので、分けて置きます。${placedLine}` });
          const began = Date.now();
          const since = steadyNow();
          /*
           * **読んでいる間、黙らない。**
           *
           * ここは読み終わるまで一行も出さなかった。数GBを CPU へ載せる間、
           * 画面は「待機中」のまま何も言わない。**押した人には、送ったのに
           * 無視されたようにしか見えない**（実機でそうなった）。
           * 何%まで読めたかは下の層から取れないので、**経っている時間を出す。**
           */
          const ticking = setInterval(() => {
            this.broadcast({
              type: 'log', level: 'info',
              text: `まだ読み込んでいます: ${ref}（${(() => { const pct = runtime.progressOf?.(ref); return typeof pct === 'number' && pct > 0 ? `${pct}%・` : ''; })()}${Math.round((steadyNow() - since) / 1000)} 秒）`,
            });
          }, 10_000);
          ticking.unref?.();
          /*
           * **読み込みの失敗を、一覧の失敗と混ぜない。**
           *
           * ここは外側の catch に落ちていたので、読み込めなかったときに
           * 「モデルの一覧を取れません」と出ていた。一覧は取れている。
           * しかも node-llama-cpp の中の文がそのまま出るので
           * （`The value of "size" is out of range ... Received 7_810_759_...`）、
           * 読んだ人には何をすればいいのか分からない。
           *
           * 実際に、**「モデルを読み込んでいます」から先へ進まないまま
           * 返事が来ない**という形で当たった。
           */
          this.#loading = { ref, began, since };
          this.#jobsChanged();
          try {
            await runtime.ensureLoaded(ref);
          } catch (e) {
            this.#loading = undefined;
            this.#jobsChanged();
            clearInterval(ticking);
            const detail = e instanceof Error ? e.message : String(e);
            this.broadcast({
              type: 'log', level: 'error', text: `読み込めませんでした: ${ref}`,
            });
            /*
             * **理由を、こちらで決めつけない。**
             *
             * 最初は「ファイルが途中までしか落ちていない」と決め打ちで
             * 書いていた。ライブラリ（node-llama-cpp）が読めないときにも
             * そう出るので、**嘘になる。**読む側は在るファイルを消しに行く。
             * 中で出た理由が既に具体的なら、それをそのまま先に出す。
             */
            const looksLikeFile = looksLikeBrokenModelFile(detail);
            const hint = looksLikeFile
              ? 'ファイルが途中までしか落ちていないことが多いです。'
                + '大きさを配布元と見比べて、違っていたら消して取り直してください。'
              : 'モデルのファイルではなく、読む側で止まっています。'
                + '設定 → モデル で、動かし方を選び直すこともできます。';
            return `${ref} を読み込めませんでした。\n${detail.slice(0, 300)}\n${hint}\n`
              + `保存先: ${this.#opts.config.runtime?.modelsDir ?? modelsDir()}`;
          }
          this.#loading = undefined;
          this.#jobsChanged();
          clearInterval(ticking);
          this.broadcast({
            type: 'log', level: 'info',
            text: `読み込みました: ${ref}（${((steadyNow() - since) / 1000).toFixed(1)} 秒）`,
          });
        }
        return undefined;
      }
    } catch (e) {
      // ここも網の向こう（Ollama / llama-server）。生の文をそのまま出さない。
      return `モデルの一覧を取れません（${kind}）: ${describeNet(e)}\n`
        + '設定 → モデル で、動かし方を選び直せます。';
    }
    /*
     * **保存した設定を、無かったことにしない。**
     *
     * ここは**いま動いている**設定だけを見て理由を書いていた。設定 → モデル で
     * 保存先を入れて保存した直後（立ち上げ直す前）は、保存した方に GGUF が
     * 在っても「（古い保存先）に GGUF がありません」と出る。**置いた人は、
     * 置いたはずのものを疑いに行く。**実際にそう出た（画面を押して実測）。
     *
     * 保存した方と食い違っているなら、それを先に言う。
     */
    const liveDir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
    // 理由を書くためだけに読む。読めなければ、いま動いている方を言う
    const savedKind = String((await readSavedRuntime().catch(() => ({} as Record<string, unknown>))).kind ?? kind);
    const savedDir = await savedModelsDir().catch(() => liveDir);
    if (savedKind !== kind || savedDir !== liveDir) {
      const ready = savedKind !== 'inproc' || (await listGguf(savedDir).catch(() => [])).length > 0;
      return '保存した設定は、立ち上げ直すまで効きません。\n'
        + `いま動いているのは ${kind}（${liveDir}）です。保存したのは ${savedKind}（${savedDir}）。\n`
        + (ready
          ? '設定 → モデル の「立ち上げ直す」を押してください。'
          : `${savedDir} に GGUF がありません。そこへ .gguf を1つ置いて、「立ち上げ直す」を押してください。`);
    }

    if (kind === 'ollama') {
      return 'モデルがまだありません。\n'
        + '設定 → モデル で「この中で読む」を選ぶと、GGUF を1つ置くだけで動きます。\n'
        + 'Ollama を使うなら `ollama serve` を立ち上げてください。';
    }
    return `${liveDir} に GGUF がありません。\n`
      + '設定 → モデル に、いま見ている保存先が出ています。そこへ .gguf を1つ置いてください。';
  }

  async #drive(
    session: Session, text: string, resuming?: string,
    /** `request` は、続き（`resuming`）の元のスマホの頼み（やり残しの `requestId`）。 */
    driveOpts: { fromUser?: boolean; said?: string; recall?: string; editor?: EditorHere; images?: ProviderImage[]; request?: string } = {},
  ): Promise<void> {
    const { request: resumedRequest, ...opts } = driveOpts;
    /*
     * 「この依頼のあいだは訊かない」は、その依頼のあいだだけ。
     * 入口ごとに倒すのはやめて、依頼の番号（`session.requestSeq`）で見る
     * （倒し忘れた入口が在った。`#ask` を参照）。ここでは何もしない。
     */
    /*
     * いま選んでいる所は、**その依頼のあいだだけ**持つ。
     *
     * `replace_selection` はここを見て書き換える先を決める。持ち越すと、
     * 次の依頼で**もう選んでいない所**を書き換えることになる。
     */
    this.#editorNow = opts.editor;
    // 前の回の後始末が途中で落ちて、渡しそびれた「次の段」を持ち越さない（この回の終わりが決め直す。拾い損ねた分は見回りが拾う）
    this.#nextStep = undefined;
    // 動いている会話。出来事に添えて流す。画面は、見ている会話のものだけを描く。
    const conversationId = this.#loadedId;
    this.#runningId = conversationId;
    this.#inFlight = { conversationId, asked: text, text: '', seq: 0 };
    // やり残しの続きとして本体が自分から再開した。そのやり残しを出した頼みが本体の都合で止まっていたなら、記録も作業中に戻す
    // （やり残しが頼みの回から出たものかは、やり残しの `requestId` で見る。会話だけで見ると、PC の画面で続けた分の続きで、終わった頼みを戻す）
    if (resuming && conversationId && resumedRequest) this.#requests?.resumed(resumedRequest, conversationId);
    this.broadcast({ type: 'busy', busy: true, conversationId });
    // どう終わったか。**終わり方を見て、やり残しを控える。**
    let settled: { reason: string; verified: boolean; checked: string; denied?: boolean } | undefined;
    // 道具が実際に動いたか。**一段の合否は、言葉ではなくここで見る。**
    // 「では、このあと直します」と言っただけの回を「済んだ」と数えていた。
    let didSomething = false;
    // やり残しを書き終えたら解く。止める側（`stop`）が、止めた依頼のやり残しを書き終えるまで待つのに使う
    let recorded: () => void = () => undefined;
    const recording = new Promise<void>((r) => { recorded = r; });
    this.#recording.add(recording);
    try {
      for await (const event of session.send(text, opts)) {
        if (event.type === 'settled') {
          settled = { reason: event.reason, verified: event.verified, checked: event.checked, ...(event.denied ? { denied: true } : {}) };
          if (event.model) this.#lastAnswered = event.model;
        }
        if (event.type === 'toolEnd' && event.ok) didSomething = true;
        let seq: number | undefined;
        if (event.type === 'text' && this.#inFlight) {
          this.#inFlight.text += event.delta;
          seq = ++this.#inFlight.seq;
        }
        this.broadcast({ type: 'session', event, conversationId, ...(seq !== undefined ? { seq } : {}) }, resolvePath(session.root));
      }
    } catch (e) {
      this.broadcast({ type: 'log', level: 'error', text: (e as Error).message });
    } finally {
      this.#inFlight = undefined;
      this.#editorNow = undefined;
      try {
        await this.#recordUnfinished(text, settled, resuming, didSomething, { ...(opts.said ? { said: opts.said } : {}), ...(conversationId ? { ranIn: conversationId } : {}) });
      } finally {
        recorded();
        this.#recording.delete(recording);
      }
      // 戻り先が増えたことを画面へ。**触ったのに出ていないと、
      // 戻せることに気づけない。**
      this.broadcast({ type: 'undo' });
      // 大きすぎて控えられなかったものは言う。戻せると思って戻せない、をなくす。
      const skipped = session.undo.takeSkipped();
      if (skipped.length > 0) {
        this.broadcast({
          type: 'log', level: 'warn',
          text: `大きすぎるので控えていません（戻せません）: ${skipped.join(', ')}`,
        });
      }
      // **残してから、次へ進む。**先に次を流すと、落ちたときに
      // その回のやりとりが消える。
      await this.#persist(session);
      this.#runningId = undefined;
      // 作業中に作業場を変えていたら、ここで変えた作業場へ切り替える（空いたことを言う前に。言った直後の口が前の本体に当たらない）
      await this.#retireIfRootMoved();
      this.broadcast({ type: 'busy', busy: false, conversationId });
      // 作業で記憶やファイルが動いている。画面の材料を取り直させる。
      this.broadcast({ type: 'stateChanged' });
      await this.#drainQueue(session);
      /*
       * 通った段の次は、この回の後始末を全部終えてから始める。始めるのは次の巡り（setTimeout 0）で、呼んだ側の片づけ
       * （`#driveStep` の finally の `#step`・`#resuming` を外す所）が先に済む。順番待ちを流したなら `#continueStep` が譲る（人の依頼が先）
       */
      const next = this.#takeNextStep();
      if (next) setTimeout(() => { this.#bg(this.#continueStep(next.session, next.item), '次の段が落ちました'); }, 0);
    }
  }

  /**
   * やり残しの続きを、こちらから始める。
   *
   * **これが「自律的に進める」の中身。**控えるだけでは、人が言い直すまで
   * 動かない。手が空いた時点で、こちらから拾う。
   *
   * すぐには戻らない（`BACKOFF_MS`）。落ちた直後にそのまま戻すと、
   * 同じところで同じように落ちて、枠と電気を使うだけになる。
   *
   * 一度に一つだけ。まとめて始めると、どれが動いているのか分からなくなる。
   */
  async #resumeUnfinished(session: Session): Promise<boolean> {
    let item;
    try {
      item = await this.#unfinished.due(Date.now(), resolvePath(session.root));
    } catch { return false; }
    if (!item) return false;
    /*
     * 続きを始める（#drive を呼ぶ）まで、本体の手を押さえる。押さえずにいたので、割る問い合わせを待つ間に来た送りが空いた本体で
     * 走り出し、その後でこちらが載っている会話を入れ替え、走っている依頼の残りが別の会話の文脈で進み、別のファイルへ書かれた
     */
    this.#prep += 1;
    let began = false;
    try {
      const how = await this.#resumeHeld(session, item);
      began = how === 'started';
      // 始めずに済ませた回（取り消された・止めた・閉じた・読めない）も、この見回りの仕事はした。考えごとへは進まない
      return how !== 'none';
    } finally {
      this.#prep -= 1;
      if (!began) this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました');
    }
  }

  /** やり残しの続き。走らせた（started）・走らせずに済ませた（settled）・手を付けなかった（none） */
  async #resumeHeld(session: Session, item: Unfinished): Promise<StepOutcome | 'none'> {
    // モデルが無ければ（まだ読んでいない場合も含めて）、続けようがない。
    // **ここでも読み込みは始めない。**控えはそのまま残る。
    if (await this.#readyToThink(false)) {
      this.#idleHoldUntil = steadyNow() + 10 * 60_000;
      return 'none';
    }

    // **黙って動き出さない。**知らないうちに作業場が変わるのが、いちばん怖い。
    this.broadcast({
      type: 'log', level: 'info',
      text: `やり残しの続きを始めます（${item.attempts + 1} 回目）: ${item.request.split('\n')[0]?.slice(0, 60) ?? ''}`,
    });
    this.#resuming = item.id;
    this.#resumingFor = item.requestId ? { item: item.id, request: item.requestId } : undefined;

    // **二度目からは、同じ大きさで挑まない。**
    // 一度落ちたものを、もう一度そのまま渡しても通らない。歩ける大きさに
    // 割って、一段ずつ進む。割り方は、そのモデルが実際にこなせた歩幅から決める。
    if (item.attempts >= 1) {
      let stepped: StepOutcome | 'whole';
      try {
        stepped = await this.#driveStep(session, item);
      } catch (e) {
        // 段取りの記録を書けない（ディスクが一杯・掴まれている）。続きの状態を戻し、10 分は割り直さない（戻さずにいたので「続き」が
        // 出たまま、見回りのたびに割る問い合わせを繰り返し、モデルを塞いだ）
        this.#resuming = undefined;
        this.#idleHoldUntil = steadyNow() + 10 * 60_000;
        this.broadcast({ type: 'log', level: 'warn', text: `段取りの記録を書けないので、やり残しの続きを止めます（${(e as Error).message}）` });
        return 'settled';
      }
      // 割れなかった（whole）ときだけ丸ごと進める。取り消された・止めた・閉じた（settled）を「割れなかった」と読み、
      // 取り消された依頼を丸ごと走らせていた
      if (stepped !== 'whole') return stepped;
    }
    // 元の会話へ戻して続ける。別の会話で続けると、話が二つに割れる。
    // 比べるのは本体に載っている会話（`#loadedId`）。載せ替えは `#loadInto` を通す（前は履歴だけ入れ替えて載っている会話の名前を
    // 変えず、続きのやりとりを、前に載っていた別の会話のファイルへ書いていた）
    if (item.conversationId && item.conversationId !== this.#loadedId) {
      const loaded = await this.#loadInto(session, item.conversationId).then(() => undefined, (e: unknown) => e as Error);
      if (loaded) {
        // 読めない会話の続きを、いま載っている別の会話で走らせない（その会話のファイルへ書いていた）。
        // 回数は数えない（数えると、読めないだけで諦める方へ進む）。次の見回りでまた試す
        this.broadcast({ type: 'log', level: 'warn', text: `やり残しの会話の記録を読めないので、今回は続けません（${loaded.message}）` });
        this.#resuming = undefined;
        // 後ろへ回す（回さないと、見回りのたびに同じ一件を選び、後ろのやり残しも考えごとも回らなかった）
        await this.#unfinished.postpone(item.id).catch(() => undefined);
        return 'settled';
      }
      // 見ている会話（`#conversationId`）は替えない。替えていたので、画面が黙って再開した会話へ移り、次に打った分もそちらへ入った
      this.broadcast({ type: 'conversations' });
    }
    // 載せ替えや割る問い合わせを待つ間に取り消されていたら、走らせない
    if (!(await this.#stillUnfinished(item.id))) {
      this.#resuming = undefined;
      return 'settled';
    }
    // スマホの頼みの「止める」「やり直す」が、この続きをやめていたら走らせない（ここから #drive までは await を挟まない）
    if (this.#withdrawnResume(item)) return 'settled';
    // 続きの文はこちらが組み立てたもの。利用者の言葉として判じない。
    this.#bg(
      // 記憶の題は打った分（全文の一行目を代わりに）。続きの文は元の依頼の全文を含むので、題にすると添付の中身が記憶に残る
      // 呼び戻しは打った分で引く（古い記録で打った分が無ければ呼び戻さない。一行目は添付の見出しのことがある）
      this.#drive(session, resumePrompt(item), item.id, {
        fromUser: false, said: saidOf(item), recall: item.said ?? '', ...(item.requestId ? { request: item.requestId } : {}),
      })
        .finally(() => { this.#resuming = undefined; }),
      'やり残しの続きが落ちました',
    );
    return 'started';
  }

  /**
   * 元の依頼がもう「やり残し」に無い段取りを閉じる。やり残しが減る所（取り消した・片づいた・諦めた・溜めすぎで落とした）で呼ぶ。
   * 閉じられなくても、やり残しの側は済んでいるので投げない（次に減ったときにまた閉じる）。
   */
  /** そのやり残しが、まだ抱えられているか。読めなければ「在る」とみなす（取り消されたと取り違えて止めない）。 */
  async #stillUnfinished(id: string): Promise<boolean> {
    try {
      return (await this.#unfinished.list({ strict: true })).some((u) => u.id === id);
    } catch {
      return true;
    }
  }

  async #settleGoals(): Promise<void> {
    try {
      // 読めなかったら閉じない（空と取り違えると、進めている段取りまで全部閉じる）。
      const live = new Set((await this.#unfinished.list({ strict: true })).map((u) => u.request));
      await this.#goals.retain(live);
    } catch { /* 上に書いたとおり */ }
  }

  /**
   * 段取りを立てて、**一段だけ**進める。
   *
   * ここが「その機械のそのモデルに合わせる」の実体。
   *
   *   「src を直して」          4B には大きすぎる。読んだだけで力尽きる
   *   「src/a.ts の型を直して」 これなら通る
   *
   * 一度に一段。全部やらせない。一段ごとに通ったかを見て、
   * 通れば次へ、落ちれば**もっと小さく割り直す**。
   *
   * 割れなかったら false を返す（**割れないことは、進めない理由にならない**。
   * 呼ぶ側が、これまでどおり丸ごと渡す道へ落ちる）。
   */
  async #driveStep(session: Session, item: { id: string; request: string; note: string; requestId?: string }): Promise<StepOutcome | 'whole'> {
    // `network` は中へ渡すだけなので、歩幅は中の先頭のモデルで覚える（前に覚えた分をそのまま使う）
    const model = innerCandidates(session.candidates)[0] ?? '(不明)';
    const stride = await this.#stride.get(model, session.contextTokens);

    // 段取りの記録を読めないときは、今回は進めない。「無い」と取り違えると、立て直して二つ目を作る・
    // 残っている段を「無い」と読んで閉じ、やり残しを「済んだ」にする（下の next）。
    const unreadable = async (e: unknown): Promise<'settled'> => {
      this.broadcast({ type: 'log', level: 'warn', text: `段取りの記録を読めませんでした（${(e as Error).message}）。今回は進めません` });
      this.#resuming = undefined;
      // 後ろへ回す（同じ一件で見回りが止まり続けないように。回数は数えない）
      await this.#unfinished.postpone(item.id).catch(() => undefined);
      return 'settled';
    };
    let goal: Goal | undefined;
    try {
      goal = (await this.#goals.openGoals()).find((g) => g.request === item.request);
    } catch (e) {
      return unreadable(e);
    }
    if (!goal) {
      this.broadcast({
        type: 'log', level: 'info',
        text: `一度で通らなかったので、段に割ります（歩幅: ${strideText(stride.size)}）`,
      });
      const { value: steps, stopped } = await this.#stoppable((signal) => decompose(session.orchestrator, {
        candidates: session.candidates,
        request: item.request,
        size: stride.size,
        note: item.note,
        signal,
      }));
      // ■で止めた。「割れなかった」と読んで丸ごと進めない（止めたのに走り出す）。やり残しは残るので、次の見回りでまた試す
      if (stopped) {
        this.broadcast({ type: 'log', level: 'info', text: '止めたので、段に割るのをやめました' });
        // 続きの状態も戻す（戻さないと、仕事の一覧に「やり残しの続き」が出たまま、やり直しの口も断り続ける）
        this.#resuming = undefined;
        return 'settled';
      }
      if (steps.length === 0) {
        this.broadcast({ type: 'log', level: 'warn', text: '段に割れませんでした。丸ごと進めます。' });
        return 'whole';
      }
      // 割っている間（モデルへの問い合わせ）に取り消されていたら、立てない。立てると、取り消した依頼の段取りが残る。
      // 丸ごとにも進めない（「割れなかった」と同じ値を返していたので、取り消した依頼を丸ごと走らせた）
      if (!(await this.#stillUnfinished(item.id))) {
        this.#resuming = undefined;
        return 'settled';
      }
      goal = await this.#goals.open(item.request, steps);
      this.broadcast({ type: 'unfinished' });
    }

    let step: Awaited<ReturnType<Goals['next']>>;
    try {
      step = await this.#goals.next(goal.id);
    } catch (e) {
      return unreadable(e);
    }
    if (!step) {
      // 全部片づいた（塞がったものも含めて、もう手を付けない）。
      await this.#goals.close(goal.id);
      const p = progressOf(goal);
      const stuck = goal.steps.filter((st) => st.state === 'blocked');
      if (stuck.length === 0) {
        this.broadcast({ type: 'log', level: 'info', text: `段取りを終えました（済 ${p.done}）` });
        // 全部通った。やり残しとしても片づける。
        await this.#unfinished.done(item.id);
        this.broadcast({ type: 'unfinished' });
        this.#resuming = undefined;
        return 'settled';
      }

      // **手が付かなかった段があるなら、丸ごと投げ直さない。**
      // 割っても通らなかったものを、まとめて渡せば通る道理がない。
      // ここで諦め、**何が出来て何が出来なかったかを言う**。
      // 黙って消すと、頼んだことが消えたようにしか見えない。
      await this.#unfinished.cancel(item.id);
      this.broadcast({
        type: 'log', level: 'warn',
        text: `${p.done} 段は出来ましたが、次の段は手が付きませんでした。ここで止めます。\n`
          + stuck.map((st) => `  ・${st.instruction}`).join('\n')
          + '\n割り直しても通らなかったので、大きさの問題ではありません。'
          + '前提が足りないか、この作業場では出来ないことのようです。',
      });
      this.broadcast({ type: 'unfinished' });
      this.#resuming = undefined;
      return 'settled';
    }

    // スマホの頼みの「止める」「やり直す」が、この続きをやめていたら走らせない（ここから #drive までは await を挟まない）
    if (this.#withdrawnResume(item)) return 'settled';
    const p = progressOf(goal);
    // 何段目かは、段の並びの中の位置で数える。済んだ数 + 1 だと、手前に塞がった段があるとずれる（同じ番号が二度出る）。
    const at = goal.steps.filter((st) => st.state !== 'split').findIndex((st) => st.id === step.id) + 1 || p.done + 1;
    this.broadcast({
      type: 'log', level: 'info',
      text: `一歩ずつ進めます（${at}/${p.total}）: ${step.instruction}`,
    });
    const mine = { goalId: goal.id, stepId: step.id, model };
    this.#step = mine;
    this.#bg(
      this.#drive(
        session, stepPrompt(item.request, step.instruction, at, p.total), item.id,
        // 呼び戻しは、段の中身と元の依頼で引く（元の依頼だけだと、どの段でも同じ覚えが添えられる）
        {
          fromUser: false, said: saidOf(item), recall: `${step.instruction}\n${saidOf(item)}`,
          ...(item.requestId ? { request: item.requestId } : {}),
        },
      )
        // 外すのは自分の段のときだけ。次の段が先に始まっていたら、その段の `#step`・`#resuming` を消さない
        // （消すと、次の段の終わりを依頼全体の終わりと読んで、残りの段ごとやり残しを閉じる）
        .finally(() => { if (this.#step === mine) { this.#resuming = undefined; this.#step = undefined; } }),
      '一歩ずつの実行が落ちました',
    );
    return 'started';
  }

  /**
   * 通った段の次を、待たずに始める。
   *
   * **人の依頼が先。**作業中・支度中・順番待ちがあるなら、始めない
   * （次の見回りが拾う）。
   */
  async #continueStep(session: Session, item: { id: string; request: string; note: string; requestId?: string }): Promise<void> {
    if (this.#busyNow(session) || this.#queue.length > 0) return;
    // 置いている間に本体を畳んでいたら（作業場を変えた等）、畳んだ本体では進めない。やり残しは残っているので、見回りが拾う
    if (session !== this.#session) return;
    // 前の段の終わりから少し置いて呼ばれる。その間に取り消されていたら、進めない（段取りを立て直さない）。
    // 段を始めるまで本体の手を押さえる（やり残しの再開と同じ。割る問い合わせを待つ間に来た送りと、載っている会話を取り合った）
    this.#prep += 1;
    let started = false;
    try {
      if (!(await this.#stillUnfinished(item.id))) return;
      this.#resuming = item.id;
      this.#resumingFor = item.requestId ? { item: item.id, request: item.requestId } : undefined;
      const how = await this.#driveStep(session, item).catch((e: unknown) => {
        this.broadcast({ type: 'log', level: 'warn', text: `次の段を始められませんでした（${(e as Error).message}）` });
        return 'settled' as const;
      });
      // 割れなかった（whole）は、続きの段では丸ごとに進めない（次の見回りが拾う）
      started = how === 'started';
      if (!started) this.#resuming = undefined;
    } finally {
      this.#prep -= 1;
      if (!started) this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました');
    }
  }

  /**
   * 一段ぶんの結果を書き戻す。**通った跡で歩幅を測る。**
   */
  async #settleStep(done: boolean, session: Session): Promise<void> {
    const at = this.#step;
    if (!at) return;
    await this.#stride.record(at.model, session.contextTokens, done).catch(() => undefined);
    if (done) {
      await this.#goals.succeed(at.goalId, at.stepId);
      this.broadcast({ type: 'unfinished' });
      return;
    }
    let action: Awaited<ReturnType<Goals['fail']>>;
    try {
      action = await this.#goals.fail(at.goalId, at.stepId);
    } catch (e) {
      // 記録を読めない。数えずに段を開いたまま残す（塞いだことにしない）。次にまた試す
      this.broadcast({ type: 'log', level: 'warn', text: `段の結果を記録できませんでした（${(e as Error).message}）。この段は次にまた試します` });
      return;
    }
    if (action.do === 'retry') {
      this.broadcast({ type: 'log', level: 'info', text: 'この一歩は通りませんでした。もう一度試します。' });
    } else if (action.do === 'block') {
      await this.#goals.block(at.goalId, at.stepId);
      // **一段で全部を止めない。**止めると、独立して進められる残りまで道連れ。
      this.broadcast({
        type: 'log', level: 'warn',
        text: 'この一歩は、割り直しても通りませんでした。ここは手が付かないものとして、次へ進みます。',
      });
    } else {
      // **もっと小さく割り直す。**同じ大きさで挑み直しても通らない。
      const goal = (await this.#goals.list()).find((g) => g.id === at.goalId);
      const step = goal?.steps.find((s) => s.id === at.stepId);
      if (!goal || !step) return;
      const stride = await this.#stride.get(at.model, session.contextTokens);
      this.broadcast({
        type: 'log', level: 'info',
        text: `この一歩が通らないので、もっと小さく割り直します（歩幅: ${strideText(stride.size)}）`,
      });
      const { value: smaller, stopped } = await this.#stoppable((signal) => decompose(session.orchestrator, {
        candidates: session.candidates,
        request: step.instruction,
        size: stride.size,
        note: '一度で通らなかった段です。もっと細かく割ってください。',
        signal,
      }));
      // ■で止めた。割れなかったとして段を塞がない（開いたまま残し、次にまた試す）
      if (stopped) {
        this.broadcast({ type: 'log', level: 'info', text: '止めたので、割り直すのをやめました。この段は次にまた試します' });
        this.broadcast({ type: 'unfinished' });
        return;
      }
      if (smaller.length === 0) {
        await this.#goals.block(at.goalId, at.stepId);
        this.broadcast({ type: 'log', level: 'warn', text: '割り直せませんでした。次の段へ進みます。' });
      } else {
        await this.#goals.split(at.goalId, at.stepId, smaller);
      }
    }
    this.broadcast({ type: 'unfinished' });
  }

  /**
   * やり残しを控える／片づける。
   *
   * ここまで、40往復で切れても、押し戻しても動かなくても、**そこで終わり**
   * だった。次に人が同じことを言い直すまで、誰も続けない。
   * 「自律的に進める」と言いながら、続きは人が覚えている前提だった。
   *
   * 覚えるのはこちらの仕事。
   */
  async #recordUnfinished(
    text: string, settled: { reason: string; verified: boolean; checked: string; denied?: boolean } | undefined,
    resuming?: string, didSomething = true,
    /**
     * `beside` は横で走らせた会話の分。段取り（本体の一段）には触らず、この会話のやり残しとして記録する。
     * `ranIn` は本体で走らせた会話（走り出した時点で載っていた会話）。
     */
    opts: { beside?: string; said?: string; ranIn?: string } = {},
  ): Promise<void> {
    // **済んだかどうかは「確かめて落ちていないこと」で見る。**
    // 「確かめて通った」を条件にすると、試験の無い作業場で
    // 何をしても永久に済まない（実際にそうなった）。
    const done = settled?.reason === 'completed' && settled.checked !== 'failed' && settled.checked !== 'unsure';
    /*
     * **止めた回は、落ちた回に数えない。**■ で止めた段を「落ちた」と数えていたので、二度止めると割り直し、
     * 割った先の段は一度で塞いで、依頼ごと「ここで止めます」とやり残しから外していた。歩幅も縮めていた。
     * 割るのを止めたとき（`#stoppable`）は既にそう扱っている。そちらに揃える。
     */
    const stopped = settled?.reason === 'aborted';
    try {
      /*
       * 続きとして流している間に、そのやり残しが外で閉じられた（利用者が取り消した・溜めすぎで落とした）。
       * 段取りも閉じてあるので、段の結果も書かず、片づいた・諦めたとも言わない（取り消したものに done を書き足し、
       * 「片づきました」と出していた）。
       */
      if (resuming && !opts.beside && !(await this.#stillUnfinished(resuming))) {
        this.#resuming = undefined;
        this.broadcast({ type: 'unfinished' });
        return;
      }
      /*
       * 人が止めた頼み（スマホの「止める」・PC の ■。docs/PHONE.md の「頼み」）は、やり残しにしない。やり残しに書いていたので、止めた頼みを
       * 見回りが 1 分ほどで勝手に続け、スマホは「止まった」と見せたまま、PC だけが作業を続けていた。続きとして走らせていた回なら、
       * そのやり残しもやめる（数えて後へ回すと、また勝手に始まる）。PC の画面の「戻す」から戻せる。
       * 頼みは終わりの合図（busy: false）まで作業中なので、ここで見分けられる。本体を閉じて止まった回は、閉じる側が先に
       * 頼みを「止まった」にしているので、ここを通らずにやり残しに書く（起こし直したあと、本体が続ける）
       */
      const ranIn = opts.beside ?? opts.ranIn;
      if (stopped && ranIn && this.#requests?.runningIn(ranIn)) {
        if (resuming) {
          await this.#unfinished.cancel(resuming, { byUser: true });
          this.#resuming = undefined;
          await this.#settleGoals();
          this.broadcast({ type: 'log', level: 'info', text: '止めた頼みなので、やり残しの続きはやめました（PC の画面の「戻す」で戻せます）' });
          this.broadcast({ type: 'unfinished' });
        }
        return;
      }
      /*
       * 利用者が断った命令をもう一度求めて打ち切った回（`denied`）も、やり残しにしない。やり残しに書くと、見回りが自分から続け、続きの回は
       * 断った覚えを持たないので、同じ命令の許可を、利用者にまた聞く（諦めるまでに 3 回）。続きとして走らせていた回なら、そのやり残しもやめる。
       * 打ち切った訳は、会話に出ている（終わり方は noProgress で、その detail）。続けたいときは、利用者が頼み直す
       */
      if (settled?.denied) {
        if (resuming) {
          await this.#unfinished.cancel(resuming, { byUser: true });
          this.#resuming = undefined;
          await this.#settleGoals();
          this.broadcast({ type: 'log', level: 'info', text: '断った命令をもう一度求めたので、やり残しの続きはやめました（PC の画面の「戻す」で戻せます）' });
          this.broadcast({ type: 'unfinished' });
        }
        return;
      }
      // 一段ぶんを進めていたなら、その結果を先に書き戻す。
      // **通った跡で歩幅を測る。**言い訳ではなく、通ったかどうかで。
      const stepping = opts.beside ? undefined : this.#step;
      if (stepping) {
        const session = this.#session;
        // **一段は、道具が動いていなければ済んだことにしない。**
        // 段は「やること」を渡している。喋っただけの回を済みにすると、
        // 何もしていない段取りが、順調に進んだ顔で終わる。
        if (session && !stopped) await this.#settleStep(done && didSomething, session);
        // **段取りの途中は、やり残しを閉じない。**まだ段が残っている。
        const mine = (await this.#goals.list()).find((g) => g.id === stepping.goalId);
        /*
         * 一段を走らせている間に、段取りが外で閉じられた（利用者がやめて、すぐ戻した）。やり残しは戻っているが、
         * 段取りは閉じたまま。ここで下へ落ちると、一段が済んだだけで依頼全体を「片づいた」と閉じる。
         * 何も書かずに抜け、次に手を付けるときに段取りを割り直させる。
         */
        if (resuming && !mine) {
          this.#resuming = undefined;
          this.broadcast({ type: 'unfinished' });
          return;
        }
        if (resuming && mine && !isSettled(mine)) {
          // 止めた段は、すぐには拾い直さない（止めた直後の見回りが、同じ段をまた始めない）。回数は数えない。
          if (stopped) await this.#unfinished.postpone(resuming);
          this.broadcast({ type: 'unfinished' });
          // 通った段の次は、**待たずに次へ**。一段ごとに見回りを待つと、
          // 10段の段取りで待ち時間だけ5分になる。
          //
          // 落ちた段のあとだけ間を置く（次の見回りに任せる）。詰めて回すと、
          // 落ちているときに同じところを高速で叩き続けることになる。
          //
          // **人の依頼が先。**順番待ちがあるなら、そちらを先に流す
          // （この直後に #drainQueue が回る）。
          const goOn = done && didSomething && this.#queue.length === 0;
          if (goOn) {
            const session2 = this.#session;
            const item = (await this.#unfinished.list()).find((u) => u.id === resuming);
            if (session2 && item) {
              // 立て続けに始めない。この回の後始末（会話の書き込み・順番待ちの掃き出しまで）を終えてから、`#drive` の終わりが始める。
              // 時計（100ms 後）で始めていたので、後始末が 100ms を超える機械では前の回の終わりと重なった（`#nextStep`）
              this.#nextStep = { session: session2, item };
            }
          }
          return;
        }
        /*
         * 段取りの最後の段が通っても、手前に塞がった段があれば「片づいた」と言わない（`#driveStep` の「段が残っていない」と同じ扱い）。
         * 塞がった段も済んだ側に数える（`isSettled`）ので、ここへ落ちて「やり残しが片づきました」と出し、やり残しも閉じていた
         */
        // 最後の段が落ちて塞がれた回（done は偽）も、段取りが片づいていれば止めて並べる（次の見回りまで一周待たせない）
        const stuckSteps = resuming && mine && isSettled(mine) ? mine.steps.filter((st) => st.state === 'blocked') : [];
        if (resuming && stuckSteps.length > 0) {
          await this.#unfinished.cancel(resuming);
          await this.#settleGoals();
          this.broadcast({
            type: 'log', level: 'warn',
            text: `${progressOf(mine!).done} 段は出来ましたが、手が付かなかった段があります。ここで止めます。\n`
              + stuckSteps.map((st) => `  ・${st.instruction}`).join('\n'),
          });
          this.broadcast({ type: 'unfinished' });
          return;
        }
      }

      // 続きとして流したものが片づいたなら、控えから外す。
      if (resuming && done) {
        await this.#unfinished.done(resuming);
        await this.#settleGoals();
        this.broadcast({ type: 'log', level: 'info', text: 'やり残しが片づきました' });
        this.broadcast({ type: 'unfinished' });
        return;
      }
      if (resuming && stopped) {
        // 止めただけ。回数は数えず、すぐには拾い直さない（止めた直後に見回りがまた始めない）。
        await this.#unfinished.postpone(resuming);
        this.broadcast({ type: 'log', level: 'info', text: '止めたので、やり残しはしばらく置いてからまた試します（回数には数えません）' });
        this.broadcast({ type: 'unfinished' });
        return;
      }
      if (resuming) {
        // まだ終わっていない。次はもっと後にする。
        const { gaveUp, attempts } = await this.#unfinished.bump(resuming);
        if (gaveUp) await this.#settleGoals();
        this.broadcast({
          type: 'log', level: gaveUp ? 'warn' : 'info',
          text: gaveUp
            ? `${attempts} 回試しても終わらないので、やり残しを諦めました。手で見てください。`
            : `やり残しは、しばらく置いてからまた試します（${attempts} 回目）`,
        });
        this.broadcast({ type: 'unfinished' });
        return;
      }
      if (done || !settled) return;

      const why = settled.reason === 'maxTurns' ? 'maxTurns'
        : settled.reason === 'noProgress' ? 'noProgress'
        : settled.reason === 'completed' ? 'unverified'
        : 'failed';
      // 走った会話（本体に載っている会話）。見ている会話は走っている間にも選び直せるので、それで記録すると別の会話の続きになる
      const ranConversation = opts.beside ?? this.#loadedId;
      // スマホの頼みの回なら、その頼みの名前も書く（スマホが「続ける」と見せ、続きで作業中に戻すのは、その頼みから出たやり残しだけ）
      const owner = ranIn && ranIn === ranConversation ? this.#requests?.ownerOf(ranIn) : undefined;
      const added = await this.#unfinished.add({
        request: text,
        ...(opts.said ? { said: opts.said } : {}),
        why,
        note: settled.reason,
        ...(ranConversation ? { conversationId: ranConversation } : {}),
        ...(owner ? { requestId: owner } : {}),
        // 走った作業場（本体はまだ畳んでいない。作業中に作業場を変えていても、依頼が走ったのはこちら）
        root: resolvePath(this.#session?.root ?? this.#workRoot()),
      });
      // 溜めすぎで古いものを落としたなら、その段取りも閉じる。
      await this.#settleGoals();
      // **溜めすぎて閉じた分も言う。**上限を超えると古い方から諦めるが、
      // それが見えないと、頼んだことが黙って消えたようにしか見えない。
      const dropped = this.#unfinished.takeDropped();
      if (dropped.length > 0) {
        this.broadcast({
          type: 'log', level: 'warn',
          text: `やり残しが溜まりすぎたので、古い方から ${dropped.length} 件を諦めました`
            + `（${dropped.map((d) => d.request.split('\n')[0]!.slice(0, 30)).join(' / ')}）`,
        });
      }
      if (!added) return;
      // **黙って控えない。**知らないうちに勝手に動き出すのがいちばん怖い。
      this.broadcast({
        type: 'log', level: 'info',
        text: `終わっていないので、手が空いたら続きをやります（${whyText(why)}）`,
      });
      this.broadcast({ type: 'unfinished' });
    } catch (e) {
      this.broadcast({ type: 'log', level: 'error', text: `やり残しを控えられません: ${(e as Error).message}` });
    }
  }

  /**
   * 送るものを組み立てる。添付を前に、指名を開いた依頼を後ろに。
   *
   * **上限は窓から決める。**固定の文字数だと、狭い窓では添付だけで溢れる
   * （窓 4096 の相手に 40,052 文字を渡していた。5 件なら 200,268 文字で 49 倍）。
   * 添付も指名も依頼の一部で、**刈る側は落とせない**。
   *
   * 取り分は一つで、添付が使った分を指名から引く。別々に取ると、
   * 合計を誰も見ていないことになる。
   *
   * ここに寄せているのは、**同じ組み立てが二か所にあった**ため。
   * 窓から決める形に直したとき、送り口だけ直して順番待ちの方が
   * 取り残されていた。
   */
  async #compose(
    session: Session, text: string, attached: string[], editor?: EditorHere, opts: { imagesWithheld?: string } = {},
  ): Promise<Composed> {
    const room = mentionBudget(session.contextTokens);
    // 画像を読めるモデルにだけ、画像そのものを渡す（読めないなら、添えたことと保存先だけを文で伝える）
    const hasImage = !opts.imagesWithheld && attached.some((id) => this.#attachments.get(id)?.kind === 'image');
    const canSeeImages = hasImage ? await session.canSeeImages() : false;
    const got = canSeeImages
      ? await this.#attachments.images(attached).catch(() => ({ images: [], passed: new Set<string>() }))
      : { images: [], passed: new Set<string>() };
    const images = got.images;
    const extra = attached.length > 0
      ? await this.#attachments.describe(attached, {
        chars: room, canSeeImages, passedImages: got.passed,
        ...(opts.imagesWithheld ? { imagesWithheld: opts.imagesWithheld } : {}),
      }).catch(() => '')
      : '';
    // 開いている所は、依頼と同じ枠から取る（添付の後、指名の前）。
    const here = describeEditorHere(editor, Math.min(2000, Math.floor(room.total / 4)));
    const named = await expandMentions(text, this.#workRoot(), {
      contextTokens: session.contextTokens,
      totalBytes: Math.max(400, room.total - extra.length - here.length),
    }).catch(() => ({ text, reads: [] }));
    for (const r of named.reads) {
      if (!r.ok) this.broadcast({ type: 'log', level: 'warn', text: `指名を読めません ${r.path}: ${r.body}` });
    }
    // **依頼を末尾に置く。**前に長い中身を積むので、指示が埋もれないようにする。
    return { text: [extra, here, named.text].filter((x) => x).join('\n\n'), images };
  }

  /**
   * 順番待ちを、前から1つ流す。
   *
   * **一度に1つだけ。**残りは、その仕事が終わったあとの `#drive` が続ける。
   * ここで全部回すと、途中で中断されても止まらない。
   */
  async #drainQueue(session: Session): Promise<void> {
    /*
     * 流す口は複数ある（本体の依頼の終わり・横の走者の終わり・見回り）。本体が塞がっていれば流さない。
     * 取り出してから走り出すまで（履歴の載せ替えと組み立ての await の間）は「準備中」にしておく。
     * しておかないと、その隙に別の口がもう一つ取り出し、二つの載せ替えが混ざる。
     */
    if (this.#mainBusy(session)) return;
    // 横で走っている会話の分は飛ばす（その会話の中では一つずつ。横が終われば流れる）。
    const at = this.#queue.findIndex((q) => !this.#side.has(q.conversationId));
    const next = at >= 0 ? this.#queue.splice(at, 1)[0] : undefined;
    this.broadcast({ type: 'queue', waiting: this.#queue.length });
    if (!next) return;
    this.#prep += 1;
    let full: Composed;
    try {
      // 前の作業場の本体なら畳んで組み直す（作業中に作業場を変えたあと、最初に空いた所がここのことがある）
      if (await this.#retireIfRootMoved({ mine: true }) || this.#session !== session) session = await this.session();
      await this.#loadInto(session, next.conversationId);
      full = await this.#compose(session, next.text, next.attached, next.editor);
    } catch (e) {
      /*
       * **始められなかった依頼を、黙って落とさない。**取り出してから走り出すまでに落ちると（会話の記録を読めない等）、
       * 前は取り出した依頼ごと消えていた。先頭へ戻して次の機会に回す。続けて落ちるなら、文を添えて送り直しを頼む。
       */
      const failures = (next.failures ?? 0) + 1;
      const head = next.text.split('\n')[0]?.slice(0, 60) ?? '';
      if (failures < UiServer.QUEUE_TRIES) {
        this.#queue.splice(Math.max(0, at), 0, { ...next, failures });
        this.broadcast({ type: 'log', level: 'warn', text: `順番待ちの依頼を始められませんでした（${(e as Error).message}）。順番待ちに戻しました: ${head}` });
      } else {
        this.broadcast({ type: 'log', level: 'error', text: `順番待ちの依頼を ${failures} 回続けて始められなかったので、外しました（${(e as Error).message}）。送り直してください: ${next.text}` });
        this.#requests?.dropWaiting(next.conversationId, next.text, 'failed', `${failures} 回続けて始められませんでした（${(e as Error).message}）`);
      }
      this.broadcast({ type: 'queue', waiting: this.#queue.length });
      return;
    } finally {
      this.#prep -= 1;
    }
    this.broadcast({ type: 'log', level: 'info', text: `順番待ちから続けます: ${next.text.split('\n')[0]?.slice(0, 60) ?? ''}` });
    this.#bg(this.#drive(session, full.text, undefined, { said: next.text, images: full.images, ...(next.editor ? { editor: next.editor } : {}) }),
      '順番待ちの実行が落ちました');
  }

  async #drivePlan(session: Session, text: string, said?: string): Promise<void> {
    this.#planning = true;
    this.broadcast({ type: 'busy', busy: true });
    try {
      for await (const event of session.plan(text, said)) {
        this.broadcast({ type: 'planEvent', event }, resolvePath(session.root));
      }
    } catch (e) {
      this.broadcast({ type: 'log', level: 'error', text: (e as Error).message });
    } finally {
      this.#planning = false;
      this.broadcast({ type: 'busy', busy: false });
      this.broadcast({ type: 'stateChanged' });
      // 段取りの間に積まれた送りを流す（次の見回りまで「順番待ち」のまま止まって見えた。考えごとの側と同じ）
      this.#bg(this.#maybeDrain(), '順番待ちの取り出しが落ちました');
    }
  }

  /** モデルの土台。画面から用意や乗り換えをするのに要る。 */
  async #localRuntime(): Promise<LocalRuntime> {
    if (this.#runtime) return this.#runtime;
    if (this.#stopped) throw new Error('止めています');
    const machine = await new MachineCache(join(stateDir(), 'machine.json')).get();
    // **土台の声を画面へ繋ぐ。**ここに undefined を渡していたので、
    // 2GB を読む 30〜60秒のあいだ、画面には一行も出なかった。
    // 待っているのか固まっているのかが分からない、いちばん困る形。
    // 「合う道具の呼び方が見つからない」という警告も、ここで消えていた。
    this.#runtime = await buildRuntime(
      this.#opts.config, machine,
      (text) => this.broadcast({ type: 'log', level: 'info', text }),
      this.#opts.inprocLoad ? { inprocLoad: this.#opts.inprocLoad } : {},
    );
    return this.#runtime;
  }

  /**
   * モデルを取ってくる。数GBかかるので、待たせずに進み具合を流す。
   */
  /**
   * いま取ってきているもの、または最後に失敗したもの。
   *
   * **押した場所に結果を出すために持つ。**ここまで、失敗はログの板へ
   * 流すだけだった。押したのはモデルの板なので、**押した本人には何も
   * 見えない。**押しても永久に何も起きないように見える。**
   */
  #fetching: { id: string; state: 'running' | 'done' | 'failed'; message: string; began: number; progress?: FetchStatus } | undefined;
  /** 取得を止める口。■（`/api/abort`）で止める（渡していなかったので、■ を押しても取り続け、その間は別の取得を断っていた） */
  #fetchAbort: AbortController | undefined;

  /**
   * 困ったときの報告。**押した所に結果を出すために持つ。**
   *
   * 診断の一覧に混ぜていたが、あれは点検を回す所で、報告を作る所ではない。
   * ⚙ の「情報」に一つのボタンとして置き、出来たファイルの場所をそこに出す。
   */
  #report: { state: 'running' | 'done' | 'failed'; path?: string; message: string; began: number } | undefined;

  async #makeReport(): Promise<void> {
    const began = Date.now();
    const since = steadyNow();
    this.#report = { state: 'running', message: 'まとめています（doctor を回すので 1〜2 分かかります）', began };
    this.broadcast({ type: 'report', state: 'running' });
    this.#jobsChanged();
    try {
      const root = join(dirname(WEB_DIR), '..', '..');
      const body = await (this.#opts.buildReport ?? (() => buildReport({
        root, state: stateDir(), home: aasHome(),
        models: this.#opts.config.runtime?.modelsDir ?? modelsDir(),
      })))();
      const saved = await saveReport('report', body, [join(stateDir(), 'reports'), stateDir(), root]);
      const sec = Math.round((steadyNow() - since) / 1000);
      this.#report = saved.path
        ? { state: 'done', path: saved.path, message: `出来ました（${sec} 秒）。このファイルを一つ送ってください。`, began }
        : { state: 'failed', message: `ファイルに残せませんでした（${saved.why}）`, began };
    } catch (e) {
      this.#report = { state: 'failed', message: `まとめられませんでした: ${e instanceof Error ? e.message : String(e)}`, began };
    }
    this.broadcast({ type: 'report', state: this.#report.state });
    this.#jobsChanged();
  }

  /** 裏で動いているものの、いまの状態。 */
  #jobs(): Job[] {
    const jobs: Job[] = [];
    const f = this.#fetching;
    if (f) {
      jobs.push({
        kind: 'fetch', id: f.id, title: `モデルを取ってくる: ${f.id}`, state: f.state, detail: f.message,
        startedAt: new Date(f.began).toISOString(),
        ...(f.progress?.pct !== undefined ? { progress: { pct: f.progress.pct } } : {}),
      });
    }
    const l = this.#loading;
    if (l) {
      jobs.push({ kind: 'load', id: l.ref, title: `モデルを読み込む: ${l.ref}`, state: 'running', detail: '読み込んでいます', startedAt: new Date(l.began).toISOString() });
    }
    for (const name of this.#tasks.running) {
      const began = this.#tasks.startedAt(name);
      jobs.push({
        kind: 'task', id: name, title: `点検: ${TaskRunner.list().find((t) => t.id === name)?.name ?? name}`,
        state: 'running', detail: '回しています', ...(began ? { startedAt: new Date(began).toISOString() } : {}),
      });
    }
    const r = this.#report;
    if (r) jobs.push({ kind: 'report', id: 'report', title: 'サポート用レポート', state: r.state, detail: r.message, startedAt: new Date(r.began).toISOString() });
    if (this.#resuming) jobs.push({ kind: 'resume', id: this.#resuming, title: 'やり残しの続き', state: 'running', detail: this.#resuming });
    return jobs;
  }

  /** 裏の仕事の状態が変わった。全部を流す（画面は差分を追わず、並べ直すだけ）。 */
  #jobsChanged(): void {
    this.broadcast({ type: 'jobs', jobs: this.#jobs() });
  }

  /** 取ってくるのを裏で始める（待たせない。進み具合は流し込む）。取っている最中かは呼ぶ側が見る。 */
  #startFetch(session: Session, id: string): void {
    const began = Date.now();
    this.#fetching = { id, state: 'running', message: '始めます…', began };
    this.#bg(this.#fetchModel(session, id).catch((e: unknown) => {
      // 取りかかる前に落ちたときも、「取っている」のまま残さない（残ると、以後の取得を全部断る）
      if (this.#fetching?.id === id && this.#fetching.began === began && this.#fetching.state === 'running') {
        this.#fetching = { id, state: 'failed', message: (e as Error).message, began };
        this.#jobsChanged();
      }
      throw e;
    }), 'モデルの取得が落ちました');
  }

  /**
   * 初めて起こしたとき、モデルが一つも無ければ、推奨のモデルを自分から取りに行く。
   *
   * 帯のボタンを押すまで何も起きなかったので、初めての人は「動かない」と受け取った。
   * 取るのは GGUF が一つも無いときだけ（置いてあるなら触らない）。切れても .part から続ける。
   * 止めたいときは設定 `runtime.autoFetch: false`。
   */
  async #fetchIfNothing(): Promise<void> {
    if (this.#opts.config.runtime?.autoFetch === false) return;
    if ((this.#opts.config.runtime?.kind ?? 'inproc') !== 'inproc') return;
    if (this.#fetching?.state === 'running') return;
    const starter = lookupCatalog(STARTER_ID);
    if (!starter) return;
    const dir = this.#opts.config.runtime?.modelsDir ?? modelsDir();
    if ((await listGguf(dir).catch(() => [])).length > 0) return;
    this.broadcast({ type: 'log', level: 'info', text: `モデルがまだ無いので、推奨のモデル（${starter.id}、約${starter.approxGB}GB）を取ってきます` });
    this.#startFetch(await this.session(), starter.id);
    this.#jobsChanged();
  }

  async #fetchModel(session: Session, id: string): Promise<void> {
    // 止め口は待つ前に作る。受付の時点で「取得中」と見えるので、ここで待つ間に押された ■ が何も止めていなかった
    const stop = new AbortController();
    this.#fetchAbort = stop;
    let runtime: LocalRuntime;
    try {
      runtime = await this.#localRuntime();
    } catch (e) {
      if (this.#fetchAbort === stop) this.#fetchAbort = undefined;
      throw e;
    }
    // 量子化の違う版（`qwen3.6-27b@q3_k_m`）は、GGUF を置く道でだけ取ってこられる（Ollama での名前は持っていない）
    const entry = lookupCatalog(id) ?? (usesGguf(runtime.id) ? lookupVariant(id) : undefined);
    const began = Date.now();
    /*
     * **節目だけを記録に流す。**進み具合は状態（#fetching）として持ち、裏の仕事の
     * 一覧へ流す。1.5 秒ごとの行を記録と stateChanged で撒いていたので、記録が
     * 埋まって読めず、開いている全部の画面がそのたびに描き直していた（実機）。
     */
    const log = (text: string) => {
      this.#fetching = { id, state: 'running', message: text, began };
      this.broadcast({ type: 'log', level: 'info', text });
      this.#jobsChanged();
    };
    const status = (s: FetchStatus) => {
      this.#fetching = { id, state: 'running', message: describeFetch(s), began, progress: s };
      this.#jobsChanged();
    };
    this.#fetching = { id, state: 'running', message: '始めます…', began };
    this.broadcast({ type: 'stateChanged' });
    this.#jobsChanged();

    // 落とす先。失敗の案内でも同じ場所を言う（既定の場所を言うと、設定で別の場所を選んだ人がそこへ置いて、一覧に出ない）
    let dir: string | undefined;
    try {
      if (usesGguf(runtime.id)) {
        // **いま読んでいる側と同じ場所へ落とす。**
        //
        // 画面が保存した保存先（savedModelsDir）だけを見ていたので、
        // 設定（runtime.modelsDir）に別の場所を書いてある機械では、
        // **落とす先と読む先が割れる。**画面には「用意できました」と出るのに、
        // 一覧にも出ず、使えない。動いている側が読む場所を先に見る。
        dir = this.#opts.config.runtime?.modelsDir ?? await savedModelsDir();
        await installModel({
          entry: entry ?? {
            id, repo: id, quant: 'q4_k_m', ollama: '', approxGB: 0, note: '', license: '',
          },
          modelsDir: dir,
          onProgress: log,
          onStatus: status,
          signal: stop.signal,
          ...(this.#opts.modelFetch ? { fetchImpl: this.#opts.modelFetch } : {}),
        });
      } else {
        await pullModel({
          baseUrl: this.#opts.config.providers.find(
            (p) => p.kind === 'openai-compatible' && p.locality === 'local',
          )?.baseUrl ?? 'http://localhost:11434/v1',
          ref: entry?.ollama ?? id,
          onProgress: log,
          signal: stop.signal,
        });
      }
      this.#fetching = { id, state: 'done', message: `用意できました: ${id}`, began };
      this.broadcast({ type: 'log', level: 'info', text: `用意できました: ${id}` });
      // 使えるモデルが 0 件のまま組んだ本体は畳む。次に送るときに組み直し、取ったモデルを候補に入れる
      // （候補は組むときに一度だけ決めるので、立ち上げ直すまで「使えるモデルがありません」が続いていた）
      const live = this.#session;
      if (live && live.candidates.length === 0 && !this.#busyNow(live)) await this.#retireSession(live).catch(() => undefined);
    } catch (e) {
      if (stop.signal.aborted) {
        // 止めた。取りかけた分は残す（もう一度押すと続きから取る）
        const text = `取得を止めました: ${id}（取りかけた分は残っているので、もう一度押すと続きから取ります）`;
        this.#fetching = { id, state: 'failed', message: text, began };
        this.broadcast({ type: 'log', level: 'warn', text });
        this.broadcast({ type: 'stateChanged' });
        this.#jobsChanged();
        if (this.#fetchAbort === stop) this.#fetchAbort = undefined;
        return;
      }
      /*
       * **行き止まりにしない。**
       *
       * ここまでは「取ってこられませんでした: …」で終わりだった。
       * 一覧の名前は**版が上がると変わる**（`unsloth/Qwen3.5-4B-GGUF` の
       * ような個別の名前を持っている以上、いつか必ず腐る）。腐った日に
       * 利用者にできることが無いと、そこで詰まる。
       *
       * この作りは元から「GGUF を1つ置くだけ」で動く。落とせなかったときは、
       * **選び方と保存先**を言う。名前を覚えてもらうのではなく、
       * 選び方を覚えてもらえば、名前が変わっても困らない。
       */
      // **一つの文にする。**二つに分けると、読む側は下の行を見落とす。
      // 網の失敗は、人の言葉に引き直してから出す（`fetch failed` のままにしない）。
      const text = `取ってこられませんでした: ${describeNet(e)}\n${byHand(dir ?? this.#opts.config.runtime?.modelsDir ?? modelsDir())}`;
      // 押した板にも残す。ログの板は閉じていることがある。
      this.#fetching = { id, state: 'failed', message: text, began };
      this.broadcast({ type: 'log', level: 'error', text });
    }
    if (this.#fetchAbort === stop) this.#fetchAbort = undefined;
    this.broadcast({ type: 'stateChanged' });
    this.#jobsChanged();
  }

  /**
   * 画面のファイルを返す。**読んだ中身と gzip の写しを、ファイルの更新時刻ごとに覚えておく**（docs/DECISIONS.md 速さとメモリ）。
   *
   * 前は頼まれるたびにファイルを読み直し、2 回目の表示でも全部（約 580KB）を送り直していた。
   * ETag を付けて `cache-control: no-cache` にし、変わっていなければ 304 で返す（毎回確かめるので、更新した画面は次の表示で出る）。
   * gzip は、手元の外（電話の画面は LAN 越しに読む）から、受け手が受け付けると言ったときだけ。
   * 手元（loopback）では縮める手間の方が大きい（初回の読み込みが 32ms → 55ms に延びた。docs/DECISIONS.md 速さとメモリ）。
   */
  async #static(path: string, res: ServerResponse, req?: IncomingMessage): Promise<void> {
    const rel = path === '/' ? 'index.html' : normalize(path).replace(/^([/\\.]+)/, '');
    const file = join(WEB_DIR, rel);
    // 画面のファイルが在る所より外は読ませない。
    if (!file.startsWith(WEB_DIR)) return send(res, 403, { error: 'その場所は読めません' });
    try {
      const got = await staticFile(file);
      const headers: Record<string, string> = {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream', etag: got.etag, 'cache-control': 'no-cache', vary: 'accept-encoding',
      };
      if (req?.headers['if-none-match'] === got.etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      const far = req !== undefined && !isLoopback(req.socket.remoteAddress);
      const body = far && /\bgzip\b/.test(String(req?.headers['accept-encoding'] ?? '')) ? await gzipOf(got) : undefined;
      const gz = body !== undefined;
      const out = body ?? got.body;
      res.writeHead(200, { ...headers, ...(gz ? { 'content-encoding': 'gzip' } : {}), 'content-length': String(out.length) });
      res.end(out);
    } catch {
      send(res, 404, { error: `見つかりません: ${rel}` });
    }
  }
}

/** 覚えておく画面のファイル。中身は src/ui/web の分だけ（約 600KB と、その gzip）で、上限はファイルの数で決まる。 */
const STATIC_CACHE = new Map<string, { mtimeMs: number; size: number; body: Buffer; gzip?: Buffer; etag: string }>();
/** これより小さいものと、すでに縮んでいる形式（png、頭が 0x89）は gzip にしない。 */
const GZIP_MIN = 1024;

export async function staticFile(file: string): Promise<{ body: Buffer; gzip?: Buffer; etag: string }> {
  const st = await stat(file);
  const had = STATIC_CACHE.get(file);
  if (had && had.mtimeMs === st.mtimeMs && had.size === st.size) return had;
  const body = await readFile(file);
  const etag = `"${createHash('sha1').update(body).digest('base64url').slice(0, 16)}"`;
  const entry = { mtimeMs: st.mtimeMs, size: st.size, body, etag };
  STATIC_CACHE.set(file, entry);
  return entry;
}

/** gzip の写し。初めて手元の外から頼まれたときに作って覚える。縮まないもの（png・小さいもの）は undefined。 */
export async function gzipOf(entry: { body: Buffer; gzip?: Buffer; etag: string }): Promise<Buffer | undefined> {
  if (entry.gzip) return entry.gzip;
  if (entry.body.length < GZIP_MIN || entry.body[0] === 0x89) return undefined;
  const gz = gzipSync(entry.body);
  if (gz.length >= entry.body.length) return undefined;
  entry.gzip = gz;
  return gz;
}

/**
 * 画面の並びを読む。まだ無ければ既定。**壊れていた・読めなかったときも既定で出すが、黙らない**（直した記録に書く）。
 * 黙って既定に戻すと、利用者は並びが消えたことに気づかず、次に動かした時点で上書きされる。
 * 壊れたファイルは `layout.json.broken-<時刻>` へ移してあるので、中身は手で拾える。
 */
export async function loadLayout(): Promise<{ layout: Layout; repairs: { detail: string }[] }> {
  const r = await readJournal(LAYOUT_PATH());
  if (r.kind === 'value') return repairLayout(r.value);
  // 何も無い（入れた直後）なら、既定の配置。名前を決め打ちにしていて、
  // 既定を Cursor の形に変えたあとも、入れた直後だけ古い形が出ていた。
  return { layout: preset(DEFAULT_LAYOUT_ID), repairs: startedFromDefault(r, '画面の並び', 'layout.json') };
}

export async function loadTheme(): Promise<{ theme: Theme; repairs: { detail: string }[] }> {
  const r = await readJournal(THEME_PATH());
  if (r.kind === 'value') return repairTheme(r.value);
  return { theme: baseTheme('slate'), repairs: startedFromDefault(r, '見た目', 'theme.json') };
}

function startedFromDefault(r: JournalRead, what: string, name: string): { detail: string }[] {
  if (r.kind === 'unreadable') return [{ detail: `保存していた${what}（${name}）が読めなかったので、既定で出しています。ここで変えると上書きします` }];
  if (r.kind === 'missing' && r.broken) return [{ detail: `保存していた${what}が壊れていたので、既定で始めました。元のファイルは ${name}.broken-<時刻> として残しています` }];
  return [];
}

export async function saveTheme(theme: Theme): Promise<void> {
  const path = THEME_PATH();
  await mkdir(dirname(path), { recursive: true });
  if (!await writeWhole(path, JSON.stringify(theme, null, 2) + '\n')) throw new Error(`見た目を保存できませんでした: ${path}`);
}

export async function saveLayout(layout: Layout): Promise<void> {
  const path = LAYOUT_PATH();
  await mkdir(dirname(path), { recursive: true });
  if (!await writeWhole(path, JSON.stringify(layout, null, 2) + '\n')) throw new Error(`画面の並びを保存できませんでした: ${path}`);
}

/** やり残しの続きの回で記憶の題にする文。打った分が無い前からの記録は、元の依頼の一行目を 160 字まで。 */
function saidOf(item: { said?: string; request: string }): string {
  return item.said ?? (item.request.split('\n').find((l) => l.trim() !== '') ?? '').slice(0, 160);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(text);
}


/**
 * 大きすぎるものを断る。**断りの文が、相手へ届くようにする。**
 *
 * ここは `req.destroy()` を先に呼んでいた。あれは socket ごと落とすので、
 * **413 は一バイトも線に乗らない。**受け取る側から見ると、送っている途中で
 * 黙って切られただけになる（実測: 17MB の PUT で返ってきたのは 0 バイト）。
 * 「大きすぎます」と書いてあるのに、誰も読めない。
 *
 * 読み切るのは `readWithin` の仕事。ここへ来る時点で読み終わっているので、
 * 書いて閉じるだけでよい（読み残しが在るまま閉じると RST になり、
 * Windows では届いていた返事ごと捨てられる）。
 */
function refuseTooLarge(res: ServerResponse, message: string): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(413, {
    'content-type': 'application/json; charset=utf-8',
    connection: 'close',
  });
  res.end(JSON.stringify({ error: message }));
}

/** JSON の本文の上限。添付は別の口（/api/attach）で、それ自身の上限を持つ。 */
export const MAX_JSON_BODY = 16 * 1024 * 1024;

export class BodyTooLarge extends Error {
  constructor(limit: number) { super(`本文が大きすぎます（${Math.round(limit / 1024 / 1024)}MB まで）`); }
}

/**
 * その道が、いま動いている機械のものでないか。
 *
 * Windows の `C:\\...` を linux で使うと、絶対の道ではなく**名前**になる。
 * 逆（linux の `/home/...` を Windows で）は絶対の道として扱われるので、
 * 名前になってしまうこちら側だけを止める。
 */
/**
 * まだ読んでいないだけ、を表す合図。
 *
 * 「無い」と「まだ読んでいない」は別。**同じ顔で出すと、置いてある人にも
 * 「使えません」と言うことになる。**文面の一致で判じないよう、名前で持つ。
 */
/** 画面で開くファイルの上限。これより大きいものは、画面のエディタでは扱わない。 */
const EDIT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 開いたときの中身から作る、短い文字列（stamp）。
 *
 * 保存のときに「開いたあとで誰かが書いたか」を見るために使う。時刻では見ない
 * （同じミリ秒に二度書かれると同じになるし、時計の粒も環境で違う）。中身から
 * 作れば、同じ中身なら同じ、違えば違う、とだけ言える。
 */
function stampOf(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 16);
}
const NOT_LOADED_YET = 'モデルをまだ読んでいません（頼まれたときに読みます）';

/** OS で開いて見せる。起こしたら手を離す（閉じるまで待たない）。 */
function revealWithOs(command: string, args: string[]): Promise<void> {
  return new Promise((ok, ng) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.once('error', ng);
    child.once('spawn', () => { child.unref(); ok(); });
  });
}

export function foreignPath(p: string | undefined): boolean {
  if (typeof p !== 'string' || p.length === 0) return false;
  return process.platform !== 'win32' && /^[A-Za-z]:[\\/]/.test(p);
}

/**
 * 上限つきで本文を読む。**上限を超えても、読み切るまで待つ。**
 *
 * ここは `for await` の途中で `throw` / `return` していた。あれは
 * **その場で `req` を壊す**（async iterator の後片づけが `destroy()` を呼ぶ）。
 * こちらの受け箱に読んでいない分が残ったまま socket が閉じるので、OS は
 * FIN ではなく RST を送り、**RST を受けた側は届いていた 413 ごと捨てる。**
 * linux では届くのに Windows では 0 バイト、という形で実際に出た。
 *
 * だから壊さない。上限を超えたら**溜めるのをやめて読み捨て**、
 * 最後まで受け取ってから断る。読み捨てには上限（`REFUSE_DRAIN_MS`）を置く
 * （相手が送り続けるだけなら、そこで諦めて断る）。**正しい本文の側には
 * 時計を置かない。**置くと、遅い相手の本文が途中で切れて、切れたことに
 * 気づかないまま通る。
 */
export const REFUSE_DRAIN_MS = 5000;

type Taken = Buffer | 'tooLarge' | 'cut';

export async function readWithin(req: IncomingMessage, limit: number): Promise<Taken> {
  return await new Promise<Taken>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    let done = false;
    let giveUp: NodeJS.Timeout | undefined;
    const finish = (what: Taken): void => {
      if (done) return;
      done = true;
      if (giveUp) clearTimeout(giveUp);
      resolve(what);
    };
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (over) return; // 読み捨てる（溜めるのはやめている）
      if (total > limit) {
        over = true;
        chunks.length = 0;
        // 読み捨てが終わらないときだけ、上限で諦める。
        giveUp = setTimeout(() => finish('tooLarge'), REFUSE_DRAIN_MS);
        giveUp.unref?.();
        return;
      }
      chunks.push(c);
    });
    req.once('end', () => finish(over ? 'tooLarge' : Buffer.concat(chunks)));
    // 最後まで来ていないのに閉じたのは、相手が切ったとき。**途中までを
    // 全部として扱わない**（切れた JSON や途中までのファイルが通る）。
    req.once('close', () => finish(over ? 'tooLarge' : 'cut'));
    req.once('error', () => finish(over ? 'tooLarge' : 'cut'));
  });
}

/** 本文を読めなかった（途中で切れた・JSON の形でない）。 */
const UNREADABLE = Symbol('unreadable');

/**
 * 本文を読む。途中で切れた・JSON の形でないときは `UNREADABLE` を返す（既定に落とさない）。
 * 保存する口（配置・見た目）は、これで断る。既定に落とす `readBody` を使っていたので、途中で切れた本文で
 * 利用者の配置や見た目を既定で上書きし、200 を返していた。
 */
async function readBodyStrict(req: IncomingMessage): Promise<unknown> {
  const got = await readWithin(req, MAX_JSON_BODY);
  if (got === 'tooLarge') throw new BodyTooLarge(MAX_JSON_BODY);
  if (got === 'cut') return UNREADABLE;
  try {
    return JSON.parse(got.toString('utf8'));
  } catch {
    return UNREADABLE;
  }
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const got = await readWithin(req, MAX_JSON_BODY);
  if (got === 'tooLarge') throw new BodyTooLarge(MAX_JSON_BODY);
  if (got === 'cut') return undefined; // 途中で切れた。既定に落とす
  try {
    return JSON.parse(got.toString('utf8'));
  } catch {
    return undefined; // 直す側が既定に落としてくれる
  }
}

/**
 * 読み込みの失敗が、ファイルの中身（途中までしか落ちていない・形が違う）を指しているか。
 *
 * 文の全体に `/gguf|magic|size|…/i` を当てていたので、文に入るモデルの場所（`….gguf`）や、llama.cpp の行の頭に付く関数名
 * （`gguf_init_from_file`）で、ほぼいつも「ファイルのせい」になり、読む側の失敗やファイルが無いときにも「消して取り直して
 * ください」と言っていた。場所を除いた残りを、決め手になる句だけで見る。句は実物の文から取った
 * （`test/fixtures/llama/bad-format.txt`、node-llama-cpp の `InvalidGgufMagicError`）。
 */
export function looksLikeBrokenModelFile(detail: string): boolean {
  return /invalid (?:gguf )?magic|expected ['"]?GGUF|file bounds|corrupted|incomplete|truncat|size mismatch|file size|unexpected end|out of range|failed to parse|parse error/i
    .test(withoutPlaces(detail));
}

/**
 * 手で置く道を案内する。
 *
 * 一覧の名前は版が上がると変わるので、**名前ではなく選び方**を渡す。
 * 別のリポジトリ が同じ理由で個別のファイル名を書かず、選び方だけ書いている
 * （「版が上がると名前が変わるので、個別のファイル名は書きません」）。
 */
export function byHand(dir: string): string {
  return [
    '名前は版が上がると変わります。手で置くこともできます（GGUF を1つ置くだけです）。',
    '  ・落とす先: https://huggingface.co/Qwen （名前に GGUF が付いたもの）',
    '  ・大きさ: 軽い読み書きなら 3B〜4B、コードを書かせるなら 7B 以上',
    '  ・量子化: 迷ったら Q4_K_M（品質と大きさの釣り合いが良い）',
    `  ・保存先: ${dir}`,
    '  置いたら、設定の画面から選べます。',
  ].join('\n');
}

/** 差分を覚える鍵。 */
function diffKey(path: string, diff: string): string {
  return createHash('sha1').update(path).update('\0').update(diff).digest('hex');
}

let atomicSeq = 0;
/**
 * 隣の一時ファイルに書き、元の権限を写してから名前を付け替える。付け替えは一瞬掴まれた（EPERM・EBUSY）ときだけ数回やり直す。
 *
 * - 読み取り専用のファイルは書かない（その場で書いていたときと同じく断る。付け替えだと、フォルダに書ければ読み取り専用でも置き換わる）
 * - 一時ファイルを置けないとき（フォルダに書けない・名前が長すぎる）と、付け替えが掴まれたまま通らないときは、その場で書く
 *   （置き換えの利点は落ちるが、書けていたものを書けなくはしない）
 * - 付け替えは新しいファイルになるので、持ち主と ACL は引き継がない（権限の数字だけ写す）
 * - 落ちても一時ファイルは消す。消す前にプロセスごと落ちた分は、`.名前.aas-番号.tmp` として隣に残る
 */
async function replaceAtomically(real: string, content: string): Promise<void> {
  const mode = await stat(real).then((s) => s.mode & 0o777, () => undefined);
  if (mode !== undefined && (mode & 0o200) === 0) {
    throw Object.assign(new Error(`EACCES: 読み取り専用のファイルです: ${real}`), { code: 'EACCES' });
  }
  const name = `.${basename(real)}.aas-${process.pid}-${++atomicSeq}.tmp`;
  // 名前の長さの上限はたいてい 255 バイト。元の名前が長いと、一時ファイルの名前だけが上限を超える
  if (Buffer.byteLength(name) > 255) { await writeFile(real, content, 'utf8'); return; }
  const tmp = join(dirname(real), name);
  try {
    await writeFile(tmp, content, 'utf8');
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    const code = (e as NodeJS.ErrnoException).code;
    // フォルダには書けないがファイルには書ける、は在る（共有フォルダ・権限を絞ったフォルダ）
    if (code === 'EACCES' || code === 'EPERM' || code === 'ENAMETOOLONG') { await writeFile(real, content, 'utf8'); return; }
    throw e;
  }
  try {
    if (mode !== undefined) await chmod(tmp, mode).catch(() => undefined);
    for (let tries = 0; ; tries++) {
      try { await rename(tmp, real); return; } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (!(code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) throw e;
        if (tries >= 4) {
          // Windows で、消すことを許さずに開いている相手がいると付け替えは通らない。その場で書くことはできる
          await rm(tmp, { force: true }).catch(() => undefined);
          await writeFile(real, content, 'utf8');
          return;
        }
        await new Promise((r) => setTimeout(r, 100 * (tries + 1)));
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/**
 * Windows の予約された名前（`con`・`nul`・`aux.js` など）と、名前の末尾の点・空白。どれも Windows では別の物を指すので、
 * 「既にあります」と嘘を言い、書くと装置へ流れて何も残らなかった。断りの文を返す（使える名前なら undefined）。
 */
export function windowsReserved(asked: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') return undefined;
  for (const seg of asked.split(/[\\/]+/)) {
    if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(seg)) return `${seg} は Windows で予約された名前なので使えません`;
    if (/[. ]$/.test(seg) && seg !== '.' && seg !== '..') return `${seg} は名前の末尾が点か空白なので、Windows では別の名前になります`;
  }
  return undefined;
}
