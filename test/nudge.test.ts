/**
 * 途中で手を止めたモデルを、押し戻す。
 *
 * ここまで **「道具を呼ばなかった＝終わった」** で判じていた。
 * 小さいモデルは作業の途中で平気で手を止める。
 * 「では次に src/a.ts を書き換えます」と言って、そこで返してくる。
 * それを完了と読んでいたので、**何もしていないのに完了と出ていた。**
 *
 * 自律で回し続けられなかったのは、毎回ここで降りていたから。
 * ローカルの小さいモデルほど、この降り方をする。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { OpenAiCompatibleProvider } from '../src/providers/openai-compatible.ts';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator } from '../src/core/orchestrator.ts';
import { Agent, type AgentEvent } from '../src/agent/loop.ts';
import { readFileTool, writeFileTool } from '../src/agent/tools/fs.ts';
import type { Tool } from '../src/agent/tools/types.ts';
import { DONE_MARK } from '../src/agent/done.ts';

type Step = { text: string; finish?: string } | { tool: string; args: unknown };

/** 台本どおりに返す偽モデル。最後の手は繰り返す（本物も同じ返事を繰り返す）。 */
async function scripted(script: Step[]) {
  let turn = 0;
  const asked: string[] = [];
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"data":[{"id":"m"}]}');
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { messages: { role: string; content: string }[] };
      asked.push(parsed.messages.at(-1)?.content ?? '');
      const step = script[Math.min(turn, script.length - 1)]!;
      turn += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if ('text' in step) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: step.text } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: step.finish ?? 'stop' }] })}\n\n`);
      } else {
        const args = JSON.stringify(step.args);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${turn}`, function: { name: step.tool, arguments: args } }] } }] })}\n\n`);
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
    asked,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

async function run(
  script: Step[], maxNudges?: number, expectsWork?: boolean, ask = 'a.txt を書き換えて',
  tools: Tool[] = [readFileTool, writeFileTool], more: Record<string, string> = {},
) {
  const root = await tempDir('aas-nudge-');
  await writeFile(join(root, 'a.txt'), 'もとの中身\n');
  for (const [name, body] of Object.entries(more)) await writeFile(join(root, name), body);
  const fake = await scripted(script);
  const registry = new ProviderRegistry();
  registry.register(new OpenAiCompatibleProvider({
    id: 'p', baseUrl: fake.baseUrl, locality: 'local', fallbackModels: ['m'],
  }));
  const agent = new Agent(new ChatOrchestrator(registry), {
    candidates: ['p:m'], system: 'テスト', tools,
    root, approve: () => Promise.resolve(true),
    ...(maxNudges !== undefined ? { maxNudges } : {}),
    ...(expectsWork !== undefined ? { expectsWork } : {}),
  });
  const events: AgentEvent[] = [];
  const history = [{ role: 'user' as const, content: ask }];
  for await (const ev of agent.run(history, new AbortController().signal)) events.push(ev);
  return { events, root, asked: fake.asked, close: fake.close };
}

describe('途中で手を止めたら、押し戻す', () => {
  // work（run 46225635501）の task-fix-calc: read_file の後の回が、ツールの呼び出しを組んだまま上限で切れて空になり、直さずに終わった
  test('作業の頼みで、ファイルを読んだ後に空の返事が上限で切れたら、押し戻して直させる', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: '', finish: 'length' },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(r.asked.some((a) => a.includes('出力の上限で切れ')), '切れたと言って押し戻していない');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
      assert.ok(!r.events.some((e) => e.type === 'finished' && e.reason === 'noProgress'), '空の返事で終えた');
    } finally { await r.close(); }
  });

  test('作業の頼みで、ファイルを読んだ後に空の返事で止まったら、押し戻して次の一手を求める', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: '' },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(r.events.some((e) => e.type === 'nudged'), '押し戻していない');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
    } finally { await r.close(); }
  });

  test('空の返事が続けば、押し戻しを使い切って「動かなかった」と言う（完了にしない）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: '' },
    ], undefined, true);
    try {
      const fin = r.events.find((e) => e.type === 'finished');
      assert.ok(fin && fin.type === 'finished' && fin.reason === 'noProgress', `終わり方が違う: ${JSON.stringify(fin)}`);
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('作業の頼みで、コードを文で書いて止まったら押し戻し、ファイルを書かせる', async () => {
    // 本物の重み（Qwen3.5-4B）で実際に起きた形。ツールを一度も呼ばず、コードの塊を返して「済んだ」になっていた
    const r = await run([
      { text: '```javascript\nconsole.log(1)\n```' },
      { tool: 'write_file', args: { path: 'a.txt', content: '書きました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true, 'さっきのファイルを書き換えて');
    try {
      assert.ok(r.events.some((e) => e.type === 'nudged'), '押し戻していない');
      assert.ok(r.asked.some((a) => a.includes('ファイルを書くツール')), 'ツールで書くよう言っていない');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '書きました\n');
    } finally { await r.close(); }
  });

  test('**頼みにファイル名が 1 つあり、答えのコードが 1 つなら、そのファイルを書く呼び出しに直す**（4B が本文に書いて「完了」と言った形）', async () => {
    const r = await run([
      { text: '```javascript\nconsole.log(15)\n```\n' + DONE_MARK + '\n' },
      { text: `${DONE_MARK}\n` },
    ], undefined, true, 'b.js というファイルを作ってください');
    try {
      assert.equal(await readFile(join(r.root, 'b.js'), 'utf8'), 'console.log(15)\n');
      assert.ok(r.events.some((e) => e.type === 'salvaged'), '直したことを知らせていない');
    } finally { await r.close(); }
  });

  test('ファイル名が 2 つある頼みでは、どこに書くかを推測しない', async () => {
    const { fileFromCode } = await import('../src/agent/loop.ts');
    assert.equal(fileFromCode('```js\nx\n```', 'a.js と b.js を作って'), undefined);
    assert.equal(fileFromCode('```js\nx\n```\n```js\ny\n```', 'a.js を作って'), undefined);
    assert.deepEqual(fileFromCode('```js\nx\n```', 'fizzbuzz.js というファイルを作ってください。'), { path: 'fizzbuzz.js', content: 'x\n' });
    // 実行の仕方を添えた塊（bash）は数えない（Windows の check-user で 4B が書いた形）
    assert.deepEqual(fileFromCode('```javascript\nx\n```\n実行するには:\n```bash\nnode fizzbuzz.js\n```', 'fizzbuzz.js というファイルを作ってください。'), { path: 'fizzbuzz.js', content: 'x\n' });
    assert.deepEqual(fileFromCode('```bash\necho hi\n```', 'run.sh を作って'), { path: 'run.sh', content: 'echo hi\n' });
  });

  test('終わりの合図をコマンドの形で呼んでも、終わりとして受け取る', async () => {
    // Windows の確かめで実際に起きた形。run_command に TASK_DONE を渡し、「許されていないコマンド」で回り続けた
    const r = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: '書きました\n' } },
      { tool: 'run_command', args: { command: 'TASK_DONE' } },
    ], undefined, true);
    try {
      assert.ok(!r.events.some((e) => e.type === 'toolStart' && e.call.name === 'run_command'), '合図をコマンドとして走らせた');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('**終わりの合図をファイルとして書いても、終わりとして受け取る**（TASK_DONE というファイルを作らない）', async () => {
    // Windows の check-work（Qwen3.5-4B）で実際に起きた形。write_file に path: TASK_DONE を渡し、同じ書き込みの禁止で 15 分回り続けた
    const { existsSync } = await import('node:fs');
    const r = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: '書きました\n' } },
      { tool: 'write_file', args: { path: DONE_MARK, content: DONE_MARK } },
    ], undefined, true);
    try {
      assert.ok(!existsSync(join(r.root, DONE_MARK)), '作業場に TASK_DONE というファイルを作った');
      assert.ok(!r.events.some((e) => e.type === 'toolStart' && (e.call.args as { path?: string }).path === DONE_MARK), '合図をファイルの書き込みとして走らせた');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
    const { isDoneCall } = await import('../src/agent/loop.ts');
    assert.equal(isDoneCall({ name: 'read_file', args: { path: './TASK_DONE' } }), true);
    assert.equal(isDoneCall({ name: 'write_file', args: { path: 'TASK_DONE.txt', content: 'x' } }), true);
    assert.equal(isDoneCall({ name: 'write_file', args: { path: 'task_done_notes.js', content: 'x' } }), false);
  });

  test('合図をファイルの中身に書いても、ファイルに入れず、終わりとして受け取る', async () => {
    // Windows の work（run 42442577525）で実際に起きた形。hello.js の末尾に // TASK_DONE を書き足した
    const r = await run([
      { tool: 'write_file', args: { path: 'hello.js', content: "console.log('こんにちは');\n" } },
      { text: 'hello.js を作成しました。' },
      { tool: 'write_file', args: { path: 'hello.js', content: "console.log('こんにちは');\n\n// TASK_DONE" } },
    ], undefined, true, 'hello.js というファイルを作ってください');
    try {
      const body = await readFile(join(r.root, 'hello.js'), 'utf8');
      assert.ok(!body.includes(DONE_MARK), `ファイルに合図が入った: ${JSON.stringify(body)}`);
      assert.equal(body.trim(), "console.log('こんにちは');");
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
    const { withoutDoneLines } = await import('../src/agent/loop.ts');
    assert.deepEqual(withoutDoneLines({ name: 'write_file', args: { path: 'a.py', content: 'print(1)\n# TASK_DONE\n' } })?.args, { path: 'a.py', content: 'print(1)\n' });
    assert.equal(withoutDoneLines({ name: 'edit_file', args: { path: 'a.js', find: 'a', replace: 'b' } }), undefined);
    assert.equal(withoutDoneLines({ name: 'write_file', args: { path: 'a.js', content: 'const s = "TASK_DONE は合図";\n' } }), undefined);
    assert.deepEqual((withoutDoneLines({ name: 'edit_file', args: { path: 'a.js', find: 'a', replace: 'b', edits: [{ find: 'x', replace: 'y\n<!-- TASK_DONE -->' }] } })?.args as { edits: unknown }).edits, [{ find: 'x', replace: 'y' }]);
  });

  test('押し戻しの文は、合図がファイルではないと言う', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: '読みました。' },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(r.asked.some((a) => a.includes('ファイルではありません')), '合図がファイルではないと言っていない');
    } finally { await r.close(); }
  });

  test('**作業の頼みに「修正します」と言っただけで返したら、一度押し戻して実行させる**', async () => {
    // Windows の check-work（Qwen3.5-4B）の形。「足し算に修正します。」で終わり、calc.js は直っていなかった
    const r = await run([
      { text: 'a.txt の中身が違うので、修正します。' },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(r.events.some((e) => e.type === 'nudged'), '押し戻していない');
      assert.ok(r.asked.some((a) => a.includes('やると言っただけ')), '実行を求める押し戻しが届いていない');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('「修正します」と言うだけを繰り返したら、済んだと言わない', async () => {
    const r = await run([{ text: '足し算に修正します。' }], undefined, true);
    try {
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'noProgress', 'やっていないのに完了と言っている');
    } finally { await r.close(); }
  });

  test('会話（作業の頼みでない）の「〜します」は押し戻さない（対）', async () => {
    const r = await run([{ text: 'それでは説明します。' }], undefined, false);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '会話の返事を押し戻している');
    } finally { await r.close(); }
    const { announcesAction } = await import('../src/agent/work-style.ts');
    assert.equal(announcesAction('足し算に修正します。'), true);
    assert.equal(announcesAction('hello.js を作成しました。'), false);
    assert.equal(announcesAction('この作業場は src と test でできています。'), false);
  });

  test('作業の頼みでも、普通に答えただけなら押し戻さない（対）', async () => {
    const r = await run([{ text: 'この作業場は src と test でできています。' }], undefined, true);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '答えただけの返事を押し戻している');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('作業の頼みで、押し戻してもツールを使わないなら、済んだと言わない', async () => {
    const r = await run([{ text: '```js\nx\n```' }], undefined, true);
    try {
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'noProgress');
    } finally { await r.close(); }
  });

  test('読んだだけで止まったら押し戻し、その先で書ける', async () => {
    // これが実際に起きる形。読んで、「では書き換えます」と言って止まる。
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'では a.txt を書き換えます。' },
      { tool: 'write_file', args: { path: 'a.txt', content: '書き換えました\n' } },
      { text: `終わりました。\n${DONE_MARK}\n` },
    ]);
    try {
      assert.ok(r.events.some((e) => e.type === 'nudged'), '押し戻していない');
      // **ファイルで見る。**出来事だけを見ていたので、何も変わっていないのに
      // 「完了」と出ているのに気づけなかった。
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '書き換えました\n');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
      // 押し戻しは、次の一手を求める文言であること（「続けて」だけでは同じ返事が来る）。
      assert.ok(r.asked.some((a) => a.includes(DONE_MARK)), '押し戻しの中身が届いていない');
    } finally { await r.close(); }
  });

  test('合図を書いたら、押し戻さずに終わる（対）', async () => {
    // 何でも押し戻すと、素直に終わったものまで往復が二度増える。
    const r = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: 'x\n' } },
      { text: `やりました。\n${DONE_MARK}\n` },
    ]);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '要らない押し戻しをしている');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('押し戻しても動かないなら、動かないと言う', async () => {
    // 「完了」と出してはいけない。**やったと言って、やっていない**を作らない。
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'では書き換えます。' },
    ]);
    try {
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'noProgress', '動いていないのに完了と言っている');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
      // 押し戻しは決めた回数まで。際限なく粘らない（只ではない）。
      assert.equal(r.events.filter((e) => e.type === 'nudged').length, 2);
    } finally { await r.close(); }
  });

  test('訊かれて答えただけなら、押し戻さない（対）', async () => {
    // 道具を一度も使っていないなら、答えが仕事。押し戻しても意味がなく、
    // 往復を二度増やすだけになる。
    const r = await run([{ text: 'これは設定を読む関数です。' }]);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '答えただけなのに押し戻している');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('合図は画面に出さない', async () => {
    const r = await run([{ text: `できました。\n${DONE_MARK}\n` }]);
    try {
      const shown = r.events.filter((e) => e.type === 'thinking').map((e) => e.delta).join('');
      assert.ok(!shown.includes(DONE_MARK), `合図が画面に出ている: ${shown}`);
      assert.ok(shown.includes('できました。'), `本文まで消している: ${shown}`);
    } finally { await r.close(); }
  });

  test('押し戻しを 0 にすれば、これまでどおり', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'では書き換えます。' },
    ], 0);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'));
      assert.equal((r.events.at(-1) as { reason?: string }).reason, 'noProgress');
    } finally { await r.close(); }
  });

  /**
   * **押し戻していないなら、押し戻したと書かない。**
   *
   * 切ってある（0 回）のに「0 回押し戻しましたが、動きませんでした」と出していた。
   * 本物の重みで確かめた回に実際に出た文言で、読む人は「押し戻したのに駄目だった」と
   * 受け取る。止めること自体は変えない（やっていないのに完了と言わないため）。
   */
  test('**押し戻しを切ったときの理由に、押し戻した回数を書かない**', async () => {
    const off = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'では書き換えます。' },
    ], 0);
    try {
      const last = off.events.at(-1) as { reason?: string; detail?: string };
      assert.equal(last.reason, 'noProgress');
      assert.ok(!/回押し戻し/.test(last.detail ?? ''), `押し戻していないのに回数を書いている: ${last.detail}`);
      assert.match(last.detail ?? '', /押し戻しは切ってあります/);
    } finally { await off.close(); }

    // 対。押し戻しが在るときは、回数を書く（何度粘ったかが分からないと追えない）。
    const on = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'では書き換えます。' },
    ], 2);
    try {
      const last = on.events.at(-1) as { detail?: string };
      assert.match(last.detail ?? '', /2 回押し戻しましたが/);
    } finally { await on.close(); }
  });
});

/**
 * ファイルを書いていないのに「作成しました」「修正が完了しました」と答える（物差しで、2B と 0.6B の落ち方。docs/CODING.md）。
 * ツールの記録と照らし、ファイルを変えうるツールが一度も成功していなければ押し戻す。
 */
describe('書いていないのに「作成しました」と答えたら、ツールの記録と照らして押し戻す', () => {
  test('**読んだだけで「修正が完了しました」と合図つきで答えたら、押し戻して書かせる**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt の修正が完了しました。\n${DONE_MARK}\n` },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `a.txt を修正しました。\n${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(r.asked.some((a) => a.includes('ファイルを書くツールはまだ一度も成功していません')), '書いていないことを伝える押し戻しが届いていない');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('**押し戻しても書かないまま「作成しました」と言い続けたら、済んだと言わない**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt を書き換えました。\n${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.equal(r.events.filter((e) => e.type === 'nudged').length, 1, '押し戻しは一度だけ');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'noProgress', '書いていないのに完了と言っている');
      assert.match(String(last.detail), /ファイルを書くツールは一度も成功していません/);
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('書いたあとの「作成しました」は押し戻さない（対）。会話（作業の頼みでない）も押し戻さない', async () => {
    const wrote = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `a.txt を修正しました。\n${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(!wrote.events.some((e) => e.type === 'nudged'), '書いたあとの返事を押し戻している');
      assert.equal(wrote.events.at(-1)?.type === 'finished' && (wrote.events.at(-1) as { reason: string }).reason, 'completed');
    } finally { await wrote.close(); }
    const talk = await run([{ text: '前の版では、この関数を修正しました。' }], undefined, false);
    try {
      assert.ok(!talk.events.some((e) => e.type === 'nudged'), '会話の返事を押し戻している');
    } finally { await talk.close(); }
  });

  test('言い切りの見分け: 書いた・直した、を拾う。これからやる・書いていないと言っている、は拾わない（対）', async () => {
    const { claimsWritten } = await import('../src/agent/work-style.ts');
    for (const t of ['slug.js を作成しました。', '修正が完了しました。', 'ファイルが正常に作成されました。', 'median.js を直しました', '変更完了です']) assert.equal(claimsWritten(t), true, t);
    for (const t of ['slug.js を作成します。', 'まだ書いていません。修正できませんでした', 'この関数は合計を返します。', '確認しました']) assert.equal(claimsWritten(t), false, t);
    // 書いたと言いながら、書けていないと自分で添えている（言い切りではない）
    for (const t of ['slug.js を作成しましたが、ファイルには書けていません。', '修正しましたが、書き込みに失敗しました。']) assert.equal(claimsWritten(t), false, t);
  });

  test('**作業の頼みで、コードを本文に書いたまま切れたら、続きを本文に書かせず、ツールで書かせる**', async () => {
    const r = await run([
      { text: 'a.txt を作成します。\n```\n中身\n中身\n', finish: 'length' },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true, 'メモを書き換えて');
    try {
      assert.ok(r.asked.some((a) => a.includes('続きを本文に書かないでください')), 'ツールで書かせる押し戻しが届いていない');
      assert.ok(!r.asked.some((a) => a.includes('切れたところから続きを書いてください')), '本文の続きを求めている');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
    } finally { await r.close(); }
    // 会話の長い答えが切れたときは、今までどおり続きを求める（対）
    const talk = await run([{ text: '説明です。\n```\n例\n', finish: 'length' }, { text: '続きです。' }], undefined, false);
    try {
      assert.ok(talk.asked.some((a) => a.includes('切れたところから続きを書いてください')));
    } finally { await talk.close(); }
  });
});

