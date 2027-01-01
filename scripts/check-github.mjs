/**
 * GitHub 連携（docs/GITHUB.md）の確かめ。入れた形（配る形）の本体を起こし、画面の設定の MCP の頁でトークンを入れて繋ぎ、
 * 会話から、リポジトリの一覧・issue を読む・PR を作る、を頼んで、偽の GitHub に届いたものと、画面に出たものを見る。
 *
 *   node scripts/check-github.mjs --start "<起こす命令>" --port <口> [--work <dir>] [--shots <dir>]
 *
 * 本物の GitHub とトークンは使わない。相手は 2 つとも、この確かめが手元（127.0.0.1）に立てる偽物。
 *   ・偽の GitHub（scripts/fake-github.mjs）: GitHub の遠くの MCP サーバーの見立て。本体は AAS_GITHUB_MCP_URL で受ける。
 *     意地悪な相手にしてある（断る本文と issue の本文に、受け取ったトークンをそのまま書いて返す）
 *   ・偽のモデル（この中）: 頼みの文に決まった語があれば、決まった GitHub のツールを呼び、返りをそのまま答えにする。
 *     モデルが自分でツールを選べるかは、ここでは見ていない（見るのは、頼みが本体を通って相手に届き、返りが会話に出るまで）
 * 手元で動かす道（同梱のサーバー）は、起こしてツールの一覧が出るところまでを見る。その先は本物の api.github.com に出るので、呼ばない。
 *
 * 設定は作業用のファイル（AAS_CONFIG）、記録は作業用のフォルダ（AAS_STATE_DIR）に向ける。トークンの保存先（.env）は
 * 起こし方が決めるので、始める前に写しを取って、終わったら戻す。そこに本物の GITHUB_TOKEN が入っていたら、上書きせずに止まる。
 * 確かめは足すだけ。一度載せた id（checks/github.ids）は消さない・飛ばさない（test/github-checks.test.ts が止める）。
 * 1 行ずつ「== PASS <id>: …」「== FAIL <id>: …」を出し、最後に「== 結果: n/m」。1 つでも落ちたら 1 で終わる。
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { findAppBrowser } from '../src/core/app-window.ts';
import { startFakeGithub } from './fake-github.mjs';
import { GITHUB_TOOLS } from '../src/mcp/tool-sets.ts';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const start = opt('--start');
const port = Number(opt('--port') ?? 4180);
const shots = opt('--shots');
const work = resolve(opt('--work') ?? join(tmpdir(), `aas-github-check-${Date.now()}`));
if (!start) {
  console.error('使い方: node scripts/check-github.mjs --start "<起こす命令>" --port <口> [--work <dir>] [--shots <dir>]');
  process.exit(2);
}
const workRoot = join(work, 'workspace');
const stateWanted = join(work, 'state');
const homeWanted = join(work, 'home');
const configFile = join(work, 'aas.config.json');
for (const d of [workRoot, stateWanted, homeWanted]) mkdirSync(d, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });

// 偽のトークン（この確かめだけの値。どこにも通らない）。本物の形には似せない（本体が形ではなく値で伏せることを見るため）
const GOOD = 'aas-check-good-7f3a9c1e5b2d48600001';
const BAD = 'aas-check-wrong-2c4e6a8b0d1f35790002';

const ASK_REPOS = 'GitHub の私のリポジトリを一覧して';
const ASK_ISSUE = 'issue 7 の中身は？';
const ASK_PR = '挨拶を日本語にした分で PR を作って';
const ASK_PR_AGAIN = 'もう一度、同じ PR を作って';
const ASK_AFTER_OFF = '外したあとで、GitHub の私のリポジトリを一覧して';
const PR_ARGS = { owner: 'octo-check', repo: 'hello', title: '挨拶を日本語にする', head: 'fix/greeting-ja', base: 'main', body: 'issue 7 の対応です。' };
/** 偽のモデルの決まり。頼みにこの語があれば、このツールを呼ぶ（下に在るものが先）。 */
const RULES = [
  { phrase: 'リポジトリを一覧', name: 'github__search_repositories', args: { query: 'user:octo-check' } },
  { phrase: 'issue 7', name: 'github__get_issue', args: { owner: 'octo-check', repo: 'hello', issue_number: 7 } },
  { phrase: 'PR を作って', name: 'github__create_pull_request', args: PR_ARGS },
];

