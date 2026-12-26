/**
 * スマホの画面（docs/PHONE.md）。パスフレーズで繋ぎ、頼みを送り、答えを流して見せる。
 *
 * 繋がっているかは、トークン（Cookie）が効くかで見る。効かなければパスフレーズの画面を出す。
 * QR から開いたときは URL の # の後ろにパスフレーズが入っているので、押さずに繋ぐ（# の後ろは本体へ送られない）。
 */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

let conversationId = null;
let current = null;
let source = null;
/** いま見ている側。chat は会話、asks は頼み（PC に任せて、あとで結果を見る）。 */
let tab = 'chat';
/** 開いて中身を見ている頼み。開き直しても同じ頼みを開いて見せる（この端末で覚える）。 */
let openAsk = remembered('aas-phone-open-ask');
let asksTimer = null;
/** 書きかけを覚えておく名前。 */
const DRAFT = 'aas-phone-draft';

/** この端末で覚える（覚えられない端末でも動く）。空は消す。 */
function remember(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* 覚えないだけ */ }
}

function remembered(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function show(view) {
  $('pairView').hidden = view !== 'pair';
  $('chatView').hidden = view !== 'chat';
  if (view === 'pair') $('pass').focus();
}

function add(kind, text) {
  $('empty')?.remove();
  const p = document.createElement('div');
  p.className = `msg ${kind}`;
  p.textContent = text;
  $('log').append(p);
  p.scrollIntoView({ block: 'end' });
  return p;
}

function setState(text, down = false) {
  $('state').textContent = text;
  $('state').classList.toggle('down', down);
}

async function paired() {
  const r = await fetch('/api/events/seq', { cache: 'no-store' }).catch(() => undefined);
  if (!r) return { ok: false, why: 'PC の本体に届きません。PC が起きていて、同じ Wi-Fi に繋がっているか見てください' };
  if (r.status === 401) return { ok: false };
  if (!r.ok) return { ok: false, why: ((await r.json().catch(() => ({}))).error) ?? `繋がりません（${r.status}）` };
  return { ok: true, seq: (await r.json()).seq };
}

async function pair(passphrase) {
  const note = $('pairNote');
  note.className = 'note';
  note.textContent = '繋いでいます…';
  $('pairGo').setAttribute('disabled', '');
  try {
    const r = await fetch('/api/phone/pair', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { note.className = 'note bad'; note.textContent = body.error ?? `繋げませんでした（${r.status}）`; return false; }
    note.textContent = '繋がりました';
    return true;
  } catch {
    note.className = 'note bad';
    note.textContent = 'PC の本体に届きません。同じ Wi-Fi に繋がっているか見てください';
    return false;
  } finally {
    $('pairGo').removeAttribute('disabled');
  }
}

function listen(since) {
  source?.close();
  source = new EventSource(Number.isInteger(since) ? `/api/events?since=${since}` : '/api/events');
  // 繋ぎ直したら、切れていた間に進んだ頼みを取り直す
  source.onopen = () => { setState('つながっています'); void loadAsks(); };
  source.onerror = () => setState('PC の本体と切れています（繋ぎ直しています）', true);
  source.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'approval') return approval(e.id, e.request);
    if (e.type === 'approvalDone') return document.querySelector(`[data-approval="${CSS.escape(e.id)}"]`)?.remove();
    // やり残しが動いた（PC が続きを始めた・PC の画面でやめた）ときも取り直す。続ける頼みは「待ち」と見せているため
    if (e.type === 'requests' || e.type === 'unfinished') return scheduleAsks();
    if (!conversationId || e.conversationId !== conversationId) return;
    if (e.type === 'busy') {
      setState(e.busy ? '作業中' : '待機中');
      if (!e.busy && current) { current.classList.remove('working'); if (!current.textContent) current.textContent = '（答えはありませんでした）'; current = null; }
      return;
    }
    if (e.type !== 'session') return;
    const v = e.event;
    if (v.type === 'text') {
      if (!current) current = add('ai working', '');
      // 頭の改行は捨てる（考えた部分を外した後に改行だけが残り、答えの上が空いて見えた）
      const piece = current.textContent ? (v.delta ?? '') : String(v.delta ?? '').trimStart();
      current.textContent += piece;
      current.scrollIntoView({ block: 'end' });
    } else if (v.type === 'toolStart') {
      add('tool', `▸ ${v.summary ?? v.name}`);
      if (current) { current.classList.remove('working'); current = null; }
    } else if (v.type === 'log' && v.level === 'error') {
      add('bad', v.text);
    }
  };
}