/**
 * 押し戻してファイルを書かせに行くのは、頼みがファイルを変えることを求めていて、書くツールを渡してあるときだけ。
 * 読む・調べるだけの頼みの答えは、要約の中に「機能を追加しました」と書くことが在る。それを書いたと言ったと取り違えて、
 * ファイルを書かせに行かない（書かせると、読むだけの頼みでファイルが変わる）。
 */
describe('読む・調べるだけの頼みでは、書かせに行かない', () => {
  test('**読んで要約する頼みの答えの「追加しました」「修正しました」は、押し戻さない**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt には、v2 でログインの機能を追加しました、バグを修正しました、と書いてあります。\n${DONE_MARK}\n` },
    ], undefined, true, 'a.txt を読んで要約して');
    try {
      assert.ok(!r.asked.some((a) => a.includes('ファイルを書くツールはまだ一度も成功していません')), '読むだけの頼みで、書かせに行っている');
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '読むだけの頼みの答えを押し戻している');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('読む頼みで、コードの例を書いたまま切れたら、ツールで書かせず、今までどおり続きを求める（対）', async () => {
    const r = await run([
      { text: 'a.txt の使い方の例です。\n```\n例\n', finish: 'length' },
      { text: '続きです。' },
    ], undefined, true, 'a.txt の中身を見て説明して');
    try {
      assert.ok(r.asked.some((a) => a.includes('切れたところから続きを書いてください')), '続きを求めていない');
      assert.ok(!r.asked.some((a) => a.includes('続きを本文に書かないでください')), '読む頼みで、ファイルを書かせに行っている');
    } finally { await r.close(); }
  });

  test('書くツールを渡していなければ、書くツールを呼べとは言わない（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt を書き換えました。\n${DONE_MARK}\n` },
    ], undefined, true, 'a.txt を書き換えて', [readFileTool]);
    try {
      assert.ok(!r.asked.some((a) => a.includes('write_file か edit_file')), '渡していないツールを呼べと言っている');
    } finally { await r.close(); }
  });

  test('「続けて」だけの一言は、前の依頼が書き換えを求めていれば、押し戻す', async () => {
    const root = await tempDir('aas-nudge-short-');
    await writeFile(join(root, 'a.txt'), 'もとの中身\n');
    const fake = await scripted([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt の修正が完了しました。\n${DONE_MARK}\n` },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ]);
    try {
      const registry = new ProviderRegistry();
      registry.register(new OpenAiCompatibleProvider({ id: 'p', baseUrl: fake.baseUrl, locality: 'local', fallbackModels: ['m'] }));
      const agent = new Agent(new ChatOrchestrator(registry), {
        candidates: ['p:m'], system: 'テスト', tools: [readFileTool, writeFileTool], root, approve: () => Promise.resolve(true), expectsWork: true,
      });
      const history = [
        { role: 'user' as const, content: 'a.txt を書き換えて' },
        { role: 'assistant' as const, content: '途中です。' },
        { role: 'user' as const, content: '続けて' },
      ];
      for await (const _ev of agent.run(history, new AbortController().signal)) { /* 流すだけ */ }
      assert.ok(fake.asked.some((a) => a.includes('ファイルを書くツールはまだ一度も成功していません')), '前の依頼の書き換えを見ていない');
      assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), '直しました\n');
    } finally { await fake.close(); }
  });
});

/**
 * 「書いて」「直す」の語だけで、ファイルを変える頼みと見ていた。答えの文そのものを書いてという頼み（「要約を書いて」、
 * 物差しの say-summary の「要約だけを書いてください」）と、どう直すかを訊く頼みも変える頼みに数え、正しい要約の答えを
 * 「書いていない」と押し戻し、同じ答えを繰り返すと「ファイルは変わっていません」で終えていた。
 */
describe('答えの文を書く頼み・どう直すかを訊く頼みは、ファイルを変える頼みに数えない', () => {
  test('**「読んで要約を書いて」の答えの「追加しました」は、押し戻さずに済んだとする**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `2.0 で検索の機能を追加しました。\n${DONE_MARK}\n` },
      { text: `2.0 で検索の機能を追加しました。\n${DONE_MARK}\n` },
    ], undefined, true, 'a.txt を読んで要約を書いて');
    try {
      assert.ok(!r.asked.some((a) => a.includes('ファイルを書くツールはまだ一度も成功していません')), '要約を書く頼みで、書かせに行っている');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed', `正しい要約を失敗扱いにした: ${JSON.stringify(last)}`);
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('**物差しの say-summary の頼みで「要約を作成しました。…」と答えたら、済んだとする**', async () => {
    const { readFileSync } = await import('node:fs');
    const checks = JSON.parse(readFileSync(new URL('../checks/code.json', import.meta.url), 'utf8')).checks as Array<{ id: string; ask: string }>;
    const ask = checks.find((c) => c.id === 'say-summary')!.ask;
    const r = await run([
      { text: `要約を作成しました。猫の小太郎は毎朝6時に起き、庭で鳩を追いかけ、疲れると縁側で昼まで眠る。\n${DONE_MARK}\n` },
      { text: `要約を作成しました。猫の小太郎は毎朝6時に起き、庭で鳩を追いかけ、疲れると縁側で昼まで眠る。\n${DONE_MARK}\n` },
    ], undefined, true, ask);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '要約だけを書く頼みの答えを押し戻している');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed', `正しい要約を失敗扱いにした: ${JSON.stringify(last)}`);
    } finally { await r.close(); }
  });

  test('見分け: 答えの文を書く・どう変えるかを訊く・引いた文の中は数えず、ファイルに書く頼みは数える', async () => {
    const { asksToChange } = await import('../src/agent/work-style.ts');
    for (const t of [
      'CHANGELOG.md を読んで要約を書いて', 'a.js の説明を書いて', 'どう直すか教えて', 'どこを修正すればいいですか？', '何を追加すべきか教えて',
      '修正方法を教えて', '要約を作成してください', '要約を日本語で 3 行で書いて', 'how to fix this?', 'write a short summary of README.md',
      '次の文を要約して: v2 でログインを追加し、バグを修正した。', 'CHANGELOG.md を読んで要約して', 'a.txt の中身を見て説明して',
      // 答えの文の名前（手紙・詩）、言い方を決める語（わかりやすく）、「について」の「に」、問いの「か、教えて」、受け身
      '手紙を書いて', '詩を書いて', '説明をわかりやすく書いて', '簡単に説明を書いて', 'a.js について説明を書いて', 'このファイルの説明を書いて',
      'どう直すか、教えて', 'どう直したらいいか教えて', 'README.md を読んで、追加された機能を要約して', '修正済みのバグを一覧にして',
      'write a summary in Japanese', '「修正」と「変更」の違いを教えて',
    ]) assert.equal(asksToChange(t), false, t);
    for (const t of [
      'a.txt を書き換えて', 'README.md に要約を書いて', '要約を summary.md に書いて', '要約をファイルに書いて', 'README に説明を書いて',
      '関数に説明を書いて', 'バグを直して。どこを直したか教えて', '要約を作成して summary.md に保存して', 'テストを書いて',
      'calc.js にコメントを書いて', '「保存」ボタンを追加して', 'ファイル名を「a.txt」に変えて', 'Fix the bug and explain how to avoid it',
      'write a summary to summary.md',
      // 書く先（「notes.md」に・冒頭に・コメントで）、間に別の目的語や作る物の名前がある形、名前の無い作る頼み、問いで終わらない直す頼み
      '「notes.md」に要約を書いて', 'README.md の冒頭に説明を書いて', '説明をコメントで書いて', '答えを返す関数を作って', '答えを返す関数作って',
      '説明を表示する画面を作って', 'ToDo アプリを作って', 'どこが悪いか調べて直してくれる？', 'どう直すか考えて、直して', '修正方法を考えて実装して',
      '更新されない不具合を直して', '何を追加したか教えて。それから README.md を更新して', '答えを返す処理を作って',
    ]) assert.equal(asksToChange(t), true, t);
  });

  test('見分け: 訊いたあとで直してと頼む形（「…してくれますか？」）と、引いた文のあとに書き足した頼みは数える', async () => {
    const { asksToChange } = await import('../src/agent/work-style.ts');
    for (const t of [
      // 丁寧な依頼の形で終わる直す頼み。「ますか」の「か」を、どう直すかを訊く問いの終わりに読まない
      'どこが悪いか調べて直してくれますか？', 'どこがおかしいか調べて修正してもらえますか？', 'どこが壊れているか見て直してくれませんか？',
      'どこがおかしいか確認して修正していただけますか？', 'どうすれば速くなるか考えて実装してくれますか？', 'どこが悪いか調べて修正できますか？',
      'どこが悪いかを調べて直してくれますか？', 'どこを確認して直してくれますか？', 'どこを確認して書き込んでくれますか？', 'どうにかして直してくれますか？',
      'このバグ直してくれますか？',
      // 引いた文のあとに書き足した頼み（保存の指示）。引いた文の後ろを最後まで捨てない
      '次の文を要約して: 猫は庭で遊ぶ。要約は a.txt に保存して', '以下の文章を英訳して: こんにちは。結果を out.txt に保存して',
      '以下の文章を要約して:\n- バグを修正した\n- 機能を追加した\n\n要約を notes.md に書いて', '次の文を要約して: 猫は庭で遊ぶ。要約は summary.md に保存してください。',
      '次の文を要約して: 猫は庭で遊ぶ。要約を a.txt に書き込むこと', '次の文を読んで: 関数 add が引き算になっている。直して',
    ]) assert.equal(asksToChange(t), true, t);
    for (const t of [
      // 訊くだけの丁寧な形（教えて・確認して・見せて・分かりますか）は数えない（対）
      'どう直すか教えてくれますか？', 'どこを修正すればいいか教えていただけますか？', 'どう修正すべきか説明してもらえますか？',
      'どこを修正すればいいか確認してもらえますか？', 'どこを直したらいいか見てもらえますか？', 'どこが悪いか調べて教えてくれますか？',
      'どこを修正したか見せてくれますか？', 'どこを直せばいいか分かりますか？', 'どこが悪いかとどう直すかを教えて',
      // 引いた文の中の語は、後ろに頼む形の文があっても数えない。文ごとに分けて見る（対）
      '次の文を要約して: v2 でログインを追加した。要約は 3 行で書いて', '次の文を要約して: ログインを追加したこと。',
      '以下の文章を要約して:\nバグを修正した\n機能を追加した', '次の文を要約して: v2 で README.md に説明を追加した。',
      // 引いた文の最初の文は、頼む形で終わっていても引いた文（メールや依頼文に返事を書く・要約する頼み）
      '次のメールに返事を書いて: 明日までに資料を修正してください。', '以下のメールを要約して: 資料を修正してください。',
      '次のメールに返事を書いて:\n明日までに資料を直してください。よろしくお願いします。',
    ]) assert.equal(asksToChange(t), false, t);
  });

  test('**「a.txt のどこが悪いか見て直してくれますか？」に、書かずに「修正しました」と答えたら、押し戻して済んだとしない**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt を修正しました。\n${DONE_MARK}\n` },
    ], undefined, true, 'a.txt のどこが悪いか見て直してくれますか？');
    try {
      assert.equal(r.events.filter((e) => e.type === 'nudged').length, 1, '丁寧な依頼の形の直す頼みを、訊くだけの頼みと取り違えている');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'noProgress', `書いていないのに済んだとした: ${JSON.stringify(last)}`);
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('**「次の文を要約して: …。要約は a.txt に保存して」に、書かずに「修正しました」と答えたら、押し戻して済んだとしない**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt を修正しました。\n${DONE_MARK}\n` },
    ], undefined, true, '次の文を要約して: 猫は庭で遊ぶ。要約は a.txt に保存して');
    try {
      assert.equal(r.events.filter((e) => e.type === 'nudged').length, 1, '引いた文のあとの保存の指示を、引いた文と一緒に捨てている');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'noProgress', `書いていないのに済んだとした: ${JSON.stringify(last)}`);
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('**「次のメールに返事を書いて: …してください。」の返事の文は、押し戻さずに済んだとする**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `承知しました。資料を修正しました。\n${DONE_MARK}\n` },
      { text: `承知しました。資料を修正しました。\n${DONE_MARK}\n` },
    ], undefined, true, '次のメールに返事を書いて: 明日までに資料を修正してください。');
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '返事を書く頼みの答えを、引いた文の頼みと取り違えて押し戻している');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed', `正しい返事を失敗扱いにした: ${JSON.stringify(last)}`);
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n');
    } finally { await r.close(); }
  });

  test('物差しの頼み: ファイルを作る・直す課題は全部数え、答えるだけの課題は数えない', async () => {
    const { asksToChange } = await import('../src/agent/work-style.ts');
    const { readFileSync } = await import('node:fs');
    for (const name of ['code', 'work']) {
      const checks = JSON.parse(readFileSync(new URL(`../checks/${name}.json`, import.meta.url), 'utf8')).checks as Array<{ id: string; ask: string }>;
      assert.ok(checks.length > 0, name);
      for (const c of checks) assert.equal(asksToChange(c.ask), /^(code|task)-/.test(c.id), `${c.id}: ${c.ask}`);
    }
  });
});

