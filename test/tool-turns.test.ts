/**
 * ツールを続けて呼ぶ会話の並び（src/runtime/tool-turns.ts）。
 *
 * 期待する並びは、Qwen3.5 の GGUF に入っている公式の型（`tokenizer.chat_template`）の出力から写した物。本物のライブラリの型でも
 * 同じ並びになることは、ライブラリが在る場所で `test/inproc-contract.test.ts` が見る。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InProcRuntime } from '../src/runtime/inproc.ts';
import { tempDir } from './tmp.ts';
import { joinToolTurns, shapeToolTurns } from '../src/runtime/tool-turns.ts';
import { NUDGE, OFFICIAL, TALK, MID_RULE, MID_RULE_TEXT } from './tool-turns-fixture.ts';

type Item = { type: string; text?: string; response?: unknown[] };
type Call = { type: 'functionCall'; name: string; params: unknown; result: string; startsNewChunk?: boolean };

/** ライブラリの記号の文字。利用者の文字（ただの文字列）と分けて持つ。 */
class Mark { value: string; constructor(value: string) { this.value = value; } }
/** ライブラリの文字の入れ物。隣り合う記号は 1 つにまとめる（本物と同じ）。 */
class Text {
  values: (string | Mark)[];
  constructor(values: unknown[]) {
    this.values = [];
    for (const v of values as (string | Mark)[]) {
      const last = this.values.at(-1);
      if (v instanceof Mark && last instanceof Mark) this.values[this.values.length - 1] = new Mark(last.value + v.value);
      else if ((v instanceof Mark ? v.value : v) !== '') this.values.push(v);
    }
  }
  mapValues(map: (v: unknown) => unknown): Text { return new Text(this.values.map(map)); }
  tokenize(): unknown[] { return [this.toString()]; }
  toString(): string { return this.values.map((v) => (v instanceof Mark ? v.value : v)).join(''); }
}

/** ライブラリの Qwen の型の代わり（3.22.5 の書き方のまま）。 */
function qwen(wrapperName = 'Qwen') {
  return {
    wrapperName, variation: '3.5', _flatFunctionResultString: false,
    generateContextState(o: { chatHistory: unknown[] }) {
      const out: unknown[] = [];
      const items = o.chatHistory as Item[];
      items.forEach((item, at) => {
        if (item.type !== 'model') { out.push(new Mark(`<|im_start|>${item.type}\n`), item.text, new Mark('<|im_end|>\n')); return; }
        out.push(new Mark('<|im_start|>assistant\n'));
        let chunk: Call[] = [];
        const flush = (): void => {
          if (chunk.length === 0) return;
          chunk.forEach((c, i) => out.push(i > 0 ? '\n' : '', new Mark('<tool_call>\n<function='), `${c.name}>\n<parameter=params>\n${JSON.stringify(c.params)}`, new Mark('\n</parameter>\n</function>\n</tool_call>')));
          out.push(new Mark('<|im_end|>\n<|im_start|>user'));
          for (const c of chunk) out.push(new Mark('\n<tool_response>\n'), this._flatFunctionResultString ? c.result : JSON.stringify(c.result), new Mark('\n</tool_response>'));
          out.push(new Mark('<|im_end|>\n<|im_start|>assistant\n'));
          chunk = [];
        };
        for (const part of item.response ?? []) {
          if (typeof part === 'string') { flush(); out.push(part); continue; }
          if ((part as Call).startsNewChunk) flush();
          chunk.push(part as Call);
        }
        flush();
        if (at < items.length - 1) out.push(new Mark('<|im_end|>\n'));
      });
      return { contextText: new Text(out), stopGenerationTriggers: ['end'] };
    },
  };
}

const written = (w: ReturnType<typeof qwen>, chatHistory: unknown[]): string => String(w.generateContextState({ chatHistory }).contextText);
const call = (name: string, result: string): Call => ({ type: 'functionCall', name, params: {}, result });

