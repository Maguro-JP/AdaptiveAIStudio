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
import { createServer } from 'node:http';
import { tempDir } from './tmp.ts';
import { until } from './until.ts';
import { startFakeServer, type FakeServer } from './fake-server.ts';

const dir = await tempDir('aas-phone-requests-');
process.env.AAS_HOME = dir;
process.env.AAS_STATE_DIR = join(dir, 'state');
const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');
const { PHONE_ROUTES } = await import('../src/ui/phone.ts');
const { UnfinishedWork } = await import('../src/core/unfinished.ts');

interface Listed { id: string; text: string; state: string; cause?: string; why?: string; conversationId: string; answerHead: string; files: { path: string; created: boolean }[]; retryOf?: string; resumes?: boolean }
interface UnfinishedRow { id: string; request: string; why: string }

/**
 * やり残しを全部、手を付けてよい時刻にする（回数は数えない）。見回りが 1 分ほど待ってから拾うのを、待たずに見るため。
 * やり残しのファイルは、本体を作った時点の `AAS_STATE_DIR` の下（`UiServer` が作るときに決める）。
 */
async function makeAllDue(stateDir: string, base: string): Promise<UnfinishedRow[]> {
  const rows = (await json(await fetch(`${base}/api/unfinished`))).list as UnfinishedRow[];
  const store = new UnfinishedWork(join(stateDir, 'unfinished.jsonl'));
  for (const u of rows) await store.postpone(u.id, Date.now() - 10 * 60_000);
  return rows;
}
// 返事の形は口ごとに違う。形を一つに決めず、読む所で値を確かめる（ほかの本体の試験と同じ書き方）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response): Promise<any> => r.json();
/** 偽のモデルに届いた問いの、最後の利用者の文。 */
const lastAsked = (b: unknown): string => {
  const m = [...((b as { messages?: { role?: string; content?: unknown }[] }).messages ?? [])].reverse().find((x) => x.role === 'user');
  return typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
};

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

  test('止めた頼みはやり残しに載らず、見回りが続けない（スマホの「止める」も PC の ■ も）', async () => {
    fake.setBehavior({ kind: 'echo', delayFor: (asked) => (asked.includes('止めて残らない') ? 20_000 : 0) });
    const a = await json(await phonePost('/api/send', { text: 'スマホで止めて残らない頼み', conversationId: null, request: true }));
    await until(async () => (await one(a.requestId)).state === 'working', '一つ目が走り出す', { timeoutMs: 15_000, everyMs: 30 });
    assert.equal((await phonePost('/api/requests/stop', { id: a.requestId })).status, 200);
    await until(async () => (await one(a.requestId)).state === 'stopped', '一つ目が止まる', { timeoutMs: 15_000, everyMs: 50 });
    const b = await json(await phonePost('/api/send', { text: 'PC で止めて残らない頼み', conversationId: null, request: true }));
    await until(async () => (await one(b.requestId)).state === 'working', '二つ目が走り出す', { timeoutMs: 15_000, everyMs: 30 });
    assert.equal((await post(base, '/api/abort')).status, 200);
    await until(async () => (await one(b.requestId)).state === 'stopped', '二つ目が止まる', { timeoutMs: 15_000, everyMs: 50 });
    assert.deepEqual([(await one(a.requestId)).cause, (await one(b.requestId)).cause], ['user', 'cancelled']);
    fake.setBehavior({ kind: 'echo' });
    // やり残しに載せない（載せていたので、見回りが 1 分ほどで勝手に続け、スマホは「止まった」のまま PC だけが作業していた）
    const rows = await makeAllDue(join(dir, 'state'), base);
    assert.equal(rows.some((u) => u.request.includes('止めて残らない')), false, JSON.stringify(rows));
    // 見回りが回っても、止めた頼みを始めない。モデルに止めた頼みの文が届かず、会話も増えない
    const asked = fake.bodies.length;
    const before = (await json(await fetch(`${base}/api/conversations/messages?id=${a.conversationId}`))).messages.length as number;
    assert.notEqual(await server.idleTick(await server.session()), 'RESUMED');
    await new Promise((r) => setTimeout(r, 300));
    const lastAsked = (b: unknown) => [...((b as { messages?: { role?: string; content?: unknown }[] }).messages ?? [])].reverse().find((m) => m.role === 'user')?.content;
    assert.equal(fake.bodies.slice(asked).some((x) => String(lastAsked(x) ?? '').includes('止めて残らない')), false);
    assert.equal((await json(await fetch(`${base}/api/conversations/messages?id=${a.conversationId}`))).messages.length, before);
    assert.deepEqual([(await one(a.requestId)).state, (await one(b.requestId)).state], ['stopped', 'stopped']);
  });

  test('進んでいる頼みの「やり直す」は断る（同じ作業を 2 本で走らせない）', async () => {
    fake.setBehavior({ kind: 'echo', delayFor: (asked) => (asked.includes('やり直せない') ? 20_000 : 0) });
    const a = await json(await phonePost('/api/send', { text: 'まだやり直せない頼み', conversationId: null, request: true }));
    await until(async () => (await one(a.requestId)).state === 'working', '走り出す', { timeoutMs: 15_000, everyMs: 30 });
    const count = (await listed()).length;
    const again = await phonePost('/api/send', { text: 'まだやり直せない頼み', conversationId: null, request: true, retryOf: a.requestId });
    assert.equal(again.status, 409);
    assert.match((await json(again)).error, /止めてから/);
    assert.equal((await listed()).length, count, '頼みを増やさない');
    assert.equal((await phonePost('/api/requests/stop', { id: a.requestId })).status, 200);
    await until(async () => (await one(a.requestId)).state === 'stopped', '止まる', { timeoutMs: 15_000, everyMs: 50 });
    fake.setBehavior({ kind: 'echo' });
  });
});

