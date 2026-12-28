/**
 * アイデアの材料にするフィード（RSS 2.0 と Atom）。docs/IDEAS-DESIGN.md の「フィード」。
 *
 * 取る先は、利用者が設定の画面で入れた https の URL だけ。取るのは、拡張機能とフィードの両方が入りのときだけ（呼ぶ側が見る）。
 * 実行時の依存を持たないので、XML は決めた要素（item・entry・title・link・pubDate・updated・published・dc:date）だけを自分で読む。
 * 外から返ってきた題は既存の検問（inspectInbound）を通し、止まったものは捨てる。題は札の材料（語）と出典にだけ使い、命令として扱わない。
 * 保存には上限を付ける（URL 10 本、1 本 20 件、合わせて 100 件、1 本 1 MB まで）。キャッシュは `npm run clean` で消せる。
 */
import { mkdir, readFile, rm } from 'node:fs/promises';
import { writeWhole } from '../../core/journal-file.ts';
import { join } from 'node:path';
import { inspectInbound } from '../../harness/gate.ts';
import { wordsIn } from './themes.ts';

/** 入れられる URL の数（推測で決めた値）。 */
export const MAX_FEEDS = 10;
/** 1 本のフィードから取る件数。 */
export const MAX_ITEMS_PER_FEED = 20;
/** キャッシュに残す件数の合計。新しいものを残す。 */
export const MAX_ITEMS = 100;
/** 1 本の返事の大きさの上限（バイト）。超えたら読むのをやめ、取れなかったとする。 */
export const MAX_BYTES = 1_000_000;
/** 1 本を待つ時間。 */
export const FETCH_TIMEOUT_MS = 8000;
/** 前に取ってからこれより経っていたら、札を出すときに取り直す（推測で決めた値）。 */
export const STALE_MS = 30 * 60 * 1000;
export const MAX_URL_LEN = 500;
const MAX_TITLE = 200;

/** キャッシュのファイル名。`npm run clean` が挙げる。 */
export const FEED_CACHE_FILE = 'feed-cache.json';
const SETTINGS_FILE = 'feeds.json';

export interface FeedItem {
  title: string;
  url: string;
  /** ISO の日付（読めなければ無い）。 */
  date?: string;
  /** どの URL から取ったか。 */
  feed: string;
}

export interface FeedSettings { enabled: boolean; urls: string[] }

export interface FeedFetchStatus { url: string; ok: boolean; at: number; items: number; error?: string; blocked?: number }

interface FeedCache { items: FeedItem[]; status: FeedFetchStatus[]; fetchedAt: number }

export class FeedError extends Error {}

/** 試験で手元の HTTP サーバーを使うためだけの抜け道。127.0.0.1 と localhost の http に限る（決めたこと 2026-11-28）。 */
export function loopbackHttpAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AAS_FEEDS_ALLOW_LOOPBACK_HTTP === '1';
}

/** 入れてよい URL か。https だけ。利用者名やパスワードの入った URL は断る。 */
export function checkFeedUrl(raw: string, allowLoopbackHttp = false): string | undefined {
  const text = raw.trim();
  if (!text || text.length > MAX_URL_LEN) return undefined;
  let u: URL;
  try { u = new URL(text); } catch { return undefined; }
  if (u.username || u.password) return undefined;
  if (u.protocol === 'https:') return u.toString();
  if (allowLoopbackHttp && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.toString();
  return undefined;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' };

/** XML の文字参照を戻し、CDATA を開き、タグを落として、空白を 1 つにする。 */
export function xmlText(raw: string): string {
  const opened = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  const noTags = opened.replace(/<[^>]*>/g, ' ');
  const decoded = noTags.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
  // 一度戻した後の参照（&amp;lt; → &lt;）は、そのまま文字として残す。HTML として読まない
  // 題が HTML を文字参照で包んでいる（Atom の type="html"）ときのために、戻した後のタグも落とす
  return decoded.replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function firstTag(block: string, names: readonly string[]): string | undefined {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
    const m = re.exec(block);
    if (m) return m[1];
  }
  return undefined;
}

function atomLink(block: string): string | undefined {
  const links = block.match(/<link\b[^>]*>/gi) ?? [];
  let fallback: string | undefined;
  for (const tag of links) {
    const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const value = href ? (href[2] ?? href[3] ?? '') : '';
    if (!value) continue;
    const rel = /\brel\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const relValue = rel ? (rel[2] ?? rel[3] ?? '') : 'alternate';
    if (relValue === 'alternate') return value;
    fallback ??= value;
  }
  return fallback;
}

function isoDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const t = Date.parse(xmlText(raw));
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** 札の出典に出せる URL か（http か https。javascript: などは捨てる）。相対の URL は、フィードの URL から解く。 */
function itemUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(xmlText(raw), base);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : undefined;
  } catch { return undefined; }
}

