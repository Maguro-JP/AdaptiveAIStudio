/**
 * ツール実行ループ — 作業者(worker)の本体。
 *
 * モデルがツールを呼ぶ → 実行する → 結果を返す → モデルが続きを考える、
 * を目的達成まで繰り返す。P1 の中核。
 *
 * 「何時間かかっても自律的に進める」ため、
 * 打ち切りは時間ではなく「進捗が無いこと」で判断する。
 */
import type { Priority } from '../providers/contract.ts';
import type { ProviderMessage, ToolCall } from '../providers/contract.ts';
import type { ChatOrchestrator, ChatEvent } from '../core/orchestrator.ts';
import type { Tool, ToolContext, ApprovalRequest, ApprovalAnswer, RequestScope } from './tools/types.ts';
import { ToolTextFilter } from './tool-text.ts';
import { DoneMark, DONE_MARK } from './done.ts';
import { finishProblem, type DoneCall, type FinishProblem } from './finish-check.ts';
import { repeatNote, ANNOUNCE_NUDGE, CODE_CUTOFF_NUDGE, EMPTY_CUTOFF_NUDGE, UNWRITTEN_CLAIM_NUDGE, announcesAction, asksToChange, claimsVerified, claimsWritten, expandShortUtterance, giveUpNudge, givesUp, RUN_TOOLS, UNBACKED_CLAIM_NUDGE } from './work-style.ts';
import { isWriteTool, mayChangeFiles } from './tools/write-kind.ts';
import { fitToWindow, historyBudget, estimateTokens, trimSchemas, TOOL_SHARE, type Count } from './window.ts';
import { steadyNow } from '../core/clock.ts';

export type AgentEvent =
  | { type: 'thinking'; delta: string }
  | { type: 'toolStart'; call: ToolCall }
  /** 本文に紛れていた呼び出しを拾ったとき。黙って直すと原因が追えない。 */
  | { type: 'salvaged'; name: string }
  /** 合図が無いまま手を止めたので、押し戻した。黙って押し戻さない。 */
  | { type: 'nudged'; left: number }
  /** 文脈に収まらないので、古い分を減らした。**黙って落とさない。** */
  | { type: 'trimmed'; dropped: number }
  | { type: 'toolEnd'; call: ToolCall; result: string; isError: boolean }
  | { type: 'turn'; index: number; modelId?: string }
  | { type: 'fallback'; from: string; to: string; reason: string }
  /** 送り口からの一行の知らせ（大きいモデルに回さなかった理由など）。 */
  | { type: 'notice'; text: string }
  /** 同じモデルにやり直した。黙ってやり直すと、落ちるまでの秒数の内訳が追えない。 */
  | { type: 'retry'; attempt: number; modelId: string; elapsedMs: number }
  | {
      type: 'finished'; reason: 'completed' | 'maxTurns' | 'noProgress' | 'aborted' | 'failed'; detail?: string;
      /**
       * 利用者が断った命令をもう一度求めたので、打ち切った回。呼ぶ側は、この回の続きを自分から始めない（続きの回は断った覚えを持たないので、
       * 同じ命令の許可を、利用者にまた聞くことになる）。
       */
      denied?: true;
    };

export interface AgentOptions {
  candidates: string[];
  system: string;
  tools: Tool[];
  root: string;
  /** 上限。到達しても失敗ではなく、利用者に継続を尋ねるための区切り。 */
  maxTurns?: number;
  /**
   * 文脈の窓（トークン）。既定 8192（ローカルの既定と同じ）。
   *
   * 履歴がここに収まらないとき、**こちらで決めて刈る**。刈らないと
   * ライブラリが古い方から黙って落とし、最初の依頼ごと消える。
   */
  contextTokens?: number;
  /**
   * トークンの数え方。**そのモデルの本物の数え方**が分かっていれば渡す。
   * 無ければ見積もりに戻る（外のモデルには GGUF が無い）。
   */
  count?: Count;
  /**
   * 合図なしで手を止めたとき、何回まで押し戻すか。既定2回。
   *
   * 0 にすると、これまでどおり「道具を呼ばなかった＝終わった」になる。
   * 押し戻しは只ではない（一往復ぶん余計に考えさせる）ので、
   * 何度も繰り返さない。**動かないものは、動かないと言う。**
   */
  /**
   * 作業の頼みとして送ったか（問いかけではない）。
   * 立っていれば、ツールを一度も使わずにコードの塊（```）を本文で返したとき、「答えただけ」で済ませず押し戻す。
   * コードを文で書いて終わる（ファイルは出来ていない）を、済んだと言わないため。普通の答えは押し戻さない。
   */
  expectsWork?: boolean;
  /**
   * 利用者が断った命令の覚え。渡せば、同じ依頼の中の後の回（確かめが落ちて、直させる回）にも持ち越す。
   * 渡さなければ、run のたびに新しく持つ（直させる回が、作る回で断った命令の許可を、また聞いていた）。
   */
  deniedCommands?: Set<string>;
  /**
   * 狭く切った 1 つの仕事として送るか（段取りの担当の 1 件）。送り口へそのまま渡す。
   * ネットワークの送り口は、測って「サブエージェントなら使える」段の今のモデルを、この仕事では置き換えない（docs/CODING.md）。
   */
  narrow?: boolean;
  maxNudges?: number;
  temperature?: number;
  maxTokens?: number;
  /** 回している間の進み（何トークン目か）。送り口へそのまま渡す（画面の「動いています」の横に出すため）。 */
  onProgress?: (tokens: number, input?: number) => void;
  /**
   * 口を借りる優先度。作る側が決めて渡す（本番の会話は最優先、役職は既定の中）。
   * 同じ Agent を本番と裏の両方が使うので、ここに決め打ちしない。
   */
  priority?: Priority;
  approve(req: ApprovalRequest): Promise<ApprovalAnswer>;
  /** 書き込む直前の控え。**戻せるようにするため**、書く道具から呼ばれる。 */
  beforeWrite?(relPath: string, previous: string | Buffer | undefined): void;
  /** 書けたときの、実際に書いた分の差分。画面の札をこれで描く。 */
  wrote?(relPath: string, diff: string, created: boolean): void;
  /** 依頼ごとの入れ物（会話ごとの規則の履歴・依頼文・協議）。ツールへそのまま渡す。 */
  request?: RequestScope;
  /**
   * 終わりの合図を受け取る前に、頼みと作業場を照らして、残っている物を返す回数の上限（src/agent/finish-check.ts）。既定 3 回。
   * 0 にすると照らさない。作業の頼み（expectsWork）で、ツールを使ったあとの合図にだけ働く。
   */
  finishChecks?: number;
  /** 呼ぶ側が、終わったあとに自分で試験を回すか。回すなら、「書いたあと 1 回も動かしていない」は見ない（同じ確かめを 2 回させない）。 */
  verifiesItself?: boolean;
  /** 利用者が打った頼みの文。渡さなければ、履歴の最後の頼みから読む（思い出した覚えを足した分は除く）。 */
  askText?: string;
}

