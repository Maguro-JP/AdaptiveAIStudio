/**
 * 頼みの頭（ツールの定義と決まり）を、次の頼みで読み直さないこと（src/runtime/keep-head.ts）。
 *
 * KV を途中から消せないモデルは、食い違いより手前のチェックポイントまでしか戻れない。ライブラリは頭の終わりには置かないので、
 * 新しい頼みのたびに、ツールの定義と決まりを最初から読んでいた（4B・CPU で、頼みごとに 130〜300 秒）。
 */
import { afterEach, describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InProcRuntime } from '../src/runtime/inproc.ts';
import { HEAD_MIN, HEAD_STEP, inputTokens, keepHead, toolsFirst, TURN_CHECKPOINTS, type WrapperLike } from '../src/runtime/keep-head.ts';
import { tempDir } from './tmp.ts';

const running: InProcRuntime[] = [];
afterEach(async () => { for (const r of running.splice(0)) await r.shutdown(); });

type Item = { type: string; text?: unknown; response?: unknown[] };

/** ライブラリの型の代わり。1 文字を 1 トークンとして数える。ライブラリと同じに、ツールの定義を決まりの後ろに書く。 */
function wrapper(variation = '3.5') {
  return {
    wrapperName: 'Qwen', variation,
    generateAvailableFunctionsSystemText: (f: unknown) => ({ toJSON: () => `[${JSON.stringify(f)}]` }),
    addAvailableFunctionsSystemMessageToHistory(h: readonly unknown[], f?: unknown): readonly unknown[] {
      const at = (h as Item[]).findIndex((i) => i.type !== 'system');
      return f ? [...h.slice(0, at), { type: 'system', text: this.generateAvailableFunctionsSystemText(f).toJSON() }, ...h.slice(at)] : h;
    },
    generateContextState(o: { chatHistory: unknown[]; availableFunctions?: unknown }) {
      const text = (this.addAvailableFunctionsSystemMessageToHistory(o.chatHistory, o.availableFunctions) as Item[])
        .map((i) => `<${i.type}>${i.text ?? (i.response ?? []).join('')}`).join('\n');
      return { contextText: { tokenize: () => [...text] as unknown[] } };
    },
  };
}

/** ライブラリの sequence の代わり。巻き戻しは、チェックポイントまでしかできない（`hybrid` のとき）。 */
class Seq {
  held: unknown[] = [];
  marks: number[] = [];
  read = 0;
  steps: number[] = [];
  readonly needsCheckpoints: boolean;
  constructor(hybrid: boolean) { this.needsCheckpoints = hybrid; }
  get nextTokenIndex(): number { return this.held.length; }
  compareContextTokens(t: unknown[]) {
    let n = 0;
    while (n < t.length && n < this.held.length && t[n] === this.held[n]) n += 1;
    return { firstDifferentIndex: n };
  }
  async adaptStateToTokens(t: unknown[]) {
    const same = this.compareContextTokens(t).firstDifferentIndex;
    if (same === this.held.length) return;
    this.marks = this.marks.filter((m) => m <= same);
    this.held = this.held.slice(0, this.needsCheckpoints ? Math.max(0, ...this.marks) : same);
  }
  async evaluateWithoutGeneratingNewTokens(t: unknown[]) { this.held.push(...t); this.read += t.length; this.steps.push(t.length); }
  async takeCheckpoint() { if (!this.marks.includes(this.held.length)) this.marks.push(this.held.length); }
}

const RULES = '決まり。'.repeat(200);
const TOOLS = [{ type: 'function', function: { name: 'get_issue', description: '説明。'.repeat(300), parameters: { type: 'object', properties: {} } } }];

