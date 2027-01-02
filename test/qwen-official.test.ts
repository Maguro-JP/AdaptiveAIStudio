/**
 * 手元の Qwen3.5・3.6 に、モデルに入っている公式の型のとおりに会話を読ませ、ツールを呼ばせること（src/runtime/qwen-official.ts）。
 *
 * ライブラリの型は、ツールの引数を 1 つの JSON の文字列で書かせる。引用符の入ったコードを写し間違え、本物の 4B が同じ直しを
 * 繰り返して終わらなかった（帳簿の B-141）。
 */
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InProcRuntime } from '../src/runtime/inproc.ts';
import { CallHold, officialParts, readCall, useOfficial, withTools, type Part } from '../src/runtime/qwen-official.ts';
import type { ToolSpec } from '../src/runtime/tool-prompt.ts';
import { textParts } from './llama-text.ts';
import { OFFICIAL_NUDGE, OFFICIAL_TALK, OFFICIAL_TEXT, OFFICIAL_TOOLS } from './qwen-official-fixture.ts';
import { tempDir } from './tmp.ts';

const written = (parts: Part[]): string => parts.map((p) => (typeof p === 'string' ? p : p.control)).join('');
/** 最後の返事を書かせる所までの並び。 */
const text = (history: object[], tools: readonly ToolSpec[] = []): string =>
  written(officialParts(withTools(history as Parameters<typeof officialParts>[0], tools), OFFICIAL_NUDGE));
const call = (name: string, params: object, result = ''): object => ({ type: 'functionCall', name, params, result });

describe('会話の並び', () => {
  test('ツールを渡した会話が、公式の型の出力と 1 文字も違わない', () => {
    assert.equal(text(OFFICIAL_TALK, OFFICIAL_TOOLS), OFFICIAL_TEXT);
  });

  test('次の問いが来ても、前の返事は書いたときの並びのまま残す（読んだ分を読み直さない）', () => {
    const first = [{ type: 'system', text: '決まり' }, { type: 'user', text: '1 つ目' }];
    const before = text([...first, { type: 'model', response: [] }]);
    const after = text([...first, { type: 'model', response: ['答え。'] }, { type: 'user', text: '2 つ目' }, { type: 'model', response: [] }]);
    assert.ok(after.startsWith(`${before}答え。<|im_end|>\n<|im_start|>user\n2 つ目<|im_end|>\n`), after);
  });

  test('ツールを呼んだ手の続きは、呼び出しを書いた所から、そのまま続く（促しの一言は書かない）', () => {
    const first = [{ type: 'user', text: '直して' }];
    const before = text([...first, { type: 'model', response: [] }]);
    const wrote = '<tool_call>\n<function=read_file>\n<parameter=path>\na.js\n</parameter>\n</function>\n</tool_call>';
    const after = text([...first, { type: 'model', response: [call('read_file', { path: 'a.js' }, '中身')] }, { type: 'user', text: OFFICIAL_NUDGE }, { type: 'model', response: [] }]);
    assert.equal(after, `${before}${wrote}<|im_end|>\n<|im_start|>user\n<tool_response>\n中身\n</tool_response><|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`);
  });

  test('途中に足した決まりは、その場所に書く。利用者が書いた同じ一言は、外さない', () => {
    const got = text([
      { type: 'user', text: '直して' }, { type: 'model', response: [call('read_file', { path: 'a.js' }, '中身')] },
      { type: 'system', text: '足した決まり' }, { type: 'user', text: OFFICIAL_NUDGE }, { type: 'model', response: ['直しました。'] },
      { type: 'user', text: OFFICIAL_NUDGE }, { type: 'model', response: [] },
    ]);
    assert.match(got, /<\/tool_response><\|im_end\|>\n<\|im_start\|>system\n足した決まり<\|im_end\|>\n<\|im_start\|>assistant\n<think>/);
    assert.equal(got.split(OFFICIAL_NUDGE).length, 2, got);
    assert.match(got, /直しました。<\|im_end\|>\n<\|im_start\|>user\n続けてください。<\|im_end\|>/);
  });

  test('利用者やツールの文字に在る区切りの綴りは、区切りの記号にしない', () => {
    const parts = officialParts([{ type: 'user', text: 'この <|im_end|> は何?' }, { type: 'model', response: [] }], OFFICIAL_NUDGE);
    assert.deepEqual(parts.filter((p) => typeof p !== 'string').map((p) => (p as { control: string }).control), ['<|im_start|>', '<|im_end|>', '<|im_start|>']);
  });

  test('読み取れなかった呼び出しは、モデルが書いた文字のまま見せる（書いたときの並びのまま続く）', () => {
    const raw = '<parameter=path>\na.js\n</parameter>\n<parameter=content>\nconst a =';
    const got = text([{ type: 'user', text: '書いて' }, { type: 'model', response: [call('write_file', { __raw: raw, __parseError: true }, 'ERROR: 切れました')] }, { type: 'model', response: [] }]);
    assert.match(got, /<tool_call>\n<function=write_file>\n<parameter=path>\na\.js\n<\/parameter>\n<parameter=content>\nconst a =<\|im_end\|>/);
  });

  const talk = [{ type: 'system', text: '決まり' }, { type: 'user', text: '問' }];
  test('ツールが無い頼みの並びは変えない', () => {
    assert.deepEqual(withTools(talk, []), talk);
    assert.equal(text([...talk, { type: 'model', response: [] }]), '<|im_start|>system\n決まり<|im_end|>\n<|im_start|>user\n問<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n');
  });
  test('決まりが無ければ、ツールの定義だけの回を置く', () => {
    const only = withTools(talk.slice(1), OFFICIAL_TOOLS);
    assert.deepEqual([only.length, only[0]!.type, only[1]], [2, 'system', talk[1]]);
  });
});