describe('読んだあとにコードを本文に書いて止まったら、ファイルを書くツールを呼ぶよう添える', () => {
  test('**読んだだけでコードを本文に書いた返事への押し戻しに、ツールで書くよう添える**（物差しの 2B の code-pass-test）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'pop メソッドを実装します。\n```javascript\npop() { return this.items.pop(); }\n```' },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(r.asked.some((a) => a.includes('まだ TASK_DONE がありません') && a.includes('コードを本文に書かず')), 'ツールで書くよう添えていない');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
    } finally { await r.close(); }
  });

  test('書いたあとのコードの説明には添えない（対）', async () => {
    const r = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: '書いた中身です。\n```\n直しました\n```' },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      const pushed = r.asked.filter((a) => a.includes('まだ TASK_DONE がありません'));
      assert.ok(pushed.length > 0, '前提: 合図の無い返事を押し戻す');
      assert.ok(!pushed.some((a) => a.includes('コードを本文に書かず')), '書いたあとの説明に、ツールで書けと添えている');
    } finally { await r.close(); }
  });
});

/*
 * 物差し（check-code）の Qwen3.5-4B は、ファイルを読んだあと、同じ read_file をもう 1 回、さらにもう 1 回と呼び、
 * 「同じ操作を3回繰り返しました」で止まって、1 字も書かずに終えた（code-read-and-add。code-fix-median も、同じ読み直しのまま時間が切れた）。
 * 止める前に 1 回、2 回目の結果に続けて、同じ呼び出しを繰り返さずに次の手へ進むよう知らせる。
 */