async function start(opts: { hybrid?: boolean; keepHead?: boolean; contextSize?: number; slowMs?: number } = {}) {
  const dir = await tempDir('aas-head-');
  await writeFile(join(dir, 'a.gguf'), 'x');
  const seqs: Seq[] = [];
  const asked: unknown[] = [];
  const load = async () => ({
    getLlama: async () => ({
      loadModel: async () => ({
        createContext: async () => ({
          getSequence: (o?: unknown) => { asked.push(o); const s = new Seq(opts.hybrid ?? true); seqs.push(s); return s; }, dispose: async () => undefined,
        }),
      }),
    }),
    LlamaChatSession: class {
      readonly sequence: Seq;
      readonly chatWrapper = wrapper();
      readonly model = { tokenizer: {} };
      #history: Item[] = [];
      constructor(o: { contextSequence: Seq }) { this.sequence = o.contextSequence; }
      setChatHistory(h: unknown[]) { this.#history = h as Item[]; }
      async prompt(text: string, o: { functions?: unknown; onTextChunk?: (t: string) => void } = {}) {
        const t = this.chatWrapper.generateContextState({
          chatHistory: [...this.#history, { type: 'user', text }, { type: 'model', response: [] }], availableFunctions: o.functions,
        }).contextText.tokenize();
        await this.sequence.adaptStateToTokens(t);
        await this.sequence.evaluateWithoutGeneratingNewTokens(t.slice(this.sequence.nextTokenIndex));
        await this.sequence.takeCheckpoint();
        if (opts.slowMs) await new Promise((r) => setTimeout(r, opts.slowMs));
        this.sequence.held.push('答', 'え');
        o.onTextChunk?.('答え');
        return '答え';
      }
    },
  });
  const logs: string[] = [];
  const rt = new InProcRuntime({
    modelsDir: dir, port: 0, load, sequences: 1, contextSize: opts.contextSize ?? 8192, auxWindow: 0, onLog: (l) => logs.push(l),
    ...(opts.slowMs ? { queueHeartbeatMs: opts.slowMs / 10 } : {}),
    ...(opts.keepHead === undefined ? {} : { keepHead: opts.keepHead }),
  });
  running.push(rt);
  const { baseUrl } = await rt.ensureLoaded('a.gguf');
  /** 新しい会話で 1 つ頼み、読んだトークンの数を返す。決まりの末尾（repo map）は、頼みごとに変わる。 */
  const ask = async (n: number, stream = false): Promise<number> => {
    const before = seqs[0]!.read;
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-priority': '0' },
      body: JSON.stringify({
        model: 'a.gguf', stream, tools: TOOLS,
        messages: [{ role: 'system', content: `${RULES}\n\nrepo map ${n}: ${'道'.repeat(60)}` }, { role: 'user', content: `${n} 番を教えて` }],
      }),
    });
    assert.ok((await res.text()).includes('答え'));
    return seqs[0]!.read - before;
  };
  return { ask, seqs, logs, asked, baseUrl };
}