const say = (s) => console.log(`[${new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })}] ${s}`);
/** 本体の口に届かなかった最後の理由（立ち上がらなかったときに、理由ごと言うため）。 */
let lastUnreached = '';
const call = async (p, init) => {
  let r;
  try {
    r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(30_000), ...init });
  } catch (e) {
    lastUnreached = `${e.message}${e.cause?.message ? `（${e.cause.message}）` : ''}`;
    return { status: 0, body: {} };
  }
  let body = {};
  try { body = await r.json(); } catch { /* JSON でない返事は、空として扱う（status で見る） */ }
  return { status: r.status, body };
};
const api = async (p, init) => (await call(p, init)).body;

/* ---------- 偽のモデル（OpenAI 互換の口） ---------- */
/** モデルへ渡った本文（届いた順）。会話にトークンが出ていないかを、ここで見る。 */
const modelBodies = [];
/** 頼み 1 つごとに、モデルへ配られたツールの名前（最後に配られた分）。 */
let lastOffered = [];
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n') : '');
const fakeModel = createServer((req, res) => {
  if (req.method === 'GET') {
    if (req.url?.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'check-model' }] })); return; }
    res.writeHead(404); res.end(); return;
  }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    modelBodies.push(raw);
    let body;
    try { body = JSON.parse(raw); } catch { body = {}; }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const offered = (body.tools ?? []).map((t) => t?.function?.name).filter(Boolean);
    // 頼みの文（決まりの語を含む、いちばん後ろの user の発言）と、その決まり
    let askAt = -1;
    let rule;
    messages.forEach((m, i) => {
      if (m.role !== 'user') return;
      const hit = [...RULES].reverse().find((r) => textOf(m.content).includes(r.phrase));
      if (hit) { askAt = i; rule = hit; }
    });
    const toolAfter = askAt >= 0 ? messages.slice(askAt + 1).filter((m) => m.role === 'tool').pop() : undefined;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish) => res.write(`data: ${JSON.stringify({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`);
    const answer = (text) => { send({ content: text }); send({}, 'stop'); };
    if (offered.length === 0 || !rule) {
      // ツールの無い問い（本体の中の判じ・題付け）と、決まりに無い頼み
      answer('NONE');
    } else {
      lastOffered = offered;
      if (toolAfter) answer(`偽のモデルが受け取った返り:\n${textOf(toolAfter.content).slice(0, 1500)}\nTASK_DONE\n`);
      else if (!offered.includes(rule.name)) answer(`偽のモデル: ツール ${rule.name} は配られていません。\nTASK_DONE\n`);
      else {
        send({ tool_calls: [{ index: 0, id: `call_${modelBodies.length}`, function: { name: rule.name, arguments: JSON.stringify(rule.args) } }] });
        send({}, 'tool_calls');
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
await new Promise((r) => fakeModel.listen(0, '127.0.0.1', r));
const modelUrl = `http://127.0.0.1:${fakeModel.address().port}/v1`;

const github = await startFakeGithub({ token: GOOD, leaky: true });
/** 偽の相手のツールのうち、本体がモデルに渡す分（よく使う組）と、渡さない分。偽の相手は、渡さないツールを 1 つ持っている。 */
const OFFERED = github.tools.filter((name) => GITHUB_TOOLS.includes(name));
const HELD = github.tools.filter((name) => !GITHUB_TOOLS.includes(name));

writeFileSync(configFile, `${JSON.stringify({
  providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: modelUrl, locality: 'local', models: ['check-model'] }],
  candidates: ['local:check-model'],
  runtime: { kind: 'none' },
}, null, 2)}\n`);

/* ---------- 本体 ---------- */
let appLog = '';
const env = {
  ...process.env,
  AAS_UI_PORT: String(port), AAS_UI_NO_OPEN: '1', AAS_KNOWLEDGE_FETCH: '0',
  AAS_CONFIG: configFile, AAS_STATE_DIR: stateWanted, AAS_HOME: homeWanted,
  AAS_GITHUB_MCP_URL: github.url,
};
// 外の環境にトークンが立っていると、「トークンなし」を確かめられない（値は出さない）
delete env.GITHUB_TOKEN;
delete env.GITHUB_PERSONAL_ACCESS_TOKEN;
const app = spawn(start, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env });
for (const stream of [app.stdout, app.stderr]) {
  stream.on('data', (c) => { const s = c.toString('utf8'); appLog += s; process.stdout.write(s); });
}
function stopAll() {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(app.pid)], { stdio: 'ignore' });
    else process.kill(-app.pid, 'SIGTERM');
  } catch { /* 終わっている */ }
}

