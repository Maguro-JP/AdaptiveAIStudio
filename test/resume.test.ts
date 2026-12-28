/**
 * 終わらなかった作業を、こちらから拾って続ける。
 *
 * **これが「自律的に進める」の中身。**控えるだけでは、人が言い直すまで
 * 動かない。手が空いた時点で、こちらから始めること。
 *
 * ここでは、**人が一度も言い直していないこと**を見る。
 * 送るのは最初の一度だけ。そのあとは誰も何も言わない。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { tempDir } from './tmp.ts';
import { startFakeServer, type FakeServer } from './fake-server.ts';

// 置き場は**試験ごとに分ける**。共有すると、前の試験の控えと会話が
// 残ったまま次が走り、一緒に走らせたときだけ落ちる。
const dir = await tempDir('aas-resume-');
process.env.AAS_STATE_DIR = dir;

const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');
const { UnfinishedWork } = await import('../src/core/unfinished.ts');
const { Goals } = await import('../src/core/goals.ts');

/**
 * 偽モデルは、**試験ごとに一つ**。
 *
 * 一つを取り合うと、前の試験の続きが走っている最中に振る舞いを変えられ、
 * 一緒に走らせたときだけ落ちる。走らせる場所で結果が変わる試験は書かない。
 */
/** この試験だけの置き場に切り替える。**器を作る前に呼ぶ。** */
async function ownState(name: string): Promise<string> {
  const d = await tempDir(`aas-resume-${name}-`);
  process.env.AAS_STATE_DIR = d;
  return d;
}

function config(fake: FakeServer, root: string) {
  return {
    ...DEFAULT_CONFIG,
    providers: [{ id: 'p', kind: 'openai-compatible', baseUrl: fake.baseUrl, locality: 'local', models: ['m'] }],
        runtime: { kind: 'ollama' }, // 偽の相手（openai 互換）へ繋ぐ。既定（inproc）だと GGUF を探しに行く
    candidates: ['p:m'],
    agent: { root, approval: 'auto' },
  } as typeof DEFAULT_CONFIG;
}

/**
 * 依頼を一つ流し切る。**言い直すのは、ここ一度きり。**
 *
 * 待つのは「何か控えられた」ではなく「**この依頼が**控えられた」。
 * 前の試験の控えが残っていると、待たずに通り過ぎる。
 */
async function ask(base: string, text: string): Promise<{ id: string }> {
  const r = await fetch(`${base}/api/send`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  });
  assert.equal(r.status, 202, await r.text());
  for (let i = 0; i < 300; i += 1) {
    const info = await (await fetch(`${base}/api/unfinished`)).json() as {
      list: { id: string; request: string }[];
    };
    const mine = info.list.find((u) => u.request === text);
    if (mine) return mine;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  throw new Error(`控えられませんでした: ${text}`);
}