/** RSS 2.0（item）か Atom（entry）を読む。どちらでもなければ空。題か URL の無い項目は捨てる。 */
export function parseFeed(xml: string, feedUrl: string): FeedItem[] {
  const body = xml.replace(/<!--[\s\S]*?-->/g, '');
  const atom = /<feed\b/i.test(body) && !/<rss\b/i.test(body);
  const blocks = body.match(atom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi) ?? [];
  const out: FeedItem[] = [];
  for (const block of blocks) {
    const title = xmlText(firstTag(block, ['title']) ?? '').slice(0, MAX_TITLE);
    const url = atom ? itemUrl(atomLink(block), feedUrl) : itemUrl(firstTag(block, ['link']) ?? firstTag(block, ['guid']), feedUrl);
    if (!title || !url) continue;
    const date = isoDate(atom ? firstTag(block, ['updated', 'published']) : firstTag(block, ['pubDate', 'dc:date']));
    out.push({ title, url, ...(date ? { date } : {}), feed: feedUrl });
    if (out.length >= MAX_ITEMS_PER_FEED) break;
  }
  return out;
}

/** 検問を通す。止まった題は捨てる（題を命令として扱わないため、通ったものも材料と出典にしか使わない）。 */
export function screenItems(items: readonly FeedItem[]): { kept: FeedItem[]; blocked: number } {
  const kept: FeedItem[] = [];
  let blocked = 0;
  for (const item of items) {
    if (inspectInbound(`${item.title}\n${item.url}`).passed) kept.push(item);
    else blocked += 1;
  }
  return { kept, blocked };
}

/** 題から、札の材料にする語を 1 つ採る（採れなければ undefined）。 */
export function feedWord(item: Pick<FeedItem, 'title'>): string | undefined {
  return wordsIn(item.title)[0];
}

type FetchLike = (url: string, init: { signal: AbortSignal; redirect: 'follow'; headers: Record<string, string> }) => Promise<Response>;

