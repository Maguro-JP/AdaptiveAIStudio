/**
 * 頼みが指している外の相手が、立ち上げの途中なら、繋がるのを待ってから始める（B-130）。
 *
 * 外の相手（MCP）は、待たずに起こす（`src/core/mcp-setup.ts`）。最初の頼みが、繋がる前に始まると、その回だけツールが無い。
 * 本物の GitHub で通した回（2027-01-02）。札を繋いだ直後に issue を 1 件訊いたら、繋がる 1 秒前に始まり、
 * モデルは GitHub のツールを持たないまま、`fetch_url` で API を見に行こうとして、「アクセスが許可されていない」と答えた。
 * その間、設定の画面は「つながりませんでした: 理由は不明」と出していた（途中という状態を、本体も画面も持っていなかった）。
 *
 * その相手を指している頼みだけは、立ち上げが終わるのを待つ。ほかの頼みは、今までどおり待たせない。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { until } from './until.ts';
import { startFakeServer } from './fake-server.ts';
import { mcpStateText } from '../src/ui/web/mcp-state.js';

const dir = await tempDir('aas-mcp-wait-');
process.env.AAS_HOME = dir;
process.env.AAS_STATE_DIR = join(dir, 'state');
const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');
const { startMcpServers, isStarting, whenStarted } = await import('../src/core/mcp-setup.ts');
const { McpClient } = await import('../src/mcp/client.ts');

/** 名乗り（initialize）に、`waitMs` たってから答える相手。ツールは `get_issue` の 1 つ。 */
const slow = join(dir, 'slow.mjs');
await writeFile(slow, [
  "import { createInterface } from 'node:readline';",
  'const waitMs = Number(process.argv[2] ?? 0);',
  "const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
  "createInterface({ input: process.stdin }).on('line', (line) => {",
  '  const msg = JSON.parse(line);',
  "  if (msg.method === 'initialize') setTimeout(() => say({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18' } }), waitMs);",
  "  else if (msg.method === 'tools/list') say({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'get_issue', description: 'issue を読む',",
  "    inputSchema: { type: 'object', properties: { issue_number: { type: 'number' } }, required: ['issue_number'] } }] } });",
  '});',
].join('\n'), 'utf8');
/** 名乗りに答えない相手。 */
const mute = join(dir, 'mute.mjs');
await writeFile(mute, 'setInterval(() => {}, 1000);\n', 'utf8');

interface McpRow { running: boolean; starting?: boolean; tools: number; failure: string | null; tried: boolean }

