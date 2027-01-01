/**
 * 終わりの合図を受け取る前に、頼みと、作業場の今の姿を照らす（src/agent/finish-check.ts）。
 *
 * 小さいモデルは、終わっていないのに終わりの合図を出す。合図の語だけで「終わった」と読むと、JSON が壊れたままの回、
 * 2 つ直す頼みの 1 つだけ直した回、古い名前を残した回、動かさずに動きの違うコードを書いた回を、完了と出す。
 * ここは、機械で確かめられる残りを見つけたら、どこの何が残っているかをモデルに返して続けさせることを確かめる。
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
import { createRunCommandTool } from '../src/agent/tools/shell.ts';
import type { Tool } from '../src/agent/tools/types.ts';
import { DONE_MARK } from '../src/agent/done.ts';
import { exampleIn, finishProblem, namedFiles, renameIn, type DoneCall, type FinishInput } from '../src/agent/finish-check.ts';
import { DEFAULT_SYSTEM } from '../src/core/session.ts';

const never = new AbortController().signal;
const wrote = (path: string): DoneCall => ({ name: 'write_file', args: { path, content: '' }, ok: true });
const read = (path: string): DoneCall => ({ name: 'read_file', args: { path }, ok: true });
const ran = (command: string): DoneCall => ({ name: 'run_command', args: { command }, ok: true });

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await tempDir('aas-finish-');
  for (const [name, body] of Object.entries(files)) await writeFile(join(root, name), body);
  return root;
}

function input(root: string, ask: string, calls: DoneCall[], more: Partial<FinishInput> = {}): FinishInput {
  return { root, ask, calls, wantsChange: true, changed: calls.some((c) => c.ok && c.name !== 'read_file'), selfCheck: false, declared: true, signal: never, ...more };
}

describe('頼みの文から、ファイルの名前・名前の変更・例を読む', () => {
  test('ファイルの名前は、拡張子の在る並びだけを拾い、文の終わりの . と URL の中は入れない', () => {
    const names = (ask: string) => namedFiles(ask).map((n) => n.name);
    assert.deepEqual(names('cart.js と ./tax.js を直して。'), ['cart.js', 'tax.js']);
    assert.deepEqual(names('Fix src/a.ts and lib/b.mjs.'), ['src/a.ts', 'lib/b.mjs']);
    assert.deepEqual(names('https://example.com/lib/x.js を読んで'), []);
    assert.deepEqual(names('1.5 倍にして、3.14 を使う'), []);
    assert.deepEqual(names('../secret.txt と /etc/hosts.conf'), []);
    assert.deepEqual(names('cart.js を直し、cart.js を確かめて'), ['cart.js']);
    // Windows の区切りの後ろは、道の途中
    assert.deepEqual(names('dir\\a.js を直して'), []);
  });

  test('長い並び（数字 10 万桁、空白 5 万、スラッシュ 5 万、点 5 万）で固まらない', () => {
    for (const long of ['9'.repeat(100_000), ' '.repeat(50_000), '/'.repeat(50_000), '.'.repeat(50_000), 'a.'.repeat(30_000), `${'a/'.repeat(30_000)}b.js`]) {
      const t0 = performance.now();
      namedFiles(long);
      renameIn(long);
      exampleIn(long);
      const ms = performance.now() - t0;
      assert.ok(ms < 1000, `${long.slice(0, 6)}… の ${long.length} 字に ${Math.round(ms)} ms かかった`);
    }
  });

  test('名前を変える頼みだけを、名前の変更と読む（値を変える頼みは読まない）', () => {
    assert.deepEqual(renameIn('price.js の関数 calcTotal の名前を sumPrices に変えてください。'), { from: 'calcTotal', to: 'sumPrices' });
    assert.deepEqual(renameIn('calcTotal を sumPrices にリネームして'), { from: 'calcTotal', to: 'sumPrices' });
    assert.deepEqual(renameIn('Rename the function `calcTotal` to `sumPrices` everywhere.'), { from: 'calcTotal', to: 'sumPrices' });
    // 値を変える頼み。title という鍵は残るのが正しい
    assert.equal(renameIn('title を Hello に変えてください'), undefined);
    assert.equal(renameIn('timeout を retries に足してください'), undefined);
    assert.equal(renameIn('名前を付けてください'), undefined);
  });

  test('頼みの中の例の文を拾う（無ければ拾わない）', () => {
    assert.match(exampleIn('slug.js を作ってください。例: slugify("  Hello, World!  ") は "hello-world"。') ?? '', /slugify\("  Hello, World!  "\) は "hello-world"/);
    assert.match(exampleIn('node sum.js 1 2 3.5 のように渡した数の合計を出します（この例は 6.5）。') ?? '', /node sum\.js 1 2 3\.5/);
    assert.match(exampleIn('10% にしてください。total([{ price: 100, qty: 2 }]) は 220 になるはずです。') ?? '', /^total\(\[\{ price: 100, qty: 2 \}\]\) は 220 になるはずです$/);
    assert.equal(exampleIn('median.js を直してください。'), undefined);
  });
});

describe('終わりの合図の前に、作業場の今の姿を照らす', () => {
  test('書いた JSON が壊れたままなら、ファイルの名前と誤りを返し、残したまま終えさせない', async () => {
    const root = await workspace({ 'settings.json': '{ "timeout": 10, }\n' });
    const found = await finishProblem(input(root, 'settings.json に retries を足して', [wrote('settings.json')]));
    assert.equal(found?.hard, true);
    assert.match(found?.text ?? '', /settings\.json の構文が壊れたまま/);
    await writeFile(join(root, 'settings.json'), '{ "timeout": 10, "retries": 3 }\n');
    assert.equal(await finishProblem(input(root, 'settings.json に retries を足して', [wrote('settings.json')])), undefined);
  });

  test('ファイルを変える頼みで、何も変わっていなければ返す。変える頼みでなければ返さない', async () => {
    const root = await workspace({ 'a.js': 'module.exports = 1;\n' });
    const found = await finishProblem(input(root, 'a.js を直して', [read('a.js')]));
    assert.equal(found?.key, 'unchanged');
    assert.equal(found?.hard, false);
    assert.equal(await finishProblem(input(root, 'a.js を説明して', [read('a.js')], { wantsChange: false })), undefined);
    // 合図の無いまま手を止めた回は、見ない（途中では普通のこと。合図を求める文が、ツールで書くよう添える）
    assert.equal(await finishProblem(input(root, 'a.js を直して', [read('a.js')], { declared: false })), undefined);
  });

  test('名前を変える頼みで、古い名前が残っていれば、ファイルと行を返す（長い名前の一部には当てない）', async () => {
    const root = await workspace({
      'price.js': 'function sumPrices(a) { return a; }\nmodule.exports = { sumPrices };\n',
      'order.js': "const { sumPrices } = require('./price.js');\nmodule.exports = (x) => calcTotal(x);\n",
      'tax.js': 'function calcTotalWithTax() { return 1; }\nmodule.exports = { calcTotalWithTax };\n',
    });
    const ask = 'price.js の関数 calcTotal の名前を sumPrices に変えてください。使っている所（order.js）も直してください。';
    const calls = [read('price.js'), wrote('price.js'), read('order.js'), wrote('order.js')];
    const found = await finishProblem(input(root, ask, calls));
    assert.match(found?.text ?? '', /calcTotal がまだ残っています: order\.js（2 行目）/);
    assert.doesNotMatch(found?.text ?? '', /tax\.js/);
    await writeFile(join(root, 'order.js'), "const { sumPrices } = require('./price.js');\nmodule.exports = (x) => sumPrices(x);\n");
    assert.equal(await finishProblem(input(root, ask, calls)), undefined);
  });

  test('頼みに出てくるファイルに 1 回も触っていなければ返す。「変えないでください」の物と、作業場に無い名前は返さない', async () => {
    const root = await workspace({ 'cart.js': 'x\n', 'tax.js': 'y\n', 'stack.test.js': 'z\n' });
    const found = await finishProblem(input(root, 'cart.js が数量を掛けていません。tax.js の税率を 10% にしてください。', [read('cart.js'), wrote('cart.js')]));
    assert.match(found?.text ?? '', /頼みに tax\.js が出てきますが/);
    assert.equal(found?.hard, false);
    // 読んだだけでも、触ったに数える
    assert.equal(await finishProblem(input(root, 'cart.js と tax.js を直して', [wrote('cart.js'), read('tax.js')])), undefined);
    // 手を付けないよう言われた物と、物の名前（Node.js）は、触っていなくてよい
    assert.equal(await finishProblem(input(root, 'Node.js で動く cart.js を直して。stack.test.js は変えないでください。', [wrote('cart.js')])), undefined);
    assert.equal(await finishProblem(input(root, 'Fix cart.js. Do not modify stack.test.js.', [wrote('cart.js')])), undefined);
  });

  test('手を付けないよう言っているかは、同じ節で読む（別の物の「変えない」を、ファイルの話と読まない。並べた名前は、まとめて読む）', async () => {
    const root = await workspace({ 'settings.json': '{}\n', 'load.js': 'x\n', 'a.js': 'a\n', 'b.js': 'b\n', 'c.js': 'c\n', 'd.js': 'd\n' });
    // 「今ある値は変えない」は、settings.json に手を付けるな、ではない
    const ask = 'settings.json に "retries": 3 を足してください（今ある値は変えない。JSON として正しいまま）。そのうえで load.js の load() を直してください。';
    assert.match((await finishProblem(input(root, ask, [read('load.js'), wrote('load.js')])))?.text ?? '', /頼みに settings\.json が出てきますが/);
    // 並べた名前の全部に掛かる（日本語は述語が後ろ、英語は前）
    for (const listed of ['a.js、b.js、c.js は変えないでください。d.js を直してください。', 'a.jsとb.jsとc.jsはそのままにして、d.js を直して', 'Fix d.js. Do not modify a.js, b.js, or c.js.']) {
      assert.equal(await finishProblem(input(root, listed, [wrote('d.js')])), undefined, listed);
    }
    // 直す物と、手を付けない物が、同じ文に在る
    const mixed = await finishProblem(input(root, 'a.js と b.js を直して、c.js は変えないで', [wrote('d.js')]));
    assert.match(mixed?.text ?? '', /頼みに a\.js、b\.js が出てきますが/);
    assert.doesNotMatch(mixed?.text ?? '', /c\.js/);
  });

  test('コードを書いたあと 1 回も動かしていなければ、頼みの例を添えて返す。動かしていれば返さない', async () => {
    const root = await workspace({ 'slug.js': 'module.exports = { slugify: (t) => t };\n' });
    const ask = 'slug.js を作ってください。例: slugify("  Hello, World!  ") は "hello-world"。';
    const found = await finishProblem(input(root, ask, [wrote('slug.js')], { selfCheck: true }));
    assert.match(found?.text ?? '', /slug\.js を書いたあと、まだ 1 回も動かして確かめていません/);
    assert.match(found?.text ?? '', /頼みの例: 例: slugify\("  Hello, World!  "\) は "hello-world"/);
    assert.equal(found?.hard, false);
    assert.equal(await finishProblem(input(root, ask, [wrote('slug.js'), ran('node -e "1"')], { selfCheck: true })), undefined);
    // 動かしたあとに書き直したら、もう 1 回動かすまで、確かめたとは数えない
    assert.ok(await finishProblem(input(root, ask, [wrote('slug.js'), ran('node -e "1"'), wrote('slug.js')], { selfCheck: true })));
    // 呼ぶ側が自分で試験を回す回は、見ない
    assert.equal(await finishProblem(input(root, ask, [wrote('slug.js')], { selfCheck: false })), undefined);
    // 動かせる種類でない物（文書）は、見ない
    await writeFile(join(root, 'notes.md'), 'x\n');
    assert.equal(await finishProblem(input(root, 'notes.md を書いて', [wrote('notes.md')], { selfCheck: true })), undefined);
  });
});

type Step = { text: string } | { tool: string; args: unknown };

/** 台本どおりに返す偽のモデル。最後の手は繰り返す（test/nudge.test.ts と同じ形）。 */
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
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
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