describe('やり残しを、こちらから拾う', () => {
  test('途中で止まった依頼が控えに残り、暇なときに続きが始まる', async () => {
    const state = await ownState('a');
    const root = await tempDir('aas-resume-root-');
    // **道具を使ってから、合図なしで止まる。**押し戻しても動かない形。
    // 実際にローカルの小さいモデルがする止まり方。
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'では、このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const mine = await ask(base, 'src を直して');

      // 控えに残っていること。**人はまだ何も言い直していない。**
      const first = await (await fetch(`${base}/api/unfinished`)).json() as {
        list: { id: string; request: string; why: string; attempts: number }[];
      };
      const got = first.list.find((u) => u.id === mine.id)!;
      assert.ok(got, `控えていない: ${JSON.stringify(first)}`);
      assert.equal(got.request, 'src を直して');
      assert.equal(got.why, 'noProgress');

      // すぐには戻らない。手が空いていても、間を置く。
      const session = await s.session();
      assert.notEqual(await s.idleTick(session), 'RESUMED', 'すぐ戻している');

      // 時が来たことにする（控えの時刻を過去にする）。
      const store = new UnfinishedWork(join(state, 'unfinished.jsonl'));
      await store.bump(mine.id, Date.now() - 60 * 60_000);

      // 今度は素直に終わる形にしておく。書いていないのに「直しました」と言う形は、押し戻して済んだとしない
      // （work-style の claimsWritten）ので、書かずに済む答えで終える
      fake.setBehavior({ kind: 'stream', text: 'src を見ました。直す所はありませんでした。' });

      // **ここが要点。人は何も言っていない。**手が空いたので、こちらから始める。
      assert.equal(await s.idleTick(session), 'RESUMED', 'こちらから続きを始めていない');

      // 続きが終わって、控えが片づくまで待つ。
      for (let i = 0; i < 300; i += 1) {
        const now = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string }[] };
        if (!now.list.some((u) => u.id === mine.id)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail('続きが終わっても控えが片づかない');
    } finally { await s.stop(); await fake.close(); }
  });

  /*
   * 断った命令をもう一度求めて打ち切った回を completed で返していたので、頼んだことが終わっていないのに「完了」と出て、
   * 打ち切った理由も画面に出なかった（B-039）。やり残しには入れない。入れると、見回りが自分から続け、続きの回は断った覚えを
   * 持たないので、同じ命令の許可を、利用者にまた聞く（諦めるまでに 3 回）
   */
  /** 承認の問いを、来るたびに断る。`stop()` で止める。`size` は、断った問いの数。 */
  function denyAll(base: string): { asked: Set<string>; stop: () => Promise<void> } {
    const asked = new Set<string>();
    let open = true;
    const loop = (async () => {
      while (open) {
        const { approvals } = await (await fetch(`${base}/api/approvals`)).json() as { approvals: { id: string }[] };
        for (const a of approvals) {
          asked.add(a.id);
          await fetch(`${base}/api/approve`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: a.id, approved: false }),
          });
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    })();
    return { asked, stop: async () => { open = false; await loop; } };
  }
  /** 走っている会話が無くなるまで待つ。 */
  async function settledDown(base: string): Promise<void> {
    for (let i = 0; i < 300; i += 1) {
      const c = await (await fetch(`${base}/api/conversations`)).json() as { running: string | null; runningAll: string[] };
      if (c.running === null && c.runningAll.length === 0) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail('終わらない');
  }
  const DENIED_CALL = { name: 'run_command', args: { command: 'node a.js' } };

  test('断った命令をもう一度求めて打ち切った依頼は、済んだとせず、理由を出す。やり残しには入れず、見回りが続けて同じ命令をまた聞くことも無い', async () => {
    await ownState('denied');
    const root = await tempDir('aas-resume-root-denied-');
    const fake = await startFakeServer({ kind: 'steps', calls: [DENIED_CALL, DENIED_CALL], then: '終わりました。' });
    const c = config(fake, root);
    const s = new UiServer({ config: { ...c, agent: { ...c.agent, approval: 'ask' } }, port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    const ends: { type?: string; reason?: string; detail?: string; denied?: boolean; checked?: string }[] = [];
    const cast = s.broadcast.bind(s);
    s.broadcast = (ev, at) => {
      const e = ev.type === 'session' ? ev.event as typeof ends[number] : {};
      if (e.type === 'finished' || e.type === 'settled') ends.push(e);
      cast(ev, at);
    };
    const deny = denyAll(base);
    try {
      const sent = await fetch(`${base}/api/send`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'a.js を動かして結果を教えて' }),
      });
      assert.equal(sent.status, 202, await sent.text());
      for (let i = 0; i < 300 && !ends.some((e) => e.type === 'settled'); i += 1) await new Promise((r) => setTimeout(r, 50));
      await settledDown(base);
      assert.equal(deny.asked.size, 1, `断った命令をもう一度聞いた: ${deny.asked.size} 回`);
      // 画面は、completed でない finished の detail だけを会話に出す（panels.js）。済んだ回ではないので、確かめ（npm test）も回さない
      assert.deepEqual(ends.map((e) => [e.type, e.reason, e.denied]), [['finished', 'noProgress', true], ['settled', 'noProgress', true]]);
      assert.match(ends[0]!.detail ?? '', /断った命令（node a\.js）/);
      assert.equal(ends[1]!.checked, 'notRun');
      const { list } = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string }[] };
      assert.deepEqual(list, [], 'やり残しに入れた（見回りが自分から続けて、断った命令をまた聞く）');
      // 時を進めても、見回りは続きを始めない
      const session = await s.session();
      const clock = Date.now;
      try {
        for (let i = 1; i <= 5; i += 1) {
          const at = clock() + i * 16 * 60_000;
          Date.now = () => at;
          assert.notEqual(await s.idleTick(session), 'RESUMED', `${i} 回目の見回りが、続きを始めた`);
        }
      } finally { Date.now = clock; }
      await settledDown(base);
      assert.equal(deny.asked.size, 1, `見回りのあとに、断った命令をまた聞いた: ${deny.asked.size} 回`);
    } finally { await deny.stop(); await s.stop(); await fake.close(); }
  });

  test('続きの回が、断った命令をもう一度求めて打ち切られたら、そのやり残しはやめる（後へ回して、同じ命令をまた聞かない）', async () => {
    const state = await ownState('denied-again');
    const root = await tempDir('aas-resume-root-denied-again-');
    // 1 回目は、ツールを使ってから、合図なしで止まる（やり残しに入る）
    const fake = await startFakeServer({ kind: 'stalls', name: 'list_files', args: { path: '.' }, then: 'このあと動かします。' });
    const c = config(fake, root);
    const s = new UiServer({ config: { ...c, agent: { ...c.agent, approval: 'ask' } }, port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    const logs: string[] = [];
    const cast = s.broadcast.bind(s);
    s.broadcast = (ev, at) => {
      if (ev.type === 'log') logs.push(ev.text);
      cast(ev, at);
    };
    const deny = denyAll(base);
    try {
      const mine = await ask(base, 'a.js を動かして結果を教えて');
      await settledDown(base);
      const store = new UnfinishedWork(join(state, 'unfinished.jsonl'));
      await store.bump(mine.id, Date.now() - 60 * 60_000);
      // 続きの回は、同じ命令を求め続ける（段取りを立てる問い合わせに 1 つ使われても、2 つは続く）
      fake.setBehavior({ kind: 'steps', calls: [DENIED_CALL, DENIED_CALL, DENIED_CALL], then: '終わりました。' });
      assert.equal(await s.idleTick(await s.session()), 'RESUMED');
      let left = true;
      for (let i = 0; i < 300 && left; i += 1) {
        const now = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string }[] };
        left = now.list.some((u) => u.id === mine.id);
        if (left) await new Promise((r) => setTimeout(r, 50));
      }
      await settledDown(base);
      assert.equal(left, false, 'やり残しを残した（後へ回すと、見回りがまた始めて、断った命令をまた聞く）');
      assert.equal(deny.asked.size, 1, `断った命令をもう一度聞いた: ${deny.asked.size} 回`);
      assert.ok(logs.some((l) => /断った命令をもう一度求めたので、やり残しの続きはやめました/.test(l)), logs.join(' / '));
      // 利用者がやめた物と同じに、PC の画面の「戻す」から戻せる
      assert.ok((await store.canceledSince(0)).some((u) => u.id === mine.id), '「戻す」に出ない');
    } finally { await deny.stop(); await s.stop(); await fake.close(); }
  });

  /*
   * 確かめが落ちて直させる回は、作る回とは別の run になる。断った命令の覚えを run ごとに作り直していたので、直させる回が
   * 同じ命令の許可をまた聞き、打ち切っても合図（denied）を捨てていたので、やり残しに入って、見回りが自分から続けた（B-077）
   */
  /** 書き込みは許し、命令は断る。`commands` は、命令の許可を聞かれた数。 */
  function allowWritesOnly(base: string): { commands: Set<string>; stop: () => Promise<void> } {
    const commands = new Set<string>();
    let open = true;
    const loop = (async () => {
      while (open) {
        const { approvals } = await (await fetch(`${base}/api/approvals`)).json() as { approvals: { id: string; request: { kind: string } }[] };
        for (const a of approvals) {
          const write = a.request.kind === 'write';
          if (!write) commands.add(a.id);
          await fetch(`${base}/api/approve`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: a.id, approved: write }),
          });
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    })();
    return { commands, stop: async () => { open = false; await loop; } };
  }
  const WRITE_NEW = { name: 'write_file', args: { path: 'new.js', content: 'export const a = 1;\n' } };
  const WRITE_FIXED = { name: 'write_file', args: { path: 'fixed.js', content: 'export const b = 2;\n' } };
  type Seen = { type?: string; reason?: string; detail?: string; denied?: boolean; checked?: string; verified?: boolean; event?: { type: string; reason?: string; detail?: string } };
  /**
   * 確かめ（node check.mjs）は、new.js が在って fixed.js が無い間だけ落ちる。作る回は、命令を断られたあと new.js を書いて終える。
   * 確かめが落ちたら、直させる回の手を `fixing` に替える。
   */
  async function deniedThenVerified(name: string, fixing: { name: string; args: Record<string, unknown> }[]) {
    await ownState(name);
    const root = await tempDir(`aas-resume-root-${name}-`);
    await writeFile(join(root, 'check.mjs'), "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('new.js') && !existsSync('fixed.js') ? 1 : 0);\n");
    const fake = await startFakeServer({ kind: 'steps', calls: [DENIED_CALL, WRITE_NEW], then: '書きました。' });
    const c = config(fake, root);
    const s = new UiServer({ config: { ...c, agent: { ...c.agent, approval: 'ask', verify: { command: 'node check.mjs' } } } as typeof c, port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    const seen: Seen[] = [];
    const cast = s.broadcast.bind(s);
    s.broadcast = (ev, at) => {
      const e = ev.type === 'session' ? ev.event as Seen : {};
      if (e.type === 'finished' || e.type === 'settled' || e.type === 'verify') seen.push(e);
      // 直させる回は、作る回の 2 手（断られた命令と、書き込み）の続きから始まる
      if (e.type === 'verify' && e.event?.type === 'failed') fake.setBehavior({ kind: 'steps', calls: [DENIED_CALL, WRITE_NEW, ...fixing], then: '終わりました。' });
      cast(ev, at);
    };
    const answer = allowWritesOnly(base);
    const close = async (): Promise<void> => { await answer.stop(); await s.stop(); await fake.close(); };
    try {
      const sent = await fetch(`${base}/api/send`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'new.js を作って a を書いて' }),
      });
      assert.equal(sent.status, 202, await sent.text());
      for (let i = 0; i < 600 && !seen.some((e) => e.type === 'settled'); i += 1) await new Promise((r) => setTimeout(r, 50));
      await settledDown(base);
    } catch (e) { await close(); throw e; }
    const verify = seen.filter((e) => e.type === 'verify').map((e) => e.event!);
    return { s, base, root, answer, close, verify, settled: seen.find((e) => e.type === 'settled') };
  }

  test('確かめが落ちて直させる回は、作る回で断った命令をまた聞かない。確かめ直しても落ちたままなら、やり残しに入れず、見回りも続けない', async () => {
    const r = await deniedThenVerified('denied-fix', Array.from({ length: 12 }, () => DENIED_CALL));
    try {
      assert.equal(r.answer.commands.size, 1, `直させる回が、断った命令をもう一度聞いた: ${r.answer.commands.size} 回`);
      // 打ち切ったあとに 1 回だけ確かめ直し、落ちたままなので、次を直させずに終える（訳は、会話に出る）
      assert.deepEqual(r.verify.map((e) => e.type), ['running', 'failed', 'fixing', 'running', 'failed', 'giveUp']);
      assert.equal(r.verify.at(-1)!.reason, 'halted');
      assert.match(r.verify.at(-1)!.detail ?? '', /断った命令（node a\.js）/);
      assert.deepEqual([r.settled?.reason, r.settled?.checked, r.settled?.verified, r.settled?.denied], ['completed', 'failed', false, true]);
      const { list } = await (await fetch(`${r.base}/api/unfinished`)).json() as { list: { id: string }[] };
      assert.deepEqual(list, [], 'やり残しに入れた（見回りが自分から続けて、断った命令をまた聞く）');
      const session = await r.s.session();
      const clock = Date.now;
      try {
        for (let i = 1; i <= 5; i += 1) {
          const at = clock() + i * 16 * 60_000;
          Date.now = () => at;
          assert.notEqual(await r.s.idleTick(session), 'RESUMED', `${i} 回目の見回りが、続きを始めた`);
        }
      } finally { Date.now = clock; }
      await settledDown(r.base);
      assert.equal(r.answer.commands.size, 1, `見回りのあとに、断った命令をまた聞いた: ${r.answer.commands.size} 回`);
    } finally { await r.close(); }
  });

  test('直させる回が、直したあとに断った命令を求めて打ち切られても、確かめ直して通れば、通ったと言う（直しを捨てない）', async () => {
    const r = await deniedThenVerified('denied-fixed', [WRITE_FIXED, ...Array.from({ length: 8 }, () => DENIED_CALL)]);
    try {
      assert.equal(r.answer.commands.size, 1, `直させる回が、断った命令をもう一度聞いた: ${r.answer.commands.size} 回`);
      assert.deepEqual(r.verify.map((e) => e.type), ['running', 'failed', 'fixing', 'running', 'passed']);
      assert.deepEqual([r.settled?.reason, r.settled?.checked, r.settled?.verified, r.settled?.denied], ['completed', 'passed', true, undefined]);
      assert.equal(await readFile(join(r.root, 'fixed.js'), 'utf8'), 'export const b = 2;\n');
    } finally { await r.close(); }
  });

  test('**続きのやりとりは、元の会話のファイルへ書く**（いま本体に載っている別の会話へ書かない）', async () => {
    const state = await ownState('conv');
    const root = await tempDir('aas-resume-root-conv-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'では、このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    const post = (p: string, body: unknown) => fetch(base + p, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const idle = async () => {
      for (let i = 0; i < 300; i += 1) {
        const c = await (await fetch(`${base}/api/conversations`)).json() as { running: string | null; runningAll: string[] };
        if (c.running === null && c.runningAll.length === 0) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail('終わらない');
    };
    try {
      // 会話 A の依頼が止まって、やり残しになる
      const mine = await ask(base, 'A の依頼を直して');
      await idle();
      const a = (await (await fetch(`${base}/api/conversations`)).json() as { current: string }).current;
      // 別の会話 B を開いて、1ターンやりとりする（本体には B が載る）
      fake.setBehavior({ kind: 'stream', text: 'B の答え' });
      await post('/api/conversations', {});
      const b = (await (await post('/api/send', { text: 'B の依頼' })).json() as { conversationId: string }).conversationId;
      await idle();
      assert.notEqual(a, b);

      // 時を進め、続きを始めさせる
      await new UnfinishedWork(join(state, 'unfinished.jsonl')).bump(mine.id, Date.now() - 60 * 60_000);
      fake.setBehavior({ kind: 'stream', text: '続きを直しました' });
      assert.equal(await s.idleTick(await s.session()), 'RESUMED');
      for (let i = 0; i < 300; i += 1) {
        const now = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string }[] };
        if (!now.list.some((u) => u.id === mine.id)) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await idle();
      const talk = (id: string) => readFile(join(state, 'conversations', `${id}.jsonl`), 'utf8');
      assert.match(await talk(a), /続きを直しました/, '続きのやりとりが、元の会話に無い');
      assert.doesNotMatch(await talk(b), /続きを直しました|前回の続きです/, '続きのやりとりを、別の会話のファイルへ書いた');
    } finally { await s.stop(); await fake.close(); }
  });

  test('利用者は、やめられる', async () => {
    // **見えて、やめられること。**知らないうちに勝手に動き続けるのが
    // いちばん怖い。
    await ownState('b');
    const root = await tempDir('aas-resume-root2-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const { id } = await ask(base, 'docs を直して');
      const del = await fetch(`${base}/api/unfinished?id=${id}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      const after = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string }[]; canceled: { id: string; request: string }[] };
      assert.ok(!after.list.some((u) => u.id === id), 'やめたのに残っている');
      // 立ち上げてからやめたものは、戻す口に並ぶ（画面が読み直しても消えない）
      assert.deepEqual(after.canceled.map((c) => [c.id, c.request]), [[id, 'docs を直して']]);
      // 押し間違えは戻せる（元の依頼の文は、やり残しの記録にしか無い）
      const back = await fetch(`${base}/api/unfinished/reopen`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
      });
      assert.equal(back.status, 200);
      const again = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string; request: string }[] };
      assert.equal(again.list.find((u) => u.id === id)?.request, 'docs を直して', '戻していない');
      assert.deepEqual((again as unknown as { canceled: unknown[] }).canceled, [], '戻したのに、戻す口に残っている');
      const unknown = await fetch(`${base}/api/unfinished/reopen`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'u-none' }),
      });
      assert.equal(unknown.status, 404);
      assert.equal(((await unknown.json()) as { gone?: boolean }).gone, true);
    } finally { await s.stop(); await fake.close(); }
  });

  test('動いている間に機械の時計が戻っても、そのあとでやめたものは、戻す口に並ぶ', async () => {
    // 立ち上げた時刻より後にやめた分だけを並べるので、時計が戻ると、やめた時刻が立ち上げた時刻より前になり、押し間違えを戻せなかった
    await ownState('b-clock');
    const root = await tempDir('aas-resume-root2c-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    const realNow = Date.now;
    try {
      const { id } = await ask(base, 'docs を直して');
      Date.now = () => realNow() - 60 * 60 * 1000; // 立ち上げたあとで、1 時間戻る
      const del = await fetch(`${base}/api/unfinished?id=${id}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      const after = await (await fetch(`${base}/api/unfinished`)).json() as { canceled: { id: string }[] };
      assert.deepEqual(after.canceled.map((c) => c.id), [id], '時計が戻ったあとでやめたものが、戻す口に無い');
    } finally { Date.now = realNow; await s.stop(); await fake.close(); }
  });

  test('やめたものを並べられなかったら、空の「戻す」に見せず、訳を言う（抱えているものの一覧は、そのまま返す）', async () => {
    await ownState('b-unlisted');
    const root = await tempDir('aas-resume-root2u-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    const real = UnfinishedWork.prototype.canceledSince;
    try {
      const { id } = await ask(base, 'docs を直して');
      UnfinishedWork.prototype.canceledSince = () => Promise.reject(new Error('読めない'));
      const got = await (await fetch(`${base}/api/unfinished`)).json() as { list: { id: string }[]; canceled: unknown[]; error?: string };
      assert.ok(got.list.some((u) => u.id === id), '抱えているものの一覧まで落としている');
      assert.deepEqual(got.canceled, []);
      assert.match(got.error ?? '', /やめたものを並べられません（読めない）/, '並べられなかったことを言っていない');
    } finally { UnfinishedWork.prototype.canceledSince = real; await s.stop(); await fake.close(); }
  });

  test('**やめた依頼の段取りも閉じる**（開いたまま残すと、同じ依頼をもう一度頼んだときに古い段取りの続きから始める）', async () => {
    const state = await ownState('b2');
    const root = await tempDir('aas-resume-root2b-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const { id } = await ask(base, 'tests を直して');
      assert.ok(await new UnfinishedWork(join(state, 'unfinished.jsonl')).add({ request: 'docs も直して', why: 'maxTurns', note: '' }));
      const goals = new Goals(join(state, 'goals.jsonl'));
      await goals.open('tests を直して', ['読む', '直す']);
      await goals.open('docs も直して', ['読む']);
      const del = await fetch(`${base}/api/unfinished?id=${id}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      assert.deepEqual((await goals.list()).map((g) => g.request), ['docs も直して'],
        'やめた依頼の段取りが開いたまま、または生きている依頼の段取りまで閉じた');
    } finally { await s.stop(); await fake.close(); }
  });

  test('**一段を進めている最中にやめたら、「片づきました」と言わず、やり残しの記録に done も書かない**', async () => {
    const state = await ownState('b3');
    const root = await tempDir('aas-resume-root2c-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const logs: string[] = [];
    let unfinishedEvents = 0;
    const orig = s.broadcast.bind(s);
    (s as { broadcast: unknown }).broadcast = (m: { type: string; level?: string; text?: string }) => {
      if (m.type === 'log') logs.push(`${m.level}: ${m.text}`);
      if (m.type === 'unfinished') unfinishedEvents += 1;
      return orig(m as Parameters<typeof orig>[0]);
    };
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const { id } = await ask(base, 'lib を直して');
      // 一度落ちたことにして、時を過去にする（次の見回りで段に割って進める）。
      await new UnfinishedWork(join(state, 'unfinished.jsonl')).bump(id, Date.now() - 60 * 60_000);
      fake.setBehavior({ kind: 'stream', text: 'ファイルを読んで確かめる\nテストを直して走らせる\n' });
      const session = await s.session();
      const asked = fake.requests;
      assert.equal(await s.idleTick(session), 'RESUMED');
      // 割り終えたら、一段をゆっくりにする（その間にやめる）。
      for (let i = 0; i < 2000 && fake.requests === asked; i += 1) await new Promise((r) => setTimeout(r, 5));
      fake.setBehavior({ kind: 'echo', delayMs: 800 });
      const goals = new Goals(join(state, 'goals.jsonl'));
      for (let i = 0; i < 300 && (await goals.list()).length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
      assert.equal((await goals.list()).length, 1, '段取りが立っていない');
      const logsAtCancel = logs.length;
      const eventsAtCancel = unfinishedEvents;
      const del = await fetch(`${base}/api/unfinished?id=${id}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      // やめた口の知らせ（一回）と、一段の終わりの知らせ（一回以上）を待つ。
      for (let i = 0; i < 400 && unfinishedEvents < eventsAtCancel + 2; i += 1) await new Promise((r) => setTimeout(r, 25));
      assert.ok(unfinishedEvents >= eventsAtCancel + 2, '一段が終わっていない');
      const after = logs.slice(logsAtCancel);
      assert.deepEqual(after.filter((l) => /片づきました|諦めました|割り直しても通りませんでした|しばらく置いて/.test(l)), [],
        `やめた依頼について、片づいた・諦めたと言った: ${after.join(' / ')}`);
      const raw = await readFile(join(state, 'unfinished.jsonl'), 'utf8');
      assert.ok(!raw.includes('"how":"done"'), `やめた依頼に done を書き足した: ${raw}`);
      assert.deepEqual(await goals.list(), [], '段取りが開いたまま');
    } finally { await s.stop(); await fake.close(); }
  });

  test('**一段を進めている最中にやめて戻しても、その一段で依頼全体を片づけない**（戻す口は、その回の間は断る）', async () => {
    const state = await ownState('b4');
    const root = await tempDir('aas-resume-root2d-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'このあと直します。',
    });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const logs: string[] = [];
    let unfinishedEvents = 0;
    const orig = s.broadcast.bind(s);
    (s as { broadcast: unknown }).broadcast = (m: { type: string; level?: string; text?: string }) => {
      if (m.type === 'log') logs.push(`${m.level}: ${m.text}`);
      if (m.type === 'unfinished') unfinishedEvents += 1;
      return orig(m as Parameters<typeof orig>[0]);
    };
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const { id } = await ask(base, 'app を直して');
      const path = join(state, 'unfinished.jsonl');
      await new UnfinishedWork(path).bump(id, Date.now() - 60 * 60_000);
      fake.setBehavior({ kind: 'stream', text: 'ファイルを読んで確かめる\nテストを直して走らせる\n' });
      const session = await s.session();
      const asked = fake.requests;
      assert.equal(await s.idleTick(session), 'RESUMED');
      for (let i = 0; i < 2000 && fake.requests === asked; i += 1) await new Promise((r) => setTimeout(r, 5));
      // 一段は「済んだ」で返す（ここで落ちると、依頼全体を片づけるかが見える）
      fake.setBehavior({ kind: 'echo', delayMs: 800 });
      const goals = new Goals(join(state, 'goals.jsonl'));
      for (let i = 0; i < 300 && (await goals.list()).length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
      assert.equal((await goals.list()).length, 1, '段取りが立っていない');
      const logsAtCancel = logs.length;
      const eventsAtCancel = unfinishedEvents;
      const attemptsBefore = (await new UnfinishedWork(path).list()).find((u) => u.id === id)!.attempts;
      assert.equal((await fetch(`${base}/api/unfinished?id=${id}`, { method: 'DELETE' })).status, 200);
      const refused = await fetch(`${base}/api/unfinished/reopen`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
      });
      assert.equal(refused.status, 409, '走っている回の最中に戻した');
      assert.notEqual(((await refused.json()) as { gone?: boolean }).gone, true, '回が終われば戻せるのに、戻す口を下げさせる');
      // 口を通らずに戻った場合（別のタブ・手で）も、一段の終わりで依頼全体を「片づいた」にしない
      assert.equal(await new UnfinishedWork(path).reopen(id), 'reopened');
      for (let i = 0; i < 400 && unfinishedEvents < eventsAtCancel + 2; i += 1) await new Promise((r) => setTimeout(r, 25));
      assert.ok(unfinishedEvents >= eventsAtCancel + 2, '一段が終わっていない');
      const after = logs.slice(logsAtCancel);
      assert.deepEqual(after.filter((l) => /片づきました/.test(l)), [], `一段で依頼全体を片づけた: ${after.join(' / ')}`);
      const raw = await readFile(path, 'utf8');
      assert.ok(!raw.includes('"how":"done"'), `戻した依頼に done を書いた: ${raw}`);
      const back = (await new UnfinishedWork(path).list()).find((u) => u.id === id);
      assert.ok(back, '戻した依頼が残っていない');
      // 段取りの外で閉じられた一段の結果は、やり残しに書かない（済めば片づけ、落ちればやり直しの回数を足していた）
      assert.equal(back.attempts, attemptsBefore, `閉じた段取りの一段の結果を、やり残しに書いた: ${raw}`);
    } finally { await s.stop(); await fake.close(); }
  });

  // 一段を ■ で止めても、その段を「落ちた」と数えない（回数を増やさない・割り直さない・塞がない）。止めた直後の見回りで同じ段を始め直さない
  test('**一段を止めても、落ちた回に数えない**', async () => {
    const state = await ownState('stop-step');
    const root = await tempDir('aas-resume-stop-step-');
    const fake = await startFakeServer({ kind: 'stalls', name: 'list_files', args: { path: '.' }, then: 'このあと直します。' });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    let unfinishedEvents = 0;
    const orig = s.broadcast.bind(s);
    (s as { broadcast: unknown }).broadcast = (m: { type: string }) => {
      if (m.type === 'unfinished') unfinishedEvents += 1;
      return orig(m as Parameters<typeof orig>[0]);
    };
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const { id } = await ask(base, 'lib を直して');
      const work = new UnfinishedWork(join(state, 'unfinished.jsonl'));
      await work.bump(id, Date.now() - 60 * 60_000);
      const attemptsBefore = (await work.list()).find((u) => u.id === id)!.attempts;
      fake.setBehavior({ kind: 'stream', text: 'ファイルを読んで確かめる\nテストを直して走らせる\n' });
      const session = await s.session();
      const asked = fake.requests;
      assert.equal(await s.idleTick(session), 'RESUMED');
      for (let i = 0; i < 2000 && fake.requests === asked; i += 1) await new Promise((r) => setTimeout(r, 5));
      fake.setBehavior({ kind: 'hang' }); // 一段は返事を待ち続ける（その間に止める）
      const goals = new Goals(join(state, 'goals.jsonl'));
      for (let i = 0; i < 300 && (await goals.list()).length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
      const at = unfinishedEvents;
      await fetch(`${base}/api/abort`, { method: 'POST' });
      for (let i = 0; i < 400 && unfinishedEvents === at; i += 1) await new Promise((r) => setTimeout(r, 25));
      const [goal] = await goals.list();
      assert.ok(goal, '止めただけで段取りが閉じた');
      assert.deepEqual(goal.steps.map((st) => [st.state, st.attempts]), [['pending', 0], ['pending', 0]],
        '止めた段を落ちた回に数えた');
      const item = (await work.list()).find((u) => u.id === id);
      assert.equal(item?.attempts, attemptsBefore, 'やり残しの回数が進んだ');
      assert.ok((item?.nextAt ?? 0) > Date.now(), '止めた直後に、また拾える状態のまま');
    } finally { await s.stop(); await fake.close(); }
  });

  test('片づいた依頼は、控えない（対）', async () => {
    // 何でも控えると、終わったものまで蒸し返して回り続ける。
    await ownState('c');
    const root = await tempDir('aas-resume-root3-');
    const fake = await startFakeServer({ kind: 'stream', text: '説明しました。' });
    const s = new UiServer({ config: config(fake, root), port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const before = (await (await fetch(`${base}/api/unfinished`)).json() as { list: unknown[] }).list.length;
      await fetch(`${base}/api/send`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'この関数は何ですか' }),
      });
      // **決め打ちで待たない。**待ちが短いと「まだ控えられていないだけ」を
      // 「控えていない」と読んでしまい、壊れていても通る。
      // 答えが会話に載るまで待ってから、控えの数を見る。
      const until = Date.now() + 30_000;
      for (;;) {
        const list = await (await fetch(`${base}/api/conversations`)).json() as { list?: { id: string }[] };
        const id = list.list?.[0]?.id;
        if (id) {
          const msgs = await (await fetch(`${base}/api/conversations/messages?id=${id}`)).json() as { messages?: { role?: string }[] };
          if ((msgs.messages ?? []).some((m) => m.role === 'assistant')) break;
        }
        if (Date.now() >= until) assert.fail('答えが返ってこない');
        await new Promise((r) => setTimeout(r, 50));
      }
      const after = (await (await fetch(`${base}/api/unfinished`)).json() as { list: unknown[] }).list.length;
      assert.equal(after, before, '終わったものまで控えている');
    } finally { await s.stop(); await fake.close(); }
  });
});

