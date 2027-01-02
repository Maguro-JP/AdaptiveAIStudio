/**
 * 本物の GitHub と本物のモデルで、GitHub の連携を、頼みから答えまで通す。
 *
 * `scripts/check-github.mjs` は、偽の GitHub と偽のモデルで、入れた形の流れを見る。偽物は、ツールの数と返りの長さを
 * 本物に似せていなかったので、本物では答えが出ないことが見えなかった（docs/DECISIONS.md の 2027-01-02
 * 「外の相手に繋ぐ機能は、本物の相手と本物のモデルで通してから、出来たと言う」）。こちらは、本物の相手に向ける。
 * トークンが要るので、CI には入れない。手で回す。
 *
 * 守ること:
 *  - 許可するのは、読むだけのツールを、`--repo` で決めたリポジトリに向けた呼び出しだけ（`decide`）。
 *    検索のツール（`search_*`）は、決めたリポジトリの外の物まで返すので、許可しない。
 *  - 書くツールは許可しない。本物への書き込みは、確かめでも行わない。
 *  - トークンは読まない・出さない。環境の `GITHUB_TOKEN` を、起こした本体がそのまま受け取る。
 *  - 答えが合っているかは、`--asks` のファイルに `expect` を書いた頼みだけ照らす。本物の状態は変わるので、
 *    結果を読む前に、同じ物を GitHub で読み直して照らす。
 *
 * 使い方:
 *   node scripts/check-github-real.mjs --repo <owner>/<name> --model-file <gguf> \
 *     [--card github-local|github] [--asks <json>] [--work <dir>] [--port <口>] [--minutes <分>] [--out <json>] \
 *     [--url <MCP の住所>] [--env-proxy 1] [--format-only-token 1]
 *
 *   --card                 札の id。`github-local`（手元で動かす。既定）か `github`（遠くの MCP サーバー）
 *   --asks                 頼みの並び `[{ "id": "…", "ask": "…", "expect": ["正規表現", …] }]`。無ければ、PR の一覧と README を訊く
 *   --work                 作業の場所（設定・記録・作業場を置く）。空のフォルダか、無い道。無ければ、一時の場所に作る
 *   --port                 本体を起こす口（既定は 4188）。Node の fetch が断る口（4190 など）は選ばない
 *   --url                  札 `github` の繋ぎ先を替える（`AAS_GITHUB_MCP_URL`。公式のサーバーを自分の機械に立てたとき）
 *   --env-proxy 1          起こす本体に `NODE_USE_ENV_PROXY=1` を渡す（プロキシの内側で回すとき）
 *   --format-only-token 1  札の欄に、形だけ合った作り物のトークンを入れる（出口で鍵を付ける場所で回すとき。本物の鍵ではない）
 *
 * 終了コード: 0 は、全部の頼みに答えが出た（`expect` が在れば、それも合った）。1 は、答えが出ない・合わない頼みが在った。
 * 2 は、始められなかった。
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

/**
 * 読むだけのツール（同梱のサーバーと、公式のサーバーの名前）。
 * 検索（`search_*`）は、決めたリポジトリの外の物まで返すので、入れない。書くツールも入れない。
 */
export const READ_ONLY = new Set([
  'get_issue', 'list_issues', 'get_file_contents', 'list_pull_requests', 'get_pull_request', 'get_pull_request_files',
  'get_pull_request_status', 'get_pull_request_comments', 'get_pull_request_reviews', 'list_commits', 'get_commit', 'list_branches',
  'issue_read', 'pull_request_read',
]);

/** @param {unknown} s @param {number} n */
const flat = (s, n) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n);

/**
 * `owner/name` を読む。形が違えば undefined。
 * @param {unknown} text
 * @returns {{ owner: string, repo: string } | undefined}
 */
export function parseRepo(text) {
  const m = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)$/.exec(String(text ?? ''));
  return m ? { owner: /** @type {string} */ (m[1]), repo: /** @type {string} */ (m[2]) } : undefined;
}

/**
 * 許可の文に出ている、名前 `key` の値の全部（小文字）。
 * 文字列の値の中に書かれた `"owner":"…"` は、引用符に逆斜線が付いて出るので、当たらない。
 * @param {string} shown @param {string} key
 */
function shownValues(shown, key) {
  return [...shown.matchAll(new RegExp(`"${key}":\\s*"([^"\\\\]*)"`, 'g'))].map((m) => String(m[1]).toLowerCase());
}

/**
 * 許可してよい呼び出しか。本体の許可の文（`<相手> / <ツール>  <引数>`）から読む。
 *
 * 引数は、短い値が先に並び、長いと途中で切れる。`owner` と `repo` が読めない呼び出しは、どこへの呼び出しかを
 * 確かめられないので、拒否する。`owner` か `repo` が 2 つ以上出ていれば、全部が決めたリポジトリのときだけ許可する。
 *
 * @param {{ command?: unknown } | undefined} request `/api/approvals` が返す `request`
 * @param {{ owner: string, repo: string }} scope 決めたリポジトリ
 * @returns {{ ok: boolean, why: string }}
 */
