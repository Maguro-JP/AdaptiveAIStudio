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
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { InProcRuntime } from '../src/runtime/inproc.ts';
import { headStore, KEEP_HEADS } from '../src/runtime/head-store.ts';
import { HEAD_STEP, inputTokens, keepHead, toolsFirst, type HeadLane, type SequenceLike } from '../src/runtime/keep-head.ts';
import { tempDir } from './tmp.ts';

const running: InProcRuntime[] = [];
afterEach(async () => { for (const r of running.splice(0)) await r.shutdown(); });

type Item = { type: string; text?: string; response?: string[] };

/** ライブラリの sequence の代わり。1 文字を 1 トークンとして数え、状態は、読んだ並びをそのまま書く。 */
class Seq {
  held: number[] = [];
  marks: number[] = [];
  read = 0;
  /** ファイルから戻すとき・書くとき・読み進めたときに起きること（試験で替える）。 */
  static onLoad: (held: number[]) => number[] = (h) => h;
  static onSave: () => Promise<void> | void = () => undefined;
  static onRead: (seq: Seq) => void = () => undefined;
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
  async evaluateWithoutGeneratingNewTokens(t: number[]) { this.held.push(...t); this.read += t.length; Seq.onRead(this); }
  async takeCheckpoint() { this.marks.push(this.held.length); }
  async clearHistory() { this.held = []; this.marks = []; }
  async saveStateToFile(path: string) { await Seq.onSave(); await writeFile(path, JSON.stringify(this.held)); return { fileSize: 1 }; }
  async loadStateFromFile(path: string) { this.held = Seq.onLoad(JSON.parse(await readFile(path, 'utf8')) as number[]); }
}
afterEach(() => { Seq.onLoad = (h) => h; Seq.onSave = () => undefined; Seq.onRead = () => undefined; });

/** ライブラリの型の代わり。 */
const wrapper = () => ({
  wrapperName: 'Qwen', variation: '3.5',
  generateAvailableFunctionsSystemText: (f: unknown) => ({ toJSON: () => `[${JSON.stringify(f)}]` }),
  addAvailableFunctionsSystemMessageToHistory: (h: readonly unknown[], _f?: unknown): readonly unknown[] => h,
  generateContextState(c: { chatHistory: unknown[]; availableFunctions?: unknown }) {
    const text = (this.addAvailableFunctionsSystemMessageToHistory(c.chatHistory, c.availableFunctions) as Item[])
      .map((i) => `<${i.type}>${i.text ?? (i.response ?? []).join('')}`).join('\n');
    return { contextText: { tokenize: () => [...text].map((ch) => ch.codePointAt(0)!) as unknown[] } };
  },
});

const toolNamed = (name: string) => [{ type: 'function', function: { name, description: '説明。'.repeat(300), parameters: { type: 'object', properties: {} } } }];

