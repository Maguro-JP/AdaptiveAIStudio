/**
 * モデルを読むライブラリとの約束。
 *
 * inproc.ts は node-llama-cpp の形に寄りかかっている。試験では読み込みを
 * 差し替えているので、**本物の形が変わっても気づけない**。
 * ライブラリがある場所では、こちらが呼んでいる形が本当にあるかを見る。
 *
 * 本物のモデルは用意できない（数GBある）ので、読ませはしない。
 * 「呼べる形か」だけを見る。**動くことの証明ではない**と、はっきりさせておく。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { installRoot } from '../src/core/home.ts';
import type { WrapperLike } from '../src/runtime/keep-head.ts';
import { useOfficial, withTools, type TextParts } from '../src/runtime/qwen-official.ts';
import { shapeToolTurns } from '../src/runtime/tool-turns.ts';
import { OFFICIAL_NUDGE, OFFICIAL_TALK, OFFICIAL_TEXT, OFFICIAL_TOOLS } from './qwen-official-fixture.ts';
import { MID_RULE, MID_RULE_TEXT, NUDGE, OFFICIAL, TALK } from './tool-turns-fixture.ts';
const LLAMA_LIB = 'node-llama-cpp'; // 型検査に解決させない（src/runtime/inproc.ts 参照）

const DIST = join(installRoot(), 'node_modules', 'node-llama-cpp', 'dist');

/*
 * 入っていない場所（作業コピーの既定）では飛ばす。
 *
 * **`dist/` が在るかだけを見ていた。**組んだものは `dist/` ごと入るが、
 * 型宣言（`.d.ts`）は落とす。飛ばす側にも回らず、読みに行って
 * 「そんなファイルは無い」で落ちた（組んだものの中で回して出た。3 件）。
 *
 * ここで見たいのは本物の宣言なので、**宣言そのものが在るか**で決める。
 * 組んだものの中では、ライブラリは組んだ時点で固まっていて、ずれようが
 * ないので、確かめる意味も無い。
 */
const has = await stat(join(DIST, 'index.d.ts')).then(() => true, () => false);
const onlyWithLib = {
  skip: has ? false : 'node-llama-cpp の型宣言がありません（組んだものには入りません）',
};

async function d(...parts: string[]): Promise<string> {
  return readFile(join(DIST, ...parts), 'utf8');
}

