/**
 * KV を途中から消せないモデルでも、続けて頼んだ会話を頭から読み直さないこと。
 *
 * 上の層は、決まり（system）の末尾に、回ごとに変わるもの（今の時刻・計算した値・知識の蔵から）を載せる。
 * 履歴はその後ろに在るので、末尾が変わると、履歴の手前で前の回と食い違う。KV を途中から消せないモデル
 * （qwen35 など。ライブラリの `needsCheckpoints`）は、チェックポイント（前の回の入力の終わり・答えの終わり）までしか戻れず、
 * 食い違いがその手前に在ると全部読み直す（本物の 9B と 4B で、2 回目の入力 253 トークンを全部読んでいた）。
 *
 * ここで見るのは:
 * - 消せないモデルでは、前の回に読ませた形を保ち、決まりの変わった分をいまの問いの直前に足す。読むのは新しい分だけ
 * - 切る（`carry: false`）と、同じ流れで全部読み直す（対。直す前の形）
 * - 消せるモデルには、上の層の形のまま渡す（今までどおり）
 * - 続きでない・ツールが入っている・余計に持つ長さが上限を超えるときは、上の層の形のまま（`carryOver` が `undefined`）
 */
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { tempDir } from './tmp.ts';
import { DEFAULT_CHAT_SYSTEM, DEFAULT_SYSTEM, nowLine } from '../src/core/session.ts';
import { CARRY_SHARE, InProcRuntime, carryOver, type ChatMessage } from '../src/runtime/inproc.ts';

const running: InProcRuntime[] = [];
afterEach(async () => { for (const r of running.splice(0)) await r.shutdown(); });

/** ツールのある回で、作り物のモデルがツールを呼ぶ回数。 */
const CALLS = 4;

type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

/**
 * 本物の sequence の代わり。`hybrid` のときは、KV を途中から消せないモデルと同じに振る舞う:
 * 次の入力が、読んである列の続きならそのまま足す。途中で食い違うなら、食い違いより手前のいちばん近いチェックポイント
 * （前の回の入力の終わり・答えの終わり）まで戻り、チェックポイントが無ければ頭から全部読む。
 * `hybrid` でなければ、食い違った所から先だけを読む。
 */
function lib(hybrid: boolean) {
  const turns: Array<{ fresh: number; total: number; history: string[] }> = [];
  let calledTimes = 0;
  const load = async () => ({
    getLlama: async () => ({
      loadModel: async () => ({
        createContext: async () => ({ getSequence: () => ({ needsCheckpoints: hybrid }), dispose: async () => undefined }),
      }),
    }),
    LlamaChatSession: class {
      readonly sequence: { needsCheckpoints: boolean };
      #held: string[] = [];
      #marks: number[] = [];
      #next: string[] = [];
      constructor(o: { contextSequence: { needsCheckpoints: boolean } }) { this.sequence = o.contextSequence; }
      setChatHistory(history: Array<{ type: string; text?: unknown; response?: unknown }>) {
        this.#next = history.map((h) => `${h.type}:${JSON.stringify(h.text ?? h.response ?? '')}`);
      }
      async prompt(text: string, o: { onTextChunk?: (t: string) => void; functions?: Record<string, { handler: (a: unknown) => unknown }> } = {}) {
        const want = [...this.#next, `user:${JSON.stringify(text)}`];
        let same = 0;
        while (same < want.length && same < this.#held.length && want[same] === this.#held[same]) same += 1;
        const kept = !hybrid || same === this.#held.length ? same : Math.max(0, ...this.#marks.filter((m) => m <= same));
        turns.push({ fresh: want.length - kept, total: want.length, history: want });
        // ツールのある回は、`CALLS` 回までツールを呼ぶ。呼び出しの文は、履歴に入り直したときの形とは違う（本物と同じ）
        const read = o.functions?.['read_file'];
        if (read && calledTimes < CALLS) {
          calledTimes += 1;
          this.#held = [...want, `raw:${calledTimes}`];
          this.#marks = [...this.#marks.filter((m) => m <= kept), want.length];
          read.handler({ path: `${calledTimes}.txt` });
          return '';
        }
        const answer = `答え(${text})`;
        this.#held = [...want, `model:${JSON.stringify([answer])}`];
        this.#marks = [...this.#marks.filter((m) => m <= kept), want.length, want.length + 1];
        o.onTextChunk?.(answer);
        return answer;
      }
    },
  });
  return { load, turns };
}

async function send(url: string, ref: string, messages: Msg[]): Promise<string> {
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-priority': '0' },
    body: JSON.stringify({ model: ref, messages, stream: false }),
  });
  const body = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  return body.choices?.[0]?.message?.content ?? '';
}