describe('横で走る頼み', () => {
  test('本体が別の会話で塞がっていて横で走る頼みを、受け取った直後に止めても止まる（走り出す前の「止める」を落とさない）', async () => {
    const root = await tempDir('aas-phone-requests-beside-');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }));
    // 状態のフォルダ（`AAS_STATE_DIR`）はこの試験だけのもの（ほかの試験の頼みとやり残しを読まない）
    const keep = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = await tempDir('aas-phone-requests-beside-state-');
    // PC の依頼は 30 秒、頼みは 20 秒かかる。止まらなければ、頼みは 20 秒後に「終わった」になる
    const fake = await startFakeServer({ kind: 'echo', delayFor: (asked) => (asked.includes('本体を塞ぐ') ? 30_000 : asked.includes('横の頼み') ? 20_000 : 0) });
    const server = new UiServer({ port: 0, config: configFor(fake, root) });
    const base = (await server.start()).replace(/\/$/, '');
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const one = async (id: string) => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === id)!;
    try {
      // PC の画面の長い依頼（頼みではない）で、本体を塞ぐ
      const pc = await json(await post('/api/send', { text: '本体を塞ぐ依頼', conversationId: null }));
      await until(async () => ((await json(await fetch(`${base}/api/conversations`))).runningAll as string[]).includes(pc.conversationId),
        '本体が塞がる', { timeoutMs: 15_000, everyMs: 30 });
      for (let i = 0; i < 3; i += 1) {
        const sent = await json(await post('/api/send', { text: `横の頼み ${i}`, conversationId: null, request: true }));
        assert.deepEqual([sent.accepted, sent.loading, sent.queued], [true, false, undefined], `横で走らない（この試験の前提が崩れた）: ${JSON.stringify(sent)}`);
        // 受け取った直後に止める（会話の記録を読み、送る文を組んでいる間に届く）
        const stop = await post('/api/requests/stop', { id: sent.requestId });
        assert.equal(stop.status, 200);
        await until(async () => (await one(sent.requestId)).state === 'stopped', `${i + 1} 回目の頼みが止まる（止まらなければ 20 秒後に終わる）`, { timeoutMs: 10_000, everyMs: 50 });
        const got = await one(sent.requestId);
        assert.deepEqual([got.cause, got.why], ['user', 'スマホで「止める」を押しました']);
      }
      // 止めた頼みは、やり残しにも載らない
      const rows = (await json(await fetch(`${base}/api/unfinished`))).list as UnfinishedRow[];
      assert.equal(rows.some((u) => u.request.includes('横の頼み')), false, JSON.stringify(rows));
      // 本体を塞いでいる PC の依頼は止めていない
      assert.ok(((await json(await fetch(`${base}/api/conversations`))).runningAll as string[]).includes(pc.conversationId), '止めたのは頼みだけ');
    } finally {
      await post('/api/abort');
      await server.stop();
      await fake.close();
      if (keep === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = keep;
    }
  });

  test('PC の画面の ■ でも、受け取った直後の横で走る頼みが止まる（走り出す前の横の会話も止める。■ は全部を止める）', async () => {
    const root = await tempDir('aas-phone-requests-beside-cancel-');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }));
    const keep = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = await tempDir('aas-phone-requests-beside-cancel-state-');
    // PC の依頼は 30 秒、頼みは 20 秒かかる。止まらなければ、頼みは 20 秒後に「終わった」になる
    const fake = await startFakeServer({ kind: 'echo', delayFor: (asked) => (asked.includes('本体を塞ぐ') ? 30_000 : asked.includes('横の頼み') ? 20_000 : 0) });
    const server = new UiServer({ port: 0, config: configFor(fake, root) });
    const base = (await server.start()).replace(/\/$/, '');
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const one = async (id: string) => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === id)!;
    const running = async () => (await json(await fetch(`${base}/api/conversations`))).runningAll as string[];
    try {
      for (let i = 0; i < 3; i += 1) {
        // PC の画面の長い依頼（頼みではない）で、本体を塞ぐ（■ はこれも止めるので、回ごとに塞ぎ直す）
        const pc = await json(await post('/api/send', { text: `本体を塞ぐ依頼 ${i}`, conversationId: null }));
        await until(async () => (await running()).includes(pc.conversationId), '本体が塞がる', { timeoutMs: 15_000, everyMs: 30 });
        const sent = await json(await post('/api/send', { text: `横の頼み ${i}`, conversationId: null, request: true }));
        assert.deepEqual([sent.accepted, sent.loading, sent.queued], [true, false, undefined], `横で走らない（この試験の前提が崩れた）: ${JSON.stringify(sent)}`);
        // 受け取った直後に ■（会話の記録を読み、送る文を組んでいる間に届く）
        assert.equal((await post('/api/abort')).status, 200);
        await until(async () => (await one(sent.requestId)).state === 'stopped', `${i + 1} 回目の頼みが止まる（止まらなければ 20 秒後に終わる）`, { timeoutMs: 10_000, everyMs: 50 });
        const got = await one(sent.requestId);
        assert.deepEqual([got.cause, got.why], ['cancelled', 'PC の画面で止められました']);
        await until(async () => (await running()).length === 0, '全部止まる', { timeoutMs: 10_000, everyMs: 50 });
      }
      // ■ で止めた頼みは、やり残しにも載らない（PC があとから勝手に続けない）
      const rows = (await json(await fetch(`${base}/api/unfinished`))).list as UnfinishedRow[];
      assert.equal(rows.some((u) => u.request.includes('横の頼み')), false, JSON.stringify(rows));
    } finally {
      await post('/api/abort');
      await server.stop();
      await fake.close();
      if (keep === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = keep;
    }
  });
});

