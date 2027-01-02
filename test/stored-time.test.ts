/**
 * 覚えた時刻を「今との差」だけで比べる所を見張る。
 *
 * 機械の時計は戻る（進んでいた時計を直す、時刻を合わせ直す、別の OS から起こし直す）。戻ると、覚えた時刻が今より先になり、
 * 今との差が負になる。差だけを見ていると、負の差を「まだ新しい」と数え続ける。フィードを取り直さない、読めなかった置き方を
 * 避け続ける、スマホを締め出し続ける、がこれで起きた（docs/reports/bugs.md の B-107 から B-113）。
 *
 * ここは、src の中の「今 - 覚えた時刻 を、長さと比べる」形の行を全部拾い、扱いを決めた所の表と突き合わせる。
 * 表に無い行が増えたら落ちる。足す人は、覚えた時刻が今より先のときにどうなるかを決め、その所の試験を書いてから、表に足す。
 * 差を、その場では比べない書き方（変数に入れる・関数に渡す・見せる）も拾う。困ったときの報告が、差を変数に入れてから比べていて、
 * 表から漏れた（B-118）。「覚えた時刻 + 長さ を、今と比べる」書き方は、src に無いことを見る（今との差の形に直して、表で扱いを決める）。
 *
 * 経過（動いている間に、どれだけ経ったか）は、覚えを残さない変数どうしの差でも、機械の時計で数えると、時計が戻った分だけ遅れる。
 * 黙っている間の合図が止まり、停滞の見張りと持ち時間が延び、取得の進み具合が止まって見えた（B-114）。時計が進んだときは、
 * 動いているものを時間切れにする。経過は、単調な時計（`steadyNow()`。画面の側と providers は `performance.now()`）で数える。
 * 機械の時計を、その場で引く・足す・比べる所は、覚えた時刻（ファイルの時刻、残した記録の時刻、相手が言った日時）と比べる所だけに限る。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** 覚えた時刻が今より先のときの扱い。 */
type Handling =
  /** 古いと見る。同じ行で、覚えた時刻が今より先かを見ている（`今 >= 覚えた時刻` か `今 < 覚えた時刻`）。 */
  | { how: 'old' }
  /** 今の時刻に書き直してから比べる。書き直している所を、ファイルと形で指す。 */
  | { how: 'now'; where: string; shape: RegExp }
  /** 消すかどうかを決める所。今より先の時刻は新しいと数えるので、消さない側に倒れる。 */
  | { how: 'keeps' }
  /** 動いている間の経過。単調な時計で数える。時刻を取る形（`sets`）が在り、機械の時計で取る形（`never`）が無い。 */
  | { how: 'steady'; sets: RegExp; never: RegExp }
  /** 差を、その場では比べない所。今より先のときの扱いを決めている形（`shape`）が、同じファイルに在る。 */
  | { how: 'elsewhere'; shape: RegExp; why: string };

