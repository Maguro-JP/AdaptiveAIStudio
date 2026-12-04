/**
 * 実際に開いたコンテキストウィンドウ（windowOf）が Session の予算に届くこと。
 *
 * プランナは機械に合わせて文脈を縮める（例: 希望 32768 → 実際に開く 2048）。
 * その数字はランタイムの `windowOf` にしか無く、Session は設定の
 * `desiredContext` だけで見積もっていた。見積りが大きいままだと、
 * 刈り込みが全部甘くなり、開いたコンテキストウィンドウに入らない依頼が llama-server へ届いて、
 * **入らない分が黙って落とされる**（報告書 AdaptiveAIStudio #1）。
 *
 * コンテキストウィンドウはモデルを開いたときに決まるので、セッションを組むときに写すのでは
 * 先に組まれたセッションに届かない。**要るたびに訊く**形で届ける。
 * ここでは、その届き方（Session 側の受け取り）を確かめる。
 * 画面からの配線は window-reaches-ui.test.ts で確かめる。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../src/core/session.ts';
import { DEFAULT_CONFIG, type AasConfig } from '../src/config.ts';
import { startFakeServer, type FakeServer } from './fake-server.ts';
import { tempDir } from './tmp.ts';

let fake: FakeServer;
let root = '';

before(async () => {
  root = await tempDir('aas-window-reach-');
  fake = await startFakeServer({ kind: 'stream', text: 'はい' });
});
after(async () => { await fake.close(); });

function config(runtime: AasConfig['runtime']): AasConfig {
  return {
    ...DEFAULT_CONFIG,
    providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: fake.baseUrl, locality: 'local', models: ['m.gguf'] }],
    candidates: ['local:m.gguf'],
    agent: { root, approval: 'auto' },
    runtime,
  } as AasConfig;
}

describe('実際に開いたコンテキストウィンドウが Session の予算になる', () => {
  test('プランナが縮めたコンテキストウィンドウ（2048）が、希望値（32768）より優先される', async () => {
    const session = await Session.create(
      config({ kind: 'llamacpp', desiredContext: 32768 }),
      { approve: () => Promise.resolve(true), actualWindow: () => 2048 },
    );
    try {
      assert.equal(session.contextTokens, 2048, '開いたコンテキストウィンドウでなく希望値で見積もっている');
    } finally { await session.close(); }
  });

  test('実際のコンテキストウィンドウが分からなければ、従来の見積り（desiredContext）のまま', async () => {
    const session = await Session.create(
      config({ kind: 'llamacpp', desiredContext: 32768 }),
      { approve: () => Promise.resolve(true), actualWindow: () => undefined },
    );
    try {
      assert.equal(session.contextTokens, 32768);
    } finally { await session.close(); }
  });

  test('actualWindow を渡さなければ、従来どおり（inproc の写し込みと矛盾しない）', async () => {
    const session = await Session.create(
      config({ kind: 'inproc', contextSize: 16384 }),
      { approve: () => Promise.resolve(true) },
    );
    try {
      assert.equal(session.contextTokens, 16384);
    } finally { await session.close(); }
  });

  test('見積りより広い実際のコンテキストウィンドウも、そのまま使う（ファイルに書かれた 16384 が既定 8192 を上書きする）', async () => {
    const session = await Session.create(
      config({ kind: 'llamacpp' }),
      { approve: () => Promise.resolve(true), actualWindow: () => 16384 },
    );
    try {
      assert.equal(session.contextTokens, 16384);
    } finally { await session.close(); }
  });

  test('後から開いたコンテキストウィンドウにも追随する（組むときの写しでなく、要るたびに訊く）', async () => {
    let opened: number | undefined;
    const session = await Session.create(
      config({ kind: 'llamacpp', desiredContext: 32768 }),
      { approve: () => Promise.resolve(true), actualWindow: () => opened },
    );
    try {
      assert.equal(session.contextTokens, 32768, '開く前は見積りでよい');
      opened = 2048; // 読み込みが終わり、プランナが縮めたコンテキストウィンドウで開いた
      assert.equal(session.contextTokens, 2048, '開いた後の数字に追随していない');
      opened = 4096; // 読み直して別のコンテキストウィンドウで開いた
      assert.equal(session.contextTokens, 4096, '開き直しに追随していない');
    } finally { await session.close(); }
  });

  test('コンテキストウィンドウが見積りより狭いときは、黙らずに一度だけ言う', async () => {
    const logs: Array<{ level: string; text: string }> = [];
    const session = await Session.create(
      config({ kind: 'llamacpp', desiredContext: 32768 }),
      {
        approve: () => Promise.resolve(true),
        actualWindow: () => 2048,
        onLog: (level, text) => logs.push({ level, text }),
      },
    );
    try {
      void session.contextTokens;
      void session.contextTokens;
      void session.contextTokens;
      const warned = logs.filter((l) => l.level === 'warn' && l.text.includes('2048'));
      assert.equal(warned.length, 1, `狭いことを一度だけ言うはず（実際: ${JSON.stringify(logs)}）`);
      assert.ok(warned[0]!.text.includes('32768'), '見積りとの差が分かる言い方になっていない');
    } finally { await session.close(); }
  });
});
