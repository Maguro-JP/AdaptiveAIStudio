/**
 * 速さとメモリを測る。同じ測り方を繰り返すためのもの（docs/DECISIONS.md 速さとメモリ）。
 *
 *   node scripts/perf.mjs [--runs 3] [--model-file <gguf> --llama-lib <node-llama-cpp のフォルダ>]
 *                         [--root <前の版のクローン>] [--model-runs 3] [--aux-idle-ms 1000 --idle-ms 3000] [--out <json>]
 *
 * 測るもの:
 *   startup   起動から画面が返るまでの時間、待機中の RSS とヒープ（画面の本体を子で起こす）
 *   ui        画面の初回の読み込み（index.html と、そこから読む JS・CSS の数・バイト数・時間）と、
 *             2 回目（キャッシュの確かめ）で送り直したバイト数
 *   model     モデルの読み込みの時間、最初の 1 トークンまでの時間（冷えた回・温まった回）、tok/s、
 *             読み込みと補助の口で増えた RSS（--model-file と --llama-lib があるときだけ）
 *
 * 揺れを抑えるため、各回の中央値を出す。生成は temperature 0・seed 固定。
 * 共有の場所（/tmp の直下）は使わない。作業のフォルダは os.tmpdir() の下に毎回新しく作り、終わったら消す。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { existsSync } from 'node:fs';
import { findBrowser } from './find-browser.mjs';

const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
// --root で別のクローン（前の版）を測れる。前後を同じ測り方で比べるため
const root = arg('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '..');

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : undefined; };
const mb = (b) => Math.round((b / 1024 ** 2) * 10) / 10;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function rssOf(pid) {
  return readFile(`/proc/${pid}/status`, 'utf8').then((t) => Number(/VmRSS:\s+(\d+)/.exec(t)?.[1] ?? 0) * 1024).catch(() => undefined);
}

/** 子のヒープを、子の中から書かせる（SIGUSR2 で書く）。 */
const MEM_PRELOAD = 'data:text/javascript,' + encodeURIComponent(
  "import{writeFileSync}from'node:fs';process.on('SIGUSR2',()=>{try{globalThis.gc?.()}catch{};writeFileSync(process.env.AAS_PERF_MEM,JSON.stringify(process.memoryUsage()))});",
);

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error('待ちきれませんでした');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function startupOnce() {
  const home = await mkdtemp(join(tmpdir(), 'aas-perf-'));
  const port = await freePort();
  const memFile = join(home, 'mem.json');
  // 起動の後にモデルを読みに行かない（モデルの無い AAS_HOME では取りに行ってしまい、待機のメモリに混ざる）。
  // モデルの側は下の model で別に測る
  const config = join(home, 'aas.config.json');
  await writeFile(config, JSON.stringify({ runtime: { warm: { enabled: false } } }));
  const began = performance.now();
  const child = spawn(process.execPath, [
    '--experimental-strip-types', '--no-warnings', '--expose-gc', '--import', MEM_PRELOAD, join(root, 'src/cli/ui.ts'),
  ], {
    env: { ...process.env, AAS_HOME: home, LLM_HOME: join(home, 'llm'), AAS_UI_NO_OPEN: '1', AAS_UI_PORT: String(port), AAS_PERF_MEM: memFile, AAS_CONFIG: config },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  try {
    const base = `http://127.0.0.1:${port}`;
    await waitFor(async () => (await fetch(base + '/')).ok, 30_000).catch((e) => { throw new Error(`${e.message}: ${err.slice(-400)}`); });
    const readyMs = performance.now() - began;
    const ui = await uiLoad(base);
    ui.paint = await chromePaint(base, home);
    // 待機: 起動直後の片付けが落ち着くまで置く
    await new Promise((r) => setTimeout(r, 3000));
    child.kill('SIGUSR2');
    const mem = await waitFor(async () => JSON.parse(await readFile(memFile, 'utf8')), 5000);
    const rss = await rssOf(child.pid) ?? mem.rss;
    return { readyMs, rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, ui };
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => { child.once('exit', r); setTimeout(r, 3000).unref(); });
    await rm(home, { recursive: true, force: true });
  }
}

/** 画面の初回と 2 回目。2 回目は、1 回目の ETag を付けて頼む（アプリのウィンドウが持つキャッシュと同じ形）。 */
async function uiLoad(base) {
  const began = performance.now();
  const html = await (await fetch(base + '/')).text();
  // index.html が読むものと、JS が import するものを辿る（画面が実際に読む全部）
  const refs = [];
  const add = (r) => { if (!refs.includes(r)) refs.push(r); };
  for (const m of html.matchAll(/(?:src|href)="(\/?[^"]+\.(?:js|css|png))"/g)) add('/' + m[1].replace(/^\//, ''));
  const tags = {};
  let bytes = Buffer.byteLength(html);
  for (let i = 0; i < refs.length; i += 1) {
    const r = refs[i];
    // 生の長さ（content-length は送った長さ。fetch は gzip を解くので、ここで数える）
    const res = await fetch(base + r, { headers: { 'accept-encoding': 'gzip' } });
    const text = Buffer.from(await res.arrayBuffer());
    tags[r] = res.headers.get('etag');
    bytes += Number(res.headers.get('content-length') ?? text.length);
    if (r.endsWith('.js')) {
      for (const m of text.toString('utf8').matchAll(/(?:from|import\()\s*['"]\.\/([^'"]+\.js)['"]/g)) add('/' + m[1]);
    }
  }
  const firstMs = performance.now() - began;
  let again = 0;
  for (const r of refs) {
    const res = await fetch(base + r, { headers: tags[r] ? { 'if-none-match': tags[r], 'accept-encoding': 'gzip' } : { 'accept-encoding': 'gzip' } });
    const body = Buffer.from(await res.arrayBuffer());
    again += res.status === 304 ? 0 : Number(res.headers.get('content-length') ?? body.length);
  }
  return { files: refs.length + 1, firstBytes: bytes, firstMs, againBytes: again };
}

/**
 * アプリのウィンドウと同じ Chrome（headless）で開き、最初に描いた時刻（first-contentful-paint）と
 * DOMContentLoaded を取る。Chrome が無ければ測らない（undefined）。毎回新しい profile で開く（キャッシュ無し）。
 */
async function chromePaint(base, home) {
  const found = findBrowser({ platform: process.platform, env: process.env, exists: existsSync });
  if (!found.ok) return undefined;
  const port = await freePort();
  const chrome = spawn(found.browser, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(home, 'chrome')}`,
    `--remote-debugging-port=${port}`, 'about:blank',
  ], { stdio: 'ignore' });
  try {
    const list = await waitFor(async () => {
      const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      return l.find((t) => t.type === 'page') ? l : undefined;
    }, 15_000);
    const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m.result); waiting.delete(m.id); } };
    const call = (method, params = {}) => new Promise((r) => { id += 1; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
    await call('Page.navigate', { url: base + '/' });
    const expr = `(() => { const p = performance.getEntriesByName('first-contentful-paint')[0]; const n = performance.getEntriesByType('navigation')[0];
      return p && n && n.loadEventEnd > 0 ? JSON.stringify({ fcp: p.startTime, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }) : ''; })()`;
    const got = await waitFor(async () => (await call('Runtime.evaluate', { expression: expr })).result?.value || undefined, 15_000);
    ws.close();
    return JSON.parse(got);
  } catch {
    return undefined;
  } finally {
    chrome.kill('SIGKILL');
    await new Promise((r) => { chrome.once('exit', r); setTimeout(r, 2000).unref(); });
  }
}

/** モデルの側。子で回す（.ts を読むので strip-types で起こす）。 */
async function modelChild() {
  const modelFile = arg('--model-file');
  const libDir = arg('--llama-lib');
  const { InProcRuntime } = await import(pathToFileURL(join(root, 'src/runtime/inproc.ts')).href);
  const state = await mkdtemp(join(tmpdir(), 'aas-perf-state-'));
  const logs = [];
  const rt = new InProcRuntime({
    modelsDir: dirname(modelFile), stateDir: state, port: 0, gpu: 'off',
    load: () => import(pathToFileURL(join(libDir, 'dist/index.js')).href),
    onLog: (l) => logs.push(l),
    // 補助の口を閉じるまでを縮めて、閉じた後の RSS も測る（既定は 5 分。--aux-idle-ms で渡す）
    ...(arg('--aux-idle-ms') ? { auxIdleMs: Number(arg('--aux-idle-ms')) } : {}),
  });
  const base = await rt.serve();
  const ref = (await rt.list()).find((m) => modelFile.endsWith(m.file ?? m.ref) || modelFile.includes(m.ref))?.ref ?? (await rt.list())[0].ref;
  const ask = async (messages, headers = {}) => {
    const t0 = performance.now();
    const res = await fetch(`${base.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ model: ref, stream: true, temperature: 0, seed: 1, max_tokens: 64, messages }),
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let first, chunks = 0, buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!ev.startsWith('data: ') || ev === 'data: [DONE]') continue;
        const j = JSON.parse(ev.slice(6));
        if (j.choices?.[0]?.delta?.content || j.choices?.[0]?.delta?.reasoning_content) { first ??= performance.now(); chunks += 1; }
      }
    }
    const end = performance.now();
    return { ttftMs: (first ?? end) - t0, tokPerS: chunks > 1 && first ? (chunks - 1) / ((end - first) / 1000) : 0, chunks };
  };
  const system = 'あなたは手元で動く開発の手伝いです。短く答えます。';
  const rss0 = process.memoryUsage().rss;
  const t0 = performance.now();
  const cold = await ask([{ role: 'system', content: system }, { role: 'user', content: '1 から 5 まで数えて' }]);
  const coldTotal = performance.now() - t0;
  const rssLoaded = process.memoryUsage().rss;
  const warm = await ask([{ role: 'system', content: system }, { role: 'user', content: '6 から 10 まで数えて' }]);
  const aux = await ask([{ role: 'user', content: 'はい か いいえ で: 空は青い?' }], { 'x-aas-aux': '1' });
  const rssAux = process.memoryUsage().rss;
  await new Promise((r) => setTimeout(r, Number(arg('--idle-ms', '0'))));
  const rssIdle = process.memoryUsage().rss;
  const loadLine = logs.find((l) => l.includes('補助の口を開きました')) ?? '';
  await rt.shutdown();
  await rm(state, { recursive: true, force: true });
  process.stdout.write(JSON.stringify({
    coldTtftMs: cold.ttftMs, coldTotalMs: coldTotal, warmTtftMs: warm.ttftMs, tokPerS: warm.tokPerS, auxTtftMs: aux.ttftMs,
    loadRssMb: mb(rssLoaded - rss0), auxRssMb: mb(rssAux - rssLoaded), idleAfterAuxRssMb: mb(rssIdle - rssLoaded), auxLog: loadLine,
  }) + '\n');
}