function approval(id, request) {
  const box = document.createElement('div');
  box.className = 'approval';
  box.dataset.approval = id;
  // ファイル名を先に出し、フォルダは後ろに回す（パスの頭から出すと、長いパスでファイル名が隠れたまま「許可」を押せる）
  const path = String(request.path ?? '');
  const cut = path.lastIndexOf('/');
  const what = request.kind === 'write' ? `${path.slice(cut + 1)} を書き換えます`
    : request.kind === 'command' ? 'コマンドを動かします'
    : request.kind === 'network' ? '外へ取りに行きます' : '確かめてください';
  const h = document.createElement('strong');
  h.textContent = what;
  if (request.kind === 'write' && cut >= 0) {
    const where = document.createElement('span');
    where.textContent = `場所: ${path.slice(0, cut) || '/'}`;
    h.append(where);
  }
  const pre = document.createElement('pre');
  pre.textContent = request.command ?? request.url ?? request.diff ?? request.summary ?? '';
  const row = document.createElement('div');
  row.className = 'row';
  for (const [label, approved] of [['許可', true], ['拒否', false]]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (approved) b.className = 'big';
    b.onclick = async () => {
      b.disabled = true;
      const r = await fetch('/api/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, approved }) }).catch(() => undefined);
      // 届かなかったら残して、もう一度押せるようにする（消えると押したつもりで終わる）
      if (!r?.ok && r?.status !== 404) { b.disabled = false; add('bad', '承認を届けられませんでした。もう一度押してください'); return; }
      box.remove();
    };
    row.append(b);
  }
  box.append(h, pre, row);
  $('approvals').append(box);
}

/* ---------- 頼み（docs/PHONE.md の「頼み」） ---------- */

const STATE_LABEL = { waiting: '待ち', working: '作業中', done: '終わった', stopped: '止まった' };

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

/** 今日なら時刻だけ、別の日なら月日も。 */
function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function firstLine(text) {
  return String(text ?? '').split('\n').find((l) => l.trim()) ?? '';
}

/**
 * 見せる状態。PC が手が空いたら続きを始める頼み（`resumes`。PC の本体が止まった・うまくいかなかった・確かめが通らなかった）は
 * 「待ち」と見せる。止まったと見せると、待っていれば PC が続けるのにやり直すボタンを押させ、同じ作業を 2 本で走らせる。
 */
function stateOf(r) {
  return r.resumes ? 'waiting' : r.state;
}

/** 止める・やり直すのどちらを押せるか。進んでいる（続きを待つ頼みも含む）なら止める。 */
function liveOf(r) {
  const s = stateOf(r);
  return s === 'waiting' || s === 'working';
}

/** 続きを待つ頼みの、もとの止まり方。 */
function becauseOf(r) {
  if (r.state === 'stopped') return r.why ?? '途中で止まりました';
  return r.verified === false ? '確かめ（試験）が通りませんでした' : '確かめ（試験）が済んでいません';
}

/** 一覧の一行に出す、いまの様子。 */
function subOf(r) {
  if (liveOf(r) && r.stopping) return '止めています（止まると「止まった」に変わります）';
  if (r.resumes) return `手が空いたら PC が続きを始めます（${becauseOf(r)}）`;
  if (r.state === 'waiting') return '順番を待っています';
  if (r.state === 'working') return r.lastStep ? `▸ ${r.lastStep}` : (firstLine(r.answerHead) || 'PC が進めています');
  if (r.state === 'stopped') return r.why ?? '止まりました';
  const files = r.files?.length ? `変えたファイル ${r.files.length}・` : '';
  return files + (firstLine(r.answerHead) || '（答えはありませんでした）');
}

/** 本体に訊く。届かなければ undefined を返し、呼び手が「届きません」と画面に言う。 */
async function reach(url, init) {
  try {
    return await fetch(url, init);
  } catch {
    return undefined;
  }
}

/** 一覧を取れなかった知らせを出しているか（取れたら消す）。 */
let noteFromList = false;
/** 「受け取りました」を出した頼み。その頼みが終わったら知らせを消す（古い知らせを残さない。様子は札が言う）。 */
let noteFor = null;

function asksNote(text, bad = false) {
  noteFromList = false;
  noteFor = null;
  $('asksNote').className = bad ? 'note bad' : 'note';
  $('asksNote').textContent = text;
}

function listNote(text) {
  asksNote(text, true);
  noteFromList = true;
}

function setTab(next) {
  tab = next;
  const asks = tab === 'asks';
  $('log').hidden = asks;
  $('asks').hidden = !asks;
  $('tabChat').setAttribute('aria-selected', String(!asks));
  $('tabAsks').setAttribute('aria-selected', String(asks));
  $('newChat').hidden = asks;
  $('sendGo').textContent = asks ? '頼む' : '送る';
  const box = /** @type {HTMLTextAreaElement} */ ($('ask'));
  box.placeholder = asks ? '例: fizzbuzz.js を作って、動かして確かめて' : '例: 1〜15 の FizzBuzz を fizzbuzz.js に作って';
  box.setAttribute('aria-label', asks ? 'PC に頼む作業' : '頼むこと');
  // どちらを見ていたかは、この端末で覚えておく
  remember('aas-phone-tab', tab);
  if (asks) void loadAsks();
}

function scheduleAsks() {
  if (asksTimer) return;
  asksTimer = setTimeout(() => { asksTimer = null; void loadAsks(); }, 150);
}

/** 最後に取れた一覧と、開いている頼みの中身。押したときは、これで先に描き直す（取り直しを待たせない）。 */
let shown = { list: [], full: null };
/** 押して、返事を待っている頼み（名前 → 押す物に出す文）。その間は押す物を押せない形で見せる。 */
const pressed = new Map();
/** 取り直しの番号。後から出した取り直しが先に返ったら、前のものでは描かない（古い一覧で上書きしない）。 */
let asksSeq = 0;

async function loadAsks() {
  if ($('chatView').hidden) return;
  const mine = ++asksSeq;
  const r = await reach('/api/requests', { cache: 'no-store' });
  if (mine !== asksSeq) return;
  if (!r) { if (tab === 'asks') listNote('PC の本体に届きません。下の一覧は、最後に取れたときのものです'); return; }
  if (r.status === 401) { show('pair'); return; }
  const body = await r.json().catch(() => ({}));
  if (mine !== asksSeq) return;
  if (!r.ok) { if (tab === 'asks') listNote(body.error ?? `一覧を取れませんでした（${r.status}）`); return; }
  const list = body.requests ?? [];
  const badge = $('asksOpen');
  badge.hidden = !(body.open > 0);
  badge.textContent = body.open > 0 ? String(body.open) : '';
  badge.setAttribute('aria-label', body.open > 0 ? `進めている頼みが ${body.open} 件` : '');
  if (noteFromList) asksNote('');
  // 「受け取りました」の頼みが終わったら、知らせを消す（終わったかどうかは札が言う）
  if (noteFor && !list.some((x) => x.id === noteFor && liveOf(x))) asksNote('');
  $('asksEmpty').hidden = list.length > 0;
  // 開いている頼みは、中身（答えの全部・使ったツール）も取る
  let full = null;
  if (openAsk && list.some((x) => x.id === openAsk)) {
    const one = await reach(`/api/requests?id=${encodeURIComponent(openAsk)}`, { cache: 'no-store' });
    if (one?.ok) full = (await one.json().catch(() => ({}))).request ?? null;
    if (mine !== asksSeq) return;
  }
  shown = { list, full };
  paint();
}

/**
 * 一覧を描く。変わっていない札はそのまま残す。変わった札も、上の押す所（開く・閉じる）と「止める」「やり直す」は同じ物を使い続け、
 * 中身だけを入れ替える。作業中の頼みは答えが流れるたびに描き直すので、押している最中に押す物を作り直すと、押したのが届かない
 * （「止める」が効かないように見える）。
 */
function paint() {
  const host = $('asksList');
  const before = new Map([...host.children].map((n) => [n.dataset.ask, n]));
  const detailsOpen = host.querySelector('details')?.open === true;
  const next = shown.list.map((x) => {
    const full = shown.full?.id === x.id ? shown.full : null;
    const sig = JSON.stringify([x, full, x.id === openAsk, pressed.get(x.id) ?? null]);
    const was = before.get(x.id);
    if (was?.dataset.sig === sig) return was;
    const made = card(x, full, detailsOpen);
    made.dataset.sig = sig;
    if (!was) return made;
    patch(was, made);
    return was;
  });
  // 並びが同じなら入れ替えない（入れ替えると、押している物が一度外れる）
  const same = next.length === host.children.length && next.every((n, i) => host.children[i] === n);
  if (!same) host.replaceChildren(...next);
}

/** 前の札を、新しく組んだ札の中身にする。押す物は前の物のまま、文と働きだけを移す。 */
function patch(was, made) {
  was.className = made.className;
  was.dataset.state = made.dataset.state;
  was.dataset.sig = made.dataset.sig;
  const head = was.querySelector(':scope > .head');
  const fresh = made.querySelector(':scope > .head');
  head.setAttribute('aria-expanded', fresh.getAttribute('aria-expanded') ?? 'false');
  head.replaceChildren(...fresh.childNodes);
  head.onclick = fresh.onclick;
  const acts = was.querySelector(':scope > .acts');
  was.querySelector(':scope > .body')?.remove();
  const body = made.querySelector(':scope > .body');
  if (body) was.insertBefore(body, acts);
  const act = acts.querySelector('button');
  const next = made.querySelector(':scope > .acts button');
  act.textContent = next.textContent;
  act.dataset.act = next.dataset.act;
  act.disabled = next.disabled;
  act.onclick = next.onclick;
}

function card(r, full, detailsOpen) {
  const state = stateOf(r);
  const box = el('article', `ask ${state}`);
  box.dataset.ask = r.id;
  box.dataset.state = state;
  const opened = r.id === openAsk;
  const head = el('button', 'head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(opened));
  head.append(
    el('span', 'badge', STATE_LABEL[state] ?? state), el('span', 'when', when(r.askedAt)),
    el('span', 'turn', opened ? '閉じる ▴' : '開く ▾'),
    el('span', 'what', firstLine(r.text)), el('span', 'sub', subOf(r)),
  );
  head.onclick = () => {
    openAsk = opened ? null : r.id;
    remember('aas-phone-open-ask', openAsk);
    // 押したらすぐ開く（中身の全部は取り直してから足す）
    paint();
    void loadAsks();
  };
  box.append(head);
  if (opened) box.append(bodyOf(r, full, detailsOpen));
  const acts = el('div', 'acts');
  const live = liveOf(r);
  const held = pressed.get(r.id) ?? (live && r.stopping ? '止めています…' : undefined);
  const act = el('button', '', held ?? (live ? '止める' : 'やり直す'));
  act.type = 'button';
  act.dataset.act = live ? 'stop' : 'retry';
  act.disabled = held !== undefined;
  act.onclick = () => (live ? stopAsk(r) : retryAsk(r));
  acts.append(act);
  box.append(acts);
  return box;
}

function bodyOf(r, full, detailsOpen) {
  const body = el('div', 'body');
  if (r.text !== firstLine(r.text)) { body.append(el('h3', '', '頼んだこと'), el('p', 'full', r.text)); }
  if (r.resumes) {
    body.append(el('h3', '', '続き'), el('p', 'full', `${becauseOf(r)}。PC は手が空いたら、この頼みの続きを同じ会話で始めます。続けさせないときは「止める」を押してください。`));
  } else if (r.state === 'stopped' && r.why) { body.append(el('h3', '', '止まったわけ'), el('p', 'full', r.why)); }
  const answer = full?.answer ?? r.answerHead ?? '';
  body.append(el('h3', '', '答え'));
  const shown = answer || (r.state === 'working' ? ''
    : r.resumes ? '（まだありません。続きが終わると出ます）'
    : r.state === 'waiting' ? '（まだ始まっていません）' : '（答えはありませんでした）');
  body.append(el('p', r.state === 'working' ? 'answer working' : 'answer', shown));
  if (r.verified === true) body.append(el('p', 'hint', '確かめ（試験）: 通りました'));
  if (r.verified === false) body.append(el('p', 'hint', '確かめ（試験）: 通りませんでした'));
  const files = r.files ?? [];
  body.append(el('h3', '', `変えたファイル（${files.length}）`));
  if (files.length === 0) body.append(el('p', 'hint', liveOf(r) ? 'まだありません' : 'ファイルは変えていません'));
  else {
    const ul = el('ul');
    for (const f of files) {
      const li = el('li', '', f.path);
      li.append(el('span', 'num', `${f.created ? '新しく作った・' : ''}+${f.added} −${f.removed}`));
      ul.append(li);
    }
    body.append(ul);
  }
  const steps = full?.steps ?? [];
  if (steps.length > 0) {
    const d = el('details');
    d.open = detailsOpen;
    d.append(el('summary', '', `使ったツール（${steps.length}）`));
    const ol = el('ol');
    for (const s of steps) ol.append(el('li', '', s));
    d.append(ol);
    body.append(d);
  }
  body.append(el('p', 'hint', 'PC の画面の会話にも、同じものが残っています。'));
  return body;
}

/**
 * 「止める」。押したらすぐ「止めています…」にし、止まるまでそのまま見せる（本体が覚えていて、一覧に stopping が付く）。
 * 止まったかどうかは札が言う（止まった・終わった）。届かなかったときだけ知らせる。
 */
async function stopAsk(r) {
  pressed.set(r.id, '止めています…');
  paint();
  const res = await reach('/api/requests/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: r.id }) });
  pressed.delete(r.id);
  if (res?.status === 401) { show('pair'); return; }
  const said = res ? await res.json().catch(() => ({})) : {};
  if (!res) asksNote('止める合図を PC の本体に届けられませんでした。もう一度押してください', true);
  else if (res.ok || res.status === 409) {
    // 受け取られた（409 は、押す前に終わっていた。札が「終わった」「止まった」に変わるので、知らせは足さない）。
    // 手元の一覧にも映してから描く。映さずに描くと、取り直すまでの間「止める」が押せる形に戻る
    // 続きを待つ頼み（resumes）を止めたときも、終わった・止まったが返る。続きはもう始まらないので、待ちの形から外す
    const ended = said.state === 'done' || said.state === 'stopped';
    shown.list = shown.list.map((x) => (x.id !== r.id ? x : { ...x, state: said.state ?? x.state, stopping: res.ok && !ended, resumes: ended ? undefined : x.resumes }));
  } else asksNote(said.error ?? `止められませんでした（${res.status}）`, true);
  paint();
  await loadAsks();
}

/** 頼みを出す。出せたら、その頼みを開いて一覧の頭に出す。 */
async function ask(text, retryOf) {
  try {
    const r = await fetch('/api/send', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, conversationId: null, request: true, ...(retryOf ? { retryOf } : {}) }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) { show('pair'); return false; }
    if (!r.ok) { asksNote(body.error ?? `頼めませんでした（${r.status}）`, true); return false; }
    if (body.requestId) { openAsk = body.requestId; remember('aas-phone-open-ask', openAsk); }
    asksNote(body.queued ? `受け取りました（順番待ち ${body.queued} 番目）。スマホを閉じても PC が続けます` : '受け取りました。スマホを閉じても PC が続けます');
    noteFor = body.requestId ?? null;
    await loadAsks();
    $('asks').scrollTop = 0;
    return true;
  } catch {
    asksNote('PC の本体に届きませんでした。書いたものは下の欄に残っています', true);
    return false;
  }
}

/** 「やり直す」。同じ文の新しい頼みを出す。返事までは押せない形で「頼んでいます…」と見せる。 */
async function retryAsk(r) {
  pressed.set(r.id, '頼んでいます…');
  paint();
  try { await ask(r.text, r.id); } finally { pressed.delete(r.id); paint(); }
}

async function openChat(seq) {
  show('chat');
  setTab(remembered('aas-phone-tab') === 'asks' ? 'asks' : 'chat');
  listen(seq);
  try {
    const r = await fetch('/api/approvals');
    if (r.ok) for (const a of (await r.json()).approvals ?? []) approval(a.id, a.request);
  } catch { /* これから来る分だけ */ }
  $('ask').focus();
}

$('pairForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (await pair(/** @type {HTMLInputElement} */ ($('pass')).value)) {
    const s = await paired();
    if (s.ok) await openChat(s.seq);
  }
});

