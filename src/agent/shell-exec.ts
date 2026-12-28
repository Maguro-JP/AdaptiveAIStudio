/**
 * コマンド実行の共通部。
 * ツール(run_command)と検証ループの両方から使う。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { decodeText } from '../core/text.ts';
import { envForChild } from '../core/env.ts';
import { steadyNow } from '../core/clock.ts';

/**
 * 実行中の一群を根ごと止める。
 *
 * `child.kill()` だけでは殻(sh / cmd.exe)しか死なず、
 * その下の `node --test` などは生き残って走り続ける。
 * 時間上限を設けても効かなくなるので、必ず一群として止める。
 */
export function killTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (platform === 'win32') {
    // Windows には処理群が無いので、木をたどって落とす。
    const plan = killPlan(pid, platform);
    spawn(plan.command, plan.args, { stdio: 'ignore' }).on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
    // 行儀よく終わらない相手のために、少し待って確実に落とす。
    const hard = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* 既に終了 */ } }, 2000);
    hard.unref();
  } catch {
    child.kill();
  }
}

/**
 * 止め方の組み立て。
 *
 * 分岐を関数として取り出しているのは、**Windows の側を試験するため**。
 * 手元も CI も Linux だと、win32 の分岐は一度も実行されないまま配られる。
 * 実際に「Linux では通るが Windows では落ちる」を踏んだので、
 * せめて組み立ての内容だけは、どちらの側も試験で押せるようにしておく。
 */
export function killPlan(pid: number, platform: NodeJS.Platform): { command: string; args: string[] } {
  if (platform === 'win32') {
    // /T で子孫ごと、/F で強制。これが無いと殻の下の本体が生き残る。
    return { command: 'taskkill', args: ['/pid', String(pid), '/T', '/F'] };
  }
  return { command: 'kill', args: ['-TERM', String(-pid)] };
}

/**
 * 起動の組み立て。こちらも同じ理由で取り出してある。
 *
 * Windows は殻を cmd.exe に任せる（shell: true）。
 * それ以外は処理群を作って、上限で打ち切るときに
 * 殻の下の本体まで一緒に止められるようにする。
 */
export function spawnPlan(command: string, platform: NodeJS.Platform): {
  file: string; args: string[]; shell: boolean; detached: boolean;
} {
  if (platform === 'win32') {
    return { file: command, args: [], shell: true, detached: false };
  }
  return { file: '/bin/sh', args: ['-c', command], shell: false, detached: true };
}

/**
 * `spawn` に渡すもの。**どちらの道でも `env` を渡す**ことを、試験で押せる形にする。
 *
 * ここは殻を使う道（Windows）と使わない道（それ以外）で `spawn` の呼び方が違う。
 * 片方にだけ `env` を渡して、もう片方を素のままにしても、**走らせている機械の
 * 道しか通らないので気づけない**（実際、Windows の道は linux では一度も通らない）。
 * 呼び方を作る所を一つにして、両方まとめて見る。
 */
export function spawnCall(
  plan: { file: string; args: string[]; shell: boolean; detached: boolean },
  cwd: string,
  env: Record<string, string>,
): {
  file: string;
  /** 殻を使う道では渡さない（命令の文をそのまま殻へ渡す）。 */
  args?: string[];
  options: { cwd: string; env: Record<string, string>; shell?: boolean; detached?: boolean; stdio: ['ignore', 'pipe', 'pipe'] };
} {
  /*
   * **標準入力は渡さない（閉じておく）。**開いたままだと、入力を待つ命令（引数なしの `cat`、`-m` なしの `git commit`、`npm init`）が
   * 時間切れの上限（既定 600 秒）まで何もせずに待つ。閉じていれば、すぐ終わるか失敗して返る。
   */
  const stdio: ['ignore', 'pipe', 'pipe'] = ['ignore', 'pipe', 'pipe'];
  return plan.shell
    ? { file: plan.file, options: { cwd, shell: true, env, stdio } }
    : { file: plan.file, args: plan.args, options: { cwd, detached: plan.detached, env, stdio } };
}

export interface ExecResult {
  code: number | null;
  output: string;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  /** 上限を超えて、出力の頭を落とした */
  truncatedHead?: boolean;
}

/**
 * 命令が終わってから、出力の口が閉じるのを待つ長さ。後ろへ回した子（`npm run dev &`）が口を掴んだままだと閉じない。
 */
const EXIT_GRACE_MS = 2000;