describe('思いつきを切っても、頼まれたことは放り出さない', () => {
  test('initiative を切っても、やり残しは拾う', async () => {
    // 「勝手に考え始めないでほしい」と「頼んだことを途中で放り出してよい」は
    // まったく別の話。ここを一つの栓にしていたので、思いつきを切った人は
    // やり残しの拾い上げごと失っていた。
    const state = await ownState('d');
    const root = await tempDir('aas-resume-root4-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' }, then: 'このあと直します。',
    });
    const s = new UiServer({
      config: { ...config(fake, root), initiative: { enabled: false } },
      port: 0,
    });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const mine = await ask(base, 'test を直して');
      const store = new UnfinishedWork(join(state, 'unfinished.jsonl'));
      await store.bump(mine.id, Date.now() - 60 * 60_000);
      fake.setBehavior({ kind: 'stream', text: '直しました。' });
      const session = await s.session();
      assert.equal(await s.idleTick(session), 'RESUMED', '思いつきを切ると、やり残しまで止まる');
    } finally { await s.stop(); await fake.close(); }
  });

  test('思いつきの方は、切れている（対）', async () => {
    // 切ったのに考え始めるなら、切れていない。
    await ownState('e');
    const root = await tempDir('aas-resume-root5-');
    const fake = await startFakeServer({ kind: 'stream', text: 'はい' });
    const s = new UiServer({
      config: { ...config(fake, root), initiative: { enabled: false } },
      port: 0,
    });
    await s.start();
    try {
      const session = await s.session();
      // やり残しは無い。思いつきに進まず、そこで止まること。
      assert.equal(await s.idleTick(session), 'HELD');
    } finally { await s.stop(); await fake.close(); }
  });
});

