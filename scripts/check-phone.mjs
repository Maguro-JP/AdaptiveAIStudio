/**
 * スマホから使う（docs/PHONE.md）の確かめ。入れた形（配る形）の本体を起こし、PC の画面の「設定 → スマホ」を押して LAN に開き、
 * スマホの形（Playwright の iPhone の見立て）で LAN の URL を開き、パスフレーズを入れて繋ぎ、頼みを送って答えを見る。
 *
 *   node scripts/check-phone.mjs --start "<起こす命令>" --port <口> [--lan <LAN の住所>] [--shots <dir>]
 *
 * --lan を渡さないと 127.0.0.2 に開く（CI や、LAN の無い機械でも回せるように。本体は AAS_PHONE_ADDRESS で受ける）。
 * 127.0.0.2 は自分の機械の中だが、LAN の口から来た要求は住所によらずトークンを求めるので、関所の確かめとして同じになる。
 * 確かめは足すだけ。一度載せた id（checks/phone.ids）は消さない・飛ばさない（test/phone-checks.test.ts が止める）。
 * 1 行ずつ「== PASS <id>: …」「== FAIL <id>: …」を出し、最後に「== 結果: n/m」。1 つでも落ちたら 1 で終わる。
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { findAppBrowser } from '../src/core/app-window.ts';
import { approvalsFit } from './phone-layout.mjs';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const start = opt('--start');
const port = Number(opt('--port') ?? 4177);
const lanHost = opt('--lan') ?? '127.0.0.2';
const shots = opt('--shots');
const work = resolve(opt('--work') ?? join(tmpdir(), `aas-phone-check-${Date.now()}`));
if (!start) {
  console.error('使い方: node scripts/check-phone.mjs --start "<起こす命令>" --port <口> [--lan <LAN の住所>] [--shots <dir>]');
  process.exit(2);
}
mkdirSync(work, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });

const ASK = '1234 × 5678 は?';
const ANSWER = '7006652';
// 頼み（docs/PHONE.md の「頼み」）で出す分。答えが決まっているものと、止める間が在る長いもの
const REQUEST_ASK = '4321 × 8765 は?';
const REQUEST_ANSWER = '37873565';
const LONG_ASK = '1 から 200 までの整数を、1 行に 1 つずつ、省かずに全部書いて';
const say = (s) => console.log(`[${new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })}] ${s}`);
const api = (p, init) => fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(30_000), ...init }).then((r) => r.json()).catch(() => ({}));

const app = spawn(start, {
  shell: true, stdio: 'inherit', detached: process.platform !== 'win32',
  env: { ...process.env, AAS_UI_PORT: String(port), AAS_UI_NO_OPEN: '1', AAS_PHONE_ADDRESS: lanHost },
});
function stopAll() {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(app.pid)], { stdio: 'ignore' });
    else process.kill(-app.pid, 'SIGTERM');
  } catch { /* 終わっている */ }
}

let pc;
let phone;
let lanUrl = '';
let passphrase = '';
async function shot(p, name) {
  if (shots) await p.screenshot({ path: join(shots, name) }).catch(() => undefined);
}

