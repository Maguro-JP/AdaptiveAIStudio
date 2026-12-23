/**
 * **選び場の札に、別のものの名前を付けない。**
 *
 * 設定 → 見た目 のテーマを選ぶ所に、札として「ランタイム」と書いてあった。
 * この言葉は、この画面では**モデルの動かし方**の名前として使っている
 * （情報の行と、モデルのパネルの見出し）。開いた人は、動かし方を変える所だと
 * 思って触る。見た目が変わって、探していたものは見つからない。
 *
 * 札は画面（index.html）に、選択肢は本体の返し（`/api/theme`・`/api/layout`）に
 * 在るので、片方だけ直しても食い違ったままになる。ここで留める。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codingFitness } from '../src/runtime/coding-fitness.ts';
import { AVAILABLE_MODELS } from '../src/runtime/model-catalog.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'src/ui/web/index.html'), 'utf8');

/** 選び場（select）の id と、その前に置く札。 */
const LABELS: Record<string, string> = {
  // `/api/theme` が返す themes を並べる所。
  themes: 'テーマ',
  // `/api/layout` が返す presets を並べる所。
  presets: 'プリセット',
  // モデルの動かし方（inproc / ollama / llamacpp）を選ぶ所。
  cfgKind: '動かし方',
};

/**
 * **ほかのものの名前として使っている言葉。**上の三つの札に使わない。
 *
 * 「ランタイム」は情報の行（`app.js` の名前の表）とモデルのパネルの見出しで、
 * モデルの動かし方を指している。同じ言葉を別のものに付けると、案内が効かない。
 */
const TAKEN = ['ランタイム', 'いまのモデル'];

for (const [id, want] of Object.entries(LABELS)) {
  test(`${id} の札は「${want}」`, () => {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > 0, `${id} が画面に無い`);
    // 直前の <span class="dim">…</span> を取る（札はいつもこの形で置いている）。
    const before = html.slice(0, at);
    const m = [...before.matchAll(/<span class="dim">([^<]*)<\/span>/g)].pop();
    assert.ok(m, `${id} の前に札が無い`);
    assert.equal(m![1], want, `${id} の札が「${m![1]}」になっている`);
    assert.ok(!TAKEN.includes(m![1]!) || m![1] === want,
      `${id} の札に、ほかのものの名前を付けている: ${m![1]}`);
  });
}

/**
 * **設定のモデルの頁で、同じ一文を二度出さない。**
 *
 * 数え方は sweep（`scripts/sweep.mjs` の「同じ案内を、二度出していない」）と同じ
 * （行と「。」で切り、12 文字より短いものは数えない）。sweep はブラウザの在る所でしか回らず、
 * 見出しと欄の名前が同じ文のまま、取ってくる一覧の行も同じ切れ端で終わるまま、手元では通っていた。
 */
const twice = (text: string): string[] => {
  const seen = new Map<string, number>();
  for (const one of text.split(/\n|(?<=。)/).map((l) => l.trim())) {
    if (one.length >= 12) seen.set(one, (seen.get(one) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([line, n]) => `${line}（${n} 回）`);
};

test('設定の画面に、同じ一文を二度書いていない', () => {
  const from = html.indexOf('<dialog id="settings"');
  const dialog = html.slice(from, html.indexOf('</dialog>', from));
  assert.ok(from > 0 && dialog.includes('id="codingChoice"'), '設定の画面を切り出せていない');
  assert.deepEqual(twice(dialog.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, '\n')), []);
});

test('取ってくる一覧の行が、どれも同じ一文で終わらない', async () => {
  // 画面の loadCatalog をそのまま動かす（一覧は、本体が返すものと同じ所から作る）
  const app = readFileSync(join(root, 'src/ui/web/app.js'), 'utf8').replace(/\r\n/g, '\n');
  const from = app.indexOf('async function loadCatalog()');
  const body = app.slice(from, app.indexOf('\n}\n', from) + 2);
  const { default: make } = await import(`data:text/javascript,${encodeURIComponent(
    `export default ($, getJson, document) => { ${body}\nreturn loadCatalog; };`)}`);
  const rows: Array<{ textContent: string }> = [];
  const sel = { children: rows, replaceChildren: () => { rows.length = 0; }, append: (o: { textContent: string }) => { rows.push(o); } };
  const catalog = AVAILABLE_MODELS.map((m) => ({
    id: m.id, note: m.note, approxGB: m.approxGB, coding: codingFitness(m.id, []).line,
  }));
  await make(() => sel, async () => ({ catalog }), { createElement: () => ({ textContent: '' }) })();
  assert.equal(rows.length, AVAILABLE_MODELS.length);
  // 測っていないことは、どの行にも出したまま（消して通さない）
  for (const o of rows) assert.match(o.textContent, /コードの作業: 測っていない/);
  assert.deepEqual(twice(rows.map((o) => o.textContent).join('\n')), []);
});