describe('ツールを続けて呼ぶ会話の並び', () => {
  test('直すと、公式の型の並びになる（結果はそのままの文字、促しの一言と空の返事は無い）', () => {
    const w = qwen();
    assert.equal(shapeToolTurns(w, NUDGE), true);
    assert.equal(written(w, TALK), OFFICIAL);
  });
  test('足した決まりが結果のあとに在っても、空の返事を挟まず、促しの一言も書かない', () => {
    const w = qwen(); shapeToolTurns(w, NUDGE);
    assert.equal(written(w, MID_RULE), MID_RULE_TEXT);
  });
  test('結果の文字に記号と同じ並びが在っても、消さない', () => {
    const w = qwen(); shapeToolTurns(w, NUDGE);
    const inside = '<|im_start|>assistant\n<|im_end|>\n';
    assert.ok(written(w, [{ type: 'user', text: 'x' }, { type: 'model', response: [call('a', inside)] }]).includes(`<tool_response>\n${inside}\n</tool_response>`));
  });
  test('止める合図など、並びのほかに型が返す物は、そのまま通す', () => {
    const w = qwen(); shapeToolTurns(w, NUDGE);
    assert.deepEqual(w.generateContextState({ chatHistory: TALK }).stopGenerationTriggers, ['end']);
  });
  test('Qwen でない型では、促しの一言だけを外す（記号の並びと結果の書き方は、その型のまま）', () => {
    const w = qwen('Llama3.1'); shapeToolTurns(w, NUDGE);
    const text = written(w, TALK);
    assert.equal(text.includes(NUDGE), false);
    assert.ok(text.includes('"1\\tconst a'));
    assert.equal(w._flatFunctionResultString, false);
  });
  test('並びを作る口が無い型には、何もしない', () => {
    assert.equal(shapeToolTurns(undefined, NUDGE), false);
    assert.equal(shapeToolTurns({ wrapperName: 'Qwen' }, NUDGE), false);
  });
});

describe('促しの一言を外す', () => {
  const user = (text: string): Item => ({ type: 'user', text });
  test('ツールの結果のあとでない一言は、残す', () => {
    const h = [user('x'), { type: 'model', response: ['途中まで'] }, user(NUDGE), { type: 'model', response: [] }];
    assert.deepEqual(joinToolTurns(h, NUDGE), h);
  });
  test('ツールの結果のあとに利用者が言ったことは、残す', () => {
    const h = [user('x'), { type: 'model', response: [call('a', '1')] }, user('やっぱり b を'), { type: 'model', response: [] }];
    assert.deepEqual(joinToolTurns(h, NUDGE), h);
  });
  test('並べて呼んだ 2 つは並べたまま、次の回の呼び出しは別の回として続ける', () => {
    const h = [user('x'), { type: 'model', response: [call('a', '1'), call('b', '2')] }, user(NUDGE), { type: 'model', response: [call('c', '3')] }];
    const [, joined] = joinToolTurns(h, NUDGE) as Item[];
    assert.deepEqual((joined!.response as Call[]).map((c) => [c.name, c.startsNewChunk ?? false]), [['a', false], ['b', false], ['c', true]]);
  });
  test('渡した履歴は書き換えない', () => {
    const before = JSON.stringify(TALK);
    joinToolTurns(TALK, NUDGE);
    assert.equal(JSON.stringify(TALK), before);
  });
});

describe('モデルに頼む口', () => {
  /** ツールの結果で終わる会話を頼み、モデルが読む並びを返す。 */
  const readBy = async (wrapperName: string): Promise<{ asked: string; text: string }> => {
    const dir = await tempDir('aas-turns-');
    await writeFile(join(dir, 'm.gguf'), 'GGUF');
    const got = { asked: '', text: '' };
    const load = async () => ({
      getLlama: async () => ({ loadModel: async () => ({ createContext: async () => ({ getSequence: () => ({}), dispose: async () => {} }) }) }),
      LlamaChatSession: class {
        chatWrapper = qwen(wrapperName);
        history: unknown[] = [];
        setChatHistory(h: unknown[]) { this.history = h; }
        async prompt(asked: string) {
          got.asked = asked;
          // ライブラリは、渡された一言を利用者の言葉として足し、空の返事から書き始める
          got.text = written(this.chatWrapper, [...this.history, { type: 'user', text: asked }, { type: 'model', response: [] }]);
          return 'はい';
        }
      },
    });
    const rt = new InProcRuntime({ modelsDir: dir, port: 0, load });
    try {
      const { baseUrl } = await rt.ensureLoaded('m.gguf');
      await (await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'm.gguf', stream: false, messages: [
          { role: 'user', content: 'a.js を直して' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c', content: '1\tx' },
        ] }),
      })).text();
    } finally { await rt.shutdown(); }
    return got;
  };
  test('ツールの結果のあとに、促しの一言を読ませない', async () => {
    const { asked, text } = await readBy('Qwen');
    assert.notEqual(asked, '');
    assert.equal(text.includes(asked), false);
    assert.ok(text.endsWith('<tool_response>\n1\tx\n</tool_response><|im_end|>\n<|im_start|>assistant\n'));
  });
  test('ツールを本文で渡すモデル（型が当てずっぽう）には、促しの一言を残す', async () => {
    const { asked, text } = await readBy('General');
    assert.ok(text.includes(asked));
  });
});
