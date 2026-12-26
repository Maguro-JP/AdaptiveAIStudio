/**
 * docs/PHONE.md に載せる、スマホの画面の例（会話と頼み）を撮り直す。
 *
 *   node scripts/shot-phone.mjs [撮る先のフォルダ]
 *
 * **画面を変えたら撮り直す。**古い画像は、直したはずの所を古いまま見せる。
 * 撮るのは見本のプロジェクト（ここで作る）で、モデルは**この場で立てる偽物**。本物のモデルは要らないし、撮るたびに答えが変わることもない。
 * 本体を起こし、PC の画面で「スマホから使う」を入れ、スマホの見立て（iPhone 13）でパスフレーズを入れて繋ぎ、
 * 会話で 1 つ訊いて答えが出た所（phone-chat.png）と、「頼み」で 1 つ頼んで、終わった頼みを開いた所（phone-requests.png）を撮る。
 *
 * CI の確かめ（`scripts/check-phone.mjs`）も同じ画面を撮るが、CI のランナーには日本語のフォントが無く、字が全部四角になる。
 * 文書に載せる画像は、日本語のフォントの在る機械で、これで撮る。
 *
 * 走らせるには playwright-core と Chromium が要る（bundle には入れない）。
 */
import { chromium, devices } from 'playwright-core';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { findBrowser } from './find-browser.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'docs', 'images');
const port = Number(process.env.AAS_SHOT_PORT ?? 4194);
/** LAN の口を開く住所。自分の機械の中の住所にして、外からは届かないようにする（`check-phone.mjs` と同じ）。 */
const LAN_HOST = '127.0.0.2';

const CHAT_ASK = '1234 × 5678 は?';
const CHAT_ANSWER = '1234 × 5678 = 7006652';
const REQUEST_ASK = 'src/a.txt を書き換えて';
const REQUEST_ANSWER = 'src/a.txt を書き換えました。中身は 1 行です。';

/** 見本のプロジェクト。**実データを写さない。** */
const SAMPLE = {
  'src/a.txt': '前の 1 行\n',
  'test/a.test.mjs': "import { test } from 'node:test';\n"
    + "import assert from 'node:assert/strict';\n"
    + "import { readFileSync } from 'node:fs';\n\n"
    + "test('src/a.txt は 1 行', () => {\n"
    + "  assert.equal(readFileSync(new URL('../src/a.txt', import.meta.url), 'utf8').trimEnd().split('\\n').length, 1);\n"
    + '});\n',
  'README.md': '# sample-project\n\n画面の例を撮るための、小さな見本です。\n',
};

/**
 * 偽のモデル。訊かれた文で、答えを決める。頼みには、read_file と write_file を 1 回ずつ呼んでから、短く答えて終わる。
 * 何回目の問い合わせかでは決めない（本体は、題を付けるなどで、ほかの問い合わせも送る）。
 */
function fakeModel() {
  return createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"data":[{"id":"local-model"}]}');
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      /** @type {Array<{ role?: string, content?: unknown }>} */
      let messages = [];
      try {
        messages = JSON.parse(body).messages ?? [];
      } catch {
        // 形の違う問い合わせには、下で、会話の答えを返す
      }
      const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''));
      const asked = messages.filter((m) => m.role === 'user').map(textOf).join('\n');
      const ran = messages.filter((m) => m.role === 'tool').length;
      const say = (delta, finish) => res.write(`data: ${JSON.stringify({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`);
      const call = (id, name, args) => {
        say({ tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] });
        say({}, 'tool_calls');
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const request = asked.includes(REQUEST_ASK);
      if (request && ran === 0) call('c1', 'read_file', { path: 'src/a.txt' });
      else if (request && ran === 1) call('c2', 'write_file', { path: 'src/a.txt', content: '新しい 1 行\n' });
      else {
        say({ content: `${request ? REQUEST_ANSWER : CHAT_ANSWER}\nTASK_DONE\n` });
        say({}, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
}

const picked = findBrowser({ platform: process.platform, env: process.env, exists: existsSync });
if (!picked.ok) { console.error(picked.why); process.exit(2); }

// 場所は毎回同じにする（`scripts/shot.mjs` と同じ訳。撮った画像に道が写っても、撮り直すたびに字が変わらない）
const base = join(tmpdir(), 'aas-shot-phone');
const work = join(base, 'sample-project');
const home = join(base, 'home');
// 前の回の残りを消す（無ければ、何もしない。消せなければ、ここで止まる）
await rm(base, { recursive: true, force: true });
for (const [name, text] of Object.entries(SAMPLE)) {
  await mkdir(dirname(join(work, name)), { recursive: true });
  await writeFile(join(work, name), text);
}
await mkdir(home, { recursive: true });
await mkdir(out, { recursive: true });

const model = fakeModel();
await new Promise((r) => model.listen(0, '127.0.0.1', r));
await writeFile(join(home, 'aas.config.json'), JSON.stringify({
  providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, locality: 'local', models: ['local-model'] }],
  candidates: ['local:local-model'],
  runtime: { kind: 'ollama' },
  agent: { root: work, approval: 'auto', verify: { command: 'node --test' } },
  initiative: { enabled: false },
}, null, 2));

const ui = spawn(process.execPath, [join(root, 'src', 'cli', 'ui.ts')], {
  env: { ...process.env, AAS_HOME: home, AAS_CONFIG: join(home, 'aas.config.json'), AAS_UI_PORT: String(port), AAS_UI_NO_OPEN: '1', AAS_PHONE_ADDRESS: LAN_HOST },
  stdio: 'inherit',
});
const local = `http://127.0.0.1:${port}`;
const info = () => fetch(`${local}/api/info`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json(), () => ({}));

