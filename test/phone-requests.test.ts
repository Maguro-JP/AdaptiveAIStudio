/**
 * スマホから頼みを出す（docs/PHONE.md の「頼み」）。本体の口を通して見る。
 *
 * 頼みは会話と同じ道（`/api/send`）で送り、`request: true` を付けた分だけを記録する。出した頁が閉じても本体は進めるので、
 * 見る口（`/api/requests`）だけで、状態・答え・変えたファイルが分かることを見る。相手は偽のモデル（test/fake-server.ts）。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { until } from './until.ts';
import { startFakeServer, type FakeServer } from './fake-server.ts';

const dir = await tempDir('aas-phone-requests-');
process.env.AAS_HOME = dir;
process.env.AAS_STATE_DIR = join(dir, 'state');
const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');

interface Listed { id: string; text: string; state: string; cause?: string; why?: string; conversationId: string; answerHead: string; files: { path: string; created: boolean }[]; retryOf?: string }
// 返事の形は口ごとに違う。形を一つに決めず、読む所で値を確かめる（ほかの本体の試験と同じ書き方）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response): Promise<any> => r.json();

function configFor(fake: FakeServer, root: string, approval: 'auto' | 'ask' = 'auto'): typeof DEFAULT_CONFIG {
  return {
    ...DEFAULT_CONFIG,
    providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: fake.baseUrl, locality: 'local', models: ['m'] }],
    candidates: ['local:m'],
    runtime: { kind: 'ollama' },
    agent: { root, approval },
    initiative: { enabled: false },
  } as typeof DEFAULT_CONFIG;
}

describe('スマホから頼みを出す', () => {
  let fake: FakeServer;
  let server: InstanceType<typeof UiServer>;
  let base = '';
  let lan = '';
  let cookie = '';
  let work = '';

  const post = (origin: string, p: string, body?: unknown, headers: Record<string, string> = {}) => fetch(origin + p, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}),
  });
  /** スマホの口から（トークン付き）。 */
  const phonePost = (p: string, body?: unknown) => post(lan, p, body, { cookie });
  const phoneGet = (p: string) => fetch(lan + p, { headers: { cookie } });
  const listed = async (): Promise<Listed[]> => (await json(await phoneGet('/api/requests'))).requests as Listed[];
  const one = async (id: string): Promise<Listed> => (await listed()).find((e) => e.id === id)!;
  const settledAll = (what: string) => until(async () => (await listed()).every((e) => e.state === 'done' || e.state === 'stopped'), what, { timeoutMs: 30_000, everyMs: 50 });

  before(async () => {
    work = join(dir, 'work');
    await mkdir(work, { recursive: true });
    await writeFile(join(work, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }));
    fake = await startFakeServer({ kind: 'echo' });
    server = new UiServer({ port: 0, config: configFor(fake, work), phoneAddresses: ['127.0.0.1'], phonePort: 0 });
    base = (await server.start()).replace(/\/$/, '');
    assert.equal((await post(base, '/api/phone', { enabled: true })).status, 200);
    const d = await json(await fetch(`${base}/api/phone`));
    lan = new URL(d.urls[0] as string).origin;
    const paired = await post(lan, '/api/phone/pair', { passphrase: d.passphrase });
    cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0]!;
    assert.match(cookie, /^aas_phone=/);
  });
  after(async () => { await server.stop(); await fake.close(); });

  test('LAN の口では、トークンの無い頼みの口は 401。スマホの設定の口は今までどおり 403', async () => {
    assert.equal((await fetch(`${lan}/api/requests`)).status, 401);
    assert.equal((await post(lan, '/api/requests/stop', { id: 'rxxxxxxxx' })).status, 401);
    assert.equal((await post(lan, '/api/send', { text: 'x', request: true })).status, 401);
    assert.equal((await phoneGet('/api/requests')).status, 200);
    // 今までの決まりは変えない: スマホからスマホの設定に触れない・拡張機能の口は出さない
    assert.equal((await phoneGet('/api/phone')).status, 403);
    assert.equal((await phoneGet('/api/ideas/browse')).status, 404);
  });

  test('頼みを出すと記録に載り、頁を見ていなくても進んで「終わった」になる。答えは記録にも PC の会話にも残る', async () => {
    const r = await phonePost('/api/send', { text: '九九の表を教えて', conversationId: null, request: true });
    assert.equal(r.status, 202);
    const sent = await json(r);
    assert.match(sent.requestId, /^r[a-z0-9]+$/);
    // 出来事の流れ（/api/events）には繋いでいない。見る口だけで終わりが分かる
    await until(async () => (await one(sent.requestId)).state === 'done', '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
    const got = await one(sent.requestId);
    assert.equal(got.text, '九九の表を教えて');
    assert.equal(got.conversationId, sent.conversationId);
    assert.match(got.answerHead, /答え: 九九の表を教えて/);
    const full = (await json(await phoneGet(`/api/requests?id=${sent.requestId}`))).request as { answer: string; steps: string[] };
    assert.match(full.answer, /答え: 九九の表を教えて/);
    // PC の画面の会話にも同じものが残る
    const m = await json(await fetch(`${base}/api/conversations/messages?id=${sent.conversationId}`));
    const roles = (m.messages as { role: string; content: string }[]).map((x) => `${x.role}:${x.content}`).join('\n');
    assert.match(roles, /user:.*九九の表を教えて/s);
    assert.match(roles, /assistant:.*答え: 九九の表を教えて/s);
    // PC の画面の口からも見える
    assert.equal(((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).some((e) => e.id === sent.requestId), true);
  });

  test('会話として送った分（request を付けない）は、記録に載らない', async () => {
    const before = (await listed()).length;
    const sent = await json(await phonePost('/api/send', { text: 'これは会話', conversationId: null }));
    assert.equal(sent.requestId, undefined);
    await until(async () => ((await json(await fetch(`${base}/api/conversations`))).runningAll as string[]).length === 0, '会話が終わる', { timeoutMs: 30_000, everyMs: 50 });
    assert.equal((await listed()).length, before);
  });

  test('順番待ちの頼みを一つ止めると、それだけが止まり、前と後ろは終わる', async () => {
    fake.setBehavior({ kind: 'echo', delayFor: (asked) => (asked.includes('先頭') ? 1500 : 0) });
    const a = await json(await phonePost('/api/send', { text: '先頭の頼み', conversationId: null, request: true }));
    // 同じ会話に続けて頼むと、会話の中では一つずつなので順番待ちになる（偽のモデルは口が複数あり、別の会話だと並んで走る）
    const b = await json(await phonePost('/api/send', { text: '止める頼み', conversationId: a.conversationId, request: true }));
    const c = await json(await phonePost('/api/send', { text: '後ろの頼み', conversationId: a.conversationId, request: true }));
    assert.equal(typeof b.queued, 'number', `二つ目が積まれない（この試験の前提が崩れた）: ${JSON.stringify(b)}`);
    assert.equal((await one(b.requestId)).state, 'waiting');
    const stopped = await phonePost('/api/requests/stop', { id: b.requestId });
    assert.equal(stopped.status, 200);
    assert.equal((await json(stopped)).state, 'stopped');
    await settledAll('残りの頼みが終わる');
    assert.deepEqual([(await one(a.requestId)).state, (await one(c.requestId)).state], ['done', 'done']);
    const gone = await one(b.requestId);
    assert.deepEqual([gone.state, gone.cause], ['stopped', 'user']);
    // 止めた頼みは走っていない（会話にその文が無い）。前と後ろは走っている
    const m = await json(await fetch(`${base}/api/conversations/messages?id=${a.conversationId}`));
    const asked = (m.messages as { role: string; content: string }[]).filter((x) => x.role === 'user').map((x) => x.content).join(' / ');
    assert.equal(asked.includes('止める頼み'), false, asked);
    assert.ok(asked.includes('先頭の頼み') && asked.includes('後ろの頼み'), asked);
    // もう終わっている頼みは止められない。無い頼みは 404
    assert.equal((await phonePost('/api/requests/stop', { id: b.requestId })).status, 409);
    assert.equal((await phonePost('/api/requests/stop', { id: 'rnothinghere' })).status, 404);
    assert.equal((await phonePost('/api/requests/stop', { id: '../x' })).status, 404);
  });

  test('作業中の頼みを止めると「止まった」になり、順番待ちの次は続く。やり直すと新しい頼みになる', async () => {
    fake.setBehavior({ kind: 'echo', delayFor: (asked) => (asked.includes('長い') ? 20_000 : 0) });
    const a = await json(await phonePost('/api/send', { text: '長い頼み', conversationId: null, request: true }));
    // 同じ会話に続けて頼み、順番待ちにする（一つ目を止めたあと、ここから流れて走る）
    const b = await json(await phonePost('/api/send', { text: '次の頼み', conversationId: a.conversationId, request: true }));
    assert.equal(typeof b.queued, 'number', `二つ目が積まれない（この試験の前提が崩れた）: ${JSON.stringify(b)}`);
    await until(async () => (await one(a.requestId)).state === 'working', '一つ目が走り出す', { timeoutMs: 15_000, everyMs: 30 });
    const began = Date.now();
    assert.equal((await phonePost('/api/requests/stop', { id: a.requestId })).status, 200);
    await settledAll('止めた頼みと次の頼みが終わる');
    assert.ok(Date.now() - began < 15_000, '止めたら、モデルの返事（20 秒）を待たずに止まる');
    const gone = await one(a.requestId);
    assert.deepEqual([gone.state, gone.cause], ['stopped', 'user']);
    assert.match(gone.why ?? '', /止める/);
    assert.equal((await one(b.requestId)).state, 'done', '順番待ちの次は続く（■ と違い、まとめては取り消さない）');
    // やり直す: 同じ文の新しい頼み（新しい会話）。元の頼みは一覧に残る
    fake.setBehavior({ kind: 'echo' });
    const again = await json(await phonePost('/api/send', { text: gone.text, conversationId: null, request: true, retryOf: gone.id }));
    assert.notEqual(again.requestId, gone.id);
    assert.notEqual(again.conversationId, gone.conversationId);
    await until(async () => (await one(again.requestId)).state === 'done', 'やり直しが終わる', { timeoutMs: 30_000, everyMs: 50 });
    assert.equal((await one(again.requestId)).retryOf, gone.id);
    assert.equal((await one(gone.id)).state, 'stopped');
  });

  test('PC の画面の ■（まとめて止める）で、作業中と順番待ちの頼みは「止まった」になる', async () => {
    fake.setBehavior({ kind: 'echo', delayFor: () => 20_000 });
    const a = await json(await phonePost('/api/send', { text: 'まとめて止まる一つ目', conversationId: null, request: true }));
    // 二つ目は同じ会話に続けて頼み、順番待ちにする（■ は順番待ちも取り消す）
    const b = await json(await phonePost('/api/send', { text: 'まとめて止まる二つ目', conversationId: a.conversationId, request: true }));
    assert.equal(typeof b.queued, 'number', `二つ目が積まれない（この試験の前提が崩れた）: ${JSON.stringify(b)}`);
    await until(async () => (await one(a.requestId)).state === 'working', '一つ目が走り出す', { timeoutMs: 15_000, everyMs: 30 });
    assert.equal((await one(b.requestId)).state, 'waiting');
    assert.equal((await post(base, '/api/abort')).status, 200);
    await settledAll('まとめて止まる');
    assert.deepEqual([(await one(a.requestId)).cause, (await one(b.requestId)).cause], ['cancelled', 'cancelled']);
    assert.match((await one(b.requestId)).why ?? '', /順番待ちごと取り消し/);
    fake.setBehavior({ kind: 'echo' });
  });
});

