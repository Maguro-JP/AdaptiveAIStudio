import { execCommand, tailOf } from '../shell-exec.ts';
import { type Tool, ok, fail, requireString } from './types.ts';
import { toolOutputBudget } from '../window.ts';
import type { ShellKind } from '../../harness/shell-words.ts';

/**
 * 実行を許可するコマンドの先頭語。
 * 「何でも実行できる」にしないための最初の防波堤。設定で追加できる。
 */
export const DEFAULT_ALLOWED_COMMANDS = [
  'npm', 'npx', 'node', 'pnpm', 'yarn',
  'python', 'python3', 'pytest',
  'go', 'cargo', 'dotnet',
  'git', 'ls', 'dir', 'cat', 'type', 'echo',
  'tsc', 'jest', 'vitest',
];

/** 明らかに危険な形。許可リストを通っても弾く。 */
const DANGEROUS = [
  // 旗を分けた形（`rm -f -r`）と、塊の後ろにある r（`rm -fr`）も
  /\brm\b[^|;&\n]*\s-[a-z]*r/i,
  /\bdel\s+\/[sq]\b/i,
  // ドライブの初期化（format C:）だけ。語だけで見ていたので、git log --format や npm run format まで止めていた
  /(^|[;&|]\s*)format\s+[a-z]:/i,
  /\bshutdown\b/i,
  /[;&|`$]\s*(curl|wget|iwr|invoke-webrequest)/i,
  />\s*\/dev\/sd/i,
];

export function createRunCommandTool(opts: {
  allowed?: string[];
  timeoutMs?: number;
}): Tool {
  const allowed = new Set((opts.allowed ?? DEFAULT_ALLOWED_COMMANDS).map((c) => c.toLowerCase()));
  const timeoutMs = opts.timeoutMs ?? 600_000;

  return {
    schema: {
      name: 'run_command',
      description:
        `作業ディレクトリでコマンドを実行し、標準出力と終了コードを返す。` +
        `許可されたコマンドのみ: ${[...allowed].join(', ')}`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '実行するコマンド全体' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
    async run(args, ctx) {
      const command = requireString(args, 'command');
      if (!command) return fail('command が必要です。');

      // 先頭だけ見ると、`echo x && <何でも>` で防波堤が飾りになる。
      // 繋いだ命令は**一つずつ**先頭を見る。中で別の命令を組み立てる形
      // （$( ) と ` `）は、何が走るか読めないので通さない。`<( )` `>( )`（別の命令の出力をファイルとして渡す）も同じ
      // （通していたので、許された `cat` の後ろの `<(npm publish)` が走りえた）
      if (/\$\(|`|[<>]\(/.test(command)) {
        return fail(`中で別の命令を組み立てる形は実行しません: ${command}`);
      }
      for (const part of splitChain(command)) {
        const head = part.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        if (!allowed.has(head)) {
          return fail(`許可されていないコマンドです: ${head}（許可: ${[...allowed].join(', ')}）`);
        }
      }
      for (const pattern of DANGEROUS) {
        if (pattern.test(command)) return fail(`危険と判断したため実行しません: ${command}`);
      }

      const approved = await ctx.approve({ kind: 'command', command });
      if (!approved) return fail(`利用者がコマンド実行を拒否しました: ${command}`);

      return runShell(command, ctx.root, timeoutMs, ctx.signal, ctx.contextTokens, ctx.historyTokens);
    },
  };
}

/** 命令を読む殻。読み方を言い切れない殻は 'unknown'（引用符を見ずに、全部の区切りで切る）。 */
export type ChainShell = ShellKind | 'unknown';

/**
 * この機械で run_command が命令を渡す殻（`src/agent/shell-exec.ts` の `spawnPlan`）。
 *
 * Windows は、Node が `COMSPEC`（無ければ cmd.exe）に渡し、cmd.exe のときだけ `/d /s /c "命令"` の形にする
 * （Node 22.24.0 の lib/child_process.js の normalizeSpawnArguments）。`COMSPEC` がほかの殻を指していたら 'unknown'。
 */
export function shellHere(
  platform: NodeJS.Platform = process.platform, comspec: string | undefined = process.env.comspec,
): ChainShell {
  if (platform !== 'win32') return 'sh';
  return /^(?:.*\\)?cmd(?:\.exe)?$/i.test(comspec || 'cmd.exe') ? 'cmd' : 'unknown';
}

/** 繋ぎの記号。`2>&1` の `&` は繋ぎではないので、`>` の直後の `&` は除く。 */
const CHAIN = /\|\||&&|;|\n|\|(?!&)|(?<![>])&(?!&)/g;

/**
 * 繋いだ命令を、命令ごとに分ける。
 *
 * `&&` `||` `;` `|` `&` と改行で切る。引用符の中の `;` `|` `&` では切らない（殻が、引数の中の字として読む所。
 * 切っていたので、`node -e "const f = require('./a.js'); console.log(f(1))"` の後ろ半分を別の命令と読んで、
 * 走らせなかった。帳簿の B-126）。
 *
 * 引用符の中かどうかは、その殻（`/bin/sh` か cmd.exe。`shellHere`）の読み方で
 * 1 字ずつ読む。引用符の中と外を言い切れない形が在る命令は、引用符を見ずに、全部の区切りで切る（`quotedChars`）。
 * 改行は、引用符の中でも切る（cmd は行の終わりで命令を終える。sh の側も同じに揃える）。
 */