describe('新しい頼みで、頭を読み直さない', () => {
  for (const stream of [false, true]) {
    test(`2 つ目はツールの定義を、3 つ目からは決まりも読み直さない（${stream ? '流して' : 'まとめて'}返す道）`, async () => {
      const { ask, logs } = await start();
      const got = [await ask(1, stream), await ask(2, stream), await ask(3, stream)];
      assert.ok(got[0]! > RULES.length + 900, `1 つ目は全部読む: ${got}`);
      assert.ok(got[1]! < got[0]! - 900 && got[1]! > RULES.length, `2 つ目は決まりから: ${got}`);
      assert.ok(got[2]! < 150, `3 つ目は変わった所から: ${got}`);
      assert.ok(logs.some((l) => l.includes('次の頼みのために残しました')));
    });
  }

  /** 流して返す道で 1 つ頼み、進みの合図の行を返す。 */
  const beatsOf = async (baseUrl: string): Promise<string[]> => {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'a.gguf', stream: true, tools: TOOLS, messages: [{ role: 'system', content: RULES }, { role: 'user', content: '問い' }] }),
    });
    return (await res.text()).match(/^: working .*$/gm) ?? [];
  };
  test('流して返す道では、読んでいる間の進みを「どこまで of 全部で」で言う', async () => {
    const beats = (await beatsOf((await start()).baseUrl)).map((l) => l.match(/\d+/g)!.map(Number) as [number, number]);
    assert.equal(beats[0]![0], HEAD_STEP);
    assert.ok(beats.length >= 2 && beats.every(([at, of]) => at <= of && of === beats[0]![1] && of > RULES.length + 900), JSON.stringify(beats));
  });

  test('コンテキストウィンドウに入り切らない頼みでは、全部の数を言わない（ライブラリが縮めて読むので、長さが変わる）', async () => {
    const beats = await beatsOf((await start({ contextSize: 1024, slowMs: 100 })).baseUrl);
    assert.ok(beats.length > 0 && beats.every((l) => /^: working \d+$/.test(l)), JSON.stringify(beats));
  });

  test('チェックポイントの数に上限を付けて口を開く（既定の 32 では、メモリを 1GB を超えて使う）', async () => {
    const { asked } = await start();
    assert.deepEqual(asked, [{ checkpoints: { max: TURN_CHECKPOINTS } }]);
  });

  test('切る（keepHead: false）と、毎回全部読む（対。直す前の形）', async () => {
    const { ask } = await start({ keepHead: false });
    const got = [await ask(1), await ask(2), await ask(3)];
    assert.deepEqual(got, [got[0], got[0], got[0]]);
  });

  test('KV を途中から消せるモデルでは、チェックポイントを置かない', async () => {
    const { ask, seqs, logs } = await start({ hybrid: false });
    await ask(1);
    assert.ok(await ask(2) < 150, '食い違った所から読む');
    assert.equal(seqs[0]!.steps.length, 2, '分けて読まない');
    assert.ok(!logs.some((l) => l.includes('次の頼みのために残しました')));
  });
});