interface Launch { keepHead?: boolean; saveAfterMs?: number; release?: string; sequences?: number }
/** 本体を立ち上げる。`state` を同じにすると、立ち上げ直しになる。 */
async function boot(state: string, models: string, o: Launch = {}) {
  const seqs: Seq[] = [];
  const logs: string[] = [];
  const dispose = async () => { logs.push('解きました'); };
  const load = async () => ({
    getLlama: async () => ({
      llamaCppRelease: { repo: 'r', release: o.release ?? 'b1' },
      loadModel: async () => ({
        createContext: async () => ({ getSequence: () => { const q = new Seq(); seqs.push(q); return q; }, dispose }),
      }),
    }),
    LlamaChatSession: class {
      readonly sequence: Seq;
      readonly model = { tokenizer: {} };
      readonly chatWrapper = wrapper();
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
  const rt = new InProcRuntime({
    modelsDir: models, stateDir: state, port: 0, load, sequences: o.sequences ?? 1, contextSize: 8192, auxWindow: 0, onLog: (l) => logs.push(l),
    headSaveAfterMs: o.saveAfterMs ?? 0, unloadWaitMs: 20, ...(o.keepHead === undefined ? {} : { keepHead: o.keepHead }),
  });
  running.push(rt);
  const { baseUrl } = await rt.ensureLoaded('a.gguf');
  const ask = async (tool: string): Promise<string> => {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-aas-priority': '0' },
      body: JSON.stringify({
        model: 'a.gguf', stream: false, tools: toolNamed(tool),
        messages: [{ role: 'system', content: '利用者の決まり。' }, { role: 'user', content: '1 番を教えて' }],
      }),
    });
    return res.text();
  };
  return { rt, ask, seqs, logs };
}

/** 立ち上げて頼み、読んだトークンの数・答え・記録を返して、閉じる。 */
async function launch(state: string, models: string, o: Launch & { tool?: string; then?: string } = {}) {
  const { rt, ask, seqs, logs } = await boot(state, models, o);
  let body = await ask(o.tool ?? 'get_issue');
  if (o.then) body = await ask(o.then);
  await rt.shutdown();
  return { read: seqs.reduce((n, q) => n + q.read, 0), answered: body.includes('答え'), logs };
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

  test('並列の本数が違うときは、前のファイルを使わず、消しもしない（本数を戻せば、また使える）', async () => {
    const { state, models } = await dirs();
    await launch(state, models, { sequences: 2 });
    Seq.onLoad = () => { throw new Error('n_stream mismatch'); };
    const one = await launch(state, models);
    assert.ok(one.read > 900 && !one.logs.some((l) => l.includes('使えませんでした')), one.logs.join('\n'));
    Seq.onLoad = (h) => h;
    assert.ok((await launch(state, models, { sequences: 2 })).read < 100);
  });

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

describe('頼みが途中で止まる・重なるとき', () => {
  const functions = (name: string) => ({ common: { description: '同じ説明。'.repeat(100) }, [name]: { description: '説明。'.repeat(300) } });
  /** 口 1 本と、立ち上げ 1 回ぶんの部品。`dir` を同じにすると、立ち上げ直しになる。 */
  const lane = (dir: string) => {
    const chatWrapper = wrapper();
    toolsFirst(chatWrapper);
    const sequence = new Seq();
    const store = headStore({ dir, conditions: 'x', saveAfterMs: 0 });
    const at: HeadLane = { sequence: sequence as unknown as SequenceLike, chatWrapper, model: { tokenizer: {} } };
    return {
      sequence, store,
      /** ツール 1 組の頼みの頭を読む。読んだトークンの数を返す。 */
      ask: async (tool: string, signal = new AbortController().signal): Promise<number> => {
        const before = sequence.read;
        const full = inputTokens(at, [{ type: 'system', text: '決' }], '問', functions(tool))!;
        await keepHead(at, full, { functions: functions(tool), signal, contextSize: 8192, store });
        return sequence.read - before;
      },
    };
  };

  test('最初の頼みを途中で止めても、頼み直しで読み終えたら残す', async () => {
    const dir = await tempDir('aas-heads-');
    const first = lane(dir);
    const stop = new AbortController();
    Seq.onRead = () => stop.abort();
    assert.equal(await first.ask('a', stop.signal), HEAD_STEP, '1 区切りで止まる');
    Seq.onRead = () => undefined;
    assert.ok(await first.ask('a') > 0);
    assert.equal(await lane(dir).ask('a'), 0, '次の起動では、読まずに戻す');
  });

  test('読み終えた所で止める合図が来たら、書き始めない', async () => {
    const dir = await tempDir('aas-heads-');
    const stop = new AbortController();
    let saves = 0;
    Seq.onSave = () => { saves += 1; };
    Seq.onRead = (q) => { if (q.read % HEAD_STEP !== 0) stop.abort(); }; // 最後の区切りだけ、半端な長さになる
    const { ask, store } = lane(dir);
    assert.ok(await ask('a', stop.signal) > HEAD_STEP && stop.signal.aborted);
    await store.settled();
    assert.equal(saves, 0);
  });

  test('ほかのツールの組を先に読んだ口でも、ファイルが在れば戻す', async () => {
    const dir = await tempDir('aas-heads-');
    await lane(dir).ask('b');
    const next = lane(dir);
    assert.ok(await next.ask('a') > 0);
    assert.equal(await next.ask('b'), 0, '同じだった所から読み始めずに、ファイルを先に見る');
  });

  test('別の口が先に残していれば、書き直さない', async () => {
    const dir = await tempDir('aas-heads-');
    const [slow, fast] = [lane(dir), lane(dir)];
    const stop = new AbortController();
    Seq.onRead = () => stop.abort();
    await slow.ask('a', stop.signal);
    Seq.onRead = () => undefined;
    await fast.ask('a');
    let saves = 0;
    Seq.onSave = () => { saves += 1; };
    assert.ok(await slow.ask('a') > 0, '途中から読み終える');
    assert.equal(saves, 0);
  });

  test('書いている最中にモデルを降ろすと、書き終わるのを待ってから解く（最中に解くと、プロセスごと落ちる）', async () => {
    const { state, models } = await dirs();
    const { rt, ask, logs } = await boot(state, models);
    let release = (): void => undefined;
    const started = new Promise<void>((begin) => {
      Seq.onSave = () => { begin(); logs.push('書き始めました'); return new Promise<void>((r) => { release = () => { logs.push('書き終わりました'); r(); }; }); };
    });
    const answer = ask('get_issue').catch(() => '');
    await started;
    const down = rt.unload('a.gguf');
    await new Promise((r) => setTimeout(r, 120)); // 降ろす側の待つ長さ（20ms を 2 回）を過ぎるまで
    release();
    await Promise.all([down, answer]);
    const order = logs.filter((l) => /書き始め|書き終わ|解きました/.test(l));
    assert.deepEqual(order, ['書き始めました', '書き終わりました', '解きました']);
  });
});

describe('読み書きの途中でプロセスごと落ちたあと', () => {
  /** 読み書きの間だけ置くファイルが、残った形にする。 */
  const crashed = async (state: string, files: () => Promise<string[]>, at = new Date()): Promise<string> => {
    const path = join(state, 'heads', (await files()).find((n) => n.endsWith('.state'))!.replace('.state', '.trying'));
    await writeFile(path, '');
    await utimes(path, at, at);
    return path;
  };

  for (const during of ['読み込んでいる', '書いている']) {
    test(`${during}途中で落ちたら、次の起動では、同じファイルを読まず、書きもせずに答える（起動のたびに落ち続けない）`, async () => {
      const { state, models, files } = await dirs();
      await launch(state, models);
      await crashed(state, files);
      // 書いている途中なら、読める形のファイルはまだ無い
      if (during === '書いている') for (const n of await files()) if (!n.endsWith('.trying')) await rm(join(state, 'heads', n));
      let touched = 0;
      Seq.onLoad = (h) => { touched += 1; return h; };
      Seq.onSave = () => { touched += 1; };
      const got = await launch(state, models);
      assert.ok(got.read > 900 && got.answered, String(got.read));
      assert.equal(touched, 0);
      assert.ok(got.logs.some((l) => l.includes('途中で止まった')), got.logs.join('\n'));
    });
  }

  test('1 日たったら、もう一度使ってみる', async () => {
    const { state, models, files } = await dirs();
    await launch(state, models);
    const mark = await crashed(state, files, new Date(Date.now() - 25 * 60 * 60 * 1000));
    assert.ok((await launch(state, models)).read < 100);
    assert.ok(!existsSync(mark));
  });

  test('Windows で、ウイルス対策などが一瞬掴んでいても、残して、次の起動で使える', async () => {
    const { state, models, files } = await dirs();
    const fsp = createRequire(import.meta.url)('node:fs/promises') as Record<'rename' | 'rm', (...a: never[]) => Promise<void>>;
    const { rename, rm: remove } = fsp;
    const held = (): Promise<void> => Promise.reject(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
    let renames = 0;
    fsp.rename = (...a: string[]) => (a[1]!.endsWith('.state') && (renames += 1) <= 2 ? held() : rename(...a as never[]));
    // Node の rm は、recursive のときだけ maxRetries の分をやり直す
    fsp.rm = (...a: unknown[]) => {
      const opts = a[1] as { recursive?: boolean; maxRetries?: number } | undefined;
      return opts?.recursive && (opts.maxRetries ?? 0) > 0 ? remove(...a as never[]) : held();
    };
    syncBuiltinESMExports();
    try {
      await launch(state, models);
      assert.deepEqual((await files()).map((n) => n.replace(/^[^.]+/, '')), ['.json', '.state']);
      assert.ok((await launch(state, models)).read < 100);
    } finally {
      Object.assign(fsp, { rename, rm: remove });
      syncBuiltinESMExports();
    }
  });

  test('書きかけのファイルは、次に書く機会が無くても、起動したときに片づける', async () => {
    const { state, models, files } = await dirs();
    await launch(state, models);
    const before = await files();
    const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (const [name, at] of [['x.1.tmp', past], ['y.2.tmp', new Date()]] as const) {
      await writeFile(join(state, 'heads', name), '途中');
      await utimes(join(state, 'heads', name), at, at);
    }
    await launch(state, models);
    assert.deepEqual(await files(), [...before, 'y.2.tmp'].sort(), '新しい物は、別の本体が書いている最中かもしれないので残す');
  });

  test('時計が戻って、途中で止まったファイルの時刻が今より先でも、消さず、使わない（落ちた所を踏み直さない）', async () => {
    const { state, models, files } = await dirs();
    await launch(state, models);
    const ahead = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await crashed(state, files, ahead);
    await writeFile(join(state, 'heads', 'x.1.tmp'), '途中');
    await utimes(join(state, 'heads', 'x.1.tmp'), ahead, ahead);
    const before = await files();
    const got = await launch(state, models);
    assert.ok(got.answered && got.logs.some((l) => l.includes('途中で止まった')), got.logs.join('\n'));
    assert.deepEqual(await files(), before);
  });
});
