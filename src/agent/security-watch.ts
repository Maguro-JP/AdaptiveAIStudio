/**
 * 脆弱性の見回り — 安全担当（SENTINEL）に渡す事実を、機械が先に数える。
 *
 * 「何か危ない所は無いか」と漠然と訊いても、モデルは一般論を並べる。数えられることは機械が数え、
 * 「この依存のこの版に、この番号の既知の脆弱性がある」「このファイルのこの行に鍵の形がある」と渡す。
 * モデルは、それが実際にこの場所でどう効くかを確かめるところから始める。
 *
 * 見るもの:
 *   1. 依存の棚卸し（package-lock.json・requirements*.txt。版の決まったものだけ）
 *   2. 既知の脆弱性の照会（OSV の querybatch。外へ出るのはここだけ）
 *   3. 秘密の混入（鍵の形。検問所の持ち出しの当てはめをそのまま使う）
 *   4. 危ない呼び出し（eval・new Function・組み立てた文字列を殻に渡す・shell: true）
 *   5. 作業場の外への書き出し（`../`・絶対パス・リクエストの値をそのままパスに）
 *
 * **外へ出る道は、役職に持たせない。**照会は本体がここで一度だけ行う。行き先は許可リストの `api.osv.dev` だけ、
 * 送る中身（依存の名前と版）は持ち出しの検問に、返事は持ち込みの検問に通し、返事から取るのは決まった形の番号だけ。
 * 外から返ってきた文がそのままモデルの指示として読まれる道を作らない。照会をやめる設定（外への道を閉じる・尋ねる）なら照会しない。
 */
import { readFile, stat } from 'node:fs/promises';
import { basename, posix } from 'node:path';
import { workspaceFiles } from './tools/fs.ts';
import { realSafeResolve } from './tools/paths.ts';
import { decodeForReading } from './tools/decode.ts';
import { readBoundedCut, DEFAULT_ALLOWED_HOSTS } from './tools/network.ts';
import { isTestFile } from './test-patterns.ts';
import { Ignores } from './ignore.ts';
import { inspectInbound, inspectOutbound, frameOutside } from '../harness/gate.ts';
import { isAbsent } from '../harness/put-back.ts';

export type Ecosystem = 'npm' | 'PyPI';

export interface DependencyEntry {
  ecosystem: Ecosystem;
  name: string;
  version: string;
  /** どの宣言ファイルから取ったか */
  from: string;
}

export interface Inventory {
  packages: DependencyEntry[];
  /** 版が決まっていないので照会できない依存（`requirements.txt` の `>=` など） */
  unpinned: string[];
  /**
   * 取ってきた場所が公開の場所（registry.npmjs.org・pypi.org）だと分からないので、照会に送らなかった依存（宣言ファイルごとの数）。
   * 名前そのものが社内の物の名前のことがあるので、外へは出さず、ここにも名前を書かない
   */
  withheld: string[];
  /** 見た宣言ファイル */
  manifests: string[];
  /** 在るのに読めなかった宣言ファイルと理由 */
  unreadable: string[];
}

const LOCKFILE = 'package-lock.json';
const REQUIREMENTS = /^requirements[\w.-]*\.txt$/i;

/** PyPI の名前を照会の形に揃える（小文字、`-`・`_`・`.` の並びを `-` 一つに）。 */
export function normalizePyPi(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** 照会に送ってよい npm の registry。ここ以外（社内の registry・git・tarball の URL・手元のファイル）から取った依存は、名前も外へ出さない */
export const NPM_REGISTRY_HOST = 'registry.npmjs.org';
/** 照会に送ってよい版の形（`1.2.3`・`1.2.3-beta.1`）。URL や道が入った「版」は送らない */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * 公開の npm registry の tarball の URL から、本当の名前を取る（`https://registry.npmjs.org/@s/p/-/p-1.0.0.tgz` → `@s/p`）。
 * 別名で入れた包み（`node_modules/foo` の中身が lodash）も、URL は本当の名前を指すので、ここから取れば本当の名前で照会できる。
 * 公開の registry でなければ undefined。
 */
export function publicNpmName(resolved: unknown): string | undefined {
  if (typeof resolved !== 'string') return undefined;
  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.hostname !== NPM_REGISTRY_HOST || url.port !== '' || url.username !== '' || url.password !== '') return undefined;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  return path.match(/^\/((?:@[^/@]+\/)?[^/@][^/]*)\/-\/[^/]+\.tgz$/)?.[1];
}

/**
 * package-lock.json（lockfileVersion 1・2・3）から、入っている依存の名前と版を取る。
 *
 * 照会に送るのは、公開の registry（`registry.npmjs.org`）から取った依存だけ。`resolved` が社内の registry・git・tarball の URL・
 * 手元のファイルなら、名前（`@corp/secret-sdk`）や URL（`git+https://git.corp.example/…`）が社内の情報なので送らない。
 * 送らなかった数は `withheld` に足す（渡されたときだけ）。
 */