/**
 * やり残しは、走った作業場で続ける。
 *
 * やり残しの記録は一つで、作業場ごとに分かれていなかった。作業場を変えたあとの見回りは、前の作業場の依頼を
 * 新しい作業場で続けていた（別のプロジェクトのファイルを、その依頼のつもりで書き換える）。
 */
describe('やり残しは、走った作業場で続ける', () => {
  test('記録に走った作業場が残り、別の作業場を開いているときは続けない', async () => {
    const state = await ownState('root');
    const root = await tempDir('aas-resume-rootA-');
    const other = await tempDir('aas-resume-rootB-');
    const fake = await startFakeServer({
      kind: 'stalls', name: 'list_files', args: { path: '.' },
      then: 'では、このあと直します。',
    });
    const s = new UiServer({ config: { ...config(fake, root), initiative: { enabled: false } }, port: 0 });
    const base = (await s.start()).replace(/\/$/, '');
    try {
      const mine = await ask(base, 'README を直して');
      const store = new UnfinishedWork(join(state, 'unfinished.jsonl'));
      const kept = (await store.list()).find((u) => u.id === mine.id)!;
      assert.equal(kept.root, root, '走った作業場を記録していない');

      // 別の作業場の分だけにする（今のものは片づけ、別の作業場の記録を時が来た形で置く）
      await store.cancel(mine.id);
      const elsewhere = await store.add({ request: '別のプロジェクトの依頼', why: 'maxTurns', note: 'x', root: other });
      assert.ok(elsewhere);
      await store.bump(elsewhere.id, Date.now() - 60 * 60_000);
      fake.setBehavior({ kind: 'stream', text: '直しました。' });
      const session = await s.session();
      assert.equal(await s.idleTick(session), 'HELD', '別の作業場の依頼を、この作業場で続けた');
    } finally { await s.stop(); await fake.close(); }
  });
});
