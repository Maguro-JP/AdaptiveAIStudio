import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POPUP_MARGIN } from '../src/ui/web/blocks-core.js';

// ブロックの画面は、Tab キーで進めたときに今どこに居るかが見える。既定の枠を消した物・枠を切り落とす入れ物の中の物には、
// 代わりの枠を :focus-visible（キーボードのときだけ当たる）で置く
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/ui/web/blocks.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) =>
  sel!.split(',').map((s) => ({ sel: s.trim(), body: body! })));
const hides = (body: string) => /(?:^|[;\s])outline(?:-style|-width)?:\s*(?:none|0)\b/.test(body);
const focusOf = (sel: string) => rules.filter((r) => r.sel === `${sel}:focus-visible`).map((r) => r.body).join(' ');

test('ブロックの画面で枠を消した物には、キーボードのフォーカスの表示が在る', () => {
  const hidden = rules.filter((r) => hides(r.body)).map((r) => r.sel);
  const missing = hidden.filter((sel) => !/outline:\s*\d+px solid var\(--/.test(focusOf(sel)) || hides(focusOf(sel)));
  assert.deepEqual(missing, []);
});

test('見方と向きの押しボタンは、入れ物に切り落とされず、選んだ物の地の色にも紛れない枠を出す', () => {
  assert.match(focusOf('.bk-seg button'), /outline-offset:\s*-\d+px/);
  assert.match(focusOf('.bk-seg button[aria-pressed="true"]'), /outline-color:\s*var\(--accent-text\)/);
});

test('ポップアップは画面より高くならず、入らない候補は中のスクロールで見える（B-070）', () => {
  for (const sel of ['.bk-finder', '.bk-menu']) {
    const body = rules.filter((r) => r.sel === sel).map((r) => r.body).join(' ');
    assert.match(body, new RegExp(`max-height:[^;]*calc\\(100vh - ${POPUP_MARGIN * 2}px\\)`), sel);
    assert.match(body, /overflow:\s*auto/, sel);
  }
});

test('ボタンから開くメニューは、押したボタンの矩形を渡して、重ならない所に開く（B-070）', () => {
  const js = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/ui/web/blocks.js'), 'utf8');
  const bodyOf = (name: string) => js.match(new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n\\}\\n`))?.[0] ?? '';
  assert.match(bodyOf('menu'), /const r = at\.getBoundingClientRect\(\);[\s\S]*putPopup\(m, r\.left, r\.bottom \+ 4, r\);/);
  assert.match(bodyOf('putPopup'), /placePopup\([^;]*, avoid\);/);
  assert.match(bodyOf('putPopup'), /maxHeight/);
});