export function readLockfile(text: string, from: string, withheld?: { count: number }): DependencyEntry[] {
  const out: DependencyEntry[] = [];
  const hold = (): void => { if (withheld) withheld.count += 1; };
  const data = JSON.parse(text.replace(/^﻿/, '')) as {
    packages?: Record<string, { version?: unknown; link?: unknown; resolved?: unknown }>;
    dependencies?: Record<string, unknown>;
  };
  if (data.packages && typeof data.packages === 'object') {
    for (const [key, entry] of Object.entries(data.packages)) {
      // 根（''）と、作業場の中の包み（workspaces。`node_modules/` を通らない・link）は、入れた依存ではない
      if (key.lastIndexOf('node_modules/') < 0 || !entry || typeof entry !== 'object' || entry.link === true) continue;
      const name = publicNpmName(entry.resolved);
      if (!name || typeof entry.version !== 'string' || !SEMVER.test(entry.version)) { hold(); continue; }
      out.push({ ecosystem: 'npm', name, version: entry.version, from });
    }
    return out;
  }
  // lockfileVersion 1: 入れ子の dependencies。git の依存は version に URL が入る。別名は `npm:本当の名前@版`
  const walk = (deps: Record<string, unknown> | undefined, depth: number): void => {
    if (!deps || typeof deps !== 'object' || depth > 32) return;
    for (const raw of Object.values(deps)) {
      const e = raw as { version?: unknown; resolved?: unknown; dependencies?: Record<string, unknown> };
      const name = publicNpmName(e?.resolved);
      const version = typeof e?.version === 'string' ? e.version.replace(/^npm:(?:@[^/@]+\/)?[^@]+@/, '') : '';
      if (name && SEMVER.test(version)) out.push({ ecosystem: 'npm', name, version, from });
      else hold();
      walk(e?.dependencies, depth + 1);
    }
  };
  walk(data.dependencies, 0);
  return out;
}

/** 照会に送ってよい PyPI の場所 */
const PYPI_HOSTS = new Set(['pypi.org', 'pypi.python.org']);

/** pip の requirements の一行に付く、その依存だけの選択肢（`--hash=sha256:…`・`--config-settings`）を落とす */
function withoutOptions(spec: string): string {
  return spec.replace(/\s+--?[A-Za-z][\s\S]*$/, '').trim();
}

/**
 * pip の requirements の行で使える選択肢（pip の `req_file.py` の SUPPORTED_OPTIONS と SUPPORTED_OPTIONS_REQ。版で増減するので、
 * 24 と今の main の両方の名前）と、値を取るか。pip は行を optparse で読むので、長い名前は一つに決まる頭だけでも通り（`--extra=`）、
 * 短い名前は値を続けて書ける（`-ihttps://…`）。一つの行に幾つも並べてよい
 */
const PIP_LONG: Record<string, boolean> = {
  'index-url': true, 'extra-index-url': true, 'no-index': false, constraint: true, requirement: true, editable: true,
  'find-links': true, 'no-binary': true, 'only-binary': true, 'prefer-binary': false, 'require-hashes': false,
  'no-require-hashes': false, pre: false, 'all-releases': true, 'only-final': true, 'trusted-host': true, 'use-feature': true,
  'global-option': true, hash: true, 'config-settings': true,
};
const PIP_SHORT: Record<string, string> = { i: 'index-url', c: 'constraint', r: 'requirement', e: 'editable', f: 'find-links' };