describe('どの型を直すか', () => {
  const wrapper = (o: { wrapperName?: string; variation?: string } = {}) => ({
    wrapperName: 'Qwen', variation: '3.5', settings: { segments: { thought: { openOnResponseStart: true } } },
    generateContextState: (s: { chatHistory: unknown[] }) => ({ contextText: textParts.LlamaText('ライブラリの並び'), stopGenerationTriggers: [s.chatHistory.length] }),
    ...o,
  });
  const write = (w: ReturnType<typeof wrapper>) => w.generateContextState({ chatHistory: withTools(OFFICIAL_TALK, OFFICIAL_TOOLS) });

  test('Qwen3.5 の型だけを直す。止める合図など、並びのほかの物は、ライブラリの物を使う', () => {
    const now = wrapper();
    assert.equal(useOfficial(now, textParts, OFFICIAL_NUDGE), true);
    assert.equal(String(write(now).contextText), OFFICIAL_TEXT);
    assert.deepEqual(write(now).stopGenerationTriggers, [1]);
    // 空の考えごとは、こちらが並びに置く。ライブラリに、書き始めを考えごとの続きだと思わせない
    assert.equal(now.settings.segments.thought.openOnResponseStart, false);
  });
  test('Qwen3.5 の型だけ、ツールの定義を先に書かせる', () => {
    const order = (variation: string): string => {
      const w = wrapper({ variation });
      useOfficial(w, textParts, OFFICIAL_NUDGE);
      return String(w.generateContextState({ chatHistory: withTools([{ type: 'system', text: '決まり' }, { type: 'user', text: '問' }], OFFICIAL_TOOLS) }).contextText);
    };
    assert.match(order('3.5'), /^<\|im_start\|>system\n# Tools\n[\s\S]*決まり<\|im_end\|>\n<\|im_start\|>user\n問<\|im_end\|>\n$/);
    assert.equal(order('3'), 'ライブラリの並び');
  });
  test('ほかの型と、部品を持たないライブラリでは、何も変えない', () => {
    for (const [w, lib] of [[wrapper({ variation: '3' }), textParts], [wrapper({ wrapperName: 'Gemma' }), textParts], [wrapper(), {}]] as const) {
      assert.equal(useOfficial(w, lib, OFFICIAL_NUDGE), false);
      assert.equal(String(write(w).contextText), 'ライブラリの並び');
      assert.equal(w.settings.segments.thought.openOnResponseStart, true);
    }
    assert.equal(useOfficial(undefined, textParts, OFFICIAL_NUDGE), false);
  });
  test('履歴が長くてライブラリが縮めた文（文字でない形）も、文字として書く', () => {
    const now = wrapper();
    useOfficial(now, textParts, OFFICIAL_NUDGE);
    const got = now.generateContextState({ chatHistory: [{ type: 'system', text: ['縮めた', '決まり'] }, { type: 'user', text: '問' }, { type: 'model', response: ['途中まで'] }] });
    assert.match(String(got.contextText), /^<\|im_start\|>system\n縮めた,?決まり<\|im_end\|>[\s\S]*<\/think>\n\n途中まで$/);
  });
});

describe('呼び出しの読み取り', () => {
  const TOOLS: ToolSpec[] = [{
    name: 'put', parameters: {
      type: 'object', properties: {
        path: { type: 'string' }, text: { type: 'string' }, kind: { type: 'string', enum: ['a', 'b'] }, n: { type: 'number' }, i: { type: ['integer', 'null'] },
        all: { type: 'boolean' }, list: { type: 'array' }, box: { anyOf: [{ type: 'object' }, { type: 'null' }] }, free: {}, mixed: { type: ['string', 'number'] },
      },
    },
  }];
  const wrote = (args: Record<string, string>): string =>
    `<tool_call>\n<function=put>\n${Object.entries(args).map(([k, v]) => `<parameter=${k}>\n${v}\n</parameter>\n`).join('')}</function>\n</tool_call>`;
  const argsOf = (body: string, cut = false): unknown => readCall(body, TOOLS, cut).call?.args;

  test('文字の引数は、引用符も、字下げも、空行も、書いたまま受ける（JSON として読まない）', () => {
    for (const value of ['"Hello, "', '  const a = `x`;\n\n\treturn "\\n";', '123', 'true', 'null', '{"a": 1}', '', '<b>太字</b>', 'a\n', '</parameter> は閉じる記号']) {
      assert.deepEqual(argsOf(wrote({ text: value })), { text: value }, JSON.stringify(value));
    }
  });

  test('文字でない引数は、ツールの定義の型にする。読めない物は、文字のまま渡す（何が違うかは、ツールが言う）', () => {
    const cases: [string, string, unknown][] = [
      ['n', '12', 12], ['n', ' -1.5 ', -1.5], ['i', '3', 3], ['all', 'true', true], ['all', 'False', false], ['kind', ' a ', 'a'], ['mixed', '12', '12'],
      ['list', '[{"find": "a\nb", "replace": ""}]', [{ find: 'a\nb', replace: '' }]], ['box', '{"a": [1]}', { a: [1] }],
      ['free', '{"a": 1}', { a: 1 }], ['free', '12', '12'], ['n', '十', '十'], ['list', 'a, b', 'a, b'], ['知らない名前', '12', '12'],
    ];
    for (const [key, value, want] of cases) assert.deepEqual(argsOf(wrote({ [key]: value })), { [key]: want }, `${key}=${value}`);
    for (const value of ['null', 'None', '']) assert.deepEqual(argsOf(wrote({ path: 'a', i: value, all: value })), { path: 'a' }, `付けなかったのと同じ: ${value}`);
  });

  test('呼び出しの手前の文と、呼び出しを分ける。呼び出しの無い文は、そのまま', () => {
    assert.deepEqual(readCall(`読みます。\n\n${wrote({ path: 'a' })}`, TOOLS, false), { said: '読みます。\n\n', call: { name: 'put', args: { path: 'a' } } });
    assert.deepEqual(readCall('1 < 2 です。<tool> は無い', TOOLS, false), { said: '1 < 2 です。<tool> は無い' });
    for (const head of ['<tool_call>', '<tool_call>\n', '<tool_call>\n<fun', '<tool_call>\n<function=pu']) {
      assert.deepEqual(readCall(`読みます。${head}`, TOOLS, true), { said: '読みます。' }, `名前を書き終える前に終わった: ${head}`);
    }
  });

  test('言い終えていれば、閉じる記号や始まりの記号の書き忘れを受ける', () => {
    const whole = wrote({ path: 'a.js', n: '2' });
    const want = { path: 'a.js', n: 2 };
    for (const [what, body] of [
      ['始まりの <tool_call> が無い', whole.replace('<tool_call>\n', '')],
      ['終わりの </tool_call> が無い', whole.replace('\n</tool_call>', '')],
      ['</function> が無い', whole.replace('</function>\n', '')],
      ['どちらの終わりも無い', whole.replace('</function>\n</tool_call>', '')],
      ['最後の </parameter> が無い', whole.replace('\n</parameter>\n</function>', '\n</function>')],
      ['1 行に詰めて書いた', whole.replaceAll('\n', '')],
    ] as const) assert.deepEqual(argsOf(body), want, what);
  });

  test('途中で切れた呼び出しは、どこで切れても、動かす物として返さない', () => {
    const whole = wrote({ path: 'a.js', text: 'const a = 1;\nconst b = 2;' });
    const done = whole.indexOf('</function>') + '</function>'.length;
    for (let n = '<tool_call>\n<function=put>'.length; n < done; n += 1) {
      const got = readCall(whole.slice(0, n), TOOLS, true);
      assert.ok(!got.call && got.broken?.name === 'put', whole.slice(0, n));
      assert.ok(whole.includes(got.broken.raw));
    }
    assert.ok(readCall(whole.slice(0, done), TOOLS, true).call);
  });

  test('言い終えていても、引数の途中で終わった呼び出しは、動かす物として返さない', () => {
    assert.deepEqual(readCall('<tool_call>\n<function=put>\n<parameter=text>\nconst a', TOOLS, false), { said: '', broken: { name: 'put', raw: '<parameter=text>\nconst a' } });
    assert.ok(!readCall('<tool_call>\n<function=put>\npath は a.js です', TOOLS, false).call);
  });

  test('書き出した呼び出しを読み取ると、同じ引数に戻る（記号の多い文字を 400 通り）', () => {
    let seed = 7;
    const pick = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const bits = ['"', "'", '`', '\\', '\n', '\t', ' ', '<', '>', '/', '{', '}', '[', ']', ':', ',', '=', 'a', '1', 'あ', '</', '<parameter=', '</parameter>', '<function=', '</function>', '<tool_call>', '</tool_call>'];
    for (let i = 0; i < 400; i += 1) {
      const value = Array.from({ length: pick(12) }, () => bits[pick(bits.length)]!).join('');
      // 引数の終わりと同じ並びを丸ごと含む中身だけは、区別できない（公式の形の限り）
      if (/<\/parameter>\s*(?:<parameter=|<\/function>|<\/tool_call>|$)|\n<\/function>\s*(?:<\/tool_call>|$)/.test(value)) continue;
      const body = written(officialParts([{ type: 'model', response: [call('put', { path: 'p', text: value, n: i }, '')] }, { type: 'user', text: '次' }], ''));
      const at = body.indexOf('<tool_call>');
      assert.deepEqual(readCall(body.slice(at, body.indexOf('<|im_end|>', at)), TOOLS, true).call, { name: 'put', args: { path: 'p', text: value, n: i } }, JSON.stringify(value));
    }
  });
});

describe('出来た端から見せる', () => {
  const TOOLS: ToolSpec[] = [{ name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
  const CALL = '<tool_call>\n<function=read_file>\n<parameter=path>\na.js\n</parameter>\n</function>\n</tool_call>';
  /** 1 文字ずつ流し、見せた文と、書き終えたと言った所（文字の数）を返す。 */
  const stream = (body: string) => {
    const hold = new CallHold(TOOLS);
    let shown = '';
    let done = -1;
    [...body].forEach((c, i) => { shown += hold.push(c); if (done < 0 && hold.done) done = i + 1; });
    return { shown, done, end: hold.end(false) };
  };

  test('呼び出しは 1 文字も見せず、手前の文は全部見せる。書き終えた所で、そう言う', () => {
    const said = 'a < b なら読みます。';
    const got = stream(`${said}\n\n${CALL}`);
    assert.deepEqual([got.shown, got.done], [said, [...`${said}\n\n${CALL}`].length]);
    assert.deepEqual(got.end.call, { name: 'read_file', args: { path: 'a.js' } });
  });

  test('呼び出しの無い文は、記号に似た綴りで終わっても、全部出る', () => {
    for (const body of ['答えです。', 'a <', '<tool_', '<div>\n  <fun\n</div>', '空行\n\nのあと']) {
      const got = stream(body);
      assert.equal(got.shown + got.end.said, body);
      assert.equal(got.done, -1);
    }
  });

  test('中身に </tool_call> と書いてある間は、書き終えたと言わない', () => {
    const got = stream(CALL.replace('a.js', '例: </tool_call>\nまで'));
    assert.equal(got.end.call?.args.path, '例: </tool_call>\nまで');
    assert.equal(got.done, [...CALL.replace('a.js', '例: </tool_call>\nまで')].length);
  });
});

describe('本体を通して', () => {
  const running: InProcRuntime[] = [];
  afterEach(async () => { for (const r of running.splice(0)) await r.shutdown(); });
  const TOOLS = [{ type: 'function', function: { name: 'write_file', description: '書く', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } }];
  const CALL = '<tool_call>\n<function=write_file>\n<parameter=path>\na.js\n</parameter>\n<parameter=content>\nconst a = "x";\n</parameter>\n</function>\n</tool_call>';
  interface Seen { functions?: unknown; prompt?: string; wrote: string }

  /** 作り物のモデル。`says` を 1 文字ずつ、止める合図が来るまで書く。`end` は、書き終えたあとに起きること。 */
  async function serve(says: string, end: 'eogToken' | 'maxTokens' | 'throw' = 'eogToken') {
    const seen: Seen = { wrote: '' };
    const load = async () => ({
      getLlama: async () => ({ loadModel: async () => ({ createContext: async () => ({ getSequence: () => ({}), dispose: async () => undefined }) }) }),
      ...textParts,
      LlamaChatSession: class {
        readonly chatWrapper = { wrapperName: 'Qwen', variation: '3.5', generateContextState: (_: { chatHistory: unknown[] }) => ({ contextText: textParts.LlamaText('') }) };
        #history: unknown[] = [];
        setChatHistory(h: unknown[]) { this.#history = h; }
        async prompt(): Promise<string> { throw new Error('promptWithMeta を使う'); }
        async promptWithMeta(asked: string, o: { functions?: unknown; signal: AbortSignal; onTextChunk?: (t: string) => void }) {
          seen.functions = o.functions;
          seen.prompt = String(this.chatWrapper.generateContextState({ chatHistory: [...this.#history, { type: 'user', text: asked }, { type: 'model', response: [] }] }).contextText);
          for (const c of says) { if (o.signal.aborted) break; seen.wrote += c; o.onTextChunk?.(c); }
          if (end === 'throw') throw new Error('記憶が足りません');
          return { responseText: seen.wrote, stopReason: o.signal.aborted ? 'abort' : end };
        }
      },
    });
    const dir = await tempDir('aas-official-');
    await writeFile(join(dir, 'm.gguf'), 'GGUF');
    const logs: string[] = [];
    const rt = new InProcRuntime({ modelsDir: dir, port: 0, load, auxWindow: 0, onLog: (l) => logs.push(l) });
    running.push(rt);
    const { baseUrl } = await rt.ensureLoaded('m.gguf');
    const send = async (stream: boolean, messages: object[] = [{ role: 'system', content: '決まり' }, { role: 'user', content: '書いて' }], tools: object[] | undefined = TOOLS) => {
      seen.wrote = '';
      const res = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm.gguf', stream, tools, messages }) });
      type Call = { function: { name: string; arguments: string } };
      if (!stream) {
        const [c] = (await res.json() as { choices: { message: { content: string; tool_calls?: Call[] }; finish_reason: string }[] }).choices;
        return { text: c!.message.content, calls: c!.message.tool_calls ?? [], finish: c!.finish_reason };
      }
      const chunks = (await res.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => (JSON.parse(l.slice(6)) as { choices: { delta: { content?: string; tool_calls?: Call[] }; finish_reason: string | null }[] }).choices[0]!);
      return { text: chunks.map((c) => c.delta.content ?? '').join(''), calls: chunks.flatMap((c) => c.delta.tool_calls ?? []), finish: chunks.at(-1)!.finish_reason };
    };
    return { send, seen, logs };
  }

  for (const stream of [true, false]) {
    describe(stream ? '流して返す道' : 'まとめて返す道', () => {
      test('書いた呼び出しを、書いたままの引数で持ち帰る。呼び出しの文字は、会話に出さない', async () => {
        const { send, seen } = await serve(`書きます。\n\n${CALL}\n次に、確かめます。`);
        const got = await send(stream);
        assert.deepEqual([got.text, got.finish, got.calls.length, got.calls[0]!.function.name], ['書きます。', 'tool_calls', 1, 'write_file']);
        assert.deepEqual(JSON.parse(got.calls[0]!.function.arguments), { path: 'a.js', content: 'const a = "x";' });
        // 1 つ書いたら止める（結果を見る前に、続きを書かせない）
        assert.equal(seen.wrote, `書きます。\n\n${CALL}`);
        // ライブラリのツールの仕組みは使わず、ツールの定義は、決まりの前に文字で渡す
        assert.equal(seen.functions, undefined);
        assert.match(seen.prompt!, /^<\|im_start\|>system\n# Tools\n[\s\S]*"name": "write_file"[\s\S]*<\/IMPORTANT>\n\n決まり<\|im_end\|>\n<\|im_start\|>user\n書いて<\|im_end\|>\n<\|im_start\|>assistant\n<think>\n\n<\/think>\n\n$/);
      });

      test('出力の上限で切れた呼び出しは、切れたと分かる形で返し、次の手では、書いたままの文字で見せる', async () => {
        const half = CALL.slice(0, CALL.indexOf('"x"'));
        const { send, seen } = await serve(half, 'maxTokens');
        const got = await send(stream);
        const raw = half.slice(half.indexOf('<parameter=path>'));
        assert.deepEqual([got.text, got.finish, got.calls.map((c) => c.function)], ['', 'length', [{ name: 'write_file', arguments: raw }]]);
        await send(stream, [
          { role: 'user', content: '書いて' }, { role: 'assistant', content: '', tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'write_file', arguments: raw } }] },
          { role: 'tool', tool_call_id: 'call_0', content: 'ERROR: 切れました' },
        ]);
        assert.ok(seen.prompt!.includes(`</think>\n\n${half}<|im_end|>\n<|im_start|>user\n<tool_response>\nERROR: 切れました\n</tool_response><|im_end|>\n`), seen.prompt);
      });

      test('言い終えたのに読み取れない呼び出しも、黙って捨てない', async () => {
        const got = await (await serve('<tool_call>\n<function=write_file>\n{"path": "a.js"}\n</function>\n</tool_call>')).send(stream);
        assert.deepEqual([got.finish, got.calls.map((c) => c.function.arguments)], ['tool_calls', ['{"path": "a.js"}\n</function>\n</tool_call>']]);
      });

      test('引数の中で同じ並びを繰り返したら、止めて、その呼び出しは捨てる', async () => {
        const { send, seen, logs } = await serve(`${CALL.slice(0, CALL.indexOf('"x"'))}${'0'.repeat(5000)}`);
        const got = await send(stream);
        assert.deepEqual([got.finish, got.calls], ['length', []]);
        assert.ok(seen.wrote.length < 1500, String(seen.wrote.length));
        assert.ok(logs.some((l) => l.includes('ツールの呼び出しの引数で')), logs.join('\n'));
      });

      test('ツールを渡していない頼みでは、呼び出しに似た文も、そのまま答えとして出す', async () => {
        const got = await (await serve(`例: ${CALL}`)).send(stream, undefined, []);
        assert.deepEqual([got.text, got.finish, got.calls], [`例: ${CALL}`, 'stop', []]);
      });
    });
  }

  test('呼び出しを書いている途中で落ちたら、途中までの呼び出しは渡さず、落ちたと言う', async () => {
    const got = await (await serve(CALL.slice(0, CALL.indexOf('"x"')), 'throw')).send(true);
    assert.deepEqual([got.finish, got.calls], ['error', []]);
    assert.match(got.text, /記憶が足りません/);
  });
});