/* ---------- 確かめの一覧（足すだけ） ---------- */
const CHECKS = [
  {
    id: 'phone-toggle-shows-qr',
    what: 'PC の画面の「設定 → スマホ」で「スマホから使う」を入れると、LAN の URL・パスフレーズ・QR が出る',
    async run() {
      await pc.click('#openSettings');
      await pc.click('#settings .tabs-lite button[data-sec="phone"]');
      const before = await pc.locator('#phoneStatus').innerText();
      await pc.locator('#phoneOn').check();
      await pc.locator('#phoneBox').waitFor({ state: 'visible', timeout: 15_000 });
      lanUrl = (await pc.locator('#phoneUrl').innerText()).split('\n')[0].trim();
      passphrase = (await pc.locator('#phonePass').innerText()).trim();
      const qr = await pc.locator('#phoneQr').evaluate((img) => ({ w: img.naturalWidth, src: img.src.slice(0, 26) }));
      await shot(pc, 'phone-pc-settings.png');
      const ok = lanUrl.startsWith(`http://${lanHost}:`) && /^\w{4}-\w{4}-\w{4}-\w{4}$/.test(passphrase) && qr.w > 0 && qr.src.startsWith('data:image/svg+xml');
      return { ok, why: `入れる前「${before}」。URL ${lanUrl}、パスフレーズ ${passphrase.length} 字、QR ${qr.w}px` };
    },
  },
  {
    id: 'phone-refuse-without-token',
    what: 'LAN の口では、パスフレーズで繋ぐ前の API は 401 で断られ、頁を開くとパスフレーズの画面が出る',
    async run() {
      const origin = new URL(lanUrl).origin;
      const status = (await fetch(`${origin}/api/events/seq`)).status;
      const sendStatus = (await fetch(`${origin}/api/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"x"}' })).status;
      await phone.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
      await phone.locator('#pairView').waitFor({ state: 'visible', timeout: 15_000 });
      await shot(phone, 'phone-pair.png');
      const ok = status === 401 && sendStatus === 401 && /phone\.html$/.test(phone.url());
      return { ok, why: `トークンなしの /api/events/seq は ${status}、/api/send は ${sendStatus}。/ を開くと ${phone.url()}` };
    },
  },
  {
    id: 'phone-wrong-passphrase',
    what: '違うパスフレーズを入れると、繋がずに「パスフレーズが違います」と言う',
    async run() {
      await phone.fill('#pass', 'aaaa-bbbb-cccc-dddd');
      await phone.click('#pairGo');
      await phone.waitForFunction(() => /違います|受け付けません/.test(document.getElementById('pairNote')?.textContent ?? ''), null, { timeout: 15_000 });
      const note = await phone.locator('#pairNote').innerText();
      const still = await phone.locator('#pairView').isVisible();
      return { ok: /パスフレーズが違います/.test(note) && still, why: `出た: ${note}` };
    },
  },
  {
    id: 'phone-pair-and-answer',
    what: `正しいパスフレーズで繋ぎ、「${ASK}」を送ると、PC の本体の答え（${ANSWER} を含む）がスマホに出る`,
    async run() {
      await phone.fill('#pass', passphrase);
      await phone.click('#pairGo');
      await phone.locator('#chatView').waitFor({ state: 'visible', timeout: 15_000 });
      const tap = await phone.locator('#sendGo').boundingBox();
      await phone.fill('#ask', ASK);
      await phone.click('#sendGo');
      await phone.locator('.msg.me').first().waitFor({ timeout: 10_000 });
      // 答えが出終わる（待機中に戻る）まで待つ。モデルの読み込みを含めて 10 分まで
      await phone.waitForFunction(() => document.querySelector('.msg.ai') && !document.querySelector('.msg.ai.working') && /待機中/.test(document.getElementById('state')?.textContent ?? ''), null, { timeout: 600_000 });
      const answer = (await phone.locator('.msg.ai').allInnerTexts()).join('\n');
      await shot(phone, 'phone-chat.png');
      const ok = answer.replace(/[,，\s]/g, '').includes(ANSWER) && (tap?.height ?? 0) >= 48;
      return { ok, why: `答え: ${answer.replace(/\s+/g, ' ').slice(0, 160)}（送るの高さ ${Math.round(tap?.height ?? 0)}px）` };
    },
  },
  {
    id: 'phone-request-ask-and-reopen',
    what: `「頼み」で「${REQUEST_ASK}」を頼み、頁を開き直しても一覧に残り、「終わった」になって、開くと答え（${REQUEST_ANSWER} を含む）が見える。PC の会話にも残る`,
    async run() {
      await phone.click('#tabAsks');
      await phone.locator('#asks').waitFor({ state: 'visible', timeout: 15_000 });
      const label = (await phone.locator('#sendGo').innerText()).trim();
      await phone.fill('#ask', REQUEST_ASK);
      await phone.click('#sendGo');
      await phone.locator('.ask').first().waitFor({ timeout: 30_000 });
      const id = await phone.locator('.ask').first().getAttribute('data-ask');
      // 頼んですぐ頁を開き直す（スマホを閉じて開いたのと同じ。出来事の流れは切れる）
      await phone.reload({ waitUntil: 'domcontentloaded' });
      await phone.locator(`.ask[data-ask="${id}"]`).waitFor({ timeout: 30_000 });
      const side = await phone.locator('#tabAsks').getAttribute('aria-selected');
      // 終わるまで待つ。モデルの読み込みを含めて 10 分まで
      await phone.locator(`.ask.done[data-ask="${id}"], .ask.stopped[data-ask="${id}"]`).waitFor({ timeout: 600_000 });
      const state = await phone.locator(`.ask[data-ask="${id}"]`).getAttribute('data-state');
      if ((await phone.locator(`.ask[data-ask="${id}"] .head`).getAttribute('aria-expanded')) !== 'true') await phone.click(`.ask[data-ask="${id}"] .head`);
      await phone.locator(`.ask[data-ask="${id}"] .body .answer`).waitFor({ timeout: 15_000 });
      const answer = await phone.locator(`.ask[data-ask="${id}"] .body .answer`).innerText();
      await shot(phone, 'phone-requests.png');
      // PC の画面の口から: 同じ頼みが記録に在り、その会話に答えが残っている
      const kept = ((await api('/api/requests')).requests ?? []).find((r) => r.id === id);
      const said = ((await api(`/api/conversations/messages?id=${kept?.conversationId}`)).messages ?? []).filter((m) => m.role === 'assistant').map((m) => m.content).join('\n');
      const plain = (t) => String(t).replace(/[,，\s]/g, '');
      const ok = label === '頼む' && side === 'true' && state === 'done' && plain(answer).includes(REQUEST_ANSWER) && plain(said).includes(REQUEST_ANSWER);
      return { ok, why: `押す物「${label}」。開き直した後も頼みの側（${side}）で、状態 ${state}。答え: ${answer.replace(/\s+/g, ' ').slice(0, 120)}。PC の会話に答え: ${plain(said).includes(REQUEST_ANSWER) ? '在る' : '無い'}` };
    },
  },
  {
    id: 'phone-request-stop-and-retry',
    what: '長い頼みを出して「止める」を押すと、その頼みが「止まった」になり、「やり直す」で同じ文の新しい頼みが一覧の頭に出る',
    async run() {
      await phone.fill('#ask', LONG_ASK);
      await phone.click('#sendGo');
      await phone.locator('.ask [data-act="stop"]').first().waitFor({ timeout: 30_000 });
      const id = await phone.locator('.ask').first().getAttribute('data-ask');
      const tap = await phone.locator(`.ask[data-ask="${id}"] [data-act="stop"]`).boundingBox();
      await phone.click(`.ask[data-ask="${id}"] [data-act="stop"]`);
      // 止まる（か、止める前に終わっていた）まで待つ。モデルの読み込みの途中なら、読み終えて走り出した所で止まる
      await phone.locator(`.ask.stopped[data-ask="${id}"], .ask.done[data-ask="${id}"]`).waitFor({ timeout: 600_000 });
      const state = await phone.locator(`.ask[data-ask="${id}"]`).getAttribute('data-state');
      const why = await phone.locator(`.ask[data-ask="${id}"] .sub`).innerText();
      await shot(phone, 'phone-request-stopped.png');
      const before = await phone.locator('.ask').count();
      await phone.click(`.ask[data-ask="${id}"] [data-act="retry"]`);
      await phone.waitForFunction((n) => document.querySelectorAll('.ask').length > n, before, { timeout: 30_000 });
      const again = await phone.locator('.ask').first().getAttribute('data-ask');
      const sameText = (await phone.locator('.ask').first().locator('.what').innerText()).trim() === LONG_ASK;
      // やり直した分も止めて、手を空ける（後ろの確かめを待たせない）
      const stopAgain = phone.locator(`.ask[data-ask="${again}"] [data-act="stop"]`);
      if (await stopAgain.count()) {
        try {
          await stopAgain.click({ timeout: 5000 });
        } catch (e) {
          say(`やり直した頼みは、止めるを押す前に終わっていました（${e.message.split('\n')[0]}）`);
        }
      }
      await phone.waitForFunction(() => !document.querySelector('.ask.working, .ask.waiting'), null, { timeout: 600_000 });
      const kept = await phone.locator(`.ask[data-ask="${id}"]`).getAttribute('data-state');
      const ok = state === 'stopped' && /止める/.test(why) && again !== id && sameText && kept === 'stopped' && (tap?.height ?? 0) >= 48;
      return { ok, why: `止めた頼みは ${state}（${why}）。やり直すと新しい頼み（${again !== id ? '別の名前' : '同じ名前'}、文は${sameText ? '同じ' : '違う'}）。元の頼みは ${kept} のまま（止めるの高さ ${Math.round(tap?.height ?? 0)}px）` };
    },
  },
  {
    id: 'phone-request-reopen-keeps-place',
    what: '頼みの側で書きかけを残して頁を開き直すと、書きかけが欄に残り、最後に開いていた頼みが開いたまま出る（スマホを閉じて開いたのと同じ）',
    async run() {
      const openId = () => phone.evaluate(() => document.querySelector('.ask .head[aria-expanded="true"]')?.closest('.ask')?.getAttribute('data-ask') ?? null);
      if (!(await openId())) await phone.click('.ask .head');
      const id = await openId();
      const draft = '書きかけの頼み（まだ送っていない）';
      await phone.fill('#ask', draft);
      await phone.reload({ waitUntil: 'domcontentloaded' });
      await phone.locator(`.ask[data-ask="${id}"]`).waitFor({ timeout: 30_000 });
      const expanded = await phone.locator(`.ask[data-ask="${id}"] .head`).getAttribute('aria-expanded');
      const kept = await phone.inputValue('#ask');
      // 後ろの確かめに書きかけを残さない
      await phone.fill('#ask', '');
      const ok = id !== null && expanded === 'true' && kept === draft;
      return { ok, why: `開き直した後、開いていた頼み（${id}）は ${expanded === 'true' ? '開いたまま' : '閉じていた'}。欄: 「${kept}」` };
    },
  },
  {
    id: 'phone-approval-fits-small',
    what: '縦も横も小さい画面でも、承認が出ている間、頁が縦にはみ出さず、命令の文は 2 行以上、許可と拒否は見えている',
    run: () => approvalsFit(phone),
  },
  {
    id: 'phone-manifest-installable',
    what: 'ホーム画面に置ける形（manifest に名前・start_url・192 と 512 の絵柄。絵柄が読める）',
    async run() {
      const origin = new URL(lanUrl).origin;
      const link = await phone.locator('link[rel="manifest"]').getAttribute('href');
      const m = await (await fetch(`${origin}${link}`)).json();
      const sizes = (m.icons ?? []).map((i) => i.sizes);
      const icons = await Promise.all((m.icons ?? []).map(async (i) => (await fetch(`${origin}${i.src}`)).status));
      const ok = m.name === 'AdaptiveAIStudio' && m.start_url === '/phone.html' && m.display === 'standalone'
        && sizes.includes('192x192') && sizes.includes('512x512') && icons.every((s) => s === 200);
      return { ok, why: `manifest ${link}: ${m.name} / ${m.start_url} / ${m.display} / ${sizes.join(',')}（絵柄 ${icons.join(',')}）` };
    },
  },
  {
    id: 'phone-toggle-off-closes',
    what: '「スマホから使う」を切ると LAN の口が閉じ、スマホから届かなくなる',
    async run() {
      await pc.locator('#phoneOn').uncheck();
      await pc.waitForFunction(() => /入れていません/.test(document.getElementById('phoneStatus')?.textContent ?? ''), null, { timeout: 15_000 });
      const reach = await fetch(`${new URL(lanUrl).origin}/phone.html`, { signal: AbortSignal.timeout(5000) }).then((r) => `届いた（${r.status}）`, () => '届かない');
      const local = (await fetch(`http://127.0.0.1:${port}/api/events/seq`)).status;
      return { ok: reach === '届かない' && local === 200, why: `LAN の口: ${reach}。PC の画面の口: ${local}` };
    },
  },
];

const results = [];
let browser;
let failed = 0;
try {
  say(`起こします: ${start}`);
  for (let i = 0; ; i += 1) {
    if ((await api('/api/info')).pid) break;
    if (i > 120) throw new Error('本体が 120 秒たっても立ち上がりませんでした');
    await new Promise((r) => setTimeout(r, 1000));
  }
  await api('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workRoot: work }) });
  const { chromium, devices } = await import('playwright-core');
  const exe = process.env.AAS_CHECK_BROWSER || findAppBrowser(process.platform, process.env, existsSync);
  browser = await chromium.launch(exe ? { executablePath: exe } : {});
  pc = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  pc.on('pageerror', (e) => say(`PC の画面の中で落ちました: ${e.message}（${(e.stack ?? '').split('\n').slice(1, 3).join(' ').trim()}）`));
  await pc.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await pc.locator('#openSettings').waitFor({ state: 'visible', timeout: 30_000 });
  // スマホの見立て（deviceScaleFactor は見立ての既定のまま）
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  phone = await ctx.newPage();
  phone.on('pageerror', (e) => say(`スマホの画面の中で落ちました: ${e.message}`));
  await phone.goto('about:blank');
  say(`PC の画面を開きました。LAN の住所: ${lanHost}`);
  for (const c of CHECKS) {
    const t0 = Date.now();
    let verdict;
    try { verdict = await c.run(); } catch (e) { verdict = { ok: false, why: `確かめの途中で落ちました: ${e.message.split('\n')[0]}` }; }
    if (!verdict.ok) { failed += 1; await shot(phone, `fail-${c.id}.png`); }
    results.push({ id: c.id, ok: verdict.ok });
    console.log(`== ${verdict.ok ? 'PASS' : 'FAIL'} ${c.id}: ${verdict.why}（${Math.round((Date.now() - t0) / 1000)} 秒）`);
  }
} catch (e) {
  console.log(`== FAIL 起動: ${e.message}`);
  failed += 1;
} finally {
  await browser?.close().catch(() => undefined);
  await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST' }).catch(() => undefined);
  stopAll();
}
console.log(`== 結果: ${results.filter((r) => r.ok).length}/${CHECKS.length}`);
process.exit(failed > 0 ? 1 : 0);