let page;
let envPath = '';
let envBefore; // 始める前の .env の中身（無ければ undefined）
let envSaved = false;
let stateDir = '';
let home = '';
let configWhileConnected = '';
/** 正しいトークンで繋いだときに、押した答えに出た文（絞って渡していることを言っているかを、あとで見る）。 */
let connectedAnswer = '';
async function shot(name) {
  // 写しは確かめの判定に使わないので、撮れなくても続ける。撮れなかったことと理由は残す（無いまま黙らない）
  if (shots) await page.screenshot({ path: join(shots, name) }).catch((e) => console.log(`  （画面の写し ${name} を撮れませんでした: ${String(e?.message ?? e).split('\n')[0]}）`));
}

const card = (name) => page.locator('.mcp-card').filter({ has: page.locator('.mcp-name', { hasText: new RegExp(`^${name.replace(/[()（）]/g, '\\$&')}$`) }) });
const note = async () => (await page.locator('#ghNote').innerText()).trim();
/** 押した答え（#ghNote）が「…確かめています…」から変わるまで待つ。 */
async function pressAndWait(button) {
  await button.click();
  await page.waitForFunction(() => {
    const t = document.getElementById('ghNote')?.textContent ?? '';
    return t !== '' && !/確かめています…$/.test(t);
  }, null, { timeout: 60_000 });
  return note();
}
async function openMcp() {
  if (!(await page.locator('#settings').evaluate((d) => d.open))) await page.click('#openSettings');
  await page.click('#settings .tabs-lite button[data-sec="mcp"]');
  await page.locator('.mcp-card').first().waitFor({ state: 'visible', timeout: 15_000 });
}
async function closeSettings() {
  if (await page.locator('#settings').evaluate((d) => d.open)) await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('settings')?.open, null, { timeout: 10_000 });
}
/** その札の中の、押した答え（.mcp-answer）の文と、画面の中に見えているか（ほかのものの下に隠れていないか）。 */
async function answerInCard(name) {
  return card(name).locator('.mcp-answer').first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + Math.min(8, r.height / 2));
    return { text: (el.textContent ?? '').trim(), seen: r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && (top === el || el.contains(top)) };
  });
}
const rows = async () => (await page.locator('#mcpRows .row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());

/**
 * 頼みを送り、確かめの帯（承認）を押して、本体の手が空くまで待つ。
 * 出た帯の見出しと、送る前から増えた会話の文を返す。`press` は帯で押すボタン（許可・拒否）。
 */
async function ask(text, press = '許可') {
  await closeSettings();
  const chat = page.locator('.chat').first();
  const before = await chat.innerText();
  await page.locator('.chat textarea').first().fill(text);
  await page.getByText('送る', { exact: true }).click();
  const heads = [];
  const until = Date.now() + 120_000;
  let started = false;
  while (Date.now() < until) {
    for (const box of await page.locator('.ask').all()) {
      // 帯は押すと消える。一覧を取ってから触るまでの間に消えたものは、次の周で取り直す（消えたことは失敗ではない）
      if (!(await box.isVisible().catch(() => false))) continue; // no-fake: ignore（消えた帯は見えないものとして飛ばす）
      const btn = box.getByRole('button', { name: press, exact: true }).first();
      if (!(await btn.isVisible().catch(() => false))) continue; // no-fake: ignore（消えた帯は見えないものとして飛ばす）
      heads.push((await box.locator('.ask-head').first().innerText().catch(() => '')).trim());
      await btn.click().catch(() => undefined); // no-fake: ignore（押す前に消えた帯は次の周で取り直す。押せたかは /api/approvals で見る）
    }
    const s = await api('/api/approvals');
    if (s.busy === true || s.planning) started = true;
    // 送った文が会話に出て、本体の手が空いたら終わり（送った直後は、まだ動き出していないことがある）
    const now = await chat.innerText();
    if ((started || now.includes(text)) && s.busy === false && !s.planning && (s.approvals ?? []).length === 0 && now !== before) {
      await page.waitForTimeout(500);
      if ((await api('/api/approvals')).busy === false) break;
    }
    await page.waitForTimeout(400);
  }
  const after = await chat.innerText();
  return { heads, said: after.startsWith(before) ? after.slice(before.length) : after };
}

/** そのフォルダの下のファイルで、どちらかのトークンを含むもの（`.env` は除く。大きいファイルは読まない）。 */
function filesWithToken(dir, found = []) {
  if (!dir || !existsSync(dir)) return found;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, e.name);
    if (e.isDirectory()) { filesWithToken(at, found); continue; }
    if (resolve(at) === resolve(envPath) || resolve(at) === resolve(`${envPath}.check-backup`)) continue;
    if (statSync(at).size > 20 * 1024 * 1024) continue;
    const text = readFileSync(at, 'latin1');
    if (text.includes(GOOD) || text.includes(BAD)) found.push(at);
  }
  return found;
}