describe('モデルを読み込んでいる間の頼み', () => {
  test('読み込みの間に出した頼みも、PC の画面の ■ で止まる（受け取ったがまだ走り出していない頼みを、走り出した所で止める）', async () => {
    const root = await tempDir('aas-phone-requests-load-cancel-');
    const models = await tempDir('aas-phone-requests-load-cancel-models-');
    await writeFile(join(models, 'a.gguf'), 'GGUF');
    const keep = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = await tempDir('aas-phone-requests-load-cancel-state-');
    // 読み込みは門を開けるまで終わらない。答えは 8 秒かかる（止まらなければ、8 秒後に「終わった」になる）
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => { open = r; });
    const load = async () => ({
      getLlama: async () => ({
        loadModel: async () => {
          await gate;
          return { createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }) };
        },
      }),
      LlamaChatSession: class {
        setChatHistory() {}
        async prompt(_t: string, o: { onTextChunk?: (t: string) => void; signal?: AbortSignal } = {}) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, 8000);
            o.signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
          });
          for (const ch of [...'読み終えてから答えた']) o.onTextChunk?.(ch);
          return '読み終えてから答えた';
        }
      },
    });
    // 自分の中に立てる口（inproc）の番号。空いている番号を借りて返す
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const server = new UiServer({
      port: 0, inprocLoad: load,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, locality: 'local', models: ['a.gguf'] }],
        candidates: ['local:a.gguf'],
        runtime: { kind: 'inproc', modelsDir: models, basePort: port },
        agent: { root, approval: 'auto' },
        initiative: { enabled: false },
      } as typeof DEFAULT_CONFIG,
    });
    const base = (await server.start()).replace(/\/$/, '');
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const one = async (id: string) => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === id)!;
    try {
      const sent = await json(await post('/api/send', { text: '読み込みの間の頼み', conversationId: null, request: true }));
      assert.equal(sent.loading, true, `読み込みを待つ形にならない（この試験の前提が崩れた）: ${JSON.stringify(sent)}`);
      // 読み込みの間に ■（止める先の会話はまだ走っていない）
      assert.equal((await post('/api/abort')).status, 200);
      open();
      await until(async () => (await one(sent.requestId)).state === 'stopped', '頼みが止まる（止まらなければ 8 秒後に終わる）', { timeoutMs: 7000, everyMs: 50 });
      const got = await one(sent.requestId);
      assert.deepEqual([got.cause, got.why], ['cancelled', 'PC の画面で止められました']);
    } finally {
      open();
      await post('/api/abort');
      await server.stop();
      if (keep === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = keep;
    }
  });
});