async function modelOnce() {
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(import.meta.url), '--child-model', ...argv], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const code = await new Promise((r) => child.once('exit', r));
  if (code !== 0) throw new Error(`モデルの測定が落ちました（終了コード ${code}）`);
  return JSON.parse(out.trim().split('\n').pop());
}

async function main() {
  if (argv.includes('--child-model')) return modelChild();
  const runs = Number(arg('--runs', '3'));
  const s = [];
  for (let i = 0; i < runs; i += 1) s.push(await startupOnce());
  const result = {
    startup: {
      readyMs: Math.round(median(s.map((x) => x.readyMs))),
      idleRssMb: mb(median(s.map((x) => x.rss))),
      idleHeapUsedMb: mb(median(s.map((x) => x.heapUsed))),
    },
    ui: {
      files: s[0].ui.files,
      firstBytes: median(s.map((x) => x.ui.firstBytes)),
      firstMs: Math.round(median(s.map((x) => x.ui.firstMs))),
      againBytes: median(s.map((x) => x.ui.againBytes)),
      ...(s.every((x) => x.ui.paint) ? {
        fcpMs: Math.round(median(s.map((x) => x.ui.paint.fcp))),
        domContentLoadedMs: Math.round(median(s.map((x) => x.ui.paint.dcl))),
        loadMs: Math.round(median(s.map((x) => x.ui.paint.load))),
      } : { paint: '測っていない（Chrome が無い）' }),
    },
  };
  if (arg('--model-file') && arg('--llama-lib')) {
    const m = [];
    for (let i = 0; i < Math.max(1, Number(arg('--model-runs', '1'))); i += 1) m.push(await modelOnce());
    const pick = (k) => median(m.map((x) => x[k]));
    result.model = Object.fromEntries(Object.keys(m[0]).map((k) => [k, typeof m[0][k] === 'number' ? Math.round(pick(k) * 10) / 10 : m[0][k]]));
  }
  const text = JSON.stringify(result, null, 2);
  if (arg('--out')) await writeFile(arg('--out'), text + '\n');
  process.stdout.write(text + '\n');
}

await main();
