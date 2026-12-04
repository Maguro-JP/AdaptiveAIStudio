/**
 * 書いたあとに構文を確かめ、壊れていたらモデルに返す（src/agent/tools/syntax.ts）。
 * 書き込みは止めない。正しいもの・見ない種類には何も足さない。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { editFileTool, writeFileTool } from '../src/agent/tools/fs.ts';
import { jsonProblem, readNodeCheck, syntaxKind, syntaxNote, syntaxProblem } from '../src/agent/tools/syntax.ts';
import type { ToolContext } from '../src/agent/tools/types.ts';

function ctxAt(root: string): ToolContext {
  return { root, signal: new AbortController().signal, approve: () => Promise.resolve(true) };
}

describe('構文を見る種類', () => {
  test('JSON と JavaScript だけを見る', () => {
    assert.equal(syntaxKind('a/b.json'), 'json');
    assert.equal(syntaxKind('a.JS'), 'js');
    assert.equal(syntaxKind('a.mjs'), 'js');
    assert.equal(syntaxKind('a.cjs'), 'js');
    assert.equal(syntaxKind('a.ts'), undefined);
    assert.equal(syntaxKind('a.md'), undefined);
  });
  test('JSON: 正しければ何も言わず、壊れていれば 1 行で言う', () => {
    assert.equal(jsonProblem('{"a": 1}\n'), undefined);
    assert.equal(jsonProblem(''), undefined);
    assert.equal(jsonProblem('﻿{"a": 1}'), undefined);
    const bad = jsonProblem('{"a": 1,}');
    assert.ok(bad && bad.length > 0 && !bad.includes('\n'), String(bad));
  });
  test('node --check の出力から、行と誤りの文を取る', () => {
    const got = readNodeCheck('/w/a.js:3\n  return a +;\n            ^\n\nSyntaxError: Unexpected token \';\'\n    at wrapSafe (node:internal)\n');
    assert.equal(got, "3 行目: SyntaxError: Unexpected token ';'");
  });
});

describe('書いたあとに確かめる', () => {
  test('**壊れた JavaScript を書いたら、書いたうえで、行と誤りを返す**', async () => {
    const root = await tempDir('aas-syntax-');
    const r = await writeFileTool.run({ path: 'calc.js', content: 'function add(a, b) {\n  return a + b;\n' }, ctxAt(root));
    assert.equal(r.isError ?? false, false);
    assert.match(r.content, /作成: calc\.js/);
    assert.match(r.content, /calc\.js は構文が壊れています/);
    assert.match(r.content, /SyntaxError/);
    assert.match(r.content, /read_file で読み直し/);
    // 書き込みは止めない（戻せる。直させる）
    assert.equal(await readFile(join(root, 'calc.js'), 'utf8'), 'function add(a, b) {\n  return a + b;\n');
  });
  test('正しい JavaScript には何も足さない（CommonJS でも ESM でも）', async () => {
    const root = await tempDir('aas-syntax-');
    const a = await writeFileTool.run({ path: 'a.js', content: 'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };\n' }, ctxAt(root));
    assert.equal(a.content.includes('構文'), false, a.content);
    const b = await writeFileTool.run({ path: 'b.mjs', content: "import { join } from 'node:path';\nexport const p = join('a', 'b');\n" }, ctxAt(root));
    assert.equal(b.content.includes('構文'), false, b.content);
  });
  test('**壊れた JSON を書いたら返す**。正しい JSON には足さない', async () => {
    const root = await tempDir('aas-syntax-');
    const bad = await writeFileTool.run({ path: 'settings.json', content: '{\n  "name": "demo",\n}\n' }, ctxAt(root));
    assert.match(bad.content, /settings\.json は構文が壊れています/);
    const good = await writeFileTool.run({ path: 'settings.json', content: '{\n  "name": "demo"\n}\n' }, ctxAt(root));
    assert.equal(good.content.includes('構文'), false, good.content);
  });
  test('**edit_file で壊れたときも返す**（書き換える道は 1 本）', async () => {
    const root = await tempDir('aas-syntax-');
    await writeFile(join(root, 'calc.js'), 'function add(a, b) {\n  return a - b;\n}\n');
    const r = await editFileTool.run({ path: 'calc.js', find: 'return a - b;\n}', replace: 'return a + b;' }, ctxAt(root));
    assert.match(r.content, /更新: calc\.js/);
    assert.match(r.content, /構文が壊れています/);
  });
  test('見ない種類（.txt・.ts）には何も足さない', async () => {
    const root = await tempDir('aas-syntax-');
    const t = await writeFileTool.run({ path: 'note.txt', content: 'function (' }, ctxAt(root));
    assert.equal(t.content.includes('構文'), false);
    const ts = await writeFileTool.run({ path: 'a.ts', content: 'const a: number = ;' }, ctxAt(root));
    assert.equal(ts.content.includes('構文'), false);
  });
  test('確かめを動かせないとき（Node を起こせない）は、黙る', async () => {
    const root = await tempDir('aas-syntax-');
    await writeFile(join(root, 'a.js'), 'function (');
    assert.equal(await syntaxProblem(join(root, 'a.js'), 'function (', join(root, 'no-such-node')), undefined);
  });
  test('足す 1 行は、ファイルの名前と誤りを含む', () => {
    assert.match(syntaxNote('a.js', '3 行目: SyntaxError: x'), /a\.js は構文が壊れています（3 行目: SyntaxError: x）/);
  });
});
