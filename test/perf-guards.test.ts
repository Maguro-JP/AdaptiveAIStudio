/**
 * 速さとメモリが前より悪くならないことを止める（docs/DECISIONS.md 速さとメモリ、scripts/perf.mjs）。
 *
 * 走らせる場所や回で揺れる数（ミリ秒、RSS）は見ない。決まった形で数えられるものだけを、固定の上限か比べる形で見る。
 * - 画面の初回に送るバイト数（index.html から辿れる全部、gzip 込み）が上限の内に収まる
 * - 2 回目の表示は 304 で、中身を送り直さない
 * - 起動で読む .ts の量が上限の内に収まる（型の除去は読む量に比例して遅くなる）
 * - 配置の計画は、補助の口の KV を数える（数えた分だけ必要なメモリが増える）
 * - 補助の口は、使わなくなってしばらくすると閉じ、次に要れば開き直す（0 なら閉じない）
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { tempDir } from './tmp.ts';

process.env.AAS_STATE_DIR = await tempDir('aas-perf-guards-');
const { UiServer, staticFile, gzipOf } = await import('../src/ui/server.ts');
const { DEFAULT_CONFIG } = await import('../src/config.ts');
const { planPlacement } = await import('../src/runtime/placement.ts');
const { InProcRuntime, AUX_IDLE_MS } = await import('../src/runtime/inproc.ts');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(root, 'src/ui/web');

/** 画面の初回に読むもの。index.html の src/href と、JS の import を辿る（scripts/perf.mjs と同じ辿り方）。 */
async function firstLoad(): Promise<string[]> {
  const html = await readFile(join(WEB, 'index.html'), 'utf8');
  const files = ['index.html'];
  for (const m of html.matchAll(/(?:src|href)="\/?([^"]+\.(?:js|css|png))"/g)) if (!files.includes(m[1]!)) files.push(m[1]!);
  for (let i = 0; i < files.length; i += 1) {
    if (!files[i]!.endsWith('.js')) continue;
    const text = await readFile(join(WEB, files[i]!), 'utf8');
    for (const m of text.matchAll(/(?:from|import\()\s*['"]\.\/([^'"]+\.js)['"]/g)) if (!files.includes(m[1]!)) files.push(m[1]!);
  }
  return files;
}

/**
 * 画面の初回に送るバイト数の上限。2026-11-28 に測った値（生で約 595KB、電話へ送る gzip で約 256KB）に、
 * 機能を足す余地を 2 割ほど見た数。超えたら、遅く読むか分けるかを考えてから上げる。
 */
const FIRST_LOAD_RAW_MAX = 720_000;
const FIRST_LOAD_GZIP_MAX = 310_000;
/** 起動で読む .ts の量の上限。2026-11-28 に測った値（185 個・約 2.6MB）に、2 割ほどの余地。 */
const STARTUP_TS_BYTES_MAX = 3_150_000;

test('画面の初回に送るバイト数は、上限の内（手元は生のまま、電話は gzip）', async () => {
  let raw = 0;
  let wire = 0;
  for (const f of await firstLoad()) {
    const got = await staticFile(join(WEB, f));
    raw += got.body.length;
    wire += (await gzipOf(got) ?? got.body).length;
  }
  assert.ok(raw <= FIRST_LOAD_RAW_MAX, `手元の初回に ${raw} バイト送ります（上限 ${FIRST_LOAD_RAW_MAX}）`);
  assert.ok(wire <= FIRST_LOAD_GZIP_MAX, `電話の初回に ${wire} バイト送ります（上限 ${FIRST_LOAD_GZIP_MAX}）`);
});

test('画面のファイルは ETag で返し、2 回目は 304 で送り直さない。手元には gzip にしない', async () => {
  const srv = new UiServer({ port: 0, config: { ...DEFAULT_CONFIG, agent: { root: await tempDir('aas-perf-guards-work-') } } as typeof DEFAULT_CONFIG });
  const url = (await srv.start()).replace(/\/$/, '');
  after(async () => { await srv.stop(); });
  const raw = await readFile(join(WEB, 'app.js'));
  const first = await fetch(`${url}/app.js`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-encoding'), null, '手元（loopback）では縮める手間の方が大きい');
  assert.equal(first.headers.get('cache-control'), 'no-cache', '毎回確かめる（更新した画面が次の表示で出る）');
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), raw);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const again = await fetch(`${url}/app.js`, { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
  assert.equal((await again.arrayBuffer()).byteLength, 0);
  const other = await fetch(`${url}/app.js`, { headers: { 'if-none-match': '"other"' } });
  assert.equal(other.status, 200, 'ETag が違えば中身を送る');
  assert.deepEqual(Buffer.from(await other.arrayBuffer()), raw);
});

test('電話へ送る gzip は、解くと元と同じで、縮まないもの（png・小さいもの）は縮めない', async () => {
  const js = await staticFile(join(WEB, 'app.js'));
  const gz = await gzipOf(js);
  assert.ok(gz && gz.length < js.body.length);
  assert.deepEqual(gunzipSync(gz), js.body);
  assert.equal(await gzipOf(await staticFile(join(WEB, 'icon.png'))), undefined);
});

test('ファイルが変わると、覚えていた中身と ETag も替わる', async () => {
  const dir = await tempDir('aas-perf-static-');
  const file = join(dir, 'a.js');
  await writeFile(file, 'export const a = 1;\n'.repeat(100));
  const one = await staticFile(file);
  assert.equal(await staticFile(file), one, '変わっていなければ、読み直さない');
  await new Promise((r) => setTimeout(r, 20));
  await writeFile(file, 'export const b = 2;\n'.repeat(101));
  const two = await staticFile(file);
  assert.notEqual(two.etag, one.etag);
  assert.equal(two.body.toString(), 'export const b = 2;\n'.repeat(101));
});

test('起動で読む .ts の量は、上限の内', async () => {
  // 画面の本体（src/ui/server.ts）から静的に辿れる .ts を数える。起動はこれを全部読んで型を除く
  const seen = new Set<string>();
  const queue = [join(root, 'src/ui/server.ts')];
  let bytes = 0;
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = await readFile(file, 'utf8');
    bytes += Buffer.byteLength(text);
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"](\.{1,2}\/[^'"]+\.ts)['"]/gm)) {
      queue.push(join(dirname(file), m[1]!));
    }
  }
  assert.ok(seen.size > 50, `辿れていません（${seen.size} 個）`);
  assert.ok(bytes <= STARTUP_TS_BYTES_MAX, `起動で ${seen.size} 個・${bytes} バイトの .ts を読みます（上限 ${STARTUP_TS_BYTES_MAX}）`);
  // 命令を殻の読み方で読む部分は、最初の run_command の判定で読み込む（静的に辿れると、起動で読む量に入る）
  assert.ok(!seen.has(join(root, 'src/harness/command-boundary.ts')), '命令を読む部分（src/harness/command-boundary.ts）を、起動で読んでいます');
  // 清掃員の守りは、その役職のツールが最初に呼ばれたときに読み込む（守りは、命令を読む部分と package.json の読み方まで連れてくる）
  assert.ok(!seen.has(join(root, 'src/agent/cleanup.ts')), '清掃員の守り（src/agent/cleanup.ts）を、起動で読んでいます');
  // 脆弱性の見回りは、暇なときに見回る回で読み込む
  assert.ok(!seen.has(join(root, 'src/agent/security-watch.ts')), '脆弱性の見回り（src/agent/security-watch.ts）を、起動で読んでいます');
});