/** 長い名前の頭から、pip の選択肢の名前を一つに決める。決まらなければ undefined（pip も読めずに止まる） */
function pipLong(name: string): string | undefined {
  if (name in PIP_LONG) return name;
  const hits = Object.keys(PIP_LONG).filter((k) => k.startsWith(name));
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * requirements の選択肢の行を読む。公開の PyPI でない場所を指すか（`--index-url` が pypi.org 以外・`--extra-index-url`・`--no-index`・
 * `--find-links`、読めない選択肢）と、取り込む先（`-r`・`-c`）を返す
 */
function pipOptions(line: string): { privateIndex: boolean; includes: string[] } {
  const words = line.split(/\s+/).filter(Boolean).map((w) => w.replace(/^(['"])(.*)\1$/, '$2'));
  let privateIndex = false;
  const includes: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!;
    let name: string | undefined;
    let value: string | undefined;
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      name = pipLong(eq < 0 ? w.slice(2) : w.slice(2, eq));
      if (eq >= 0) value = w.slice(eq + 1);
    } else if (/^-[A-Za-z]/.test(w)) {
      name = PIP_SHORT[w[1]!];
      if (w.length > 2) value = w.slice(2).replace(/^=/, '');
    } else {
      continue; // 前の選択肢の値（下で飛ばし損ねたもの）
    }
    if (name === undefined) { privateIndex = true; continue; }
    if (PIP_LONG[name] && value === undefined) { value = words[i + 1]; i += 1; }
    if (name === 'requirement' || name === 'constraint') includes.push(value ?? '');
    else if (name === 'index-url') {
      const host = (() => { try { return new URL(value ?? '').hostname; } catch { return ''; } })();
      if (!PYPI_HOSTS.has(host)) privateIndex = true;
    } else if (name === 'extra-index-url' || name === 'no-index' || name === 'find-links') privateIndex = true;
  }
  return { privateIndex, includes };
}

export interface Requirements {
  pinned: DependencyEntry[];
  unpinned: string[];
  /** このファイルだけを見て、照会に送らない数（pypi.org 以外を指すなら pinned の全部） */
  withheld: number;
  /** pypi.org 以外の場所を指す選択肢か、読めない選択肢がある */
  privateIndex: boolean;
  /** `-r`・`-c` で取り込むファイル（書いたままの道） */
  includes: string[];
}

/**
 * requirements.txt から、`==` で版を決めた依存と、決めていない依存の名前を取る。
 *
 * pip-compile --generate-hashes の形（`requests==2.31.0 \` の後ろの行に `--hash=` が続く形、一行に `--hash=` を付けた形）も読む。
 * 行末の `\` は次の行へ続く（pip の requirements の書き方）。
 * 公開の PyPI でない場所を指す選択肢（`--index-url` が pypi.org 以外・`--extra-index-url`・`--no-index`・`--find-links`）があれば、
 * そのファイルの依存はどれが社内の物か分からないので、照会に送らず `withheld` に数える。
 * pip の文書のとおり、これらの選択肢は pip install の一回の全体に効く（`-r` で取り込んだファイル・一緒に渡したファイルにも）。
 * ファイルをまたぐ分は `inventoryDependencies` が `privateIndex` と `includes` で見る。
 */
export function readRequirements(text: string, from: string): Requirements {
  const pinned: DependencyEntry[] = [];
  const unpinned: string[] = [];
  let privateIndex = false;
  const includes: string[] = [];
  // 行の続き（`\` で終わる行）をつなげてから、注釈を落とす
  const lines = text.replace(/\r\n/g, '\n').replace(/\\\n/g, ' ').split('\n');
  for (const raw of lines) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (line.startsWith('-')) {
      const opts = pipOptions(line);
      if (opts.privateIndex) privateIndex = true;
      includes.push(...opts.includes);
      continue;
    }
    // 空行・URL や道で指すものは、名前と版の組にならない
    if (line === '' || /^[a-z][\w+.-]*:\/\//i.test(line) || /^[./\\]/.test(line) || /\s@\s/.test(line)) continue;
    const spec = withoutOptions(line.split(';')[0]!);
    const m = spec.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([A-Za-z0-9][A-Za-z0-9._+!-]*)\s*$/);
    if (m) pinned.push({ ecosystem: 'PyPI', name: normalizePyPi(m[1]!), version: m[2]!, from });
    else {
      const name = spec.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/)?.[1];
      if (name) unpinned.push(`${normalizePyPi(name)}（${from}）`);
    }
  }
  if (privateIndex) return { pinned: [], unpinned, withheld: pinned.length, privateIndex, includes };
  return { pinned, unpinned, withheld: 0, privateIndex, includes };
}

/** 取り込みを辿る上限（ファイルの数）。超えたら、どこを指すか分からないので送らない側に倒す */
const MAX_REQUIREMENT_FILES = 200;

/**
 * requirements のファイルを、一緒に pip install される組に分ける。`-r`・`-c` で取り込む・取り込まれる関係と、同じフォルダに
 * 置いた関係（`pip install -r requirements.txt -r requirements-dev.txt` と一緒に渡すことが多い。私の推測）でつなぐ。
 * 組のどれかが pypi.org 以外を指す・取り込む先を読めない（作業場の外・URL・`${VAR}`・無い）なら、組の全部を照会に送らない。
 * 返すのは、送らないファイル（作業場からの道）の集まり。
 */
async function privateRequirementGroups(root: string, parsed: Map<string, Requirements>): Promise<Set<string>> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const join = (a: string, b: string): void => { parent.set(find(a), find(b)); };
  const bad = new Set<string>();
  const queue = [...parsed.keys()];
  for (const rel of queue) find(rel);
  while (queue.length > 0) {
    const rel = queue.shift()!;
    const r = parsed.get(rel)!;
    if (r.privateIndex) bad.add(rel);
    for (const inc of r.includes) {
      const target = /^[a-z][\w+.-]*:\/\//i.test(inc) || inc.includes('${') || inc === '' || /^(?:[/\\]|[A-Za-z]:)/.test(inc)
        ? undefined : posix.normalize(posix.join(posix.dirname(rel), inc.replace(/\\/g, '/')));
      if (target === undefined || target === '..' || target.startsWith('../')) { bad.add(rel); continue; }
      if (!parsed.has(target)) {
        if (parsed.size >= MAX_REQUIREMENT_FILES) { bad.add(rel); continue; }
        const abs = await realSafeResolve(root, target);
        let text: string | undefined;
        try {
          if (abs) text = await readFile(abs, 'utf8');
        } catch {
          text = undefined;
        }
        if (text === undefined) { bad.add(rel); continue; }
        parsed.set(target, readRequirements(text, target));
        queue.push(target);
      }
      join(rel, target);
    }
  }
  // 同じフォルダの requirements*.txt
  const byDir = new Map<string, string>();
  for (const rel of parsed.keys()) {
    if (!REQUIREMENTS.test(basename(rel))) continue;
    const dir = posix.dirname(rel);
    const first = byDir.get(dir);
    if (first === undefined) byDir.set(dir, rel);
    else join(rel, first);
  }
  const badRoots = new Set([...bad].map(find));
  return new Set([...parsed.keys()].filter((rel) => badRoots.has(find(rel))));
}