async function start(hybrid: boolean, opts: { carry?: boolean; contextSize?: number } = {}) {
  const dir = await tempDir('aas-carry-');
  const ref = 'a.gguf';
  await writeFile(join(dir, ref), 'x');
  const { load, turns } = lib(hybrid);
  const logs: string[] = [];
  const rt = new InProcRuntime({
    modelsDir: dir, port: 0, load, sequences: 1, contextSize: opts.contextSize ?? 4096, onLog: (l) => logs.push(l),
    ...(opts.carry === undefined ? {} : { carry: opts.carry }),
  });
  running.push(rt);
  const { baseUrl } = await rt.ensureLoaded(ref);
  return { url: baseUrl, ref, turns, logs };
}

const RULES = '決まり';
const sys = (tail: string): Msg => ({ role: 'system', content: `${RULES}\n\n${tail}` });
const MOVED = '決まりの変わった分';

/** 3 回続けて頼む。決まりの末尾（時刻・計算した値）は、回ごとに変わる。 */
async function threeTurns(url: string, ref: string): Promise<void> {
  const a1 = await send(url, ref, [sys('## 今\n18:13\n\n## 計算\n- 1 + 1 = 2'), { role: 'user', content: '問い 1' }]);
  const a2 = await send(url, ref, [sys('## 今\n18:14'), { role: 'user', content: '問い 1' }, { role: 'assistant', content: a1 }, { role: 'user', content: '問い 2' }]);
  await send(url, ref, [
    sys('## 今\n18:14'), { role: 'user', content: '問い 1' }, { role: 'assistant', content: a1 },
    { role: 'user', content: '問い 2' }, { role: 'assistant', content: a2 }, { role: 'user', content: '問い 3' },
  ]);
}

