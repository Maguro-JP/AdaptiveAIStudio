/**
 * GitHub を繋いだ直後に、繋がったか・なぜ駄目か・次に何をするかを返す。
 *
 * 画面は、設定に書いて「次の依頼のときから使えます」と言うだけだった。トークンが違っても、足りなくても同じ文で、
 * 分かるのは次に頼んだときだった。相手は手元に立てた偽の GitHub（scripts/fake-github.mjs）。本物の GitHub とトークンは使わない。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { startFakeGithub, type FakeGithub } from '../scripts/fake-github.mjs';
import { githubMcpUrl, specFrom, findEntry, GITHUB_TOKEN_HINT } from '../src/mcp/catalog.ts';
import { bundledGithubServer } from '../src/core/github-mcp.ts';
import { canRun } from '../src/core/which.ts';

const GOOD = 'aas-test-good-7f3a9c1e5b2d48601234';
const BAD = 'aas-test-wrong-2c4e6a8b0d1f35795678';

const home = await tempDir('aas-ghconn-');
process.env.AAS_HOME = home;
process.env.AAS_STATE_DIR = home;
process.env.AAS_CONFIG = join(home, 'aas.config.json');
delete process.env.GITHUB_TOKEN;

const fake: FakeGithub = await startFakeGithub({ token: GOOD, leaky: true });
process.env.AAS_GITHUB_MCP_URL = fake.url;

const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');
const { connectHint, probeService } = await import('../src/core/mcp-connect.ts');

let srv: InstanceType<typeof UiServer>;
let url = '';
before(async () => {
  srv = new UiServer({ port: 0, config: { ...DEFAULT_CONFIG } });
  url = (await srv.start()).replace(/\/$/, '');
});
after(async () => { await srv.stop(); await fake.close(); });

type Answer = {
  missing: Array<{ env: string }>; notes: string[]; note?: string;
  test?: { ok: boolean; tools?: number; remote: boolean; failure?: string; hint?: string };
};
async function connect(body: Record<string, unknown>): Promise<{ status: number; body: Answer; raw: string }> {
  const r = await fetch(`${url}/api/mcp/connect`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const raw = await r.text();
  return { status: r.status, body: JSON.parse(raw) as Answer, raw };
}

describe('繋ぎ先を替える口（AAS_GITHUB_MCP_URL）', () => {
  test('https と、自分の機械の http だけを受ける', () => {
    assert.equal(githubMcpUrl({ AAS_GITHUB_MCP_URL: 'https://example.com/mcp/' }), 'https://example.com/mcp/');
    assert.equal(githubMcpUrl({ AAS_GITHUB_MCP_URL: 'http://127.0.0.1:4000/mcp/' }), 'http://127.0.0.1:4000/mcp/');
    assert.equal(githubMcpUrl({ AAS_GITHUB_MCP_URL: 'http://localhost:4000/mcp/' }), 'http://localhost:4000/mcp/');
    // トークンを載せて出る先。よその機械への http・読めない綴り・名前とトークン入りの綴りは、無かったことにする
    for (const bad of ['http://example.com/mcp/', 'http://127.0.0.1.example.com/mcp/', 'ftp://127.0.0.1/', 'mcp', '', 'https://u:p@example.com/']) {
      assert.equal(githubMcpUrl({ AAS_GITHUB_MCP_URL: bad }), undefined, bad);
    }
    assert.equal(githubMcpUrl({}), undefined);
  });

  test('替わるのは GitHub の遠くの繋ぎ先だけ', () => {
    assert.equal(specFrom(findEntry('github')!).url, fake.url);
    // 手元で動かす道と、ほかの繋ぎ先は変えない
    assert.equal(specFrom(findEntry('github-local')!).url, undefined);
    assert.equal(specFrom(findEntry('playwright')!).url, undefined);
  });
});

describe('繋がらなかった理由から、次の手を言う', () => {
  const remote = { url: 'https://api.githubcopilot.com/mcp/' };
  test('トークンが違う・権限が足りない・外へ出られない、を言い分ける', () => {
    assert.match(connectHint('401 Unauthorized: bad credentials', remote) ?? '', /トークンが違うか、期限が切れています/);
    assert.match(connectHint('403 Forbidden', remote) ?? '', /権限/);
    assert.match(connectHint('繋がりません: fetch failed', remote) ?? '', /api\.githubcopilot\.com へ出られません/);
    assert.match(connectHint('10000ms で返事がありませんでした（initialize）。相手の側では実行されたかもしれません', remote) ?? '', /返事が来ませんでした/);
    assert.match(connectHint('その命令がありません: npx', { command: 'npx' }) ?? '', /起こせません/);
  });
  test('**本物の相手が返した文で、トークンの形でない値と、通らないトークンを言い分ける**', () => {
    // 2027-01-02 に、本物の https://api.githubcopilot.com/mcp/ へ、形の違う値と、形だけ合った作り物の値を出して、返った文
    const malformed = '400 Bad Request: bad request: Authorization header is badly formatted';
    const rejected = '401 Unauthorized: unauthorized: token authentication failed';
    assert.match(connectHint(malformed, remote) ?? '', /トークンの形ではありません/);
    assert.match(connectHint(rejected, remote) ?? '', /トークンが違うか、期限が切れています/);
    assert.equal(connectHint('400 Bad Request: unknown tool', remote), undefined, '別の 400 にまで、トークンの手を言っている');
  });
  test('分からない理由には、手を作らない', () => {
    assert.equal(connectHint('理由は不明', remote), undefined);
  });
});

describe('繋いだ直後に確かめる', () => {
  test('トークンが無いと、試さずに、足りないと言う', async () => {
    const before = fake.requests.length;
    const got = await connect({ id: 'github', verify: true });
    assert.equal(got.status, 200, got.raw);
    assert.deepEqual(got.body.missing.map((m) => m.env), ['GITHUB_TOKEN']);
    assert.equal(got.body.test, undefined, '足りないと分かっているのに試している');
    assert.equal(fake.requests.length, before, 'トークンなしで相手に届いている');
  });

  test('違うトークンは、理由と手を返す。相手がトークンを書いて返しても、値は出さない', async () => {
    const got = await connect({ id: 'github', verify: true, secrets: { GITHUB_TOKEN: BAD } });
    assert.equal(got.status, 200, got.raw);
    assert.equal(got.body.test?.ok, false);
    assert.match(got.body.test?.failure ?? '', /^401/);
    assert.match(got.body.test?.hint ?? '', /トークンが違うか、期限が切れています/);
    // 偽の相手は、断る本文に受け取ったトークンをそのまま書く
    assert.ok(fake.requests.some((r) => r.auth === `Bearer ${BAD}`), '違うトークンが相手に届いていない（試していない）');
    assert.ok(!got.raw.includes(BAD), `返事にトークンが出ている: ${got.raw}`);
  });

  test('正しいトークンは、繋がったことと、ツールの数を返す', async () => {
    const got = await connect({ id: 'github', verify: true, secrets: { GITHUB_TOKEN: GOOD } });
    assert.equal(got.status, 200, got.raw);
    assert.deepEqual(got.body.missing, []);
    // 偽の相手は 5 つ持っていて、そのうち 1 つ（merge_pull_request）は、本体が既定では配らない（src/mcp/tool-sets.ts）
    assert.equal(fake.tools.length, 5);
    assert.deepEqual(got.body.test, { ok: true, tools: 4, remote: true, withheld: 1 });
    assert.ok(!got.raw.includes(GOOD), '返事にトークンが出ている');
  });

  test('**設定に手で書いた tools は、繋ぎ直しても残り、その場の確かめにも効く**', async () => {
    const path = process.env.AAS_CONFIG!;
    type Saved = { mcp: { servers: Record<string, Record<string, unknown>> } };
    const config = JSON.parse(await readFile(path, 'utf8')) as Saved;
    config.mcp.servers.github!.tools = ['*'];
    await writeFile(path, JSON.stringify(config, null, 2));
    try {
      const got = await connect({ id: 'github', verify: true, secrets: { GITHUB_TOKEN: GOOD } });
      // `*` は全部。押した答えが「4 件に絞っています」と言うと、設定に書いたことと食い違う（効くのは立ち上げ直したあと、になる）
      assert.deepEqual(got.body.test, { ok: true, tools: 5, remote: true }, '設定の tools が、押した答えの確かめに効いていない');
      const saved = JSON.parse(await readFile(path, 'utf8')) as Saved;
      assert.deepEqual(saved.mcp.servers.github!.tools, ['*'], '繋ぎ直しで、設定の tools が消えた');
    } finally {
      // あとの試験は、既定の組で見る
      const back = JSON.parse(await readFile(path, 'utf8')) as Saved;
      delete back.mcp.servers.github!.tools;
      await writeFile(path, JSON.stringify(back, null, 2));
    }
  });

  test('verify を付けなければ、今までどおり書くだけ（相手に届かない）', async () => {
    const before = fake.requests.length;
    const got = await connect({ id: 'github' });
    assert.equal(got.status, 200, got.raw);
    assert.equal(got.body.test, undefined);
    assert.equal(fake.requests.length, before);
  });

  test('確かめたあとは止める（起こした相手を残さない）', async () => {
    // 手元で起こす相手。起きたときに自分の pid を書き、名乗りとツールの一覧にだけ答える
    const dir = await tempDir('aas-ghprobe-');
    const script = join(dir, 'pid-mcp.mjs');
    const pidFile = join(dir, 'pid');
    await writeFile(script, [
      "import { writeFileSync } from 'node:fs';",
      'writeFileSync(process.argv[2], String(process.pid));',
      "let buf = '';",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', (c) => {",
      '  buf += c;',
      "  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {",
      '    const line = buf.slice(0, i).trim();',
      '    buf = buf.slice(i + 1);',
      '    if (!line) continue;',
      '    const m = JSON.parse(line);',
      '    if (m.id === undefined) continue;',
      "    const result = m.method === 'initialize'",
      "      ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'pid', version: '0' } }",
      "      : m.method === 'tools/list' ? { tools: [{ name: 'noop', description: 'x', inputSchema: { type: 'object', properties: {} } }] } : {};",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');",
      '  }',
      '});',
    ].join('\n'));
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    let pid = 0;
    try {
      const got = await probeService('pid', { command: process.execPath, args: [script, pidFile], startupTimeoutMs: 30_000 });
      assert.deepEqual(got, { ok: true, tools: 1, remote: false });
      pid = Number(await readFile(pidFile, 'utf8'));
      assert.ok(pid > 0, '相手が起きていない');
      // 止める合図は出してある。相手が終わるまで待つ（上限 15 秒）
      const until = Date.now() + 15_000;
      while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
      assert.equal(alive(pid), false, '確かめたあとも、起こした相手が動いている');
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });

  test('起こす途中で投げても「理由は不明」に丸めず、投げた中身を返す。渡したトークンは伏せる', async () => {
    // start() は投げない作り。それでも投げたとき（作りの誤り）に、理由を捨てて「理由は不明」と言っていた。
    // 投げさせる口は無いので、渡す名前の表を、最初に読まれたときだけ投げる形にする（2 回目からは名前を返す）
    const KEY = 'aas-probe-key-5e8d2b7c91a4';
    process.env.AAS_PROBE_TEST_KEY = KEY;
    let reads = 0;
    const envFrom = {
      get TOKEN(): string {
        reads += 1;
        if (reads === 1) throw new Error(`読めませんでした（${KEY}）`);
        return 'AAS_PROBE_TEST_KEY';
      },
    };
    try {
      const got = await probeService('throws', { command: process.execPath, envFrom });
      assert.equal(got.ok, false);
      assert.match(got.failure ?? '', /^立ち上げの途中で落ちました: 読めませんでした/);
      assert.ok(!(got.failure ?? '').includes(KEY), `理由にトークンが出ている: ${got.failure}`);
      assert.match(got.failure ?? '', /\[伏せ字\]/);
    } finally {
      delete process.env.AAS_PROBE_TEST_KEY;
    }
  });
});

describe('カタログが、トークンの作り方と権限を返す', () => {
  test('GitHub の札に、作る場所・権限・作る頁がある', async () => {
    const d = await (await fetch(`${url}/api/mcp/catalog`)).json() as {
      entries: Array<{ id: string; needsNpx: boolean; secrets: Array<{ env: string; where: string | null; hint: string | null }> }>;
    };
    for (const id of ['github', 'github-local']) {
      const sec = d.entries.find((e) => e.id === id)?.secrets[0];
      assert.equal(sec?.hint, GITHUB_TOKEN_HINT, id);
      assert.equal(sec?.where, 'https://github.com/settings/tokens', id);
    }
    for (const word of ['Personal access tokens', 'Fine-grained tokens', 'Contents', 'Issues', 'Pull requests', 'Read and write', 'repo']) {
      assert.ok(GITHUB_TOKEN_HINT.includes(word), `権限の説明に ${word} が無い`);
    }
    // 同梱してあるツールは node で直に起こす。そのとき「npm が要る」と言わない（在るかどうかで決める。走らせる場所で決め打ちしない）
    const local = d.entries.find((e) => e.id === 'github-local');
    assert.equal(local?.needsNpx, bundledGithubServer() === undefined, `同梱: ${bundledGithubServer() ?? '無い'} / npx: ${canRun('npx')}`);
  });
});
