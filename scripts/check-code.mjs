/**
 * コードを書く力の物差し。働くかの確かめ（check-work.mjs）の task-hello・task-fix-calc より難しい、小さなコードの課題を回す。
 *
 * 入れた形（配る形）の本体を起こし、画面の入力欄から本物のモデルに課題（checks/code.json の全部）を頼み、
 * 出来たコードを判定のファイルで実際に動かして見る（scripts/code-judge.mjs。判定はモデルに見せない）。
 * 課題ごとに作業場を分ける（前の課題のファイルが次に混ざらない）。一覧は毎回全部を回す。--list はそれに足すだけ（代わりにしない）。
 *
 *   node scripts/check-code.mjs --start "<起こす命令>" --port <口> [--work <作業場>] [--shots <dir>] [--out <結果の json>]
 *     [--list <自分の一覧.json>] [--minutes <1 つの課題を待つ分。既定 20>]
 *     [--model-file <.gguf の場所>] [--runs <全部の課題を回す回数。既定 1>]
 *
 * --model-file（または環境変数 AAS_CODE_MODEL_FILE）は、そのモデル 1 つだけで回す（モデルごとの力を比べるため）。
 * 保存先を、そのファイルだけを置いたフォルダに向けて本体を起こす（AAS_MODELS_DIR。元のファイルは動かさない。固いリンクか写し）。
 * --runs は、全部の課題をその回数だけ回し、最後に課題ごとの通った回数の表（== 表 <id>: k/n）を出す。課題は減らさない。
 *
 * 1 行ずつ「== PASS <id>: …」「== FAIL <id>: …」を出し、最後に「== 結果: n/m」。1 つでも落ちたら 1 で終わる。
 * 数字の読み方と、大きいモデルの使い方は docs/CODING.md。
 */
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { findAppBrowser } from '../src/core/app-window.ts';
import { ANSWER_FILE, groupCounts, judgeCode, prepare, readChecks, summary, table } from './code-judge.mjs';
import { CODING_TIER_LABEL, tierOf } from '../src/runtime/coding-fitness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const start = opt('--start');
const port = Number(opt('--port') ?? 4180);
const shots = opt('--shots');
const out = opt('--out');
const minutes = Number(opt('--minutes') ?? 20);
const runs = Math.max(1, Math.floor(Number(opt('--runs') ?? 1)) || 1);
const modelFile = opt('--model-file') ?? (process.env.AAS_CODE_MODEL_FILE || undefined);
const work = resolve(opt('--work') ?? join(tmpdir(), `aas-code-check-${Date.now()}`));
if (!start) {
  console.error('使い方: node scripts/check-code.mjs --start "<起こす命令>" --port <口> [--work <作業場>] [--shots <dir>] [--out <結果の json>] [--list <一覧>] [--minutes <分>] [--model-file <.gguf>] [--runs <回数>]');
  process.exit(2);
}
mkdirSync(work, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });

const checks = readChecks(readFileSync(join(here, '..', 'checks', 'code.json'), 'utf8'));
const own = opt('--list');
if (own) checks.push(...readChecks(readFileSync(own, 'utf8'), 'narrow').map((c) => ({ ...c, id: `list:${c.id}` })));

const say = (s) => console.log(`[${new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })}] ${s}`);
const api = (p, init) => fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(30_000), ...init }).then((r) => r.json()).catch(() => ({}));

/** 指名されたモデル 1 つだけを置いたフォルダを作る（元のファイルは動かさない）。 */
function onlyModel(file) {
  const src = resolve(file);
  if (!existsSync(src)) { console.error(`モデルのファイルがありません: ${src}`); process.exit(2); }
  const dir = join(work, 'only-model');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, basename(src));
  try { linkSync(src, dest); } catch { copyFileSync(src, dest); }
  return dir;
}
const modelsDir = modelFile ? onlyModel(modelFile) : undefined;