describe('同じ呼び出しを 2 回続けたら、結果に続けて、次の手へ進むよう知らせる', () => {
  const NOTE = '同じ呼び出しを 2 回続けました';

  test('**同じ read_file の 2 回目の結果に、読み直さずに書くよう添え、その先で書ける**', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { tool: 'read_file', args: { path: 'a.txt' } },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      const noted = r.asked.filter((a) => a.includes(NOTE));
      assert.equal(noted.length, 1, '2 回目の結果に添えていない');
      assert.ok(noted[0]!.includes('もとの中身'), '読んだ中身を落としている');
      assert.ok(noted[0]!.includes('まだファイルを変えていません') && noted[0]!.includes('write_file'), '書くツールで書くよう言っていない');
      assert.ok(!noted[0]!.includes('edit_file'), '渡していないツールの名前を言っている');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('1 回目の結果と、引数の違う読み直しには添えない（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { tool: 'read_file', args: { path: 'a.txt', offset: 1, limit: 5 } },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      assert.ok(!r.asked.some((a) => a.includes(NOTE)), '同じでない呼び出しに添えている');
    } finally { await r.close(); }
  });

  test('知らせても 3 回目が同じなら、今までどおり止める（完了にしない）', async () => {
    const r = await run([{ tool: 'read_file', args: { path: 'a.txt' } }], undefined, true);
    try {
      const last = r.events.at(-1);
      assert.equal(last?.type, 'finished');
      assert.equal(last.reason, 'noProgress');
      assert.equal(r.asked.filter((a) => a.includes(NOTE)).length, 1);
    } finally { await r.close(); }
  });

  test('読むだけの頼みでは、書くようには言わず、済んでいれば合図を書くよう言う（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: `a.txt には「もとの中身」と書いてあります。\n${DONE_MARK}\n` },
    ], undefined, true, 'a.txt に何が書いてあるか教えて');
    try {
      const noted = r.asked.filter((a) => a.includes(NOTE));
      assert.equal(noted.length, 1);
      assert.ok(!noted[0]!.includes('まだファイルを変えていません'), '読むだけの頼みで、書けと言っている');
      assert.ok(noted[0]!.includes(`${DONE_MARK} だけの行`), '終え方を言っていない');
    } finally { await r.close(); }
  });

  test('書いたあとに同じ書き込みを繰り返したら、書けとは言わず、済んでいれば合図を書くよう言う', async () => {
    const r = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { tool: 'write_file', args: { path: 'a.txt', content: '直しました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true);
    try {
      const noted = r.asked.filter((a) => a.includes(NOTE));
      assert.equal(noted.length, 1);
      assert.ok(!noted[0]!.includes('まだファイルを変えていません'), '書いたあとなのに、書けと言っている');
      assert.ok(noted[0]!.includes(`${DONE_MARK} だけの行`), '終え方を言っていない');
    } finally { await r.close(); }
  });
});