/** ひとりで考える側（src/harness/idle.ts）は、選ぶ前に、今より先の時刻を今に書き直す。 */
const IDLE: Handling = { how: 'now', where: 'src/harness/idle.ts', shape: /this\.#clampToNow\(ctx\.now\)/ };

/** 「ファイル: 覚えた時刻の式」ごとの扱い。 */
const HANDLED: Record<string, Handling> = {
  'src/agent/baseline.ts: remembered.at': { how: 'old' },
  'src/agent/baseline.ts: e.at': { how: 'old' },
  'src/agent/project-rules.ts: this.#checkedAt': { how: 'old' },
  'src/extensions/ideas/feeds.ts: cache.fetchedAt': { how: 'old' },
  'src/runtime/machine.ts: got.detectedAt': { how: 'old' },
  'src/runtime/machine.ts: recent.at': { how: 'old' },
  'src/runtime/placement-history.ts: at': { how: 'old' },
  'src/ui/web/panels.js: at': { how: 'old' },
  'src/ui/phone.ts: t': { how: 'now', where: 'src/ui/phone.ts', shape: /Math\.min\(t, now\)/ },
  'src/harness/idle.ts: s.at': IDLE,
  'src/harness/idle.ts: this.#lastThoughtAt': IDLE,
  'src/harness/idle.ts: stat.lastRunAt': IDLE,
  'src/harness/idle-modes.ts: ctx.lastRunAt': IDLE,
  'src/runtime/cleanup.ts: s.mtimeMs': { how: 'keeps' },
  'src/runtime/cleanup.ts: part.mtimeMs': { how: 'keeps' },
  'src/runtime/cleanup.ts: since': { how: 'keeps' },
  'src/runtime/cleanup.ts: f.at': { how: 'keeps' },
  'src/runtime/head-store.ts: times[i]!': { how: 'keeps' },
  'src/ui/attachments.ts: s.mtimeMs': { how: 'keeps' },
  'src/ui/web/panels.js: got.at': { how: 'keeps' },
  // 最後に変えた時刻は、残した記録の時刻（前に流した時刻）と比べるので、機械の時計のまま。渡す側（セッション）が、今より先なら今に書き直す
  'src/harness/idle-modes.ts: ctx.lastChangeAt': { how: 'now', where: 'src/core/session.ts', shape: /if \(this\.#lastChangeAt > now\) this\.#lastChangeAt = now;/ },
  // 錠: 覚えたずれを使い続ける長さと、同じ錠を見続けた長さ
  'src/core/file-lock.ts: known.at': { how: 'steady', sets: /skews\.set\(dir, \{ skew, drift, at: steadyNow\(\) \}\)/, never: /skews\.set\([^)]*Date\.now\(\)/ },
  'src/core/file-lock.ts: seen.since': { how: 'steady', sets: /watched\.set\(lock, \{ id, since: steadyNow\(\) \}\)/, never: /watched\.set\([^)]*Date\.now\(\)/ },
  'src/cli/ui.ts: openedAt': { how: 'steady', sets: /const openedAt = steadyNow\(\);/, never: /openedAt = Date\.now\(\)/ },
  'src/harness/loop.ts: startedAt': { how: 'steady', sets: /const startedAt = steadyNow\(\);/, never: /startedAt = Date\.now\(\)/ },
  'src/providers/openai-compatible.ts: lastDeltaAt': { how: 'steady', sets: /let lastDeltaAt = performance\.now\(\);/, never: /lastDeltaAt = Date\.now\(\)/ },
  'src/runtime/inproc.ts: wroteAt': { how: 'steady', sets: /let wroteAt = steadyNow\(\);/, never: /wroteAt = Date\.now\(\)/ },
  'src/runtime/model-install.ts: lastAt': { how: 'steady', sets: /const now = steadyNow\(\);\s*if \(now - lastAt >= 1500\)/, never: /const now = Date\.now\(\);\s*if \(now - lastAt/ },
  'src/ui/server.ts: kept.at': { how: 'steady', sets: /#placementMachineAt = \{ at: steadyNow\(\),/, never: /#placementMachineAt = \{ at: Date\.now\(\)/ },
  'src/ui/web/panels.js: v.at': { how: 'steady', sets: /refused\.set\(p\.id, \{ text: why, at: performance\.now\(\) \}\)/, never: /refused\.set\([^)]*Date\.now\(\)/ },
  'src/ui/web/panels.js: thinkSaid.at': { how: 'steady', sets: /thinkSaid = \{ text: got\.error, at: performance\.now\(\) \}/, never: /thinkSaid = \{[^}]*Date\.now\(\)/ },
  // 差を、その場では比べない所（変数に入れる・関数に渡す・見せる）
  'src/agent/code-index.ts: this.#walkedAt': { how: 'elsewhere', shape: /since >= 0 && since < minGapMs/, why: '差が負（時計が戻った）なら、続けざまと見ずに歩き直す' },
  'src/cli/report.ts: best.mtime': { how: 'elsewhere', shape: /if \(st\.mtimeMs - now > maxAgeMs\) continue;/, why: '今より大きく先の時刻の結果は、選ぶ前に外す（少しだけ先は、差を 0 に丸める）' },
  'src/memory/memory.ts: e.seenAt': { how: 'elsewhere', shape: /if \(e\.seenAt > now\) e\.seenAt = now;/, why: '読み込むときに、今より先の時刻を今に書き直す（数える所でも、負の差を 0 に丸める）' },
  'src/harness/builtin-rules.ts: was': { how: 'elsewhere', shape: /const now = countCases\(content\);/, why: '時刻ではない（テストの件数の、前と後）' },
  'src/runtime/model-install.ts: began': { how: 'steady', sets: /const began = steadyNow\(\);/, never: /const began = Date\.now\(\)/ },
  'src/runtime/warm-pool.ts: e.lastUsedAt': { how: 'steady', sets: /lastUsedAt: steadyNow\(\),/, never: /lastUsedAt(?:: | = )Date\.now\(\)/ },
};

/** 「今 - 覚えた時刻」を、そのまま長さと比べている形。 */
const SHAPE = /(?:\bnow|[nN]ow\(\))\s*-\s*((?:this\.)?[#\w$.!?[\]]+)\s*\)?\s*(?:<=?|>=?)(?!=)/g;

interface Hit { key: string; file: string; line: number; text: string; guarded: boolean }

function hitsIn(file: string, text: string): Hit[] {
  const out: Hit[] = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(SHAPE)) {
      const stored = m[1]!;
      // 同じ行で、覚えた時刻をもう 1 回、今と比べているか（今より先かを見ているか）
      const again = new RegExp(`(?:>=|<)\\s*${stored.replace(/[.*+?^${}()|[\]\\#$]/g, '\\$&')}(?![\\w.])`);
      out.push({ key: `${file}: ${stored}`, file, line: i + 1, text: line.trim(), guarded: again.test(line) });
    }
  });
  return out;
}

/** src の中の、プログラムのファイル（名前は、リポジトリの根から）。 */
function sources(): Array<{ file: string; text: string }> {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|js|mjs)$/.test(e.name)) files.push(p);
    }
  };
  walk(join(root, 'src'));
  return files.sort().map((f) => ({ file: relative(root, f).split(sep).join('/'), text: readFileSync(f, 'utf8') }));
}