const app = spawn(start, { shell: true, stdio: 'inherit', detached: process.platform !== 'win32', env: { ...process.env, AAS_UI_PORT: String(port), AAS_UI_NO_OPEN: '1', ...(modelsDir ? { AAS_MODELS_DIR: modelsDir } : {}) } });
function stopAll() {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(app.pid)], { stdio: 'ignore' });
    else process.kill(-app.pid, 'SIGTERM');
  } catch { /* 終わっている */ }
}

async function approveShown(page) {
  for (const box of await page.locator('.ask').all()) {
    if (!(await box.isVisible().catch(() => false))) continue; // no-fake: ignore（見えるかを聞くだけ。消えた箱は見えないとして次へ）
    const btn = box.getByRole('button', { name: '許可', exact: true }).first();
    if (await btn.isVisible().catch(() => false)) await btn.click().catch(() => undefined); // no-fake: ignore（押せなかった許可は、次の見回りでまた押す）
  }
}

/** 本体が、これだけ続けて応えなければ、落ちたものとして扱う（3 秒おきに訊く）。 */
const APP_GONE_AFTER = 10;
class AppGone extends Error {
  constructor() { super('本体が応えなくなりました（落ちたか、外から終了されました）'); }
}

/** 送って、手が空くまで待ち、その会話の最後の答えを返す。 */
async function askOnScreen(page, text) {
  await api('/api/conversations', { method: 'POST' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const box = page.locator('.chat textarea').first();
  await box.waitFor({ state: 'visible', timeout: 60_000 });
  await box.fill(text);
  await page.getByText('送る', { exact: true }).click();
  const until = Date.now() + minutes * 60_000;
  let timedOut = false;
  await page.waitForTimeout(3000);
  let silent = 0;
  for (;;) {
    await approveShown(page);
    const s = await api('/api/approvals');
    if (s.busy === false && !s.planning) break;
    // 本体が応えなくなったら、時間切れまで待たない（落ちた本体を、課題ごとに何分も待っていた）
    silent = s.busy === undefined ? silent + 1 : 0;
    if (silent >= APP_GONE_AFTER) throw new AppGone();
    if (Date.now() > until) { timedOut = true; break; }
    await page.waitForTimeout(3000);
  }
  // 時間切れなら止める（次の課題に、前の課題の続きを書かせない）
  if (timedOut) {
    await api('/api/abort', { method: 'POST' });
    for (let i = 0; i < 60 && (await api('/api/approvals')).busy !== false; i += 1) await page.waitForTimeout(2000);
  }
  const list = await api('/api/conversations');
  const id = list.current ?? list.list?.[0]?.id;
  const msgs = id ? (await api(`/api/conversations/messages?id=${encodeURIComponent(id)}`)).messages ?? [] : [];
  const last = [...msgs].reverse().find((m) => m.role === 'assistant' && String(m.content ?? '').trim());
  return { answer: String(last?.content ?? ''), timedOut };
}

const results = [];
let browser;
let failed = 0;
let gone = false;
try {
  say(`起こします: ${start}`);
  for (let i = 0; ; i += 1) {
    if ((await api('/api/info')).pid) break;
    if (i > 120) throw new Error('本体が 120 秒たっても立ち上がりませんでした');
    await new Promise((r) => setTimeout(r, 1000));
  }
  const { chromium } = await import('playwright-core');
  const exe = process.env.AAS_CHECK_BROWSER || findAppBrowser(process.platform, process.env, existsSync);
  browser = await chromium.launch(exe ? { executablePath: exe } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  // モデルが無ければ、利用者と同じく帯のボタンで取る（入れた直後の Windows）
  const get = page.getByText(/小さいモデル（約.*GB）を取ってくる/).first();
  if (await get.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false)) { // no-fake: ignore（待ちの時間切れは「帯が無い」の答え）
    say(`帯のボタンを押します: ${await get.innerText()}`);
    await get.click();
  }
  for (let i = 0; !(await api('/api/ready')).ready; i += 1) {
    if (i > 360) throw new Error('話せる状態になりません（30 分）');
    await new Promise((r) => setTimeout(r, 5000));
  }
  const coding = await api('/api/coding');
  say(`話せる状態です。作業場: ${work}${modelFile ? `、モデル: ${basename(modelFile)}` : ''}${coding.line ? `、コードの作業: ${coding.line}` : ''}`);

  // 全部の課題を、決めた回数だけ回す（課題は減らさない）
  const todo = Array.from({ length: runs }, (_, i) => checks.map((c) => ({ c, run: i + 1 }))).flat();
  for (const { c, run } of todo) {
    const t0 = Date.now();
    let verdict;
    const nth = runs > 1 ? `（${run} 回目）` : '';
    // 本体が落ちたあとの課題は、待たずに落とす（通ったことにはしない。数にも入れる）
    if (gone) {
      failed += 1;
      results.push({ id: c.id, run, ask: c.ask, ok: false, why: '本体が落ちていたので、頼めませんでした', answer: '', seconds: 0 });
      console.log(`== FAIL ${c.id}${nth}: 本体が落ちていたので、頼めませんでした`);
      continue;
    }
    try {
      const dir = join(work, `${c.id.replace(/[^\w-]/g, '_')}${runs > 1 ? `-${run}` : ''}`);
      prepare(dir, c);
      await api('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workRoot: dir }) });
      const { answer, timedOut } = await askOnScreen(page, c.ask);
      // 答えの文を見る課題のために、答えを作業場に置いてから判定する
      writeFileSync(join(dir, ANSWER_FILE), `${String(answer).trim()}\n`);
      verdict = { ...judgeCode(dir, c), answer };
      if (timedOut) verdict.why += `（${minutes} 分で止めました）`;
    } catch (e) {
      if (e instanceof AppGone) gone = true;
      verdict = { ok: false, why: `確かめの途中で落ちました: ${e.message}`, answer: '' };
    }
    if (!verdict.ok) failed += 1;
    if (shots) await page.screenshot({ path: join(shots, `${c.id.replace(/[^\w-]/g, '_')}${runs > 1 ? `-${run}` : ''}.png`) }).catch(() => undefined); // no-fake: ignore（絵は添え物。撮れなくても判定は上で出ている）
    results.push({ id: c.id, group: c.group, run, ...(modelFile ? { model: basename(modelFile) } : {}), ask: c.ask, ok: verdict.ok, why: verdict.why, answer: verdict.answer, seconds: Math.round((Date.now() - t0) / 1000) });
    console.log(`== ${verdict.ok ? 'PASS' : 'FAIL'} ${c.id}${nth}: ${verdict.why}（${results.at(-1).seconds} 秒）／ 答え: ${String(verdict.answer).replace(/\s+/g, ' ').slice(0, 160)}`);
  }
} catch (e) {
  console.log(`== FAIL 起動: ${e.message}`);
  failed += 1;
} finally {
  await browser?.close().catch(() => undefined); // no-fake: ignore（後片付け。閉じる前に落ちていても構わない）
  await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST' }).catch(() => undefined); // no-fake: ignore（後片付け。本体が先に終わっていれば届かない。下の stopAll で止める）
  stopAll();
}
if (runs > 1) for (const line of table(results, checks.map((c) => c.id), runs)) console.log(line);
// 組ごとの数と、そこから決まる段（docs/CODING.md。境の数は推測）
const counts = groupCounts(results, checks, runs);
console.log(`== 組 narrow（狭く切った 1 つの仕事）: ${counts.narrow.passed}/${counts.narrow.total}`);
console.log(`== 組 multi（何手も続く作業）: ${counts.multi.passed}/${counts.multi.total}`);
console.log(`== 段: ${CODING_TIER_LABEL[tierOf(counts.narrow, counts.multi)]}`);
console.log(summary(results, checks.length * runs));
if (out) writeFileSync(out, JSON.stringify(results, null, 2));
process.exit(failed > 0 ? 1 : 0);