export function decide(request, scope) {
  const shown = typeof request?.command === 'string' ? request.command : '';
  const m = /^(github[\w-]*) \/ ([\w-]+)(?:\s|$)/.exec(shown);
  if (!m) return { ok: false, why: `GitHub のツールでない（${flat(shown, 90)}）` };
  const tool = String(m[2]);
  if (!READ_ONLY.has(tool)) return { ok: false, why: `読むだけのツールでない: ${tool}` };
  const owners = shownValues(shown, 'owner');
  const repos = shownValues(shown, 'repo');
  const inScope = owners.length > 0 && repos.length > 0
    && owners.every((v) => v === scope.owner.toLowerCase()) && repos.every((v) => v === scope.repo.toLowerCase());
  if (!inScope) return { ok: false, why: `決めたリポジトリへの呼び出しと読めない: ${flat(shown, 120)}` };
  return { ok: true, why: tool };
}

async function main() {
  /** @param {string} name @param {string} [def] */
  const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
  const scope = parseRepo(arg('--repo'));
  const modelArg = arg('--model-file');
  if (!scope || !modelArg) {
    console.error('使い方: node scripts/check-github-real.mjs --repo <owner>/<name> --model-file <gguf> [--card github-local|github] [--asks <json>]');
    return 2;
  }
  const modelFile = resolve(modelArg);
  if (!existsSync(modelFile)) { console.error(`モデルのファイルがありません: ${modelFile}`); return 2; }
  const full = `${scope.owner}/${scope.repo}`;
  const card = arg('--card', 'github-local');
  const port = Number(arg('--port', '4188'));
  const minutes = Number(arg('--minutes', '15'));
  const asksFile = arg('--asks');
  /** @type {Array<{ id: string, ask: string, expect?: string[] }>} */
  const asks = asksFile ? JSON.parse(readFileSync(asksFile, 'utf8')) : [
    { id: 'pr-list', ask: `GitHub の ${full} の open の PR を、番号と題で全部挙げて` },
    { id: 'file-read', ask: `GitHub の ${full} の README.md を読んで、最初の見出しを教えて` },
  ];
  const workArg = arg('--work');
  const work = workArg ? resolve(workArg) : mkdtempSync(join(tmpdir(), 'aas-github-real-'));
  // 渡された場所の中身は消さない。空でなければ、始めない
  if (existsSync(work) && readdirSync(work).length > 0) {
    console.error(`作業の場所が空ではありません（中身は消しません。空のフォルダか、無い道を渡してください）: ${work}`);
    return 2;
  }
  const out = arg('--out', join(work, 'result.json'));
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

  const say = (/** @type {string} */ s) => console.log(`[${new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })}] ${s}`);
  /** @param {string} p @param {RequestInit} [init] */
  const api = (p, init) => fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(30_000), ...init })
    .then((r) => r.json()).catch((e) => ({ __err: [e?.message, e?.cause?.message].filter(Boolean).join(': ') || String(e) }));
  /** @param {string} p @param {unknown} [body] */
  const post = (p, body) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

  // 本体には、このモデルだけを見せる（ほかのモデルが選ばれないように）
  for (const d of ['only-model', 'state', 'home', 'ws']) mkdirSync(join(work, d), { recursive: true });
  const dest = join(work, 'only-model', basename(modelFile));
  try { linkSync(modelFile, dest); } catch { copyFileSync(modelFile, dest); }
  writeFileSync(join(work, 'ws', 'README.md'), '# 作業場\n');

  const url = arg('--url');
  const log = openSync(join(work, 'app.log'), 'a');
  const app = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', 'src/cli/ui.ts'], {
    cwd: root, stdio: ['ignore', log, log], detached: true,
    env: {
      ...process.env, AAS_UI_PORT: String(port), AAS_UI_NO_OPEN: '1', AAS_KNOWLEDGE_FETCH: '0',
      AAS_MODELS_DIR: join(work, 'only-model'), AAS_STATE_DIR: join(work, 'state'), AAS_HOME: join(work, 'home'),
      ...(url ? { AAS_GITHUB_MCP_URL: url } : {}),
      ...(arg('--env-proxy', '0') === '1' ? { NODE_USE_ENV_PROXY: '1' } : {}),
    },
  });
  // 止めるのは、ここで起こした本体だけ（番号を指して）
  const stop = () => { try { if (app.pid) process.kill(-app.pid, 'SIGTERM'); } catch { /* もう終わっている */ } };

  /** @type {Array<Record<string, unknown>>} */
  const results = [];
  let failed = 0;
  try {
    // 待つ間に返ってきた最後の答えを持っておき、始められなかったときに、理由として言う
    let info = await api('/api/info');
    for (let i = 0; !info.pid; i += 1) {
      if (i > 120) throw new Error(`本体が立ち上がりません（${flat(info.__err ?? JSON.stringify(info), 200)}。本体の出力: ${join(work, 'app.log')}）`);
      await sleep(1000);
      info = await api('/api/info');
    }
    let ready = await api('/api/ready');
    let told = '';
    for (let i = 0; !ready.ready; i += 1) {
      const why = flat(ready.why ?? ready.__err ?? JSON.stringify(ready), 200);
      if (i > 240) throw new Error(`話せる状態になりません（${why}）`);
      // 待っている理由が変わったら言う（読み込めないモデルを、黙って 20 分待たせない）
      if (why !== told) { told = why; say(`話せる状態を待っています: ${why}`); }
      await sleep(5000);
      ready = await api('/api/ready');
    }
    await api('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workRoot: join(work, 'ws') }) });
    say(`話せる状態です。版 ${info.version ?? '?'}、モデル ${basename(modelFile)}、相手 ${full}、札 ${card}`);
    // 形だけ合った作り物の値。本物の鍵ではない（出口で鍵を付ける場所では、欄の値は相手に届かない）
    const formatOnly = arg('--format-only-token', '0') === '1' ? { secrets: { GITHUB_TOKEN: `ghp_${'0'.repeat(36)}` } } : {};
    const con = await post('/api/mcp/connect', { id: card, verify: true, ...formatOnly });
    say(`繋ぐ（${card}）: ${flat(JSON.stringify({ missing: con.missing, note: con.note, test: con.test, error: con.error }), 400)}`);
    const live = (await api('/api/mcp')).servers?.map((/** @type {Record<string, unknown>} */ s) => `${s.name}:${s.starting ? 'starting' : s.running}:${s.tools}`);
    say(`本体の側の繋がり具合（相手は、最初の頼みのときに立ち上がる）: ${flat(JSON.stringify(live), 300)}`);

    for (const a of asks) {
      await post('/api/conversations');
      const t0 = Date.now();
      const sent = await post('/api/send', { text: a.ask });
      if (sent.error || sent.__err) say(`送れません: ${flat(JSON.stringify(sent), 200)}`);
      const until = t0 + minutes * 60_000;
      /** @type {Array<{ ok: boolean, why: string }>} */
      const decisions = [];
      let timedOut = false;
      await sleep(3000);
      for (;;) {
        const s = await api('/api/approvals');
        for (const w of s.approvals ?? []) {
          const d = decide(w.request, scope);
          decisions.push(d);
          if (!d.ok) say(`拒否: ${d.why}`);
          await post('/api/approve', { id: w.id, approved: d.ok });
        }
        if (s.busy === false && !s.planning && !(s.approvals ?? []).length) break;
        if (Date.now() > until) {
          timedOut = true;
          await post('/api/abort');
          for (let i = 0; i < 30 && (await api('/api/approvals')).busy !== false; i += 1) await sleep(2000);
          break;
        }
        await sleep(2000);
      }
      const list = await api('/api/conversations');
      const id = list.current ?? list.list?.[0]?.id;
      const msgs = id ? (await api(`/api/conversations/messages?id=${encodeURIComponent(id)}`)).messages ?? [] : [];
      const last = [...msgs].reverse().find((/** @type {Record<string, unknown>} */ m) => m.role === 'assistant' && String(m.content ?? '').trim());
      const answer = String(last?.content ?? '');
      const matched = a.expect ? a.expect.every((e) => new RegExp(e, 'i').test(answer)) : undefined;
      const ok = !timedOut && answer.trim() !== '' && matched !== false;
      if (!ok) failed += 1;
      if (answer.trim() === '') {
        // 答えが空のときは、本体が記録に言った理由を出す（モデルを読めない、など）
        const lines = (await api('/api/logs')).lines ?? [];
        const err = [...lines].reverse().find((/** @type {Record<string, unknown>} */ l) => l.level === 'error');
        if (err) say(`答えが出ていません。本体の記録: ${flat(err.text, 300)}`);
      }
      const sec = Math.round((Date.now() - t0) / 1000);
      const allowed = decisions.filter((d) => d.ok).length;
      results.push({ id: a.id, ask: a.ask, sec, timedOut, ok, matched, decisions, answer });
      say(`${a.id}: ${ok ? 'OK' : 'NG'}${matched === undefined ? '（答えは照らしていない）' : ''} ${sec}秒${timedOut ? '（時間切れ）' : ''} 許可=${allowed} 拒否=${decisions.length - allowed} 答え=${flat(answer, 240)}`);
      writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`);
    }
  } catch (e) {
    say(`止まりました: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  } finally {
    await post('/api/quit');
    await sleep(3000);
    stop();
    say(`記録: ${join(work, 'state', 'logs', 'ui.log')}、結果: ${out}`);
  }
  return failed === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main();