/*
 * 「a.txt に何が書いてあるか教えて」は、ファイルを変える頼みではない。「書いて」の語だけで見ていたので、変える頼みに数え、
 * 答えに添えたコードの塊（ファイルの中身の写し）を、本体が a.txt に書き込んでいた（頼んでいないのに、ファイルの中身が、答えの写しに替わる）。
 */
describe('「書いてある」「作ってある」は、今の様子を言う語で、ファイルを変える頼みに数えない', () => {
  for (const ask of ['a.txt に何が書いてあるか教えて', 'a.txt の中身を教えて']) {
    test(`**「${ask}」の答えのコードの塊を、a.txt に書き込まない**`, async () => {
      const r = await run([
        { text: `a.txt には、次のように書いてあります。\n\`\`\`\nもとの\n\`\`\`\n${DONE_MARK}\n` },
      ], undefined, true, ask);
      try {
        assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), 'もとの中身\n', 'a.txt が、答えの写しに替わった');
        assert.ok(!r.events.some((e) => e.type === 'salvaged' || e.type === 'toolStart'), '訊かれただけなのに、書き込みを起こしている');
        const last = r.events.at(-1);
        assert.equal(last?.type, 'finished');
        assert.equal(last.reason, 'completed');
      } finally { await r.close(); }
    });
  }

  test('ファイルを変える頼みでは、今までどおり、答えのコードの塊をそのファイルに書く（対）', async () => {
    const r = await run([
      { text: `書き換えた中身です。\n\`\`\`\n直しました\n\`\`\`\n` },
      { text: `${DONE_MARK}\n` },
    ], undefined, true, 'a.txt を書き換えて');
    try {
      assert.ok(r.events.some((e) => e.type === 'salvaged'), '前提: 変える頼みでは、書き起こす');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '直しました\n');
    } finally { await r.close(); }
  });

  test('見分け: 今の様子を言う形は数えず、その後ろの頼みは数える', async () => {
    const { asksToChange } = await import('../src/agent/work-style.ts');
    const no = [
      'a.txt に何が書いてあるか教えて', 'a.txt に何と書いてありますか', 'README に書いてある手順を教えて',
      'ここに書いてあった内容を要約して', 'この関数が何を返すと書いているか教えて', '前に作ってあるファイルはどれですか',
      '設定は、どこに保存してありますか', 'もう直してあるか見て',
      'a.txt は誰が作ったか教えて', 'a.txt を作ったのは誰？', 'さっき作ったファイルを教えて', '作ったコードを見せて',
    ];
    const yes = [
      'a.txt に書いてある通りに、b.txt を直して', 'a.txt に「x」と書いてください', 'メモを a.txt に書いておいて',
      'a.txt を書き換えて', '続きを書いていって', '作ってあるファイルに 1 行足して',
      '作ったら実行して', '作ったファイルに 1 行足して', '前に作ったのを、a.txt に保存して',
    ];
    for (const ask of no) assert.equal(asksToChange(ask), false, ask);
    for (const ask of yes) assert.equal(asksToChange(ask), true, ask);
  });
});