describe('KV を途中から消せないモデルでも、続きの頼みは新しい分だけを読む', () => {
  test('前の回に読ませた形を保ち、決まりの変わった分は問いの直前に足す', async () => {
    const { url, ref, turns, logs } = await start(true);
    await threeTurns(url, ref);
    assert.deepEqual(turns.map((t) => ({ fresh: t.fresh, total: t.total })), [
      { fresh: 2, total: 2 },
      // 決まり・問い 1・答え 1 は読んである。読むのは、変わった決まりと問い 2 だけ
      { fresh: 2, total: 5 },
      // 決まりは 2 回目と同じなので、足すものは無い。読むのは問い 3 だけ
      { fresh: 1, total: 7 },
    ]);
    assert.deepEqual(turns[1]!.history, [
      `system:${JSON.stringify(`${RULES}\n\n## 今\n18:13\n\n## 計算\n- 1 + 1 = 2`)}`,
      `user:${JSON.stringify('問い 1')}`,
      `model:${JSON.stringify(['答え(問い 1)'])}`,
      `system:${JSON.stringify('前に渡した決まりのうち、次で始まる段落は外れました（いまの問いには当てはめないでください）: 「## 計算」\n\n## 今\n18:14')}`,
      `user:${JSON.stringify('問い 2')}`,
    ], '頭は 1 回目に読ませた決まりのまま。変わった段落から後ろだけを、問い 2 の直前に置く');
    assert.equal(logs.filter((l) => l.includes(MOVED)).length, 1, '足したことが記録に出る（足した回だけ）');
  });

  test('切る（carry: false）と、2 回目も 3 回目も頭から全部読み直す（対。直す前の形）', async () => {
    const { url, ref, turns, logs } = await start(true, { carry: false });
    await threeTurns(url, ref);
    assert.deepEqual(turns.map((t) => ({ fresh: t.fresh, total: t.total })), [
      { fresh: 2, total: 2 },
      // 決まりの末尾が変わったので、チェックポイント（1 回目の入力の終わり）より手前で食い違う。戻れるチェックポイントが無く、全部読む
      { fresh: 4, total: 4 },
      // 3 回目は決まりが同じなので、2 回目の答えの終わりのチェックポイントから続く
      { fresh: 1, total: 6 },
    ]);
    assert.equal(logs.filter((l) => l.includes(MOVED)).length, 0);
  });

  test('KV を途中から消せるモデルには、上の層の形のまま渡す', async () => {
    const { url, ref, turns, logs } = await start(false);
    await threeTurns(url, ref);
    assert.equal(turns[1]!.history[0], `system:${JSON.stringify(`${RULES}\n\n## 今\n18:14`)}`, '決まりは、その回に来たもの');
    assert.deepEqual(turns.map((t) => t.total), [2, 4, 6]);
    assert.equal(logs.filter((l) => l.includes(MOVED)).length, 0);
  });

  test('余計に持つ長さが上限を超えたら、上の層の形に戻して読み、そこから続ける', async () => {
    const window = 64;
    const cap = Math.floor(window / CARRY_SHARE);
    const { url, ref, turns } = await start(true, { contextSize: window });
    // 1 回目の決まりの末尾が長い。保つと、その分を余計に持つことになる
    const long = 'あ'.repeat(cap + 1);
    const a1 = await send(url, ref, [sys(long), { role: 'user', content: '問い 1' }]);
    const a2 = await send(url, ref, [sys('今 2'), { role: 'user', content: '問い 1' }, { role: 'assistant', content: a1 }, { role: 'user', content: '問い 2' }]);
    assert.equal(turns[1]!.history[0], `system:${JSON.stringify(`${RULES}\n\n今 2`)}`, '上の層の形のまま');
    assert.deepEqual({ fresh: turns[1]!.fresh, total: turns[1]!.total }, { fresh: 4, total: 4 });
    await send(url, ref, [
      sys('今 2'), { role: 'user', content: '問い 1' }, { role: 'assistant', content: a1 },
      { role: 'user', content: '問い 2' }, { role: 'assistant', content: a2 }, { role: 'user', content: '問い 3' },
    ]);
    assert.deepEqual({ fresh: turns[2]!.fresh, total: turns[2]!.total }, { fresh: 1, total: 6 }, '戻した形を元にして続く');
  });
});

describe('ツールを続けて呼ぶ回でも、手ごとに新しい分だけを読む', () => {
  const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }];
  type Wire = { role: string; content: string; tool_calls?: unknown[]; tool_call_id?: string };
  async function step(url: string, ref: string, messages: Wire[]): Promise<Wire> {
    const res = await fetch(`${url}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-priority': '0' },
      body: JSON.stringify({ model: ref, messages, tools, stream: false }),
    });
    const body = await res.json() as { choices: Array<{ message: Wire }> };
    return body.choices[0]!.message;
  }
  /** ツールを呼ばなくなるまで回す（上の層のループと同じ並べ方）。 */
  async function run(url: string, ref: string, messages: Wire[]): Promise<Wire[]> {
    for (let i = 0; i < 10; i += 1) {
      const m = await step(url, ref, messages);
      messages.push(m);
      if (!m.tool_calls?.length) return messages;
      for (const c of m.tool_calls as Array<{ id: string }>) messages.push({ role: 'tool', content: `中身 ${i + 1}`, tool_call_id: c.id });
    }
    throw new Error('終わりません');
  }

  test('前の手で読んだツールの結果を、次の手でもう一度読まない', async () => {
    const { url, ref, turns } = await start(true);
    await run(url, ref, [sys('## 今\n18:13'), { role: 'user', content: '問い 1' }]);
    // 2 手目から後は、呼び出しと結果・続きを促す一言の 2 つだけ
    assert.deepEqual(turns.map((t) => t.fresh), [2, 2, 2, 2, 2]);
  });

  test('切る（carry: false）と、読む量が手ごとに増えていく（対。直す前の形）', async () => {
    const { url, ref, turns } = await start(true, { carry: false });
    await run(url, ref, [sys('## 今\n18:13'), { role: 'user', content: '問い 1' }]);
    assert.deepEqual(turns.map((t) => t.fresh), [2, 2, 3, 4, 5]);
  });

  test('ツールで調べた回のあとの問いも、変わった決まりと問いだけを読む', async () => {
    const { url, ref, turns } = await start(true);
    const talk = await run(url, ref, [sys('## 今\n18:13'), { role: 'user', content: '問い 1' }]);
    await run(url, ref, [sys('## 今\n18:14'), ...talk.slice(1), { role: 'user', content: '問い 2' }]);
    assert.equal(turns.at(-1)!.fresh, 2);
    assert.ok(turns.at(-1)!.history.some((h) => h.includes('中身 4')), 'ツールの結果は履歴に残る');
  });
});

describe('別の決まりで動く回に、前の回の決まりを残さない', () => {
  const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }];
  const post = async (url: string, ref: string, messages: Msg[], given: unknown[] = []): Promise<void> => {
    const res = await fetch(`${url}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-priority': '0' },
      body: JSON.stringify({ model: ref, messages, stream: false, ...(given.length ? { tools: given } : {}) }),
    });
    await res.text();
  };
  const chat: Msg = { role: 'system', content: `${DEFAULT_CHAT_SYSTEM}\n\n${nowLine()}` };
  const work: Msg = { role: 'system', content: DEFAULT_SYSTEM };
  const talk: Msg[] = [{ role: 'user', content: 'これは何をするファイル?' }, { role: 'assistant', content: '計算です。' }, { role: 'user', content: '直して' }];
  const head = (m: Msg): string => `system:${JSON.stringify(m.content)}`;

  test('問いかけ（ツール無し）のあとに作業を頼むと、作業の決まりだけを読む（「作業として進めますか」と訊く決まりを残さない）', async () => {
    const { url, ref, turns } = await start(true);
    await post(url, ref, [chat, talk[0]!]);
    await post(url, ref, [work, ...talk], tools);
    assert.equal(turns[1]!.history[0], head(work));
    assert.ok(!turns[1]!.history.some((h) => h.includes('作業として進めますか')));
  });

  test('作業のあとに問いかけると、問いかけの決まりだけを読む', async () => {
    // 余計に持つ長さの上限に当たらない広さで見る（狭いと、長さで外れて、決まりの違いを見なくても通る）
    const { url, ref, turns } = await start(true, { contextSize: 16_384 });
    await post(url, ref, [work, talk[0]!], [{ ...tools[0]!, function: { ...tools[0]!.function, name: 'list_files' } }]);
    await post(url, ref, [chat, ...talk]);
    assert.equal(turns[1]!.history[0], head(chat));
    assert.ok(!turns[1]!.history.some((h) => h.includes('ソフトウェア開発の作業者')));
  });

  test('渡すツールが変わった回は、上の層の形のまま読む（定義は頭に在るので、どのみち頭から読み直しになる）', async () => {
    const { url, ref, turns } = await start(true);
    await post(url, ref, [sys('## 今\n18:13'), talk[0]!]);
    await post(url, ref, [sys('## 今\n18:14'), ...talk], tools);
    assert.equal(turns[1]!.history[0], head(sys('## 今\n18:14')));
  });
});