function hitsInSources(): Hit[] {
  return sources().flatMap((s) => hitsIn(s.file, s.text));
}

/** 機械の時計の「今」（`now`・`ctx.now` などの変数と欄、`Date.now()`、`this.#now()`）。単調な時計（`steadyNow()`・`performance.now()`）は入れない。 */
const WALL_NOW = String.raw`(?:Date\.now\(\)|this\.#now\(\)|(?<![\w$#.])(?:[\w$]+\.)*now\b(?!\())`;

/** 「今 - 覚えた時刻」を、その場では比べない形（変数に入れる・関数に渡す・見せる）。比べる形は `SHAPE` が拾う。 */
const LATER = new RegExp(String.raw`${WALL_NOW}\s*-\s*((?:this\.)?[#\w$.!?[\]]+)(?![#\w$.!?[\](])(?!\s*\)?\s*(?:<=?|>=?)(?!=))`, 'g');

/** 「覚えた時刻 + 長さ」を、今と比べる形。今との差の形で書けば、上の表で扱いを決められるので、この形では書かない。 */
const SUMS = [
  new RegExp(String.raw`[#\w$.!?[\])]+\s*\+\s*[#\w$.!?[\]()*/ ]+?\s*(?:<=?|>=?)(?!=)\s*${WALL_NOW}`, 'g'),
  new RegExp(String.raw`${WALL_NOW}\s*(?:<=?|>=?)(?!=)\s*[#\w$.!?[\]()]+\s*\+`, 'g'),
];

/** 注釈だけの行を除き、行の終わりの注釈を落とした、プログラムの行（行番号つき）。 */
function codeLines(text: string): Array<{ line: number; code: string; text: string }> {
  const out: Array<{ line: number; code: string; text: string }> = [];
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) return;
    out.push({ line: i + 1, code: raw.replace(/\/\/.*$/, ''), text: t });
  });
  return out;
}

