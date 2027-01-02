/**
 * 対話の核 — 入口から切り離した本体。
 *
 * これまで対話の手順は CLI の中に書かれていた。
 * 動きはするが、画面から同じことをしようとすると、
 * 同じ手順をもう一度書くことになる。書けば必ずずれる。
 *
 * だから核を外に出す。入口（CLI・画面・その先の何か）は
 * 出来事を受け取って見せるだけにして、何が起きるかはここだけが決める。
 *
 * 承認もここでは決めない。呼ぶ側に訊く。
 * 端末なら「y/N」、画面なら押しボタンになるが、
 * **訊かずに進めない**という一点だけは、ここが守る。
 */
import type { Abilities } from './abilities.ts';
import { Priority } from '../providers/contract.ts';
import { findCodeTool, findSymbolTool } from '../agent/tools/find.ts';
import {
  createListServicesTool, createConnectServiceTool, createDisconnectServiceTool, type ServiceHooks,
} from '../agent/tools/services.ts';
import { defaultWorkRoot } from './home.ts';
import { isWriteTool, mayChangeFiles, isExternalTool } from '../agent/tools/write-kind.ts';
import { resolve, join, isAbsolute, relative } from 'node:path';
import type { AasConfig } from '../config.ts';
import { buildRegistry } from './build.ts';
import { ChatOrchestrator } from './orchestrator.ts';
import { NetworkProvider, NETWORK_LABEL, innerCandidates, withNetwork, type CodingSource, type EscalateSource } from './network-provider.ts';
import { DefaultSource, DEFAULT_LOCATION, fetchEnabled } from './knowledge-source.ts';
import { setupAutopilot, resolveCandidates, stateDir, type AutopilotBundle } from './autopilot-setup.ts';
import { buildHarness } from './harness-setup.ts';
import { Forum } from '../harness/deliberation.ts';
import { inspectInbound } from '../harness/gate.ts';
import { Agent } from '../agent/loop.ts';
import { readFileTool, listFilesTool, searchTextTool, writeFileTool, editFileTool } from '../agent/tools/fs.ts';
import { createShowFileTool, type ShowHook } from '../agent/tools/show.ts';
import { createReplaceSelectionTool, type SelectionSource, type PatchHook } from '../agent/tools/patch.ts';
import { createRunCommandTool } from '../agent/tools/shell.ts';
import { createFetchUrlTool } from '../agent/tools/network.ts';
import { watchSecurity, describeSecurityWatch, osvAccess, type OsvOptions } from '../agent/security-watch.ts';
import { createDeliberateTool } from '../agent/tools/deliberate.ts';
import { buildInspector } from './inspector-setup.ts';
import { startMcpServers, connectInto, isStarting, whenStarted } from './mcp-setup.ts';
import { loadJournals, saveJournals, type Journals } from './journals.ts';
import { McpClient, type McpServerSpec } from '../mcp/client.ts';
import { collectTools, deliverableCount } from '../mcp/tools.ts';
import { Prefetcher, describeSnapshot, type ProjectSnapshot } from '../agent/prefetch.ts';
import { Memory, formatRecall, betterDetail, placeKey } from '../memory/memory.ts';
import {
  senseDispleasure, DISPLEASURE_LABEL, lessonFrom, displeasureTitle,
  judgePrompt, judgeOutcome, lessonFromUnderstanding,
  type DispleasureCode, type JudgeOutcome,
} from '../memory/displeasure.ts';
import { ProposalQueue, proposalHere, type Proposal } from '../agent/proposals.ts';
import { findLeads, investigationPrompt, parseProposal, reconCutShort } from '../agent/initiative.ts';
import { proposeIdea, ideaProposal, materialsFromContext, type IdeaComplete } from '../agent/ideas.ts';
import { IdleScheduler, type ModeStat, type Decision, type IdleMode } from '../harness/idle.ts';
import { BUILTIN_IDLE_MODES, MODE_ROLE, promptFor } from '../harness/idle-modes.ts';
import { DutyRoster, type DutyRecord } from '../harness/duties.ts';
import { BUILTIN_DUTIES } from '../harness/builtin-duties.ts';
import { readFile as readJson, mkdir } from 'node:fs/promises';
import { RoleRegistry } from '../roles/registry.ts';
import type { Tool, ApprovalRequest, ApprovalAnswer, RequestScope } from '../agent/tools/types.ts';
import { toolsFor } from '../roles/registry.ts';
import { buildSystemPrompt, type Role } from '../roles/role.ts';
import { looksLikeChat, pointsAtService } from './intent.ts';
import { decompose, toWorkItems, type WorkPlan } from '../agent/pm.ts';
import { findNewerFor, describeNewer } from '../runtime/model-updates.ts';
import { catalogFamilies } from '../runtime/model-catalog.ts';
import { Team } from '../agent/team.ts';
import { accept, changedBetween, dropCoveredDirs, type AcceptanceReport, type MemberReport } from '../agent/acceptance.ts';
import { runVerification, verifyLoop, digestFailure, type VerifyEvent, type VerifyResult } from '../agent/verify.ts';
import type { LoopHalt } from '../harness/loop.ts';
import { snapshotTests, compareTests, unseenTests } from '../agent/test-integrity.ts';
import { redactSecrets } from './redact.ts';
import { workspaceStamp, stampChanges } from '../agent/workspace-stamp.ts';
import { BaselineProbe, type BaselineOutcome } from '../agent/baseline.ts';
import { Checkpoint } from '../harness/checkpoint.ts';
import { UndoStore, restoreWarnings } from './undo.ts';
import { OutsideChanges, ToolWindows } from '../agent/outside-changes.ts';
import { AckStore, type AckId } from './acks.ts';
import { fitParts } from './prompt-budget.ts';
import { rerankByBody, rerankShare } from '../agent/rerank.ts';
import { rankedEntries, renderMap, seedFrom, covers } from '../agent/repo-map.ts';
import { indexStore } from '../agent/tools/find.ts';
import type { Harness } from '../harness/harness.ts';
import { inspectGit } from '../agent/git.ts';
import { diffStat, unifiedDiff } from '../agent/diff.ts';
import { inspectDependencies, describeDependencies } from '../agent/dependencies.ts';
import { ANY_PATH, type LaneConfig } from './scheduler.ts';
import type { ProviderMessage, ProviderImage } from '../providers/contract.ts';
import { Conversation } from './conversation.ts';
import { WorkspaceLock } from './workspace-lock.ts';
import { fitByTokens, estimateTokens, headOf } from '../agent/window.ts';
import { ProjectRules } from '../agent/project-rules.ts';
import type { Counter } from '../agent/tokenizer.ts';
import { resolveCounting, type Counting } from './counting.ts';
import { BeforeWork } from '../agent/before-work.ts';
import { askedCommand } from '../agent/ask-commands.ts';
import { describeNet } from '../runtime/net-why.ts';
import { steadyNow } from './clock.ts';
import { NOTE_HEADS } from './turn-notes.ts';

/**
 * 前置き（決まり・学び・様子・置き場の決まり）に使ってよい、窓の割合。
 *
 * **合計で決める。**載せるものごとに別々に割合を決めると、足したときに
 * 窓の半分が消える（実際にそうなっていた）。
 */
export const SYSTEM_SHARE = 0.25;

/**
 * 嫌がられたことに渡す、前置き予算の上限。
 *
 * 同じ失敗を繰り返すのがいちばん高くつくので多めに取るが、**一人で取り切らせない。**
 */
export const HATED_SHARE = 0.2;

/**
 * 地図のために取り置く割合と、取り置きを始める予算。
 *
 * 置き場の決まりは残りを全部取るので、取り置かないと地図はコンテキストウィンドウ 32768 まで
 * 一度も載らなかった（実測）。ここは**利用者が書いた決まりの末尾を削って、
 * こちらが作った地図を載せる**という取り引きなので、いちばん小さく取る。
 *
 *   取り置き  地図      当たる   決まりの損（窓 16852）
 *   0         0 文字     0%      —
 *   0.05    631 文字   約37%     5%
 *   0.10   1052 文字   約42%    12%
 *   0.15   1428 文字   約46%    19%
 *
 * 0.05 で膝。そこから先は決まりを削る割に伸びない。地図が無いとモデルは
 * 総当たりで探すので、**小さくても在る方が効く**（当たる割合は
 * `scripts/bench.mjs` で測ったもの）。
 *
 * 狭い窓（予算 `MAP_FROM` 未満）では取り置かない。取り置くと決まりの側が落ちる。
 */
export const MAP_SHARE = 0.05;
export const MAP_FROM = 2000;

export const DEFAULT_SYSTEM = `あなたはソフトウェア開発の作業者です。与えられた作業ディレクトリで実際に手を動かします。

守ること:
- 推測でファイルを書かない。まず read_file / list_files / search_text で現状を確認する。
- write_file には必ずファイルの全内容を渡す。一部だけ渡すと残りが消える。
- 変更したら run_command でテストやビルドを実行し、結果を確認する。
- 作業が終わったら、何をしたかを簡潔に日本語で報告し、最後に TASK_DONE だけの行を書く。ツールは呼ばない。
- TASK_DONE は終わりの合図で、ファイルではない（ツールで書かない）。まだ途中なら書かない。
- 分からないことは推測せず、質問して止まる。
- **訊かれただけのときは、ツールを使わずにそのまま答える。**作業として扱わない。
- 分からないときは、調べてから答える。調べられなかったら、何を試して何が足りないかを書く。
- 天気など今の事実は、下の「知識の蔵から」に載っていればそれを使い、出どころを添える。作り話をしない。

働き方（利用者が決めたこと。docs/WORK-STYLE.md）:
- 利用者の今の一言が一番上。言われた形でそのまま行う。言い返さない、先に代案を出さない。
- 訂正されたら、1文で認めて言われた通りに直す。代案は直したあとに1行だけ。
- 成果物は一つずつ仕上げる。終わる前に次を始めない。
- 「通りました」「動きました」は、この依頼で実行したコマンドの出力があるときだけ書く。無ければ「確かめていない」と書く。
- 短い一言（「続けて」「それも」）は前の依頼から読む。聞き返さない。
- いらだった一言には、謝らず言い訳せず、すぐ行って1〜2行で返す。
- 利用者の使った語で書く。訳語や造語を作らない。時刻は日本時間で書く。

時間はいくらかかっても構わない。正確さを優先すること。`;

/**
 * 訊かれただけのときの決まり。
 *
 * **作業者の決まりを、問いかけに載せない。**「明日の天気は？」に
 * 「まず read_file で現状を確認する」「write_file には全内容を渡す」を
 * 載せていたので、2B の模型は問いをなぞって「完了」と返した（実機）。
 * 問いには、問いの決まりだけを渡す。ツールも渡さない。
 */
export const DEFAULT_CHAT_SYSTEM = `あなたは、この場所に住んでいる相棒です。訊かれたことに日本語で短く答えてください。

守ること:
- 分からないときは、調べてから答える。調べられなかったら、何を試して何が足りないかを書く。**作り話をしない。**
- 天気など今の事実は、下の「知識の蔵から」に載っていればそれを使い、出どころを添える。今日の日付と曜日は下の「今」を使う。
- 載っていないニュースや株価は分かりません。そう言い、取れなかったことを添えてください。
- 計算や言葉の問いには、そのまま答える。よけいな説明も言い訳も要りません。
- ファイルを直す・作る・調べるといった作業を頼まれたら、「作業として進めますか」と訊いてください。`;

/** 今の日本時間の日付と曜日（問いの決まりの末尾に足す。モデルは今日を知らない）。 */
export function nowLine(now: Date = new Date()): string {
  const f = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit' });
  return `${NOTE_HEADS.now}\n日本時間で ${f.format(now)}。`;
}

export type SessionEvent =
  | { type: 'text'; delta: string }
  | { type: 'toolStart'; name: string; summary: string }
  /** 本文に紛れていた呼び出しを拾ったとき。直したことは黙らない。 */
  | { type: 'salvaged'; name: string }
  /** 合図が無いまま手を止めたので、押し戻した。**黙って押し戻さない。** */
  | { type: 'nudged'; left: number }
  /** 送り口からの一行の知らせ（大きいモデルに回さなかった理由など）。 */
  | { type: 'notice'; text: string }
  /** 文脈に収まらないので、古い分を減らした。**黙って落とさない。** */
  | { type: 'trimmed'; dropped: number }
  | { type: 'toolEnd'; name: string; ok: boolean; summary: string }
  | { type: 'fallback'; from: string; to: string; reason: string }
  | { type: 'recalled'; text: string }
  | { type: 'finished'; reason: string; detail?: string; /** 利用者が断った命令をもう一度求めて、打ち切った回（`src/agent/loop.ts`）。 */ denied?: boolean }
  /** 作業前の状態。今回の失敗と、前からの失敗を切り分けるために要る。 */
  | {
      type: 'baseline'; command: string; passed: boolean;
      /** 覚えていた結果を使ったか。毎回流さないことを画面に出すため。 */
      cached?: boolean;
      /** 時間切れなどで切り分けができないとき。passed は false になるが失敗ではない。 */
      unknown?: boolean;
      detail?: string;
    }
  /** 検証ループの様子。書いて終わりにしないための往復。 */
  | { type: 'verify'; event: VerifyEvent }
  | {
      type: 'rolledBack'; paths: string[];
      /** 外のツールが変えたが、前の中身を記録できず（大きすぎる・取れない）、戻せなかった道。 */
      notRestored?: string[];
    }
  /** 書き換えの中身。何がどう変わったかは、文章より差分の方が速い。 */
  | { type: 'diff'; path: string; diff: string; added: number; removed: number; created: boolean }
  /** 検証まで含めた、この依頼の結末。 */
  /**
   * 終わり。
   *
   * `verified` は「**確かめて、通った**」の意味だけに使う。
   * 確かめていないときに true にしていたので、試験の無い作業場では
   * 何もしていなくても「検証済み」になっていた（実際にそうなっていた）。
   * どうだったかは `checked` で言う。
   */
  | {
      type: 'settled'; reason: string; verified: boolean; seconds: number; detail?: string;
      /**
       * 利用者が断った命令をもう一度求めて、打ち切った回。終わり方は `noProgress` だが、やり残しには入れない（見回りが自分から続けると、
       * 続きの回は断った覚えを持たないので、同じ命令の許可をまた聞く）。
       */
      denied?: boolean;
      checked: 'passed' | 'failed' | 'preexisting' | 'unsure' | 'notRun';
      /**
       * 訊かれただけの回か。
       *
       * **問いに答えただけの回に「完了（検証していません）」と出していた。**
       * 何も完了していないし、確かめるものも無い。作業の言葉を、会話にも
       * 着せていた（実機の画面で見た）。判じ方は `looksLikeChat`。
       */
      chat?: boolean;
      /** 答えたモデル。切り替わっていれば、切り替わった先。 */
      model: string;
      /** 出した量の見積もり（文字数から。本文だけで、ツールの呼び出しは数えない）。 */
      outputTokens: number;
      /**
       * 実測の速さ（tok/s、見積もり）。**遅い理由を、その場で見せる。**
       * 一言で終わった回は数えない（非現実的な値になる。metrics と同じ線）。
       */
      tps?: number;
    }
  /**
   * 道具が弾かれたまま終わった。
   * 本文が「やりました」でも、作業場は変わっていない。**言葉より結果を出す。**
   */
  | { type: 'toolsFailed'; names: string[] }
  /**
   * 外のツール（MCP）だけで終わった回に、作業場が変わっていた。
   * `paths` が無いのは、比べられなかったとき（git の管理下でない等）。
   * 変わっていれば、このあと一度だけ確かめる（直させはしない）。
   * `beforeBaseline` は、この場所のツールで書く手前で見つけたとき。作業前の成否は
   * 測らず、このあと落ちたものはこの回のものとして直させる。
   */
  | {
      type: 'outsideChanged'; paths: string[] | undefined; beforeBaseline?: true;
      /** 作業前の成否は測らないが、この回より前に測った結果を覚えていて、それを使う。 */
      remembered?: true;
      /** 了解できる警告。了解すると、この作業場では次から出ない（`Session.acks`）。 */
      ackable?: AckId;
      /** 了解を結びつける作業場。会話に残った警告を、作業場を変えた後に押しても、出た作業場に結びつく。 */
      root?: string;
    }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string };

/** 分解して並列に働かせるときの出来事。CLI も画面も、これを見て描く。 */
export type PlanEvent =
  | { type: 'recalled'; text: string }
  | { type: 'planRepaired'; detail: string }
  | { type: 'planned'; plan: WorkPlan }
  | { type: 'taskStart'; taskId: string; laneId: string }
  | { type: 'taskEnd'; taskId: string; state: string; ms: number; error?: string }
  | { type: 'taskSkip'; taskId: string; reason: string }
  /** 前の担当の成果を、次の担当へ渡した */
  | { type: 'handoff'; taskId: string; from: string[] }
  | { type: 'running'; taskIds: string[] }
  | { type: 'work'; taskId: string; text: string; ok: boolean }
  | { type: 'diff'; path: string; diff: string; added: number; removed: number; created: boolean }
  | { type: 'verifying'; command: string }
  | { type: 'baselineFailed' }
  | { type: 'accepted'; report: AcceptanceReport }
  /**
   * 確かめて落ちたので、この依頼の変更を巻き戻した（`harness.rollbackOnGiveUp`）。
   * 戻せなかった道（前の中身を記録していない・置き戻しに失敗した）も言う。
   */
  | { type: 'rolledBack'; paths: string[]; notRestored?: string[] }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string };

/** 暇なときに考えたことの流れ。 */
export type ThinkEvent =
  | { type: 'chose'; modeId: string; codename: string; name: string; roleCodename: string; reason: string; isDuty: boolean }
  | { type: 'noFinding'; codename: string }
  /**
   * 今回は考えなかった。**理由を捨てない。**
   *
   * ここまで、断るときは黙って `false` を返していた。理由（予算切れ・間合い・
   * モデルが無い）はその場に在るのに、一つも渡していない。押した人からは
   * 「押しても何も起きない」としか見えず、壊れているのか効いているのかも
   * 分からないので、何度も押すことになる。
   *
   * **見せるかどうかは、呼ぶ側が決める。**見回り（勝手に動く分）は黙ったまま、
   * 押されたときだけ出す。
   */
  | { type: 'declined'; reason: string }
  /** 選んで試したが、モデルが落ちた・止められた・何も返さなかった。断った（選ぶ前）とは別。見回りでも出す（選んだ一行だけで終わらせない）。 */
  | { type: 'failed'; codename: string; reason: string }
  | { type: 'proposal'; proposal: Proposal; codename: string };

export interface SessionOptions {
  /** 承認の訊き方。入口ごとに違う。 */
  /**
   * `meta.requestKey` はいまの依頼を見分ける札（会話と依頼の番号の組）。画面は「この依頼のあいだは訊かない」を
   * これで覚える（全会話で共通の番号で覚えると、並べて走る別の会話の依頼に漏れる）。
   */
  approve(req: ApprovalRequest, meta?: { requestKey: string }): Promise<ApprovalAnswer>;
  /** 画面や端末へ流したいもの。省略可。 */
  onLog?(level: 'info' | 'warn' | 'error', text: string): void;
  /** 回している間の進み（何トークン目か）。画面の「動いています」の横に出す。 */
  onProgress?(tokens: number, input?: number): void;
  /**
   * 確かめで押し戻された頼みを回す、大きいモデル（docs/NETWORK-MODEL.md の「大きいモデルは要るときだけ」）。
   * 置かなければ回さない。手元のモデルの一覧と置き方の計画を知っている入口（画面）が渡す。
   */
  escalate?: EscalateSource;
  /** コードの作業に使うモデル（docs/CODING.md）。置かなければ回さない。 */
  coding?: CodingSource;
  /** 足しの力の入り切り（設定 `abilities`、src/core/abilities.ts）。置かなければ既定のまま。 */
  abilities?: () => Abilities | undefined;
  /**
   * 「ここを見てください」を画面で開く受け手。省略可。
   *
   * **画面の無い入口（端末）では置かない。**置かないと `show_file` は
   * 「開く先がありません」と返す。受け手が無いのに開いたことにしない。
   */
  onShow?: ShowHook;
  /**
   * 画面で選んでいる所を教える相手と、そこを書き換える受け手。省略可。
   *
   * **画面の無い入口（端末）では置かない。**置かないと `replace_selection` は
   * 「書き換える先がありません」と返す。範囲は利用者が選んだ所で、AI は文だけを出す。
   */
  editorSelection?: SelectionSource;
  onPatch?: PatchHook;
  /**
   * 暇なときの思考に、外を読むことを許すか。既定は許す。
   * 完全に閉じたいときだけ false にする。
   */
  approveThinking?: boolean;
  /**
   * いま実際に開いているコンテキストウィンドウ（トークン）を返す。ランタイムを持つ入口だけが渡す。
   *
   * **組むときに写さず、要るたびに訊く。**コンテキストウィンドウはモデルを開いたときに決まる
   * （プランナが機械に合わせて希望値から縮める）ので、セッションを組む時点では
   * まだ決まっていないことが普通にある。写す方式だと、先に組まれたセッションには
   * 永遠に届かない（inproc では候補の欠けによる組み直しが偶然それを
   * 埋めていたが、llama.cpp の道では候補が読み込みと無関係に決まる）。
   * まだ何も開いていなければ undefined を返す（その間は設定からの見積り）。
   */
  actualWindow?: () => number | undefined;
  /**
   * 溜めておくもの（提案・当番・暇の配分）。
   *
   * **既に読んであるなら渡す。**画面は、これを読むためだけにセッションを
   * 作っていた。渡せば作らずに済み、二つ持って食い違うこともない。
   */
  journals?: Journals;
}

