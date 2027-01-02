/**
 * 読んだツールの定義を、ファイルに残すこと（src/runtime/head-store.ts）。
 *
 * チェックポイントはメモリの中なので、アプリを立ち上げ直すと消える。次の起動の最初の頼みは、ツールの定義を頭から読み直していた
 * （4B・CPU 4 コアで、2,289 トークンに約 40 秒。GitHub を繋ぐと、この 2 倍ほど）。
 */
import { afterEach, describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InProcRuntime } from '../src/runtime/inproc.ts';
import { KEEP_HEADS } from '../src/runtime/head-store.ts';
import { tempDir } from './tmp.ts';

const running: InProcRuntime[] = [];
afterEach(async () => { for (const r of running.splice(0)) await r.shutdown(); });

type Item = { type: string; text?: string; response?: string[] };

/** ライブラリの sequence の代わり。1 文字を 1 トークンとして数え、状態は、読んだ並びをそのまま書く。 */
class Seq {
  held: number[] = [];
  marks: number[] = [];
  read = 0;
  /** ファイルから戻すときに起きること（試験で替える）。 */
  static onLoad: (held: number[]) => number[] = (h) => h;
  readonly needsCheckpoints = true;
  get nextTokenIndex(): number { return this.held.length; }
  get contextTokens(): number[] { return [...this.held]; }
  compareContextTokens(t: number[]) {
    let n = 0;
    while (n < t.length && n < this.held.length && t[n] === this.held[n]) n += 1;
    return { firstDifferentIndex: n };
  }
  async adaptStateToTokens(t: number[]) {
    const same = this.compareContextTokens(t).firstDifferentIndex;
    if (same === this.held.length) return;
    this.marks = this.marks.filter((m) => m <= same);
    this.held = this.held.slice(0, Math.max(0, ...this.marks));
  }
  async evaluateWithoutGeneratingNewTokens(t: number[]) { this.held.push(...t); this.read += t.length; }
  async takeCheckpoint() { this.marks.push(this.held.length); }
  async clearHistory() { this.held = []; this.marks = []; }
  async saveStateToFile(path: string) { await writeFile(path, JSON.stringify(this.held)); return { fileSize: 1 }; }
  async loadStateFromFile(path: string) { this.held = Seq.onLoad(JSON.parse(await readFile(path, 'utf8')) as number[]); }
}
afterEach(() => { Seq.onLoad = (h) => h; });

const toolNamed = (name: string) => [{ type: 'function', function: { name, description: '説明。'.repeat(300), parameters: { type: 'object', properties: {} } } }];