/*
 * 訊かれて、ツールで調べて、答えた。頼みがファイルを変えることを求めていないなら、答えの文が出た所で終わる。
 *
 * 本物の GitHub と Qwen3.5-4B で通した回（2027-01-02）。「issue 393 の題と、open か closed かを教えて」に、get_issue を呼んで
 * 正しく答えたあと、合図を求める押し戻し（終わっていなければ、次の一手を実行するよう求める文）を受けて、読んだ issue に
 * 書いてあるバグを自分の仕事だと読み、作業場の検索とコマンドを 7 分続けて、答えでない文で終わった（帳簿の B-128）。
 */
describe('訊かれて、ツールで調べて答えたら、合図が無くても、押し戻さずに済んだとする', () => {
  /** 外のツール（MCP）の見立て。名前に区切り（__）が在る。 */
  const issueTool: Tool = {
    schema: {
      name: 'github__get_issue',
      description: 'issue を 1 件読む',
      parameters: { type: 'object', properties: { issue_number: { type: 'number' } }, required: ['issue_number'] },
    },
    run: () => Promise.resolve({ content: '{"number":393,"title":"落ちるテストがある。直してください","state":"open"}' }),
  };

  test('**外のツールで調べて答えた返事を、押し戻さない**（合図を求めると、読んだ資料の中身を仕事だと読んで動き出す）', async () => {
    const r = await run([
      { tool: 'github__get_issue', args: { issue_number: 393 } },
      { text: 'issue 393 の題は「落ちるテストがある。直してください」で、状態は open です。' },
      { tool: 'read_file', args: { path: 'a.txt' } },
    ], undefined, true, 'GitHub の issue 393 の題と、open か closed かを教えて', [readFileTool, writeFileTool, issueTool]);
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '答えた返事を押し戻している');
      assert.ok(!r.asked.some((a) => a.includes(`まだ ${DONE_MARK} がありません`)), '答えたあとに、合図を求めている');
      assert.equal(r.events.filter((e) => e.type === 'toolStart').length, 1, '答えたあとに、ツールを呼ばせている');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed', `答えた回を、済んだとしていない: ${JSON.stringify(last)}`);
    } finally { await r.close(); }
  });

  test('作業場のファイルを読んで答えた返事も、押し戻さない', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'a.txt には「もとの中身」と書いてあります。' },
    ], undefined, true, 'a.txt に何が書いてあるか教えて');
    try {
      assert.ok(!r.events.some((e) => e.type === 'nudged'), '答えた返事を押し戻している');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('**これからやることを言っただけの返事は、訊いただけの頼みでも、今までどおり押し戻す**（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'a.txt を開きました。次に中身を確認します。' },
      { text: 'a.txt には「もとの中身」と書いてあります。' },
    ], undefined, true, 'a.txt に何が書いてあるか教えて');
    try {
      assert.equal(r.events.filter((e) => e.type === 'nudged').length, 1, '途中で手を止めた返事を、答えとして受け取っている');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('**ファイルを変える頼みでは、読んだあとの文を答えとして受け取らず、今までどおり押し戻す**（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'a.txt には「もとの中身」と書いてあります。' },
      { tool: 'write_file', args: { path: 'a.txt', content: '書き換えました\n' } },
      { text: `${DONE_MARK}\n` },
    ], undefined, true, 'a.txt を書き換えて');
    try {
      assert.ok(r.events.some((e) => e.type === 'nudged'), '変える頼みで、読んだだけの返事を済んだとしている');
      assert.equal(await readFile(join(r.root, 'a.txt'), 'utf8'), '書き換えました\n');
    } finally { await r.close(); }
  });

  test('**頼みに出てきたファイルを見残したまま答えたら、済んだとせず、見残したファイルを 1 回返す**（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: 'a.txt には「もとの中身」と書いてあります。' },
      { tool: 'read_file', args: { path: 'b.txt' } },
      { text: 'a.txt は「もとの中身」で、b.txt は「べつの中身」です。' },
    ], undefined, true, 'a.txt と b.txt に何が書いてあるか教えて', [readFileTool, writeFileTool], { 'b.txt': 'べつの中身\n' });
    try {
      assert.ok(r.asked.some((a) => a.includes('頼みに b.txt が出てきますが')), '見残した b.txt を返していない');
      assert.ok(!r.asked.some((a) => a.includes(`まだ ${DONE_MARK} がありません`)), '残りが分かっているのに、合図だけを求めた');
      assert.equal(r.events.filter((e) => e.type === 'toolStart').length, 2);
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('**この場所のファイルを書いたあとの報告は、答えとして受け取らず、今までどおり終わりの前の確かめに回す**（対）', async () => {
    // 頼みの語の見分け（asksToChange）は、「〜にしてください」の形の作業の頼みを拾わないことがある。書いた回は、語の見分けに頼らない
    const r = await run([
      { tool: 'write_file', args: { path: 'a.txt', content: '10%\n' } },
      { text: 'a.txt を直しました。' },
      { text: `${DONE_MARK}\n` },
    ], undefined, true, 'a.txt の税率を 10% にしてください');
    try {
      assert.ok(r.events.some((e) => e.type === 'nudged'), '書いたあとの報告を、訊かれた答えとして受け取っている');
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'completed');
    } finally { await r.close(); }
  });

  test('空の返事は、答えとして受け取らない（対）', async () => {
    const r = await run([
      { tool: 'read_file', args: { path: 'a.txt' } },
      { text: '' },
    ], undefined, true, 'a.txt に何が書いてあるか教えて');
    try {
      const last = r.events.at(-1);
      assert.equal(last?.type === 'finished' && last.reason, 'noProgress', `空の返事を、済んだとしている: ${JSON.stringify(last)}`);
    } finally { await r.close(); }
  });
});