$('sendForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const box = /** @type {HTMLTextAreaElement} */ ($('ask'));
  const text = box.value.trim();
  if (!text) return;
  if (tab === 'asks') {
    // 頼みは、受け取られるまで欄から消さない（届かなかったときに書き直させない）
    $('sendGo').setAttribute('disabled', '');
    try {
      if (await ask(text)) { box.value = ''; remember(DRAFT, ''); }
    } finally { $('sendGo').removeAttribute('disabled'); }
    return;
  }
  add('me', text);
  box.value = '';
  remember(DRAFT, '');
  $('sendGo').setAttribute('disabled', '');
  try {
    const r = await fetch('/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, conversationId }) });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) { show('pair'); return; }
    if (!r.ok) { add('bad', body.error ?? `送れませんでした（${r.status}）`); return; }
    if (body.conversationId) conversationId = body.conversationId;
    setState(body.queued ? `順番待ち（${body.queued} 番目）` : '作業中');
  } catch {
    add('bad', 'PC の本体に届きませんでした。書いたものは上に残っています');
  } finally {
    $('sendGo').removeAttribute('disabled');
  }
});

// Enter で改行、送るのは「送る」を押す（スマホの入力で誤って送らない）。PC のキーボードなら Ctrl+Enter でも送る
$('ask').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); $('sendForm').requestSubmit(); }
});
// 書きかけは、この端末で覚えておく（書いている途中でスマホを閉じても、開き直すと残っている）
/** @type {HTMLTextAreaElement} */ ($('ask')).value = remembered(DRAFT) ?? '';
$('ask').addEventListener('input', () => remember(DRAFT, /** @type {HTMLTextAreaElement} */ ($('ask')).value));

$('tabChat').onclick = () => setTab('chat');
$('tabAsks').onclick = () => setTab('asks');
// 画面に戻ってきたら取り直す（閉じている間は出来事の流れが切れている）
document.addEventListener('visibilitychange', () => { if (!document.hidden) void loadAsks(); });

$('newChat').onclick = () => {
  conversationId = null;
  current = null;
  $('log').replaceChildren();
  add('tool', '新しい会話です');
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined);

const fromQr = new URLSearchParams(location.hash.slice(1)).get('p');
if (fromQr) history.replaceState(null, '', location.pathname);
const first = await paired();
if (first.ok) await openChat(first.seq);
else {
  show('pair');
  if (first.why) { $('pairNote').className = 'note bad'; $('pairNote').textContent = first.why; }
  if (fromQr) {
    /** @type {HTMLInputElement} */ ($('pass')).value = fromQr;
    if (await pair(fromQr)) { const s = await paired(); if (s.ok) await openChat(s.seq); }
  }
}