/** 本体を 1 回立ち上げて頼み、読んだトークンの数・答え・記録を返す。`state` を同じにすると、立ち上げ直しになる。 */
async function launch(state: string, models: string, o: { tool?: string; then?: string; keepHead?: boolean; saveAfterMs?: number; release?: string } = {}) {
  const seqs: Seq[] = [];
  const load = async () => ({
    getLlama: async () => ({
      llamaCppRelease: { repo: 'r', release: o.release ?? 'b1' },
      loadModel: async () => ({
        createContext: async () => ({ getSequence: () => { const s = new Seq(); seqs.push(s); return s; }, dispose: async () => undefined }),
      }),
    }),
    LlamaChatSession: class {
      readonly sequence: Seq;
      readonly model = { tokenizer: {} };
      readonly chatWrapper = {
        wrapperName: 'Qwen', variation: '3.5',
        generateAvailableFunctionsSystemText: (f: unknown) => ({ toJSON: () => `[${JSON.stringify(f)}]` }),
        addAvailableFunctionsSystemMessageToHistory: (h: readonly unknown[], _f?: unknown): readonly unknown[] => h,
        generateContextState(c: { chatHistory: unknown[]; availableFunctions?: unknown }) {
          const text = (this.addAvailableFunctionsSystemMessageToHistory(c.chatHistory, c.availableFunctions) as Item[])
            .map((i) => `<${i.type}>${i.text ?? (i.response ?? []).join('')}`).join('\n');
          return { contextText: { tokenize: () => [...text].map((ch) => ch.codePointAt(0)!) as unknown[] } };
        },
      };
      #history: Item[] = [];
      constructor(c: { contextSequence: Seq }) { this.sequence = c.contextSequence; }
      setChatHistory(h: unknown[]) { this.#history = h as Item[]; }
      async prompt(text: string, p: { functions?: unknown; onTextChunk?: (t: string) => void } = {}) {
        const t = this.chatWrapper.generateContextState({
          chatHistory: [...this.#history, { type: 'user', text }, { type: 'model', response: [] }], availableFunctions: p.functions,
        }).contextText.tokenize() as number[];
        await this.sequence.adaptStateToTokens(t);
        await this.sequence.evaluateWithoutGeneratingNewTokens(t.slice(this.sequence.nextTokenIndex));
        assert.deepEqual(this.sequence.held, t, '答える前に読んである並びは、ファイルを使っても使わなくても同じ');
        p.onTextChunk?.('答え');
        return '答え';
      }
    },
  });
  const logs: string[] = [];
  const rt = new InProcRuntime({
    modelsDir: models, stateDir: state, port: 0, load, sequences: 1, contextSize: 8192, auxWindow: 0, onLog: (l) => logs.push(l),
    headSaveAfterMs: o.saveAfterMs ?? 0, ...(o.keepHead === undefined ? {} : { keepHead: o.keepHead }),
  });
  running.push(rt);
  const { baseUrl } = await rt.ensureLoaded('a.gguf');
  let body = '';
  for (const tool of [o.tool ?? 'get_issue', ...(o.then ? [o.then] : [])]) {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-priority': '0' },
      body: JSON.stringify({
        model: 'a.gguf', stream: false, tools: toolNamed(tool),
        messages: [{ role: 'system', content: '利用者の決まり。' }, { role: 'user', content: '1 番を教えて' }],
      }),
    });
    body = await res.text();
  }
  await rt.shutdown();
  return { read: seqs[0]!.read, answered: body.includes('答え'), logs };
}

async function dirs() {
  const [state, models] = [await tempDir('aas-heads-'), await tempDir('aas-models-')];
  await writeFile(join(models, 'a.gguf'), 'x');
  const files = async () => (existsSync(join(state, 'heads')) ? (await readdir(join(state, 'heads'))).sort() : []);
  return { state, models, files };
}

describe('立ち上げ直したあとの最初の頼みで、ツールの定義を読み直さない', () => {
  test('次の起動では、ツールの定義をファイルから戻し、続きだけを読む', async () => {
    const { state, models } = await dirs();
    const first = await launch(state, models);
    const second = await launch(state, models);
    assert.ok(first.read > 900, `1 回目は全部読む: ${first.read}`);
    assert.ok(second.read < 100, `2 回目は決まりと問いだけ: ${second.read}`);
    assert.ok(second.answered);
    assert.ok(second.logs.some((l) => l.includes('前に読んだ分から戻しました')), second.logs.join('\n'));
  });

  test('切る（keepHead: false）と、ファイルを作らず、毎回全部読む（対）', async () => {
    const { state, models, files } = await dirs();
    const got = [await launch(state, models, { keepHead: false }), await launch(state, models, { keepHead: false })];
    assert.equal(got[0]!.read, got[1]!.read);
    assert.deepEqual(await files(), []);
  });

  test('残すのはツールの定義の分だけ（決まりと利用者の文は、ファイルに入らない）', async () => {
    const { state, models, files } = await dirs();
    await launch(state, models);
    const name = (await files()).find((n) => n.endsWith('.state'))!;
    const text = String.fromCodePoint(...JSON.parse(await readFile(join(state, 'heads', name), 'utf8')) as number[]);
    assert.ok(text.includes('get_issue') && !text.includes('利用者の決まり') && !text.includes('1 番'), text.slice(-40));
  });

  for (const [what, change] of [
    ['ツールが違う', async () => ({ tool: 'get_pull' })],
    ['llama.cpp の版が違う', async () => ({ release: 'b2' })],
    ['モデルのファイルが違う', async (models: string) => { await writeFile(join(models, 'a.gguf'), 'yy'); return {}; }],
  ] as [string, (models: string) => Promise<{ tool?: string; release?: string }>][]) {
    test(`${what}ときは、前のファイルを使わない`, async () => {
      const { state, models } = await dirs();
      await launch(state, models);
      const got = await launch(state, models, await change(models));
      assert.ok(got.read > 900 && got.answered, `全部読む: ${got.read}`);
      assert.ok(!got.logs.some((l) => l.includes('戻しました')));
    });
  }

  test('すぐに読み終わる機械（GPU など）では、ファイルを作らない', async () => {
    const { state, models, files } = await dirs();
    await launch(state, models, { saveAfterMs: 60_000 });
    assert.deepEqual(await files(), []);
  });
});