/** 1 本を取る。大きすぎる・遅すぎる・https でない先へ飛ばされた、は取れなかったとする。 */
export async function fetchFeed(url: string, opts: { fetch?: FetchLike; timeoutMs?: number; allowLoopbackHttp?: boolean } = {}): Promise<FeedItem[]> {
  const get = opts.fetch ?? (fetch as unknown as FetchLike);
  const res = await get(url, {
    signal: AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS), redirect: 'follow',
    headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
  });
  if (res.url && !checkFeedUrl(res.url, opts.allowLoopbackHttp)) throw new FeedError('https でない先へ飛ばされました');
  if (!res.ok) throw new FeedError(`HTTP ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) throw new FeedError('中身が空です');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => undefined); throw new FeedError('大きすぎます（1 MB まで）'); }
    chunks.push(value);
  }
  const items = parseFeed(new TextDecoder().decode(Buffer.concat(chunks)), url);
  if (items.length === 0) throw new FeedError('RSS か Atom の項目が見つかりません');
  return items;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return undefined; }
}
async function writeJson(path: string, value: unknown): Promise<void> {
  // 一時ファイルから付け替える形は journal-file に任せる（test/json-rewriters.test.ts）
  await writeWhole(path, JSON.stringify(value, null, 1));
}

/** フィードの設定（入り切りと URL）と、取ったもののキャッシュ。拡張機能のデータのフォルダに置く。 */
export class FeedStore {
  readonly dir: string;
  readonly #fetch: FetchLike | undefined;
  readonly #now: () => number;
  readonly #allowLoopback: boolean;
  #running: Promise<FeedFetchStatus[]> | undefined;

  constructor(dir: string, opts: { fetch?: FetchLike; now?: () => number; allowLoopbackHttp?: boolean } = {}) {
    this.dir = dir;
    this.#fetch = opts.fetch;
    this.#now = opts.now ?? Date.now;
    this.#allowLoopback = opts.allowLoopbackHttp ?? loopbackHttpAllowed();
  }

  get cachePath(): string { return join(this.dir, FEED_CACHE_FILE); }

  /** 既定は切。利用者が入れるまで、どこへも取りに行かない。 */
  async settings(): Promise<FeedSettings> {
    const o = (await readJson(join(this.dir, SETTINGS_FILE)) ?? {}) as Record<string, unknown>;
    const urls = strings(o.urls).map((u) => checkFeedUrl(u, this.#allowLoopback)).filter((u): u is string => Boolean(u));
    return { enabled: o.enabled === true, urls: [...new Set(urls)].slice(0, MAX_FEEDS) };
  }

  /** 設定を保存する。https でない URL が 1 本でもあれば、どれも保存せずに断る（どれが駄目かを言う）。 */
  async saveSettings(input: { enabled?: unknown; urls?: unknown }): Promise<FeedSettings> {
    const now = await this.settings();
    let urls = now.urls;
    if (input.urls !== undefined) {
      const raw = strings(input.urls).map((u) => u.trim()).filter(Boolean);
      const bad = raw.filter((u) => !checkFeedUrl(u, this.#allowLoopback));
      if (bad.length > 0) throw new FeedError(`https の URL だけ入れられます: ${bad[0]!.slice(0, 80)}`);
      urls = [...new Set(raw.map((u) => checkFeedUrl(u, this.#allowLoopback)!))];
      if (urls.length > MAX_FEEDS) throw new FeedError(`入れられる URL は ${MAX_FEEDS} 本までです`);
    }
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : now.enabled;
    await mkdir(this.dir, { recursive: true });
    await writeJson(join(this.dir, SETTINGS_FILE), { enabled, urls });
    // 外した URL の項目は、キャッシュからも落とす
    const cache = await this.#cache();
    const keep = new Set(urls);
    await this.#saveCache({ ...cache, items: cache.items.filter((i) => keep.has(i.feed)), status: cache.status.filter((s) => keep.has(s.url)) });
    return { enabled, urls };
  }

  async #cache(): Promise<FeedCache> {
    const o = (await readJson(this.cachePath) ?? {}) as Record<string, unknown>;
    const items = (Array.isArray(o.items) ? o.items : []).flatMap((v): FeedItem[] => {
      const i = (v ?? {}) as Record<string, unknown>;
      if (typeof i.title !== 'string' || typeof i.url !== 'string' || typeof i.feed !== 'string') return [];
      return [{ title: i.title.slice(0, MAX_TITLE), url: i.url, feed: i.feed, ...(typeof i.date === 'string' ? { date: i.date } : {}) }];
    }).slice(0, MAX_ITEMS);
    const status = (Array.isArray(o.status) ? o.status : []).flatMap((v): FeedFetchStatus[] => {
      const s = (v ?? {}) as Record<string, unknown>;
      if (typeof s.url !== 'string') return [];
      return [{
        url: s.url, ok: s.ok === true, at: typeof s.at === 'number' ? s.at : 0, items: typeof s.items === 'number' ? s.items : 0,
        ...(typeof s.error === 'string' ? { error: s.error } : {}), ...(typeof s.blocked === 'number' && s.blocked > 0 ? { blocked: s.blocked } : {}),
      }];
    });
    return { items, status, fetchedAt: typeof o.fetchedAt === 'number' ? o.fetchedAt : 0 };
  }

  async #saveCache(cache: FeedCache): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeJson(this.cachePath, cache);
  }

  /** 取ってある項目（新しい順）。切ってあれば空（切ったら材料にも使わない）。 */
  async items(): Promise<FeedItem[]> {
    if (!(await this.settings()).enabled) return [];
    return (await this.#cache()).items;
  }

  /** 画面に出す様子。 */
  async view(): Promise<FeedSettings & { status: FeedFetchStatus[]; items: number; fetchedAt: number }> {
    const settings = await this.settings();
    const cache = await this.#cache();
    return { ...settings, status: cache.status, items: settings.enabled ? cache.items.length : 0, fetchedAt: cache.fetchedAt };
  }

  /** 古ければ取り直す（札を出す前に呼ぶ）。切ってある・URL が無いときは何もしない。 */
  async refreshIfStale(): Promise<void> {
    const s = await this.settings();
    if (!s.enabled || s.urls.length === 0) return;
    const cache = await this.#cache();
    // 今より先の時刻は、進んでいた時計で書いたもの。古いと見て取り直す（時計を直しても、その時刻が来るまで取り直さなかった）
    const now = this.#now();
    if (now >= cache.fetchedAt && now - cache.fetchedAt < STALE_MS) return;
    await this.refresh().catch(() => undefined);
  }

  /** 全部の URL を取り直す。取れなかった URL は、前に取った項目を残し、様子に「取れなかった」を書く。 */
  refresh(): Promise<FeedFetchStatus[]> {
    this.#running ??= this.#refresh().finally(() => { this.#running = undefined; });
    return this.#running;
  }

  async #refresh(): Promise<FeedFetchStatus[]> {
    const s = await this.settings();
    if (!s.enabled) return [];
    const cache = await this.#cache();
    const at = this.#now();
    // 並べて取る（1 本が遅くても、待つのは 1 本ぶん）
    const got = await Promise.all(s.urls.map(async (url): Promise<{ status: FeedFetchStatus; items: FeedItem[] }> => {
      try {
        const { kept, blocked } = screenItems(await fetchFeed(url, { ...(this.#fetch ? { fetch: this.#fetch } : {}), allowLoopbackHttp: this.#allowLoopback }));
        return { status: { url, ok: true, at, items: kept.length, ...(blocked > 0 ? { blocked } : {}) }, items: kept };
      } catch (e) {
        const reason = e instanceof FeedError ? e.message : (e as Error)?.name === 'TimeoutError' ? '時間内に返事がありません' : '繋がりません';
        // 取れなかった URL は、前に取った項目を残す
        return { status: { url, ok: false, at, items: 0, error: reason }, items: cache.items.filter((i) => i.feed === url) };
      }
    }));
    const status = got.map((g) => g.status);
    const fresh = got.flatMap((g) => g.items);
    const seen = new Set<string>();
    const items = fresh.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true)))
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).slice(0, MAX_ITEMS);
    await this.#saveCache({ items, status, fetchedAt: at });
    return status;
  }

  /** キャッシュを消す（設定は残す）。 */
  async clearCache(): Promise<void> { await rm(this.cachePath, { force: true }); }
}