async function run(ask: string, files: Record<string, string>, script: Step[], more: { finishChecks?: number; verifiesItself?: boolean; tools?: Tool[] } = {}) {
  const root = await workspace(files);
  const fake = await scripted(script);
  const registry = new ProviderRegistry();
  registry.register(new OpenAiCompatibleProvider({ id: 'p', baseUrl: fake.baseUrl, locality: 'local', fallbackModels: ['m'] }));
  const agent = new Agent(new ChatOrchestrator(registry), {
    candidates: ['p:m'], system: 'テスト', tools: more.tools ?? [readFileTool, writeFileTool],
    root, approve: () => Promise.resolve(true), expectsWork: true,
    ...(more.finishChecks !== undefined ? { finishChecks: more.finishChecks } : {}),
    ...(more.verifiesItself !== undefined ? { verifiesItself: more.verifiesItself } : {}),
  });
  const events: AgentEvent[] = [];
  for await (const ev of agent.run([{ role: 'user' as const, content: ask }], never)) events.push(ev);
  const finished = events.find((e) => e.type === 'finished');
  return { events, finished, root, asked: fake.asked, close: fake.close };
}

const done: Step = { text: `${DONE_MARK}\n` };

describe('回しの中で、終わりの合図を語だけで受け取らない', () => {
  test('JSON が壊れたまま合図を出したら、どのファイルかを返し、直したあとの合図で完了にする', async () => {
    const r = await run('settings.json に "retries": 3 を足してください', { 'settings.json': '{ "timeout": 10 }\n' }, [
      { tool: 'read_file', args: { path: 'settings.json' } },
      { tool: 'write_file', args: { path: 'settings.json', content: '{ "timeout": 10, "retries": 3, }\n' } },
      done,
      { tool: 'write_file', args: { path: 'settings.json', content: '{ "timeout": 10, "retries": 3 }\n' } },
      done,
    ]);
    try {
      assert.ok(r.asked.some((a) => a.includes('settings.json の構文が壊れたまま')), '壊れていると返していない');
      assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'completed');
      assert.deepEqual(JSON.parse(await readFile(join(r.root, 'settings.json'), 'utf8')), { timeout: 10, retries: 3 });
    } finally { await r.close(); }
  });

  test('返しても壊れたままなら、済んだとは言わない（同じ指摘は 2 回返さない）', async () => {
    const r = await run('settings.json に "retries": 3 を足してください', { 'settings.json': '{ "timeout": 10 }\n' }, [
      { tool: 'read_file', args: { path: 'settings.json' } },
      { tool: 'write_file', args: { path: 'settings.json', content: '{ "timeout": 10, "retries": 3, }\n' } },
      done,
    ]);
    try {
      assert.equal(r.asked.filter((a) => a.includes('構文が壊れたまま')).length, 1);
      assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'noProgress');
      assert.match(r.finished?.type === 'finished' ? r.finished.detail ?? '' : '', /settings\.json の構文が壊れたまま/);
    } finally { await r.close(); }
  });

  test('2 つ直す頼みで 1 つだけ直して合図を出したら、触っていないファイルを返して続けさせる', async () => {
    const r = await run('cart.js が数量を掛けていません。tax.js の税率を 10% にしてください。', { 'cart.js': 'a\n', 'tax.js': 'b\n' }, [
      { tool: 'read_file', args: { path: 'cart.js' } },
      { tool: 'write_file', args: { path: 'cart.js', content: 'A\n' } },
      done,
      { tool: 'read_file', args: { path: 'tax.js' } },
      { tool: 'write_file', args: { path: 'tax.js', content: 'B\n' } },
      done,
    ]);
    try {
      assert.ok(r.asked.some((a) => a.includes('頼みに tax.js が出てきますが')), 'tax.js に触っていないと返していない');
      assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'completed');
      assert.equal(await readFile(join(r.root, 'tax.js'), 'utf8'), 'B\n');
    } finally { await r.close(); }
  });

  test('触っていないと返しても合図を繰り返したら、残っていると添えて受け取る（回り続けない）', async () => {
    const r = await run('cart.js と tax.js を直してください', { 'cart.js': 'a\n', 'tax.js': 'b\n' }, [
      { tool: 'write_file', args: { path: 'cart.js', content: 'A\n' } },
      done,
    ]);
    try {
      assert.equal(r.asked.filter((a) => a.includes('頼みに tax.js が出てきますが')).length, 1);
      assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'completed');
      assert.ok(r.events.some((e) => e.type === 'notice' && e.text.includes('tax.js')), '残っていると添えていない');
    } finally { await r.close(); }
  });

  test('コードを書いて動かさずに合図を出したら、動かして確かめさせる。呼ぶ側が試験を回す回と、切ってある回は返さない', async () => {
    const ask = 'slug.js を作ってください。例: slugify("Hello World") は "hello-world"。';
    const write: Step = { tool: 'write_file', args: { path: 'slug.js', content: "module.exports = { slugify: (t) => t.toLowerCase().replace(/ /g, '-') };\n" } };
    const tools = [readFileTool, writeFileTool, createRunCommandTool({})];
    const pushed = await run(ask, {}, [
      write, done,
      { tool: 'run_command', args: { command: `node -e "console.log(require('./slug.js').slugify('Hello World'))"` } },
      done,
    ], { tools });
    try {
      assert.ok(pushed.asked.some((a) => a.includes('まだ 1 回も動かして確かめていません')), '動かしていないと返していない');
      assert.ok(pushed.events.some((e) => e.type === 'toolEnd' && e.call.name === 'run_command' && e.result.includes('hello-world')), '例を動かした結果が返っていない');
      assert.equal(pushed.finished?.type === 'finished' && pushed.finished.reason, 'completed');
    } finally { await pushed.close(); }
    for (const more of [{ tools, verifiesItself: true }, { tools, finishChecks: 0 }, {}]) {
      const r = await run(ask, {}, [write, done], more);
      try {
        assert.ok(!r.asked.some((a) => a.includes('動かして確かめていません')), `返した: ${JSON.stringify(Object.keys(more))}`);
        assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'completed');
      } finally { await r.close(); }
    }
  });

  test('**合図が無いまま手を止めたら、「合図がありません」ではなく、残っている物を返す**', async () => {
    const r = await run('cart.js が数量を掛けていません。tax.js の税率を 10% にしてください。', { 'cart.js': 'a\n', 'tax.js': 'b\n' }, [
      { tool: 'write_file', args: { path: 'cart.js', content: 'A\n' } },
      { text: 'cart.js を直しました。' },
      { tool: 'write_file', args: { path: 'tax.js', content: 'B\n' } },
      done,
    ]);
    try {
      assert.ok(r.asked.some((a) => a.includes('頼みに tax.js が出てきますが')), 'tax.js に触っていないと返していない');
      assert.ok(!r.asked.some((a) => a.includes(`まだ ${DONE_MARK} がありません`)), '残りが分かっているのに、合図だけを求めた');
      assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'completed');
      assert.equal(await readFile(join(r.root, 'tax.js'), 'utf8'), 'B\n');
    } finally { await r.close(); }
  });

  test('合図が無いまま止まり、残っている物も無ければ、今までどおり合図を求める。残りを返した回も、押し戻しの数に数える', async () => {
    const plain = await run('notes.md を作ってください', {}, [
      { tool: 'write_file', args: { path: 'notes.md', content: 'x\n' } },
      { text: '作りました。' },
      done,
    ]);
    try {
      assert.ok(plain.asked.some((a) => a.includes(`まだ ${DONE_MARK} がありません`)), '合図を求めていない');
      assert.equal(plain.finished?.type === 'finished' && plain.finished.reason, 'completed');
    } finally { await plain.close(); }
    // 残りを 1 回返し、合図を 1 回求めて、それでも止まったままなら、動かなかったと言う（回り続けない）
    const stuck = await run('cart.js と tax.js を直してください', { 'cart.js': 'a\n', 'tax.js': 'b\n' }, [
      { tool: 'write_file', args: { path: 'cart.js', content: 'A\n' } },
      { text: 'cart.js を直しました。' },
    ]);
    try {
      assert.equal(stuck.asked.filter((a) => a.includes('頼みに tax.js が出てきますが')).length, 1);
      assert.equal(stuck.asked.filter((a) => a.includes(`まだ ${DONE_MARK} がありません`)).length, 1);
      assert.equal(stuck.finished?.type === 'finished' && stuck.finished.reason, 'noProgress');
    } finally { await stuck.close(); }
  });

  test('ツールを使わずに答えただけの回には、働かない', async () => {
    const r = await run('cart.js と tax.js の違いを教えて', { 'cart.js': 'a\n', 'tax.js': 'b\n' }, [{ text: `同じです。\n${DONE_MARK}\n` }]);
    try {
      assert.equal(r.asked.length, 1);
      assert.equal(r.finished?.type === 'finished' && r.finished.reason, 'completed');
    } finally { await r.close(); }
  });
});

describe('一人で作業するときの system の文', () => {
  // 回しは、終わりの合図が無いと押し戻す。system の文が「報告する」としか言っていなかったので、ツールを使った頼みは、
  // 出来ていても 1 回は押し戻されていた（物差しの 4B の記録に、押し戻されて、同じコードを本文に書き直した回が在る）
  test('終わりの合図を、最初から教える（合図はファイルではないことも）', () => {
    assert.ok(DEFAULT_SYSTEM.includes(`${DONE_MARK} だけの行`), '終わりの合図を教えていない');
    assert.match(DEFAULT_SYSTEM, /ファイルではない/);
    assert.match(DEFAULT_SYSTEM, /まだ途中なら書かない/);
  });
});
