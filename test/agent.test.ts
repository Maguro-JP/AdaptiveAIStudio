/**
 * エージェントループの検証。
 * ツール呼び出しを返す偽のOpenAI互換サーバを相手に、
 * 「読む → 書く → 報告する」が一周するかを確認する。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFile, readFile } from 'node:fs/promises';
import { tempDir } from './tmp.ts';
import { join } from 'node:path';
import { OpenAiCompatibleProvider } from '../src/providers/openai-compatible.ts';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator } from '../src/core/orchestrator.ts';
import { Agent, type AgentEvent } from '../src/agent/loop.ts';
import { readFileTool, writeFileTool } from '../src/agent/tools/fs.ts';
import { createRunCommandTool } from '../src/agent/tools/shell.ts';
import type { ProviderMessage } from '../src/providers/contract.ts';

type Scripted =
  | { text: string }
  | { tool: string; args: unknown };

/**
 * 台本どおりに応答する偽モデル。1リクエストごとに次の手へ進む。
 *
 * 台本を使い切ったあとは最後の手を返し続ける。`repeat` を渡すと、
 * **末尾の N 手を順に繰り返す**（往復する堂々巡りを作るため）。
 */
async function scriptedServer(script: Scripted[], opts: { repeat?: number } = {}) {
  let turn = 0;
  const seen: unknown[] = [];
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"data":[{"id":"m"}]}');
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(JSON.parse(body || '{}'));
      const loop = opts.repeat ?? 1;
      const step = turn < script.length
        ? script[turn]!
        : script[script.length - loop + ((turn - script.length) % loop)]!;
      turn += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if ('text' in step) {
        // 決まり（system）に従うモデルとして振る舞う。終わりの合図を付ける。
        // 付けないと、**決まりに従わないモデル**だけを相手にした試験になる。
        const said = `${step.text}\nTASK_DONE\n`;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: said } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      } else {
        // 引数を2つに割って送り、分割組み立てを検証する
        const argstr = JSON.stringify(step.args);
        const half = Math.ceil(argstr.length / 2);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${turn}`, function: { name: step.tool, arguments: argstr.slice(0, half) } }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argstr.slice(half) } }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

async function runAgent(
  script: Scripted[],
  opts: { approve?: () => Promise<boolean>; repeat?: number; deniedCommands?: Set<string> } = {},
) {
  const server = await scriptedServer(script, opts.repeat ? { repeat: opts.repeat } : {});
  const root = await tempDir('aas-agent-');
  await writeFile(join(root, 'app.ts'), 'export const answer = 41;\n');
  try {
    const registry = new ProviderRegistry();
    registry.register(new OpenAiCompatibleProvider({
      id: 'local', baseUrl: server.baseUrl, locality: 'local',
    }));
    const agent = new Agent(new ChatOrchestrator(registry), {
      candidates: ['local:m'],
      system: 'test',
      tools: [readFileTool, writeFileTool, createRunCommandTool({})],
      root,
      maxTurns: 10,
      approve: opts.approve ?? (async () => true),
      ...(opts.deniedCommands ? { deniedCommands: opts.deniedCommands } : {}),
    });
    const history: ProviderMessage[] = [{ role: 'user', content: '42に直して' }];
    const events: AgentEvent[] = [];
    for await (const ev of agent.run(history, new AbortController().signal)) events.push(ev);
    return { events, root, history, seen: server.seen };
  } finally {
    await server.close();
  }
}

describe('エージェントループ', () => {
  test('読む→書く→報告 が一周し、ファイルが実際に変わる', async () => {
    const { events, root } = await runAgent([
      { tool: 'read_file', args: { path: 'app.ts' } },
      { tool: 'write_file', args: { path: 'app.ts', content: 'export const answer = 42;\n' } },
      { text: '42に修正しました。' },
    ]);

    const names = events.filter((e) => e.type === 'toolStart').map((e) => e.call.name);
    assert.deepEqual(names, ['read_file', 'write_file']);

    assert.equal(await readFile(join(root, 'app.ts'), 'utf8'), 'export const answer = 42;\n');

    const finished = events.at(-1);
    assert.equal(finished?.type, 'finished');
    assert.equal(finished.reason, 'completed');
  });

  test('本文に書かれた呼び出しでも道具が動き、生の JSON は表に出ない', async () => {
    // 1B級のモデルは、呼び出しの枠を使わず本文へ書いてしまうことがある。
    const { events, root } = await runAgent([
      { text: '直します。<tool_call>{"name":"write_file","arguments":'
        + '{"path":"app.ts","content":"export const answer = 42;\n"}}</tool_call>' },
      { text: '直しました。' },
    ]);

    const names = events.filter((e) => e.type === 'toolStart').map((e) => e.call.name);
    assert.deepEqual(names, ['write_file'], '本文の呼び出しが道具として動いていない');
    assert.equal(await readFile(join(root, 'app.ts'), 'utf8'), 'export const answer = 42;\n');

    const shown = events.filter((e) => e.type === 'thinking').map((e) => e.delta).join('');
    assert.equal(shown.includes('tool_call'), false, `生の JSON が画面へ出ている: ${shown}`);
    assert.equal(shown.includes('{'), false, `生の JSON が画面へ出ている: ${shown}`);
    assert.ok(shown.includes('直します。'), '本文まで消してしまっている');

    assert.ok(events.some((e) => e.type === 'salvaged' && e.name === 'write_file'),
      '拾ったことを黙っている');
  });

  test('本文に書かれた XML の形の呼び出しは、ツールの定義の型で引数を読む（数は数、文字は書いたまま）', async () => {
    const { events, root } = await runAgent([
      { text: '<tool_call>\n<function=read_file>\n<parameter=path>\napp.ts\n</parameter>\n<parameter=limit>\n20\n</parameter>\n</function>\n</tool_call>' },
      { text: '<tool_call>\n<function=write_file>\n<parameter=path>\napp.ts\n</parameter>\n<parameter=content>\n"42"\n</parameter>\n</function>\n</tool_call>' },
      { text: '直しました。' },
    ]);
    const called = events.filter((e) => e.type === 'toolStart').map((e) => e.call.args);
    assert.deepEqual(called, [{ path: 'app.ts', limit: 20 }, { path: 'app.ts', content: '"42"' }]);
    assert.equal(await readFile(join(root, 'app.ts'), 'utf8'), '"42"');
  });

  test('呼び出しでない JSON は、そのまま本文として見せる', async () => {
    const { events } = await runAgent([{ text: '既定は {"temperature": 0.2} です。' }]);
    const shown = events.filter((e) => e.type === 'thinking').map((e) => e.delta).join('');
    // 合図は抜いて見せる。合図の前の改行までは残る（本文の一部）。
    assert.equal(shown.trimEnd(), '既定は {"temperature": 0.2} です。');
    assert.ok(!shown.includes('TASK_DONE'), `合図を画面に出している: ${shown}`);
    assert.equal(events.filter((e) => e.type === 'toolStart').length, 0);
  });

  test('ツールを呼ばなければ即完了する', async () => {
    const { events } = await runAgent([{ text: 'すでに正しいので変更不要です。' }]);
    assert.equal(events.filter((e) => e.type === 'toolStart').length, 0);
    const last = events.at(-1);
    assert.equal(last?.type, 'finished');
    assert.equal(last.reason, 'completed');
  });

  test('承認を拒否するとファイルは変わらず、モデルにその旨が返る', async () => {
    const { events, root } = await runAgent([
      { tool: 'write_file', args: { path: 'app.ts', content: 'destroyed' } },
      { text: '拒否されたので中止します。' },
    ], { approve: async () => false });

    assert.equal(await readFile(join(root, 'app.ts'), 'utf8'), 'export const answer = 41;\n');
    const end = events.find((e) => e.type === 'toolEnd');
    assert.equal(end?.isError, true);
    assert.match(end.result, /拒否/);
  });

  test('断った命令をもう一度求めたら、聞き直さずに短く書いて終える（check-user の node glob.js）', async () => {
    let asked = 0;
    const { events } = await runAgent([
      { tool: 'run_command', args: { command: 'node glob.js' } }, // 以降ずっと同じ手を返す
    ], { approve: async () => { asked += 1; return false; } });
    assert.equal(asked, 1, `断った命令をもう一度聞いた: ${asked} 回`);
    const last = events.at(-1);
    assert.equal(last?.type, 'finished');
    // 断られて打ち切っただけで、モデルは終わったと言っていない。済んだ（completed）と返すと、呼ぶ側が片づいたと扱う（B-039）
    assert.equal(last.reason, 'noProgress');
    // 呼ぶ側が、続きを自分から始めないための合図（続きの回は断った覚えを持たず、同じ命令をまた聞く）
    assert.equal(last.denied, true);
    assert.match(last.detail ?? '', /断った命令/);
  });

  // 確かめが落ちて直させる回は、作る回とは別の run になる。覚えを run ごとに作り直していたので、断った命令の許可をまた聞いていた（B-077）
  test('断った命令の覚えを渡せば、次の run でも聞き直さずに終える。渡さない run は、今までどおり 1 回は聞く', async () => {
    let asked = 0;
    const deniedCommands = new Set<string>();
    const approve = async (): Promise<boolean> => { asked += 1; return false; };
    const first = await runAgent([
      { tool: 'run_command', args: { command: 'node glob.js' } },
      { text: '断られたので、ここまでにします。' },
    ], { approve, deniedCommands });
    assert.equal(first.events.at(-1)?.type, 'finished');
    assert.equal(asked, 1);
    assert.deepEqual([...deniedCommands], ['node glob.js']);

    const second = await runAgent([{ tool: 'run_command', args: { command: 'node glob.js' } }], { approve, deniedCommands });
    assert.equal(asked, 1, `次の run で、断った命令をもう一度聞いた: ${asked} 回`);
    const last = second.events.at(-1);
    assert.equal(last?.type, 'finished');
    assert.equal(last.reason, 'noProgress');
    assert.equal(last.denied, true);

    await runAgent([{ tool: 'run_command', args: { command: 'node glob.js' } }], { approve });
    assert.equal(asked, 2, '覚えを渡していない run が、聞かずに終えた');
  });

  test('未知のツールはエラーとして返し、ループは止まらない', async () => {
    const { events } = await runAgent([
      { tool: 'delete_everything', args: {} },
      { text: '使えないツールでした。' },
    ]);
    const end = events.find((e) => e.type === 'toolEnd');
    assert.equal(end?.isError, true);
    assert.match(end.result, /未知のツール/);
    const last = events.at(-1);
    assert.equal(last?.type, 'finished');
    assert.equal(last.reason, 'completed');
  });

  test('同じ操作を3回繰り返すと堂々巡りとして止める', async () => {
    const { events } = await runAgent([
      { tool: 'read_file', args: { path: 'app.ts' } }, // 以降ずっと同じ手を返す
    ]);
    const finished = events.at(-1);
    assert.equal(finished?.type, 'finished');
    assert.equal(finished.reason, 'noProgress');
  });

  /**
   * **1 手の繰り返ししか見ていなかった。**
   *
   * 直近 3 回が同じ呼び出しなら止める形だったので、`read_file(a)` を延々と
   * 繰り返すのは捕まる。けれど `read_file(a)` → `write_file(b)` →
   * `read_file(a)` → … の往復は**一度も捕まらない。**引数まで同じ手を
   * 行き来しているので返ってくるものも毎回同じで、進んでいないのに
   * ターンの上限まで回り続ける。行き詰まりで一番よく見る形が素通りだった。
   */
  test('**2手で往復していても、堂々巡りとして止める**', async () => {
    const { events } = await runAgent([
      { tool: 'read_file', args: { path: 'app.ts' } },
      { tool: 'write_file', args: { path: 'app.ts', content: 'export const answer = 41;\n' } },
    ], { repeat: 2 });
    const finished = events.at(-1);
    assert.equal(finished?.type, 'finished');
    assert.equal(finished.reason, 'noProgress', `止まっていません: ${finished.reason}`);
    assert.match(finished.detail ?? '', /2 手/);
  });

  test('ツール定義がモデルへ渡り、ツール結果が履歴に積まれる', async () => {
    const { seen, history } = await runAgent([
      { tool: 'read_file', args: { path: 'app.ts' } },
      { text: '確認しました。' },
    ]);
    const first = seen[0] as { tools?: Array<{ function: { name: string } }> };
    assert.ok(first.tools?.some((t) => t.function.name === 'read_file'));

    const second = seen[1] as { messages: Array<{ role: string; tool_call_id?: string }> };
    assert.ok(second.messages.some((m) => m.role === 'tool' && m.tool_call_id));

    assert.ok(history.some((m) => m.role === 'tool'));
  });
});

describe('断った命令と、書けなかった書き込みの出し直し（Issue #261 の 2026-12-07-0120）', () => {
  test('出力に断りの文言を含むだけの成功した命令は、断った命令として数えない', async () => {
    let asked = 0;
    const command = 'echo 利用者がコマンド実行を拒否しました';
    const { events } = await runAgent([
      { tool: 'run_command', args: { command } },
      { tool: 'run_command', args: { command } },
      { text: '終わりました。' },
    ], { approve: async () => { asked += 1; return true; } });
    assert.equal(asked, 2, `成功した命令を断った命令として扱い、二度目を聞かずに終えた: ${asked} 回`);
    const last = events.at(-1);
    assert.equal(last?.type, 'finished');
    assert.doesNotMatch(last.detail ?? '', /断った命令/);
  });

  test('断られて書けなかった書き込みを、合図の行を付けて出し直したら、もう一度書きに行く', async () => {
    let asked = 0;
    const { root } = await runAgent([
      { tool: 'write_file', args: { path: 'app.ts', content: 'export const answer = 42;\n' } },
      { tool: 'write_file', args: { path: 'app.ts', content: 'export const answer = 42;\n// TASK_DONE\n' } },
      { text: '直しました。' },
    ], { approve: async () => { asked += 1; return asked > 1; } });
    assert.equal(await readFile(join(root, 'app.ts'), 'utf8'), 'export const answer = 42;\n', '書けなかった書き込みを実行済みとして捨てた');
  });
});