describe('頼みの会話を PC の画面で続ける', () => {
  test('終わった頼みの会話を PC の画面で続けて ■ で止めても、その頼みは「続ける」にならず、見回りの続きで答えも変わらない。スマホの「止める」は PC の人のやり残しをやめない', async () => {
    const state = await tempDir('aas-phone-requests-pc-continue-');
    const root = await tempDir('aas-phone-requests-pc-continue-work-');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }));
    const keep = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = state;
    const fake = await startFakeServer({ kind: 'echo', delayFor: (asked) => (asked.includes('PC の続き') ? 20_000 : 0) });
    const server = new UiServer({ port: 0, config: configFor(fake, root) });
    const base = (await server.start()).replace(/\/$/, '');
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const one = async (id: string): Promise<any> => (await json(await fetch(`${base}/api/requests?id=${id}`))).request;
    const running = async () => (await json(await fetch(`${base}/api/conversations`))).runningAll as string[];
    const rows = async () => (await json(await fetch(`${base}/api/unfinished`))).list as UnfinishedRow[];
    try {
      const sent = await json(await post('/api/send', { text: 'スマホの頼み F', conversationId: null, request: true }));
      await until(async () => (await one(sent.requestId)).state === 'done', '頼みが終わる', { timeoutMs: 30_000, everyMs: 50 });
      const first = await one(sent.requestId);
      assert.match(first.answer, /答え: スマホの頼み F/);
      // PC の画面から、同じ会話に頼みではない続きを送り、■ で止める（PC の人のやり残しになる。頼みではない会話の ■ の扱いは変えていない）
      assert.equal((await post('/api/send', { text: 'PC の続き（頼みではない）', conversationId: sent.conversationId })).status, 202);
      await until(async () => (await running()).includes(sent.conversationId), 'PC の続きが走り出す', { timeoutMs: 15_000, everyMs: 30 });
      assert.equal((await post('/api/abort')).status, 200);
      await until(async () => (await rows()).some((u) => u.request.includes('PC の続き')), 'PC の続きがやり残しに載る', { timeoutMs: 15_000, everyMs: 50 });
      const row = (await rows()).find((u) => u.request.includes('PC の続き'))!;
      // 終わった頼みは「続ける」にならない（スマホに「手が空いたら PC が続きを始めます」と出さない）
      const listing = await json(await fetch(`${base}/api/requests`));
      const a = (listing.requests as Listed[]).find((e) => e.id === sent.requestId)!;
      assert.deepEqual([a.state, 'resumes' in a, listing.open], ['done', false, 0]);
      assert.equal('resumes' in await one(sent.requestId), false);
      // スマホの「止める」は終わった頼みとして断り、PC の人のやり残しはやめない
      assert.equal((await post('/api/requests/stop', { id: sent.requestId })).status, 409);
      assert.ok((await rows()).some((u) => u.id === row.id), 'PC の人のやり残しは残る');
      // 見回りが PC の続きを始めても、終わった頼みは待ち・作業中に戻らず、答えも置き換わらない
      fake.setBehavior({ kind: 'echo' });
      await makeAllDue(state, base);
      const asked = fake.bodies.length;
      assert.equal(await server.idleTick(await server.session()), 'RESUMED');
      await until(async () => fake.bodies.slice(asked).some((b) => lastAsked(b).includes('前回の続きです')), '見回りが PC の続きを始める', { timeoutMs: 15_000, everyMs: 30 });
      await until(async () => !(await rows()).some((u) => u.id === row.id) && (await running()).length === 0, 'PC の続きが片づく', { timeoutMs: 30_000, everyMs: 50 });
      const after = await one(sent.requestId);
      assert.deepEqual([after.state, after.startedAt, after.endedAt, after.answer], ['done', first.startedAt, first.endedAt, first.answer]);
    } finally {
      await post('/api/abort');
      await server.stop();
      await fake.close();
      if (keep === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = keep;
    }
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

/**
 * スマホのトークンで届く口は、スマホの画面が使う分だけ（src/ui/phone.ts の PHONE_ROUTES）。
 * 本体の口は src/ui/server.ts から、画面が使う口は src/ui/web のスマホの頁から拾うので、どちらに口を足しても、ここが見張る。
 */
describe('スマホから届く口', () => {
  const source = (p: string) => readFile(join(import.meta.dirname, '..', 'src', p), 'utf8');

  test('許す口の一覧は、スマホの画面が使う口とちょうど同じ', async () => {
    const [html, js, css, sw, manifest] = await Promise.all(['phone.html', 'phone.js', 'phone.css', 'sw.js', 'manifest.webmanifest'].map((f) => source(`ui/web/${f}`)));
    const used = new Set<string>();
    // 口の呼び出しは、同じ文の中に method が在ればそれ、無ければ GET
    for (const m of js!.matchAll(/['"`](\/api\/[\w/-]+)([^;]*)/g)) used.add(`${/method: '(\w+)'/.exec(m[2]!)?.[1] ?? 'GET'} ${m[1]}`); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
    for (const text of [html, js, css, sw, manifest]) {
      for (const m of text!.matchAll(/["'(](\/[\w.-]+\.(?:html|css|js|png|svg|webmanifest))["')]/g)) used.add(`GET ${m[1]}`);
    }
    assert.ok(used.has('POST /api/send') && used.has('GET /phone.js') && used.has('GET /sw.js'), 'スマホの画面が使う口を拾えていない');
    assert.deepEqual([...PHONE_ROUTES].sort(), [...used].sort());
  });

  test('一覧に無い口は、トークンが正しくても断る。作業場も変わらない。PC の画面の口は今までどおり', async () => {
    const root = await tempDir('aas-phone-routes-');
    const other = await tempDir('aas-phone-routes-other-');
    const fake = await startFakeServer({ kind: 'echo' });
    const server = new UiServer({ port: 0, config: configFor(fake, root), phoneAddresses: ['127.0.0.1'], phonePort: 0 });
    const base = (await server.start()).replace(/\/$/, '');
    try {
      const { lan, cookie } = await pairPhone(base);
      const call = (origin: string, method: string, p: string, body: unknown = {}) => fetch(origin + p, {
        method, headers: { 'content-type': 'application/json', cookie }, redirect: 'manual', ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
      });
      const workRoot = async () => (await json(await fetch(`${base}/api/config`))).workRootNow as string;
      const was = await workRoot();
      assert.equal(typeof was, 'string', '作業場を読めていない（この試験の前提）');
      const refused = await call(lan, 'PUT', '/api/config', { workRoot: other });
      assert.equal(refused.status, 403, 'スマホのトークンで、PC の設定を書けた');
      assert.match((await json(refused)).error, /スマホからは使えない口/);
      assert.equal(await workRoot(), was);

      // 本体の口を全部なめる（=== と startsWith のどちらの書き方も）。1 つでも通ったら、そこで止める（終了の口まで進ませない）
      const text = await source('ui/server.ts');
      const paths = new Set([...text.matchAll(/path(?: === |\.startsWith\()'(\/api\/[^']+)'/g)].map((m) => (m[1]!.endsWith('/') ? `${m[1]}x` : m[1]!)));
      assert.ok(paths.size > 60 && ['/api/config', '/api/mcp/connect', '/api/update', '/api/quit', '/api/file'].every((p) => paths.has(p)), '本体の口を拾えていない');
      for (const p of [...paths, '/api/no-such', '/app.js', '/blocks.html'].sort()) {
        for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
          if (PHONE_ROUTES.has(`${method} ${p}`)) continue;
          assert.equal((await call(lan, method, p)).status, 403, `${method} ${p} にスマホから届いた`);
        }
      }

      // 綴りを変えた口も届かない（一覧は、メソッドと道のちょうどの組で照らす）
      for (const [method, p] of [
        ['PUT', '/api/config?x=1'], ['PUT', '/api/config/'], ['PUT', '//api/config'], ['PUT', '/api/%63onfig'], ['PUT', '/API/CONFIG'],
        ['PUT', '/api/events/../config'], ['POST', '/api/phone/../quit'], ['PATCH', '/api/config'], ['OPTIONS', '/api/config'], ['POST', '/api/events'],
      ] as const) {
        assert.equal((await call(lan, method, p, { workRoot: other })).status, 403, `${method} ${p} にスマホから届いた`);
      }
      assert.equal(await workRoot(), was, '綴りを変えた口で、作業場が変わった');
      // 問い合わせの付いた、一覧に在る口は、今までどおり届く（スマホの画面は、頼みを開くときに ?id= を付ける）
      for (const p of ['/api/approvals?x=1', '/api/requests?id=none', '/phone.html?v=2']) {
        assert.notEqual((await call(lan, 'GET', p)).status, 403, `GET ${p} を止めた（スマホの画面が使う口）`);
      }

      // PC の画面の口は変わらない
      assert.equal((await call(base, 'GET', '/app.js')).status, 200);
      assert.equal((await call(base, 'PUT', '/api/config', { workRoot: other })).status, 200);
      assert.equal(await workRoot(), other);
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

  /**
   * 途中の頼みを残したまま本体を止め、起こし直す。起こし直した本体と、途中の頼み・そのやり残しを返す。
   * `how` は止め方。stop はアプリのウィンドウを閉じる・起こし直す（`UiServer.stop`）、quit は PC の画面の「終了」（作業中なら止めてから終わる）。
   * 状態のフォルダ（`AAS_STATE_DIR`）はこの試験だけのものにし、`done` で元に戻す。
   */
  async function restartedWithHalf(name: string, how: 'stop' | 'quit' = 'stop'): Promise<{
    fake: FakeServer; server: InstanceType<typeof UiServer>; base: string; state: string; half: Listed; row: UnfinishedRow;
    post: (p: string, body?: unknown) => Promise<Response>; one: (id: string) => Promise<Listed>; done: () => Promise<void>;
  }> {
    const state = await tempDir(`aas-phone-requests-${name}-`);
    const root = await tempDir(`aas-phone-requests-${name}-work-`);
    const keep = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = state;
    const fake = await startFakeServer({ kind: 'echo', delayFor: (asked) => (asked.includes('途中') ? 20_000 : 0) });
    let quitAsked: () => void = () => undefined;
    const quitting = new Promise<void>((r) => { quitAsked = r; });
    const first = new UiServer({ port: 0, config: configFor(fake, root), onQuit: () => quitAsked() });
    const firstBase = (await first.start()).replace(/\/$/, '');
    const half = await json(await fetch(`${firstBase}/api/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '途中の頼み', conversationId: null, request: true }),
    }));
    await until(async () => ((await json(await fetch(`${firstBase}/api/requests`))).requests as Listed[]).find((e) => e.id === half.requestId)?.state === 'working',
      '頼みが走り出す', { timeoutMs: 15_000, everyMs: 30 });
    if (how === 'quit') {
      assert.equal((await fetch(`${firstBase}/api/quit`, { method: 'POST' })).status, 200);
      await quitting;
    }
    await first.stop();
    fake.setBehavior({ kind: 'echo' });
    const server = new UiServer({ port: 0, config: configFor(fake, root) });
    const base = (await server.start()).replace(/\/$/, '');
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const one = async (id: string) => ((await json(await fetch(`${base}/api/requests`))).requests as Listed[]).find((e) => e.id === id)!;
    const done = async (): Promise<void> => {
      await server.stop();
      await fake.close();
      if (keep === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = keep;
    };
    try {
      const rows = (await json(await fetch(`${base}/api/unfinished`))).list as UnfinishedRow[];
      const row = rows.find((u) => u.request.includes('途中の頼み'));
      assert.ok(row, `止めた本体の途中の頼みが、やり残しに載っていない（この試験の前提が崩れた）: ${JSON.stringify(rows)}`);
      return { fake, server, base, state, half: await one(half.requestId), row, post, one, done };
    } catch (e) {
      // 前提が崩れたら、起こした本体と偽のモデルを畳んでから落ちる（畳まないと、試験が終わらずに待ち続ける）
      await done();
      throw e;
    }
  }

  test('途中だった頼みは、起こし直したあと本体が続ける。それまでは一覧で「続ける」と分かり、続きが始まると作業中、終われば終わった', async () => {
    const t = await restartedWithHalf('resume');
    try {
      assert.deepEqual([t.half.state, t.half.cause, t.half.resumes], ['stopped', 'restart', true]);
      assert.ok((await json(await fetch(`${t.base}/api/requests`))).open >= 1, '続ける頼みも、進めている数に入る');
      assert.equal((await json(await fetch(`${t.base}/api/requests?id=${t.half.id}`))).request.resumes, true);
      await makeAllDue(t.state, t.base);
      assert.equal(await t.server.idleTick(await t.server.session()), 'RESUMED');
      await until(async () => (await t.one(t.half.id)).state === 'done', '続きが終わる', { timeoutMs: 30_000, everyMs: 50 });
      const got = await t.one(t.half.id);
      assert.equal('resumes' in got, false, '終わったら、もう続けない');
      assert.match(got.answerHead, /答え:/);
      // 続きは元の会話で走った（新しい会話を作っていない）
      const m = await json(await fetch(`${t.base}/api/conversations/messages?id=${t.half.conversationId}`));
      assert.ok((m.messages as { role: string }[]).some((x) => x.role === 'assistant'), '元の会話に続きの答えが残る');
    } finally {
      await t.done();
    }
  });

  test('PC の画面の「終了」で止めた途中の頼みも、人が止めたとは数えず、起こし直したあと本体が続ける', async () => {
    const t = await restartedWithHalf('quit', 'quit');
    try {
      assert.deepEqual([t.half.state, t.half.cause, t.half.resumes], ['stopped', 'restart', true]);
      assert.match(t.half.why ?? '', /PC の本体が止まった/);
      await makeAllDue(t.state, t.base);
      assert.equal(await t.server.idleTick(await t.server.session()), 'RESUMED');
      await until(async () => (await t.one(t.half.id)).state === 'done', '続きが終わる', { timeoutMs: 30_000, everyMs: 50 });
    } finally {
      await t.done();
    }
  });

  test('起こし直したあと続ける頼みを「止める」と、続きをやめて「止まった」になり、見回りが始めない', async () => {
    const t = await restartedWithHalf('stop');
    try {
      assert.equal(t.half.resumes, true);
      const r = await t.post('/api/requests/stop', { id: t.half.id });
      assert.equal(r.status, 200);
      assert.equal((await json(r)).state, 'stopped');
      const got = await t.one(t.half.id);
      assert.deepEqual([got.state, got.cause, 'resumes' in got], ['stopped', 'user', false]);
      assert.match(got.why ?? '', /続きを始めません/);
      // やり残しから外れ、PC の画面の「戻す」に並ぶ
      const info = await json(await fetch(`${t.base}/api/unfinished`));
      assert.equal((info.list as UnfinishedRow[]).some((u) => u.id === t.row.id), false);
      assert.equal((info.canceled as { id: string }[]).some((c) => c.id === t.row.id), true, 'PC の画面から戻せる');
      await makeAllDue(t.state, t.base);
      assert.notEqual(await t.server.idleTick(await t.server.session()), 'RESUMED');
      assert.equal((await t.one(t.half.id)).state, 'stopped');
      // もう一度押しても、終わっている
      assert.equal((await t.post('/api/requests/stop', { id: t.half.id })).status, 409);
    } finally {
      await t.done();
    }
  });

  test('本体が始めた続きを、走っている間に「止める」と、止まり、そのやり残しもやめる（後へ回して、また勝手に始めない）', async () => {
    const t = await restartedWithHalf('resume-stop');
    try {
      t.fake.setBehavior({ kind: 'echo', delayFor: (asked) => (asked.includes('途中') ? 20_000 : 0) });
      await makeAllDue(t.state, t.base);
      assert.equal(await t.server.idleTick(await t.server.session()), 'RESUMED');
      await until(async () => (await t.one(t.half.id)).state === 'working', '続きが走り出す', { timeoutMs: 15_000, everyMs: 30 });
      assert.equal((await t.post('/api/requests/stop', { id: t.half.id })).status, 200);
      await until(async () => (await t.one(t.half.id)).state === 'stopped', '続きが止まる', { timeoutMs: 15_000, everyMs: 50 });
      const got = await t.one(t.half.id);
      assert.deepEqual([got.cause, 'resumes' in got], ['user', false]);
      const info = await json(await fetch(`${t.base}/api/unfinished`));
      assert.equal((info.list as UnfinishedRow[]).some((u) => u.id === t.row.id), false, 'やり残しから外れる');
      assert.equal((info.canceled as { id: string }[]).some((c) => c.id === t.row.id), true, 'PC の画面から戻せる');
      t.fake.setBehavior({ kind: 'echo' });
      await makeAllDue(t.state, t.base);
      assert.notEqual(await t.server.idleTick(await t.server.session()), 'RESUMED');
      assert.equal((await t.one(t.half.id)).state, 'stopped');
    } finally {
      await t.done();
    }
  });

  test('起こし直したあと「やり直す」を押すと、元の会話の続きはやめ、新しい頼みだけが走る（同じ作業を 2 本で走らせない）', async () => {
    const t = await restartedWithHalf('retry');
    try {
      const oldMessages = async () => ((await json(await fetch(`${t.base}/api/conversations/messages?id=${t.half.conversationId}`))).messages as unknown[]).length;
      const before = await oldMessages();
      const sent = await json(await t.post('/api/send', { text: t.half.text, conversationId: null, request: true, retryOf: t.half.id }));
      assert.notEqual(sent.conversationId, t.half.conversationId);
      await until(async () => (await t.one(sent.requestId)).state === 'done', 'やり直しが終わる', { timeoutMs: 30_000, everyMs: 50 });
      // 元の頼みの続き（やり残し）はやめてある。見回りの時が来ても、元の会話で続きを始めない
      assert.equal(((await json(await fetch(`${t.base}/api/unfinished`))).list as UnfinishedRow[]).some((u) => u.id === t.row.id), false);
      await makeAllDue(t.state, t.base);
      assert.notEqual(await t.server.idleTick(await t.server.session()), 'RESUMED');
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(await oldMessages(), before, '元の会話は増えない');
      const old = await t.one(t.half.id);
      assert.deepEqual([old.state, old.cause, 'resumes' in old], ['stopped', 'restart', false]);
    } finally {
      await t.done();
    }
  });

  test('段に割った続き（頼みの会話の外で走る）の間も、「やり直す」は断り、「止める」は走っている続きを止める', async () => {
    const t = await restartedWithHalf('step');
    try {
      // 2 回目からの続きは段に割る。割る問いには二つの段を返し、一歩ずつの回は 20 秒かかる（止まらなければ 20 秒走る）
      t.fake.setBehavior({
        kind: 'echo',
        answerFor: (asked) => (asked.startsWith('依頼: 途中の頼み') ? '一つ目の段として、作業場を読んで様子を確かめる\n二つ目の段として、足りないところを書き足す' : undefined),
        delayFor: (asked) => (asked.includes('この一歩') ? 20_000 : 0),
      });
      // 一度試した扱いにして、手を付けてよい時刻にする
      await new UnfinishedWork(join(t.state, 'unfinished.jsonl')).bump(t.row.id, Date.now() - 10 * 60_000);
      const asked = t.fake.bodies.length;
      assert.equal(await t.server.idleTick(await t.server.session()), 'RESUMED');
      await until(async () => t.fake.bodies.slice(asked).some((b) => lastAsked(b).includes('この一歩')), '一歩目が走り出す', { timeoutMs: 15_000, everyMs: 30 });
      // 一歩目は頼みの会話の外で走るので、頼みは作業中に戻らず「続ける」のまま（この試験の前提）
      const during = await t.one(t.half.id);
      assert.deepEqual([during.state, during.resumes], ['stopped', true]);
      const count = ((await json(await fetch(`${t.base}/api/requests`))).requests as Listed[]).length;
      // やり直しは断る（受けると、一歩目と 2 本で同じ作業が走る）
      const again = await t.post('/api/send', { text: t.half.text, conversationId: null, request: true, retryOf: t.half.id });
      assert.equal(again.status, 409, JSON.stringify(await json(again)));
      assert.equal(((await json(await fetch(`${t.base}/api/requests`))).requests as Listed[]).length, count, '頼みを増やさない');
      // 止めると、走っている一歩目も止まる（止めないと、スマホは「止まった」と見せたまま、PC は一歩目を終わりまで進める）
      assert.equal((await t.post('/api/requests/stop', { id: t.half.id })).status, 200);
      await until(async () => (await json(await fetch(`${t.base}/api/approvals`))).busy === false
        && !((await json(await fetch(`${t.base}/api/jobs`))).jobs as { kind: string }[]).some((j) => j.kind === 'resume'),
      '一歩目が止まる（止まらなければ 20 秒走る）', { timeoutMs: 10_000, everyMs: 50 });
      const got = await t.one(t.half.id);
      assert.deepEqual([got.state, got.cause, 'resumes' in got], ['stopped', 'user', false]);
      assert.equal(((await json(await fetch(`${t.base}/api/unfinished`))).list as UnfinishedRow[]).some((u) => u.id === t.row.id), false, '続きはやめてある');
      await makeAllDue(t.state, t.base);
      assert.notEqual(await t.server.idleTick(await t.server.session()), 'RESUMED');
    } finally {
      await t.done();
    }
  });

  test('見回りが続きを始めるのと同時に「やり直す」を押しても、2 本で走らない（続きか、やり直しかの一方だけが進む）', async () => {
    const t = await restartedWithHalf('retry-race');
    try {
      t.fake.setBehavior({ kind: 'echo', delayFor: (asked) => (asked.includes('途中') ? 1500 : 0) });
      const oldMessages = async () => ((await json(await fetch(`${t.base}/api/conversations/messages?id=${t.half.conversationId}`))).messages as unknown[]).length;
      const before = await oldMessages();
      const count = ((await json(await fetch(`${t.base}/api/requests`))).requests as Listed[]).length;
      await makeAllDue(t.state, t.base);
      const asked = t.fake.bodies.length;
      // 見回りを回し、待たずに「やり直す」を送る（見回りが続きを支度している間に届く。前はここで、やり直しも続きも走った）
      const tick = t.server.idleTick(await t.server.session());
      const r = await t.post('/api/send', { text: t.half.text, conversationId: null, request: true, retryOf: t.half.id });
      const sent = await json(r);
      await tick;
      assert.ok(r.status === 202 || r.status === 409, `${r.status} ${JSON.stringify(sent)}`);
      const running = async () => (await json(await fetch(`${t.base}/api/conversations`))).runningAll as string[];
      if (r.status === 202) await until(async () => (await t.one(sent.requestId)).state === 'done', 'やり直しが終わる', { timeoutMs: 30_000, everyMs: 50 });
      else await until(async () => (await t.one(t.half.id)).state === 'done', '続きが終わる', { timeoutMs: 30_000, everyMs: 50 });
      await until(async () => (await running()).length === 0, '全部終わる', { timeoutMs: 30_000, everyMs: 50 });
      const got = t.fake.bodies.slice(asked).map(lastAsked);
      const continued = got.filter((x) => x.includes('前回の続きです')).length;
      const retried = got.filter((x) => !x.includes('前回の続きです') && x.includes(t.half.text)).length;
      assert.ok(continued + retried >= 1, `どちらも走っていない: ${JSON.stringify(got)}`);
      assert.ok(continued === 0 || retried === 0, `2 本で走った: ${JSON.stringify(got)}`);
      if (r.status === 202) {
        assert.equal(continued, 0);
        assert.equal(await oldMessages(), before, '元の会話は増えない');
        const old = await t.one(t.half.id);
        assert.deepEqual([old.state, 'resumes' in old], ['stopped', false]);
        assert.equal(((await json(await fetch(`${t.base}/api/unfinished`))).list as UnfinishedRow[]).some((u) => u.id === t.row.id), false, '元の頼みの続きはやめてある');
      } else {
        assert.equal(retried, 0);
        assert.equal(((await json(await fetch(`${t.base}/api/requests`))).requests as Listed[]).length, count, '頼みを増やさない');
      }
    } finally {
      await t.done();
    }
  });

  test('「止める」でやり残しをやめる書き込みが落ちても、見回りは続きを始めない（続きをやめたことを、始める直前に見る）', async () => {
    const t = await restartedWithHalf('stop-write-fails');
    const cancel = UnfinishedWork.prototype.cancel;
    let failed = 0;
    // やり残しを取り消す書き込みを、一度だけ落とす（ディスクが一杯・ほかが掴んでいるのと同じ）
    UnfinishedWork.prototype.cancel = async function (this: InstanceType<typeof UnfinishedWork>, ...args: Parameters<typeof cancel>): Promise<void> {
      if (failed === 0) { failed += 1; throw new Error('書けない（試験でわざと落とす）'); }
      return cancel.apply(this, args);
    };
    try {
      assert.equal(t.half.resumes, true);
      await t.post('/api/requests/stop', { id: t.half.id });
      assert.equal(failed, 1, '取り消しの書き込みを通っていない（この試験の前提が崩れた）');
      const got = await t.one(t.half.id);
      assert.deepEqual([got.state, got.cause, 'resumes' in got], ['stopped', 'user', false]);
      const rows = async () => (await json(await fetch(`${t.base}/api/unfinished`))).list as UnfinishedRow[];
      assert.ok((await rows()).some((u) => u.id === t.row.id), 'やり残しが残っていない（この試験の前提が崩れた）');
      // 書き損じたやり残しを見回りが拾っても、続きは始めず、そのやり残しをやめる（次の見回りが同じ一件で止まらない）
      await makeAllDue(t.state, t.base);
      const asked = t.fake.bodies.length;
      await t.server.idleTick(await t.server.session());
      await until(async () => !(await rows()).some((u) => u.id === t.row.id), 'やり残しがやめてある（続きを始めていれば、終わるまで残る）', { timeoutMs: 15_000, everyMs: 50 });
      assert.equal(t.fake.bodies.slice(asked).some((b) => lastAsked(b).includes('前回の続きです')), false, '止めた頼みの続きを始めた');
      const after = await t.one(t.half.id);
      assert.deepEqual([after.state, after.cause], ['stopped', 'user']);
    } finally {
      UnfinishedWork.prototype.cancel = cancel;
      await t.done();
    }
  });
});