// ブラウザの起動も try の中で（起動に失敗すると、本体が口を握ったまま残る）
let browser;
let failed = '';
try {
  for (let i = 0; !(await info()).pid; i += 1) {
    if (i > 60) throw new Error('本体が 60 秒たっても立ち上がりませんでした');
    await new Promise((r) => setTimeout(r, 1000));
  }
  browser = await chromium.launch({ executablePath: picked.browser });
  // PC の画面で「スマホから使う」を入れて、LAN の URL とパスフレーズを読む
  const pc = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await pc.goto(`${local}/`, { waitUntil: 'domcontentloaded' });
  await pc.locator('#openSettings').waitFor({ state: 'visible', timeout: 30_000 });
  await pc.click('#openSettings');
  await pc.click('#settings .tabs-lite button[data-sec="phone"]');
  await pc.locator('#phoneOn').check();
  await pc.locator('#phoneBox').waitFor({ state: 'visible', timeout: 15_000 });
  const lanUrl = (await pc.locator('#phoneUrl').innerText()).split('\n')[0].trim();
  const passphrase = (await pc.locator('#phonePass').innerText()).trim();

  // スマホの見立て（大きさと、字の細かさは、見立ての既定のまま。時刻は日本時間で出す）
  const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const phone = await ctx.newPage();
  await phone.goto(`${new URL(lanUrl).origin}/`, { waitUntil: 'domcontentloaded' });
  await phone.locator('#pairView').waitFor({ state: 'visible', timeout: 15_000 });
  await phone.fill('#pass', passphrase);
  await phone.click('#pairGo');
  await phone.locator('#chatView').waitFor({ state: 'visible', timeout: 15_000 });
  // 日本語のフォントが無いと、字が全部四角になる（CI のランナーで撮った画像が、そうなっていた）。字の無い所と同じ絵になるなら、撮らない
  const boxes = await phone.evaluate(() => {
    const drawn = (letter) => {
      const canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 48;
      const pen = canvas.getContext('2d');
      pen.font = `32px ${getComputedStyle(document.body).fontFamily}`;
      pen.fillText(letter, 6, 36);
      return canvas.toDataURL();
    };
    return drawn('あ') === drawn('\uFFFE');
  });
  if (boxes) throw new Error('日本語のフォントが無く、字が四角になります。日本語のフォントの在る機械で撮ってください');

  // 会話: 訊いて、答えが出終わる（待機中に戻る）まで待つ。出ないまま撮ると、空の画面を載せることになる
  await phone.fill('#ask', CHAT_ASK);
  await phone.click('#sendGo');
  await phone.waitForFunction(() => document.querySelector('.msg.ai') && !document.querySelector('.msg.ai.working')
    && /待機中/.test(document.getElementById('state')?.textContent ?? ''), null, { timeout: 60_000 });
  if (!(await phone.locator('.msg.ai').allInnerTexts()).join('\n').includes(CHAT_ANSWER)) throw new Error('会話の答えが出ていない');
  await phone.waitForTimeout(500);
  await phone.screenshot({ path: join(out, 'phone-chat.png') });
  console.log(`撮りました: ${join(out, 'phone-chat.png')}`);

  // 頼み: 頼んで、終わるまで待ち、開いて、答えと変えたファイルが見える所を撮る
  await phone.click('#tabAsks');
  await phone.locator('#asks').waitFor({ state: 'visible', timeout: 15_000 });
  await phone.fill('#ask', REQUEST_ASK);
  await phone.click('#sendGo');
  await phone.locator('.ask').first().waitFor({ timeout: 30_000 });
  const id = await phone.locator('.ask').first().getAttribute('data-ask');
  await phone.locator(`.ask.done[data-ask="${id}"]`).waitFor({ timeout: 120_000 });
  if ((await phone.locator(`.ask[data-ask="${id}"] .head`).getAttribute('aria-expanded')) !== 'true') await phone.click(`.ask[data-ask="${id}"] .head`);
  await phone.locator(`.ask[data-ask="${id}"] .body .answer`).waitFor({ timeout: 15_000 });
  const shown = await phone.locator(`.ask[data-ask="${id}"] .body`).innerText();
  if (!shown.includes(REQUEST_ANSWER) || !shown.includes('src/a.txt')) throw new Error(`頼みの答えか、変えたファイルが出ていない: ${shown.replace(/\s+/g, ' ').slice(0, 200)}`);
  // 欄にフォーカスの枠が残らないように、欄の外へ移す
  await phone.evaluate(() => { const el = document.activeElement; if (el instanceof HTMLElement) el.blur(); });
  await phone.waitForTimeout(500);
  await phone.screenshot({ path: join(out, 'phone-requests.png') });
  console.log(`撮りました: ${join(out, 'phone-requests.png')}`);
} catch (e) {
  failed = String(e?.message ?? e);
} finally {
  await browser?.close();
  // 本体に終わりを伝える。届かなくても（もう終わっている・答えない）、下で止める
  await fetch(`${local}/api/quit`, { method: 'POST', signal: AbortSignal.timeout(5000) })
    .catch((e) => console.error(`本体に終わりを伝えられませんでした（このあと止めます）: ${e.message}`));
  // 本体が終わるのを待ってから、使った場所を消す（終わる前に消すと、本体が書いている途中のフォルダが残る）
  const gone = ui.exitCode !== null || ui.signalCode !== null ? Promise.resolve() : new Promise((r) => ui.once('exit', r));
  ui.kill();
  await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))]);
  model.close();
  await rm(base, { recursive: true, force: true }).catch((e) => console.error(`撮るのに使った場所を消せませんでした: ${base}（${e.message}）`));
}
if (failed) { console.error(`撮れませんでした: ${failed}`); process.exit(1); }