/** 作業場の依存を棚卸しする。同じ名前と版は一つにまとめる。読めない宣言ファイルは理由を残して先へ進む。 */
export async function inventoryDependencies(root: string, files?: string[]): Promise<Inventory> {
  const inv: Inventory = { packages: [], unpinned: [], withheld: [], manifests: [], unreadable: [] };
  const listed = files ?? (await workspaceFiles(root)).files;
  const manifests = listed.filter((f) => basename(f) === LOCKFILE || REQUIREMENTS.test(basename(f)));
  const seen = new Set<string>();
  /** 宣言ファイルごとの読んだ結果（requirements は、組を見てから送るかを決める） */
  const read: Array<{ rel: string; got: DependencyEntry[] } | { rel: string; req: Requirements }> = [];
  const parsed = new Map<string, Requirements>();
  for (const rel of manifests) {
    const abs = await realSafeResolve(root, rel);
    if (!abs) continue;
    let text: string;
    try {
      text = await readFile(abs, 'utf8');
    } catch (e) {
      if (!isAbsent(e)) inv.unreadable.push(`${rel}（${e instanceof Error ? e.message : String(e)}）`);
      continue;
    }
    inv.manifests.push(rel);
    try {
      if (basename(rel) === LOCKFILE) {
        const held = { count: 0 };
        read.push({ rel, got: readLockfile(text, rel, held) });
        if (held.count > 0) inv.withheld.push(`${rel} の ${held.count} 件（取ってきた場所が ${NPM_REGISTRY_HOST} ではない・分からない）`);
      } else {
        const req = readRequirements(text, rel);
        parsed.set(rel, req);
        read.push({ rel, req });
      }
    } catch (e) {
      inv.unreadable.push(`${rel}（${e instanceof Error ? e.message : String(e)}）`);
      continue;
    }
  }
  // pip の選択肢は pip install の一回の全体に効くので、一緒に入れるファイルのどれかが pypi.org 以外を指せば、組の全部を送らない
  const privateFiles = await privateRequirementGroups(root, parsed);
  for (const entry of read) {
    let got: DependencyEntry[];
    if ('got' in entry) got = entry.got;
    else {
      const { rel, req } = entry;
      inv.unpinned.push(...req.unpinned);
      if (req.privateIndex) {
        got = [];
        if (req.withheld > 0) inv.withheld.push(`${rel} の ${req.withheld} 件（pypi.org 以外の場所を指している）`);
      } else if (privateFiles.has(rel)) {
        got = [];
        if (req.pinned.length > 0) inv.withheld.push(`${rel} の ${req.pinned.length} 件（一緒に入れるファイル（-r で取り込む・取り込まれる、同じフォルダ）が pypi.org 以外の場所を指すか、取り込む先を読めない）`);
      } else got = req.pinned;
    }
    for (const p of got) {
      const key = `${p.ecosystem}:${p.name}@${p.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      inv.packages.push(p);
    }
  }
  return inv;
}

/** 照会の行き先。許可リスト（`network.allowedHosts`）にこの名前が無ければ照会しない。 */
export const OSV_HOST = 'api.osv.dev';
export const OSV_BATCH_URL = `https://${OSV_HOST}/v1/querybatch`;
/** 一度に送る数。上限は公開の説明に書かれていないので、返事が大きくなりすぎないよう、こちらで区切る（私の推測で決めた数） */
const OSV_BATCH = 500;
/** 返事を読む上限。照会の返事は番号と日付だけなので、これを超えるなら何かがおかしい */
const OSV_MAX_BYTES = 4_000_000;
/**
 * 受け取る番号の形（`GHSA-xxxx-xxxx-xxxx`・`CVE-2021-1234`・`PYSEC-2021-1`・`OSV-2020-484`・`MAL-2024-1`）。
 * この形に合わないものは渡さない（返事の中の文がモデルへ届く道を、番号の形に絞る）
 */
const ADVISORY_ID = /^[A-Z][A-Z0-9]{1,15}-[A-Za-z0-9][A-Za-z0-9._:-]{1,60}$/;

export interface Advisory {
  pkg: DependencyEntry;
  ids: string[];
}

export interface OsvResult {
  /** 照会した依存の数 */
  asked: number;
  advisories: Advisory[];
  /** 照会しなかった理由（設定で外への道を閉じている、など） */
  skipped?: string;
  /** 照会できなかった・途中までしか受け取れなかった理由 */
  error?: string;
  /** 形が合わずに渡さなかった番号の数 */
  dropped?: number;
}

/** 読まない返事の残りを捨てる。捨て損ねても、照会の結果（失敗として返す）は変わらないので、ここで終える。 */
async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // 繋がりが既に切れている。返す結果（照会の失敗）は同じ
  }
}

export interface OsvOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** 照会してよいかを決める設定（セッションの設定と、考えごとの選択肢） */
export interface OsvAccessSetting {
  network?: { enabled?: boolean; allowedHosts?: string[]; timeoutMs?: number };
  /** `agent.approval` */
  approval?: string;
  /** 暇なときの考えごとに外を読ませるか（false で閉じる） */
  approveThinking?: boolean;
}

/**
 * 脆弱性の見回りで、既知の脆弱性を照会してよいか。考えごとの外を読む決まり（セッションの `approve` の network）と揃える:
 * 外への道を閉じている・行き先の許可リストに無い・外へ出るたびに尋ねる設定・考えごとに外を読ませない、のどれかなら照会しない（理由を返す）。
 * 四つの決まりのどれかが抜けると、利用者が閉じたはずの道から外へ出る。
 */
export function osvAccess(setting: OsvAccessSetting, signal?: AbortSignal): OsvOptions | { skipped: string } {
  const net = setting.network ?? {};
  if (net.enabled === false) return { skipped: '設定で外への道を閉じています（network.enabled）' };
  if (!(net.allowedHosts ?? DEFAULT_ALLOWED_HOSTS).includes(OSV_HOST)) {
    return { skipped: `行き先の許可リストに ${OSV_HOST} がありません（network.allowedHosts）` };
  }
  if (setting.approval === 'ask') return { skipped: '外へ出るたびに尋ねる設定です。見回りは尋ねられないので照会していません（agent.approval）' };
  if (setting.approveThinking === false) return { skipped: '暇なときの考えごとに外を読ませない設定です' };
  return { ...(signal ? { signal } : {}), ...(net.timeoutMs !== undefined ? { timeoutMs: net.timeoutMs } : {}) };
}

/**
 * 既知の脆弱性を OSV に照会する（POST /v1/querybatch。返事の並びは問いの並びと同じ）。
 * 繋がらない・断られた・検問で止めた、は `error` で言う。**「見つからなかった」と取り違えない。**
 */
export async function queryOsv(packages: DependencyEntry[], opts: OsvOptions = {}): Promise<OsvResult> {
  const result: OsvResult = { asked: 0, advisories: [] };
  if (packages.length === 0) return result;
  const doFetch = opts.fetchImpl ?? fetch;
  for (let at = 0; at < packages.length; at += OSV_BATCH) {
    const chunk = packages.slice(at, at + OSV_BATCH);
    const body = JSON.stringify({
      queries: chunk.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })),
    });
    // 持ち出しの検問。送るのは名前と版だけのはずだが、宣言ファイルの中身を通すので見る（版の欄に鍵を書いた、など）
    const out = inspectOutbound(body);
    if (!out.passed) return { ...result, error: `送ろうとした中身を検問で止めました（${out.findings.map((f) => f.kind).join('、')}）。照会していません` };
    const signal = AbortSignal.any([
      ...(opts.signal ? [opts.signal] : []),
      AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    ]);
    let text: string;
    try {
      const res = await doFetch(OSV_BATCH_URL, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'AdaptiveAIStudio' },
        body,
        signal,
      });
      if (res.status >= 300 && res.status < 400) {
        await discard(res);
        return { ...result, error: `${OSV_HOST} が別の場所へ飛ばしました（${res.status}）。辿っていません` };
      }
      if (!res.ok) {
        await discard(res);
        return { ...result, error: `${OSV_HOST} が ${res.status} を返しました` };
      }
      const type = res.headers.get('content-type') ?? '';
      if (type !== '' && !/json/i.test(type)) {
        await discard(res);
        return { ...result, error: `${OSV_HOST} の返事が JSON ではありません（${type.split(';')[0]}）` };
      }
      const read = await readBoundedCut(res, OSV_MAX_BYTES, type);
      if (read.cut) return { ...result, error: `${OSV_HOST} の返事が大きすぎるので読み切っていません` };
      text = read.text;
    } catch (e) {
      const why = signal.aborted ? (opts.signal?.aborted ? '止めました' : '時間内に返事がありませんでした') : (e instanceof Error ? e.message : String(e));
      return { ...result, error: `${OSV_HOST} に照会できませんでした（${why}）` };
    }
    // 持ち込みの検問。止まったものは中身を渡さない
    const inbound = inspectInbound(text);
    if (!inbound.passed) return { ...result, error: `${OSV_HOST} の返事を検問で止めました（${inbound.findings.map((f) => f.kind).join('、')}）` };
    let parsed: { results?: Array<{ vulns?: Array<{ id?: unknown }>; next_page_token?: unknown }> };
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ...result, error: `${OSV_HOST} の返事を読めませんでした（JSON として壊れています）` };
    }
    const results = Array.isArray(parsed.results) ? parsed.results : [];
    if (results.length !== chunk.length) {
      return { ...result, error: `${OSV_HOST} の返事の数が問いの数と合いません（${results.length} / ${chunk.length}）` };
    }
    result.asked += chunk.length;
    let more = false;
    results.forEach((r, i) => {
      const ids: string[] = [];
      for (const v of Array.isArray(r?.vulns) ? r.vulns : []) {
        if (typeof v?.id === 'string' && ADVISORY_ID.test(v.id)) ids.push(v.id);
        else result.dropped = (result.dropped ?? 0) + 1;
      }
      if (r?.next_page_token !== undefined) more = true;
      if (ids.length > 0) result.advisories.push({ pkg: chunk[i]!, ids });
    });
    if (more) result.error = `一部の依存は既知の脆弱性が多すぎて、全部は受け取っていません`;
  }
  return result;
}