describe('残したファイルが使えないとき', () => {
  test('書き換わったファイルは読み込まずに消し、読み直して答える', async () => {
    const { state, models, files } = await dirs();
    await launch(state, models);
    const path = join(state, 'heads', (await files()).find((n) => n.endsWith('.state'))!);
    const before = await readFile(path, 'utf8');
    await writeFile(path, before.replace('1', '2'));
    let loaded = 0;
    Seq.onLoad = (h) => { loaded += 1; return h; };
    const got = await launch(state, models);
    assert.equal(loaded, 0, 'ライブラリに渡す前に気付く');
    assert.ok(got.read > 900 && got.answered, String(got.read));
    assert.ok(got.logs.some((l) => l.includes('書いたときと中身が違います')), got.logs.join('\n'));
    assert.equal(await readFile(path, 'utf8'), before, '読み直した分で、作り直す');
  });

  for (const [what, onLoad] of [
    ['ライブラリが断った', () => { throw new Error('Failed to load state from file'); }],
    ['読み込んだ並びが違う', (h: number[]) => h.slice(0, -1)],
  ] as [string, (h: number[]) => number[]][]) {
    test(`${what}ときも、口を空にして、読み直して答える`, async () => {
      const { state, models } = await dirs();
      await launch(state, models);
      Seq.onLoad = onLoad;
      const got = await launch(state, models);
      assert.ok(got.read > 900 && got.answered, String(got.read));
    });
  }

  test('書けないときは、理由を 1 回言って、答えは返す', async () => {
    const { state, models } = await dirs();
    await writeFile(join(state, 'heads'), 'フォルダではない');
    const got = await launch(state, models, { then: 'get_pull' });
    assert.ok(got.answered);
    assert.equal(got.logs.filter((l) => l.includes('残せませんでした')).length, 1, got.logs.join('\n'));
  });
});

describe('ファイルを溜めない', () => {
  test(`新しく使った ${KEEP_HEADS} 個だけを残す。途中で止まって残った物も消す`, async () => {
    const { state, models, files } = await dirs();
    const heads = join(state, 'heads');
    await launch(state, models, { tool: 'tool_0' });
    const oldest = await files();
    const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (const n of oldest) await utimes(join(heads, n), past, past);
    await writeFile(join(heads, 'x.1.tmp'), '途中');
    await utimes(join(heads, 'x.1.tmp'), past, past);
    for (let i = 1; i <= KEEP_HEADS; i += 1) await launch(state, models, { tool: `tool_${i}` });
    const left = await files();
    assert.equal(left.length, KEEP_HEADS * 2, left.join(' '));
    assert.ok(!left.includes(oldest[0]!) && !left.includes('x.1.tmp'));
    await rm(heads, { recursive: true });
  });
});
