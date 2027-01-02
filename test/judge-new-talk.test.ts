/**
 * 新しい会話の最初の一言を、前の会話の回への指摘として判じない（B-129）。
 *
 * 頼みが終わるたびに、利用者の一言が指摘かどうかを、補助の呼び出しで判じる。材料に「直前の指示」と「それに対してこちらがしたこと」を
 * 添える（`conv.lastTurn`）。会話を作り直しても・切り替えても、これが前の会話のまま残っていた。
 * 本物の GitHub で通した回（2027-01-02）。issue を 1 件訊いた会話のあと、新しい会話で issue の一覧を頼んだら、その頼みが
 * 「前の回（issue を 1 件訊いた回）への指摘」として判じられ、指摘でない頼みが「二度としないこと」に覚えられた。
 *
 * 直前の回は、その会話の物。会話を作り直す・切り替えるときに、一緒に切る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { until } from './until.ts';
import { startFakeServer } from './fake-server.ts';

const dir = await tempDir('aas-judge-new-talk-');
process.env.AAS_HOME = dir;
process.env.AAS_STATE_DIR = join(dir, 'state');
const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');

describe('指摘かどうかを判じる材料は、その会話の直前の回だけ', () => {
  test('**新しい会話・切り替えた会話の最初の一言に、前の会話の回を添えない**（同じ会話の続きには添える）', async () => {
    const fake = await startFakeServer({ kind: 'stream', text: '済みました。\nTASK_DONE\n' });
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
      } as never,
    });
    const base = (await server.start()).replace(/\/$/, '');
    const json = async <T>(r: Response): Promise<T> => await r.json() as T;
    const post = (p: string, body?: unknown) => fetch(base + p, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
    });
    /** その一言を判じた問い（回のあとで走るので、届くまで見る）。 */
    const judged = async (said: string): Promise<string> => {
      const find = (): string | undefined => (fake.bodies as Array<{ messages?: Array<{ content?: unknown }> }>)
        .map((b) => String(b.messages?.at(-1)?.content ?? ''))
        .find((t) => t.includes('指摘・不満・注意かどうか') && t.includes(said));
      await until(async () => find() !== undefined, `「${said}」を判じる`, { timeoutMs: 30_000, everyMs: 50 });
      return find()!;
    };
    /** 頼みを送り、その回が終わるまで待つ。会話の名前を返す。 */
    const ask = async (text: string): Promise<string> => {
      const sent = await json<{ accepted?: boolean; conversationId: string }>(await post('/api/send', { text }));
      assert.equal(sent.accepted, true, JSON.stringify(sent));
      await until(async () => (await json<{ runningAll: string[] }>(await fetch(`${base}/api/conversations`))).runningAll.length === 0,
        `「${text}」が終わる`, { timeoutMs: 30_000, everyMs: 50 });
      return sent.conversationId;
    };
    try {
      // 1. 一つ目の会話で頼む
      const first = await ask('足し算の関数を sum.js に書いて');
      const q1 = await judged('足し算の関数を sum.js に書いて');
      assert.match(q1, /直前の指示: （分かりません）/, '前提: 最初の一言には、直前の回が無い');

      // 2. 新しい会話を作って、別のことを頼む
      await post('/api/conversations');
      const second = await ask('引き算の関数を sub.js に書いて');
      assert.notEqual(second, first, '前提: 別の会話になっている');
      const q2 = await judged('引き算の関数を sub.js に書いて');
      assert.doesNotMatch(q2, /足し算の関数/, `新しい会話の最初の一言に、前の会話の回を添えている: ${q2.slice(0, 300)}`);
      assert.match(q2, /直前の指示: （分かりません）/);

      // 3. 同じ会話の続きには、その会話の直前の回を添える（対）
      await ask('掛け算の関数も書いて');
      const q3 = await judged('掛け算の関数も書いて');
      assert.match(q3, /直前の指示: 引き算の関数を sub\.js に書いて/, `同じ会話の続きに、直前の回を添えていない: ${q3.slice(0, 300)}`);

      // 4. 一つ目の会話へ切り替えて頼む。二つ目の会話の回を添えない
      const picked = await json<{ error?: string }>(await post('/api/conversations/select', { id: first }));
      assert.ok(!picked.error, JSON.stringify(picked).slice(0, 200));
      await ask('割り算の関数も書いて');
      const q4 = await judged('割り算の関数も書いて');
      assert.doesNotMatch(q4, /掛け算の関数|引き算の関数/, `切り替えた会話の一言に、前に開いていた会話の回を添えている: ${q4.slice(0, 300)}`);
    } finally {
      await server.stop();
      await fake.close();
    }
  });
});