export type RiskKind = 'secret' | 'dangerous-call' | 'shell' | 'outside-write';

export interface SourceRisk {
  kind: RiskKind;
  path: string;
  line: number;
  /** 何に当たったか（鍵そのものは書かない） */
  detail: string;
}

export interface SourceScan {
  risks: SourceRisk[];
  /** 中を見たファイルの数 */
  scanned: number;
  /** 試験のファイルとして見なかった数（試験は偽の鍵や eval をわざと書く） */
  skippedTests: number;
  /** 上限で打ち切った */
  capped?: boolean;
  /** 見なかった所 */
  incomplete?: string;
}

const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|vue|svelte)$/i;
const PY_EXT = /\.py$/i;
/** 秘密を探すファイル（コードと設定）。文書（.md）は例の鍵を書くことが多いので見ない */
const SECRET_EXT = /\.(?:[cm]?[jt]sx?|py|vue|svelte|json|ya?ml|toml|ini|cfg|conf|properties|env|sh|bash|ps1|bat|cmd|xml|gradle|tf|go|rs|java|kt|cs|rb|php)$/i;
/** 作業場の根に置かれがちな秘密のファイル。. で始まるので見て回る道では飛ばすが、.gitignore に無いならリポジトリに入る */
const ROOT_SECRET_FILES = ['.env', '.env.local', '.env.production', '.env.development', '.npmrc', '.pypirc'];
const MAX_RISKS = 60;
const MAX_FILE_BYTES = 1_000_000;