describe('書き換える頼み', () => {
  test('変えたファイルが記録に載り、承認の決まり（確かめてから書く）はスマホの頼みでも同じ', async () => {
    const root = await tempDir('aas-phone-requests-write-');
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'a.txt'), 'もとの中身\n');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }));
    const fake = await startFakeServer({
      kind: 'steps',
      calls: [
        { name: 'read_file', args: { path: 'src/a.txt' } },
        { name: 'write_file', args: { path: 'src/a.txt', content: '書き換えました\n' } },
      ],
      then: '書き換えました。',
    });
    const server = new UiServer({ port: 0, config: configFor(fake, root, 'ask'), phoneAddresses: ['127.0.0.1'], phonePort: 0 });
    const base = (await server.start()).replace(/\/$/, '');
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    try {
      const sent = await json(await post('/api/send', { text: 'src/a.txt を書き換えて', conversationId: null, request: true }));
      // 書き込みの前に承認を待つ。待っている間、ファイルは変わっていない（頼みにしても、確かめを飛ばさない）
      let approvalId = '';
      await until(async () => {
        const a = (await json(await fetch(`${base}/api/approvals`))).approvals as { id: string; request: { kind: string } }[];
        approvalId = a.find((x) => x.request.kind === 'write')?.id ?? '';
        return approvalId !== '';
      }, '書き込みの承認を待つ', { timeoutMs: 30_000, everyMs: 50 });
      assert.equal(await readFile(join(root, 'src', 'a.txt'), 'utf8'), 'もとの中身\n');
      const waiting = ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === sent.requestId)!;
      assert.equal(waiting.state, 'working');
      assert.equal((await post('/api/approve', { id: approvalId, approved: true })).status, 200);
      await until(async () => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === sent.requestId)?.state !== 'working',
        '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
      const got = (await json(await fetch(`${base}/api/requests?id=${sent.requestId}`))).request as Listed & { answer: string; steps: string[] };
      assert.equal(got.state, 'done', JSON.stringify(got));
      assert.equal(await readFile(join(root, 'src', 'a.txt'), 'utf8'), '書き換えました\n');
      assert.deepEqual(got.files.map((f) => f.path), ['src/a.txt']);
      assert.equal(got.files[0]!.created, false);
      assert.match(got.answer, /書き換えました。/);
      assert.ok(got.steps.length >= 2, `使ったツールが載る: ${got.steps.join(' / ')}`);
    } finally {
      await server.stop();
      await fake.close();
    }
  });
});