describe('keepHead', () => {
  const lane = (sequence: Seq) => { const chatWrapper = wrapper(); toolsFirst(chatWrapper); return { sequence, chatWrapper, model: { tokenizer: {} } }; };
  const fns = { a: { description: 'あ'.repeat(2000) } };
  /** 決まり 1 つと問い 1 つの頼みの頭を読ませる。 */
  const read = (sequence: Seq, o: { signal?: AbortSignal; contextSize?: number; onRead?: () => void } = {}) => {
    const at = lane(sequence);
    return keepHead(at, inputTokens(at, [{ type: 'system', text: '決' }], '問', fns)!, {
      functions: fns, signal: o.signal ?? new AbortController().signal, contextSize: o.contextSize ?? 8192, ...(o.onRead ? { onRead: o.onRead } : {}),
    });
  };
  test('止める合図が来たら、次の区切りで読むのをやめ、途中にはチェックポイントを置かない', async () => {
    const seq = new Seq(true);
    const stop = new AbortController();
    const evaluate = seq.evaluateWithoutGeneratingNewTokens.bind(seq);
    seq.evaluateWithoutGeneratingNewTokens = async (t) => { await evaluate(t); stop.abort(); };
    assert.deepEqual(await read(seq, { signal: stop.signal }), []);
    assert.equal(seq.read, HEAD_STEP);
    assert.deepEqual(seq.marks, []);
  });
  test('頭の分は、手の終わりの分とは別に数えて置く（一緒に数えると、古い頭から捨てられる）', async () => {
    const seq = new Seq(true);
    const named: Array<[string, number]> = [];
    const withName = Object.assign(seq, { _takeNamedCheckpoint: async (name: string, max: number) => { named.push([name, max]); await seq.takeCheckpoint(); } });
    assert.equal((await read(withName)).length, 1);
    assert.deepEqual(named, [['aas-tools', 1]]);
  });
  test('履歴が続けて縮んでも、ツールの定義の分は捨てない（食い違いの分と一緒に数えると、いちばん古い定義の分から消える）', async () => {
    /** 名前ごとに数を限るチェックポイント（ライブラリと同じに、同じ名前のいちばん古い物から捨てる）。 */
    class Named extends Seq {
      names: [string, number][] = [];
      async _takeNamedCheckpoint(name: string, max: number) {
        this.names = this.names.filter(([, at]) => this.marks.includes(at));
        if (this.names.some(([n, at]) => n === name && at === this.held.length)) return;
        while (this.names.filter(([n]) => n === name).length >= max) this.names.splice(this.names.findIndex(([n]) => n === name), 1);
        this.names.push([name, this.held.length]);
        this.marks = this.names.map(([, at]) => at);
      }
    }
    const seq = new Named(true);
    const at = lane(seq);
    const long = (c: string) => c.repeat(HEAD_MIN * 2);
    /** 頭を読ませたあと、ライブラリと同じに、残りを読ませて答えさせる。頭で読んだ量を返す。 */
    const turn = async (rules: string, a: string, b: string): Promise<number> => {
      const full = inputTokens(at, [{ type: 'system', text: rules }, { type: 'model', text: a }, { type: 'model', text: b }], '問', fns)!;
      const before = seq.read;
      await keepHead(at, full, { functions: fns, signal: new AbortController().signal, contextSize: 8192 });
      const read = seq.read - before;
      await seq.evaluateWithoutGeneratingNewTokens(full.slice(seq.nextTokenIndex));
      seq.held.push('答', 'え');
      return read;
    };
    const tools = await turn('決', long('い'), long('ろ'));
    assert.ok(tools > HEAD_MIN, String(tools));
    // 古い結果が、手ごとに 1 つずつ縮む
    await turn('決', `${long('い')}縮めた`, long('ろ'));
    await turn('決', `${long('い')}縮めた`, `${long('ろ')}縮めた`);
    // 決まりの末尾が変わった頼み。ツールの定義の終わりから読む
    assert.equal(await turn('別の決まり', long('い'), long('ろ')), 0, `定義を読み直さない: ${JSON.stringify(seq.names)}`);
  });
  test('読み始める前と、一区切り読むごとに知らせる（画面が、どこまで読んだかを出す）', async () => {
    const seq = new Seq(true);
    const at: number[] = [];
    await read(seq, { onRead: () => at.push(seq.nextTokenIndex) });
    assert.equal(at[0], 0);
    assert.equal(at[1], HEAD_STEP);
    assert.ok(at.every((n, i) => i === 0 || n > at[i - 1]!) && at.length >= 4, at.join(' '));
  });
  test('コンテキストウィンドウに入り切らない並びには、手を出さない', async () => {
    const seq = new Seq(true);
    assert.deepEqual(await read(seq, { contextSize: 1000 }), []);
    assert.equal(seq.read, 0);
  });
});

describe('toolsFirst', () => {
  const order = (w: WrapperLike): string => {
    const h = w.addAvailableFunctionsSystemMessageToHistory!([{ type: 'system', text: '決まり' }, { type: 'user', text: '問' }], { f: {} }) as Item[];
    return h.map((i) => String(i.text)).join(' ');
  };
  test('Qwen3.5 の型だけ、ツールの定義を先に書かせる', () => {
    const now = wrapper('3.5'); const old = wrapper('3');
    assert.equal(toolsFirst(now), true);
    assert.equal(order(now), '[{"f":{}}] 決まり 問');
    assert.equal(toolsFirst(old), false);
    assert.equal(order(old), '決まり [{"f":{}}] 問');
    assert.equal(toolsFirst(undefined), false);
  });
  test('ツールが無い頼みの並びは変えない', () => {
    const w = wrapper('3.5'); toolsFirst(w);
    const h = [{ type: 'system', text: '決まり' }];
    assert.equal(w.addAvailableFunctionsSystemMessageToHistory!(h, {}), h);
  });
});
