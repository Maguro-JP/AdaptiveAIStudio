/**
 * 回している間の進み（何トークン目か）を、画面まで届ける（docs/CODING.md）。
 *
 * 大きいモデルは、入力を読む間も、ツールの呼び出しを組む間も、本文を一文字も出さない。経過した時間だけでは、
 * 進んでいるのか固まっているのかが分からない。中で読む口の合図（`: working <数>`）の数を、送り口から画面へ渡す。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OpenAiCompatibleProvider } from '../src/providers/openai-compatible.ts';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator } from '../src/core/orchestrator.ts';
import { NetworkProvider, NETWORK_MODEL_ID } from '../src/core/network-provider.ts';

/** 合図を `beats` の順に打ってから、本文を出して終わる相手。 */
async function beating(beats: string[]) {
  const server: Server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"data":[{"id":"m"}]}');
    }
    req.on('data', () => undefined);
    req.on('end', async () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const b of beats) {
        res.write(`${b}\n\n`);
        await new Promise((r) => setTimeout(r, 30));
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '出来ました' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

describe('進み（何トークン目か）', () => {
  test('**合図の数が増えるたびに知らせる。最初の 1 トークンの前（入力を読む間）も知らせる**。数の無い合図・減った数では知らせない', async () => {
    const peer = await beating([': working', ': working 120', ': working 120', ': working 480', ': queued', ': working 300', ': working 512']);
    try {
      const provider = new OpenAiCompatibleProvider({ id: 'p', baseUrl: peer.baseUrl, locality: 'local' });
      const seen: number[] = [];
      let text = '';
      for await (const c of provider.chat({ model: 'm', messages: [{ role: 'user', content: 'x' }], onProgress: (n) => seen.push(n) }, new AbortController().signal)) {
        if (c.type === 'text') text += c.delta;
      }
      assert.equal(text, '出来ました');
      assert.deepEqual(seen, [120, 480, 512]);
    } finally {
      await peer.close();
    }
  });

  test('**入力の長さが付いていれば、それも渡す。続けて打った合図が 1 つの塊で届いても、最後の数を読む**', async () => {
    const peer = await beating([': working 512 of 3282', ': working 1024 of 3282\n\n: working 1536 of 3282', ': working 3300 of 3282', ': working 3400']);
    try {
      const provider = new OpenAiCompatibleProvider({ id: 'p', baseUrl: peer.baseUrl, locality: 'local' });
      const seen: unknown[] = [];
      for await (const c of provider.chat({ model: 'm', messages: [{ role: 'user', content: 'x' }], onProgress: (...at) => seen.push(at) }, new AbortController().signal)) void c;
      assert.deepEqual(seen, [[512, 3282], [1536, 3282], [3300, 3282], [3400]]);
    } finally {
      await peer.close();
    }
  });

  test('受け取る側を置かなければ、何も変わらない（対）', async () => {
    const peer = await beating([': working 120', ': working 480']);
    try {
      const provider = new OpenAiCompatibleProvider({ id: 'p', baseUrl: peer.baseUrl, locality: 'local' });
      const types: string[] = [];
      for await (const c of provider.chat({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, new AbortController().signal)) types.push(c.type);
      assert.deepEqual(types.filter((t) => t === 'text'), ['text']);
      assert.equal(types.at(-1), 'done');
    } finally {
      await peer.close();
    }
  });

  test('**ネットワークの送り口を通しても届く**（作業の頼みが通る道）', async () => {
    const peer = await beating([': working 64', ': working 256']);
    try {
      const registry = new ProviderRegistry();
      registry.register(new OpenAiCompatibleProvider({ id: 'p', baseUrl: peer.baseUrl, locality: 'local' }));
      registry.register(new NetworkProvider(registry, () => ['p:m']));
      const seen: number[] = [];
      let done = false;
      for await (const ev of new ChatOrchestrator(registry).run(
        { candidates: [NETWORK_MODEL_ID, 'p:m'], messages: [{ role: 'user', content: 'x' }], onProgress: (n) => seen.push(n) },
        new AbortController().signal,
      )) if (ev.type === 'done') done = true;
      assert.equal(done, true);
      assert.deepEqual(seen, [64, 256]);
    } finally {
      await peer.close();
    }
  });

  test('作業者と本体が、受け取る側を下へ渡している', async () => {
    const root = join(import.meta.dirname, '..', 'src');
    const loop = await readFile(join(root, 'agent', 'loop.ts'), 'utf8');
    const session = await readFile(join(root, 'core', 'session.ts'), 'utf8');
    const server = await readFile(join(root, 'ui', 'server.ts'), 'utf8');
    assert.match(loop, /this\.#opts\.onProgress \? \{ onProgress: this\.#opts\.onProgress \}/);
    assert.match(session, /onProgress: \(tokens: number, input\?: number\) => this\.#opts\.onProgress\?\.\(tokens, input\)/);
    assert.match(server, /onProgress: \(tokens, input\) => this\.broadcast\(\{ type: 'progress', tokens, \.\.\.\(input === undefined \? \{\} : \{ input \}\) \}\)/);
  });

  test('画面は、何をしているかの下の段に、時間と進みを出す（1 段に並べると、何をしているかが読めなくなる）。次のことを始めたら、前の進みを消す', async () => {
    const web = join(import.meta.dirname, '..', 'src', 'ui', 'web');
    const js = await readFile(join(web, 'app.js'), 'utf8');
    const css = await readFile(join(web, 'style.css'), 'utf8');
    assert.match(css, /\.run-time \{ grid-column: 2; grid-row: 2;/);
    assert.match(js, /step\(text\) \{\n\s+this\.tokens = 0;\n\s+this\.input = 0;\n\s+this\.set\('busy', text\);/);
    for (const begun of [/run\.step\('答えています'\)/, /run\.step\(doingText\(/, /run\.step\(WAITING_REPLY\)/]) assert.match(js, begun);
    assert.match(js, /e\.type === 'progress' && Number\.isFinite\(e\.tokens\)/);
    assert.match(js, /progressText\(this\.tokens, this\.input\)/);
    assert.match(js, /this\.since = 0;\n\s+this\.tokens = 0;\n\s+this\.input = 0;/);
  });
});