function laterHitsIn(file: string, text: string): Hit[] {
  return codeLines(text).flatMap(({ line, code, text: shown }) => [...code.matchAll(LATER)]
    .map((m) => ({ key: `${file}: ${m[1]!}`, file, line, text: shown, guarded: false })));
}

function sumHitsIn(file: string, text: string): string[] {
  return codeLines(text).flatMap(({ line, code, text: shown }) => SUMS.some((re) => { re.lastIndex = 0; return re.test(code); }) ? [`${file}:${line} ${shown}`] : []);
}

/** 機械の時計（`Date.now()`）を、その場で引く・足す・比べる形。経過を数える書き方（今との差、今に長さを足した期限）を拾う。 */
const WALL_AFTER = /Date\.now\(\)\s*(?:[-+]|[<>]=?)\s*([\w$#.(]+)/g;
const WALL_BEFORE = /([\w$#.)\]]+)\s*(?:-|[<>]=?)\s*Date\.now\(\)/g;

/** 機械の時計と、その場で比べてよい所（覚えた時刻・相手が言った日時と比べる所）と、その訳。 */
const WALL: Record<string, string> = {
  'src/core/file-lock.ts: Date.now() - (await': 'フォルダの時計と、この機械の時計のずれを測る（置いたファイルの時刻と比べる）',
  'src/core/file-lock.ts: Date.now() - steadyNow(': '機械の時計と単調な時計の差。この機械の時計が合わせ直されたのに気づくために見る（差そのものは、長さに使わない）',
  'src/core/file-lock.ts: Date.now() - Number(held.mtimeMs': '錠のファイルの時刻と比べる（落ちたプロセスが残した錠か）',
  'src/runtime/head-store.ts: Date.now() - times': '途中で止まって残ったファイルの時刻と比べる（上の表の times[i]!。消さない側に倒れる）',
  'src/ui/server.ts: Date.now() - (steadyNow(': '立ち上げた時刻を、今の機械の時計で言い直す（今から、立ち上げてからの長さを引く）',
  'src/providers/errors.ts: at - Date.now()': '相手が言った日時（Retry-After）まで、どれだけ待つか',
  'src/ui/web/panels.js: Date.now() - Date.parse(iso': '本体が残した時刻から、どれだけ経ったかを見せる',
  'src/ui/web/panels.js: Date.now() - got.at': '預かった直しの時刻と比べる（上の表の got.at。消さない側に倒れる）',
};

function wallHitsIn(file: string, text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) continue; // 注釈だけの行
    const code = line.replace(/\/\/.*$/, '');
    for (const re of [WALL_AFTER, WALL_BEFORE]) for (const m of code.matchAll(re)) out.push(`${file}: ${m[0].replace(/\s+/g, ' ')}`);
  }
  return out;
}

test('今との差で比べる所は、どれも、覚えた時刻が今より先のときの扱いを決めてある', () => {
  const found = hitsInSources();
  const unlisted = found.filter((h) => !(h.key in HANDLED)).map((h) => `${h.file}:${h.line} ${h.text}`);
  assert.deepEqual(unlisted, [], '表に無い所が増えた。時計が戻って、覚えた時刻が今より先になったときにどうなるかを決め、その所の試験を書いてから、表（HANDLED）に足す');
  const later = sources().flatMap((s) => laterHitsIn(s.file, s.text));
  const keys = new Set([...found, ...later].map((h) => h.key));
  assert.deepEqual(Object.keys(HANDLED).filter((k) => !keys.has(k)), [], '表に在るが、もう無い所。表から外す');
});

test('今との差を、その場では比べない所（変数に入れる・関数に渡す・見せる）も、どれも扱いを決めてある', () => {
  const later = sources().flatMap((s) => laterHitsIn(s.file, s.text));
  const unlisted = later.filter((h) => !(h.key in HANDLED)).map((h) => `${h.file}:${h.line} ${h.text}`);
  assert.deepEqual(unlisted, [], '表に無い所が増えた。差を変数に入れてから比べる所も、覚えた時刻が今より先になったときにどうなるかを決め、その所の試験を書いてから、表（HANDLED）に足す');
  for (const [key, h] of Object.entries(HANDLED)) {
    if (h.how !== 'elsewhere') continue;
    assert.match(readFileSync(join(root, key.slice(0, key.indexOf(': '))), 'utf8'), h.shape, `${key}: 扱いを決めている形が無い（${h.why}）`);
  }
});

test('「覚えた時刻 + 長さ」を今と比べる書き方は、src に無い（今との差の形で書いて、表で扱いを決める）', () => {
  assert.deepEqual(sources().flatMap((s) => sumHitsIn(s.file, s.text)), [], '覚えた時刻に長さを足して、今と比べている。時計が戻ると、戻った分だけ期限が延びる。今との差の形に直す');
});

test('古いと見ると決めた所は、同じ行で、覚えた時刻が今より先かを見ている', () => {
  const bare = hitsInSources().filter((h) => HANDLED[h.key]?.how === 'old' && !h.guarded);
  assert.deepEqual(bare.map((h) => `${h.file}:${h.line} ${h.text}`), [], '今との差だけで比べている（時計が戻ると、新しいと数え続ける）');
});

test('今の時刻に書き直すと決めた所は、書き直している形が、指したファイルに在る', () => {
  for (const [key, h] of Object.entries(HANDLED)) {
    if (h.how !== 'now') continue;
    assert.match(readFileSync(join(root, h.where), 'utf8'), h.shape, `${key}: ${h.where} に、今より先の時刻を今に書き直す形が無い`);
  }
});

test('拾い方は、差だけで比べる行を拾い、今より先かを見ている行と見分ける（拾えていないのに通る、を防ぐ）', () => {
  const bare = hitsIn('x.ts', '    if (this.#now() - cache.fetchedAt < STALE_MS) return;');
  assert.deepEqual(bare.map((h) => [h.key, h.guarded]), [['x.ts: cache.fetchedAt', false]]);
  const guarded = hitsIn('x.ts', '    if (now >= cache.fetchedAt && now - cache.fetchedAt < STALE_MS) return;');
  assert.deepEqual(guarded.map((h) => [h.key, h.guarded]), [['x.ts: cache.fetchedAt', true]]);
  const other = hitsIn('x.ts', '    if (!e || now < e.at || now - e.at >= this.#maxAgeMs) return undefined;');
  assert.deepEqual(other.map((h) => [h.key, h.guarded]), [['x.ts: e.at', true]]);
  assert.deepEqual(hitsIn('x.js', '      return Date.now() - got.at > KEEP_MS;').map((h) => h.key), ['x.js: got.at']);
  assert.deepEqual(hitsIn('x.ts', '  const left = Math.ceil((gap - (ctx.now - at)) / 60_000);'), [], '比べていない引き算を拾った');
});

test('経過を数えると決めた所は、単調な時計で時刻を取り、機械の時計の差では比べていない', () => {
  const found = hitsInSources();
  for (const [key, h] of Object.entries(HANDLED)) {
    if (h.how !== 'steady') continue;
    const text = readFileSync(join(root, key.slice(0, key.indexOf(': '))), 'utf8');
    assert.match(text, h.sets, `${key}: 単調な時計で時刻を取る形が無い`);
    assert.doesNotMatch(text, h.never, `${key}: 機械の時計で時刻を取っている`);
    const wall = found.filter((x) => x.key === key && x.text.includes('Date.now()'));
    assert.deepEqual(wall.map((x) => `${x.file}:${x.line} ${x.text}`), [], `${key}: 機械の時計の差で比べている`);
  }
});

test('機械の時計を、その場で引く・足す・比べる所は、覚えた時刻と比べる所だけ（経過は、単調な時計で数える）', () => {
  const found = [...new Set(sources().flatMap((s) => wallHitsIn(s.file, s.text)))];
  assert.deepEqual(found.filter((k) => !(k in WALL)), [], '経過を、機械の時計の差で数えている（時計が戻ると、戻った分だけ遅れる）。steadyNow()（画面の側と providers は performance.now()）で数える。覚えた時刻と比べる所なら、今より先のときの扱いを決めてから、表（WALL）に足す');
  assert.deepEqual(Object.keys(WALL).filter((k) => !found.includes(k)), [], '表に在るが、もう無い所。表から外す');
});

test('機械の時計の拾い方は、差と期限の形を拾い、時刻を取るだけの行と注釈は拾わない', () => {
  assert.deepEqual(wallHitsIn('x.ts', '    if (Date.now() - startedAt > budget) {'), ['x.ts: Date.now() - startedAt']);
  assert.deepEqual(wallHitsIn('x.ts', '    const deadline = Date.now() + timeoutMs;'), ['x.ts: Date.now() + timeoutMs']);
  assert.deepEqual(wallHitsIn('x.ts', '    if (Date.now() >= deadline) throw new Error();'), ['x.ts: Date.now() >= deadline']);
  assert.deepEqual(wallHitsIn('x.ts', '  return Math.max(0, at - Date.now());'), ['x.ts: at - Date.now()']);
  assert.deepEqual(wallHitsIn('x.ts', '  nextThought(now = Date.now()): Promise<Decision> {'), []);
  assert.deepEqual(wallHitsIn('x.ts', '  #now: () => number = () => Date.now();'), []);
  assert.deepEqual(wallHitsIn('x.ts', '    this.#loading = { ref, began: Date.now() };'), []);
  assert.deepEqual(wallHitsIn('x.ts', '    // Date.now() - began と書いていた'), []);
});


test('その場では比べない差の拾い方は、変数に入れる・渡す・見せる形を拾い、比べる形と、単調な時計の差と、注釈は拾わない', () => {
  const keys = (line: string): string[] => laterHitsIn('x.ts', line).map((h) => h.key);
  assert.deepEqual(keys('  const ageMs = now - best.mtime;'), ['x.ts: best.mtime']);
  assert.deepEqual(keys('    const ageDays = Math.max(0, now - e.seenAt) / DAY;'), ['x.ts: e.seenAt']);
  assert.deepEqual(keys('  const left = Math.ceil((gap - (ctx.now - this.#lastThoughtAt)) / 60_000);'), ['x.ts: this.#lastThoughtAt']);
  assert.deepEqual(keys('    report({ ageMs: this.#now() - entry.at });'), ['x.ts: entry.at']);
  assert.deepEqual(keys('    const waited = Date.now() - opts.since;'), ['x.ts: opts.since']);
  assert.deepEqual(keys('    if (now - cache.fetchedAt < STALE_MS) return;'), [], '比べる形は、もう一つの拾い方（SHAPE）が拾う');
  assert.deepEqual(keys('    const took = steadyNow() - began;'), [], '単調な時計の差を拾った');
  assert.deepEqual(keys('    const ms = Math.round(performance.now() - t0);'), [], '単調な時計の差を拾った');
  assert.deepEqual(keys('    // const ageMs = now - best.mtime; と書いていた'), []);
});

test('「覚えた時刻 + 長さ」を今と比べる形の拾い方は、どちらの向きも拾い、今との差の形と、単調な時計の期限は拾わない', () => {
  const hit = (line: string): boolean => sumHitsIn('x.ts', line).length > 0;
  assert.equal(hit('    if (cache.fetchedAt + STALE_MS > now) return;'), true);
  assert.equal(hit('    if (now < entry.at + this.#maxAgeMs) return entry;'), true);
  assert.equal(hit('    return this.#now() >= e.at + 60 * MINUTE;'), true);
  assert.equal(hit('    if (now >= cache.fetchedAt && now - cache.fetchedAt < STALE_MS) return;'), false);
  assert.equal(hit('    if (steadyNow() >= deadline) throw new Error();'), false);
  assert.equal(hit('    const deadline = steadyNow() + timeoutMs;'), false);
  assert.equal(hit('    for (let i = 0; i + 1 < names.length; i += 1) {'), false);
});