export function execCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  maxOutputBytes = 200_000,
  platform: NodeJS.Platform = process.platform,
): Promise<ExecResult> {
  // 渡される前に止められていた。聞き手を足しても、もう鳴らない（abort は一度きり）。起こさずに返す。
  if (signal.aborted) return Promise.resolve({ code: null, output: '', timedOut: false, aborted: true, durationMs: 0 });
  return new Promise((resolve) => {
    const startedAt = steadyNow();
    const plan = spawnPlan(command, platform);
    /*
     * **トークンを子へ渡さない。**
     *
     * `env` を渡していなかったので、親の環境変数がそのまま全部子へ行っていた。
     * 許可している命令に `echo` と `cat` が在るので、**`echo $GITHUB_TOKEN` 一つで
     * トークンが読める**（出力はモデルの履歴と会話の記録に入る。遠くのモデルを
     * 候補に入れていれば、そこへも出て行く）。渡す環境は `envForChild` で作る。
     */
    const call = spawnCall(plan, cwd, envForChild());
    const child = call.args
      ? spawn(call.file, call.args, call.options)
      : spawn(call.file, call.options);

    // 文字に直すのは**最後に一度**。cmd の出力は日本語の Windows では CP932 で
    // 来るので、塊ごとに UTF-8 と決めて読むと丸ごと化ける。全部揃ってから
    // UTF-8 か CP932 かを見る（src/core/text.ts の decodeText）。
    const chunks: Buffer[] = [];
    let held = 0;
    // 頭を落としたか。落とした記号を付けるのは渡す側（run_command）なので、ここでは覚えるだけ
    let dropped = false;
    const out = () => {
      let text = decodeOutput(Buffer.concat(chunks));
      if (text.length > maxOutputBytes) { text = text.slice(-maxOutputBytes); dropped = true; }
      return text;
    };
    let settled = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: Omit<ExecResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
      resolve({ ...r, ...(dropped ? { truncatedHead: true } : {}), durationMs: steadyNow() - startedAt });
    };

    const timer = setTimeout(() => {
      killTree(child);
      finish({ code: null, output: out(), timedOut: true, aborted: false });
    }, timeoutMs);

    const onAbort = () => {
      killTree(child);
      finish({ code: null, output: out(), timedOut: false, aborted: true });
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const append = (b: Buffer) => {
      chunks.push(b);
      held += b.length;
      // 出力が暴走しても壊れないよう、末尾だけ残す。塊ごと落とす
      // （途中で切ると文字の途中になる。頭の一文字は decodeOutput が拾う）。
      while (held > maxOutputBytes * 2 && chunks.length > 1) { held -= chunks.shift()!.length; dropped = true; }
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    child.on('error', (e) => finish({ code: null, output: `${out()}\n${e.message}`, timedOut: false, aborted: false }));
    /*
     * **命令が終わったら、口が閉じるのを長くは待たない。**`close` は出力の口を持つ者が全員いなくなるまで鳴らない。
     * 後ろへ回した子（`npm run dev & echo started`）が口を掴むと、命令は終わっているのに上限（既定 600 秒）まで待ち、
     * 「タイムアウト」と返していた。少し待っても閉じなければ、口を掴んでいる一群を止めて、命令の終了コードで返す
     * （止めずに口だけ閉じると、子はポートを掴んだまま残り、次の回が使えない）
     */
    child.on('exit', (code) => {
      // 打ち切り・止めるで返した後の終わりには何もしない（止めた子の番号を、2 秒後にもう一度止めにいかない）
      if (settled) return;
      grace = setTimeout(() => {
        /*
         * POSIX は一群ごと止める（殻が終わっても群は残る）。Windows は殻の番号からプロセスツリーをたどるが、殻はもう終わっていて、
         * 番号が別のものに使い回されていると関係の無いプロセスツリーを止めかねない。Windows では口を閉じるだけにする
         */
        if (platform !== 'win32') killTree(child, platform);
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({
          code,
          output: `${out()}\n（後ろで動いていた処理が出力を掴んだままだったので、止めました。動かし続けるものは run_command では起動できません）`,
          timedOut: false, aborted: false,
        });
      }, EXIT_GRACE_MS);
    });
    child.on('close', (code) => finish({ code, output: out(), timedOut: false, aborted: false }));
  });
}

/**
 * 集めた出力を文字にする。
 *
 * 末尾だけ残すときに塊ごと落としているので、先頭が文字の途中から
 * 始まることがある。その1〜3バイトを捨てれば残りは読めるので、
 * 化ける前に少しずらして試す。
 */
export function decodeOutput(raw: Buffer): string {
  // 先に utf8 だけを、ずらしながら試す（頭を落とした出力は字の途中から始まる。ずらす前に CP932 として読めてしまうと、
  // 罫線や棒の並ぶ出力（tree・npm ls）が丸ごと化けて、ASCII の部分まで食われた）
  for (let skip = 0; skip <= 3 && skip < raw.length; skip++) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(skip));
    } catch { /* ずらして試す */ }
  }
  /*
   * **行ごとに読み分ける。**全体を一つの文字コードと決めていたので、utf8 の見出しの後に CP932 の出力（Windows の古い命令の
   * エラーなど）が続くと、全体が utf8 として読めずに化けを許した utf8 で読み、CP932 の行を黙って化けさせていた。
   * 行の中で文字コードが変わることはまず無いので、行ごとに utf8・CP932 の順で厳密に試す
   */
  const lines: string[] = [];
  let from = 0;
  while (from <= raw.length) {
    const nl = raw.indexOf(0x0a, from);
    const end = nl < 0 ? raw.length : nl;
    lines.push(decodeText(raw.subarray(from, end), { utf16: false }).text);
    if (nl < 0) break;
    from = nl + 1;
  }
  return lines.join('\n');
}

/** 出力の末尾だけを残す。失敗の原因は末尾にあることが多い。 */
export function tailOf(s: string, max = 6000): string {
  if (s.length <= max) return s;
  // 対になる文字の下半分から始まるなら、その一字を落とす（片割れを送らない）
  let tail = s.slice(-max);
  const first = tail.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1);
  return `...(前略)\n${tail}`;
}