test('配置の計画は、補助の口の KV を数える', () => {
  const model = { ref: 'm.gguf', fileBytes: 400 * 1024 ** 2, layers: 28, trainedContext: 40_960, kvBytesPerToken: 114_688, kvCacheType: 'f16' as const, downloaded: true };
  const machine = { ramBytes: 64 * 1024 ** 3, cores: 8, gpus: [] };
  const without = planPlacement(model, machine, { context: 8192, sequences: 2 });
  const withAux = planPlacement(model, machine, { context: 8192, sequences: 2, auxContext: 1024 });
  assert.equal(withAux.contextSize, without.contextSize);
  assert.equal(withAux.ramBytes - without.ramBytes, 114_688 * 1024, '補助の口の 1024 トークン分だけ増える');
});

/** 補助の口の開け閉めを数える、読む側の代わり。 */
function fakeLib() {
  const contexts: { contextSize?: number; disposed: boolean }[] = [];
  const load = async () => ({
    getLlama: async () => ({
      loadModel: async () => ({
        createContext: async (o: { contextSize?: number } = {}) => {
          const c = { ...o, disposed: false };
          contexts.push(c);
          return { getSequence: () => ({}), dispose: async () => { c.disposed = true; } };
        },
      }),
    }),
    LlamaChatSession: class {
      setChatHistory() { /* 使わない */ }
      async prompt(text: string, o: { onTextChunk?: (t: string) => void } = {}) { o.onTextChunk?.(`答え(${text})`); return `答え(${text})`; }
    },
  });
  return { load, contexts };
}