type LineCheck = { kind: RiskKind; re: RegExp; detail: string; py?: boolean; js?: boolean };

const CHECKS: LineCheck[] = [
  // JS/TS
  { kind: 'dangerous-call', js: true, re: /(?<![.\w$])eval\s*\(/, detail: 'eval で文字列を命令として走らせている' },
  { kind: 'dangerous-call', js: true, re: /\bnew\s+Function\s*\(/, detail: 'new Function で文字列から関数を作っている' },
  { kind: 'dangerous-call', js: true, re: /\bvm\.(?:runInNewContext|runInThisContext|runInContext|compileFunction)\s*\(/, detail: 'vm で文字列を走らせている' },
  {
    kind: 'shell', js: true,
    re: /(?:(?<![.\w$])|\b(?:child_process|childProcess|cp)\.)(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|[^,)]*\+)/,
    detail: 'child_process の exec に組み立てた文字列を渡している（外から来た文字列が殻に渡りうる）',
  },
  { kind: 'shell', js: true, re: /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\([^)]*\bshell\s*:\s*true/, detail: 'shell: true で命令を走らせている（引数が殻に解釈される）' },
  {
    kind: 'outside-write', js: true,
    re: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copyFile|copyFileSync|rename|renameSync|rmSync|unlink|unlinkSync)\s*\(\s*(['"`])(?:\.\.[\\/]|\/(?!\/)|[A-Za-z]:[\\/])/,
    detail: '作業場の外（../ か絶対パス）へ書き出している',
  },
  {
    kind: 'outside-write', js: true,
    re: /\b(?:writeFile\w*|appendFile\w*|createWriteStream|readFile\w*|createReadStream|sendFile|unlink\w*)\s*\([^)]*\breq\.(?:params|query|body)\b/,
    detail: 'リクエストの値をそのままファイルのパスにしている（../ で外へ出られる）',
  },
  // Python
  { kind: 'dangerous-call', py: true, re: /(?<![.\w])(?:eval|exec)\s*\(/, detail: 'eval / exec で文字列を命令として走らせている' },
  { kind: 'dangerous-call', py: true, re: /\bpickle\.loads?\s*\(/, detail: 'pickle で読み込んでいる（外から来たものを読むと命令が走る）' },
  { kind: 'dangerous-call', py: true, re: /\byaml\.load\s*\((?![^)]*SafeLoader)/, detail: 'yaml.load を SafeLoader なしで使っている' },
  { kind: 'shell', py: true, re: /\bos\.system\s*\(/, detail: 'os.system で命令を走らせている（引数が殻に解釈される）' },
  { kind: 'shell', py: true, re: /\bsubprocess\.\w+\s*\([^)]*\bshell\s*=\s*True/, detail: 'subprocess を shell=True で走らせている' },
  {
    kind: 'outside-write', py: true,
    re: /\bopen\s*\(\s*['"](?:\.\.[\\/]|\/|[A-Za-z]:\\)[^'"]*['"]\s*,\s*['"][wax]/,
    detail: '作業場の外（../ か絶対パス）へ書き出している',
  },
];

/** 鍵の形（検問所の持ち出しの当てはめ）に当たったか。当たれば種類、当たらなければ undefined。値は返さない。 */
function secretKind(line: string): string | undefined {
  const v = inspectOutbound(line);
  return v.findings.find((f) => f.severity === 'block')?.kind;
}

/** 一つのファイルの中身を見る。 */
export function scanText(text: string, path: string): SourceRisk[] {
  const risks: SourceRisk[] = [];
  const code = CODE_EXT.test(path);
  const py = PY_EXT.test(path);
  const secrets = SECRET_EXT.test(path) || ROOT_SECRET_FILES.includes(basename(path));
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    if (line.length > 4000) return; // 縮めた一行（bundle）は見ない。当たっても場所が言えない
    if (secrets) {
      const kind = secretKind(line);
      if (kind) risks.push({ kind: 'secret', path, line: i + 1, detail: `${kind}の形（値は伏せました）` });
    }
    if (!code) return;
    for (const c of CHECKS) {
      if ((c.py && !py) || (c.js && py)) continue;
      if (c.re.test(line)) risks.push({ kind: c.kind, path, line: i + 1, detail: c.detail });
    }
  });
  return risks;
}

/** 作業場のコードと設定を見て回る。試験のファイルは見ない（わざと偽の鍵や eval を書く）。 */
export async function scanSource(root: string, files?: string[]): Promise<SourceScan> {
  const listed = files ? { files } : await workspaceFiles(root);
  const scan: SourceScan = { risks: [], scanned: 0, skippedTests: 0 };
  const notes: string[] = 'incomplete' in listed && listed.incomplete ? [listed.incomplete] : [];
  const targets = [...listed.files];
  // 根の . で始まる秘密のファイルは、.gitignore で外していないときだけ見る（外していればリポジトリには入らない）。
  // 作業場の一覧（workspaceFiles）は . で始まるものも拾うので、渡された一覧に在れば足さない（二度数えない）
  try {
    const ign = await Ignores.load(root);
    for (const name of ROOT_SECRET_FILES) if (!ign.ignores(name, false) && !targets.includes(name)) targets.push(name);
  } catch (e) {
    notes.push(`.gitignore を読めないので、根の . で始まるファイル（.env など）は見ていません（${e instanceof Error ? e.message : String(e)}）`);
  }
  for (const rel of targets) {
    if (scan.risks.length >= MAX_RISKS) { scan.capped = true; break; }
    if (!CODE_EXT.test(rel) && !SECRET_EXT.test(rel) && !ROOT_SECRET_FILES.includes(rel)) continue;
    if (isTestFile(rel)) { scan.skippedTests += 1; continue; }
    const abs = await realSafeResolve(root, rel);
    if (!abs) continue;
    try {
      const info = await stat(abs);
      if (!info.isFile()) continue;
      if (info.size > MAX_FILE_BYTES) { notes.push(`大きすぎて見ていない: ${rel}`); continue; }
      const decoded = decodeForReading(await readFile(abs));
      if (decoded.kind === 'binary') continue;
      scan.scanned += 1;
      scan.risks.push(...scanText(decoded.text, rel));
    } catch (e) {
      if (!isAbsent(e)) notes.push(`読めずに見ていない: ${rel}`);
    }
  }
  if (scan.risks.length > MAX_RISKS) { scan.risks = scan.risks.slice(0, MAX_RISKS); scan.capped = true; }
  if (notes.length > 0) scan.incomplete = notes.slice(0, 5).join('。');
  return scan;
}

export interface SecurityWatch {
  inventory: Inventory;
  osv: OsvResult;
  scan: SourceScan;
}

/**
 * 見回りを一回分まとめて行う。照会してよいかは呼ぶ側が決めて渡す（`osv` に理由の文を渡すと照会しない）。
 */
export async function watchSecurity(
  root: string,
  opts: { osv: OsvOptions | { skipped: string } },
): Promise<SecurityWatch> {
  const listed = await workspaceFiles(root);
  const inventory = await inventoryDependencies(root, listed.files);
  const osv = 'skipped' in opts.osv
    ? { asked: 0, advisories: [], skipped: opts.osv.skipped }
    : await queryOsv(inventory.packages, opts.osv);
  const scan = await scanSource(root, listed.files);
  if (listed.incomplete) scan.incomplete = [listed.incomplete, scan.incomplete].filter(Boolean).join('。');
  return { inventory, osv, scan };
}

const RISK_LABEL: Record<RiskKind, string> = {
  secret: '秘密', 'dangerous-call': '危ない呼び出し', shell: '殻への受け渡し', 'outside-write': '作業場の外',
};

/** 安全担当に渡す下書き。数えた事実と、数えられなかったことを分けて書く。 */
export function describeSecurityWatch(w: SecurityWatch, max = 30): string {
  const lines: string[] = ['# 機械が数えた事実（脆弱性の見回り）', '', '## 依存'];
  const inv = w.inventory;
  if (inv.manifests.length === 0) lines.push('依存の宣言（package-lock.json・requirements*.txt）は見つかりませんでした。');
  else {
    const npm = inv.packages.filter((p) => p.ecosystem === 'npm').length;
    const pypi = inv.packages.length - npm;
    lines.push(`宣言: ${inv.manifests.join(', ')}`, `版の決まった依存 ${inv.packages.length} 件（npm ${npm} 件、PyPI ${pypi} 件）`);
  }
  if (inv.unpinned.length > 0) lines.push(`版が決まっていないので照会していない: ${inv.unpinned.slice(0, 10).join(', ')}${inv.unpinned.length > 10 ? ` 他 ${inv.unpinned.length - 10} 件` : ''}`);
  // 名前が社内の物の名前のことがあるので、数だけを書く
  if (inv.withheld.length > 0) lines.push(`社内の物かもしれないので照会に送っていない（既知の脆弱性は確かめていない）: ${inv.withheld.join(', ')}`);
  if (inv.unreadable.length > 0) lines.push(`読めなかった宣言: ${inv.unreadable.join(', ')}`);

  lines.push('', `## 既知の脆弱性（${OSV_HOST} への照会）`);
  const o = w.osv;
  if (o.skipped) lines.push(`照会していません（${o.skipped}）。既知の脆弱性は確かめていません。`);
  else if (inv.packages.length === 0) lines.push('照会する依存がありません。');
  else {
    if (o.advisories.length > 0) {
      const found = o.advisories.slice(0, max).map((a) => `  ${a.pkg.name} ${a.pkg.version}（${a.pkg.ecosystem}、${a.pkg.from}）: ${a.ids.join(', ')}`);
      if (o.advisories.length > max) found.push(`  …他 ${o.advisories.length - max} 件`);
      // 外から返ってきたもの（番号の形に絞ってある）。資料として囲む
      lines.push(frameOutside('外の照会', found.join('\n')));
    } else if (!o.error) lines.push(`${o.asked} 件を照会し、既知の脆弱性は見つかりませんでした。`);
    if (o.error) lines.push(`照会の途中で止まりました（${o.error}）。${o.asked} / ${inv.packages.length} 件まで照会しています。残りは確かめていません。`);
    if (o.dropped) lines.push(`形の合わない番号 ${o.dropped} 件は渡していません。`);
  }

  lines.push('', '## 秘密の形・危ない呼び出し・作業場の外への書き出し');
  const s = w.scan;
  if (s.risks.length === 0) lines.push(`${s.scanned} 個のファイルを見て、当たりはありませんでした。`);
  for (const r of s.risks.slice(0, max)) lines.push(`  [${RISK_LABEL[r.kind]}] ${r.path}:${r.line} ${r.detail}`);
  if (s.risks.length > max || s.capped) lines.push('  …当たりが多いので、ここまでにしています');
  const unseen = [
    s.skippedTests > 0 ? `試験のファイル ${s.skippedTests} 個（わざと偽の鍵や eval を書くため）` : '',
    s.incomplete ?? '',
  ].filter((x) => x !== '');
  if (unseen.length > 0) lines.push(`見ていない所: ${unseen.join('。')}`);
  lines.push(
    '',
    '当たりは行の形で拾った候補です。実際にそのファイルを読み、外から来た値が本当にそこへ届くかを確かめてから報告してください。',
  );
  return lines.join('\n');
}