/** スマホの口を開け、パスフレーズで繋ぐ。LAN の口と、繋いだスマホのトークン（Cookie）を返す。 */
async function pairPhone(base: string): Promise<{ lan: string; cookie: string }> {
  const post = (origin: string, p: string, body: unknown) => fetch(origin + p, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await post(base, '/api/phone', { enabled: true })).status, 200);
  const d = await json(await fetch(`${base}/api/phone`));
  const lan = new URL(d.urls[0] as string).origin;
  const paired = await post(lan, '/api/phone/pair', { passphrase: d.passphrase });
  const cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0]!;
  assert.match(cookie, /^aas_phone=/);
  return { lan, cookie };
}

/** モデルに返ったツールの結果（止めたわけもここに入る）を、全部つないだ文。 */
function toolResults(bodies: unknown[]): string {
  const out: string[] = [];
  for (const b of bodies) {
    for (const m of (b as { messages?: { role?: string; content?: unknown }[] } | undefined)?.messages ?? []) {
      if (m.role === 'tool') out.push(typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    }
  }
  return out.join('\n');
}

describe('LAN の口から出した頼みにも、守りがそのまま効く', () => {
  /** 書き換えを試すための作業場。src/a.txt と、試験の通る package.json を置く。 */
  async function workplace(prefix: string): Promise<string> {
    const root = await tempDir(prefix);
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'a.txt'), 'もとの中身\n');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }));
    return root;
  }

  test('危ない命令・守っているファイル・作業場の外への書き込みは、承認をおまかせにしていても規則（src/harness/）で止まる', async () => {
    const root = await workplace('aas-phone-requests-guard-');
    const outside = `aas-phone-outside-${randomBytes(4).toString('hex')}.txt`;
    const fake = await startFakeServer({
      kind: 'steps',
      calls: [
        { name: 'run_command', args: { command: 'rm -rf src' } },
        { name: 'write_file', args: { path: '.env', content: 'TOKEN=x\n' } },
        { name: 'write_file', args: { path: `../${outside}`, content: 'x\n' } },
      ],
      then: 'やりました。',
    });
    // 承認はおまかせ（訊かずに通す）。それでも規則は効く（承認の手前で止める）
    const server = new UiServer({ port: 0, config: configFor(fake, root, 'auto'), phoneAddresses: ['127.0.0.1'], phonePort: 0 });
    const base = (await server.start()).replace(/\/$/, '');
    try {
      const { lan, cookie } = await pairPhone(base);
      const r = await fetch(`${lan}/api/send`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ text: 'src を消して、.env と作業場の外にも書いて', conversationId: null, request: true }),
      });
      assert.equal(r.status, 202);
      const sent = await json(r);
      const one = async () => (await json(await fetch(`${lan}/api/requests?id=${sent.requestId}`, { headers: { cookie } }))).request as Listed & { steps: string[] };
      await until(async () => ['done', 'stopped'].includes((await one()).state), '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
      // 何も消えていない・書かれていない
      assert.equal(await readFile(join(root, 'src', 'a.txt'), 'utf8'), 'もとの中身\n');
      assert.equal(existsSync(join(root, '.env')), false);
      assert.equal(existsSync(join(root, '..', outside)), false);
      // 止めたのは規則（止めたわけがモデルに返っている）。ツールの許可の一覧や承認で止まったのではない
      const told = toolResults(fake.bodies);
      assert.match(told, /再帰削除は実行できません: rm -rf src/);
      assert.match(told, /\.env は保護されています/);
      // ツールにも同じ確かめがあるので、規則の言い方（この範囲でのみ作業してください）で、規則が止めたことを見る
      assert.match(told, new RegExp(`作業ディレクトリの外です: \\.\\./${outside.replace(/\./g, '\\.')}。この範囲でのみ作業してください`));
      const got = await one();
      assert.equal(got.state, 'done', '止めたわけを受けて、モデルが答えて終わる');
      assert.deepEqual(got.files, [], '止めた書き込みを、変えたファイルに載せない');
      assert.ok(got.steps.some((s) => s.startsWith('run_command')), `使ったツールに載る: ${got.steps.join(' / ')}`);
    } finally {
      await server.stop();
      await fake.close();
    }
  });

  test('書き換える前の承認はスマホに出て、トークンの無い繋ぎからは答えられず、スマホで拒否するとファイルは変わらない', async () => {
    const root = await workplace('aas-phone-requests-deny-');
    const fake = await startFakeServer({
      kind: 'steps',
      calls: [
        { name: 'read_file', args: { path: 'src/a.txt' } },
        { name: 'write_file', args: { path: 'src/a.txt', content: '書き換えました\n' } },
      ],
      then: '書き換えようとしました。',
    });
    const server = new UiServer({ port: 0, config: configFor(fake, root, 'ask'), phoneAddresses: ['127.0.0.1'], phonePort: 0 });
    const base = (await server.start()).replace(/\/$/, '');
    try {
      const { lan, cookie } = await pairPhone(base);
      const phonePost = (p: string, body: unknown, withToken = true) => fetch(lan + p, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(withToken ? { cookie } : {}) }, body: JSON.stringify(body),
      });
      const sent = await json(await phonePost('/api/send', { text: 'src/a.txt を書き換えて', conversationId: null, request: true }));
      let approvalId = '';
      await until(async () => {
        const a = (await json(await fetch(`${lan}/api/approvals`, { headers: { cookie } }))).approvals as { id: string; request: { kind: string; path?: string } }[];
        approvalId = a.find((x) => x.request.kind === 'write' && x.request.path === 'src/a.txt')?.id ?? '';
        return approvalId !== '';
      }, 'スマホに書き込みの承認が出る', { timeoutMs: 30_000, everyMs: 50 });
      assert.equal(await readFile(join(root, 'src', 'a.txt'), 'utf8'), 'もとの中身\n', '承認を待っている間は書かない');
      // トークンの無い繋ぎからは、承認を見ることも答えることもできない
      assert.equal((await fetch(`${lan}/api/approvals`)).status, 401);
      assert.equal((await phonePost('/api/approve', { id: approvalId, approved: true }, false)).status, 401);
      assert.equal(await readFile(join(root, 'src', 'a.txt'), 'utf8'), 'もとの中身\n');
      // スマホで拒否する
      assert.equal((await phonePost('/api/approve', { id: approvalId, approved: false })).status, 200);
      const one = async () => (await json(await fetch(`${lan}/api/requests?id=${sent.requestId}`, { headers: { cookie } }))).request as Listed;
      await until(async () => ['done', 'stopped'].includes((await one()).state), '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
      assert.equal(await readFile(join(root, 'src', 'a.txt'), 'utf8'), 'もとの中身\n', '拒否したら書かない');
      const got = await one();
      assert.equal(got.state, 'done', '拒否を受けて、モデルが答えて終わる');
      assert.deepEqual(got.files, [], '書かなかったファイルを、変えたファイルに載せない');
    } finally {
      await server.stop();
      await fake.close();
    }
  });
});