export function splitChain(command: string, shell: ChainShell = shellHere()): string[] {
  const quoted = quotedChars(command, shell);
  // 引用符の中の区切りを、区切りでない字に置き換えた写しで、切る場所を探す（長さは変えない。切り出すのは元の文字列から）
  let masked = command;
  if (quoted) {
    const chars = command.split('');
    for (let i = 0; i < chars.length; i += 1) {
      if (quoted[i] && (chars[i] === ';' || chars[i] === '|' || chars[i] === '&')) chars[i] = ' ';
    }
    masked = chars.join('');
  }
  const parts: string[] = [];
  let from = 0;
  CHAIN.lastIndex = 0;
  for (let m = CHAIN.exec(masked); m; m = CHAIN.exec(masked)) { // code-check: ignore RegExp の exec（命令は走らない）
    parts.push(command.slice(from, m.index));
    from = m.index + m[0].length;
  }
  parts.push(command.slice(from));
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/**
 * 字ごとに、引用符の中か。引用符の中と外を言い切れない形が在れば undefined（呼ぶ側は、引用符を見ずに切る）。
 *
 * 中と読んだ所の区切りは、頭の語を確かめずに通す。だから、殻が外と読む所を、中と読んではいけない。
 * 殻の読み方を 1 字ずつ追えるのは、引用符と、sh の外す字（`\`）だけの命令。次の形は追わずに、undefined を返す。
 *   sh:  注釈（`#`）とヒアドキュメント（`<<`）の中の引用符は、引用符ではない。bash の `$'…'` は、`\'` で閉じない。
 *        中で走る命令（`$( )` とバッククォート）は、中の引用符が入れ子になる
 *   cmd: `%名前%` は、読む前に置き換わる（中身に引用符が在ると、中と外が変わる）。`^` は、引用符の外で次の 1 字を外す。
 *        バッチファイル（npm や npx の入口）は、受け取った引数をもう 1 回読むので、1 回目に外した `^"` が 2 回目は引用符になり、
 *        1 回目は中だった `&` が、2 回目は外になる（`npm run x ^" "a & 別の命令"`）。`^` の在る命令は追わない
 */
function quotedChars(command: string, shell: ChainShell): boolean[] | undefined {
  if (shell === 'unknown') return undefined;
  const inside = new Array<boolean>(command.length).fill(false);
  if (shell === 'cmd') {
    if (command.includes('%') || command.includes('^')) return undefined;
    let quote = false;
    for (let i = 0; i < command.length; i += 1) {
      const c = command[i];
      // 行の終わりで、引用符は終わる
      if (c === '\n') { quote = false; continue; }
      if (quote) {
        if (c === '"') quote = false; else inside[i] = true;
        continue;
      }
      if (c === '"') quote = true;
    }
    return inside;
  }
  let quote: '' | "'" | '"' = '';
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = ''; else inside[i] = true;
      continue;
    }
    if (c === '`' || (c === '$' && command[i + 1] === '(')) return undefined;
    if (quote === '"') {
      // "…" の中の \ は、次の 1 字を外す（\" は、引用符を閉じない）
      if (c === '\\') {
        inside[i] = true;
        if (i + 1 < command.length) inside[i + 1] = true;
        i += 1;
        continue;
      }
      if (c === '"') quote = ''; else inside[i] = true;
      continue;
    }
    if (c === '\\') { i += 1; continue; }
    if (c === '#' || (c === '<' && command[i + 1] === '<') || (c === '$' && command[i + 1] === "'")) return undefined;
    if (c === "'" || c === '"') quote = c;
  }
  return inside;
}

async function runShell(
  command: string, cwd: string, timeoutMs: number, signal: AbortSignal,
  contextTokens?: number,
  historyTokens?: number,
) {
  const r = await execCommand(command, cwd, timeoutMs, signal);
  // **窓から決める。**8000 字の決め打ちだと、狭い窓では出力だけで溢れる。
  const room = contextTokens ? toolOutputBudget(contextTokens, undefined, historyTokens) : 8000;
  // 実行の側で頭を落としていたら、ここで切らなくても記号を付ける（コンテキストウィンドウが広いと記号が付かず、全部だと読まれていた）
  const shown = tailOf(r.output, room);
  const marked = r.truncatedHead && !shown.startsWith('...(前略)') ? `...(前略)\n${shown}` : shown;
  // 止めたときも、それまでの出力を添える（捨てていたので、次の依頼でどこまで進んだかをモデルが読めなかった）
  if (r.aborted) return fail(marked.trim() ? `中断されました。それまでの出力:\n${marked}` : '中断されました。');
  if (r.timedOut) return fail(`タイムアウト (${timeoutMs / 1000}秒): ${command}\n${marked}`);
  const body = `終了コード: ${r.code}\n${marked || '(出力なし)'}`;
  return r.code === 0 ? ok(body) : { content: body, isError: true };
}