/* ---------- 確かめの一覧（足すだけ） ---------- */
const CHECKS = [
  {
    id: 'github-card-explains-token',
    what: '設定の MCP の頁の GitHub の札に、トークンを作る頁（押して開ける）と、作り方・要る権限が書いてある',
    async run() {
      await openMcp();
      const c = card('GitHub');
      const link = c.locator('.mcp-where a').first();
      const href = await link.getAttribute('href');
      const target = await link.getAttribute('target');
      const label = (await link.innerText()).trim();
      const hint = (await c.locator('.mcp-hint').first().innerText()).trim();
      await shot('github-1-card.png');
      const words = ['Personal access tokens', 'Fine-grained tokens', 'Contents', 'Issues', 'Pull requests', 'Read and write', 'repo'];
      const lacking = words.filter((w) => !hint.includes(w));
      const ok = href === 'https://github.com/settings/tokens' && target === '_blank' && label.includes('github.com') && lacking.length === 0
        && (await c.locator('input[type="password"]').count()) === 1;
      return { ok, why: `作る頁「${label}」${href}（${target}）。説明 ${hint.length} 字${lacking.length ? `、無い語: ${lacking.join('・')}` : ''}` };
    },
  },
  {
    id: 'github-connect-without-token',
    what: 'トークンなしで「繋ぐ」を押すと、まだ使えない理由と次の手が出る。「使えます」とは言わず、相手には何も届かない',
    async run() {
      const before = github.requests.length;
      const got = await pressAndWait(card('GitHub').getByRole('button', { name: '繋ぐ', exact: true }));
      const tags = (await card('GitHub').locator('.tag').allInnerTexts()).join(' / ');
      const ok = /まだ使えません/.test(got) && /トークン/.test(got) && /もう一度「繋ぐ」/.test(got) && !/使えます/.test(got)
        && github.requests.length === before && tags.includes('トークンがまだ') && !tags.includes('繋いであります');
      return { ok, why: `出た: ${got.split('\n')[0]}（札のタグ: ${tags}。相手に届いた要求 ${github.requests.length - before} 件）` };
    },
  },
  {
    id: 'github-connect-wrong-token',
    what: '違うトークンで繋ぐと、つながらなかった理由（401）と次の手が出る。相手がトークンを書いて返しても、画面に値は出ない',
    async run() {
      const c = card('GitHub');
      await c.locator('input[type="password"]').fill(BAD);
      const got = await pressAndWait(c.getByRole('button', { name: /^繋(ぐ|ぎ直す)$/ }));
      await shot('github-2-wrong.png');
      const reached = github.requests.some((r) => r.auth === `Bearer ${BAD}`);
      const seen = await page.locator('body').innerText();
      const left = await card('GitHub').locator('input[type="password"]').inputValue();
      const inCard = await answerInCard('GitHub');
      const ok = /つながりませんでした: 401/.test(got) && /トークンが違うか、期限が切れています/.test(got) && reached
        && !seen.includes(BAD) && left === '' && /つながりませんでした: 401/.test(inCard.text) && inCard.seen;
      return { ok, why: `出た: ${got.split('\n').slice(0, 2).join(' ／ ')}（相手に届いた: ${reached}、欄に残った字 ${left.length}）` };
    },
  },
  {
    id: 'github-connect-shows-connected',
    what: '正しいトークンで繋ぐと、押した答えに「つながりました（ツール n 件）」が出て、相手には Bearer で届く。札は「繋いであります」になる',
    async run() {
      const c = card('GitHub');
      await c.locator('input[type="password"]').fill(GOOD);
      const got = await pressAndWait(c.getByRole('button', { name: /^繋(ぐ|ぎ直す)$/ }));
      await shot('github-3-connected.png');
      const reached = github.requests.some((r) => r.auth === `Bearer ${GOOD}` && r.rpc === 'tools/list');
      const tags = (await card('GitHub').locator('.tag').allInnerTexts()).join(' / ');
      const color = await page.locator('#ghNote').getAttribute('class');
      // 繋いである間の設定を写しておく（最後に、名前だけが書いてあって値が無いことを見る。外したあとは項目ごと消える）
      configWhileConnected = readFileSync(configFile, 'utf8');
      connectedAnswer = got;
      // 答えは、押した札の中にも出て、動かさずに見えている（札の並びの下にだけ出ると、押しても何も起きないように見える）
      const inCard = await answerInCard('GitHub');
      const ok = got.includes(`GitHub につながりました（ツール ${OFFERED.length} 件）`) && reached && tags.includes('繋いであります') && /good/.test(color ?? '')
        && inCard.text.includes('GitHub につながりました') && inCard.seen;
      return { ok, why: `出た: ${got.split('\n')[0]}（札のタグ: ${tags}。札の中の答えが見えている: ${inCard.seen}）` };
    },
  },
  {
    id: 'github-list-repos',
    what: `「${ASK_REPOS}」と頼むと、確かめの帯が出て、許可すると偽の GitHub のリポジトリの名前が会話に出る`,
    async run() {
      const before = github.calls.length;
      const got = await ask(ASK_REPOS);
      await shot('github-4-repos.png');
      const made = github.calls.slice(before);
      const names = github.repos.map((r) => r.full_name);
      const ok = got.heads.some((h) => h.includes('github / search_repositories')) && made.length === 1 && made[0].name === 'search_repositories'
        && names.every((n) => got.said.includes(n));
      return { ok, why: `帯: ${got.heads.join(' | ').slice(0, 120) || '出なかった'}。相手に届いた呼び出し: ${made.map((m) => m.name).join(',') || '無し'}。会話に出た名前: ${names.filter((n) => got.said.includes(n)).join(', ') || '無し'}` };
    },
  },
  {
    id: 'github-read-issue',
    what: `問いの形（「${ASK_ISSUE}」）でも、GitHub を繋いであればツールが配られ、issue の題と本文が会話に出る。相手が本文に書き足したトークンは出ない`,
    async run() {
      const before = github.calls.length;
      const got = await ask(ASK_ISSUE);
      await shot('github-5-issue.png');
      const made = github.calls.slice(before);
      const ok = made.length === 1 && made[0].name === 'get_issue' && made[0].args.issue_number === 7
        && got.said.includes(github.issue.title) && got.said.includes('日本語にしてください') && !got.said.includes(GOOD);
      return { ok, why: `相手に届いた呼び出し: ${made.map((m) => `${m.name} ${JSON.stringify(m.args)}`).join(',') || '無し'}。題が出た: ${got.said.includes(github.issue.title)}、トークンが出た: ${got.said.includes(GOOD)}` };
    },
  },
  {
    id: 'github-offers-common-tools-only',
    what: '相手が持つツールのうち、モデルに渡すのは、よく使う組だけ。渡していない数は、押した答えと、設定の頁の繋がり具合に出る',
    async run() {
      // 直前の頼み（issue を読む）で、モデルに配られたツール
      const toModel = lastOffered.filter((n) => n.startsWith('github__')).map((n) => n.slice('github__'.length));
      const leaked = toModel.filter((n) => HELD.includes(n));
      const missing = OFFERED.filter((n) => !toModel.includes(n));
      const live = (await api('/api/mcp')).servers?.find((s) => s.name === 'github');
      await openMcp();
      const row = (await rows()).find((r) => r.startsWith('github ')) ?? '';
      await shot('github-5b-narrowed.png');
      await closeSettings();
      const said = connectedAnswer.includes(`AI に渡すツールは、よく使う ${OFFERED.length} 件に絞っています（ほか ${HELD.length} 件）`)
        && connectedAnswer.includes('["*"]');
      const ok = HELD.length > 0 && leaked.length === 0 && missing.length === 0 && live?.tools === OFFERED.length && live?.withheld === HELD.length
        && said && row.includes(`ツール ${OFFERED.length} 件。ほか ${HELD.length} 件は渡していません`);
      return { ok, why: `モデルに渡った: ${toModel.join(',') || '無し'}（渡してはいけないのに渡った: ${leaked.join(',') || '無し'}、渡っていない: ${missing.join(',') || '無し'}）。押した答えが言った: ${said}。繋がり具合: ${row || '行が無い'}` };
    },
  },
  {
    id: 'github-create-pr-request',
    what: `「${ASK_PR}」と頼むと、確かめの帯に PR の題が出て、許可すると、偽の GitHub に owner・repo・title・head・base・body がそのまま届く`,
    async run() {
      const before = github.pulls.length;
      const got = await ask(ASK_PR);
      await shot('github-6-pr.png');
      const made = github.pulls.slice(before);
      const call1 = github.calls.filter((c) => c.name === 'create_pull_request').pop();
      const head = got.heads.find((h) => h.includes('github / create_pull_request')) ?? '';
      const sameArgs = JSON.stringify(call1?.args) === JSON.stringify(PR_ARGS);
      const ok = head.includes(PR_ARGS.title) && made.length === 1 && sameArgs && got.said.includes('/pull/12');
      return { ok, why: `帯: ${head.slice(0, 110) || '出なかった'}。作られた PR ${made.length} 件（引数がそのまま: ${sameArgs}）。会話に PR の住所: ${got.said.includes('/pull/12')}` };
    },
  },
  {
    id: 'github-deny-stops-request',
    what: `「${ASK_PR_AGAIN}」と頼み、確かめの帯で「拒否」を押すと、偽の GitHub には届かず、PR は増えない`,
    async run() {
      const pulls = github.pulls.length;
      const calls = github.calls.length;
      const got = await ask(ASK_PR_AGAIN, '拒否');
      const ok = got.heads.some((h) => h.includes('github / create_pull_request')) && github.pulls.length === pulls && github.calls.length === calls
        && /許可されませんでした/.test(got.said);
      return { ok, why: `帯で拒否 ${got.heads.length} 回。PR ${github.pulls.length - pulls} 件・呼び出し ${github.calls.length - calls} 件が届いた。会話: ${got.said.replace(/\s+/g, ' ').slice(-90)}` };
    },
  },
  {
    id: 'github-reconnect-while-live',
    what: '会話を始めたあと（動いているセッションが在るとき）でも、違うトークンで繋ぎ直すと理由と手が出て、正しいトークンで繋ぎ直すと「つながりました」が出て、そのまま使える',
    async run() {
      await openMcp();
      const c = card('GitHub');
      await c.locator('input[type="password"]').fill(BAD);
      const wrong = await pressAndWait(c.getByRole('button', { name: '繋ぎ直す', exact: true }));
      await card('GitHub').locator('input[type="password"]').fill(GOOD);
      const right = await pressAndWait(card('GitHub').getByRole('button', { name: '繋ぎ直す', exact: true }));
      await shot('github-7-reconnect.png');
      const live = (await api('/api/mcp')).servers?.find((s) => s.name === 'github');
      const before = github.calls.length;
      const got = await ask(ASK_REPOS);
      const ok = /つながりませんでした: 401/.test(wrong) && /トークンが違うか、期限が切れています/.test(wrong)
        && right.includes(`GitHub につながりました（ツール ${OFFERED.length} 件）`) && live?.running === true && live?.tools === OFFERED.length
        && github.calls.length === before + 1 && got.said.includes('octo-check/hello');
      return { ok, why: `違うトークン: ${wrong.split('\n')[0]} ／ 正しいトークン: ${right.split('\n')[0]}（動いている: ${live?.running}、ツール ${live?.tools} 件。そのあとの頼みで届いた呼び出し ${github.calls.length - before} 件）` };
    },
  },
  {
    id: 'github-local-starts-bundled',
    what: '「GitHub（手元で動かす）」を繋ぐと、同梱のサーバーが同梱の Node で起き、ツールの数が出る（「npm が要る」とは出ない。偽の GitHub には届かない）',
    async run() {
      await openMcp();
      const c = card('GitHub（手元で動かす）');
      const tags = (await c.locator('.tag').allInnerTexts()).join(' / ');
      const before = github.requests.length;
      const got = await pressAndWait(c.getByRole('button', { name: /^繋(ぐ|ぎ直す)$/ }));
      await shot('github-8-local.png');
      const n = Number(/ツールを起こせました（(\d+) 件）/.exec(got)?.[1] ?? 0); // code-check: ignore 正規表現の exec（命令は走らせない）
      const spec = (await api('/api/mcp')).servers?.find((s) => s.name === 'github-local');
      const ok = n > 0 && !tags.includes('npm が要る') && github.requests.length === before && /トークンが通るかは、最初に使うときに分かります/.test(got)
        && !/^npx /.test(spec?.command ?? 'npx ');
      return { ok, why: `出た: ${got.split('\n')[0]}（札のタグ: ${tags}。起こし方: ${(spec?.command ?? '').split(/[\\/]/).slice(-4).join('/')}）` };
    },
  },
  {
    id: 'github-disconnect-stops',
    what: '「外す」を押すと一覧から消え、そのあとの頼みではモデルに GitHub のツールが配られず、偽の GitHub に何も届かない',
    async run() {
      await openMcp();
      for (const name of ['GitHub（手元で動かす）', 'GitHub']) {
        await card(name).getByRole('button', { name: '外す', exact: true }).click();
        await page.waitForFunction((n) => (document.getElementById('ghNote')?.textContent ?? '').includes(`${n} を外しました`), name, { timeout: 15_000 });
        // 札が描き直されて「外す」が消えるまで待つ（押した直後は、前の札がまだ出ている）
        await card(name).getByRole('button', { name: '外す', exact: true }).waitFor({ state: 'detached', timeout: 15_000 });
      }
      // 下の一覧も描き直される。GitHub の行が消えるのを 10 秒まで待ち、それでも残っていれば、残ったと数える
      await page.waitForFunction(() => ![...document.querySelectorAll('#mcpRows .row')].some((r) => /^\s*github/.test(r.textContent ?? '')), null, { timeout: 10_000 })
        .catch((e) => say(`一覧から GitHub の行が消えませんでした（${e.message.split('\n')[0]}）`));
      const left = (await rows()).filter((r) => /^github/.test(r));
      const before = github.requests.length;
      lastOffered = [];
      const got = await ask(ASK_AFTER_OFF);
      const offered = lastOffered.filter((n) => n.startsWith('github'));
      const ok = left.length === 0 && github.requests.length === before && offered.length === 0 && /配られていません/.test(got.said);
      return { ok, why: `一覧に残った GitHub: ${left.length} 行。外したあとに相手へ届いた要求 ${github.requests.length - before} 件、配られた GitHub のツール ${offered.length} 件` };
    },
  },
  {
    id: 'github-token-not-leaked',
    what: 'トークンの値は、保存先の .env にだけ在る。設定・記録・ログ・会話（モデルへ渡した文）・画面のどこにも出ない',
    async run() {
      await openMcp();
      const seen = await page.locator('body').innerText();
      const inputs = await page.locator('input').evaluateAll((els) => els.map((e) => e.value).join('\n'));
      const config = readFileSync(configFile, 'utf8');
      const dotenv = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
      const files = [...new Set([...filesWithToken(stateDir), ...filesWithToken(home), ...filesWithToken(work)])];
      const has = (s) => s.includes(GOOD) || s.includes(BAD);
      const where = [
        has(seen) ? '画面' : '', has(inputs) ? '入力欄' : '', has(config) ? '設定' : '', has(appLog) ? '本体の出力' : '',
        modelBodies.some(has) ? 'モデルへ渡した文' : '', ...files.map((f) => `ファイル ${f}`),
      ].filter(Boolean);
      // 相手はトークンを書いて返した（意地悪な相手）。それが届いていたこと（＝伏せたのは本体）も見る
      const leakedBack = github.calls.some((c) => c.name === 'get_issue');
      const nameOnly = /"Authorization":\s*"GITHUB_TOKEN"/.test(configWhileConnected) && !has(configWhileConnected);
      const ok = where.length === 0 && dotenv.includes(`GITHUB_TOKEN=${GOOD}`) && nameOnly && leakedBack && modelBodies.length > 0;
      return { ok, why: `値が出た所: ${where.join('・') || '無し'}。.env に在る: ${dotenv.includes(`GITHUB_TOKEN=${GOOD}`)}、繋いである間の設定には名前だけ: ${nameOnly}（モデルへ渡した文 ${modelBodies.length} 通、見たフォルダ ${[stateDir, home, work].join(' ')}）` };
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
    if (i > 120) throw new Error(`本体が 120 秒たっても立ち上がりませんでした（最後の理由: ${lastUnreached || '返事に pid が無い'}）`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  const info = await api('/api/info');
  stateDir = info.stateDir ?? '';
  home = info.home ?? ''; // content-audit: ignore（info.home は返事の項目の名前で、機械の名前ではない）
  envPath = (await api('/api/mcp')).envPath ?? '';
  if (!envPath) throw new Error('トークンの保存先（/api/mcp の envPath）が分かりません');
  envBefore = existsSync(envPath) ? readFileSync(envPath) : undefined;
  if (envBefore && /^\s*GITHUB_TOKEN\s*=/m.test(envBefore.toString('utf8'))) {
    throw new Error(`トークンの保存先 ${envPath} に GITHUB_TOKEN が入っています。この確かめは上書きするので、始めません（本物のトークンを消さないため）`);
  }
  envSaved = true;
  if (envBefore) writeFileSync(`${envPath}.check-backup`, envBefore);
  const cfg = await api('/api/config');
  if (resolve(cfg.path ?? '') !== resolve(configFile)) throw new Error(`本体が作業用の設定を読んでいません（読んだ: ${cfg.path}）`);
  await call('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workRoot }) });
  const { chromium } = await import('playwright-core');
  const exe = process.env.AAS_CHECK_BROWSER || findAppBrowser(process.platform, process.env, existsSync);
  browser = await chromium.launch(exe ? { executablePath: exe } : {});
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => say(`画面の中で落ちました: ${e.message}（${(e.stack ?? '').split('\n').slice(1, 3).join(' ').trim()}）`));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('#openSettings').waitFor({ state: 'visible', timeout: 30_000 });
  say(`画面を開きました。トークンの保存先: ${envPath}、偽の GitHub: ${github.url}、偽のモデル: ${modelUrl}`);
  for (const c of CHECKS) {
    const t0 = Date.now();
    let verdict;
    try { verdict = await c.run(); } catch (e) { verdict = { ok: false, why: `確かめの途中で落ちました: ${e.message.split('\n')[0]}` }; }
    if (!verdict.ok) { failed += 1; await shot(`fail-${c.id}.png`); }
    results.push({ id: c.id, ok: verdict.ok });
    console.log(`== ${verdict.ok ? 'PASS' : 'FAIL'} ${c.id}: ${verdict.why}（${Math.round((Date.now() - t0) / 1000)} 秒）`);
  }
} catch (e) {
  console.log(`== FAIL 起動: ${e.message}`);
  failed += 1;
} finally {
  await browser?.close().catch(() => undefined); // no-fake: ignore（終わりの後始末。閉じられなくても下で止める）
  await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST' }).catch(() => undefined); // no-fake: ignore（終わりの後始末。本体が先に終わっていれば届かない。下の stopAll で止める）
  await new Promise((r) => setTimeout(r, 1500));
  stopAll();
  // トークンの保存先を、始める前の中身に戻す（無かったなら消す）
  if (envSaved && envPath) {
    try {
      if (envBefore) writeFileSync(envPath, envBefore); else rmSync(envPath, { force: true });
      rmSync(`${envPath}.check-backup`, { force: true });
    } catch (e) { console.log(`== FAIL 片づけ: トークンの保存先 ${envPath} を戻せませんでした（${e.message}）`); failed += 1; }
  }
  await github.close();
  await new Promise((r) => { fakeModel.closeAllConnections(); fakeModel.close(() => r()); });
}
console.log(`== 結果: ${results.filter((r) => r.ok).length}/${CHECKS.length}`);
process.exit(failed > 0 ? 1 : 0);