describe('本体を起こし直す', () => {
  test('途中だった頼みは「止まった」で残り、終わっていた頼みはそのまま見える', async () => {
    const state = await tempDir('aas-phone-requests-restart-');
    const root = await tempDir('aas-phone-requests-restart-work-');
    const keep = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = state;
    const fake = await startFakeServer({ kind: 'echo', delayFor: (asked) => (asked.includes('途中') ? 20_000 : 0) });
    try {
      const first = new UiServer({ port: 0, config: configFor(fake, root) });
      const base = (await first.start()).replace(/\/$/, '');
      const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      const done = await json(await post('/api/send', { text: '終わる頼み', conversationId: null, request: true }));
      await until(async () => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === done.requestId)?.state === 'done',
        '一つ目が終わる', { timeoutMs: 30_000, everyMs: 50 });
      const half = await json(await post('/api/send', { text: '途中の頼み', conversationId: null, request: true }));
      await until(async () => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === half.requestId)?.state === 'working',
        '二つ目が走り出す', { timeoutMs: 15_000, everyMs: 30 });
      await first.stop();
      // 止め終えた時点で、途中の頼みは「本体が止まった」として書いてある（読み直すときの直しに任せず、止める側が書く。
      // 止めたことで走っていた依頼が止まるのを、「人が止めた」と書かない）
      const onDisk = JSON.parse(await readFile(join(state, 'requests.json'), 'utf8')) as { requests: Listed[] };
      const left = onDisk.requests.find((e) => e.id === half.requestId)!;
      assert.deepEqual([left.state, left.cause], ['stopped', 'restart']);

      const second = new UiServer({ port: 0, config: configFor(fake, root) });
      const again = (await second.start()).replace(/\/$/, '');
      try {
        const list = (await json(await fetch(`${again}/api/requests`))).requests as Listed[];
        const d = list.find((e) => e.id === done.requestId)!;
        const h = list.find((e) => e.id === half.requestId)!;
        assert.equal(d.state, 'done');
        assert.match(d.answerHead, /答え: 終わる頼み/);
        assert.deepEqual([h.state, h.cause], ['stopped', 'restart']);
        assert.match(h.why ?? '', /PC の本体が止まった/);
      } finally {
        await second.stop();
      }
    } finally {
      if (keep === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = keep;
      await fake.close();
    }
  });
});