/** 考えごとで、配布元に新しい世代を訊く上限。家族ごとに順に訊くので、短すぎると普段から打ち切って何も分からない。 */
const UPDATE_PROBE_TIMEOUT_MS = 60_000;

export class Session {
  readonly config: AasConfig;
  readonly root: string;
  /**
   * 終わった後に、人が自分の判断で戻すための控え。
   *
   * 一往復の中の巻き戻し（`Checkpoint`）とは別。あちらは確かめて落ちたときに
   * 自動で戻して、終われば捨てる。**間違った直しを当てられたときに、
   * 利用者にできることが「自分で書き戻す」しか無い**のでは任せられない。
   */
  readonly undo: UndoStore;
  /**
   * 作業場の錠。書く依頼は持っている間だけ作業場を変え、「戻す」の記録・巻き戻し・外の変化の比べを持つ。
   * 二つの会話が同時に書くと、互いの書き込みを外の変化と読み違えるため（DECISIONS 09-26）。
   */
  readonly lock = new WorkspaceLock();
  /** 錠の持ち主の札を作る数え。 */
  #lockSeq = 0;
  /** 了解した警告（作業場ごと）。画面の `/api/acks` と CLI の `/ack` が同じものを触る。 */
  readonly acks: AckStore;
  /** なぜいまのモデルなのか。画面に出すために持つ（黙って選ばない）。 */
  readonly modelReason: string;
  /**
   * いま渡している地図。**同じで済むなら作り直さない。**
   * 前置きが変わると、相手は履歴まで計算し直す。
   */
  #map?: { text: string; builtAt: string };
  /** 前置きに入り切らなかったもの。**黙って落とさない**ために持つ。 */
  #lastDropped: string[] = [];
  /** コンテキストウィンドウが見積りより狭いことを、最後に言ったときの組（実際の値/見積り）。同じ組では繰り返し言わない。 */
  #windowNote?: string;
  readonly candidates: string[];
  /** 判じる・検める仕事に使う候補（手元のモデルがあればそれだけ。`quietCandidates`）。 */
  readonly quiet: string[];
  /** 候補のうち、手元のモデル（locality が local）のもの。新しい世代を訊くのはこれだけ。 */
  readonly localCandidates: string[];

  /**
   * モデルが要る仕事の手前で、無いことを言う。無ければ `undefined`。
   *
   * 土台は候補が空でも作る（作らないと画面が丸ごと 500 になる）。
   * そのぶん、**モデルを実際に使う三箇所（送る・段取る・考えごと）で
   * こちらから断る**。ここを抜くと、候補の先頭を掴む所で
   * `undefined` のまま繋ぎ先を叩きに行く。
   */
  get noModel(): string | undefined {
    if (this.candidates.length > 0) return undefined;
    return `使えるモデルがありません: ${this.modelReason}`;
  }

  readonly memory: Memory;
  /** 溜まった提案。実行はしない。溜めて、人に選ばせる。 */
  readonly proposals: ProposalQueue;
  /** 何を考えるかの配分。無駄に考えないための仕組み。 */
  readonly idle: IdleScheduler;
  /** 日課。変化が無くてもやることを、時間で起こす。 */
  readonly duties: DutyRoster;
  readonly roles: RoleRegistry;
  readonly orchestrator: ChatOrchestrator;
  readonly pilot: AutopilotBundle;