export class Agent {
  readonly #orchestrator: ChatOrchestrator;
  readonly #opts: AgentOptions;
  readonly #tools: Map<string, Tool>;

  constructor(orchestrator: ChatOrchestrator, opts: AgentOptions) {
    this.#orchestrator = orchestrator;
    this.#opts = opts;
    this.#tools = new Map(opts.tools.map((t) => [t.schema.name, t]));
  }

  async *run(
    history: ProviderMessage[],
    signal: AbortSignal,
  ): AsyncGenerator<AgentEvent> {
    const maxTurns = this.#opts.maxTurns ?? 40;
    const maxNudges = this.#opts.maxNudges ?? 2;
    let nudges = 0;
    /**
     * この依頼のあいだに、道具を一度でも使ったか。
     *
     * 押し戻す相手を、これで絞る。**一度も道具を使っていないなら、
     * それは訊かれて答えただけ**（「この関数は何ですか」）。答えが仕事なので、
     * 押し戻しても意味がなく、往復を二度増やすだけになる。
     * 道具を使った後で止まったなら、**作業の途中で降りた**可能性が高い。
     * 自律で回らなくなるのは、いつもそこ。
     */
    let usedTools = false;
    // 作業の頼みでコードを本文に書いたので押し戻した（押し戻しても動かなければ、済んだとは言わない）
    let pushedForCode = false;
    // 前の回に終わりの合図をツール呼び出しと一緒に出したか（次の回へ一度だけ持ち越す）
    let doneWithCalls = false;
    /** この頼みで実行した呼び出し（合図の行を外した書き込みが、前と同じなら実行し直さない）。 */
    const executed = new Set<string>();
    // この依頼で、コマンドが一度でも成功したか。「通りました」の根拠に数えるのはこれだけ（verify-before-done）
    let ranOk = false;
    // 根拠の無い言い切りを押し戻したか（一度だけ。二度目は押し戻さず、そのまま返す）
    let claimNudged = false;
    // この依頼で、ファイルを変えうるツール（書く・直す・コマンド）が一度でも成功したか。「作成しました」の根拠に数えるのはこれだけ
    let wroteOk = false;
    // この依頼で、この場所のファイルを変えるツール（書く・直す・コマンド）が一度でも成功したか。外のツール（MCP）は数えない
    // （`wroteOk` は、分からない外のツールを「変えたかもしれない」側に数える。調べて答えただけの回を見分けるのには使えない）
    let changedHere = false;
    // 書いていないのに「作成しました」と答えたのを押し戻したか（一度だけ。押し戻しても書かなければ、済んだとは言わない）
    let unwrittenNudged = false;
    let giveUpNudged = false;
    // 終わりの合図の前に、頼みと作業場を照らして返した回数と、返した指摘（同じ指摘は 2 回返さない）
    const maxFinishChecks = this.#opts.finishChecks ?? 3;
    let finishChecks = 0;
    const finishSeen = new Set<string>();
    /** この頼みで実行した呼び出し（終わりの合図の前に、触ったファイルと、書いたあとに動かしたかを見る）。 */
    const doneCalls: DoneCall[] = [];
    const canRun = [...RUN_TOOLS].some((name) => this.#tools.has(name));
    // 「直します」と言っただけでツールを呼ばずに返したのを押し戻したか（一度だけ）
    let announceNudged = false;
    /*
     * 「続けて」「それも」だけの一言は、前の依頼から読む形をシステムプロンプトの末尾に足す（prompt-from-context）。
     * 履歴は書き換えない（利用者の見た一言はそのまま残す）
     */
    const asked = history.filter((m) => m.role === 'user' && !m.nudge && typeof m.content === 'string');
    const reading = asked.length >= 2
      ? expandShortUtterance(asked[asked.length - 1]!.content as string, asked[asked.length - 2]!.content as string)
      : undefined;
    const system = reading ? `${this.#opts.system}\n\n${reading}` : this.#opts.system;
    /*
     * 書いていないのに「作成しました」と答えた・コードを本文に書いたまま切れた、をファイルを書くツールへ押し戻すのは、
     * 頼みがファイルを変えることを求めていて、書くツール（write_file・edit_file。押し戻しの文が名指しする）を渡してあるときだけ。
     * 読む・調べるだけの頼み（「CHANGELOG.md を読んで要約して」）と、答えの文を書くだけの頼み（「要約を書いて」。物差しの say-summary）の
     * 答えの「機能を追加しました」「要約を作成しました」を、書いたと言ったと取り違えて、ファイルを書かせに行かない（見分けは `asksToChange`）。
     * 短い一言（「続けて」）は前の依頼で見る
     */
    const nowAsked = asked.length > 0 ? String(asked[asked.length - 1]!.content) : '';
    const wantsChange = asksToChange(nowAsked) || (reading !== undefined && asksToChange(String(asked[asked.length - 2]!.content)));
    const pushToWrite = Boolean(this.#opts.expectsWork) && wantsChange && [...this.#tools.keys()].some((name) => isWriteTool(name));
    /** 頼みと作業場を照らして、残っている物（src/agent/finish-check.ts）。ツールを使った作業の頼みでだけ見る。 */
    const leftToFinish = async (declared: boolean): Promise<FinishProblem | undefined> => {
      if (!usedTools || !this.#opts.expectsWork || maxFinishChecks <= 0) return undefined;
      return finishProblem({
        root: this.#opts.root,
        ask: this.#opts.askText ?? nowAsked.split('\n\n---\n')[0]!,
        calls: doneCalls,
        wantsChange: pushToWrite,
        changed: wroteOk,
        selfCheck: !this.#opts.verifiesItself && canRun,
        declared,
        signal,
      });
    };
    /*
     * **狭いコンテキストウィンドウでは、ツールの説明を一文に削る。**説明だけで 1400 トークン
     * あり、4k のコンテキストウィンドウでは 34% を占める。決まりと学びを足すと、
     * 肝心の依頼と履歴の場所が残らない。広いコンテキストウィンドウでは削らない。
     *
     * **取り分はここに書かない。**ここは 0.15 を明に渡していた。
     * `window.ts` は「0.15 では一文に切っても入らず、説明が丸ごと落ちて
     * 呼び分けができなくなる」と書いて `TOOL_SHARE` を 0.25 に直したのに、
     * **本番で `trimSchemas` を呼ぶのはここ一箇所だけ**なので、直した側は
     * 誰からも読まれていなかった。本番のツール13個・既定の
     * コンテキストウィンドウ 8192 で測ると、0.15 では 13 個すべての説明が
     * 落ちる（run_command の許可コマンドの一覧も、fetch_url の許可先も、
     * edit_file の使い方も届かない）。
     * 数は `window.ts` に一つだけ置く。
     */
    const tools = trimSchemas(
      this.#opts.tools.map((t) => t.schema), this.#opts.contextTokens ?? 8192, TOOL_SHARE,
      this.#opts.count,
    );
    // 履歴の取り分は、実際に送るシステムプロンプトとツールの説明のかさを引いて決める（引かずに足すとコンテキストウィンドウを超えていた）
    const measure = this.#opts.count ?? estimateTokens;
    const budget = historyBudget(
      this.#opts.contextTokens ?? 8192, measure(system) + measure(JSON.stringify(tools)),
      undefined, this.#opts.maxTokens,
    );
    const ctx: ToolContext = {
      root: this.#opts.root,
      signal,
      approve: this.#opts.approve,
      ...(this.#opts.beforeWrite ? { beforeWrite: this.#opts.beforeWrite } : {}),
      ...(this.#opts.wrote ? { wrote: this.#opts.wrote } : {}),
      ...(this.#opts.request ? { request: this.#opts.request } : {}),
      // 道具の返しも窓に収める。読んだ時点で収めないと、刈る段では
      // 中身がほとんど残らない（直近の結果は 1200 字まで削られる）。
      ...(this.#opts.contextTokens !== undefined ? { contextTokens: this.#opts.contextTokens } : {}),
      // 返す長さは、履歴の取り分から決める（コンテキストウィンドウから決めると、取り分より大きな結果を返していた）
      ...(this.#opts.contextTokens !== undefined ? { historyTokens: budget } : {}),
      ...(this.#opts.count ? { count: this.#opts.count } : {}),
    };

    // 同じツールを同じ引数で繰り返すのは、モデルが行き詰まった兆候。
    const recentCalls: string[] = [];
    /** 前の回のツールの結果（同じ呼び出しの 2 回目に、結果も同じだったかを言うため） */
    let previousOutcome: string | undefined;
    const writeNames = [...this.#tools.keys()].filter((name) => isWriteTool(name));
    // 利用者が断った命令。同じ依頼の中で同じ命令をもう一度求めたら、聞き直さずに終える
    // （Windows の check-user で、断った `node glob.js` を 3 回求め、承認待ちのまま終われなかった）
    const deniedCommands = this.#opts.deniedCommands ?? new Set<string>();

    for (let turn = 0; turn < maxTurns; turn += 1) {
      if (signal.aborted) { yield { type: 'finished', reason: 'aborted' }; return; }

      let text = '';
      const calls: ToolCall[] = [];
      let modelId: string | undefined;
      let failure: string | undefined;
      // 出力の上限で切れたか（言い終えていない）。切れた返事を「答え終えた」と読まない。
      let cutOff = false;
      // 小さいモデルは、呼び出しを本文に書いてしまうことがある。
      // 生の JSON を画面へ流さないよう、疑わしいところで一旦せき止める。
      const filter = new ToolTextFilter();
      // 終わりの合図を、本文から抜く。画面に TASK_DONE を出さない。
      const mark = new DoneMark();

      const fitted = fitToWindow(history, budget, this.#opts.count);
      if (fitted.trimmed) yield { type: 'trimmed', dropped: fitted.dropped };

      // 落ちたときに「何秒目で、何回目か」を言えるように。
      // 337 秒で落ちたと言われても、内訳が無いと切り分けられない。
      const began = steadyNow();
      const elapsedSec = () => Math.round((steadyNow() - began) / 1000);
      for await (const ev of this.#orchestrator.run(
        {
          candidates: this.#opts.candidates,
          system,
          // **窓に収まる分だけ送る。元は変えない。**
          // 元を刈ると、残してある会話まで欠ける。
          messages: fitted.messages,
          temperature: this.#opts.temperature,
          maxTokens: this.#opts.maxTokens,
          ...(this.#opts.priority !== undefined ? { priority: this.#opts.priority } : {}),
          ...(this.#opts.onProgress ? { onProgress: this.#opts.onProgress } : {}),
          ...(this.#opts.narrow ? { narrow: true } : {}),
          tools,
        },
        signal,
      ) as AsyncGenerator<ChatEvent>) {
        if (ev.type === 'text') {
          const passed = filter.push(ev.delta);
          if (passed) {
            const shown = mark.push(passed);
            if (shown) { text += shown; yield { type: 'thinking', delta: shown }; }
          }
        }
        else if (ev.type === 'toolCall') calls.push(ev.call);
        else if (ev.type === 'fallback') yield { type: 'fallback', from: ev.from, to: ev.to, reason: ev.reason };
        else if (ev.type === 'notice') yield { type: 'notice', text: ev.text };
        else if (ev.type === 'attempt' && ev.attempt > 0) {
          yield { type: 'retry', attempt: ev.attempt, modelId: ev.modelId, elapsedMs: steadyNow() - began };
        }
        else if (ev.type === 'done') { modelId = ev.modelId; cutOff = ev.finishReason === 'length'; }
        else if (ev.type === 'failed') failure = `${ev.error.kind}: ${ev.error.message}（${elapsedSec()} 秒）`;
      }

      // せき止めた分の始末。呼び出しが拾えたなら道具として扱い、
      // 拾えなければ本文としてそのまま見せる（黙って消さない）。
      if (calls.length > 0) {
        const rest = mark.push(filter.drain());
        if (rest) { text += rest; yield { type: 'thinking', delta: rest }; }
      } else {
        const salvage = filter.end((name) => this.#tools.has(name), this.#opts.tools.map((t) => t.schema));
        if (salvage.calls.length > 0) mark.newLine();
        const passed = mark.push(salvage.text);
        if (passed) { text += passed; yield { type: 'thinking', delta: passed }; }
        salvage.calls.forEach((c, i) => {
          calls.push({ id: `salvaged-${turn}-${i}`, name: c.name, args: c.args });
        });
      }

      // 抱えている分を吐き出す。ここで合図が確定する。
      const tail = mark.end();
      if (tail.text) { text += tail.text; yield { type: 'thinking', delta: tail.text }; }
      // 前の回に合図とツール呼び出しを一緒に出したなら、この回の合図として数える（呼び出しがあると合図を捨てるので、次の返事が空だと「動かなかった」になっていた）
      // 終わりの合図をコマンドとして呼ぶモデルがいる（run_command に TASK_DONE を渡し、「許されていないコマンド」で
      // 押し戻されて回り続けた。Windows の確かめで実際に起きた）。合図として受け取り、呼び出しからは外す
      const doneAsCall = calls.findIndex((c) => isDoneCall(c));
      if (doneAsCall >= 0) calls.splice(doneAsCall, 1);
      /*
       * 合図をファイルの中身に書いたもの（write_file の中身に「// TASK_DONE」）。Windows の work（run 42442577525）で、
       * Qwen3.5-4B が hello.js の末尾に // TASK_DONE を書き足した。合図の行はファイルに入れず、終わりとして受け取る。
       * 外した結果が前に実行した書き込みと同じなら、書き直さない（同じ書き込みの禁止で回らせない）
       */
      let doneInWrite = false;
      for (let i = calls.length - 1; i >= 0; i--) {
        const cleaned = withoutDoneLines(calls[i]!);
        if (!cleaned) continue;
        doneInWrite = true;
        if (executed.has(`${cleaned.name}:${JSON.stringify(cleaned.args)}`)) calls.splice(i, 1);
        else calls[i] = cleaned;
      }
      const declaredDone = tail.done || doneWithCalls || doneAsCall >= 0 || doneInWrite;
      doneWithCalls = (tail.done || doneInWrite) && calls.length > 0;

      if (failure) {
        // 利用者がもう見た文は残す（止めたときと同じ。残さないと、次の指示が落ちた指示と一つに繋がる）。呼び出しは載せない（結果が無い）
        if (text.trim()) history.push({ role: 'assistant', content: text });
        yield { type: 'finished', reason: 'failed', detail: failure }; return;
      }
      /*
       * 返事の途中で止められた。相手は止められると黙って終わるので、ここで見ないと、途中までの文を普通の返事として
       * 「完了」にし、ツールを使った後なら「まだ TASK_DONE がありません」を記録に積んでいた。
       */
      if (signal.aborted) {
        // 利用者がもう見た途中までの文は残す（残さないと、次の指示が止めた指示と一つに繋がり、止めた作業をやり直させる）
        if (text.trim()) history.push({ role: 'assistant', content: text });
        yield { type: 'finished', reason: 'aborted' }; return;
      }
      yield { type: 'turn', index: turn, modelId };

      /*
       * 作るファイルの名前が頼みにあり、答えにコードの塊が 1 つだけあってツールを呼んでいないなら、そのファイルを書く呼び出しに直す。
       * 小さいモデルは、促しても本文にコードを書いて「完了」と言うことがある（手元の check-user、Qwen3.5-4B）。
       * 書き込みは普段どおり確かめの帯を通るので、利用者の許可なしには書かない。
       * 直すのは、頼みがファイルを変えることを求めているときだけ（訊かれただけの頼みの答えに添えたコードの塊を、頼みに出てきたファイルに
       * 書き込んでいた。「a.txt の中身を教えて」の答えの写しで、a.txt を置き換える。帳簿の B-127）
       */
      if (calls.length === 0 && pushToWrite && !usedTools && this.#tools.has('write_file')) {
        const ask = [...history].reverse().find((m) => m.role === 'user' && !m.nudge);
        const file = fileFromCode(text, typeof ask?.content === 'string' ? ask.content : '');
        if (file) calls.push({ id: `salvaged-code-${turn}`, name: 'write_file', args: file });
      }

      history.push({
        role: 'assistant',
        content: text,
        ...(calls.length > 0 ? { toolCalls: calls } : {}),
      });

      // 道具を呼ばずに止まった。**それだけでは「終わった」ではない。**
      // 小さいモデルは作業の途中で手を止める。「次に書き換えます」と
      // 言って返してくる。それを完了と読んでいたので、何もしていないのに
      // 完了と出ていた。自律で回し続けられなかったのは、ここで降りていたから。
      if (calls.length === 0) {
        // **何も返していないのに「完了」と言わない。**
        // 考えごとだけで予算を使い切ると、本文が空のまま止まる。
        // それを完了と出していた（実機で 18 分かけて出力 0 の「完了」）。
        /*
         * ただし、作業の頼みでツールを使った後の空の返事と、上限で切れた空の返事は、押し戻しに回す。work（run 46225635501）で、
         * read_file の後の回が、本文に出ないツールの呼び出しを組んだまま出力の上限（4096）で切れ（出力 2 トークンに 633 秒）、
         * 空の返事として終わり、calc.js を直さないまま「修正します」だけが残った
         */
        const emptyCanRetry = nudges < maxNudges && (cutOff || (Boolean(this.#opts.expectsWork) && usedTools));
        if (text.trim() === '' && !declaredDone && !emptyCanRetry) {
          yield { type: 'finished', reason: 'noProgress', detail: '返事が空でした（モデルが本文を書かずに止まりました）' };
          return;
        }
        if (text.trim() === '' && !declaredDone && cutOff) {
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({ role: 'user', nudge: true, content: EMPTY_CUTOFF_NUDGE });
          continue;
        }
        /*
         * **出力の上限で切れた返事を、答え終えたことにしない。**ツールを使っていない返事は、ここで「完了」になる。
         * 切れたまま完了と出すと、利用者は途中までの答えを答えだと思う。続きを求め、求められないなら切れたと言う。
         */
        if (cutOff && !declaredDone) {
          if (nudges >= maxNudges) {
            yield {
              type: 'finished', reason: 'noProgress',
              detail: maxNudges === 0
                ? '返事が出力の上限で切れました（続きは求めていません。押し戻しは切ってあります）。'
                : `返事が出力の上限で切れました（${nudges} 回続きを求めましたが、言い終えませんでした）。`,
            };
            return;
          }
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({
            role: 'user',
            nudge: true,
            // 作業の頼みでコードを本文に書いたまま切れたなら、続きを本文に書かせない（2B が同じ並びを 3 回書き直して終わった）
            content: pushToWrite && !wroteOk && /```/.test(text)
              ? CODE_CUTOFF_NUDGE
              : '返事が出力の上限で切れています。切れたところから続きを書いてください。'
                + '書き直さず、続きだけを、短くまとめて書いてください。',
          });
          continue;
        }
        /*
         * 作業の頼みに「作成しました」「修正が完了しました」と答えたのに、この依頼でファイルを変えうるツールが一度も成功していない。
         * ツールの記録と照らす（読むだけのツールは数えない）。一度だけ押し戻し、それでも書かなければ、済んだとは言わない
         */
        if (pushToWrite && !wroteOk && !unwrittenNudged && nudges < maxNudges && claimsWritten(text)) {
          unwrittenNudged = true;
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({ role: 'user', nudge: true, content: UNWRITTEN_CLAIM_NUDGE });
          continue;
        }
        // 作業の頼みに、ツールを使わずコードの塊を本文で返した（ファイルは出来ていない）。答えただけとは読まない
        const codeInsteadOfTool = Boolean(this.#opts.expectsWork) && !usedTools && /```/.test(text);
        if (codeInsteadOfTool) pushedForCode = true;
        /*
         * 「テストが通りました」と言うのに、この依頼でコマンドが一度も成功していない。
         * ツールを使った作業のときだけ見る（答えただけの返事は見ない）。一度だけ押し戻す
         */
        if (declaredDone && usedTools && !ranOk && !claimNudged && nudges < maxNudges && claimsVerified(text)) {
          claimNudged = true;
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({ role: 'user', nudge: true, content: UNBACKED_CLAIM_NUDGE });
          continue;
        }
        /*
         * 試さずに「分かりません」で終えた。ツールを一度も使っていない回だけ見る。一度だけ押し戻す
         */
        if (!usedTools && !giveUpNudged && nudges < maxNudges && givesUp(text)) {
          giveUpNudged = true;
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({ role: 'user', nudge: true, content: giveUpNudge((this.#opts.tools?.length ?? 0) > 0) });
          continue;
        }
        /*
         * 作業の頼みに、ツールを一度も呼ばず「修正します」と言っただけで返した。答えただけとは読まない（一度だけ押し戻す）。
         * ツールを使った後の「〜します」は、下の押し戻し（次の一手を求める）が拾う
         */
        if (Boolean(this.#opts.expectsWork) && !usedTools && !declaredDone && !announceNudged && nudges < maxNudges
          && announcesAction(text)) {
          announceNudged = true;
          pushedForCode = true;
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({ role: 'user', nudge: true, content: ANNOUNCE_NUDGE });
          continue;
        }
        /*
         * 訊かれて、ツールで調べて、答えた。頼みがファイルを変えることを求めておらず、この場所のファイルも変えていないなら、
         * 答えの文が出た所で終わりにする（下で、頼みに出てきたファイルを見残していないかだけを確かめる）。
         * 合図を求めて押し戻すと、小さいモデルは「次の一手」を探し、読んだ資料の中身（issue に書いてあるバグ）を自分の仕事だと読んで、
         * 頼まれていない検索やコマンドを始める（本物の GitHub と Qwen3.5-4B で、正しく答えたあと 7 分、作業場を探し回って、
         * 答えでない文で終わった。帳簿の B-128）。これからやることを言っただけの返事（「次に中身を確認します」）は、今までどおり押し戻す
         */
        const answeredAsk = usedTools && !wantsChange && !changedHere && text.trim() !== '' && !announcesAction(text);
        if (declaredDone || (!usedTools && !codeInsteadOfTool) || nudges >= maxNudges) {
          // 合図が出た / 一度も道具を使っていない（＝答えただけ） /
          // 押し戻しを使い切った。**動かないものは、動かないと言う。**（押し戻しを使い切った先で、調べた答えが出たなら、答えとして受け取る）
          // 押し戻しても書かないまま「作成しました」と言い続けたなら、合図が在っても済んだとは言わない
          const unwritten = unwrittenNudged && !wroteOk && claimsWritten(text);
          const stalled = unwritten || (!declaredDone && !answeredAsk && (usedTools || pushedForCode));
          /*
           * 終わりの合図を、語だけで受け取らない。ツールを使った作業の頼みでは、頼みと作業場の今の姿を照らし、
           * 機械で確かめられる残り（壊れた構文、変わっていないファイル、残った古い名前、触っていないファイル、動かしていないコード）が
           * 在れば、どこの何が残っているかを返して続けさせる（src/agent/finish-check.ts）
           */
          if (!stalled && declaredDone) {
            const problem = await leftToFinish(true);
            if (signal.aborted) { yield { type: 'finished', reason: 'aborted' }; return; }
            if (problem && finishChecks < maxFinishChecks && !finishSeen.has(problem.key)) {
              finishSeen.add(problem.key);
              finishChecks += 1;
              yield { type: 'nudged', left: maxFinishChecks - finishChecks };
              history.push({ role: 'user', nudge: true, content: problem.text });
              continue;
            }
            // 返しても残った。壊れた構文は、済んだとは言わない。ほかは、残っていると添えて受け取る
            if (problem?.hard) {
              yield { type: 'finished', reason: 'noProgress', detail: `${DONE_MARK} は出ましたが、${problem.summary}。` };
              return;
            }
            if (problem) yield { type: 'notice', text: `確かめ残し: ${problem.summary}` };
          }
          yield {
            type: 'finished',
            reason: stalled ? 'noProgress' : 'completed',
            ...(unwritten
              ? { detail: 'ファイルを作った・直したと答えましたが、ファイルを書くツールは一度も成功していません（ファイルは変わっていません）。' }
              : stalled
              ? {
                // 押し戻しを切ってあるときに「0 回押し戻しましたが、動きませんでした」と
                // 言っていた。押し戻していないのだから嘘になる（本物の重みで確かめた回に
                // 実際に出た）。**やっていないことを、やったと書かない。**
                detail: maxNudges === 0
                  ? `${DONE_MARK} が無いまま手を止めました（押し戻しは切ってあります）。`
                  : `${DONE_MARK} が無いまま ${nudges} 回押し戻しましたが、動きませんでした。`,
              }
              : {}),
          };
          return;
        }
        /*
         * 合図が無いまま手を止めた。残っている物が機械で分かるなら、「合図がありません」ではなく、どこの何が残っているかを返す
         * （物差しの 4B は、書いたあと「作成しました」で止まり、合図を求められても、同じコードを本文に書き直した）
         */
        const left = await leftToFinish(false);
        if (signal.aborted) { yield { type: 'finished', reason: 'aborted' }; return; }
        if (left && finishChecks < maxFinishChecks && !finishSeen.has(left.key)) {
          finishSeen.add(left.key);
          finishChecks += 1;
          nudges += 1;
          yield { type: 'nudged', left: maxNudges - nudges };
          history.push({ role: 'user', nudge: true, content: left.text });
          continue;
        }
        // 調べて答えた回は、合図を求めずに、ここで終える（残りを 1 回返しても同じ答えなら、残っていると添えて受け取る）
        if (answeredAsk) {
          if (left) yield { type: 'notice', text: `確かめ残し: ${left.summary}` };
          yield { type: 'finished', reason: 'completed' };
          return;
        }
        nudges += 1;
        yield { type: 'nudged', left: maxNudges - nudges };
        // 押し戻す。**次の一手を求める。**「続けて」だけでは、また同じ返事が来る。
        history.push({
          role: 'user',
          nudge: true,
          content:
            `まだ ${DONE_MARK} がありません。\n`
            // 合図をファイルの名前と読んで、TASK_DONE というファイルを書き続けたモデルがいた（Windows の check-work、Qwen3.5-4B）
            + `やり終えているなら、返事の本文に ${DONE_MARK} だけの行を書いてください（${DONE_MARK} は終わりの合図で、ファイルではありません。ツールで書かないでください）。\n`
            + '終わっていないなら、説明ではなく、次の一手を道具で実行してください。'
            // 読んだあとにコードを本文に書いた（まだ何も書いていない）ときも添える（物差しの 2B が、stack.js を読んだあと pop() を本文に書いて止まった）
            + (!usedTools || (pushToWrite && !wroteOk && /```/.test(text))
              ? '\nファイルを作る・直す頼みなら、コードを本文に書かず、ファイルを書くツールを呼んでください。'
              : ''),
        });
        continue;
      }

      // 何か動いたので、押し戻しの残りを戻す。長い作業の途中で
      // 使い切ってしまうと、そこから先が押し戻せない。
      nudges = 0;
      usedTools = true;
      // 前の回と同じ呼び出し（名前も引数も同じ）か。下の進捗の判定と、2 回目の結果に添える知らせで使う
      const signature = calls.map((c) => `${c.name}:${JSON.stringify(c.args)}`).join('|');
      const repeated = recentCalls.at(-1) === signature;
      let outcome = '';

      /*
       * 呼んだのに結果の無いツールを残さない（残すと、以後の依頼を相手が 400 で断り、この会話が続けられなくなる）。
       * 受け手が途中で抜けた（toolStart の処理で錠を待つ間に止められた、など）ときも、generator の finally で埋める
       */
      const answered = new Set<string>();
      try {
      for (const [at, call] of calls.entries()) {
        if (signal.aborted) {
          for (const left of calls.slice(at)) { history.push({ role: 'tool', toolCallId: left.id, content: 'ERROR: 中断されました（実行していません）' }); answered.add(left.id); }
          yield { type: 'finished', reason: 'aborted' }; return;
        }
        if (call.id.startsWith('salvaged-')) yield { type: 'salvaged', name: call.name };
        yield { type: 'toolStart', call };

        const tool = this.#tools.get(call.name);
        let result: string;
        let isError = false;

        if (!tool) {
          result = `ERROR: 未知のツールです: ${call.name}（利用可能: ${[...this.#tools.keys()].join(', ')}）`;
          isError = true;
        } else if (isRecord(call.args) && call.args.__parseError === true) {
          // 上限で切れて壊れたなら、同じ大きさで呼び直しても同じところで切れる。
          result = cutOff
            ? 'ERROR: 出力の上限で、引数が途中で切れました（実行していません）。一度に書く量を減らし（小さく分けて）呼び直してください。'
            // 書く形はモデルによって違う（JSON、1 つずつの文字）。違う形を勧めない
            : 'ERROR: 引数を読めませんでした（呼び出しの形が壊れています。実行していません）。ツールの定義にある形のとおりに、最後まで書いて呼び直してください。';
          isError = true;
        } else if (!isRecord(call.args)) {
          // 物でない引数（文字列に二重に包んだ JSON など）で `{}` として動かすと、「path が必要です」になり、本当の誤りが届かなかった
          result = 'ERROR: 引数はJSONのオブジェクト（{ ... }）で渡してください。文字列に包まず、そのまま渡して呼び直してください。';
          isError = true;
        } else if (call.name === 'run_command' && typeof call.args.command === 'string' && deniedCommands.has(call.args.command.trim())) {
          const command = call.args.command.trim();
          history.push({ role: 'tool', toolCallId: call.id, content: `ERROR: 利用者が断った命令です（もう一度は聞きません）: ${command}` });
          answered.add(call.id);
          for (const left of calls.slice(at + 1)) { history.push({ role: 'tool', toolCallId: left.id, content: 'ERROR: 実行していません' }); answered.add(left.id); }
          yield { type: 'toolEnd', call, result: `ERROR: 利用者が断った命令です: ${command}`, isError: true };
          // 断られて打ち切っただけで、モデルは終わったと言っていない。completed で返すと、呼ぶ側（やり残し・段取り・スマホの頼み・画面）が
          // 済んだと扱い、打ち切った理由も画面に出なかった
          yield { type: 'finished', reason: 'noProgress', detail: `利用者が断った命令（${command}）をもう一度求めたので、ここで終えます。`, denied: true };
          return;
        } else {
          // ツールが投げても、結果の無い呼び出しを残さない（残すと、以後の依頼を相手が 400 で断る）
          try {
            const r = await tool.run(call.args, ctx);
            result = r.content;
            isError = r.isError === true;
            if (call.name === 'run_command' && typeof call.args.command === 'string' && isError && result.startsWith('ERROR: 利用者がコマンド実行を拒否しました')) {
              deniedCommands.add(call.args.command.trim());
            }
          } catch (e) {
            result = `ERROR: ツールが落ちました: ${e instanceof Error ? e.message : String(e)}`;
            isError = true;
          }
        }

        // 済んだ物だけを実行済みにする。断られた・失敗した書き込みを実行済みにすると、合図の行を付けた出し直しを捨て、書けていないのに終えていた
        if (!isError) executed.add(`${call.name}:${JSON.stringify(call.args)}`);
        // 結果を先に積む（受け手が toolEnd で投げても、走ったツールの結果を落とさない）
        outcome += `\u0000${result}`;
        // 同じ呼び出しの 2 回目は、止める前に 1 回、結果に続けて次の手を言う（履歴にだけ足す。画面に出す結果は変えない）
        const note = repeated && at === calls.length - 1
          ? repeatNote({ sameResult: previousOutcome === outcome, writeTools: writeNames, unwritten: pushToWrite && !wroteOk })
          : undefined;
        history.push({ role: 'tool', toolCallId: call.id, content: note ? `${result}\n\n${note}` : result });
        answered.add(call.id);
        if (!isError && RUN_TOOLS.has(call.name)) ranOk = true;
        if (!isError && mayChangeFiles(call.name)) wroteOk = true;
        if (!isError && (isWriteTool(call.name) || RUN_TOOLS.has(call.name))) changedHere = true;
        doneCalls.push({ name: call.name, args: call.args, ok: !isError });
        yield { type: 'toolEnd', call, result, isError };
      }
      } finally {
        for (const c of calls) {
          if (!answered.has(c.id)) history.push({ role: 'tool', toolCallId: c.id, content: 'ERROR: 中断されました（実行していません）' });
        }
      }
      // 最後のツールの最中に止めた。ここで見ないと、同じ手の繰り返しや回数切れで終わったことにしていた
      if (signal.aborted) { yield { type: 'finished', reason: 'aborted' }; return; }

      // 進捗判定: 同じ手を繰り返していたら、堂々巡りとみなす。
      previousOutcome = outcome;
      recentCalls.push(signature);
      if (recentCalls.length > CYCLE_WINDOW) recentCalls.shift();
      const period = cyclePeriod(recentCalls);
      if (period !== undefined) {
        yield {
          type: 'finished', reason: 'noProgress',
          detail: period === 1
            ? `同じ操作を3回繰り返しました: ${calls.map((c) => c.name).join(', ')}`
            : `${period} 手で同じところを回っています: ${calls.map((c) => c.name).join(', ')}`,
        };
        return;
      }
    }

    yield { type: 'finished', reason: 'maxTurns', detail: `${maxTurns}ターンに到達しました。` };
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 周期を見るのに覚えておく手の数。3 手周期を 2 周ぶん見るので 6。 */
export const CYCLE_WINDOW = 6;

/**
 * 同じところを回っているか。回っていれば、その周期を返す。
 *
 * **1 手の繰り返しだけを見ていた。**直近 3 回が同じ呼び出しなら止める形で、
 * `read_file(a)` を延々と繰り返す形は捕まる。けれど
 * **`read_file(a)` → `search_text(x)` → `read_file(a)` → … は一度も捕まらない。**
 * 引数まで同じ 2 手を往復しているので、返ってくるものも毎回同じで、進んでいない。
 * それでも ターンの上限（既定 40）まで回り続ける。**一番よく見る行き詰まりの形が、
 * 素通りしていた。**
 *
 * 1 手なら 3 回、2 手以上なら 2 周ぶんで止める。引数ごと同じ手が並んでいる
 * ことを見るので、同じツールで別のファイルを触る形は当たらない。
 */
export function cyclePeriod(recent: readonly string[]): number | undefined {
  // 1 手の繰り返しは 3 回で止める（ここは今までと同じ）。
  if (recent.length >= 3) {
    const last3 = recent.slice(-3);
    if (new Set(last3).size === 1) return 1;
  }
  for (let p = 2; p <= Math.floor(CYCLE_WINDOW / 2); p += 1) {
    if (recent.length < p * 2) continue;
    const block = recent.slice(-p);
    const before = recent.slice(-p * 2, -p);
    // 塊の中が全部同じなら、それは 1 手の繰り返し（上で見ている）。
    if (new Set(block).size < 2) continue;
    if (block.every((sig, i) => sig === before[i])) return p;
  }
  return undefined;
}

/** 終わりの合図を、ツールの呼び出しの形で出したもの（run_command に TASK_DONE だけ、など）。 */
/**
 * 頼みに出てくるファイル名（1 つだけ）と、答えのコードの塊（1 つだけ）から、書き込みの引数を作る。
 * どちらかが 1 つに決まらなければ作らない（どのファイルに何を書くかを推測で決めない）。
 */
export function fileFromCode(answer: string, ask: string): { path: string; content: string } | undefined {
  const names = [...new Set([...ask.matchAll(/(?:^|[\s「『(（])([\w.-]+\.(?:js|mjs|cjs|ts|py|sh|json|html|css|md|txt))(?=$|[\s」』)）、。,.!?])/g)].map((m) => m[1]!))];
  // 「実行するには node fizzbuzz.js」のような、端末で打つ命令の塊は数えない（4B が添えて 2 つになり、直せなかった。Windows の check-user）。
  // ただし、作るファイル自体がシェルの台本（.sh）なら数える
  const shellLang = /^(?:bash|sh|shell|zsh|console|cmd|bat|powershell|ps1?|pwsh)$/i;
  const wantsShell = names.length === 1 && /\.sh$/i.test(names[0]!);
  const blocks = [...answer.matchAll(/```([\w+-]*)\n([\s\S]*?)```/g)]
    .filter((m) => wantsShell || !shellLang.test(m[1] ?? ''))
    .map((m) => m[2]!);
  if (names.length !== 1 || blocks.length !== 1 || !blocks[0]!.trim()) return undefined;
  return { path: names[0]!, content: blocks[0]!.endsWith('\n') ? blocks[0]! : `${blocks[0]!}\n` };
}

/** 合図だけの行（注釈の記号つきも）。 */
const DONE_LINE = new RegExp(`^[ \\t]*(?:\\/\\/|#|--|;|\\/\\*|<!--|REM\\b)?[ \\t]*${DONE_MARK}[ \\t]*(?:\\*\\/|-->)?[ \\t]*$`, 'i');

/** 書き込みの中身から合図の行を外す。合図の行が無ければ undefined。末尾に残った空行も外す（元の改行の有無は保つ）。 */
function stripDoneLines(text: string): string | undefined {
  const lines = text.split('\n');
  if (!lines.some((l) => DONE_LINE.test(l.replace(/\r$/, '')))) return undefined;
  const kept = lines.filter((l) => !DONE_LINE.test(l.replace(/\r$/, '')));
  while (kept.length > 0 && !kept.at(-1)!.trim()) kept.pop();
  return kept.length === 0 ? '' : kept.join('\n') + (text.endsWith('\n') ? '\n' : '');
}

/** write_file の content、edit_file の replace（edits の中も）から合図の行を外した呼び出し。外すものが無ければ undefined。 */
export function withoutDoneLines<C extends { name: string; args: unknown }>(call: C): C | undefined {
  const args = call.args as Record<string, unknown> | undefined;
  if (!args || typeof args !== 'object') return undefined;
  let changed = false;
  const fix = (v: unknown): unknown => {
    if (typeof v !== 'string') return v;
    const s = stripDoneLines(v);
    if (s === undefined) return v;
    changed = true; return s;
  };
  const next: Record<string, unknown> = { ...args };
  if (call.name === 'write_file') next.content = fix(args.content);
  else if (call.name === 'edit_file') {
    next.replace = fix(args.replace);
    if (Array.isArray(args.edits)) next.edits = args.edits.map((e) => e && typeof e === 'object' ? { ...e, replace: fix((e as Record<string, unknown>).replace) } : e);
  } else return undefined;
  return changed ? { ...call, args: next } : undefined;
}

export function isDoneCall(call: { name: string; args: unknown }): boolean {
  if (call.name.trim().toUpperCase() === DONE_MARK) return true;
  const args = call.args as { command?: unknown; path?: unknown } | undefined;
  if (call.name === 'run_command' && typeof args?.command === 'string' && args.command.trim().toUpperCase() === DONE_MARK) return true;
  /*
   * 合図をファイルの名前にしたもの（write_file に path: TASK_DONE）。Windows の check-work で、Qwen3.5-4B が「TASK_DONE だけの行を」を
   * ファイルを書けと読み、TASK_DONE というファイルを作り、同じ書き込みの禁止・読む前に書く禁止・rm の禁止で 15 分回り続けた。
   * 合図はファイルではない。作業場に TASK_DONE を作らせず、読ませず、終わりとして受け取る
   */
  if (typeof args?.path === 'string') {
    const base = args.path.trim().replace(/^.*[\\/]/, '').replace(/\.(?:txt|md)$/i, '');
    if (base.toUpperCase() === DONE_MARK) return true;
  }
  return false;
}