describe('carryOver', () => {
  const S1: ChatMessage = { role: 'system', content: '決まり\n\n## 今\n18:13\n\n## 計算\n- 1 + 1 = 2' };
  const Q1: ChatMessage = { role: 'user', content: '問い 1' };
  const A1: ChatMessage = { role: 'assistant', content: '答え 1' };
  const Q2: ChatMessage = { role: 'user', content: '問い 2' };
  const prev = { sent: [S1, Q1], plain: [S1, Q1] };

  test('決まりが同じなら、何も足さない', () => {
    assert.deepEqual(carryOver(prev, [S1, Q1, A1, Q2], 100), { messages: [S1, Q1, A1, Q2], moved: 0 });
  });

  test('決まりの段落が消えたら、外れたことを、問いの直前で伝える（前の回の決まりは、読ませたまま残るので、黙っていると効き続ける）', () => {
    const now: ChatMessage = { role: 'system', content: '決まり\n\n## 今\n18:13' };
    const got = carryOver(prev, [now, Q1, A1, Q2], 200)!;
    assert.deepEqual([got.messages.slice(0, 3), got.messages.at(-1)], [[S1, Q1, A1], Q2]);
    assert.equal(got.messages.length, 5);
    const note = got.messages[3]!;
    assert.equal(note.role, 'system');
    assert.match(note.content, /外れました.*「## 計算」/);
    assert.doesNotMatch(note.content, /## 今/, '残っている段落は挙げない');
    assert.equal(got.moved, note.content.length);
  });

  test('消えた段落と変わった段落が在れば、1 つの決まりにまとめて足す。同じ見出しで書き直した段落は、外れた物に数えない', () => {
    const now: ChatMessage = { role: 'system', content: '決まり\n\n## 今\n18:14' };
    const got = carryOver(prev, [now, Q1, A1, Q2], 200)!;
    assert.equal(got.messages.length, 5);
    assert.match(got.messages[3]!.content, /^前に渡した決まりのうち、.*「## 計算」\n\n## 今\n18:14$/);
    assert.doesNotMatch(got.messages[3]!.content, /「## 今」/);
  });

  test('最初の段落（だれとして答えるか）が違う決まりは、別の役の回なので、続きとして組まない', () => {
    const now: ChatMessage = { role: 'system', content: '別の役の決まり\n\n## 今\n18:13\n\n## 計算\n- 1 + 1 = 2' };
    assert.equal(carryOver(prev, [now, Q1, A1, Q2], 10_000), undefined);
  });

  test('利用者の決まりが消えたか変わったら、続きとして組まず、頭から読み直す（外れたと伝えても、4B は古い決まりに従い続けた）', () => {
    const at = (rules: string): ChatMessage => ({ role: 'system', content: `決まり\n\n${rules}\n\n## 今\n18:13` });
    const first = at('## 言葉\n- 英語で答える\n- 短く書く');
    const was = { sent: [first, Q1], plain: [first, Q1] };
    for (const [name, now] of [
      ['段落ごと消えた', { role: 'system', content: '決まり\n\n## 今\n18:13' }],
      ['段落の中の 1 行が消えた', at('## 言葉\n- 短く書く')],
      ['書き直した', at('## 言葉\n- 日本語で答える\n- 短く書く')],
    ] as [string, ChatMessage][]) assert.equal(carryOver(was, [now, Q1, A1, Q2], 10_000), undefined, name);
    // 足しただけなら、前の文は今も正しいので、足した分から後ろを問いの直前に置く
    const more = at('## 言葉\n- 英語で答える\n- 短く書く\n\n## 長さ\n- 1 行で');
    assert.deepEqual(carryOver(was, [more, Q1, A1, Q2], 10_000)!.messages.at(-2), { role: 'system', content: '## 長さ\n- 1 行で\n\n## 今\n18:13' });
  });

  test('最初に違う段落から後ろを、問いの直前に足す', () => {
    const now: ChatMessage = { role: 'system', content: '決まり\n\n## 今\n18:14\n\n## 計算\n- 2 + 2 = 4\n\n## 知識の蔵から\n- x' };
    const delta = '## 今\n18:14\n\n## 計算\n- 2 + 2 = 4\n\n## 知識の蔵から\n- x';
    assert.deepEqual(carryOver(prev, [now, Q1, A1, Q2], 100), {
      messages: [S1, Q1, A1, { role: 'system', content: delta }, Q2], moved: delta.length,
    });
  });

  test('前の回の続きでなければ、組まない', () => {
    assert.equal(carryOver(undefined, [S1, Q1, A1, Q2], 100), undefined, '前の回が無い');
    assert.equal(carryOver(prev, [S1, Q1], 100), undefined, '同じ頼みの送り直し');
    assert.equal(carryOver(prev, [S1, { role: 'user', content: '別の問い' }, A1, Q2], 100), undefined, '別の会話');
    assert.equal(carryOver(prev, [S1, A1, Q2], 100), undefined, '履歴が刈られた');
    assert.equal(carryOver(prev, [S1, Q1, Q2, Q2], 100), undefined, '前の問いの次が答えでない');
    assert.equal(carryOver(prev, [S1, Q1, A1, A1], 100), undefined, 'いちばん後ろが問いでない');
    assert.equal(carryOver(prev, [Q1, Q1, A1, Q2], 100), undefined, '頭が決まりでない');
  });

  const called = (path: string): ChatMessage => ({ role: 'assistant', content: '', tool_calls: [{ id: 'call_0', function: { name: 'read_file', arguments: `{"path":"${path}"}` } }] });
  const result: ChatMessage = { role: 'tool', content: '中身', tool_call_id: 'call_0' };
  test('ツールの跡が入っていても、続きなら組む', () => {
    assert.deepEqual(carryOver(prev, [S1, Q1, called('a'), result, Q2], 100)?.messages, [S1, Q1, called('a'), result, Q2]);
    assert.deepEqual(carryOver(prev, [S1, Q1, called('a'), result], 100)?.messages, [S1, Q1, called('a'), result], 'ツールの結果で終わる手');
    const silent = { ...called('a'), content: null } as unknown as ChatMessage;
    assert.deepEqual(carryOver(prev, [S1, Q1, silent, result, Q2], 100)?.messages, [S1, Q1, silent, result, Q2], '本文が null の呼び出し');
  });

  test('前の回に在った呼び出しや結果が変わっていれば、組まない', () => {
    const before = { sent: [S1, Q1, called('a'), result], plain: [S1, Q1, called('a'), result] };
    assert.notEqual(carryOver(before, [S1, Q1, called('a'), result, A1, Q2], 100), undefined);
    assert.equal(carryOver(before, [S1, Q1, called('b'), result, A1, Q2], 100), undefined, '引数が違う');
    assert.equal(carryOver(before, [S1, Q1, called('a'), { ...result, content: '縮めた' }, A1, Q2], 100), undefined, '結果が縮められた');
  });

  test('余計に持つ長さが上限を超えたら、組まない', () => {
    const tail = '## 今\n18:14\n\n## 計算\n- 20 + 20 = 40';
    const now: ChatMessage = { role: 'system', content: `決まり\n\n${tail}` };
    // 余計に持つのは、前の回の決まりの分
    const extra = S1.content.length + tail.length - now.content.length;
    assert.notEqual(carryOver(prev, [now, Q1, A1, Q2], extra), undefined);
    assert.equal(carryOver(prev, [now, Q1, A1, Q2], extra - 1), undefined);
  });
});