/** 本体を立てる。外の相手は `github` の名前で 1 つ（GitHub を訊く頼みが、この相手を指す）。 */
async function boot(spec: Record<string, unknown>) {
  const fake = await startFakeServer({ kind: 'stream', text: '調べました。\nTASK_DONE\n' });
  const server = new UiServer({
    port: 0,
    updateRoot: dir,
    config: {
      ...DEFAULT_CONFIG,
      providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: fake.baseUrl, locality: 'local', models: ['m'] }],
      candidates: ['local:m'],
      runtime: { kind: 'ollama' },
      agent: { root: dir, approval: 'auto', verify: { enabled: false } },
      initiative: { enabled: false },
      mcp: { servers: { github: spec } },
    } as never,
  });
  const base = (await server.start()).replace(/\/$/, '');
  const json = async <T>(r: Response): Promise<T> => await r.json() as T;
  const send = async (text: string): Promise<void> => {
    const sent = await json<{ accepted?: boolean }>(await fetch(`${base}/api/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
    }));
    assert.equal(sent.accepted, true, JSON.stringify(sent));
  };
  const idle = async (): Promise<boolean> =>
    (await json<{ runningAll: string[] }>(await fetch(`${base}/api/conversations`))).runningAll.length === 0;
  /** モデルに届いた、ツールつきの最初の要求の、ツールの名前。 */
  const toolsSent = (): string[] => {
    const withTools = (fake.bodies as Array<{ tools?: Array<{ function?: { name?: string } }> }>).find((b) => (b.tools?.length ?? 0) > 0);
    return (withTools?.tools ?? []).map((t) => t.function?.name ?? '');
  };
  /** 頼みを送り、その回が終わるまで待つ。 */
  const ask = async (text: string): Promise<string[]> => {
    await send(text);
    await until(async () => fake.requests > 0 && await idle(), '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
    return toolsSent();
  };
  const mcp = async (): Promise<McpRow> => (await json<{ servers: McpRow[] }>(await fetch(`${base}/api/mcp`))).servers[0]!;
  const logs = async (): Promise<string[]> =>
    (await json<{ lines: Array<{ text: string }> }>(await fetch(`${base}/api/logs`))).lines.map((l) => l.text);
  const abort = async (): Promise<void> => { await fetch(`${base}/api/abort`, { method: 'POST' }); };
  const stop = async (): Promise<void> => { await server.stop(); await fake.close(); };
  return { fake, send, idle, ask, mcp, logs, abort, stop };
}

describe('立ち上げの途中かどうかを、相手ごとに言える', () => {
  test('**起こした直後は途中で、終わりを待てる**（待ったあとは、繋がっている）', async () => {
    const [c] = await startMcpServers({ mcp: { servers: { github: { command: process.execPath, args: [slow, '300'] } } } } as never);
    try {
      assert.equal(isStarting(c!), true, '起こした直後なのに、途中だと言っていない');
      await whenStarted(c!);
      assert.equal(isStarting(c!), false, '終わったのに、途中のまま');
      assert.equal(c!.running, true, `繋がっていない: ${c!.failure}`);
    } finally { c!.stop(); }
  });

  test('繋がらなかった相手も、立ち上げが終われば、途中ではない（いつまでも待たせない）', async () => {
    const [c] = await startMcpServers({
      mcp: { servers: { github: { command: process.execPath, args: [mute], startupTimeoutMs: 300 } } },
    } as never);
    try {
      assert.equal(isStarting(c!), true, '前提: 起こした直後は途中');
      await whenStarted(c!);
      assert.equal(isStarting(c!), false);
      assert.equal(c!.running, false);
      assert.ok(c!.failure, '繋がらなかった理由が無い');
    } finally { c!.stop(); }
  });

  test('止める合図が出たら、立ち上げが終わる前でも、待つのをやめる', async () => {
    const [c] = await startMcpServers({
      mcp: { servers: { github: { command: process.execPath, args: [mute], startupTimeoutMs: 20_000 } } },
    } as never);
    try {
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 100).unref();
      await whenStarted(c!, ac.signal);
      assert.equal(isStarting(c!), true, '止めたから返っただけで、立ち上げは終わっていない');
      // もう止まっている合図を渡したら、すぐ返る
      await whenStarted(c!, ac.signal);
    } finally { c!.stop(); }
  });

  test('ツールを本体に足す所で落ちても、途中の合図は外れ、理由を記録に言う（黙って残さない）', async () => {
    const said: string[] = [];
    const [c] = await startMcpServers(
      { mcp: { servers: { github: { command: process.execPath, args: [slow, '50'] } } } } as never,
      (level, text) => { said.push(`${level}: ${text}`); },
      () => { throw new Error('足せません'); },
    );
    try {
      await whenStarted(c!);
      assert.equal(isStarting(c!), false, '落ちたあと、途中のまま（その相手を指す頼みが、始まらなくなる）');
      assert.ok(said.some((t) => /^warn: 外のツールを起こす途中で落ちました: github — 足せません/.test(t)), said.join(' / '));
    } finally { c!.stop(); }
  });

  test('ここで起こしていない相手は、途中ではない。待っても、すぐ返る（対）', async () => {
    const c = new McpClient('github', { command: process.execPath, args: [mute] });
    assert.equal(isStarting(c), false);
    await whenStarted(c);
  });
});

describe('頼みが指している外の相手が、立ち上げの途中のとき', () => {
  test('**繋がるのを待ってから始める**（モデルに、その相手のツールが届く）', async () => {
    const app = await boot({ command: process.execPath, args: [slow, '700'] });
    try {
      const tools = await app.ask('GitHub の issue 7 の題を教えて');
      assert.ok(tools.includes('github__get_issue'),
        `繋がる前に始めたので、GitHub のツールがモデルに届いていない: ${tools.join(', ')}`);
      assert.ok((await app.logs()).some((t) => /github に繋いでいる途中です/.test(t)), '待っていることを、記録に言っていない');
    } finally { await app.stop(); }
  });

  test('**その相手を指していない頼みは、待たせない**（対）', async () => {
    // 名乗りに答えない相手。立ち上げが終わる（時間切れ）まで 20 秒かかる。待つ作りなら、頼みが終わる前に、立ち上げが終わっている
    const app = await boot({ command: process.execPath, args: [mute], startupTimeoutMs: 20_000 });
    try {
      const tools = await app.ask('足し算の関数を sum.js に書いて');
      assert.ok(tools.length > 0, '前提: 作業の形の頼みで、ツールが届いている');
      assert.ok(!tools.some((t) => t.startsWith('github__')), tools.join(', '));
      const now = await app.mcp();
      assert.equal(now.failure, null, `GitHub を指していない頼みが、相手の立ち上げが終わるまで待たされた: ${now.failure}`);
      assert.ok(!(await app.logs()).some((t) => /繋いでいる途中です/.test(t)), '待っていないのに、待つと言っている');
    } finally { await app.stop(); }
  });

  test('繋がらなかった相手を指す頼みは、立ち上げが終わったら、ツールなしで始まる（止まったままにしない）', async () => {
    const app = await boot({ command: process.execPath, args: [mute], startupTimeoutMs: 600 });
    try {
      const tools = await app.ask('GitHub の issue 7 の題を教えて');
      assert.ok(tools.length > 0, '頼みが、モデルに届いていない');
      assert.ok(!tools.some((t) => t.startsWith('github__get_')), tools.join(', '));
      const now = await app.mcp();
      assert.ok(now.failure, '立ち上げが終わる前に、頼みが終わっている（待っていない）');
    } finally { await app.stop(); }
  });

  test('**■ で止めたら、立ち上げの時間切れを待たずに終わる**', async () => {
    const app = await boot({ command: process.execPath, args: [mute], startupTimeoutMs: 20_000 });
    try {
      await app.send('GitHub の issue 7 の題を教えて');
      await until(async () => (await app.logs()).some((t) => /繋いでいる途中です/.test(t)), '待ち始める', { timeoutMs: 10_000, everyMs: 50 });
      const started = Date.now();
      await app.abort();
      await until(app.idle, '止めたのに、頼みが終わらない', { timeoutMs: 10_000, everyMs: 50 });
      assert.ok(Date.now() - started < 10_000, '止めたのに、立ち上げの時間切れまで待っている');
      // 止めた回の作業（ツールつきの要求）は、モデルへ送らない。回のあとの、指摘かどうかの判じ（ツール無し）は、止めた回でも走る
      const work = (app.fake.bodies as Array<{ messages?: Array<{ content?: unknown }>; tools?: unknown[] }>)
        .filter((b) => (b.tools?.length ?? 0) > 0)
        .map((b) => String(b.messages?.at(-1)?.content ?? '').slice(0, 80));
      assert.deepEqual(work, [], '止めたあとに、作業をモデルへ送っている');
    } finally { await app.stop(); }
  });
});

describe('繋いでいる途中を、繋がらなかったと言わない', () => {
  test('**立ち上げの途中の相手は、一覧に「途中」と出る**（終わったら、途中ではない）', async () => {
    const app = await boot({ command: process.execPath, args: [slow, '1500'] });
    try {
      // 本体を組むのは、頼まれたとき。GitHub を指していない頼みで組んで、その間の一覧を読む
      await app.send('足し算の関数を sum.js に書いて');
      await until(async () => (await app.mcp()).tried, '本体が組まれる', { timeoutMs: 10_000, everyMs: 20 });
      const during = await app.mcp();
      assert.equal(during.tools, 0, '前提: まだ繋がっていない（ツールが無い）');
      assert.equal(during.starting, true, '立ち上げの途中なのに、途中だと出していない');
      await until(async () => (await app.mcp()).tools === 1, '繋がる', { timeoutMs: 10_000, everyMs: 50 });
      const after = await app.mcp();
      assert.equal(after.starting, false, '繋がったのに、途中のまま');
      assert.equal(after.running, true);
      await until(app.idle, '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
    } finally { await app.stop(); }
  });

  const row = { command: 'https://example.com/mcp', enabled: true, canRun: true, running: false, tools: 0, withheld: 0, failure: null, hint: null, tried: true };

  test('**途中の相手を「つながりませんでした: 理由は不明」と言わない**', () => {
    const text = mcpStateText({ ...row, starting: true });
    assert.doesNotMatch(text, /つながりませんでした|理由は不明/, text);
    assert.match(text, /つないでいる途中です/, text);
  });

  test('試して駄目だった相手は、理由を添えて、繋がらなかったと言う（対）', () => {
    assert.equal(mcpStateText({ ...row, failure: '401 Unauthorized', hint: 'トークンを入れ直してください' }),
      'つながりませんでした: 401 Unauthorized（トークンを入れ直してください）');
  });

  test('ほかの状態の文は、今までどおり', () => {
    assert.equal(mcpStateText({ ...row, enabled: false, starting: true }), '切ってあります');
    assert.equal(mcpStateText({ ...row, command: 'npx -y x', canRun: false }), 'その命令がありません: npx');
    assert.equal(mcpStateText({ ...row, running: true, tools: 13, withheld: 35 }), 'つながっています（ツール 13 件。ほか 35 件は渡していません）');
    assert.equal(mcpStateText({ ...row, running: true, tools: 2 }), 'つながっています（ツール 2 件）');
    assert.equal(mcpStateText({ ...row, tried: false }), '次の依頼のときに立ち上がります');
  });

  test('手元で立ち上げる相手は、名乗りが済む前から「動いている」。途中のあいだは、つながっているとも言わない', () => {
    const text = mcpStateText({ ...row, command: 'node server.js', running: true, starting: true });
    assert.doesNotMatch(text, /つながっています/, text);
    assert.match(text, /つないでいる途中です/, text);
  });
});