describe('node-llama-cpp との約束', () => {
  test('入口が揃っている', onlyWithLib, async () => {
    const index = await d('index.d.ts');
    for (const name of ['getLlama', 'LlamaChatSession']) {
      assert.match(index, new RegExp(`\\b${name}\\b`), `${name} が無い`);
    }
  });

  test('こちらが呼んでいる形が、本物にある', onlyWithLib, async () => {
    // llama.loadModel({ modelPath })
    assert.match(await d('bindings', 'Llama.d.ts'), /loadModel\(options: LlamaModelOptions\)/);
    assert.match(await d('evaluator', 'LlamaModel', 'LlamaModel.d.ts'), /modelPath: string/);
    // model.createContext()
    assert.match(await d('evaluator', 'LlamaModel', 'LlamaModel.d.ts'),
      /createContext\(options\?: LlamaContextOptions\)/);
    // context.getSequence() と dispose()
    const ctx = await d('evaluator', 'LlamaContext', 'LlamaContext.d.ts');
    assert.match(ctx, /getSequence\(/);
    assert.match(ctx, /dispose\(\): Promise<void>/);
    // new LlamaChatSession({ contextSequence }).prompt(text) -> string
    const chat = await d('evaluator', 'LlamaChatSession', 'LlamaChatSession.d.ts');
    assert.match(chat, /contextSequence: LlamaContextSequence/);
    assert.match(chat, /prompt<[^>]*>\(prompt: string[\s\S]{0,400}?\): Promise<string>/);
  });

  test('ツールを続けて呼ぶ会話が、本物の型でも公式の並びになる', onlyWithLib, async () => {
    const lib = await import(pathToFileURL(join(DIST, 'index.js')).href) as { QwenChatWrapper: new (o: object) => WrapperLike };
    const wrapper = new lib.QwenChatWrapper({ variation: '3.5' });
    const write = (chatHistory: object[]): string => String(wrapper.generateContextState!({ chatHistory }).contextText);
    // 直す前は違う（ライブラリの側が直ったら、ここが落ちて知らせる。そのときは、こちらの直しを外せる）
    assert.notEqual(write(TALK), OFFICIAL);
    assert.equal(shapeToolTurns(wrapper, NUDGE), true);
    assert.equal(write(TALK), OFFICIAL);
    assert.equal(write(MID_RULE), MID_RULE_TEXT);
  });

  test('Qwen3.5 の型は、本物のライブラリでも、ツールの定義と引数まで公式の並びになる', onlyWithLib, async () => {
    const lib = await import(pathToFileURL(join(DIST, 'index.js')).href) as TextParts & { QwenChatWrapper: new (o: object) => WrapperLike };
    const wrapper = new lib.QwenChatWrapper({ variation: '3.5' });
    assert.equal(wrapper.settings?.segments?.thought?.openOnResponseStart, true, 'ライブラリが、書き始めを考えごとの続きと見なす設定');
    assert.equal(useOfficial(wrapper, lib, OFFICIAL_NUDGE), true);
    assert.equal(wrapper.settings?.segments?.thought?.openOnResponseStart, false);
    const state = wrapper.generateContextState!({ chatHistory: withTools(OFFICIAL_TALK, OFFICIAL_TOOLS) }) as unknown as { contextText: { values: unknown[] }; stopGenerationTriggers: unknown[] };
    assert.equal(String(state.contextText), OFFICIAL_TEXT);
    assert.ok(state.stopGenerationTriggers.length > 0, '返事の終わりで止める合図');
    // 区切りの記号だけを記号として渡す。利用者の文は、ただの文字
    assert.deepEqual([...new Set(state.contextText.values.filter((v) => typeof v !== 'string').map(String))], ['<|im_start|>', '<|im_end|>']);
    // 履歴が長いとき、ライブラリは文を自分の形にして渡してくる
    const shrunk = (lib.LlamaText!('縮めた', '決まり') as { toJSON: () => unknown }).toJSON();
    assert.match(String(wrapper.generateContextState!({ chatHistory: [{ type: 'system', text: shrunk }, { type: 'model', response: [] }] }).contextText), /^<\|im_start\|>system\n縮めた決まり<\|im_end\|>/);
  });

  test('実行ファイルを増やさない、が守られている', onlyWithLib, async () => {
    // この道を選んだ理由そのもの。.exe が混ざったら意味が無くなる。
    const { readdir } = await import('node:fs/promises');
    const bins = join(installRoot(), 'node_modules', '@node-llama-cpp');
    const found: string[] = [];
    const walk = async (at: string): Promise<void> => {
      for (const e of await readdir(at, { withFileTypes: true }).catch(() => [])) {
        const p = join(at, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.name.toLowerCase().endsWith('.exe')) found.push(p);
      }
    };
    await walk(bins);
    assert.deepEqual(found, [], '実行ファイルが混ざっている');
  });
});

describe('入っているなら、読み込めること', () => {
  // dist/index.js が在るだけでは足りない。import の時点で llama/ の JSON を
  // 読むので、そこを消したbundle は**在るのに読み込めない**。それを配った。
  test('import が通る', onlyWithLib, async () => {
    await import(LLAMA_LIB);
  });

  test('import 時に読む JSON が残っている', onlyWithLib, async () => {
    const at = join(installRoot(), 'node_modules', 'node-llama-cpp', 'llama', 'binariesGithubRelease.json');
    await stat(at);
  });

  test('build: never を受け付ける形が本物にある', onlyWithLib, async () => {
    // 無ければ既定で llama.cpp を取ってきて組みに行く。網の無い機械では固まる。
    assert.match(await d('bindings', 'getLlama.d.ts'), /build\?:.*"never"/);
    // 向こうの声（prebuilt binary was not found）を落とす口。
    assert.match(await d('bindings', 'getLlama.d.ts'), /logLevel\?:/);
    // 文脈の大きさを数で渡せること。auto に任せると 8GB の機械で足りなくなる。
    assert.match(await d('evaluator', 'LlamaContext', 'types.d.ts'), /contextSize\?: "auto" \| number/);
  });
});
