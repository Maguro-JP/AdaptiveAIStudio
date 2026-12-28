import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';

// スマホから使う（docs/PHONE.md）。LAN の口は 127.0.0.1 の別の番号に開けて試す（ネットワークの形に頼らない）
const dir = await tempDir('aas-phone-');
process.env.AAS_STATE_DIR = dir;

const { UiServer } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');
const { PhoneAccess, isPrivateAddress, isLoopback, canListenOn, lanAddresses, readCookie, FAILS_PER_ADDRESS, FAIL_WINDOW_MS, openWithoutToken } = await import('../src/ui/phone.ts');

describe('スマホの画面の押す所', () => {
  const LEAST = 48;
  // 決まりは phone.css の 1 行目の注釈（指で押す物は 48px 以上）。詳しいセレクタが、下地の button の 48px を小さく上書きしていた
  test('押す物の高さと幅に、48px に足りない指定が無い', async () => {
    const web = (name: string) => readFile(fileURLToPath(new URL(`../src/ui/web/${name}`, import.meta.url)), 'utf8');
    const [css, html, js] = await Promise.all([web('phone.css'), web('phone.html'), web('phone.js')]);
    // 押す物の名前: 要素の名前と、頁と台本が押す物に付ける class・id
    const TAGS = ['button', 'summary', 'input', 'textarea', 'select', 'a'];
    const names = new Set(TAGS);
    for (const [, attrs] of html.matchAll(new RegExp(`<(?:${TAGS.join('|')})\\s([^>]*)>`, 'g'))) {
      for (const c of /\bclass="([^"]*)"/.exec(attrs!)?.[1]?.split(/\s+/) ?? []) names.add(`.${c}`); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      const id = /\bid="([^"]*)"/.exec(attrs!)?.[1]; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
      if (id) names.add(`#${id}`);
    }
    for (const [, cls] of js.matchAll(new RegExp(`el\\('(?:${TAGS.join('|')})', '([^']+)'`, 'g'))) {
      for (const c of cls!.split(/\s+/)) names.add(`.${c}`);
    }
    assert.ok(names.has('.head') && names.has('.big') && names.has('#tabChat'), '頁と台本から押す物の名前を拾えていない');

    const small: string[] = [];
    const tall = new Set<string>();
    for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sizes = [...body!.matchAll(/(?:^|[;\s])((?:min-|max-)?(?:height|width)):\s*([\d.]+)(px|rem)/g)]
        .map(([, prop, n, unit]) => ({ prop: prop!, px: Number(n) * (unit === 'rem' ? 17 : 1) }));
      for (const selector of selectors!.split(',').map((x) => x.trim())) {
        if (selector.includes('::')) continue;
        // 効く相手は、セレクタのいちばん後ろの部分。[aria-selected] や :disabled は外して名前だけを見る
        const last = selector.split(/[\s>+~]+/).at(-1)!.replace(/\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?/g, '');
        if (!(last.match(/[.#]?[\w-]+/g) ?? []).some((n) => names.has(n))) continue;
        for (const { prop, px } of sizes) {
          if (px < LEAST) small.push(`${selector} { ${prop}: ${px}px }`);
          else if (prop === 'min-height') tall.add(last);
        }
      }
    }
    assert.deepEqual(small, []);
    // 高さの指定ごと消しても足りなくなる（summary と欄は、指定が無いと字の高さになる）
    for (const tag of ['button', 'summary', 'input', 'textarea']) assert.ok(tall.has(tag), `${tag} に ${LEAST}px 以上の min-height が無い`);
  });

  // 承認の並びが縮まず、2 件同時に出ると、頁が縦にはみ出して送る欄が画面の外へ出ていた。
  // 縮める向きだけを決めたら、横向きの低い画面で文が 0px まで縮み、読めないまま「許可」を押せた
  test('承認が何件出ても並びの中でスクロールし、命令の文は 2 行、押す物は全部が残る', async () => {
    const css = (await readFile(fileURLToPath(new URL('../src/ui/web/phone.css', import.meta.url)), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    /** 先に書いた方から重ねた、そのセレクタの指定（@media の中は後ろに在り、狭い画面での上書きになる）。 */
    const rule = (selector: string, text = css) => new Map([...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, names]) => names!.split(',').some((x) => x.trim() === selector))
      .flatMap(([, , body]) => body!.split(';').map((x) => x.split(':').map((y) => y.trim())).filter((x) => x.length === 2) as [string, string][]));
    const list = rule('.approvals');
    assert.equal(list.get('overflow-y'), 'auto', '承認の並びがスクロールにならない');
    // 1 件の高さは並びの中に収める。収めないと、許可と拒否が並びの下に隠れる
    assert.match(rule('.approval').get('max-height') ?? '', /100%/, '1 件が並びより高くなる');
    assert.match(rule('.approval').get('display') ?? '', /flex|grid/, '中の文だけを縮める並べ方になっていない');
    assert.equal(rule('.approval pre').get('overflow'), 'auto', '縮んだ命令の文をスクロールできない');
    assert.equal(rule('.approval .row').get('flex'), 'none', '許可と拒否が縮む');
    assert.equal(rule('.approval strong').get('overflow-wrap'), 'anywhere', '長いパスが横にはみ出す');

    // 並びの高さの下限に、見出し・文の 2 行・押す物が入る。足りないと、低い画面で文が隠れたまま押せる
    assert.equal(list.get('flex'), 'none', '承認の並びが、高さの下限より縮む');
    const num = (value: string | undefined, unit: string) => Number(new RegExp(`(?:^|[(\\s])([\\d.]+)${unit}`).exec(value ?? '')?.[1]); // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
    const at = css.indexOf('@media (max-height');
    assert.ok(at > 0, '縦の短い画面の指定が無い');
    const REM = 17;
    const PRE = 0.85 * REM; // 文の字の大きさ
    const TWO_LINES = 2 * 1.55 * PRE;
    // 縁と余白: 札の上下の縁と余白 22px、札の下の余白 8px。文の上下の余白は、縦では 12px、低い画面では上だけの 6px
    for (const [where, text, rest] of [['縦の画面', css.slice(0, at), 22 + 8 + 12 + LEAST], ['縦の短い画面', css, 22 + 8 + 6]] as const) {
      const pre = num(rule('.approval pre', text).get('min-height'), 'em') * PRE;
      assert.ok(pre >= TWO_LINES - 0.1, `${where}: 命令の文が 2 行より縮む`);
      const head = num(rule('.approval strong', text).get('max-height'), 'em') * REM;
      // 並びの高さは、横向きの中でもう一度上書きする。どの指定にも下限が要る
      const heights = [...(text === css ? css.slice(at) : text).matchAll(/\.approvals\s*\{[^}]*?max-height:\s*([^;}]+)/g)].map(([, value]) => value!);
      assert.ok(heights.length > 0, `${where}: 並びの高さの指定が無い`);
      for (const height of heights) {
        assert.match(height, /^max\([\d.]+rem,/, `${where}: 並びの高さに下限が無い`);
        const floor = num(height, 'rem') * REM;
        assert.ok(floor >= head + pre + rest, `${where}: 並びの高さの下限 ${floor}px に、見出し・文の 2 行・押す物が入らない`);
      }
    }
    // 低い画面の行の高さを 0 まで縮める指定にすると、文の下限が札の外へはみ出す
    assert.doesNotMatch(rule('.approval').get('grid-template') ?? '', /minmax\(0, 1fr\) \//, '文の行が 0 まで縮む');

    // 見出しは、行の切れ目ちょうどで切れることがある。続きを知らせる帯が無いと、全部見えていると思って押せる
    assert.match(rule('.approval strong').get('background') ?? '', /\blocal\b.*\bscroll\b/, '見出しに続きを知らせる帯が無い');
  });

  // 見出しがパスの頭から始まっていたので、長いパスでは後ろのファイル名が隠れたまま「許可」を押せた
  test('書き換えの承認の見出しは、ファイル名が先で、フォルダはその後ろに出る', async () => {
    const js = await readFile(fileURLToPath(new URL('../src/ui/web/phone.js', import.meta.url)), 'utf8');
    const source = /^function approval\([\s\S]*?^\}/m.exec(js)?.[0]; // code-check: ignore RegExp の exec（child_process の exec ではない。命令は走らない）
    assert.ok(source, 'phone.js に approval が無い');
    /** 見出しに入った文を、入った順に返す（頁の代わりは、approval が使う分だけ）。 */
    const heading = (path: string): string[] => {
      type Node = { tag: string; dataset: object; children: (Node | string)[]; textContent: string; append(...x: (Node | string)[]): void };
      const make = (tag: string): Node => ({ tag, dataset: {}, children: [], textContent: '', append(...x) { this.children.push(...x); } });
      const list = make('div');
      runInNewContext(`${source}\napproval('a1', request);`, { document: { createElement: make }, $: () => list, request: { kind: 'write', path, diff: '+a' } });
      const strong = (list.children[0] as Node).children.find((x) => typeof x !== 'string' && x.tag === 'strong') as Node;
      return [strong.textContent, ...strong.children.map((x) => (typeof x === 'string' ? x : x.textContent))].filter((x) => x !== '');
    };
    assert.deepEqual(heading('packages/server/src/ApprovalListItem.test.ts'), ['ApprovalListItem.test.ts を書き換えます', '場所: packages/server/src']);
    assert.deepEqual(heading('README.md'), ['README.md を書き換えます']);
  });
});

describe('住所の見分け', () => {
  test('私用の範囲だけを LAN と見る', () => {
    for (const a of ['10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.3.4', '::ffff:192.168.0.9', 'fd12::1', 'fe80::1%eth0']) {
      assert.ok(isPrivateAddress(a), a);
    }
    for (const a of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '1.1.1.1', '2001:db8::1', '192.0.2.2', '127.0.0.1', '', 'x']) {
      assert.ok(!isPrivateAddress(a), a);
    }
  });
  test('自分の機械の中', () => {
    assert.ok(isLoopback('127.0.0.1') && isLoopback('::1') && isLoopback('::ffff:127.0.0.1'));
    assert.ok(!isLoopback('192.168.1.2') && !isLoopback(undefined));
  });
  test('公の住所には開けない', () => {
    assert.ok(!canListenOn('8.8.8.8') && !canListenOn('0.0.0.0') && !canListenOn('::'));
    assert.ok(canListenOn('192.168.1.2') && canListenOn('127.0.0.1'));
  });
  test('LAN の住所の一覧は私用の範囲の IPv4 だけで、169.254 は後ろ', () => {
    const got = lanAddresses({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never],
      a: [{ address: '169.254.1.1', family: 'IPv4', internal: false } as never, { address: '203.0.113.9', family: 'IPv4', internal: false } as never],
      b: [{ address: '192.168.10.4', family: 'IPv4', internal: false } as never, { address: 'fd00::4', family: 'IPv6', internal: false } as never],
    });
    assert.deepEqual(got, ['192.168.10.4', '169.254.1.1']);
  });
  test('トークンなしで読めるのは画面の頁とパスフレーズの口だけ', () => {
    assert.ok(openWithoutToken('/phone.html', 'GET') && openWithoutToken('/manifest.webmanifest', 'GET'));
    assert.ok(openWithoutToken('/api/phone/pair', 'POST'));
    assert.ok(!openWithoutToken('/api/phone/pair', 'GET') && !openWithoutToken('/api/send', 'POST') && !openWithoutToken('/api/events', 'GET'));
  });
});

describe('パスフレーズとトークン', () => {
  test('パスフレーズは 4 字ずつ 4 つで、作り直すと変わり、前のトークンは効かなくなる', async () => {
    const p = new PhoneAccess();
    assert.match(p.passphrase, /^[2-9a-zA-Z]{4}-[2-9a-zA-Z]{4}-[2-9a-zA-Z]{4}-[2-9a-zA-Z]{4}$/);
    const got = await p.pair('192.168.1.2', p.passphrase);
    assert.ok(got.ok);
    const cookie = `aas_phone=${got.ok ? got.token : ''}`;
    assert.ok(p.allows(cookie));
    const before = p.passphrase;
    await p.regenerate();
    assert.notEqual(p.passphrase, before);
    assert.ok(!p.allows(cookie));
  });
  test('区切りと空白は無くても通る。字の大小は区別する', async () => {
    const p = new PhoneAccess();
    assert.ok((await p.pair('10.0.0.1', ` ${p.passphrase.replace(/-/g, '')} `)).ok);
    const swapped = p.passphrase.replace(/[a-z]/, (c) => c.toUpperCase());
    if (swapped !== p.passphrase) assert.ok(!(await p.pair('10.0.0.2', swapped)).ok);
  });
  test('間違いが続くと、正しくてもしばらく断り、時間が過ぎれば戻る', async () => {
    let now = 1_000_000;
    const p = new PhoneAccess({ now: () => now });
    for (let i = 0; i < FAILS_PER_ADDRESS; i++) {
      const r = await p.pair('192.168.1.9', 'wrong');
      assert.equal(r.ok ? 0 : r.status, 401);
    }
    const blocked = await p.pair('192.168.1.9', p.passphrase);
    assert.equal(blocked.ok ? 0 : blocked.status, 429);
    // 別の住所は止めない（全体の上限までは）
    assert.ok((await p.pair('192.168.1.10', p.passphrase)).ok);
    now += FAIL_WINDOW_MS + 1;
    assert.ok((await p.pair('192.168.1.9', p.passphrase)).ok);
  });
  test('間違いが続いたあとで時計が戻っても、断るのは 10 分まで（戻った分だけ延びない。締め出しは解けない）', async () => {
    let now = 10_000_000;
    const p = new PhoneAccess({ now: () => now });
    for (let i = 0; i < FAILS_PER_ADDRESS; i++) await p.pair('192.168.1.9', 'wrong');
    now -= 60 * 60 * 1000; // 時計が 1 時間戻った
    const blocked = await p.pair('192.168.1.9', p.passphrase);
    assert.equal(blocked.ok ? 0 : blocked.status, 429, '時計が戻っただけで、締め出しが解けた');
    const wait = blocked.ok ? 0 : blocked.retryAfterSec ?? 0;
    assert.ok(wait > 0 && wait <= FAIL_WINDOW_MS / 1000, `断る長さが 10 分を超えている: ${wait} 秒`);
    now += FAIL_WINDOW_MS + 1;
    assert.ok((await p.pair('192.168.1.9', p.passphrase)).ok, '10 分を過ぎても、断り続けている');
  });
  test('トークンには期限がある', async () => {
    let now = 0;
    const p = new PhoneAccess({ now: () => now });
    const r = await p.pair('192.168.1.2', p.passphrase);
    const cookie = `aas_phone=${r.ok ? r.token : ''}`;
    now += 29 * 86_400_000;
    assert.ok(p.allows(cookie));
    now += 2 * 86_400_000;
    assert.ok(!p.allows(cookie));
  });
  test('進んでいた時計で渡したトークンは、時計が戻ったら効かない（期限が、今から 30 日を超えない）', async () => {
    let now = 400 * 86_400_000;
    const p = new PhoneAccess({ now: () => now });
    const r = await p.pair('192.168.1.2', p.passphrase);
    const cookie = `aas_phone=${r.ok ? r.token : ''}`;
    assert.ok(p.allows(cookie), '渡した直後に効かない（対）');
    now -= 365 * 86_400_000; // 時計を直した（1 年戻った）
    assert.ok(!p.allows(cookie), '期限が、今から 30 日を超えて先のトークンが効いている');
  });
  test('置いた設定から読み直せ、壊れていれば閉じた状態から始める', async () => {
    const file = join(dir, 'p1.json');
    const a = await PhoneAccess.load(file);
    await a.setEnabled(true);
    const r = await a.pair('192.168.1.2', a.passphrase);
    const b = await PhoneAccess.load(file);
    assert.ok(b.enabled);
    assert.equal(b.passphrase, a.passphrase);
    assert.ok(b.allows(`aas_phone=${r.ok ? r.token : ''}`));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, '{ broken');
    assert.ok(!(await PhoneAccess.load(file)).enabled);
  });
  test('Cookie の見出しから名前で取り出す', () => {
    assert.equal(readCookie('a=1; aas_phone=xyz; b=2', 'aas_phone'), 'xyz');
    assert.equal(readCookie(undefined, 'aas_phone'), undefined);
  });
});

describe('本体の LAN の口', () => {
  let server: InstanceType<typeof UiServer>;
  let base = '';
  let lan = '';
  before(async () => {
    server = new UiServer({ config: DEFAULT_CONFIG, port: 0, phoneAddresses: ['127.0.0.1'], phonePort: 0 });
    base = (await server.start()).replace(/\/$/, '');
  });
  after(async () => { await server.stop(); });

  const post = (url: string, body: unknown, headers: Record<string, string> = {}) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'manual',
  });

  test('既定は閉じている（LAN には開かない）', async () => {
    const d = await (await fetch(`${base}/api/phone`)).json() as { enabled: boolean; listening: boolean; urls: string[] };
    assert.equal(d.enabled, false);
    assert.equal(d.listening, false);
    assert.deepEqual(d.urls, []);
  });

  test('入れると LAN の口が開き、QR とパスフレーズが出る', async () => {
    const r = await post(`${base}/api/phone`, { enabled: true });
    assert.equal(r.status, 200);
    const d = await (await fetch(`${base}/api/phone`)).json() as { listening: boolean; urls: string[]; passphrase: string; qr: string };
    assert.ok(d.listening);
    assert.match(d.urls[0]!, /^http:\/\/127\.0\.0\.1:\d+\/phone\.html$/);
    assert.match(d.qr, /^<svg [^>]*viewBox=/);
    assert.ok(d.passphrase.length >= 16);
    lan = new URL(d.urls[0]!).origin;
    assert.notEqual(lan, base);
  });

  test('LAN の口では、トークンの無い要求は 401。頁そのものは出る', async () => {
    assert.equal((await fetch(`${lan}/api/events/seq`)).status, 401);
    assert.equal((await post(`${lan}/api/send`, { text: 'hi' })).status, 401);
    assert.equal((await fetch(`${lan}/phone.html`)).status, 200);
    assert.equal((await fetch(`${lan}/manifest.webmanifest`)).headers.get('content-type')?.startsWith('application/manifest+json'), true);
    const top = await fetch(`${lan}/`, { redirect: 'manual' });
    assert.equal(top.status, 302);
    assert.equal(top.headers.get('location'), '/phone.html');
  });

  test('PC の画面（127.0.0.1 の口）は今までどおりトークンなしで使える', async () => {
    assert.equal((await fetch(`${base}/api/events/seq`)).status, 200);
  });

  test('正しいパスフレーズでトークン（HttpOnly・SameSite=Strict の Cookie）が出て、それで API が通る', async () => {
    const pass = ((await (await fetch(`${base}/api/phone`)).json()) as { passphrase: string }).passphrase;
    const r = await post(`${lan}/api/phone/pair`, { passphrase: pass });
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie') ?? '';
    assert.match(set, /^aas_phone=[A-Za-z0-9_-]{40,};/);
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    const cookie = set.split(';')[0]!;
    assert.equal((await fetch(`${lan}/api/events/seq`, { headers: { cookie } })).status, 200);
    // スマホからは、スマホの設定（パスフレーズを見る・閉じる）に触れない
    assert.equal((await fetch(`${lan}/api/phone`, { headers: { cookie } })).status, 403);
    assert.equal((await post(`${lan}/api/phone`, { enabled: false }, { cookie })).status, 403);
    // よその頁からは、トークンを持っていても断る
    assert.equal((await post(`${lan}/api/send`, { text: 'x' }, { cookie, origin: 'http://evil.example' })).status, 403);
    // 作り直すと、渡したトークンは効かない
    assert.equal((await post(`${base}/api/phone/regenerate`, {})).status, 200);
    assert.equal((await fetch(`${lan}/api/events/seq`, { headers: { cookie } })).status, 401);
  });

  test('違うパスフレーズは 401 で、続けば 429（正しいパスフレーズでも）', async () => {
    const pass = ((await (await fetch(`${base}/api/phone`)).json()) as { passphrase: string }).passphrase;
    for (let i = 0; i < FAILS_PER_ADDRESS; i++) assert.equal((await post(`${lan}/api/phone/pair`, { passphrase: 'aaaa-bbbb-cccc-dddd' })).status, 401);
    const r = await post(`${lan}/api/phone/pair`, { passphrase: pass });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal((await post(`${lan}/api/phone/pair`, {})).status, 429);
  });

  test('切ると LAN の口が閉じる', async () => {
    assert.equal((await post(`${base}/api/phone`, { enabled: false })).status, 200);
    const d = await (await fetch(`${base}/api/phone`)).json() as { listening: boolean };
    assert.equal(d.listening, false);
    await assert.rejects(fetch(`${lan}/phone.html`, { signal: AbortSignal.timeout(5000) }));
  });
});

describe('公の住所', () => {
  test('公の住所を渡されても開けず、わけを言う', async () => {
    const server = new UiServer({ config: DEFAULT_CONFIG, port: 0, phoneAddresses: ['8.8.8.8'], phonePort: 0 });
    const base = (await server.start()).replace(/\/$/, '');
    try {
      const r = await fetch(`${base}/api/phone`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
      const d = await r.json() as { listening: boolean; problem: string; urls: string[] };
      assert.equal(d.listening, false);
      assert.deepEqual(d.urls, []);
      assert.match(d.problem, /公の住所には開けません: 8\.8\.8\.8/);
    } finally {
      await fetch(`${base}/api/phone`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
      await server.stop();
    }
  });
});