async function askAux(url: string, ref: string, text: string): Promise<string> {
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-aux': '1' },
    body: JSON.stringify({ model: ref, stream: false, messages: [{ role: 'user', content: text }] }),
  });
  const j = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  return j.choices?.[0]?.message?.content ?? '';
}

async function until(ok: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`待ちきれませんでした: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('補助の口は、使わなくなってしばらくすると閉じ、次に要れば開き直す', async () => {
  assert.equal(AUX_IDLE_MS, 5 * 60_000);
  const dir = await tempDir('aas-perf-aux-');
  await writeFile(join(dir, 'a.gguf'), 'x');
  const { load, contexts } = fakeLib();
  const logs: string[] = [];
  const rt = new InProcRuntime({ modelsDir: dir, port: 0, load, sequences: 1, contextSize: 4096, auxIdleMs: 30, onLog: (l) => logs.push(l) });
  try {
    const { baseUrl } = await rt.ensureLoaded('a.gguf');
    assert.equal(await askAux(baseUrl, 'a.gguf', '一'), '答え(一)');
    assert.equal(contexts.length, 2);
    await until(() => contexts[1]!.disposed, '補助の口が閉じる');
    assert.equal(contexts[0]!.disposed, false, '会話の口は閉じない');
    assert.ok(logs.some((l) => l.includes('補助の口を閉じました')), logs.join('\n'));
    assert.equal(await askAux(baseUrl, 'a.gguf', '二'), '答え(二)');
    assert.equal(contexts.length, 3, '次の補助の呼び出しで開き直す');
    assert.equal(contexts[2]!.disposed, false);
  } finally {
    await rt.shutdown();
  }
  assert.ok(contexts.every((c) => c.disposed), '降ろすと全部解く');
});

test('閉じるまでを 0 にすると、補助の口は閉じない（対）', async () => {
  const dir = await tempDir('aas-perf-aux0-');
  await writeFile(join(dir, 'a.gguf'), 'x');
  const { load, contexts } = fakeLib();
  const rt = new InProcRuntime({ modelsDir: dir, port: 0, load, sequences: 1, contextSize: 4096, auxIdleMs: 0 });
  try {
    const { baseUrl } = await rt.ensureLoaded('a.gguf');
    await askAux(baseUrl, 'a.gguf', '一');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(contexts[1]!.disposed, false);
    await askAux(baseUrl, 'a.gguf', '二');
    assert.equal(contexts.length, 2, '開き直さない');
  } finally {
    await rt.shutdown();
  }
});