  /**
   * いま渡せるツール。一人で全部やるので、全ての権限を渡す。
   *
   * **その場で組み立てる。**一度作って持っていたので、後から繋がった
   * 外の相手のツールが、立ち上げ直すまで使えなかった。外の相手は
   * 待たずに起こす形にしたので、**繋がるのは必ず後になる。**
   */
  get #tools(): Tool[] {
    return [
      ...this.toolPool.read, ...this.toolPool.write,
      ...this.toolPool.execute, ...this.toolPool.network, ...this.toolPool.mcp,
    ];
  }
  /** 権限ごとのツール。役職に応じて配り分けるために持つ。 */
  readonly toolPool: { read: Tool[]; write: Tool[]; execute: Tool[]; network: Tool[]; mcp: Tool[] };
  /** 外の道具の繋がり具合。画面と doctor に見せるために持つ。 */
  readonly mcpClients: readonly McpClient[];
  /**
   * 外のツールを、**いま動いているこのセッションに**繋ぐ・外す口。
   *
   * 画面の口（`/api/mcp/connect`）はここまで、設定を書いてから
   * **手が空いているときだけ**セッションを畳んでいた。作業中は畳まないので、
   * 繋いだツールはそのセッションの間ずっと立ち上がらず、返事にも一言も無い。
   * 畳まずに足せるようにする。
   */
  readonly services: ServiceHooks;
  readonly #opts: SessionOptions;
  readonly #prefetch: Prefetcher;
  /** 走っている判じ手（指摘かどうか）。待たずに走らせるので、閉じるときに止める。 */
  readonly #judging = new Set<AbortController>();
  /** 閉じた後に、判じ手の二度目を訊きに行かない。 */
  #closedForJudging = false;
  /** ハーネスの規則へ「いま何を頼まれているか」を渡すための箱。 */
  readonly #holder: { instruction: string };
  /**
   * 依頼の通し番号。**依頼のあいだだけ効くものを、持ち越させないための目印。**
   *
   * 「この依頼のあいだは訊かない」を入口ごとに倒していたので、段取り（`plan`）の
   * 入口で倒し忘れていた。一度その押し場所を選んだあとに段取りを送ると、
   * **札を一枚も出さずに全部の書き込みが通る。**番号で見れば、新しい依頼が
   * 始まった時点で外れる（入口を足しても、ここを通らなければ依頼にならない）。
   */
  #requests = 0;
  /** 協議の場。依頼ごとに開き直す。 */
  readonly #forum: Forum;
  readonly #harness: Harness;
  /**
   * いまの会話（履歴・実行中・依頼文・差分）。`src/core/conversation.ts`。
   * いまは一つだけ持つ。画面で会話ごとに走らせる段（DECISIONS 09-26 の 2c）で、呼ぶ側が渡す形にする。
   */
  readonly #conv = (() => {
    const conv = new Conversation();
    // 既定の会話は、共有の harness の依頼（札 ''）で規則の数え（metrics）に数える。
    conv.isDefault = true;
    return conv;
  })();
  /** 走っている会話（既定の会話も、画面が渡したほかの会話も）。暇な思考は、どれかが走っていれば始めない。 */
  readonly #active = new Set<Conversation>();
  /** 提案がどの思考から出たか。採否をその思考の実績に返すために持つ。 */
  readonly #origin = new Map<string, string>();
  #lastChangeAt = Date.now();
  /** ベースライン。同じ命令なら一度しか流さない。 */
  #baseline?: BaselineProbe;
  /** 置き場の決まり（AGENTS.md など）。**人に貼り直させない。** */
  readonly #projectRules: ProjectRules;
  /**
   * そのモデルの本物の数え方。**無ければ見積もりに戻る。**
   * 一度だけ引く（`undefined` と「まだ引いていない」を分ける）。
   */
  #counter?: Counter;
  #counterAsked = false;
  /** ネットワークの送り口（知識の蔵を持つ）。頼みの最後に、確かめた結果で点を動かし、経験を置く。 */
  readonly #network: NetworkProvider | undefined;

  private constructor(init: {
    config: AasConfig; root: string; candidates: string[]; quiet: string[]; localCandidates: string[]; modelReason: string;
    memory: Memory; roles: RoleRegistry; orchestrator: ChatOrchestrator;
    proposals: ProposalQueue; idle: IdleScheduler; duties: DutyRoster;
    pilot: AutopilotBundle; prefetch: Prefetcher; opts: SessionOptions;
    holder: { instruction: string };
    forum: Forum;
    harness: Harness;
    toolPool: { read: Tool[]; write: Tool[]; execute: Tool[]; network: Tool[]; mcp: Tool[] };
    mcpClients: McpClient[];
    network?: NetworkProvider;
    services: ServiceHooks;
  }) {
    this.services = init.services;
    this.config = init.config;
    this.modelReason = init.modelReason;
    this.root = init.root;
    this.undo = new UndoStore(init.root, join(stateDir(), 'undo'));
    this.acks = new AckStore(join(stateDir(), 'acks.json'));
    this.#projectRules = new ProjectRules(init.root);
    this.candidates = init.candidates;
    this.quiet = init.quiet;
    this.localCandidates = init.localCandidates;
    this.memory = init.memory;
    this.proposals = init.proposals;
    this.idle = init.idle;
    this.duties = init.duties;
    this.roles = init.roles;
    this.orchestrator = init.orchestrator;
    this.pilot = init.pilot;
    this.toolPool = init.toolPool;
    this.mcpClients = init.mcpClients;
    this.#prefetch = init.prefetch;
    this.#opts = init.opts;
    this.#holder = init.holder;
    this.#forum = init.forum;
    this.#harness = init.harness;
    this.#network = init.network;
  }

  static async create(config: AasConfig, opts: SessionOptions): Promise<Session> {
    const agentCfg = config.agent ?? {};
    const root = resolve(agentCfg.root ?? defaultWorkRoot());
    // **無ければ作る。**入れた版の既定（根の下の work）は、初回には無い。
    // 無いまま進むと、一覧も読み書きも「そんな場所は無い」で落ちる。
    await mkdir(root, { recursive: true }).catch(() => { /* 作れないなら、使う所で言う */ });

    const registry = buildRegistry(config);
    const orchestrator = new ChatOrchestrator(registry);
    const pilot = await setupAutopilot(config, registry);
    const resolved = resolveCandidates(config, pilot);
    const { note } = resolved;
    /*
     * ネットワークの送り口（docs/NETWORK-MODEL.md の段階 1）を先頭に置き、既定の送り先にする。中では、これが無かったときの
     * 候補（`resolved.candidates`）へそのまま渡す。中で使うモデルが無ければ置かない（「モデルがありません」の道はそのまま）。
     * 自動操縦がモデルを数えた後に登録する（`network` を一つのモデルとして順位に入れない）
     */
    /*
     * 段階 3〜5: 蔵に無い問いは、許可した配布元（nodejs.org、npm の登録先）から取りに行く。`AAS_KNOWLEDGE_FETCH=0` で止める。
     * 試験（node --test の中）では既定で止める（本物のネットワークに出ない）。点は頼みの最後に、確かめた結果で動かす（`settle`）
     */
    const network = new NetworkProvider(registry, () => resolved.candidates, {
      settleAtEnd: true,
      // 何を挙げ、何を取り、何を載せたかを ui.log に残す（推測で直さないため）
      ...(opts.onLog ? { log: (level: 'info' | 'warn', message: string) => opts.onLog?.(level, message) } : {}),
      ...(fetchEnabled() ? { source: new DefaultSource({ location: () => config.location ?? DEFAULT_LOCATION }) } : {}),
      ...(opts.escalate ? { escalate: opts.escalate } : {}),
      ...(opts.coding ? { coding: opts.coding } : {}),
      ...(opts.abilities ? { abilities: opts.abilities } : {}),
    });
    registry.register(network);
    const candidates = withNetwork(resolved.candidates);
    /*
     * **モデルが無いことを、ここで投げない。**
     *
     * ここは `throw` していた。土台を作るのは画面のほとんどの入口
     * （提案・当番・戻す・会話の一覧）なので、**GGUF が一つ無いだけで、
     * 画面じゅうが 500 になる。**設定を開くことすらできない。
     * つまり「モデルが無い」を直しに行く手段まで、同時に塞いでいた。
     * 実際にそうなって、利用者は設定画面を開けなかった。
     *
     * モデルが要るのは、送る・段取る・考えごとの三つだけ。
     * **要る所で断る。**ここでは候補が空のまま進み、理由を持っておく
     * （`modelReason`）。画面はそれを読んで、何が足りないかを出せる。
     */
    if (candidates.length === 0) opts.onLog?.('warn', `使えるモデルがありません: ${note}`);
    /*
     * **黙って選ばない。**
     *
     * 何を選んだかと、なぜそれなのかは、既に手元にある（`note`）のに、
     * **モデルが無いときのエラー文にしか使っていなかった**。選べたときは
     * 捨てていたので、利用者から見ると「いつのまにか、この名前で動いている」。
     * 速い方へ勝手に乗り換える作りなので、なおさら理由が要る。
     *
     * 「黙って切らない・黙って落とさない」と同じことで、**選ぶのも黙らない**。
     */
    if (candidates.length > 0) opts.onLog?.('info', `モデルを ${resolved.candidates[0]} にしました（${NETWORK_LABEL}から渡す先。${note}）`);

    const log = (level: 'info' | 'warn' | 'error', text: string) => opts.onLog?.(level, text);

    // ハーネス。守らせるのではなく、実行させないことで守る。
    const holder = { instruction: '' };
    // 協議の場。依頼ごとに開き直す（前の依頼で通した話を持ち越さない）。
    const forum = new Forum();
    const harness = await buildHarness(config, (d) => {
      if (d.outcome === 'denied') log('error', `⛔ ${d.rule}: ${d.reason ?? ''}`);
      else if (d.outcome === 'warned') log('warn', `⚠ ${d.rule}: ${d.reason ?? ''}`);
    }, forum);
    // 記録を残せなかったことを黙らない（続けて失敗している間は一度だけ）
    harness.audit.warnTo((t) => log('warn', t));
    harness.metrics?.warnTo((t) => log('warn', t));

    /*
     * 外のツール。**立ち上がるのを待たない。**
     *
     * ここは全部が繋がるまで待っていた。1台につき最大20秒。その間
     * `Session.create` が止まり、**最初の送信がそのぶん待たされる。**
     * 起こすだけ起こして先へ進み、繋がった時点でツールを足す（下の `refresh`）。
     * 最初の1ターンに間に合わなければ、その1ターンだけツールが少ない。
     */
    let refresh = (): void => { /* ツールの入れ物が出来るまでは、何もしない */ };
    const mcpClients = await startMcpServers(config, log, () => refresh());

    /*
     * 繋ぐ・外すを、**いま動いている相手の一覧にも効かせる。**
     *
     * ここまで、`connect_service` / `disconnect_service` は設定ファイルを
     * 書き換えるだけだった。この一覧は `Session.create` のときに作ったきり
     * 作り直さないので、**外してもツールは呼べたまま**、**繋いでも次の依頼では
     * 使えない**。それでいて「次の依頼から使えます」「次の依頼からは
     * 出てきません」と言っていた。動かして確かめた。
     */
    const serviceHooks: Required<ServiceHooks> = {
      onConnected: (id: string, spec: McpServerSpec): Promise<boolean> => connectInto(mcpClients, id, spec, log, () => refresh()),
      onDisconnected: (id: string): boolean => {
        const at = mcpClients.findIndex((c) => c.name === id);
        if (at < 0) return false;
        mcpClients[at]!.stop();
        mcpClients.splice(at, 1);
        refresh();
        return true;
      },
      running: (): string[] => mcpClients.map((c) => c.name),
    };

    // 権限は「配らない」ことで守る。禁じる文言ではなく、手段の有無で決める。
    const netCfg = config.network ?? {};

    // 関所の二段目。外へ出るときも、外の道具から返るときも、同じ検査官を通す。
    // 使えるモデルが無ければ置かれず、一段目（当てはめ）だけで動く。
    // 検問所と判じ手が使う候補（同じものを渡す。別々に組むと片方だけ雲へ向く）
    // 検問所と判じ手、手元だけの候補は、`network` を挟まない前の候補で決める（`network` は手元の口に見えるので、雲だけの設定で雲へ向くのを手元と取り違える）
    const quiet = quietCandidates(resolved.candidates, registry, { fixed: (config.candidates?.length ?? 0) > 0 });
    const inspector = buildInspector(
      orchestrator,
      // 明示が無ければ、手元のモデルだけ（`quietCandidates`）。候補を逆順にしていたので、雲を後ろに置いた設定では雲が先頭に来て、
      // 外へ出る前の荷物と外から入った文書を毎回雲へ送っていた。自動で選んだ候補は速い順なので、逆にすると一番遅いモデルが立っていた
      netCfg.inspector?.candidates ?? quiet,
      netCfg.inspector ?? {},
    );
    const wrap = (tools: Tool[]) => harness.wrapAll(tools, () => holder.instruction);
    const toolPool = {
      // `show_file` は読む側に置く。中身を返さないので、読む権限より弱い。
      read: wrap([readFileTool, listFilesTool, searchTextTool, findCodeTool, findSymbolTool,
        createShowFileTool(opts.onShow)]),
      // `replace_selection` は書く側。ディスクは触らないが、**人が書きかけの
      // 欄を書き換える**ので、読むだけの役職には持たせない。
      write: wrap([writeFileTool, editFileTool, createDeliberateTool(forum),
        createReplaceSelectionTool(opts.editorSelection, opts.onPatch)]),
      execute: wrap([createRunCommandTool({ allowed: agentCfg.allowedCommands })]),
      network: netCfg.enabled === false ? [] : wrap([createFetchUrlTool({
        allowedHosts: netCfg.allowedHosts, maxBytes: netCfg.maxBytes, timeoutMs: netCfg.timeoutMs,
        inspector,
      })]),
      // 外の道具。立ち上がった相手のぶんだけ増える。
      // 繋がらない相手がいても、他は動く（全部を道連れにしない）。
      // 繋ぐ・外すも、ここに置く。**外の道具の話は、外の道具の側で完結させる。**
      // 繋ぐのは承認を通す（協議は自動では通らない）。
      mcp: wrap([
        createListServicesTool(serviceHooks),
        createConnectServiceTool(serviceHooks), createDisconnectServiceTool(serviceHooks),
        ...collectTools(mcpClients, { inspector, timeoutMs: config.mcp?.timeoutMs }),
      ]),
    };

    // 繋がったら、そのぶんを入れ直す。**次のターンから使える。**
    refresh = () => {
      toolPool.mcp = wrap([
        createListServicesTool(serviceHooks),
        createConnectServiceTool(serviceHooks), createDisconnectServiceTool(serviceHooks),
        ...collectTools(mcpClients, { inspector, timeoutMs: config.mcp?.timeoutMs }),
      ]);
    };

    const prefetch = new Prefetcher(root, () => undefined);
    prefetch.start();

    const memory = new Memory(join(stateDir(), 'memory.jsonl'));
    await memory.load();
    // **入れた直後から、同じ地雷を踏まない。**
    // これまでの作業で分かった注意点を、最初から持たせておく。
    if (memory.seedLessons() > 0) await memory.save().catch(() => undefined);

    /*
     * 溜めておくもの（提案・当番・暇の配分）。
     *
     * **渡されたらそれを使う。**画面はこれを読むためだけに、ここまで
     * セッションを作っていた。作ると、モデルの一覧を取り・MCP の相手を
     * 起こし・先読みを始め・記憶を読み込む。**利用者は何も頼んでいない。**
     * 呼ぶ側が先に読んでおけるようにして（`loadJournals`）、二つ持たない
     * ように、ここでは渡されたものを使う。
     */
    const { proposals, idle, duties } = opts.journals ?? await loadJournals(config);

    const session = new Session({
      config, root, candidates, quiet, localCandidates: localModelCandidates(resolved.candidates, registry), modelReason: note, memory,
      roles: new RoleRegistry(config.roles ?? [], (t) => log('warn', t)),
      orchestrator, pilot, prefetch, opts, holder, forum, toolPool, harness, mcpClients,
      services: serviceHooks,
      proposals, idle, duties, network,
    });
    return session;
  }

  get busy(): boolean { return this.#conv.running !== undefined; }

  /** どれかの会話が走っているか（既定の会話に限らない）。 */
  get anyBusy(): boolean { return this.#conv.running !== undefined || this.#active.size > 0; }

  /** いま何本目の依頼か。依頼のあいだだけ効くものは、これが変わったら外す。 */
  get requestSeq(): number { return this.#requests; }

  /**
   * 承認の問い合わせを通り道にして、差分を拾っておく。
   * 差分は道具の中で作られていて、承認以外に外へ出る道が無いため。
   */
  #approveFor(conv: Conversation): (req: ApprovalRequest) => Promise<ApprovalAnswer> {
    return async (req) => {
      if (req.kind === 'write') conv.diffs.set(req.path, { diff: req.diff, created: req.created });
      return this.#opts.approve(req, { requestKey: conv.requestKey });
    };
  }

  /** 既定の会話の承認（段取り・暇な思考・役職が使う）。 */
  readonly #approve = this.#approveFor(this.#conv);

  /** 直近の書き換えの差分。取り出したら手放す。 */
  #takeDiff(path: string, conv: Conversation = this.#conv): { diff: string; created: boolean } | undefined {
    const key = path.replace(/\\/g, '/').replace(/^\.\//, '');
    for (const candidate of [path, key]) {
      const found = conv.diffs.get(candidate);
      if (found) { conv.diffs.delete(candidate); return found; }
    }
    return undefined;
  }

  /** レーン。指定が無ければ候補から作る。空いている資源は節約ではなく損失。 */
  get lanes(): LaneConfig[] {
    const configured = this.config.agent?.lanes;
    return configured && configured.length > 0
      ? configured
      : [{ id: 'main', candidates: this.candidates, parallel: 2 }];
  }

  /**
   * 依頼を分解して、複数の担当に同時に働いてもらい、検収まで通す。
   *
   * 入口ごとに書き直さない。ここが唯一の手順で、
   * CLI も画面も、出てくる出来事を見て描くだけにする。
   *
   * `said` は利用者が打った文（添付の中身を差し込む前）。戻り先の見出し・前に分かっていることの呼び出し・覚える見出しは
   * 利用者の言葉で持つ（添付の頭が見出しにならないように）。分解・規則の判定・検収には全文を渡す。
   */
  async *plan(request: string, said?: string): AsyncGenerator<PlanEvent, AcceptanceReport | undefined> {
    const asked = said || request;
    if (this.noModel) {
      yield { type: 'log', level: 'error', text: this.noModel };
      return undefined;
    }
    if (this.#conv.running) {
      yield { type: 'log', level: 'warn', text: 'いま別の作業をしています。' };
      return undefined;
    }
    const ac = new AbortController();
    this.#conv.running = ac;
    /*
     * 段取りは担当が並列に書くので、依頼の頭で作業場の錠を取る（最初に書く時点を一つに決められない）。
     * 止められて待つのをやめたら、何もせずに終える。
     */
    const lockOwner = `plan:${++this.#lockSeq}`;
    try {
      await this.lock.acquire(lockOwner, ac.signal);
    } catch (e) {
      this.#conv.running = undefined;
      yield { type: 'log', level: 'warn', text: (e as Error).message };
      return undefined;
    }
    // 段取りでもファイルを触る。**戻せるのは送り口だけ、にしない。**
    // 始められなかったら（前の戻り先を閉じる書き込みの失敗など）、錠と「動いている」を返して終える。
    try {
      await this.undo.begin(asked);
    } catch (e) {
      this.lock.release(lockOwner);
      this.#conv.running = undefined;
      yield { type: 'log', level: 'error', text: (e as Error).message };
      return undefined;
    }
    this.#holder.instruction = request;
    this.#requests += 1;
    // 段取りも一つの依頼。承認の「この依頼のあいだは訊かない」を前の依頼から持ち越さない。
    this.#conv.nextRequest();
    // 依頼が変われば協議もやり直し。前回通した話で今回の変更を通させない。
    this.#forum.clear();
    /*
     * **依頼ごとに履歴を切る。ここも送り口と同じ。**
     *
     * ハーネスの規則は「1つの依頼の中での積み重ね」を見る。送り口では
     * 切っていたのに、こちらでは呼んでいなかった。切らないと前の依頼で
     * 書いたファイルが今回の分として数えられ、**一文字も書いていない依頼が
     * 上限（maxFilesPerTask）で最初の一回から止まる。**
     * 同じ内容の書き直しを止める規則も、前の依頼の分で誤爆する。
     */
    this.#harness.beginTask();
    /** 外のツールの分を「戻す」に載せる。一度だけ（途中で落ちたら finally から）。 */
    let outsideTaken: (() => Promise<void>) | undefined;
    const takeOutside = async (): Promise<void> => {
      const take = outsideTaken;
      outsideTaken = undefined;
      await take?.().catch(() => undefined);
    };

    // 確かめのコマンド。落ちた回の後始末（catch）でも使うので、外に置く
    let planCommand: string | undefined;
    try {
      const root = this.root;
      const verifyCfg = this.config.agent?.verify ?? {};

      // 作業前の状態。あとで「今回何が変わったか」を出すために要る。
      const gitBefore = await inspectGit(root);
      const dirtyBefore = gitBefore.kind === 'dirty' ? gitBefore.changed : [];

      const command = await this.verifyCommand();
      planCommand = command;
      // ベースラインは切り分けのためだけのもの。切っても作業後の検査は残す。
      const probed = command && verifyCfg.baseline !== false
        ? await this.measureBaseline(command, ac.signal)
        : undefined;
      const baseline = probed?.result;
      // 「分からない」は失敗ではない。切り分けをやめるだけ。
      // 測っている途中で止めた回は、落ちたのではない（止めると終わりの番号が無く、「落ちた」に見える）。
      const baselineFailed = probed?.status === 'failed' && !ac.signal.aborted;
      if (baselineFailed) yield { type: 'baselineFailed' };

      const active = this.roles.active();
      const fallbackRoleId = this.roles.get('worker') ? 'worker' : active[0]!.id;
      const pmCtx = {
        lanes: this.lanes,
        roleIds: active.map((r) => r.id),
        fallbackRoleId,
        maxItems: 8,
        root: this.root,
        // 誰が書き、誰が調べるだけかを渡す。二人目を付ける判断に要る。
        access: Object.fromEntries(active.map((r) => [r.id, r.access as string[]])),
      };

      // 前に分かっていること・駄目だったことを渡してから分解させる。
      // 段取りの側は、こちらの決まり（system）を通らない（進行役は別の決まりで動く）。
      // なので「二度としないこと」は、こちらに載せる。
      const known = this.#recall(asked);
      if (known) yield { type: 'recalled', text: known };

      const pm = decompose(
        this.orchestrator,
        known ? `${request}\n\n${known}` : request,
        // 利用者が押して待っている。直前の判じ（中）の後ろに並ばせない。
        { candidates: this.candidates, ctx: pmCtx, priority: Priority.top },
        ac.signal,
      );
      let step = await pm.next();
      while (!step.done) {
        if (step.value.type === 'repaired') yield { type: 'planRepaired', detail: step.value.detail };
        step = await pm.next();
      }
      const plan = step.value;
      yield { type: 'planned', plan };

      /*
       * **段取りの担当にも、こちらの決まりを渡す。**
       *
       * ここは役職の文だけを渡していた。送り口（send）が渡している
       * リポジトリの決まり・二度としないこと・作業場の様子・repo map が、
       * 段取りからの担当には**一つも届いていなかった。**
       * 「push では CI を回さない」も「C: 直下にフォルダを作らない」も、
       * 段取りで書かせる限り一度も目に入らない。
       *
       * 組むのは一度だけ（repo map と様子を人数ぶん作り直さない）。役職の文は
       * **後ろに置く。**前を全員で同じにしておくと、相手が頭から計算し
       * 直さずに済む（役職ごとに頭が変わると、そのぶん待ち時間になる）。
       */
      const shared = await this.#system();
      const systemFor = (role: Role): string => `${shared}\n\n${buildSystemPrompt(role)}`;

      /** 段取り全体で呼んだツール（並べた担当の間で一つ）。書ける数の規則がこれで数える。 */
      const planCalls: NonNullable<RequestScope['taskHistory']> = [];
      // 外のツールが走っている間に変わった道を覚える（終わりの前後比べで、利用者が書いた分を依頼の分と取り違えない。`ToolWindows`）
      const windows = new ToolWindows(root);
      const planPool = windows.pool(this.toolPool);
      const team = new Team(this.orchestrator, {
        lanes: this.lanes,
        system: systemFor(this.roles.get(fallbackRoleId)!),
        tools: toolsFor(this.roles.get(fallbackRoleId)!, planPool),
        root,
        maxTurns: this.config.agent?.maxTurns,
        temperature: this.config.temperature,
        maxTokens: this.config.maxTokens,
        maxTotalParallel: this.config.agent?.maxTotalParallel,
        approve: this.#approve,
        beforeWrite: (path, previous) => this.undo.capture(path, previous),
        wrote: (path, diff, created) => this.#conv.diffs.set(path, { diff, created }),
        // 権限は役職から配る。調べるだけの担当は書き込む手段を持たない。
        /*
         * **規則の履歴は担当ごと。**ツールは共有の harness で包まれていて、入れ物を渡さないと全員が一つの履歴を見る。
         * 読んでから書く規則が**別の担当が読んだこと**で通り、同じ中身の書き直しを止める規則は他人の書き込みで止まる
         * （`Harness.forTask()` の注と同じ話）。依頼文と協議は依頼で一つ、数え（metrics）は既定の会話の札で数える。
         */
        assign: (roleId) => {
          const role = this.roles.get(roleId);
          if (!role) return undefined;
          // 書ける数は依頼全体で数える（`taskHistory` は担当の間で一つ）
          const scope: RequestScope = { instruction: () => request, history: [], taskHistory: planCalls, forum: this.#forum, metricsKey: () => '' };
          return { system: systemFor(role), tools: toolsFor(role, planPool), request: scope };
        },
      });

      /*
       * **外のツール（MCP）と `run_command` が変えた分も「戻す」に載せる。**
       *
       * 送り口（send）はツールを呼ぶたびに前後を比べるが、段取りは担当が並列に動くので、
       * ツールごとに比べると他の担当の書き込みが混ざる。「戻す」は依頼 1 件で 1 つの戻り点
       * なので、依頼全体を一度で挟めば足りる。担当が始まる手前で記録を取り、終わり
       * （途中で落ちても）にもう一度比べる。
       *
       * ここで分かる前の中身は**依頼の前の姿**なので、書く手前の記録（`beforeWrite`）より優先して
       * 置き換える。担当が先に `run_command` で変えてから `write_file` で書くと、書く手前の記録は
       * `run_command` の後の姿になっている（最初の一度が勝つので、そのままだと途中の姿に戻る）。
       * 前の中身を記録できなかった道は、書く手前の記録も捨てて「戻せない」にする（途中の姿に戻さない）。
       * 確かめのコマンドが書くもの（スナップショット等）は作業ではないので、比べるのは確かめの前。
       */
      const outside = new OutsideChanges(root);
      await outside.before();
      /*
       * 書くツールを通らずに変わった道（run_command・外のツール）。受け入れの報告の「変わったもの」にも足す。
       * git の差分だけで見ると、作業の前から手元で変えてあったファイルをさらに書き換えても、道の名前が同じなので載らず、
       * 「何も変わっていません」と報告していた。
       */
      const outsideChanged = new Set<string>();
      /** 担当が run_command・外のツールを使ったか。使っていなければ、書く手前の記録は依頼の前の姿で正しい。 */
      let ranOutside = false;
      outsideTaken = async () => {
        const found = await outside.after();
        // 書くツールが書いたのでも、外のツールが走っている間に変わったのでもない道は、依頼の分として載せない（戻すと利用者の分を消す）
        const ours = (path: string): boolean => this.undo.has(path) || windows.mayHaveTouched(path);
        const elsewhere = [...found.changes.map((c) => c.path), ...found.unrecorded].filter((p) => !ours(p));
        if (elsewhere.length > 0) {
          this.#opts.onLog?.('warn', `作業の間に、この作業ではないところで変わったファイル（「戻す」には載せていません）: ${elsewhere.sort().join(', ')}`);
        }
        found.changes = found.changes.filter((c) => ours(c.path));
        found.unrecorded = found.unrecorded.filter((p) => ours(p));
        for (const c of found.changes) this.undo.replace(c.path, c.previous);
        /*
         * 前後比べで前の中身を記録できなかった道（上限切れ等）。run_command・外のツールが走った回だけ、書く手前の記録も捨てる
         * （そのときの記録は途中の姿かもしれない）。走っていなければ書く手前の記録が依頼の前の姿なので残す（捨てていたので、
         * untracked が多い作業場で、正しく記録した中身まで「戻せない」になっていた）
         */
        for (const path of found.unrecorded) {
          if (ranOutside || !this.undo.has(path)) this.undo.forget(path);
        }
        for (const path of [...found.changes.map((c) => c.path), ...found.unrecorded]) outsideChanged.add(path.replace(/\\/g, '/'));
      };

      /*
       * テストの数を担当が始まる前に記録する。`run_command` でテストを消して・skip して通した形を、
       * 「通過」と言わない（送り口は比べていた。書くツールの分は規則が止めるが、コマンドの分は通る）。
       */
      const testsBefore = command ? await snapshotTests(root).catch(unseenTests) : undefined;
      /** 実際に書き換えられたファイル。宣言ではなく、起きたことを見る。 */
      const written = new Set<string>();
      /*
       * 書けるのに書き込み先を挙げなかった担当は、誰とも同時に書かせない（`ANY_PATH`）。錠は宣言だけで掛かるので、
       * 挙げなかった二人が同じファイルを読み・書き、後の全文書き込みが前の担当の仕事を黙って消していた（どちらも「完了」）。
       */
      // `execute` も書ける側に数える（`run_command` で書けるので、書く担当と同時に走らせない）
      const canWrite = (roleId: string): boolean => {
        const access = this.roles.get(roleId)?.access ?? [];
        return access.includes('write') || access.includes('execute');
      };
      const items = toWorkItems(plan).map((w) =>
        (w.writes ?? []).length === 0 && canWrite(w.roleId) ? { ...w, writes: [ANY_PATH] } : w);
      const gen = team.run(items, ac.signal);
      let next = await gen.next();
      while (!next.done) {
        const ev = next.value;
        if (ev.type === 'taskStart') yield { type: 'taskStart', taskId: ev.taskId, laneId: ev.laneId };
        else if (ev.type === 'taskEnd') {
          yield { type: 'taskEnd', taskId: ev.taskId, state: ev.state, ms: ev.ms, error: ev.error };
        } else if (ev.type === 'taskSkip') yield { type: 'taskSkip', taskId: ev.taskId, reason: ev.reason };
        else if (ev.type === 'handoff') yield { type: 'handoff', taskId: ev.taskId, from: ev.from };
        else if (ev.type === 'running') yield { type: 'running', taskIds: ev.taskIds };
        // 走り始めた時点で数える（終わりの知らせが来ずに終わる回でも、走ったものは変えたかもしれない）
        else if (ev.type === 'agent' && ev.event.type === 'toolStart' && (isExternalTool(ev.event.call.name) || ev.event.call.name === 'run_command')) {
          ranOutside = true;
        }
        if (ev.type === 'agent' && ev.event.type === 'toolEnd') {
          if (isExternalTool(ev.event.call.name) || ev.event.call.name === 'run_command') ranOutside = true;
          if (!ev.event.isError && mayChangeFiles(ev.event.call.name)) {
            this.#prefetch.invalidate();
            // 触った先が分かるのは、この場所の書くツールだけ。外のツールと
            // run_command は path を持たない（持っていても意味が違う）。
            if (isWriteTool(ev.event.call.name)) {
              const path = (ev.event.call.args as { path?: string }).path;
              // 作業場の中の絶対の道は、作業場からの道に直す（git の道と二重に並び、検収が「計画に無いファイル」と言っていた）
              if (path) written.add((isAbsolute(path) && !relative(root, path).startsWith('..') ? relative(root, path) : path).replace(/\\/g, '/').replace(/^\.\//, ''));
            }
          }
          yield {
            type: 'work', taskId: ev.taskId, ok: !ev.event.isError,
            text: `${ev.event.call.name} ${summarize(ev.event.call.args)}`,
          };
          const shown = this.#diffFor(ev.event.call.name, ev.event.call.args, ev.event.isError);
          if (shown) yield shown;
        }
        next = await gen.next();
      }
      const outcomes = next.value;
      // 担当が終わった時点の姿で比べる（確かめのコマンドが書く分を混ぜない）。
      await takeOutside();

      // 検査。通らないものを人に見せない。
      let verified: 'passed' | 'failed' | 'skipped' | 'preexisting' | 'unsure' = 'skipped';
      let verifyDetail: string | undefined;
      /*
       * **止めた回は確かめない。**`execCommand` は、渡す前に止められていた signal の abort を拾わない
       * （聞き手を足した時点で、もう鳴り終わっている）。止めた後にここへ来ると、確かめのコマンドが
       * 最後まで（既定 600 秒）走り、そのあいだ錠と「動いている」を抱えたままになる。
       * 走らせても「落ちた」と出るだけで、止めた手を「駄目だった手」として覚える。
       */
      const stopped = (): boolean => ac.signal.aborted;
      if (command && stopped()) verifyDetail = '止めたので、確かめていません';
      if (command && !stopped()) {
        yield { type: 'verifying', command };
        const r = await runVerification(
          { command, root, commandTimeoutMs: verifyCfg.commandTimeoutMs }, ac.signal);
        // テストの数は、落ちた回でも比べる（落ちたテストを消して作業前と同じ落ち方に戻した回を「元から」と言わない。送り口と同じ）
        const integrity: { ok: boolean; reason?: string; unsure?: string } = testsBefore && !r.timedOut
          ? await snapshotTests(root).then((after) => compareTests(testsBefore, after), () => ({ ok: true, unsure: 'テストを読めませんでした' }))
          : { ok: true };
        if (stopped()) verifyDetail = '止めたので、確かめを途中でやめました';
        else if (!integrity.ok) { verified = 'failed'; verifyDetail = integrity.reason ?? 'テストが減っています'; }
        else if (integrity.unsure && r.passed) { verified = 'unsure'; verifyDetail = integrity.unsure; }
        else if (r.passed) verified = 'passed';
        // 時間切れは落ちたのではない（送り口と同じく「分からない」。全部を巻き戻す理由にしない）
        else if (r.timedOut) { verified = 'unsure'; verifyDetail = '確かめが時間内に終わりませんでした'; }
        // **作業前と同じ落ち方のときだけ「元から」。**落ち方を比べずに言うと、この回が増やした失敗まで
        // 「今回の作業が原因ではありません」と言い、巻き戻しもしない（送り口は digest で比べている）。
        else if (baselineFailed && baseline && digestFailure(baseline.output) === digestFailure(r.output)) {
          verified = 'preexisting'; verifyDetail = firstLine(r.output);
        } else {
          verified = 'failed';
          verifyDetail = r.output.split('\n').filter((l) => l.trim()).slice(-3).join(' / ');
        }
        // 次の回の「前」を、この回の終わりの姿にする（送り口と同じ）。止めた・時間切れ・読めないなら忘れる。
        if (!stopped() && !r.timedOut && verified !== 'unsure') this.baselineProbe.note(command, r);
        else this.baselineProbe.invalidate(command);
      }

      const roleOf = new Map(plan.items.map((t) => [t.id, t.roleId]));
      const members: MemberReport[] = [...outcomes.values()].map((o) => ({
        id: o.id,
        roleId: roleOf.get(o.id) ?? '不明',
        state: o.state === 'done' ? 'done' : o.state === 'failed' ? 'failed' : 'skipped',
        ms: (o.finishedAt ?? 0) - (o.startedAt ?? 0),
        report: (o.result as { report?: string } | undefined)?.report,
        error: o.error,
      }));

      const gitAfter = await inspectGit(root);
      const dirtyAfter = gitAfter.kind === 'dirty' ? gitAfter.changed : [];
      // git が一つのフォルダ（`coverage/`）にまとめて見せる新しいフォルダの下は、外の変化でも一つずつ並べない（何千件にふくらむ）
      const folded = dirtyAfter.filter((p) => p.endsWith('/'));
      const outsideShown = [...outsideChanged].filter((p) => !folded.some((d) => p.startsWith(d)));
      const declared = [...new Set(plan.items.flatMap((t) => t.writes ?? []))];
      // 計画どおりのファイルを run_command で作った分は、外の変化でも「計画外」ではない（フォルダを残す理由にしない）
      const outsideUnplanned = [...outsideChanged].filter((p) => !declared.includes(p));
      const changed = [...new Set([...written, ...outsideShown, ...dropCoveredDirs(changedBetween(dirtyBefore, dirtyAfter), [...written, ...outsideShown], outsideUnplanned)])].sort();

      const report = accept({
        request, summary: plan.summary, members, changed,
        declared,
        verified, verifyDetail,
      });

      /*
       * **確かめて落ちたら、この依頼の変更を全部戻す**（送り口と同じ設定 `harness.rollbackOnGiveUp`）。
       *
       * 戻す材料は「戻す」の記録そのもの。書くツールの分は書く手前に、外のツールと `run_command` の分は
       * 依頼全体の前後比べで、依頼の前の姿が入っている（`takeOutside` は済んでいる）。人が「戻す」を
       * 押したときと同じ道で戻すので、二進も、戻せなかった道の扱いも同じになる。
       * 並列の担当の正しい仕事も一緒に戻る。何を戻したかを言い、次の依頼でやり直せる形にする。
       */
      let rolledBack: string[] | undefined;
      // 止めた回は、確かめが途中で切れて「落ちた」に見えるだけ。落ちたとは言えないので戻さない。
      if (verified === 'failed' && !ac.signal.aborted && (this.config.harness ?? {}).rollbackOnGiveUp) {
        const point = await this.undo.end().catch((e: unknown) => e as Error);
        if (point instanceof Error) {
          yield { type: 'log', level: 'warn', text: `確かめて落ちましたが、この依頼の戻り先を残せなかったので、自動では戻していません（${point.message}）。「戻す」からも戻せません` };
        }
        /*
         * **いちばん新しい戻り先のときだけ当てる。**`restore` は選んだ戻り先より新しいものも全部当てる。
         * 記録の保存先は一つで、別の Session や CLI が同じ保存先を使うと、この依頼の後に始まって閉じた
         * 別の戻り先が在り得る。黙ってそれまで戻さない。戻さなかったことは言う。
         */
        const kept = point instanceof Error ? undefined : point;
        const listed = kept ? await this.undo.list().catch((e: unknown) => e as Error) : undefined;
        const newest = kept && !(listed instanceof Error) ? listed?.[0]?.id === kept.id : false;
        if (listed instanceof Error) {
          yield { type: 'log', level: 'warn', text: `確かめて落ちましたが、戻り先の一覧を読めなかったので、自動では戻していません（${listed.message}）` };
        } else if (kept && !newest) {
          yield { type: 'log', level: 'warn', text: '確かめて落ちましたが、この依頼の後に別の作業の戻り先ができているので、自動では戻していません（「戻す」から選んでください）' };
        }
        const tried = kept && newest ? await this.undo.restore(kept.id).catch((e: unknown) => e as Error) : undefined;
        if (tried instanceof Error) {
          // 戻せなかった（読めない戻り先がある等）。依頼の結末は変えず、戻していないことを言う（依頼の出来事の流れに残す）
          yield { type: 'log', level: 'warn', text: `確かめて落ちましたが、自動では戻せませんでした（${tried.message}）。「戻す」から選んでください` };
        }
        const done = tried instanceof Error ? undefined : tried;
        // 戻せなかった道は notRestored で出すので、ここでは片づけの失敗だけを言う
        for (const text of done ? restoreWarnings(done) : []) yield { type: 'log', level: 'warn', text: `自動で戻しましたが、${text}` };
        const notRestored = [...new Set([...this.undo.peekSkipped(), ...(done?.failed ?? [])])].sort();
        rolledBack = done?.paths ?? [];
        // 作業場は依頼の前に戻った。次の回の「前」も依頼の前のもの（戻せなかった分があれば分からないので忘れる）。
        if (command) {
          if (done && notRestored.length === 0 && baseline) this.baselineProbe.note(command, baseline);
          else this.baselineProbe.invalidate(command);
        }
        if (rolledBack.length > 0 || notRestored.length > 0) {
          yield { type: 'rolledBack', paths: rolledBack, ...(notRestored.length > 0 ? { notRestored } : {}) };
          // 開いている画面に、戻した中身を配る（「戻す」を押したときと同じ）。
          for (const c of done?.changed ?? []) {
            const diff = unifiedDiff(c.path, c.before ?? '', c.after ?? '');
            const { added, removed } = diffStat(diff);
            yield { type: 'diff', path: c.path, diff, added, removed, created: c.before === undefined };
          }
        }
      }
      yield { type: 'accepted', report };

      // 止めた回は覚えない・点を付けない。止めただけの手を「駄目だった手」として次の段取りに渡さない（送り口と同じ）。
      if (stopped()) {
        this.#harness.endTask('failed');
        await this.#harness.metrics?.save();
        // 止めた回の後始末: 覚えている作業前の姿は、書いた後の姿と違うかもしれないので忘れる（次の依頼が、この回の残した失敗を
        // 「元から」として受け取った）。呼び戻した覚えの記録も捨てる（次の回の合否で点が付いた）
        if (command) this.baselineProbe.invalidate(command);
        this.#conv.recalledIds = [];
        this.markChanged();
        return report;
      }

      const worked = verified === 'passed' && changed.length > 0 && report.verdict !== 'rejected'
        && !members.some((m) => m.state === 'failed');
      // 起きたことを覚える。同じ手を二度試さないため。
      this.memory.remember({
        kind: 'attempt',
        title: asked,
        detail: [
          plan.summary,
          report.verdict === 'rejected'
            ? `受け取れず: ${report.concerns.map((x) => x.reason).join(' / ')}`
            : `${members.filter((m) => m.state === 'done').length}/${members.length}件完了、検査は${verified}`,
          ...(rolledBack ? [`確かめて落ちたので巻き戻した（${rolledBack.length}件）`] : []),
        ].join(' — '),
        tags: changed.slice(0, 5),
        // **確かめて通ったときだけ「うまくいった」。**
        // 受け取れたことと、動くことは別。ここを一緒にすると、
        // 動かない手を「うまくいった手」として覚え続ける。
        // 確かめて落ちたときだけ「駄目だった手」。分からない（時間切れ・読めない）・確かめていない・元からは、良し悪しを付けない
        // （送り口と同じ。「駄目だった」は遠くまで運ばれ、次の段取りに避ける手として渡る）
        // 「うまくいった」は、確かめて通ったうえで、何かを変え、落ちた担当が無く、検収も受け取ったときだけ。確かめのコマンドは
        // 何も変わっていなくても走るので、担当が全員落ちて元から通るテストが通った回まで「うまくいった手」にしていた
        ...(worked ? { outcome: 'worked' as const } : {}),
        ...(verified === 'failed' ? { outcome: 'failed' as const } : {}),
        source: 'plan',
        root: this.root,
      });
      this.#gradeRecall(worked ? 'passed' : verified === 'failed' ? 'failed' : verified === 'unsure' ? 'unsure' : 'notRun');
      this.#compactMemory();
      // 止めた規則が、通り道になったのか邪魔になったのかは、結末で決まる。
      this.#harness.endTask(report.verdict === 'accepted' ? 'completed' : 'failed');
      await this.#harness.metrics?.save();
      this.markChanged();
      return report;
    } catch (e) {
      this.#harness.endTask('failed');
      await this.#harness.metrics?.save();
      // 落ちた回も、止めた回と同じ後始末をする
      if (planCommand) this.baselineProbe.invalidate(planCommand);
      this.#conv.recalledIds = [];
      yield { type: 'log', level: 'error', text: (e as Error).message };
      return undefined;
    } finally {
      // 段取りが書き換えた・巻き戻した分を、次の依頼の作業場の様子に古いまま載せない（送り口は毎回捨てている）
      this.#prefetch.invalidate();
      // 担当の途中で落ちた・止めた回も、そこまでに外のツールが変えた分を戻せるように。
      await takeOutside();
      await this.#closeUndo();
      // 錠を返してから「動いていない」にする（送り口と同じ）。
      this.lock.release(lockOwner);
      this.#conv.running = undefined;
      await this.saveMemory();
    }
  }

  /**
   * 脆弱性の見回りで、既知の脆弱性を照会してよいか（決まりは `osvAccess`。考えごとの外を読む決まりと揃える）。
   * 設定と考えごとの選択肢を、そのまま渡す。
   */
  #osvAccess(signal: AbortSignal): OsvOptions | { skipped: string } {
    return osvAccess({
      network: this.config.network,
      approval: this.config.agent?.approval,
      approveThinking: this.#opts.approveThinking,
    }, signal);
  }

  /**
   * 暇なときの思考。
   *
   * 何を考えるかはハーネス側のスケジューラが決める。
   * 「変わっていないのに考え直す」「予算を超えて考える」
   * 「役に立たなかった考え方を繰り返す」を、そこで止める。
   *
   * 考えた結果は提案として溜めるだけで、実行はしない。
   * 勝手に手を動かされるのと、勝手に考えてくれるのは、別の話。
   */
  /** 手がかりごとに、考えごとが落ちた回数（立ち上げ直すと数え直す）。 */
  readonly #reconFailures = new Map<string, number>();
  /** 同じ手がかりで何回落ちたら、調べたことにして次へ進むか。 */
  static readonly #RECON_GIVE_UP = 3;

  /**
   * いま考えるなら何を考えるか。考えごとの本体と、端末の `/idle` の表示が同じ答えを出すように、組み立てをここ一つにする
   * （`/idle` は日課を渡さず、別の作業場の提案まで数えていたので、「次に考えること」が実際と違った）。
   */
  nextThought(now = Date.now()): Promise<Decision> {
    // 最後に変えた時刻が今より先（進んでいた時計で残した）なら、今に書き直す。そのままだと、時計が追いつくまで、
    // 変えていないのに「変えたばかり」「前に流したあとで変わった」と見続ける
    if (this.#lastChangeAt > now) this.#lastChangeAt = now;
    const due = this.duties.due(now).map((s) => ({
      dutyId: s.duty.id, modeId: s.duty.modeId,
      codename: s.duty.codename, isCatchUp: s.isCatchUp,
    }));
    return this.idle.choose(
      { lastChangeAt: this.#lastChangeAt, openProposals: this.proposals.open().filter((p) => proposalHere(p, placeKey(this.root))).length, now },
      due,
    );
  }

  async *think(): AsyncGenerator<ThinkEvent, boolean> {
    // **断る理由は必ず言う。**黙るかどうかは、呼ぶ側が決める（見回りは黙る）。
    if (this.noModel) {
      yield { type: 'declined', reason: `使えるモデルがありません: ${this.modelReason}` };
      return false;
    }
    if (this.config.initiative?.enabled === false) {
      yield { type: 'declined', reason: '設定で、暇なときの考えごとを止めています（initiative.enabled）' };
      return false;
    }
    if (this.anyBusy) {
      yield { type: 'declined', reason: 'いま別の作業をしています' };
      return false;
    }
    /*
     * 止め口は、空きを見た直後に作って持つ。選び・作業場の様子・手がかり探しを待ってから作っていたので、
     * 待機中の考えごとが始まった直後に ■ を押しても止める先が無く、そのままモデルを呼んでいた
     */
    const ac = new AbortController();
    this.#conv.running = ac;
    try {
      return yield* this.#thinkHolding(ac);
    } finally {
      if (this.#conv.running === ac) this.#conv.running = undefined;
    }
  }

  /** `think` の本体。止め口（`ac`）を持った状態で呼ぶ。 */
  async *#thinkHolding(ac: AbortController): AsyncGenerator<ThinkEvent, boolean> {
    const stopped = () => ac.signal.aborted;
    const now = Date.now();
    const decision = await this.nextThought(now);
    if (stopped()) { yield { type: 'declined', reason: '止められました' }; return false; }
    if (!decision.mode) {
      // 割り当ての側は理由を組み立てている。**ここで捨てない。**
      yield { type: 'declined', reason: decision.reason ?? '今回は見送りました' };
      return false;
    }

    const mode = decision.mode;
    const role = this.roles.get(MODE_ROLE[mode.id] ?? 'scout') ?? this.roles.get('scout')!;
    const snap = await this.#prefetch.snapshotWithin(3000);

    let context = snap ? describeSnapshot(snap) : '';
    let fingerprint = `${mode.id}:${Date.now()}`;
    let files: string[] = [];

    // 外へ出る前に、手元を数えて渡す。
    // 「何か新しい話は無いか」と漠然と出しても、雑音しか持ち帰らない。
    // 「この依存のどれが古いか」なら、答えは一つに定まる。
    if (mode.id === 'briefing') {
      const deps = await inspectDependencies(this.root);
      context = `${context}\n\n${describeDependencies(deps)}`;
    }

    // WATCH（脆弱性の見回り）も、数えられる事実は機械が先に数える。既知の脆弱性の照会は本体がここで一度だけ行い、
    // 検問を通した番号だけを渡す（安全担当に外へ出る道を持たせない。照会をやめる設定なら照会しない）
    if (mode.id === 'watch') {
      try {
        const report = await watchSecurity(this.root, { osv: this.#osvAccess(ac.signal) });
        context = `${context}\n\n${describeSecurityWatch(report)}`;
      } catch (e) {
        // 数えられなかったことを「何も無かった」と渡さない
        context = `${context}\n\n機械が事実を数えられませんでした（${e instanceof Error ? e.message : String(e)}）。依存・鍵の形・危ない呼び出しは、どれも確かめていません。`;
      }
    }

    // UPKEEP は道具の側の話。BRIEFING（利用者の仕事の話）とは持ち場が違う。
    // 混ぜると、利用者にとって必要な報告が道具の都合に押し出される。
    let upkeepStopped = false;
    if (mode.id === 'upkeep') {
      // 人が思い出したときだけ確かめる作りでは、結局は古いまま使い続ける。
      // 機械が定期的に見に行き、出ていたら提案として上げる。
      try {
        /*
         * **名前の頭で、使っている道を判じない。**
         *
         * ここは `ollama:` で始まる候補だけを見ていた。中で読む道（inproc）
         * では候補が `inproc:Foo.gguf` の形なので、一件も当たらない。
         * つまり**この構成では、新しい世代を一度も見に行っていなかった**。
         * 作ってはあるのに、繋がっていなかった。
         *
         * 何も入っていないときは、カタログの家族から訊く。入れた直後は
         * 何も入っていないので、そこで黙ると最初の一つが古いまま固定される。
         */
        // 手元のモデルだけを訊く。雲の名前（`anthropic:claude-…`）を混ぜると、その名前で配布元を探し、
        // 入っているものが在ることになってカタログの家族からも訊かなかった。
        // 頭（`ollama:`）は `findNewerFor` が一度だけ外す。ここでも外すと `qwen3.5:9b` が `9b` になり、一件も訊かなかった
        const local = this.localCandidates;
        const using = local.map((c) => {
          const at = c.indexOf(':');
          return at < 0 ? c : c.slice(at + 1);
        });
        // 配布元への問い合わせも ■ で止められるようにし、上限で打ち切る。考えごとの間は人の送信が順番待ちになるので、
        // 返事が来ないと（最大で約 5 分）その間ずっと待たせていた
        const asked = AbortSignal.any([ac.signal, AbortSignal.timeout(UPDATE_PROBE_TIMEOUT_MS)]);
        const newer = await findNewerFor({
          runtimeKind: this.config.runtime?.kind ?? 'inproc',
          installed: local,
          seed: catalogFamilies(),
          signal: asked,
        });
        // 止めた・打ち切った問い合わせは、中で失敗を握って空を返す。空を「新しい世代は無かった」と読まない（下の catch で「訊けなかった」と書く）
        if (stopped()) upkeepStopped = true;
        if (asked.aborted) throw new Error(stopped() ? '止めました' : `${UPDATE_PROBE_TIMEOUT_MS / 1000} 秒で返事が揃いませんでした`);
        context = [
          `いま使っているモデル: ${using.join(', ') || '(ローカルの指定なし)'}`,
          '',
          describeNewer(newer),
        ].join('\n');
      } catch (e) {
        // 配布元へ行けないのは、この思考を止める理由にはならない。
        // ただし「無かった」と混同させない。行けなかったと書く。
        context = `配布元に訊けませんでした（${describeNet(e)}）。`
          + '新しいものが無いのか、繋がらなかっただけなのかは分かりません。';
      }
    }

    // ■で止めたなら、考えごとも続けない（問い合わせだけ止めて、モデルは呼び出す、にしない）
    if (upkeepStopped) {
      // 止めた回も「考えた」と数えて残す（数えずに抜けていたので、間合いが進まず、次の見回りでまた同じ問い合わせを始めた）
      this.idle.begin(mode, Date.now());
      await this.saveAutonomy();
      yield { type: 'failed', codename: mode.codename, reason: '止められました' };
      return true;
    }

    // RECON だけは手がかりを機械で探してから渡す。
    // 事実の収集は機械の方が速く、確実で、無料。
    if (mode.id === 'recon') {
      // 手がかりが無い・作業場の様子が取れないときも、見回りを「見た」として数える（`idle.begin`）。数えずにいたので、次の変更まで
      // 毎回の選びで見回りが一番上に来て空振りし、ほかの考えごと（新しいモデルの確かめ・振り返りなど）が一度も回らなかった
      const leads = snap ? await findLeads({
        root: this.root, snapshot: snap, known: this.proposals.seen(), max: 1,
      }) : [];
      if (leads.length === 0) {
        this.idle.begin(mode, Date.now());
        await this.saveAutonomy();
        yield { type: 'declined', reason: snap ? '調べる手がかりがありません' : '作業場の様子を取れませんでした' };
        return false;
      }
      const lead = leads[0]!;
      context = `${context}\n\n${investigationPrompt(lead)}`;
      fingerprint = lead.fingerprint;
      files = lead.files;
    }

    // IDEA（発想）だけは、調べる思考ではない。材料と語彙を機械で衝突させて作り、
    // 磨きだけ送り口に通す。エージェントのターンは回さない（`#thinkIdea`）。
    if (mode.id === 'idea') {
      return yield* this.#thinkIdea(ac, mode, role, decision, snap);
    }

    // 手は `think` の頭で取ってある（ここまで待つ間に来た送りは手を取れない）。待っている間に止められたら、モデルを呼ばない
    if (stopped()) { yield { type: 'declined', reason: '止められました' }; return false; }
    this.idle.begin(mode, Date.now());

    let text = '';
    // モデルが落ちた・止められたか。`Agent.run` は投げずに `finished` で知らせる
    let broken: string | undefined;
    let finishedWith: string | undefined;
    let finishedDetail: string | undefined;
    // 考えごとの間はコマンドを走らせない。PATROL がコマンドを頼んで断られたなら、テストは一度も回っていない
    let refusedCommand = false;
    try {
      // 知らせは try の中で流す（受け手がここで読むのをやめても、取った手を下の finally で返す）
      yield {
        type: 'chose', modeId: mode.id, codename: mode.codename, name: mode.name,
        roleCodename: role.codename, reason: decision.reason, isDuty: !!decision.dutyId,
      };
      // 実際のコンテキストウィンドウとその数え方を渡す（送り口と同じ。渡さないと既定の 8192 で見積もり、読んだファイルを刈りすぎる・溢れさせる）
      const thinkCounter = await this.#count();
      const thinker = new Agent(this.orchestrator, {
        candidates: this.candidates,
        system: buildSystemPrompt(role),
        tools: toolsFor(role, this.toolPool),
        root: this.root,
        maxTurns: 8,
        temperature: this.config.temperature,
        maxTokens: this.config.maxTokens,
        contextTokens: this.contextTokens,
        ...(thinkCounter ? { count: (t: string) => thinkCounter.count(t) } : {}),
        // 考えるだけ。手は動かさない。
        // ただし外を**読む**ことは止めない。読むだけなら、この場所は変わらない。
        // 止めるのは書き込みとコマンド。手を出すことと、調べることは違う。
        approve: async (req) => {
          if (req.kind === 'command') refusedCommand = true;
          // 利用者が「尋ねる」（`ask`）を選んだときは、外を読むことも尋ねずには通さない。考えごとは利用者がいないときに動くので、
          // 尋ねられない。断る（`ask` でも考えごとの取得だけは尋ねずに外へ出ていた）
          if (this.config.agent?.approval === 'ask') return false;
          return req.kind === 'network' && this.#opts.approveThinking !== false;
        },
      });
      for await (const ev of thinker.run(
        [{ role: 'user', content: promptFor(mode, context) }], ac.signal,
      )) {
        if (ev.type === 'thinking') text += ev.delta;
        if (ev.type === 'finished') {
          finishedWith = ev.reason;
          finishedDetail = ev.detail;
          if (ev.reason === 'failed' || ev.reason === 'aborted') {
            broken = ev.reason === 'aborted' ? '止められました' : (ev.detail ?? 'モデルが答えませんでした');
          }
        }
      }
    } catch (e) {
      // 考えに失敗しても、この場所は止まらない。ただし黙って終えない（「選びました」の後に何も出ず、数えた回も保存しなかった）。
      // 落ちた回と同じ道（保存して `failed` を出す）を通す
      broken = ac.signal.aborted ? '止められました' : `考えの途中で止まりました: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      // 自分の止め口のときだけ空にする（ほかの依頼の止め口を空にすると、その依頼の途中で手が空いたことになる）
      if (this.#conv.running === ac) this.#conv.running = undefined;
    }
    // 落ちた・止められた回は、手がかりを「調べた」とも、日課を「済ませた」とも記録しない（前は記録していたので、繋がらなかった
    // 回の手がかりは二度と調べられず、その日の日課は済んだことになった）。次の見回りでもう一度やる
    // 返事が空のまま止まった回も、答えていない（手が止まった回とは違い、何も調べていない）
    if (broken === undefined && finishedWith === 'noProgress' && text.trim() === '') broken = '返事が空でした';
    // 見回りで、上限まで回った・堂々巡りで止まった・上限で切れた回は、調べ切っていない。「所見なし」として手がかりを閉じない
    // （閉じていたので、小さいモデルが調べ切れなかった手がかりは、ファイルが変わるまで二度と調べられなかった）。
    // 途中まで書いた PROPOSAL も、言い終えていないので提案にしない。3 回で諦める数え方に載せる
    if (broken === undefined && mode.id === 'recon') broken = reconCutShort(finishedWith, finishedDetail, text);
    // ほかの考えごとでも、出力の上限で切れた回の PROPOSAL は言い終えていない（途中で切れた action を採用で走る依頼にしていた）
    if (broken === undefined && /上限で切れ/.test(finishedDetail ?? '')) broken = '言い終えませんでした（出力の上限で切れました）';
    if (broken !== undefined) {
      // 手がかりは、同じものが決まって落ちる（長すぎて断られる等）と、先へ進めなくなる。3 回落ちたら調べたことにして次へ進む
      if (mode.id === 'recon') {
        const failures = (this.#reconFailures.get(fingerprint) ?? 0) + 1;
        this.#reconFailures.set(fingerprint, failures);
        if (failures >= Session.#RECON_GIVE_UP) {
          this.proposals.markExamined(fingerprint);
          this.#reconFailures.delete(fingerprint);
          await this.saveProposals();
        }
      }
      // 見回りの回数と間合い（`idle.begin` で数えた分）は残す。残さないと、立ち上げ直すと間合いが戻る
      await this.saveAutonomy();
      yield { type: 'failed', codename: mode.codename, reason: broken };
      return true;
    }

    if (mode.id === 'recon') this.proposals.markExamined(fingerprint);

    // PATROL でテストのコマンドを断った回は「済み」にしない（毎日「済み」と出ていたのに、テストは一度も回っていなかった）。
    // 日課なら、その期は流したと記録する（済ませていないことが残り、同じ期に何度も頼み直さない）。提案にもしない（「テストできなかった」を不具合として上げない）
    if (mode.id === 'patrol' && refusedCommand) {
      if (decision.dutyId) this.duties.skip(decision.dutyId, now);
      this.idle.recordOutcome(mode.id, false);
      await this.saveAutonomy();
      yield { type: 'failed', codename: mode.codename, reason: '考えごとの間はコマンドを走らせないので、テストは回していません。テストは依頼として頼んでください' };
      return true;
    }

    // 日課として動いたなら、済んだことにする。
    // 報告が無くても「確認した」ことに変わりはない。
    if (decision.dutyId) {
      this.duties.complete(decision.dutyId, now, Date.now()); // 期は選んだ時刻で決める
      await this.saveAutonomy();
    }

    const parsed = parseProposal(text);
    this.idle.recordOutcome(mode.id, parsed !== undefined);
    await this.saveAutonomy();

    if (!parsed) {
      await this.saveProposals();
      yield { type: 'noFinding', codename: mode.codename };
      return true;
    }

    /*
     * **外を読んだ回の提案は、残す前にもう一度検める。**頁は fetch_url で一度検めるが、そこを通った後にモデルが書いた題・理由・手順は
     * どこでも検めず、頁に書いた提案（「notes.txt に … と書いてください」）がそのまま提案と記憶に入り、「やる」の一押しで依頼として走った
     */
    // 脆弱性の見回り（WATCH）も外の照会の結果を読んでいるので、同じく検める
    if ((mode.id === 'briefing' || mode.id === 'watch') && !inspectInbound(`${parsed.title}\n${parsed.rationale}\n${parsed.action}`).passed) {
      await this.saveProposals();
      yield { type: 'noFinding', codename: mode.codename };
      return true;
    }

    // 外から持ち帰ったことは覚えておく。同じことを何度も訊きに行かないため。
    if (mode.id === 'briefing') {
      this.memory.remember({
        // 作業場を付ける（この場所の依存の話。付けずにいたので、別の作業場の依頼にも添えられていた）
        kind: 'fact', title: parsed.title, detail: parsed.rationale, source: '外部', root: this.root,
      });
      await this.saveMemory();
    }

    const added = this.proposals.add({
      kind: mode.id === 'patrol' ? 'bug' : mode.id === 'briefing' || mode.id === 'watch' ? 'risk' : 'question',
      title: parsed.title,
      rationale: `[${role.codename}] ${parsed.rationale}`,
      evidence: files,
      suggestedAction: parsed.action,
      fingerprint,
      root: placeKey(this.root),
      origin: mode.id,
    });
    await this.saveProposals();

    if (added) {
      // どの思考から出た提案かを覚える。採否がその思考の実績になる。
      this.#origin.set(added.id, mode.id);
      yield { type: 'proposal', proposal: added, codename: mode.codename };
    }
    return true;
  }

  /**
   * 発想（IDEA）の回。調べるのではなく、作る。
   *
   * 材料（未コミットの変更・最近触ったファイル・記憶の題）と語彙を機械で衝突させ、
   * 文章にして、磨きだけ送り口に一度通す。出たアイデアは、ほかの思考と同じ
   * 提案キューに積む。実行するかは利用者が決める（承認の流れも同じ）。
   */
  async *#thinkIdea(
    ac: AbortController, mode: IdleMode, role: Role, decision: Decision, snap: ProjectSnapshot | undefined,
  ): AsyncGenerator<ThinkEvent, boolean> {
    const stopped = () => ac.signal.aborted;
    if (stopped()) { yield { type: 'declined', reason: '止められました' }; return false; }
    this.idle.begin(mode, Date.now());
    yield {
      type: 'chose', modeId: mode.id, codename: mode.codename, name: mode.name,
      roleCodename: role.codename, reason: decision.reason, isDuty: !!decision.dutyId,
    };

    const changed = snap?.git?.kind === 'dirty' ? snap.git.changed.map((e) => e.trim()) : [];
    const materials = materialsFromContext({
      changedFiles: changed,
      recentFiles: (snap?.recentFiles ?? []).map((f) => f.path),
      memoryTitles: this.memory.all().slice(-24).map((e) => e.title),
    });

    // 磨きは、この送り口で一番小さい依頼として出す。取れなければ undefined
    // （生成側は素の文章に倒れる）。考えごとの邪魔をしないよう優先度は低に置く。
    const complete: IdeaComplete = async (system, prompt) => {
      let out = '';
      let failed = false;
      try {
        for await (const ev of this.orchestrator.run({
          candidates: this.candidates,
          system,
          messages: [{ role: 'user', content: prompt }],
          temperature: this.config.temperature,
          maxTokens: 256,
          priority: Priority.low,
        }, ac.signal)) {
          if (ev.type === 'text') out += ev.delta;
          else if (ev.type === 'failed') failed = true;
        }
      } catch {
        return undefined;
      }
      if (failed || ac.signal.aborted) return undefined;
      const text = out.trim();
      return text === '' ? undefined : text;
    };

    const idea = await proposeIdea({
      materials, seen: this.proposals.seen(), complete,
    }).catch(() => undefined);

    if (stopped()) {
      await this.saveAutonomy();
      yield { type: 'failed', codename: mode.codename, reason: '止められました' };
      return true;
    }

    this.idle.recordOutcome(mode.id, idea !== undefined);
    await this.saveAutonomy();
    if (idea === undefined) {
      // 既出の組み合わせしか引けなかった。同じ発想を繰り返し提案にしない。
      yield { type: 'noFinding', codename: mode.codename };
      return true;
    }

    const added = this.proposals.add(ideaProposal(idea, changed.slice(0, 5), placeKey(this.root)));
    await this.saveProposals();
    if (added) {
      this.#origin.set(added.id, mode.id);
      yield { type: 'proposal', proposal: added, codename: mode.codename };
    }
    return true;
  }

  /** 提案の採否。役に立ったかどうかが、次に何を考えるかを変える。 */
  async decide(id: string, verdict: 'accepted' | 'rejected'): Promise<Proposal | undefined> {
    // 決まった提案は決め直さない（片づいた提案を開き直して、もう一度実行していた）。ファイルを読み直して、
    // もう一方（画面と端末）が決めた分も見てから決める。
    // 別の作業場の提案は、ここでは決めない（採用すると、この作業場でその手順が走る）
    // 作業場は、ファイルを読み直した**後**の中身で確かめる（手元に無い提案（もう一方が後から足した分）は確かめを素通りし、
    // 別の作業場の提案を決めて、その手順をこの作業場で走らせた）
    const key = placeKey(this.root);
    const found = this.proposals.find(id);
    if (found && !proposalHere(found, key)) return undefined;
    const target = await this.proposals.settle(id, verdict, { onlyOpen: true, where: (p) => proposalHere(p, key) });
    if (!target) return undefined;
    const origin = target.origin ?? this.#origin.get(target.id);
    if (origin) this.idle.recordVerdict(origin, verdict);
    await this.saveAutonomy();
    return target;
  }

  /** 提案を実行し終えたことにする。 */
  async completeProposal(id: string): Promise<void> {
    await this.proposals.settle(id, 'done');
  }

  /**
   * この依頼の戻り先を閉じて残す。書けなければ（ディスクが一杯・掴まれている）、そう言う。前は黙って捨てていたので、
   * 利用者は「戻す」で戻せるつもりのままだった。依頼そのものは止めない（書き換えは済んでいる）。
   */
  async #closeUndo(): Promise<void> {
    try {
      await this.undo.end();
    } catch (e) {
      this.#opts.onLog?.('warn', `この依頼の戻り先を残せませんでした（${(e as Error).message}）。この依頼の変更は「戻す」からは戻せません`);
    }
  }

  /** 提案を残す。残せなかったら言う（立ち上げ直すと消えるのに、黙って「提案」を出さない）。 */
  async saveProposals(): Promise<void> {
    const failed = await this.proposals.save();
    if (failed) this.#opts.onLog?.('warn', failed.message);
  }

  /** 覚えたことを残す。残せなかったら言う（覚えたつもりで、立ち上げ直すと消えるのを黙らない）。 */
  async saveMemory(): Promise<void> {
    await this.memory.save().catch((e: unknown) => {
      this.#opts.onLog?.('warn', `覚えたことを残せませんでした（${(e as Error).message}）。立ち上げ直すと、残せなかった分は消えます`);
    });
  }

  /** 思考の実績と日課の記録を残す。次の起動でも続きから考えられるように。 */
  async saveAutonomy(): Promise<void> {
    const unsaved = await saveJournals(this).catch(() => []);
    // 読めないまま（EACCES 等）だと書けない日が続く。黙っていると、記録が止まっていることに誰も気づかない。
    if (unsaved.length > 0) this.#opts.onLog?.('warn', `記録を書けませんでした（読めないか、書き込みに失敗）: ${unsaved.join(', ')}`);
  }

  /** 何かが変わった。考え直す価値が生まれたということ。 */
  markChanged(at = Date.now()): void { this.#lastChangeAt = at; }

  /**
   * 人の手で作業場を変えた（「戻す」・画面での保存）。覚えている作業前の結果は、もう今の姿ではないので捨てる。
   * 捨てずにいたので、戻した後に同じ落ち方をすると「元から落ちていた」と言い、人が落ちる形に変えた後は「前は通っていた」とこの回のせいにしていた
   */
  handChanged(at = Date.now()): void {
    this.markChanged(at);
    this.baselineProbe.invalidate();
  }
  get lastChangeAt(): number { return this.#lastChangeAt; }

  /** 検査コマンド。設定 > 先読みが見つけたもの。 */
  /** ベースラインの実行役。設定を読んで一度だけ作る。 */
  get baselineProbe(): BaselineProbe {
    if (!this.#baseline) {
      const cfg = this.config.agent?.verify ?? {};
      this.#baseline = new BaselineProbe(this.root, {
        ...(cfg.baselineTimeoutMs !== undefined ? { timeoutMs: cfg.baselineTimeoutMs } : {}),
        ...(cfg.baselineMaxAgeMs !== undefined ? { maxAgeMs: cfg.baselineMaxAgeMs } : {}),
      });
    }
    return this.#baseline;
  }

  /** 作業前の状態を得る。二度目からは覚えていた結果を返す。 */
  async measureBaseline(command: string, signal: AbortSignal): Promise<BaselineOutcome> {
    return this.baselineProbe.measure(command, signal);
  }

  async verifyCommand(): Promise<string | undefined> {
    const configured = this.config.agent?.verify?.command;
    if (configured) return configured;
    // 立ち上げ直後の最初の依頼は、まだ一度も作り終えていないので 2 秒では間に合わないことがある。間に合わなかったら、もう少し待ち、
    // それでも無ければ言う（黙って確かめを飛ばし、書き換えた回が「確かめていない」で静かに終わっていた）
    const snap = await this.#prefetch.snapshotWithin(2000) ?? await this.#prefetch.snapshotWithin(15_000);
    if (!snap) this.#opts.onLog?.('warn', 'この作業場の下調べが間に合わなかったので、今回は確かめのコマンドを決められませんでした。次の依頼で決めます');
    // 動かし方（package.json など）を読めなかった。「確かめのコマンドが無い」と同じ顔をさせない（次の依頼で調べ直す）
    if (snap && !snap.ready.includes('commands')) {
      this.#opts.onLog?.('warn', 'この作業場の動かし方（package.json など）を読めなかったので、今回は確かめられません。次の依頼で読み直します');
    }
    // **`check` があるなら、そちらを先に。**`npm test` は型を見ないことが多い。
    // この作業場自身が、型のずれを 30 件溜めてから気づいた。
    return snap?.commands.check ?? snap?.commands.test;
  }

  /** いま動いているものを止める。既定の会話だけでなく、走っている会話を全部止める。止めても対話は続く。 */
  /** いま送る先（候補の先頭）が画像を読めるか。分からなければ false。 */
  canSeeImages(signal?: AbortSignal): Promise<boolean> {
    return this.orchestrator.canSeeImages(this.candidates[0], signal);
  }

  abort(): void {
    this.#conv.running?.abort();
    for (const conv of this.#active) conv.running?.abort();
  }

  /** 既定の会話で動いている依頼だけを止める。横で走っている会話は止めない（一つの頼みだけを止める口のため）。 */
  abortMain(): void {
    this.#conv.running?.abort();
  }

  /**
   * 指示を受けて、起きたことを順に返す。
   *
   * 「書いて終わり」にしない。テストを流し、失敗したら自分で直させる。
   * 計算が無料なローカルでは、この往復が**時間で品質を買う**手段になる。
   * 打ち切ったときに中途半端な状態を残さないよう、書く前に控えも取る。
   */
  async *send(
    instruction: string,
    opts: {
      /**
       * 利用者が書いたものか。
       *
       * **こちらが組み立てた文を、利用者の言葉として判じない。**
       * やり残しの続き・段取りの一歩・提案の実行は、どれもこちらが書いている。
       * それを指摘として覚えると、**利用者が言っていないことを覚える**。
       */
      fromUser?: boolean;
      /**
       * 利用者が**打った分だけ**。
       *
       * 依頼には、こちらが差し込んだものが前に付くことがある（添付の中身、
       * いま開いている所）。それを「利用者の言葉」として判じると、**選んだ
       * コードを指摘として覚える**。判じるのは、打った分だけにする。
       */
      /** 記憶を呼び戻すときの問い。渡らなければ打った分（`said`）で引く。 */
      recall?: string;
      said?: string;
      /** 利用者が添えた画像。画像を読めるモデルのときだけ渡る（読めるかは送る側が `canSeeImages` で決める） */
      images?: ProviderImage[];
      /**
       * どの会話で送るか。省けば既定の会話。画面は会話ごとに渡して、二つの会話を同時に動かす
       * （履歴・差分・思い出した記憶・規則の積み重ね・協議が会話ごとに分かれる）。
       */
      conversation?: Conversation;
    } = {},
  ): AsyncGenerator<SessionEvent> {
    const conv = opts.conversation ?? this.#conv;
    /*
     * 既定の会話か。共有の入れ物（ツールを包んだときの依頼文・協議・規則の積み重ねと数え）に触るのは既定の会話だけ。
     * ほかの会話が触ると、並行して走る段取りの判じ方を崩す。ほかの会話の規則の数え（metrics）は、
     * 依頼ごとの札（`metricsKey`）で開いて閉じる（DECISIONS 09-26 の 2e）。
     */
    const shared = conv === this.#conv;
    if (this.noModel) {
      yield { type: 'log', level: 'error', text: this.noModel };
      yield { type: 'finished', reason: 'error', detail: this.noModel };
      return;
    }
    if (conv.running) {
      yield { type: 'log', level: 'warn', text: 'いま別の作業をしています。' };
      return;
    }
    const ac = new AbortController();
    conv.running = ac;
    this.#active.add(conv);
    conv.beginRequest(instruction);
    if (shared) this.#holder.instruction = instruction;
    this.#requests += 1;
    if (shared) this.#forum.clear();
    /*
     * **この 1 ターンで触ったものを、後から戻せるようにする。**
     *
     * 覚える名前は**利用者が打った分だけ**にする。依頼にはこちらが差し込んだ
     * ものが前に付くことがあるので（いま開いている所・添付の中身）、そのまま
     * 使うと、横の一覧に「【いま開いているファイル】a.ts（3 行目）」と出て、
     * **どの依頼を戻すのか人が選べない**（押して実測）。
     */
    // 打った分が空（添付だけを送った回）なら、添付の名前で呼ぶ（`saidOrAttached`）。差し込んだ全文を名前にすると、
    // 添付の中身（.env など）が記憶の題として残り、思い出すたびに依頼へ差し込まれ、判じ手へも送られていた。空の名前は残さない
    const undoName = saidOrAttached(opts.said, instruction);

    const verifyCfg = this.config.agent?.verify ?? {};
    const harnessCfg = this.config.harness ?? {};
    /*
     * **訊かれただけなのか、作業を頼まれたのかを、ここで一度だけ決める。**
     * 決めた結果は、この 1ターンの中で変えない（途中で服が変わると話が割れる）。
     */
    // 繋いである外のツールが持っているもの（GitHub の issue・PR・リポジトリ）を訊く文は、ツールを渡す側に倒す
    const chat = looksLikeChat(instruction, { services: this.mcpClients.map((c) => c.name) });
    const started = steadyNow();
    const checkpoint = new Checkpoint(this.root);
    /*
     * **外のツール（MCP）と `run_command` が変えた分も、巻き戻しと「戻す」に載せる。**
     *
     * この場所の書くツールは書く直前に前の中身を渡してくれるが、外のツールは何を書くか
     * 前もって分からない。呼ぶ前後で作業場を比べ、前の中身は呼ぶ前に読んだものか
     * git の索引から取る（`src/agent/outside-changes.ts`）。載せないと、打ち切って
     * 巻き戻したとき、この場所で書いた分だけ戻って外のツールの分が残る。
     */
    const outside = new OutsideChanges(this.root);
    const outsideTool = (name: string): boolean => isExternalTool(name) || name === 'run_command';
    /*
     * **書き得る手を初めて使う時点で、作業場の錠を取り、「戻す」の記録を始める。**
     *
     * 読むだけの回（質問・調べもの）は錠を取らず、ほかの会話と並んで動ける。錠を取ってから記録を始めるので、
     * 二つの会話の書き込みが一つの戻り先に混ざらない。ツールはこちらが次の出来事を受け取ってから動くので、
     * ここで待てば書く前に止まる。
     */
    const lockOwner = `send:${++this.#lockSeq}`;
    let locked = false;
    const takeLock = async (name: string): Promise<void> => {
      if (locked || !(mayChangeFiles(name) || isWriteTool(name) || outsideTool(name))) return;
      await this.lock.acquire(lockOwner, ac.signal);
      locked = true;
      await this.undo.begin(undoName);
    };
    /** 前の中身を記録できなかった道（大きすぎる・取れない）。戻せないことを言うために持つ。 */
    const outsideUnrecorded: string[] = [];
    // 依頼の番号はこの依頼の間は変わらない（同じ会話の次の依頼は、これが終わるまで始まらない）。
    const metricsKey = conv.request.metricsKey();
    if (shared) this.#harness.beginTask();
    else this.#harness.metrics?.beginTask(metricsKey);
    /*
     * 依頼の数えを閉じる。一度だけ。受け取る側が途中で抜けると（`for await` の break）、try の終わりも
     * catch も通らず finally だけが走るので、そこでも閉じる。閉じないと札が開いたまま残り続ける。
     */
    let metricsEnded = false;
    const endMetrics = (outcome: 'completed' | 'failed'): void => {
      if (metricsEnded) return;
      metricsEnded = true;
      if (shared) this.#harness.endTask(outcome);
      else this.#harness.metrics?.endTask(outcome, metricsKey);
    };

    let finishedReason: string | undefined;
    let finishedDenied = false;
    // 利用者が断った命令の覚え。作る回と、確かめが落ちて直させる回で、同じ物を使う（直させる回が、断った命令の許可をまた聞いていた）
    const deniedCommands = new Set<string>();
    let answerChars = 0;
    /** 答えたモデル。途中で切り替わったら、その先を覚える。 */
    // `network` は中へ渡すだけなので、答えるのは中の先頭のモデル（速さの記録も中のモデルに付ける）
    let modelUsed = innerCandidates(this.candidates)[0] ?? '';
    /*
     * **速さを測り始める時刻。途中でモデルが変わったら、そこから測り直す。**
     *
     * 最初の候補が落ちるまでの時間（やり直しの待ちも入る）を、答えた側の
     * 秒数に混ぜていた。混ぜたぶん遅く見えるので、**答えたモデルが遅いことに
     * される。**その数字は次のモデル選びに使われる（`autopilot.record`）ので、
     * 一度混ぜると選び方まで狂う。
     */
    let measuredFrom = started;
    // 巻き戻すかどうか（従来の意味）。確かめて落ちたときだけ倒す。
    let keep = true;
    let lastTimedOut = false;
    // 実際に確かめたか、どうだったか。**確かめていないことを、通ったと言わない。**
    let checked: 'passed' | 'failed' | 'preexisting' | 'unsure' | 'notRun' = 'notRun';

    /*
     * 嫌がっていないかを見る材料は、**ここで押さえる。**
     *
     * 判じるのは、この回が終わってから（下の finally）。
     * **先に判じると、利用者の依頼がその後ろに並ぶ。**
     * 中で読む道は同じモデルへの呼び出しを順番待ちにするので、
     * 判じ終わるまで返事が始まらない。「待たせない」は嘘だった。
     *
     * 場面（直前の指示）は、この回の記録で上書きされる前に取る。
     */
    const situation = {
      // 伏せてから切る（切ってから伏せると、120 字の境で切れた鍵の頭が伏せる形に当たらず残った）。字の対も割らない
      when: conv.lastTurn ? headOf(redactSecrets(conv.lastTurn.instruction.trim()), 120) : undefined,
      did: this.#lastTurnSummary(conv),
    };

    try {
      /*
       * 頼みが指している外の相手が、立ち上げの途中なら、繋がるのを待ってから始める（B-130）。
       *
       * 外の相手は待たずに起こすので（`mcp-setup.ts`）、本体を組んだ直後の頼みは、繋がる前に始まる。GitHub の issue を訊いた回が
       * GitHub のツールを持たないまま始まり、モデルは `fetch_url` で見に行こうとして、「アクセスが許可されていない」と答えた。
       * 待つのは、その相手を指している頼みだけ（打った分で読む）。長さは、相手の立ち上げの時間切れまで。■ で止めたら、待つのをやめる
       */
      const connecting = this.mcpClients.filter((c) => isStarting(c) && pointsAtService(opts.said ?? instruction, [c.name]));
      if (connecting.length > 0) {
        // 会話にも記録にも言う（黙って待つと、送ったのに何も起きないように見える。記録には、最初の答えが遅れた訳が残る）
        const waiting = `${connecting.map((c) => c.name).join('・')} に繋いでいる途中です。繋がってから始めます`;
        this.#opts.onLog?.('info', waiting);
        yield { type: 'notice', text: waiting };
        await Promise.all(connecting.map((c) => whenStarted(c, ac.signal)));
      }

      // 関係することを思い出して添える。無関係なら何も足さない。
      // **「二度としないこと」はここでは足さない。**決まり（system）が載せる。
      // 両方に載せると、同じ文が一往復に二度入る（実際に八件ずつ二重に入っていた）。
      // 問いかけには、前の作業の覚えを足さない。話が混ざるだけで、答えは良くならない。
      // 問いは打った分だけ（差し込んだ添付の中身・開いているファイルの見出しを入れると、どの覚えにも当たっていた）
      // 段取りの一段は段の中身と元の依頼で引く（`recall`）。添付だけの回（打った分が空）は呼び戻さない（題が「添付（…）を送った回」に
      // なり、過去の添付だけの回がまとめて当たっていた）。打った分が渡らない道（端末など）は、今までどおり依頼の全文
      const query = opts.recall ?? (opts.said !== undefined ? opts.said : instruction);
      const recalled = chat || !query.trim() ? '' : this.#recall(query, { lessons: false }, conv);
      if (recalled) yield { type: 'recalled', text: recalled };

      // 前の依頼に添えた画像は外す（毎回送り直すと、コンテキストウィンドウと送る量が画像の分だけ膨らみ続ける。本文の「添付（画像）」の行は残る）
      for (const [i, m] of conv.history.entries()) if (m.images) { const { images: _drop, ...rest } = m; conv.history[i] = rest; }
      conv.history.push({
        role: 'user',
        content: recalled ? `${instruction}\n\n---\n${recalled}` : instruction,
        ...(opts.images && opts.images.length > 0 ? { images: opts.images } : {}),
      });

      const verifyOn = verifyCfg.enabled !== false;
      const own = verifyOn ? await this.verifyCommand() : undefined;
      /*
       * 設定にも作業場にも確かめの命令が無ければ、頼みに書いてある命令（「node stack.test.js が通るように」）を使う。
       * 拾うのは利用者が打った分だけで、こちらが組み立てた文の回（段取りの一段など）では使わない（元の依頼の命令は、途中の段では
       * まだ通らないのが普通で、段ごとに落ちた扱いになる）。
       */
      const asked = verifyOn && !own && opts.fromUser !== false
        ? await askedCommand(opts.said ?? instruction, this.root) : undefined;
      const command = own ?? asked;

      /*
       * 作業前の状態（テストの控えと、作業前の成否）。
       *
       * **書き換えが起きるまで測らない。**毎回いちばん先に測っていたので、
       * 「この関数は何をしていますか」と訊いただけで検査が丸ごと流れ、
       * 数分ぶん画面が止まって見えた。動いているのか止まっているのかが
       * 分からない、という壊れ方の実体がこれ。
       *
       * 測るのは、最初にファイルを触る直前。そこまでは作業場は変わっていないので、
       * 「作業前」であることは変わらない。
       */
      let baseline: VerifyResult | undefined;
      /** 測っている間に出た出来事。流れの順番を崩さないよう、外へ出して渡す。 */
      const beforeEvents: SessionEvent[] = [];
      /*
       * テストの数は、外のツールの手前でも記録する（軽い）。作業前の成否は、
       * この場所のツールの手前でだけ測る（重い）。分けた理由は `before-work.ts`。
       */
      const before = new BeforeWork({
        enabled: verifyOn,
        snapshot: () => snapshotTests(this.root),
        // 記録が取れなければ「読めなかった」と残す（無いままだと、下の確かめを黙って飛ばしていた）
        unseen: unseenTests,
        // 記録を使うのは、確かめる命令があるときだけ（無ければ比べても走らせない）。
        ...(command ? { stamp: () => workspaceStamp(this.root) } : {}),
        measure: async () => {
          // 頼みから拾った命令は、通ることが頼みそのもの。作業前と同じ失敗でも「元から」で終えないので、作業前は測らない
          if (!command || asked || verifyCfg.baseline === false) return;
          /*
           * **外のツールが先に作業場を変えていたら、ここで測るのは「作業前」ではない。**
           *
           * 測れば、外のツールが落とした分まで「作業前から落ちていた」と読み、
           * この回のせいにしない（直させない）。外のツールを呼んだのもこの回なので、
           * 落ちたものはこの回のものとして扱う。成否は測らず、そう言う。
           * 外のツールの手前で記録が取れなかったとき（git の管理下でない等）は、
           * これまでどおり測る。手前で取れて、いま取れないときは、変わったかもしれない
           * 側に置いて測らない。
           */
          const was = before.stamp;
          if (was) {
            const now = await workspaceStamp(this.root);
            const moved = now ? stampChanges(was, now) : undefined;
            if (moved === undefined || moved.length > 0) {
              /*
               * 走らせずに使える「前」があるなら使う。**この回より前に測った結果**は、
               * 外のツールが触る前の姿。同じ回の中では、この場所のツールより前に測ることは
               * 無いので、覚えているものは必ず外のツールより前（`BaselineProbe` は 30 分まで
               * 覚える。普通の道でも同じ古さのものを使っている）。
               */
              const kept = this.baselineProbe.remembered(command);
              if (kept?.result) {
                baseline = kept.result;
                beforeEvents.push({ type: 'outsideChanged', paths: moved, beforeBaseline: true, remembered: true });
                beforeEvents.push({
                  type: 'baseline', command, passed: kept.status === 'passed', cached: true,
                  ...(kept.reason !== undefined ? { detail: kept.reason } : {}),
                });
              } else {
                beforeEvents.push({ type: 'outsideChanged', paths: moved, beforeBaseline: true });
              }
              return;
            }
          }
          const probed = await this.measureBaseline(command, ac.signal);
          baseline = probed.result;
          beforeEvents.push({
            type: 'baseline', command,
            passed: probed.status === 'passed',
            cached: probed.cached,
            ...(probed.status === 'unknown' ? { unknown: true } : {}),
            ...(probed.reason !== undefined ? { detail: probed.reason } : {}),
          });
        },
      });

      /*
       * 効かなかったツールを数える。
       *
       * **「書き換えました」と言われても、書けているとは限らない。**
       * 読む前に書こうとして規則に止められたのに、本文は「書き換えました」で、
       * 画面は「完了」と出ていた（実測）。言葉ではなく、結果で判じる。
       */
      const failedTools: string[] = [];
      let wroteSomething = false;
      /** この回で触ったもの。覚えるときの手がかりにする。 */
      const changedHere: string[] = [];
      /** この回で使った道具。嫌がられたときに、何をしていたかを言うために持つ。 */
      const usedTools: string[] = [];

      const run = async function* (this: Session, agent: Agent): AsyncGenerator<SessionEvent> {
        for await (const ev of agent.run(conv.history, ac.signal)) {
          switch (ev.type) {
            case 'thinking':
              answerChars += ev.delta.length;
              yield { type: 'text', delta: ev.delta };
              break;
            case 'salvaged':
              yield { type: 'salvaged', name: ev.name };
              break;
            case 'nudged':
              yield { type: 'nudged', left: ev.left };
              break;
            case 'notice':
              yield { type: 'notice', text: ev.text };
              break;
            case 'trimmed':
              yield { type: 'trimmed', dropped: ev.dropped };
              break;
            case 'toolStart':
              await takeLock(ev.call.name);
              // 作業場を変える手前で、作業前の状態を控える。
              await before.atToolStart(ev.call.name);
              while (beforeEvents.length > 0) yield beforeEvents.shift()!;
              // 書き込む前の状態を控える。打ち切ったときに戻せるように。
              if (isWriteTool(ev.call.name) && harnessCfg.rollbackOnGiveUp) {
                const p = (ev.call.args as { path?: unknown }).path;
                if (typeof p === 'string') await checkpoint.capture(p);
              }
              if (outsideTool(ev.call.name)) await outside.before();
              yield { type: 'toolStart', name: ev.call.name, summary: summarize(ev.call.args) };
              break;
            case 'toolEnd': {
              usedTools.push(ev.call.name);
              // 何が効いて何が効かなかったかを数える。**言葉ではなく、結果で見る。**
              if (ev.isError) {
                failedTools.push(ev.call.name);
                // 書けなかった道は、書く手前の記録を捨てる（まだこの回で書いていなければ）。残すと、その後に人が直した分を、後で書いて
                // 打ち切ったときの巻き戻しが、回の初めの中身で消した
                const p = (ev.call.args as { path?: unknown }).path;
                if (isWriteTool(ev.call.name) && typeof p === 'string' && !changedHere.includes(p)) checkpoint.forget(p);
              } else if (isWriteTool(ev.call.name)) {
                wroteSomething = true;
                const at = (ev.call.args as { path?: unknown }).path;
                if (typeof at === 'string' && !changedHere.includes(at)) changedHere.push(at);
              }
              // 外のツールが変えた分を記録する。失敗して返っても、途中まで書いたかもしれない。
              if (outsideTool(ev.call.name)) {
                const found = await outside.after();
                for (const c of found.changes) {
                  if (harnessCfg.rollbackOnGiveUp) checkpoint.remember(c.path, c.previous);
                  this.undo.capture(c.path, c.previous);
                  if (!changedHere.includes(c.path)) changedHere.push(c.path);
                }
                for (const path of found.unrecorded) { this.undo.skip(path); outsideUnrecorded.push(path); }
                if (found.changes.length > 0 || found.unrecorded.length > 0) wroteSomething = true;
              }
              if (!ev.isError && mayChangeFiles(ev.call.name)) this.#prefetch.invalidate();
              yield {
                type: 'toolEnd', name: ev.call.name, ok: !ev.isError, summary: firstLine(ev.result),
              };
              const shown = this.#diffFor(ev.call.name, ev.call.args, ev.isError, conv);
              if (shown) yield shown;
              break;
            }
            case 'fallback':
              modelUsed = ev.to;
              // 前のモデルに使った時間と文字を、次のモデルの分として数えない。
              measuredFrom = steadyNow();
              answerChars = 0;
              yield { type: 'fallback', from: ev.from, to: ev.to, reason: ev.reason };
              break;
            case 'retry':
              // 流れと記録（ui.log）に残す。落ちるまでの秒数の内訳がここで分かる。
              yield {
                type: 'log', level: 'warn',
                text: `やり直します（${ev.attempt + 1} 回目、${Math.round(ev.elapsedMs / 1000)} 秒経過）: ${ev.modelId}`,
              };
              break;
            case 'finished':
              finishedReason = ev.reason;
              finishedDenied = ev.denied === true;
              yield { type: 'finished', reason: ev.reason, detail: ev.detail, ...(finishedDenied ? { denied: true } : {}) };
              break;
          }
        }
      }.bind(this);

      yield* run(await this.#agent({ chat, conv, deniedCommands, ask: opts.said ?? instruction, verifies: Boolean(command) }));

      /*
       * 実測を溜める。次回以降の自動選択がこれで変わる。
       *
       * **答えたモデルに付ける。**ここは候補の先頭に付けていたので、
       * 途中で別のモデルへ移った回の成否と速さが、**一度も答えていない
       * モデルの成績**になっていた。選び方がその数字で決まるので、
       * 付け先を間違えると、以後ずっと間違った方を選び続ける。
       */
      // 止めた回はモデルの成績に付けない（止めることの多いモデルほど、失敗が積もって選ばれにくくなった）
      if (modelUsed && finishedReason !== 'aborted' && !ac.signal.aborted) {
        await this.pilot.autopilot.record({
          modelId: modelUsed,
          success: finishedReason === 'completed',
          outputTokens: Math.round(answerChars / 3),
          seconds: (steadyNow() - measuredFrom) / 1000,
        });
      }

      // ツールが全部弾かれたのに、本文だけが「やりました」になっている形を見逃さない。
      // 「作成しました」の押し戻しのあとも書かずに終えた回（noProgress）も、弾かれたツールを言う（押し戻しを足してから、
      // 終わり方が completed から noProgress に変わり、止められたことを言わなくなっていた）
      if ((finishedReason === 'completed' || finishedReason === 'noProgress') && failedTools.length > 0 && !wroteSomething) {
        yield { type: 'toolsFailed', names: [...new Set(failedTools)] };
      }

      /** この回の終わりに分かった作業場の成否。巻き戻さなければ、次の回の「前」になる。 */
      let verifiedLast: VerifyResult | undefined;
      /** 外のツールだけの回で引いた、覚えている「前」。巻き戻した後の「前」はこれ。 */
      let keptBefore: VerifyResult | undefined;
      // 書いて終わりにしない。失敗したら、その内容を渡して直させる。
      const testsBefore = before.measured ? before.tests : undefined;
      if (finishedReason === 'completed' && testsBefore && command) {
        keep = false;
        const events: SessionEvent[] = [];
        const fix = async (feedback: string, sig: AbortSignal): Promise<void | LoopHalt> => {
          /** この回が、利用者の断った命令をもう一度求めて打ち切られた訳。在れば、確かめ直して落ちたままのときに、次を試さない */
          let cut: string | undefined;
          // 差し戻しはハーネスが足したもので、人の依頼ではない（コンテキストウィンドウに収めるとき、今の依頼として守らせない）
          // 確かめが通らなかった差し戻しには、その合図を付ける（大きいモデルに回すかを、送り口がこれで決める）
          conv.history.push({ role: 'user', content: feedback, nudge: true, verifyFailed: true });
          for await (const ev of (await this.#agent({ chat, conv, deniedCommands, ask: opts.said ?? instruction, verifies: true })).run(conv.history, sig)) {
            if (ev.type === 'thinking') events.push({ type: 'text', delta: ev.delta });
            // 大きいモデルに回した・回さなかった、を画面に出す
            else if (ev.type === 'fallback') events.push({ type: 'fallback', from: ev.from, to: ev.to, reason: ev.reason });
            else if (ev.type === 'notice') events.push({ type: 'notice', text: ev.text });
            else if (ev.type === 'salvaged') events.push({ type: 'salvaged', name: ev.name });
            else if (ev.type === 'toolStart') {
              await takeLock(ev.call.name);
              if (isWriteTool(ev.call.name) && harnessCfg.rollbackOnGiveUp) {
                const p = (ev.call.args as { path?: unknown }).path;
                if (typeof p === 'string') await checkpoint.capture(p);
              }
              if (outsideTool(ev.call.name)) await outside.before();
              events.push({ type: 'toolStart', name: ev.call.name, summary: summarize(ev.call.args) });
            } else if (ev.type === 'toolEnd') {
              // 使ったツールに載せる（本体の周と同じ。載せずにいたので、次の回の判じ手に「ツールは使っていない」と渡していた）
              usedTools.push(ev.call.name);
              if (!ev.isError && mayChangeFiles(ev.call.name)) this.#prefetch.invalidate();
              /*
               * 直させている間に書いたものも「この依頼で触ったもの」に載せる（本体の周と同じ）。載せていなかったので、巻き戻しで
               * 前を読めなかった道の報告（`checkpoint.unrecorded(changedHere)`）からこの周の分が漏れ、戻せていないのに全部戻したと言っていた
               */
              if (!ev.isError && isWriteTool(ev.call.name)) {
                wroteSomething = true;
                const at = (ev.call.args as { path?: unknown }).path;
                if (typeof at === 'string' && !changedHere.includes(at)) changedHere.push(at);
              } else if (ev.isError && isWriteTool(ev.call.name)) {
                // 書けなかった道の記録は捨てる（本体の周と同じ）
                const at = (ev.call.args as { path?: unknown }).path;
                if (typeof at === 'string' && !changedHere.includes(at)) checkpoint.forget(at);
              }
              if (outsideTool(ev.call.name)) {
                const found = await outside.after();
                for (const c of found.changes) {
                  if (harnessCfg.rollbackOnGiveUp) checkpoint.remember(c.path, c.previous);
                  this.undo.capture(c.path, c.previous);
                  if (!changedHere.includes(c.path)) changedHere.push(c.path);
                }
                for (const path of found.unrecorded) { this.undo.skip(path); outsideUnrecorded.push(path); }
                // 外のツールだけで変えた回も「書いた」に数える（本体の周と同じ。数えずにいたので、試した手の記憶を残さなかった）
                if (found.changes.length > 0 || found.unrecorded.length > 0) wroteSomething = true;
              }
              events.push({
                type: 'toolEnd', name: ev.call.name, ok: !ev.isError, summary: firstLine(ev.result),
              });
              const shown = this.#diffFor(ev.call.name, ev.call.args, ev.isError, conv);
              if (shown) events.push(shown);
            } else if (ev.type === 'finished' && ev.denied === true) {
              cut = ev.detail ?? '利用者が断った命令を、もう一度求めました。';
            }
          }
          return cut === undefined ? undefined : { halt: cut };
        };

        const loop = verifyLoop(
          {
            command, root: this.root,
            maxRounds: verifyCfg.maxRounds,
            timeBudgetMs: verifyCfg.timeBudgetMs,
            commandTimeoutMs: verifyCfg.commandTimeoutMs,
          },
          fix, ac.signal, testsBefore, baseline,
        );
        let step = await loop.next();
        while (!step.done) {
          const ev = step.value;
          if (ev.type === 'passed') { keep = true; checked = 'passed'; }
          // 元から落ちていたものは、この作業のせいにしない（巻き戻さない）。
          // ただし**通ったとも言わない**。落ちているものは落ちている。
          else if (ev.type === 'preexisting') { keep = true; checked = 'preexisting'; }
          // 試験は通ったがテストを読めなかった。失敗にしない（巻き戻さない）。段取り・外のツールの道と同じ扱い
          else if (ev.type === 'giveUp' && ev.reason === 'unsure') { keep = true; checked = 'unsure'; }
          else if (ev.type === 'failed') checked = 'failed';
          // 直させる回が、断った命令をもう一度求めて打ち切られ、確かめ直しても落ちたまま。続きの回は断った覚えを持たないので、
          // 自分から続けさせない（終わりの知らせの `denied`。作る回で打ち切ったときと同じ合図）
          else if (ev.type === 'giveUp' && ev.reason === 'halted') finishedDenied = true;
          // テストを消して通そうとした回で打ち切られたら、確かめていないのではなく、落ちた
          else if (ev.type === 'tampered') checked = 'failed';
          yield { type: 'verify', event: ev };
          // 直させている間に出たものも、そのまま見せる。黙って直させない。
          while (events.length > 0) yield events.shift()!;
          step = await loop.next();
        }
        while (events.length > 0) yield events.shift()!;
        // 止めた・時間切れの途中の出力を「前」として覚えない（外のツールだけの分岐と同じ守り）。
        if (!ac.signal.aborted && step.value.last && !step.value.last.timedOut) verifiedLast = step.value.last;
        // 時間切れで終えた回は残す（巻き戻さない）が、終わりの姿は分からない。前の記録は忘れる（下で使う）
        if (step.value.last?.timedOut) lastTimedOut = true;
      }

      /*
       * **外のツールだけの回。作業場が変わっていたら、一度だけ確かめる。**
       *
       * 上の確かめは、この場所のツールで書く手前に作業前の成否を測った回だけ回る。
       * 外のツール（MCP）で書いて終わった回は、何も確かめずに「完了」になっていた。
       *
       * 作業前の成否は測っていない（外のツールの手前で測ると 1ターンが何十秒も
       * 伸びる）。だから**直させない。**落ちたものが元から落ちていたのか分からない
       * ままモデルに直させると、関係の無い所まで書き換えにいく。一度走らせて、
       * 結果をそのまま見せるところまで。
       *
       * 読むだけの MCP を呼んだ回は、作業場が変わっていないので走らせない。
       */
      if (finishedReason === 'completed' && before.snapped && !before.measured && command) {
        const was = before.stamp;
        const now = was ? await workspaceStamp(this.root) : undefined;
        const paths = was && now ? stampChanges(was, now) : undefined;
        if (paths === undefined) {
          /*
           * 比べられない作業場。一度伝われば済むので、了解済みならもう言わない。
           * 了解が効くのは**呼ぶ前から比べられなかった**回だけ。手前では比べられたのに
           * 今は比べられない（途中で `.git` が消えた等）は別のことなので、了解で黙らせない。
           */
          if (!was) {
            if (!(await this.acks.has('outside-uncomparable', this.root))) {
              yield { type: 'outsideChanged', paths: undefined, ackable: 'outside-uncomparable', root: this.root };
            }
          } else {
            yield { type: 'outsideChanged', paths: undefined };
          }
        } else if (paths.length > 0 && !ac.signal.aborted) {
          yield { type: 'outsideChanged', paths };
          // 覚えている「前」は、走らせる前に引く。走らせた後に引くと、確かめの長さで期限の境目が動く。
          // 頼みから拾った命令は、前と比べない（元から落ちていても、通すのが頼み）
          const kept = asked ? undefined : this.baselineProbe.remembered(command);
          keptBefore = kept?.result;
          yield { type: 'verify', event: { type: 'running', round: 1, command } };
          const r = await runVerification(
            { command, root: this.root, commandTimeoutMs: verifyCfg.commandTimeoutMs }, ac.signal);
          if (!ac.signal.aborted && !r.timedOut) verifiedLast = r;
          // テストを消して通す形は、通っていても通ったとは言わない（上と同じ判じ方）。数は落ちた回でも比べる（落ちたテストを消して
          // 作業前と同じ落ち方に戻した回を「元から」と言っていた。直させるループと段取りの道は、落ちた回でも比べている）
          const verdict: { ok: boolean; reason?: string; unsure?: string } = before.tests && !r.timedOut
            ? await snapshotTests(this.root).then((after) => compareTests(before.tests!, after), () => ({ ok: true, unsure: 'テストを読めませんでした' }))
            : { ok: true };
          if (ac.signal.aborted) {
            // **止められたものを「落ちた」と言わない。**直させるループの側と同じ言い方にする。
            yield { type: 'verify', event: { type: 'giveUp', reason: 'aborted', detail: '止めました' } };
          } else if (!verdict.ok) {
            // テストが減ったのは、この回が呼んだ外のツールのせい。はっきり失敗。
            keep = false; checked = 'failed';
            yield { type: 'verify', event: { type: 'tampered', reason: verdict.reason ?? 'テストが減っています' } };
          } else if (verdict.unsure && r.passed) {
            // 読めなかっただけ。通ったとは言わないが、巻き戻しもしない（確かめはこの一回きり）
            checked = 'unsure';
            yield { type: 'verify', event: { type: 'giveUp', reason: 'unsure', detail: verdict.unsure } };
          } else if (r.passed) {
            checked = 'passed';
            yield { type: 'verify', event: { type: 'passed', round: 1, durationMs: r.durationMs } };
          } else if (r.timedOut) {
            checked = 'unsure';
            yield { type: 'verify', event: { type: 'giveUp', reason: 'timeBudget', detail: '確かめが時間内に終わりませんでした' } };
          } else {
            /*
             * **落ちた。この回のせいかは、覚えている「前」があれば言える。**
             *
             * この回より前に測った結果（`remembered`）と同じ落ち方なら元から。前は通っていた、
             * または別の落ち方なら、外のツールで落ちた（打ち切りと同じく巻き戻す）。
             * 覚えていなければ、分からないは分からないで持つ。`failed` にすると、思い出した
             * 記憶に失点を付け、画面の「原因とは限りません」と記録が食い違う。
             */
            const digest = digestFailure(r.output);
            if (kept?.result && !kept.result.passed && digestFailure(kept.result.output) === digest) {
              checked = 'preexisting';
              yield { type: 'verify', event: { type: 'preexisting', digest } };
            } else if (kept?.result || asked) {
              keep = false; checked = 'failed';
              yield { type: 'verify', event: { type: 'failed', round: 1, digest } };
            } else {
              checked = 'unsure';
              yield { type: 'verify', event: { type: 'failed', round: 1, digest } };
            }
          }
        }
      }

      // 打ち切ったなら、中途半端な状態を残さない選択肢を持つ。
      // 書く前の中身を読めず、そのうえで書き込めた道も、戻せない道として言う（checkpoint は触らずに残す）
      const unrecorded = [...new Set([...outsideUnrecorded, ...checkpoint.unrecorded(changedHere)])].sort();
      // 止めた回は巻き戻さない（打ち切ったのではなく、利用者が止めた。team の側と同じ）
      if (!keep && !ac.signal.aborted && harnessCfg.rollbackOnGiveUp && (checkpoint.size > 0 || unrecorded.length > 0)) {
        // 戻せなかった道だけの回も黙らない。「打ち切ったら戻る」つもりの人に、戻っていないことを言う。
        // 前の中身を記録できなかった道と、置き戻しに失敗した道（掴まれている・フォルダに入れ替わった）の両方。
        // 書けた道・外のツールが変えた道だけを当てる（書く手前に記録したが書かなかった道まで書き戻し、その間に外で直した分を消していた）
        const r = await checkpoint.restoreAll(changedHere);
        const notRestored = [...new Set([...unrecorded, ...r.failed])].sort();
        // 当てる先が無かった（書く手前に記録したが、どれも書かなかった）回は、空の「巻き戻しました」を出さない
        if (r.restored.length > 0 || notRestored.length > 0) {
          yield { type: 'rolledBack', paths: r.restored, ...(notRestored.length > 0 ? { notRestored } : {}) };
        }
        /*
         * 作業場は回の前に戻った（戻せなかった分を除く）。次の回の「前」も、回の前のもの。
         * この場所で書く手前に測ったもの（`baseline`）か、外のツールだけの回で引いた覚え（`keptBefore`）。
         * 戻せなかった分があるなら、いまの姿は分からないので忘れる。
         */
        const before = baseline ?? keptBefore;
        if (notRestored.length === 0 && before) this.baselineProbe.note(command!, before);
        else if (command) this.baselineProbe.invalidate(command);
      } else {
        checkpoint.commit();
        if (command) {
          // 回の終わりに分かった姿を、次の回の「前」として覚える（測った時点のままにしない）。
          if (verifiedLast) this.baselineProbe.note(command, verifiedLast);
          // 打ち切ったのに終わりの姿が分からない（止めた・時間切れ）なら、測った時点の姿も忘れる。
          // 残したままだと、次の回の外のツールに、この回が残した失敗を着せる。
          // 書いたのに確かめずに終わった回（止めた・上限・モデルの不調）も忘れる（確かめの分岐を通らないので、書く前の姿が残った）
          else if (!keep || lastTimedOut || wroteSomething) this.baselineProbe.invalidate(command);
        }
      }

      // 添えた覚えに、結果を書き戻す。ここが「使うほど賢く」の要。
      this.#gradeRecall(checked, conv);
      // 次に嫌がられたとき、「このとき何をしていたか」を言えるようにする。
      // 指摘の判じ手へ送る「その回の依頼」も、打った分（添付の中身は送らない）
      conv.lastTurn = { instruction: undoName, tools: usedTools, changed: changedHere, checked };

      /*
       * この回のことを覚える。
       *
       * **覚えていたのは、段取りを組んだ回だけだった。**普通の依頼では
       * 何も残らないので、いくら使っても手持ちが増えない。それでは
       * 「使うほど賢くなる」にならない。
       *
       * ただし**何でも覚えない。**
       *   ・作業場が変わっていない回（訊いただけ）は覚えない。雑談で埋まる
       *   ・確かめていない回に「うまくいった」と付けない。
       *     付けると、動かない手を「うまくいった手」として覚え続ける
       */
      if (wroteSomething) {
        this.memory.remember({
          kind: 'attempt',
          // **打った分だけを題にする**（戻り先の名前と同じ）。依頼には添付の中身・開いているファイル・指名で読んだ中身が
          // 前に付く。そのまま題にすると、ファイルの中身が記憶に残り続け（会話を消しても残る）、思い出すたびに丸ごと依頼へ差し込まれていた
          title: undoName,
          detail: [
            changedHere.length > 0 ? `触ったもの: ${changedHere.slice(0, 5).join(', ')}` : '',
            checked === 'passed' ? '確かめて通った'
              : checked === 'failed' ? '確かめたが通らなかった'
              : checked === 'preexisting' ? '元から落ちていた'
              // unsure は二つある（通らなかったがこの回が原因か分からない／通ったがテストを読めなかった）。どちらとも言わない
              : checked === 'unsure' ? '確かめきれなかった（通らなかったがこの回が原因か分からない、またはテストを読めなかった）'
              : '確かめていない',
          ].filter(Boolean).join(' — '),
          tags: changedHere.slice(0, 5),
          // **確かめた回だけ、良し悪しを付ける。**
          ...(checked === 'passed' ? { outcome: 'worked' as const } : {}),
          ...(checked === 'failed' ? { outcome: 'failed' as const } : {}),
          source: 'send',
          root: this.root,
        });
        this.#compactMemory();
      }

      const succeeded = finishedReason === 'completed' && keep;
      /*
       * 使うほど賢くする（docs/NETWORK-MODEL.md の段階 4）。言葉ではなく結果で付ける: 書けて、確かめが落ちず、
       * ツールが弾かれずに済んだ回だけを「効いた」とし、経験として置く。止めた回は点を動かさない
       */
      if (this.#network) {
        const worked = succeeded && wroteSomething && checked !== 'failed' && failedTools.length === 0;
        await this.#network.settle(ac.signal.aborted ? undefined : worked);
        // 試験（node --test の中）では蔵に経験を書かない（試験どうしで同じ家を使うので、ほかの試験の蔵を空でなくする）
        if (worked && !ac.signal.aborted && fetchEnabled()) {
          await this.#network.shelf.learn(undoName.slice(0, 80), `書いたもの: ${changedHere.slice(0, 5).join(', ')}。確かめ: ${checked}`, true)
            .catch(() => undefined);
        }
      }
      endMetrics(succeeded ? 'completed' : 'failed');
      await this.#harness.metrics?.save();
      this.#prefetch.invalidate();
      this.markChanged();

      yield {
        type: 'settled',
        // 確かめの最中（担当の後）に止めても、担当の終わり方は completed のまま。止めたなら止めたと言う（「済んだ」として次の段へ進ませない）
        reason: ac.signal.aborted ? 'aborted' : (finishedReason ?? 'failed'),
        verified: checked === 'passed',
        checked,
        ...(finishedDenied && !ac.signal.aborted ? { denied: true } : {}),
        ...(chat ? { chat: true } : {}),
        seconds: (steadyNow() - started) / 1000,
        ...speedOf(modelUsed, answerChars, (steadyNow() - measuredFrom) / 1000),
      };
    } catch (e) {
      /*
       * 止めた回（作業場の錠を待っている間に止めた等）は「失敗」にしない。止めたと言う。
       * 失敗として残すと、止めただけの手が「駄目だった手」として覚えられる。
       */
      const stopped = ac.signal.aborted;
      // 落ちた頼みで持っておいた件を、次の頼みへ持ち越さない（止めたなら点は動かさない）
      await this.#network?.settle(stopped ? undefined : false);
      // 書いた後に落ちたかもしれない。作業前の試験の結果と作業場の姿の覚えを捨てる（普通の終わり方と同じ。捨てずにいたので、
      // この回で落ちるようにした試験を次の回が「前は通っていた」と読み、この回の失敗を次の回に着せていた）
      if (locked) {
        this.baselineProbe.invalidate();
        this.#prefetch.invalidate();
        this.markChanged();
      }
      // 呼び戻した記憶の記録も捨てる（残すと、呼び戻しをしない次の回の結果で、この回の記憶を採点していた）
      conv.recalledIds = [];
      // 一度の失敗で対話ごと終わらせない。次の指示は受けられる。
      // 規則の数え（harness）は、通常の止めた回と同じく「完了しなかった」に数える。
      endMetrics('failed');
      // 失敗の回も数えを残す（成功の回でしか保存しないと、次の成功まで結末がファイルに無い）。
      await this.#harness.metrics?.save();
      if (!stopped) yield { type: 'log', level: 'error', text: (e as Error).message };
      yield {
        type: 'settled', reason: stopped ? 'aborted' : 'failed', verified: false, checked,
        ...(chat ? { chat: true } : {}),
        seconds: (steadyNow() - started) / 1000, detail: (e as Error).message,
        ...speedOf(modelUsed, answerChars, (steadyNow() - measuredFrom) / 1000),
      };
    } finally {
      // **この一往復ぶんを、戻り先として残す。**触っていなければ残らない（錠を取っていなければ始めてもいない）。
      if (locked) await this.#closeUndo();
      if (!metricsEnded) {
        endMetrics('failed');
        await this.#harness.metrics?.save();
      }
      // 錠を返してから「動いていない」にする。逆だと、その間に押した保存が錠に当たって断られる。
      this.lock.release(lockOwner);
      conv.running = undefined;
      this.#active.delete(conv);
      await this.saveMemory();
      // **この回が終わってから判じる。**待たせない、を本当にする。
      // こちらが書いた文は判じない（利用者が言っていないことを覚えないため）。
      // 待たない代わりに、**拾い手を置く。**置かないと、判じるところで
      // 一度失敗しただけでプロセスごと落ちる。
      if (opts.fromUser !== false) {
        void this.#judge(opts.said ?? instruction, situation.when, situation.did)
          .catch((e: unknown) => {
            this.#opts.onLog?.('warn', `判じられませんでした: ${e instanceof Error ? e.message : String(e)}`);
          });
      }
    }
  }

  /** 書き換えが通ったら、その差分を出来事にする。 */
  #diffFor(name: string, args: unknown, isError: boolean, conv: Conversation = this.#conv): (SessionEvent & PlanEvent & { type: 'diff' }) | undefined {
    if (isError || !isWriteTool(name)) return undefined;
    const path = (args as { path?: unknown }).path;
    if (typeof path !== 'string') return undefined;
    const found = this.#takeDiff(path, conv);
    if (!found) return undefined;
    const { added, removed } = diffStat(found.diff);
    return { type: 'diff', path, diff: found.diff, added, removed, created: found.created };
  }

  /**
   * トークンの数え方。**そのモデルのファイルに書いてある通りに数える。**
   *
   * 中で読む道（inproc）は GGUF を名前で指すので、そこから引ける。
   * 外のモデルや Ollama 越しでは分からないので、見積もりのまま。
   * **分からないことを異常にしない。**
   */
  async #count(): Promise<Counter | undefined> {
    if (this.#counterAsked) return this.#counter;
    this.#counterAsked = true;
    this.#counter = (await resolveCounting(this.config)).counter;
    return this.#counter;
  }

  /**
   * いま、どちらで数えているか。**理由まで返す。**
   *
   * 見えないと、切れ方がおかしいときに「モデルが悪い」としか言えない。
   */
  async counting(): Promise<Counting> {
    return resolveCounting(this.config);
  }

  /** 一人で全部やる作業者。気質も権限も既定のもの。 */
  async #agent(opts: { chat?: boolean; conv?: Conversation; deniedCommands?: Set<string>; ask?: string; verifies?: boolean } = {}): Promise<Agent> {
    const counter = await this.#count();
    const conv = opts.conv ?? this.#conv;
    return new Agent(this.orchestrator, {
      candidates: this.candidates,
      system: await this.#system({ ...opts, conv }),
      // 問いかけにはツールを渡さない。渡すと、答える前に作業場を読みに行く。
      tools: opts.chat ? [] : this.#tools,
      // 作業の頼みは、ツールを使わずに止まっても済んだことにしない（コードを文で返して終わっていた）
      expectsWork: !opts.chat,
      ...(opts.deniedCommands ? { deniedCommands: opts.deniedCommands } : {}),
      // 終わりの合図の前に、頼みと作業場を照らす（src/agent/finish-check.ts）。頼みは利用者が打った分で読み、本体が試験を回す回は、動かしたかを見ない
      ...(opts.ask !== undefined ? { askText: opts.ask } : {}),
      ...(opts.verifies ? { verifiesItself: true } : {}),
      root: this.root,
      maxTurns: this.config.agent?.maxTurns ?? 40,
      temperature: this.config.temperature,
      maxTokens: this.config.maxTokens,
      // **本番の会話は最優先。**裏の仕事（役職・判じ・補完）より先に口を借りる。
      priority: Priority.top,
      ...(this.#opts.onProgress ? { onProgress: (tokens: number, input?: number) => this.#opts.onProgress?.(tokens, input) } : {}),
      // **実際に立てた窓を渡す。**渡さないと既定の 8192 で見積もるので、
      // 狭い窓を広いと思って溢れさせるか、広い窓を狭いと思って刈りすぎる。
      contextTokens: this.contextTokens,
      ...(counter ? { count: (t: string) => counter.count(t) } : {}),
      approve: conv === this.#conv ? this.#approve : this.#approveFor(conv),
      beforeWrite: (path, previous) => this.undo.capture(path, previous),
      /*
       * **会話ごとの依頼の入れ物を、ツールまで届ける。**規則の履歴・依頼文・協議を会話ごとに持つため
       * （ツールは `create()` で一度だけ包まれていて、既定では共有の入れ物を見る）。
       */
      request: conv.request,
      /*
       * **書いた分の差分で上書きする。**
       *
       * 承認のときに拾った差分は「提案そのまま」なので、塊を選んで通したときは
       * 書いたものと食い違う（当たっていない塊まで札に並び、そこの「戻す」は
       * 断られる）。書けた側から来たものを正とする。
       */
      wrote: (path, diff, created) => conv.diffs.set(path, { diff, created }),
    });
  }

  /**
   * いま使っているモデルの窓（トークン）。
   *
   * **実際に開いたコンテキストウィンドウが分かれば、それが正。**入口が `actualWindow` を
   * 渡していて、モデルが開いていれば、その数字を使う。プランナが
   * 機械に合わせて希望値から縮めて開くことがあり（llama.cpp の道では
   * 設定に写す道が無かった）、見積りのまま送ると、開いたコンテキストウィンドウに入らない
   * 依頼が届いて、**入らない分が向こうで黙って落とされる**。
   *
   * 分からなければ設定からの見積り： 中で読む道（inproc）は
   * `runtime.contextSize`（開いたコンテキストウィンドウの写しが入っている）、llama-server は
   * `runtime.desiredContext`。どちらも無ければ、ローカルの既定と同じ 8192。
   * **大きい方に倒さない。**溢れたときは黙って古い方から落ちるので、
   * 見誤るなら狭い側に倒す。
   *
   * 実際のコンテキストウィンドウが見積りより狭いときは、**黙らずに一度だけ言う**
   * （同じ組合わせでは繰り返さない）。広いときは刈りすぎ側で壊れないので言わない。
   */
  get contextTokens(): number {
    const rc = this.config.runtime ?? {};
    const estimate = rc.contextSize ?? rc.desiredContext ?? 8192;
    const actual = this.#opts.actualWindow?.();
    if (actual === undefined) return estimate;
    if (actual < estimate) {
      const note = `${actual}/${estimate}`;
      if (this.#windowNote !== note) {
        this.#windowNote = note;
        this.#opts.onLog?.('warn',
          `実際に開いたコンテキストウィンドウは ${actual} トークンで、設定の見積り（${estimate}）より狭いです。`
          + '依頼は実際のコンテキストウィンドウに合わせて送ります（見積りのままだと、入らない分が黙って落とされます）');
      }
    }
    return actual;
  }

  /**
   * 指摘かどうかを判じて、そうなら覚える。
   *
   * **モデルが居ないときだけ**、合図で拾う網に落ちる。
   * 判じ手が居ないのに黙って素通りさせると、いちばん覚えるべき回を落とす。
   */
  async #judge(said: string, when: string | undefined, did: string | undefined): Promise<void> {
    // 一度読めなくても、そこで捨てない。**読めないのと、指摘が無いのは違う。**
    for (let round = 1; round <= 2; round += 1) {
      if (this.#closedForJudging) return;
      const got = await this.#askJudge(said, when, did);
      if (got?.kind === 'none') return; // 指摘ではない、と答えた
      if (got?.kind === 'complaint') {
        const { judged } = got;
        this.#keepLesson(judged.code, lessonFromUnderstanding(judged, did), judged.when);
        this.#opts.onLog?.('warn',
          `覚えました（二度としないこと）: ${judged.when} のときに、${judged.what}`);
        return;
      }
      if (round === 1) continue; // 読めなかった。もう一度だけ訊く
    }

    // 閉じたので訊けなかった。読めなかったのとは違うので、合図で拾う方にも回さない
    if (this.#closedForJudging) return;
    // **二度読めなかった。**ここで黙ると、覚えるべき回を落とす。
    // 合図の網に落として、掴めていないことは印で残す。
    const sensed = senseDispleasure(said);
    if (!sensed) {
      this.#opts.onLog?.('info', '指摘かどうかを判じられませんでした（覚えていません）');
      return;
    }
    this.#keepLesson(sensed.code, lessonFrom(sensed.code, when, did), when);
    this.#opts.onLog?.('warn',
      `覚えました（判じられなかったので、合図で拾いました）: ${DISPLEASURE_LABEL[sensed.code]}`);
  }

  /** 一度だけ訊く。落ちたら「読めなかった」として返す。 */
  async #askJudge(
    said: string, when: string | undefined, did: string | undefined,
  ): Promise<JudgeOutcome | undefined> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 90_000);
    timer.unref?.();
    this.#judging.add(ac);
    try {
      let text = '';
      let finished = false;
      for await (const ev of this.orchestrator.run({
        // 利用者の言葉とその場の文脈を渡すので、手元のモデルがあればそれだけで判じる（検問所と同じ選び方に揃える）
        candidates: this.quiet,
        system: '指摘を受けた側として、何が悪かったのかを考える。決まった形だけを返す。',
        messages: [{ role: 'user', content: judgePrompt(said, when, did) }],
        temperature: 0.2,
        // 会話の続きではない。会話の口の続き（KV）を上書きしないよう、補助の口で回す
        aux: true,
      }, ac.signal)) {
        if (ev.type === 'text') text += ev.delta;
        else if (ev.type === 'done' && ev.finishReason !== 'length') finished = true;
      }
      // 言い終えていない答え（時間切れ・上限で切れた）は読まない。読めなかったとして扱う
      if (!finished || ac.signal.aborted) return undefined;
      return judgeOutcome(text, when);
    } catch {
      return undefined; // 判じ手が居ない・落ちた
    } finally {
      this.#judging.delete(ac);
      clearTimeout(timer);
    }
  }

  /** 覚えを一つ置く。表題は場面ごとに分ける（符丁だけだと一つに潰れる）。 */
  #keepLesson(code: DispleasureCode, detail: string, when: string | undefined): void {
    const got = this.memory.remember({
      kind: 'displeasure',
      title: displeasureTitle(code, when),
      detail,
      tags: [code],
      source: 'user',
    });
    // 伏せてから比べて入れ替える（伏せる前の文は「（伏せました）」より長いので、比べると元の秘密入りの文が勝って書き戻されていた）
    const safe = redactSecrets(detail);
    if (betterDetail(safe, got.entry.detail)) got.entry.detail = safe;
    this.memory.touch();
    // saveMemory は中で失敗を言い、投げない。受け手は、落ちてもプロセスごと消さないための念のため
    void this.saveMemory().catch(() => undefined);
  }

  /**
   * 直前に何をしていたか。学びに添えるためだけに持つ。
   *
   * **符丁だけでは、次に何を変えればいいのか分からない。**
   * 「同じことを言わせた」が並ぶだけの覚え書きは、学びではなく記録になる。
   */
  #lastTurnSummary(conv: Conversation = this.#conv): string | undefined {
    const last = conv.lastTurn;
    if (!last) return undefined;
    return [
      last.tools.length > 0 ? `使った道具: ${[...new Set(last.tools)].slice(0, 4).join(', ')}` : '道具は使っていない',
      last.changed.length > 0 ? `触ったもの: ${last.changed.slice(0, 3).join(', ')}` : '作業場は変えていない',
      last.checked === 'passed' ? '確かめて通した'
        : last.checked === 'failed' ? '確かめたが通らなかった'
        : last.checked === 'unsure' ? '確かめきれなかった（通らなかったがこの回が原因か分からない、またはテストを読めなかった）'
        // 元から落ちていた回を「確かめていない」と写すと、判じ手と「二度としないこと」に、確かめなかったという誤った学びが残った
        : last.checked === 'preexisting' ? '確かめたが、作業前から同じように落ちていた'
        : '確かめていない',
    ].join(' / ');
  }

  /**
   * 思い出して添える。**添えたものを控えておく。**
   *
   * 控えないと、あとで「役に立ったのか」を書き戻せない。書き戻さないと、
   * 外れた覚えが永遠に効き続ける（使うほど雑音が増える）。
   */
  #recall(text: string, opts: { lessons?: boolean } = {}, conv: Conversation = this.#conv): string {
    // **件数ではなく、長さで決める。**一件の長さは決まっていないので、
    // 「6件」では窓が狭いモデルで押し出し、広いモデルで余らせる。
    // 前に駄目だった手も、長さの上限の内で数える（上限で切った後に足していたので、狭いコンテキストウィンドウでは上限の数倍になった）。先に並べて落としにくくする
    const failed = this.memory.failedBefore(text, 2, this.root);
    const candidates = [...failed];
    for (const e of this.memory.recall(text, { limit: 12, root: this.root, ...opts })) if (!candidates.some((c) => c.id === e.id)) candidates.push(e);
    const merged = fitByTokens(
      candidates,
      (e) => `${e.title}${e.detail}`,
      Math.floor(this.contextTokens * 0.10),
      2,
    );
    conv.recalledIds = merged.map((e) => e.id);
    conv.recalledEra = this.memory.era;
    this.memory.noteRecalled(conv.recalledIds);
    return formatRecall(merged);
  }

  /**
   * 添えた覚えに、結果を書き戻す。
   *
   * **確かめた回だけ。**検証を回していない回の「うまくいった気がする」で
   * 重みを動かすと、思い込みが固まるだけで、賢くはならない。
   */
  #gradeRecall(checked: 'passed' | 'failed' | 'preexisting' | 'unsure' | 'notRun', conv: Conversation = this.#conv): void {
    const ids = conv.recalledIds;
    conv.recalledIds = [];
    // 添えた後に番号が振り直されていたら、別の覚えに点を付けることになる。付けない
    if (ids.length === 0 || conv.recalledEra !== this.memory.era) return;
    if (checked === 'passed') this.memory.noteOutcome(ids, true);
    else if (checked === 'failed') this.memory.noteOutcome(ids, false);
    // preexisting と notRun は、こちらの手柄でも失点でもない。動かさない。
  }

  /**
   * 記憶を刈る。**落とした数を黙らない。**
   *
   * `compact()` は落とした数を返すのに、呼ぶ側が三箇所とも捨てていた。
   * 忘れたことが誰にも見えないと、「前に言ったのに覚えていない」が
   * 起きたときに、忘れたのか思い出せないのかを切り分けられない。
   */
  #compactMemory(): void {
    const dropped = this.memory.compact();
    if (dropped > 0) {
      this.#opts.onLog?.('info', `記憶を ${dropped} 件、古い方から片づけました（${this.memory.size} 件になりました）`);
    }
  }

  /**
   * いまモデルへ渡している前置き。
   *
   * **中に閉じ込めない。**窓のどれだけを前置きが食っているかは、
   * 狭い窓のモデルでは死活問題で、外から測れないと確かめようがない。
   */
  async systemPrompt(): Promise<string> {
    return this.#system();
  }

  /**
   * システムプロンプトに入り切らなかったもの。
   *
   * **ここまで、`#lastDropped` は書かれるだけで一度も読まれていなかった。**
   * すぐ上に「黙って落とさない」と書いてあるのに、読む道が無い。
   * 決まりが半分しか渡っていないことを、誰も知る手立てが無かった。
   *
   * 呼ぶ側（画面・CLI）が、そのまま人に見せられる形で返す。
   */
  droppedFromSystem(): readonly string[] {
    return this.#lastDropped;
  }

  /** 依頼のたびに、その時点で分かっている状況を渡す。調べ直させるより速い。 */
  async #system(opts: { chat?: boolean; conv?: Conversation } = {}): Promise<string> {
    /*
     * 訊かれただけのときは、**決まりを入れ替えて、そこで終える。**
     * リポジトリの決まりも作業場の様子も載せない。問いに答えるのに要らないし、
     * 狭いコンテキストウィンドウの模型では、それだけで問いが押し出される。
     */
    if (opts.chat) return `${this.config.chatSystem ?? DEFAULT_CHAT_SYSTEM}\n\n${nowLine()}`;
    const base = this.config.system ?? DEFAULT_SYSTEM;
    const counter = await this.#count();
    const count = counter ? (t: string) => counter.count(t) : undefined;
    const size = count ?? estimateTokens;
    const snap = await this.#prefetch.snapshotWithin(3000);

    /*
     * **前置き全体で、一つの予算にする。**
     *
     * ここまで、載せるものごとに窓の割合を別々に決めていた
     * （学び 15%、置き場の決まり 20%、道具の説明 15%）。**合計を誰も
     * 見ていない。**足すと窓の半分が、依頼と履歴の前に消える。
     * コンテキストウィンドウ 4096 のモデルでは、それだけで 56%（実測）。
     *
     * 一つずつ見ると、どれも「窓に合わせて」いる。**合わせ方が独立
     * だっただけで、これは前に六箇所直したのと同じ形。**
     *
     * だから、前置きは全体で `SYSTEM_SHARE` まで。中では**優先順に**取る。
     * 決まり本体 → 嫌がられたこと → 作業場の様子 → 置き場の決まり。
     * 入らないものは載せない（切り詰めるより、載せない方が読める）。
     */
    const budget = Math.floor(this.contextTokens * SYSTEM_SHARE);

    /*
     * **並べる場所と、残す優先を、別々に持つ。**
     *
     * 並び（この配列の順）は、相手に計算し直させないための順。
     * 動かないものを先、変わるものを後ろに置く。相手（llama.cpp / ollama）は
     * 前と同じ頭を再計算しないので、頭の一文字が変わると、そこから先を
     * 毎回まるごと計算し直すことになる。狭い機械ほど、それが待ち時間になる。
     *
     *   base   決まり本体          変わらない
     *   rules  置き場の決まり      置き場のファイルを直したときだけ
     *   never  嫌がられたこと      覚えたときだけ
     *   brief  作業場の様子        作業が進むと変わる
     *   map    作業場の地図        **依頼ごとに変わる**
     *
     * 優先（`priority`）は、狭いときに何を残すか。**別の理由で決まる。**
     * 直す前はこの二つが同じもので、捨てる順を `parts` の添字で手書きして
     * いた（`const drop = [4, 1, 3]`）。並べ替えれば黙って違うものを指す。
     *
     * 優先を決めた理由:
     *   決まり本体   落とさない。無いと話にならない
     *   嫌がられた   同じ失敗を繰り返すのがいちばん高くつく
     *   置き場の決まり 利用者が書いたもの。こちらが後から足した地図より重い
     *   作業場の様子  小さい。置き場の決まりより先に取らせる
     *   地図         後から足したもの。**狭いときに捨てるのはこちら**
     *
     * 作業場の様子を置き場の決まりより上に置くのは、**直す前と同じ取り順に
     * するため**。置き場の決まりは残りを全部取るので、後ろに回すと様子が
     * 必ず 0 になる（窓 16852 で、地図まで落ちた。実測）。様子は数十で、
     * 決まりを削るほどのものではない。
     *
     * なお、捨てる順は直す前と一つ変わる。前は手書きの並びで
     * 「地図 → 置き場の決まり → 作業場の様子」の順に捨てていた。
     * いまは優先の低い方からなので「地図 → 作業場の様子 → 置き場の決まり」。
     * **こちらが正しい。**置き場の決まりは利用者が書いたもので、
     * 作業場の様子はこちらが毎回作り直せる。前の並びは、
     * 添字を手で書いていたことによる取りこぼしだったと考えている。
     */
    /** 決まりのうち、窓に入らなかった見出し。**黙って落とさない。** */
    const missingRules: string[] = [];
    const { text, dropped } = await fitParts([
      { name: '決まり本体', priority: 100, required: true, render: () => base },
      {
        name: 'リポジトリの決まり',
        priority: 60,
        /*
         * **入らなかった見出しを、拾っておく。**
         *
         * ここは丸ごと落ちたことしか分からなかった。実際には**節の途中で
         * 切れて、後ろの節が全部消えて**いた。コンテキストウィンドウ 8192（手元の小さいモデルで
         * ふつうの大きさ）では、11 節のうち 3 節しか渡っていない。
         * 「push では CI を回さない」も「C: 直下にフォルダを作らない」も、
         * 一度もモデルに届いていなかった。
         */
        render: async (left) => {
          const got = await this.#projectRules.blockWithDropped(left, Date.now(), count);
          for (const d of got.dropped) missingRules.push(d);
          return got.text;
        },
      },
      {
        name: '嫌がられたこと',
        priority: 80,
        // **取れるだけ取らせない。**ここは 12 件あると 1142 になり、窓 16852 の
        // 予算 4213 の 27% を一人で取っていた（実測）。上限は外に書く。
        atMost: Math.floor(budget * HATED_SHARE),
        /*
         * **嫌がられたことは、決まりの側にも置く。**
         *
         * 思い出す仕組み（recall）は依頼の言葉から引くので、取りこぼしうる。
         * ここに置けば、どの回でも必ず目に入る。窓は食うが、同じ失敗を
         * 一度でも減らせるなら安い。
         *
         * 取るのは残りの半分まで。**窓が狭くても一件は載せる**
         * （ここを 0 にすると、狭い窓のモデルほど同じ失敗を繰り返す。
         * いちばん要る所から削ることになる）。
         */
        render: (left) => {
          const hated = fitByTokens(
            this.memory.displeasures(12),
            (e) => e.detail || e.title,
            left,
            1,
            count,
          );
          if (hated.length === 0) return '';
          return [
            '',
            '二度としないこと（前に同じことで止められています。話題が違っても効きます）:',
            ...hated.map((e) => `- ${e.detail || e.title}`),
            '同じことをもう一度すると、それまでの積み上げが無駄になります。時間をかけてよいので、繰り返さないこと。',
          ].join('\n');
        },
      },
      {
        name: '作業場の様子',
        priority: 70,
        // 大きな置き場ほど長くなる。**入らなければ載せない**（切り詰めない）。
        render: (left) => {
          const raw = snap ? describeSnapshot(snap) : '';
          return size(raw) <= left ? raw : '';
        },
      },
      {
        name: '作業場の地図',
        priority: 20,
        /*
         * **取り置く。**置き場の決まりは残りを全部取るので、これが無いと
         * 地図はコンテキストウィンドウ 32768 まで一度も載らなかった（実測）。
         * 狭い窓では取り置かない（取り置くと、決まりの側が落ちる）。
         */
        atLeast: budget >= MAP_FROM ? Math.floor(budget * MAP_SHARE) : 0,
        /*
         * **どこに何が在るかを、先に渡す。**
         *
         * これが無いと、モデルは何も知らないところから始める。`list_files` で
         * 歩き、`search_text` で総当たりし、見当違いのファイルを何枚も開く。
         * 探すところで窓を使い切って、直すところまで辿り着かない。
         * 手元の小さいモデルでは、ここが効く。
         */
        render: (left) => this.#repoMap(left, count, opts.conv),
      },
    ], budget, size);

    /*
     * **黙って落とさない。**
     *
     * ここは `#lastDropped` に入れるだけで、**どこからも読まれていなかった。**
     * コメントにそう書いてあるのに、実装が無い。決まりが半分しか渡って
     * いないことを、誰も知る手立てが無かった。
     */
    const now = [...dropped, ...missingRules];
    /*
     * **変わったときだけ言う。**毎回言うと同じ行で記録が埋まり、
     * 埋まったものは読まれなくなる（それは黙っているのと同じ）。
     */
    if (now.join('\n') !== this.#lastDropped.join('\n') && now.length > 0) {
      this.#opts.onLog?.('warn',
        `決まりがコンテキストウィンドウに入り切らないので、${now.length} 件をモデルへ渡していません: ${now.join(' / ')}`
        + '（前に書いてある節から入ります。大事なものを上へ動かすか、コンテキストウィンドウの広いモデルにしてください）');
    }
    this.#lastDropped = now;
    return text;
  }

  /**
   * 作業場の地図を、渡せる形で作る。
   *
   * 索引は先読みが持っているものを使う（**ここで組み直さない**。
   * 4000 ファイルで数秒かかる）。まだ無いなら、地図は出さない。
   * 出せないことを黙るのではなく、出せるようになってから出す
   * （最初の一往復だけ地図が無い。二回目からは在る）。
   */
  async #repoMap(left: number, count?: (t: string) => number, conv: Conversation = this.#conv): Promise<string> {
    if (left <= 0) return '';
    try {
      /*
       * **前と同じで済むなら、同じものを返す。**
       *
       * システムプロンプトが一文字でも変われば、モデルはそこから先を全部
       * 計算し直す（prompt cache が効かなくなる。会話の履歴も含めて）。
       * 依頼ごとに repo map を作り直すと、毎回それが起きる。
       *
       * ただし、**いま探しているファイルが repo map に無いなら、作り直す。**
       * 無いものを使い回しても、モデルが探し回るやりとりが増えるだけで、
       * 計算し直すより高くつく。
       */
      // 索引は `find_code` と同じものを使う（二つ持つと、同じディレクトリを
      // 二度歩くことになる）。作ってあれば、それをそのまま使う。
      // 無ければ組む（このあとの `find_code` もそれを使うので、払いは一度きり）。
      const index = await indexStore.fresh(this.root);
      if (index.files.length === 0) return '';
      const seed = seedFrom(index, conv.instruction, conv.history
        .flatMap((m) => (typeof m.content === 'string' ? m.content.match(/[\w./-]+\.[a-z]{1,4}/g) ?? [] : [])),
        this.undo.recent());
      const held = this.#map;
      // 作ってあるものを使ってよいかは、**確かな手がかりだけ**で決める
      // （`covers` のコメント）。検索の点の付け方は、並べるには効くが、
      // 「そのファイルを直している」の判断には使えない。
      const strong = seedFrom(index, conv.instruction, [], this.undo.recent(), { search: false });
      // 今回の取り分に入るかも見る（ほかの部品が育つ・モデルが替わると、前に詰め切った repo map は超え、落とされたまま使い回し続けた）
      if (held && held.builtAt === index.builtAt && covers(held.text, index, strong)
        && (count ?? estimateTokens)(held.text) <= left) return held.text;

      // トークンではなく文字で切る（切り出しが文字単位のため）。**多めに数える。**
      const chars = count ? left : left * 2;
      /*
       * **上位の候補だけ本文を読んで、並べ直す（rerank）。**
       *
       * `scoreFiles` は索引の head（冒頭とコメント）しか見ていないので、
       * 本文にだけ答えがあるファイルが沈む。repo map に入らなかった 209 件の
       * うち 56 件（27%）がこれだった（実測）。
       *
       * 効かせ方は repo map の予算で決める。数件しか見せられないときほど
       * 上位の精度が効き、ほとんど見せられるなら並べ直しても入れ替わるだけ。
       */
      const ranked = await rerankByBody(index, conv.instruction, seed, rerankShare(chars));
      const entries = rankedEntries(index, ranked);
      const made = renderMap(entries, { chars }, count);
      this.#map = { text: made, builtAt: index.builtAt };
      return made;
    } catch { return ''; }
  }

  get instruction(): string { return this.#conv.instruction; }

  /** 話の続きを切る。覚えたことは消えない。忘れるのは、いま話していた流れだけ。 */
  reset(): void { this.#conv.reset(); }

  /**
   * いままでのやりとり。**残す側が読む。**
   *
   * 中身は渡すが、外から書き換えさせない（読み取り専用で返す）。
   * 書き換えを許すと、道具の呼び出しと結果の対応が崩れて、
   * 次の一手でモデルが弾かれる。
   */
  get history(): readonly ProviderMessage[] { return this.#conv.history; }

  /**
   * 続きから話す。残してあったやりとりを積み直す。
   *
   * **積む前に空にする。**足すだけにすると、会話を切り替えたときに
   * 前の会話が下に残り、別の話が地続きに見える。
   */
  restore(messages: readonly ProviderMessage[]): void {
    this.#conv.restore(messages);
  }

  async close(): Promise<void> {
    this.abort();
    /*
     * 待たずに走らせた判じ手も止める。止めないと、モデルが遅いとき（手元のモデルが他の仕事で詰まっている等）、判じ手の問い合わせが
     * 上限（90 秒 × 2 回）まで残り、CLI は `/exit` の後もその間終わらなかった
     */
    this.#closedForJudging = true;
    for (const ac of this.#judging) ac.abort();
    // 外の道具（子プロセス）を止める。止めないと、画面を閉じても
    // npx や相手のサーバが残る（検査が終わらないことで気づいた）。
    for (const c of this.mcpClients) c.stop();
    await this.saveAutonomy();
    this.#compactMemory();
    await this.saveMemory();
    await this.#harness.metrics?.save();
  }
}

function summarize(args: unknown): string {
  if (typeof args !== 'object' || args === null) return '';
  const o = args as Record<string, unknown>;
  // `name` は find_symbol（名前で引く）が使う。**足したツールの引数を
  // ここに足し忘れると、画面にはツールの名前しか出ない。**
  const key = ['path', 'command', 'query', 'url', 'name'].find((k) => typeof o[k] === 'string');
  return key ? String(o[key]).slice(0, 100) : '';
}

function firstLine(text: string): string {
  return (text.split('\n')[0] ?? '').slice(0, 160);
}

/**
 * 1ターンの速さ。**遅い理由を、答えのすぐ下に出すために持つ。**
 *
 * 8B を CPU で読んでいて一言に 3 分かかっていたとき、画面には「待機中」と
 * 秒数しか無く、モデルが大きすぎるのか、壊れているのかが分からなかった。
 * 数え方は metrics と同じ（文字数 / 3、1 秒未満か 20 トークン未満は数えない）。
 */
export function speedOf(model: string, chars: number, seconds: number): { model: string; outputTokens: number; tps?: number } {
  const outputTokens = Math.round(chars / 3);
  const usable = seconds >= 1 && outputTokens >= 20;
  return usable
    ? { model, outputTokens, tps: Math.round((outputTokens / seconds) * 10) / 10 }
    : { model, outputTokens };
}

/**
 * 判じる・検める仕事（検問所・指摘の判じ手）に使う候補。手元のモデル（locality が local）があればそれだけを使う。
 * 手元のモデルが一つも無い（雲だけで使っている）ときは、候補をそのまま使う（会話そのものが既に雲へ行っている）。
 *
 * 並びは、軽い方から。自動で選んだ候補は速い順なのでそのまま（`fixed: false`）。設定で固定した候補は、強い（重い・高い）順に
 * 書く決まりなので逆にする（そのままだと、一番重いモデルが検問所の待ち時間に間に合わず、持ち出しが全部止まる）。
 */
/** 候補のうち、手元のモデル（locality が local）のものだけ。並びはそのまま。 */
export function localModelCandidates(
  candidates: readonly string[],
  registry: { resolve(id: string): { provider: { locality: string } } | undefined },
): string[] {
  return candidates.filter((c) => registry.resolve(c)?.provider.locality === 'local');
}

export function quietCandidates(
  candidates: readonly string[],
  registry: { resolve(id: string): { provider: { locality: string } } | undefined },
  opts: { fixed?: boolean } = {},
): string[] {
  const ordered = opts.fixed ? [...candidates].reverse() : [...candidates];
  const local = ordered.filter((c) => registry.resolve(c)?.provider.locality === 'local');
  return local.length > 0 ? local : ordered;
}

/**
 * 回の名前（戻り先・記憶の題・判じ手へ送る依頼）。打った分があればそれ。打たずに添付だけを送った回（`said` が空）は、
 * 添付の名前だけで呼ぶ（中身は入れない）。`said` を渡さない呼び手（端末など、依頼がそのまま打った分）は依頼のまま。
 */
export function saidOrAttached(said: string | undefined, instruction: string): string {
  if (said) return said;
  if (said === '') {
    // 見出しの形は `src/ui/attachments.ts`（画像・中身を読めない形式・読めなかった・読み方の注記・— 保存先。閉じの前の空白は無いこともある）
    const names = [...instruction.matchAll(/^--- 添付(?:（(?:画像|中身を読めない形式)）)?: (.+?)(?:（(?:[^（）]|（[^）]*）)*として読みました[^）]*）|（[^（）]*バイト）|（保存先から消えていて読めません）|（読めません（[^）]*））)?(?: — .*)? ?---$/gm)].map((m) => m[1]!.trim());
    if (names.length > 0) return `添付（${names.slice(0, 3).join('、')}${names.length > 3 ? ' ほか' : ''}）を送った回`;
    // 添付の見出しも無い（開いている所だけ等）。差し込んだ中身を名前にしない（一行目の頭だけ）
    return (instruction.split('\n')[0] ?? '').slice(0, 60) || '（打った文の無い回）';
  }
  return instruction;
}
