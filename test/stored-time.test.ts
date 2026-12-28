/**
 * 覚えた時刻を「今との差」だけで比べる所を見張る。
 *
 * 機械の時計は戻る（進んでいた時計を直す、時刻を合わせ直す、別の OS から起こし直す）。戻ると、覚えた時刻が今より先になり、
 * 今との差が負になる。差だけを見ていると、負の差を「まだ新しい」と数え続ける。フィードを取り直さない、読めなかった置き方を
 * 避け続ける、スマホを締め出し続ける、がこれで起きた（docs/reports/bugs.md の B-107 から B-113）。
 *
 * ここは、src の中の「今 - 覚えた時刻 を、長さと比べる」形の行を全部拾い、扱いを決めた所の表と突き合わせる。
 * 表に無い行が増えたら落ちる。足す人は、覚えた時刻が今より先のときにどうなるかを決め、その所の試験を書いてから、表に足す。
 * 拾えるのは、この書き方だけ（差を変数に入れてから比べる書き方と、「覚えた時刻 + 長さ を、今と比べる」書き方は拾えない）。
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
  /** 動いている間の変数どうしの経過。覚えを残さないので、立ち上げ直せば戻る（帳簿の B-114）。 */
  | { how: 'elapsed' };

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
  'src/ui/attachments.ts: s.mtimeMs': { how: 'keeps' },
  'src/ui/web/panels.js: got.at': { how: 'keeps' },
  'src/cli/ui.ts: openedAt': { how: 'elapsed' },
  'src/harness/idle-modes.ts: ctx.lastChangeAt': { how: 'elapsed' },
  'src/harness/loop.ts: startedAt': { how: 'elapsed' },
  'src/providers/openai-compatible.ts: lastDeltaAt': { how: 'elapsed' },
  'src/runtime/inproc.ts: wroteAt': { how: 'elapsed' },
  'src/runtime/model-install.ts: lastAt': { how: 'elapsed' },
  'src/ui/server.ts: kept.at': { how: 'elapsed' },
  'src/ui/web/panels.js: v.at': { how: 'elapsed' },
  'src/ui/web/panels.js: thinkSaid.at': { how: 'elapsed' },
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

function hitsInSources(): Hit[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|js|mjs)$/.test(e.name)) files.push(p);
    }
  };
  walk(join(root, 'src'));
  return files.sort().flatMap((f) => hitsIn(relative(root, f).split(sep).join('/'), readFileSync(f, 'utf8')));
}

test('今との差で比べる所は、どれも、覚えた時刻が今より先のときの扱いを決めてある', () => {
  const found = hitsInSources();
  const unlisted = found.filter((h) => !(h.key in HANDLED)).map((h) => `${h.file}:${h.line} ${h.text}`);
  assert.deepEqual(unlisted, [], '表に無い所が増えた。時計が戻って、覚えた時刻が今より先になったときにどうなるかを決め、その所の試験を書いてから、表（HANDLED）に足す');
  const keys = new Set(found.map((h) => h.key));
  assert.deepEqual(Object.keys(HANDLED).filter((k) => !keys.has(k)), [], '表に在るが、もう無い所。表から外す');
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
