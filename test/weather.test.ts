/**
 * 天気（Open-Meteo）を取る段と、試さずに「分かりません」で終えない押し戻し。
 * 本物のネットワークには出ない（偽の Open-Meteo を fetch の代わりに渡す）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import {
  DefaultSource, WeatherSource, dayOffsetOf, gather, isWeatherQuestion, placeOf, SOURCE_ALLOWED_HOSTS,
} from '../src/core/knowledge-source.ts';
import { KnowledgeShelf } from '../src/core/knowledge.ts';
import { ProviderRegistry } from '../src/core/registry.ts';
import { ChatOrchestrator, type ChatEvent } from '../src/core/orchestrator.ts';
import { NetworkProvider } from '../src/core/network-provider.ts';
import type { ChatProvider, ProviderChunk } from '../src/providers/contract.ts';
import { Agent, type AgentEvent } from '../src/agent/loop.ts';
import type { ProviderMessage as Message } from '../src/providers/contract.ts';
import { givesUp, giveUpNudge } from '../src/agent/work-style.ts';

/** 偽の Open-Meteo。受けた URL と依頼の形を覚える。 */
function fakeOpenMeteo() {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const u = new URL(url);
    if (u.host === 'geocoding-api.open-meteo.com') {
      const name = u.searchParams.get('name');
      if (name === 'ナイマチ' || name === '大阪') return Response.json({ results: [] });
      // 日付や曜日の切れ端（「日」「月曜日」）は、本物と同じく引けない
      if (/^(?:日|月曜日?)(?:市|都|府|県)?$/.test(name ?? '')) return Response.json({ results: [] });
      return Response.json({ results: [{ name, latitude: 35.69, longitude: 139.69 }] });
    }
    if (u.host === 'api.open-meteo.com') {
      return Response.json({ daily: {
        time: ['2026-11-07', '2026-11-08', '2026-11-09'],
        weather_code: [0, 61, 3],
        temperature_2m_max: [20.1, 17.4, 18.0],
        temperature_2m_min: [11.0, 12.3, 10.2],
        precipitation_probability_max: [0, 80, 20],
      } });
    }
    return new Response('no', { status: 404 });
  }) as typeof fetch;
  return { calls, impl };
}

describe('天気の問いを読む', () => {
  test('天気・気温・雨・降水を天気と読む', () => {
    for (const q of ['明日の天気は?', '明日の気温', '明日雨降る?', '降水確率は']) assert.equal(isWeatherQuestion(q), true, q);
    assert.equal(isWeatherQuestion('zod の最新の版'), false);
  });
  test('場所を拾う。日の言い方は場所にしない', () => {
    assert.equal(placeOf('大阪の明日の天気は?'), '大阪');
    assert.equal(placeOf('明日の東京の天気は?'), '東京');
    assert.equal(placeOf('明日の天気は?'), undefined);
  });
  test('日を読む', () => {
    assert.equal(dayOffsetOf('今日の天気'), 0);
    assert.equal(dayOffsetOf('明日の天気'), 1);
    assert.equal(dayOffsetOf('明後日の天気'), 2);
  });
  test('行き先は許可リストに入っている', () => {
    assert.ok(SOURCE_ALLOWED_HOSTS.includes('api.open-meteo.com'));
    assert.ok(SOURCE_ALLOWED_HOSTS.includes('geocoding-api.open-meteo.com'));
  });
});

describe('Open-Meteo から取る', () => {
  test('明日の予報を、日本時間・GET・資格情報なしで取る', async () => {
    const om = fakeOpenMeteo();
    const got = await new WeatherSource({ fetchImpl: om.impl }).fetch('大阪の明日の天気は?', new AbortController().signal);
    assert.match(got!.answer, /大阪市の2026-11-08.*雨.*最高 17.4℃・最低 12.3℃.*降水確率 80%/);
    assert.equal(got!.ephemeral, true);
    assert.equal(om.calls.length, 3, '大阪 → 大阪市 → 予報');
    assert.match(om.calls[2]!.url, /timezone=Asia%2FTokyo/);
    for (const c of om.calls) { assert.equal(c.init?.method, 'GET'); assert.equal(c.init?.credentials, 'omit'); }
  });
  test('場所が無ければ既定の場所を使う', async () => {
    const om = fakeOpenMeteo();
    const got = await new WeatherSource({ fetchImpl: om.impl, location: () => '札幌' }).fetch('明日の天気は?', new AbortController().signal);
    assert.match(om.calls[0]!.url, new RegExp(`name=${encodeURIComponent('札幌')}`));
    assert.match(got!.answer, /札幌/);
  });
  test('場所が見つからなければ理由を言う（作らない）', async () => {
    const om = fakeOpenMeteo();
    const shelf = new KnowledgeShelf(join(await tempDir('wx-'), 'k'));
    const r = await gather('ナイマチの天気', new WeatherSource({ fetchImpl: om.impl }), shelf, new AbortController().signal);
    assert.equal(r.status, 'failed');
    assert.match((r as { reason: string }).reason, /見つかりませんでした/);
  });
  test('天気は蔵に残さない', async () => {
    const om = fakeOpenMeteo();
    const shelf = new KnowledgeShelf(join(await tempDir('wx-'), 'k'));
    const r = await gather('明日の天気は?', new DefaultSource({ fetchImpl: om.impl }), shelf, new AbortController().signal);
    assert.equal(r.status, 'stored');
    assert.equal(await shelf.isEmpty(), true);
  });
  test('天気の問いを npm へ回さない', async () => {
    const om = fakeOpenMeteo();
    await new DefaultSource({ fetchImpl: om.impl }).fetch('明日の天気', new AbortController().signal);
    assert.ok(om.calls.every((c) => !c.url.includes('registry.npmjs.org')));
  });
});

describe('ネットワークの送り口で天気を足す', () => {
  test('挙げる段が [] でも、利用者の一言が天気なら取りに行き、system に載せる', async () => {
    const systems: string[] = [];
    const inner: ChatProvider = {
      id: 'fake', locality: 'local',
      async health() { return { ok: true }; },
      async listModels() { return [{ id: 'fake:m', providerId: 'fake', model: 'm', displayName: 'm', locality: 'local' }]; },
      async *chat(req): AsyncIterable<ProviderChunk> {
        systems.push(String(req.system ?? ''));
        yield { type: 'text', delta: '明日は雨です' };
        yield { type: 'done', finishReason: 'stop' };
      },
    };
    const om = fakeOpenMeteo();
    const registry = new ProviderRegistry();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m'], {
      shelf: new KnowledgeShelf(join(await tempDir('wx-'), 'k')),
      lister: { list: async () => [] },
      source: new DefaultSource({ fetchImpl: om.impl }),
    }));
    const evs: ChatEvent[] = [];
    for await (const ev of new ChatOrchestrator(registry).run({
      candidates: ['network:network'], messages: [{ role: 'user', content: '明日の天気は?' }],
    }, new AbortController().signal)) evs.push(ev);
    assert.ok(systems.some((s) => /東京の2026-11-08.*雨/.test(s)), `天気が載っていない: ${systems.join('|')}`);
  });
});

/**
 * Windows の work（run 42442577525）: 同じアプリで「明日の東京の天気は?」のあとの「明日の天気は?」に、
 * 挙げる段が「2026年11月9日の天気」と言い換え、「日」を場所と読んで取れず、既定の場所の天気が載らなかった。
 */
describe('場所の無い天気の問いに既定の場所を使う（挙げる段が日付で言い換えても）', () => {
  async function converse(asks: string[], location: { value: string }) {
    const systems: string[] = [];
    const inner: ChatProvider = {
      id: 'fake', locality: 'local',
      async health() { return { ok: true }; },
      async listModels() { return [{ id: 'fake:m', providerId: 'fake', model: 'm', displayName: 'm', locality: 'local' }]; },
      async *chat(req): AsyncIterable<ProviderChunk> {
        systems.push(String(req.system ?? ''));
        yield { type: 'text', delta: '答え' };
        yield { type: 'done', finishReason: 'stop' };
      },
    };
    const om = fakeOpenMeteo();
    const registry = new ProviderRegistry();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m'], {
      shelf: new KnowledgeShelf(join(await tempDir('wx-'), 'k')),
      // 小さいモデルの挙げ方を真似る（日付で言い換える）
      lister: { list: async () => ['2026年11月9日の天気', '月曜日の天気'] },
      source: new DefaultSource({ fetchImpl: om.impl, location: () => location.value }),
    }));
    const messages: Message[] = [];
    const perAsk: string[][] = [];
    for (const ask of asks) {
      messages.push({ role: 'user', content: ask });
      const before = systems.length;
      const callsBefore = om.calls.length;
      for await (const ev of new ChatOrchestrator(registry).run({ candidates: ['network:network'], messages: [...messages] } as never, new AbortController().signal)) void ev;
      messages.push({ role: 'assistant', content: '答え' });
      perAsk.push([systems.slice(before).join('|'), om.calls.slice(callsBefore).map((c) => new URL(c.url).searchParams.get('name') ?? '').filter(Boolean).join(',')]);
    }
    return perAsk;
  }

  test('placeOf は日付・曜日を場所にしない', () => {
    assert.equal(placeOf('2026年11月9日の天気'), undefined);
    assert.equal(placeOf('11月9日の天気予報'), undefined);
    assert.equal(placeOf('月曜日の天気'), undefined);
    assert.equal(placeOf('明日の東京の天気は?'), '東京');
    assert.equal(placeOf('日本の天気'), '日本');
  });

  test('場所つきの問いのあとの、場所の無い問いに既定の東京を使う', async () => {
    const [first, second] = await converse(['明日の東京の天気は?', '明日の天気は?'], { value: '東京' });
    assert.match(first![0]!, /東京の2026-11-08.*雨/);
    assert.match(second![0]!, /東京の2026-11-08.*雨/, `二つ目に天気が載っていない: ${second![0]}`);
    assert.doesNotMatch(second![1]!, /(^|,)日(,|$)/, `「日」を場所として引いた: ${second![1]}`);
  });

  test('最初の問いが場所の無い問いでも既定の場所を使う', async () => {
    const [only] = await converse(['明日の天気は?'], { value: '東京' });
    assert.match(only![0]!, /東京の2026-11-08.*雨/, `天気が載っていない: ${only![0]}`);
  });

  test('設定の場所を変えたら、次の問いから変えた場所を使う', async () => {
    const loc = { value: '東京' };
    const om: string[][] = [];
    const run = await converse(['明日の天気は?'], loc);
    om.push(...run);
    loc.value = '札幌';
    const [after] = await converse(['明日の天気は?'], loc);
    assert.match(om[0]![0]!, /東京の/);
    assert.match(after![0]!, /札幌の2026-11-08.*雨/, `変えた場所が使われていない: ${after![0]}`);
  });
});

describe('試さずに分からないと言って終えない', () => {
  test('言い回しを読む', () => {
    assert.equal(givesUp('わかりません'), true);
    assert.equal(givesUp('明日の天気は分かりません。'), true);
    assert.equal(givesUp("I don't know."), true);
    // Windows の work で押し戻されなかった言い回し
    assert.equal(givesUp('2026 年 11 月 9 日（月）の天気は、知識の蔵から確認できません。天気予報は、以下の情報が必要ですが、現在入手できていません。- 場所（都市名など）- 予報データ もし、場所や予報データがあれば、すぐに調べることができます。'), true);
    assert.equal(givesUp('明日の天気は入手できていません。'), true);
    assert.equal(givesUp('その情報は確認できません。'), true);
    assert.equal(givesUp('天気を取りに行きましたが、繋がりませんでした。足りないのはネットワークです。分かりません。'), false);
    assert.equal(givesUp('明日は晴れ、最高 18℃ です。'), false);
  });

  function scripted(turns: ChatEvent[][]): ChatOrchestrator {
    let n = 0;
    return { async *run() { const evs = turns[Math.min(n, turns.length - 1)]!; n += 1; for (const ev of evs) yield ev; } } as unknown as ChatOrchestrator;
  }
  const done: ChatEvent = { type: 'done', modelId: 'm' };
  const say = (t: string): ChatEvent => ({ type: 'text', delta: t });

  async function run(turns: ChatEvent[][], withTools: boolean, history: Message[]) {
    const tools = withTools ? [{
      schema: { name: 'fetch_url', description: 'x', parameters: { type: 'object', properties: {} } } as never,
      run: async () => ({ content: 'ok' }),
    }] : [];
    const agent = new Agent(scripted(turns), {
      candidates: ['m'], system: 'test', tools, root: await tempDir('aas-giveup-'), maxTurns: 6, approve: async () => true,
    });
    const events: AgentEvent[] = [];
    for await (const ev of agent.run(history, new AbortController().signal)) events.push(ev);
    return events;
  }

  test('ツールを使わずに「わかりません」なら一度押し戻し、ツールを使えと言う', async () => {
    const history: Message[] = [{ role: 'user', content: '明日の天気は?' }];
    const events = await run([[say('わかりません'), done], [say('わかりません'), done], [say('わかりません'), done]], true, history);
    assert.equal(events.filter((e) => e.type === 'nudged').length, 1, '一度だけ押し戻す');
    assert.ok(history.some((m) => m.role === 'user' && m.content === giveUpNudge(true)));
  });
  test('ツールが無い問いでは、何が足りないかを書かせる', async () => {
    const history: Message[] = [{ role: 'user', content: '明日の天気は?' }];
    await run([[say('分かりません'), done], [say('明日は雨、最高 17℃ です。'), done]], false, history);
    assert.ok(history.some((m) => m.role === 'user' && m.content === giveUpNudge(false)));
  });
  test('答えていれば押し戻さない（対）', async () => {
    const events = await run([[say('明日は雨、最高 17℃ です。'), done]], true, [{ role: 'user', content: '明日の天気は?' }]);
    assert.equal(events.some((e) => e.type === 'nudged'), false);
  });
});

describe('Node.js の版', () => {
  test('配布の一覧から LTS を取り、蔵に残さない', async () => {
    const { NodeReleaseSource, isNodeReleaseQuestion } = await import('../src/core/knowledge-source.ts');
    assert.equal(isNodeReleaseQuestion('Node.js の最新の LTS は?'), true);
    assert.equal(isNodeReleaseQuestion('node:util の diff の使い方'), false);
    const impl = (async () => Response.json([
      { version: 'v25.1.0', date: '2026-10-28', lts: false },
      { version: 'v24.11.0', date: '2026-10-20', lts: 'Krypton' },
    ])) as unknown as typeof fetch;
    const got = await new NodeReleaseSource({ fetchImpl: impl }).fetch('Node.js の最新の LTS は?', new AbortController().signal);
    assert.match(got!.answer, /LTS は v24\.11\.0/);
    assert.equal(got!.ephemeral, true);
  });
});

describe('問いの中の式は、この機械で計算する', () => {
  test('1234 × 5678 は 7006652（4B は 7001052 と答えた）', async () => {
    const { arithmeticIn, arithmeticBlock } = await import('../src/core/arithmetic.ts');
    assert.deepEqual(arithmeticIn('1234 × 5678 は?'), [{ expr: '1234 × 5678', value: '7006652' }]);
    assert.equal(arithmeticIn('(2+3)*4 と 10 ÷ 4')[0]!.value, '20');
    assert.equal(arithmeticIn('10 ÷ 4')[0]!.value, '2.5');
    assert.equal(arithmeticIn('2026-11-08 の天気').length, 0, '日付は式と読まない');
    assert.equal(arithmeticIn('10 - 3')[0]!.value, '7');
    assert.equal(arithmeticBlock('こんにちは'), '');
    assert.equal(arithmeticIn('1 / 0').length, 0);
  });
  test('桁の多い値も、丸めずにそのまま出す（B-119: 123456789 × 987654321 に 121932631112635260 を載せていた）', async () => {
    const { arithmeticIn, arithmeticBlock } = await import('../src/core/arithmetic.ts');
    // 16 桁を超える整数（倍精度の数では運べない）
    assert.equal(arithmeticIn('123456789 × 987654321 は?')[0]!.value, '121932631112635269');
    assert.equal(arithmeticIn('99999999999 × 99999999999')[0]!.value, '9999999999800000000001');
    assert.equal(arithmeticIn('9007199254740993 + 1')[0]!.value, '9007199254740994');
    // 小数で書き切れる値は、12 桁を超えても丸めない
    assert.equal(arithmeticIn('1234567.891 × 1234567.891')[0]!.value, '1524157877488.187881');
    assert.deepEqual(arithmeticIn('0.1 + 0.2'), [{ expr: '0.1 + 0.2', value: '0.3' }]);
    assert.deepEqual(arithmeticIn('1 ÷ 8'), [{ expr: '1 ÷ 8', value: '0.125' }]);
    assert.equal(arithmeticIn('3 - 10')[0]!.value, '-7');
    // 割り切れない割り算だけは 12 桁で丸め、丸めた値だと言って載せる（正しい値とは言わない）
    assert.deepEqual(arithmeticIn('10 ÷ 3'), [{ expr: '10 ÷ 3', value: '3.33333333333', rounded: true }]);
    assert.equal(arithmeticIn('2 ÷ 3')[0]!.value, '0.666666666667');
    assert.equal(arithmeticIn('1 ÷ 3000')[0]!.value, '0.000333333333333');
    assert.equal(arithmeticIn('7006652 ÷ 3')[0]!.value, '2335550.66667');
    // 丸めた値の末尾に並ぶ 0 は落とす（1.99999999999999966… は、12 桁に丸めると 2）
    assert.deepEqual(arithmeticIn('5999999999999999 ÷ 3000000000000000'), [{ expr: '5999999999999999 ÷ 3000000000000000', value: '2', rounded: true }]);
    assert.match(arithmeticBlock('10 ÷ 3 は?'), /- 10 ÷ 3 = 3\.33333333333（小数で書き切れないので、丸めた値）/);
    assert.doesNotMatch(arithmeticBlock('10 ÷ 4 は?'), /丸めた/);
  });
  test('数字やカンマが長く並ぶ貼り付けで、固まらない（B-121: 2 万個の数の配列で 55 秒かかっていた）', async () => {
    const { arithmeticIn } = await import('../src/core/arithmetic.ts');
    // どれも式ではない。前は、並びのどの字からも試し直していたので、長さの 2 乗の時間がかかった
    const pasted = [
      JSON.stringify(Array.from({ length: 10_000 }, (_, i) => i * 7)),
      Array.from({ length: 5_000 }, (_, i) => (i * 1.25).toFixed(2)).join(','),
      '3141592653'.repeat(10_000),
      '('.repeat(50_000),
      `1 +${' '.repeat(50_000)}x`,
    ];
    const began = performance.now();
    for (const text of pasted) assert.deepEqual(arithmeticIn(text), [], text.slice(0, 20));
    const took = performance.now() - began;
    // 直したあとは合わせて数ミリ秒。直す前は、合わせて 1 分ほどかかる長さにしてある（時間で見る試験なので、桁が 2 つ以上違う長さを選んだ）
    assert.ok(took < 5000, `${Math.round(took)} ミリ秒かかった`);
    // 長い並びの後ろに在る式は、今までどおり拾う
    assert.deepEqual(arithmeticIn(`${'7'.repeat(50_000)} と、12 × 12 は?`), [{ expr: '12 × 12', value: '144' }]);
  });
  test('桁の多い式をいくつも並べても、計算の手間は、長さがいっぱいの式 1 つ分で止まる（B-121）', async () => {
    const { arithmeticIn } = await import('../src/core/arithmetic.ts');
    // 50 桁の数 300 個の掛け算（1 万 5 千字ほど）。1 つは読めるが、2 つめからは、手間の上限を超えるので飛ばす
    const operand = (head: number) => `${head}${'9'.repeat(49)}`;
    const heavy = (head: number) => Array.from({ length: 300 }, () => operand(head)).join(' × ');
    const got = arithmeticIn(`${heavy(1)} と ${heavy(2)} と ${heavy(3)} と、12 × 12 は?`);
    // 読んだ 1 つめの値（1 万 4 千桁ほど）は、べき乗で計算した値と、1 桁も違わない
    assert.deepEqual(got, [
      { expr: heavy(1), value: (BigInt(operand(1)) ** 300n).toString() },
      { expr: '12 × 12', value: '144' },
    ]);
  });
  test('式を拾う形は、同じ形の正規表現と同じ（種を固定した乱数の文で比べる）', async () => {
    const { expressionsIn } = await import('../src/core/arithmetic.ts');
    // 拾う形を書いた正規表現。短い文でだけ使う（長い並びでは、長さの 2 乗の時間がかかる。B-121）。
    // 前に式を拾っていた正規表現とは、2 つ違う: 行の頭の - + * は、箇条書きの記号かもしれないので、演算子と読まない（B-123）。
    // 数の中の「,」と「.」は、後ろに数字が続くときだけで、文の終わりの句点やカンマを数に入れない（B-125）
    const digits = '-?\\d(?:\\d|[,.](?=\\d))*';
    const sameLine = '(?:[^\\S\\n\\r\\u2028\\u2029]|[)）])*';
    const operator = `(?:${sameLine}[-+*]|[\\s)）]*[−×xX＊÷/／])`;
    const before = new RegExp(`[(（]*\\s*${digits}(?:${operator}\\s*[(（]*\\s*${digits})+(?:[\\s)）]*[)）])?`, 'g');
    const letters = ['0', '1', '2', '5', '9', '10', '3', '7', '+', '-', '−', '×', 'x', 'X', '*', '＊', '÷', '/', '／', '(', '（', ')', '）', ' ', ' ', ' ', '\n', '\t', '　', ',', '.', '-', 'a', 'は', '?', '=', '１', '\r', '\u00a0'];
    let seed = 20261228;
    const next = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor(seed / 0x80000000 * n); };
    let found = 0;
    for (let k = 0; k < 20_000; k++) {
      let text = '';
      for (let i = next(40); i > 0; i--) text += letters[next(letters.length)];
      const want = [...text.matchAll(before)].map((m) => m[0].trim());
      assert.deepEqual(expressionsIn(text), want, JSON.stringify(text));
      found += want.length;
    }
    assert.ok(found > 1000, `式の在る文が少なすぎる（${found}）`);
  });
  test('括弧を深く重ねた式で、例外を投げない（B-122）', async () => {
    const { arithmeticIn } = await import('../src/core/arithmetic.ts');
    const nested = (depth: number) => `${'('.repeat(depth)}1 + 2${')'.repeat(depth)} × 3`;
    assert.deepEqual(arithmeticIn(nested(100)), [{ expr: nested(100), value: '9' }]);
    // 深すぎる式は読まない（前は、3000 段ほどで RangeError になった）
    assert.deepEqual(arithmeticIn(nested(101)), []);
    assert.deepEqual(arithmeticIn(nested(3000)), []);
    assert.deepEqual(arithmeticIn(nested(100_000)), []);
  });
  /** 式として読んだ物を「式 = 値」の並びにする。 */
  async function readAs(text: string): Promise<string[]> {
    const { arithmeticIn } = await import('../src/core/arithmetic.ts');
    return arithmeticIn(text).map((x) => `${x.expr} = ${x.value}`);
  }
  test('数でない物の一部を、式と読まない（B-123: 「1e5 + 1」に「5 + 1 = 6」を、正しい値として載せていた）', async () => {
    const unread = [
      // 16 進・2 進の数、指数の付いた数、小数点で始まる数、版の番号、型番、番号
      '0x10 は 10 進数でいくつ?', '0x1F + 1 は?', '1 + 0x10 は?', '0b101 + 1 は?', '1e5 + 1 は?', '5 + 1e3 は?', '1.5e3 × 2 は?',
      '6.02×10^23', '.5 + 1 は?', 'v1.2 + 3', 'A4 × 2 枚', 'COVID-19 + 1', '#12 + 3 件', 'No.12 + 3', '１2 + 3', '007 + 1', '192.0.2.1 + 1',
      // 桁を空白や下線やアポストロフィで区切った数、帯分数、3 桁ごとでないカンマ
      '1 000 × 3 は?', '1_000 × 3 は?', '3 × 1_000 は?', '1 500 × 3', '3 × 1 500', '3 × 1 500)', '1\u00a0500 × 3', '3 × 1\u00a0500',
      "1'500 × 3", "3 × 1'500", '1\u2019500 × 3', '1\u202f500 × 3', '1\u2009500 × 3', '1 1/2 + 3', '1234,5678 + 1', '(1,2) + 3', '1,2345 + 1',
      '12 × 12,5 + 5',
      // 時刻
      '10:30 - 9:15 は何分?',
    ];
    for (const text of unread) assert.deepEqual(await readAs(text), [], text);
  });
  test('式の一部だけを、式と読まない（B-123: 「2 + 3x = 11」に「2 + 3 = 5」を載せていた）', async () => {
    const unread = [
      // 名前や単位が、式にくっついている
      'a2 + 3 を展開して', '2 + 3x = 11 を解いて', '3x -5 = 10 を解いて', '2x(3 + 4) を展開', '2 + 3π', '3 × 5km は?', '12 × 12cm',
      '1920x1080px', '3 × 5µm', '3 × 5Å', '2 + 3х', 'f(12 × 12)', 'sqrt(16) + 1 は?', '3x 4', '3 x4',
      // 根号、パーセント、べき乗、階乗、余り
      '√16 + 1', '50 × 20% は?', '50 × 20％ は?', '100 - 20 %', '2 + 3^2 は?', '2 + 3² は?', '2^3 + 1', '2 ^ 3 + 1', '5 × 2**3', '2 + 3! は?',
      '10 % 3 + 1', '10%3 + 1',
      // 掛け算を省いた形
      '2 + 3(4) は?', '(1 + 2)(3 + 4) は?', '2(3 + 4) は?', '(1 + 2)3 + 4 は?', '(x + 1)3 + 4', '(a + b )3 + 4', '(a,1)3 + 4', 'f(2)3 + 4',
      '3 + (1)4 + 5',
      // 式の続きが、空白を挟んで在る
      'ある数 × 2 + 3 = 11', 'x × 2 + 3', '2 + 3 × x', 'a -3 + 2 を簡単に', 'x - 2 + 3 を簡単に', '2 x (3 + 4)', 'a x 2 + 3', '2 + 3 x y',
      '1 + 2 + ... + 100', '12 × 12 - これは何?', '□ + 12 × 12 = 150', '12 × 12 + ?', '**12 × 12**', '*3 + 4', '+3 + 4',
      // 読まない全角の ＋ と － も、式の続き
      '12 － 3 + 4', '12 ＋ 3 - 1',
      // 式でない数が、空白を挟んで在る
      '12 × 12 3 回', '問 3 12 × 12', '12 × 12 2.5 倍',
    ];
    for (const text of unread) assert.deepEqual(await readAs(text), [], text);
  });
  test('日付や番号を、式と読まない（B-124: 「2026/12/28」に 6.02976190476 を載せていた）', async () => {
    const unread = [
      '2026/12/28 は何曜日?', '2026/12/28 から 2027/1/5 まで何日?', '（2026/12/28）', '2026/12 の売上', 'docs/2026/12/28 を見て',
      '2026-11-08 の天気', '(2026-12-28) の天気', '2026-12-05 + 1', '12-34-56',
    ];
    for (const text of unread) assert.deepEqual(await readAs(text), [], text);
    // 括弧の中の引き算は、今までどおり読む（外側の括弧を外して日付と見分けるので、ここを読めなくしない）
    assert.deepEqual(await readAs('(1-2)-(3-4)'), ['(1-2)-(3-4) = 0']);
    // 月と日だけの形は、分数と見分けられないので、前のまま読む（値は合っている）
    assert.deepEqual(await readAs('12/28 の予定'), ['12/28 = 0.428571428571']);
  });
  test('行の頭の - + * を、前の行から続く演算子と読まない（B-123: 箇条書きの 2 行を、引き算でつないで読んでいた）', async () => {
    // 箇条書きと、行ごとの式は、1 つずつ読む
    assert.deepEqual(await readAs('- 12 × 12\n- 5 + 5'), ['12 × 12 = 144', '5 + 5 = 10']);
    assert.deepEqual(await readAs('次を計算:\n- 1234 × 5678\n- 91 × 37'), ['1234 × 5678 = 7006652', '91 × 37 = 3367']);
    assert.deepEqual(await readAs('12 × 12\n5 + 5'), ['12 × 12 = 144', '5 + 5 = 10']);
    assert.deepEqual(await readAs('12 × 12\r\n5 + 5'), ['12 × 12 = 144', '5 + 5 = 10']);
    assert.deepEqual(await readAs('* 3 + 4'), ['3 + 4 = 7']);
    assert.deepEqual(await readAs('  - 3 + 4'), ['3 + 4 = 7']);
    // 区切りの線や強調の行は、演算子ではない
    assert.deepEqual(await readAs('---\n12 × 12'), ['12 × 12 = 144']);
    assert.deepEqual(await readAs('**注意**\n12 × 12'), ['12 × 12 = 144']);
    assert.deepEqual(await readAs('12 × 12\n---'), ['12 × 12 = 144']);
    assert.deepEqual(await readAs('12 × 12\n- これは?'), ['12 × 12 = 144']);
    assert.deepEqual(await readAs('y = 12 × 12\nx = 5'), ['12 × 12 = 144']);
    // 数だけの箇条書きは、式ではない。行の頭の - + * の前後に値が在る形は、続きか箇条書きかを決められないので、読まない
    const unread = [
      '- 100\n- 200\n- 300 の合計は?', '100\n- 12 + 7', '100\n-12 + 7', '12 + 7\n- 5 × 3', '12 + 7\n-5 × 3', '100 + 200\n+ 300',
      // 次の行へ続く式の、続きが数でない
      'ある数 ×\n2 + 3', '2 + 3\n× ある数', '2 + 3\nx (4 + 5)',
    ];
    for (const text of unread) assert.deepEqual(await readAs(text), [], text);
  });
  test('折り返した式と、筆算の形は、今までどおり 1 つの式と読む（見せる式は 1 行にする）', async () => {
    const read: [string, string[]][] = [
      ['123456789 ×\n987654321 は?', ['123456789 × 987654321 = 121932631112635269']],
      ['1000 -\n712 - 51', ['1000 - 712 - 51 = 237']],
      ['12 +\r\n  7', ['12 + 7 = 19']],
      ['  1234\n× 5678', ['1234 × 5678 = 7006652']],
      ['1234\nx 5678', ['1234 x 5678 = 7006652']],
      ['(\n 12 × 12\n)', ['( 12 × 12 ) = 144']],
    ];
    for (const [text, want] of read) assert.deepEqual(await readAs(text), want, text);
    // 行の途中で折り返した日付は、式と読まない
    assert.deepEqual(await readAs('2026-\n12-28'), []);
    const { arithmeticBlock } = await import('../src/core/arithmetic.ts');
    assert.match(arithmeticBlock('  1234\n× 5678'), /\n- 1234 × 5678 = 7006652(?:\n|$)/);
  });
  test('式の前後の句読点と、片方だけの括弧は、式に入れない（B-125: 「What is 12 × 12.」を読めなかった）', async () => {
    const read: [string, string[]][] = [
      ['What is 12 × 12.', ['12 × 12 = 144']],
      ['12 × 12, 5 + 5 を計算して', ['12 × 12 = 144', '5 + 5 = 10']],
      ['12 × 12？', ['12 × 12 = 144']],
      ['10.5 - 0.5。', ['10.5 - 0.5 = 10']],
      ['計算して!12 × 12', ['12 × 12 = 144']],
      ['(例: 1234 × 5678)', ['1234 × 5678 = 7006652']],
      ['(12 × 12 を計算', ['12 × 12 = 144']],
      ['((1 + 2) × 3 は?', ['(1 + 2) × 3 = 9']],
      ['12 × 12（概算でよい）', ['12 × 12 = 144']],
      ['max(1, 2 + 3)', ['2 + 3 = 5']],
      // 小数点とカンマは、後ろに数字が続くときは、今までどおり数に入れる
      ['1,234 × 5,678', ['1,234 × 5,678 = 7006652']],
      ['1,234.5 × 2', ['1,234.5 × 2 = 2469']],
      ['0.5 + 0.25', ['0.5 + 0.25 = 0.75']],
    ];
    for (const [text, want] of read) assert.deepEqual(await readAs(text), want, text);
  });
  test('前後を見るようにしても、今まで読めていた形は読む', async () => {
    const read: [string, string[]][] = [
      // 日本語の文の中の式（かなと漢字は、式にくっついていても読む）
      ['答えは12 × 12です', ['12 × 12 = 144']], ['3 × 5個', ['3 × 5 = 15']], ['「12 × 12」は?', ['12 × 12 = 144']], ['計算:12×12', ['12×12 = 144']],
      ['12 × 12 = 144 で合ってる?', ['12 × 12 = 144']], ['x = 12 × 12', ['12 × 12 = 144']], ['合計=1234×5678', ['1234×5678 = 7006652']],
      ['2 + 3 = 5 + 0', ['2 + 3 = 5', '5 + 0 = 5']], ['3 × 5 km', ['3 × 5 = 15']], ['¥100 × 3', ['100 × 3 = 300']], ['100 × 1.08', ['100 × 1.08 = 108']],
      ['1/2 + 1/3', ['1/2 + 1/3 = 0.833333333333']], ['((1 + 2) × 3) は?', ['((1 + 2) × 3) = 9']],
      // 掛け算の x は、数字と数字の間に在るときだけ読む
      ['3x4 は?', ['3x4 = 12']], ['3 x 4', ['3 x 4 = 12']], ['10x10', ['10x10 = 100']], ['1920x1080 の画素数は?', ['1920x1080 = 2073600']],
      // 符号の付いた数
      ['7 - -3', ['7 - -3 = 10']], ['-3 + 2', ['-3 + 2 = -1']], ['計算して: -3 + 5', ['-3 + 5 = 2']], ['気温は -3 + 5 度', ['-3 + 5 = 2']],
      ['x = -3 + 5', ['-3 + 5 = 2']], ['a (-3 + 2)', ['(-3 + 2) = -1']],
      // 番号の付いた式と、空白で並べた式
      ['1) 12×12 2) 5+5', ['12×12 = 144', '5+5 = 10']], ['（1）12×12 （2）5+5', ['12×12 = 144', '5+5 = 10']], ['1)12×12', ['12×12 = 144']],
      ['(3)4 + 5', ['4 + 5 = 9']], ['1. 12 × 12 2. 5 + 5', ['12 × 12 = 144', '5 + 5 = 10']], ['①12×12 ②5+5', ['12×12 = 144', '5+5 = 10']],
      ['次を計算して: 1) 12×12 2) 5+5 3) 100÷4', ['12×12 = 144', '5+5 = 10', '100÷4 = 25']], ['問1: 12 × 12', ['12 × 12 = 144']],
      ['12×12 34×56', ['12×12 = 144', '34×56 = 1904']],
      // 書式の記号のあとの式
      ['- [ ] 12 × 12', ['12 × 12 = 144']], ['> 12 × 12', ['12 × 12 = 144']], ['| 12 × 12 | 144 |', ['12 × 12 = 144']],
      ['– 12 × 12', ['12 × 12 = 144']], ['— 12 × 12', ['12 × 12 = 144']],
    ];
    for (const [text, want] of read) assert.deepEqual(await readAs(text), want, text);
  });
  test('式の続きに見える字は、表のどの字が前後に在っても、読まない', async () => {
    // 空白を挟んだ前後に在ると、式がそこで終わっていないと分かる字（読む演算子の字は、式の中に入るので、ここには無い）
    for (const c of '^%％＋－‐‑‒–—―∕⁄∗⋅·±∓') {
      assert.deepEqual(await readAs(`ある数 ${c} 3 + 4`), [], `前に ${c}`);
      assert.deepEqual(await readAs(`3 + 4 ${c} ある数`), [], `後ろに ${c}`);
    }
    // 式のすぐ前に在る字（小数点、根号、べき乗、パーセント、番号の記号）
    for (const c of '.√^%％#＃№') assert.deepEqual(await readAs(`${c}3 + 4`), [], `すぐ前に ${c}`);
    // 式のすぐ後ろに在る字（べき乗、パーセント、階乗、根号、上付きの数字）
    for (const c of '^%％!√²³¹⁰⁴⁹') assert.deepEqual(await readAs(`3 + 4${c}`), [], `すぐ後ろに ${c}`);
  });
  test('式の前後を見る所も、長い貼り付けで固まらない（B-121 と同じ形を、足した所で作らない）', async () => {
    const { arithmeticIn } = await import('../src/core/arithmetic.ts');
    // どれも読まない式が、たくさん並ぶ。前後を見る所が、行や空白をたどり直すと、長さの 2 乗の時間がかかる
    const pasted = [
      'a1+1 '.repeat(100_000),
      `${'1+1x '.repeat(100_000)}`,
      '- 1+1x\n'.repeat(50_000),
      `1+1x${' '.repeat(50_000)}`.repeat(20),
      `1+1x${'\n'.repeat(50_000)}`.repeat(20),
      `${'9'.repeat(500_000)}\n${'+ 1+1x\n'.repeat(50_000)}`,
      'x)1+1x '.repeat(100_000),
      '1+1 5 '.repeat(100_000),
      `${'1+1x '.repeat(100_000)}\n+ 5`,
    ];
    const began = performance.now();
    for (const text of pasted) assert.deepEqual(arithmeticIn(text), [], text.slice(0, 20));
    const took = performance.now() - began;
    assert.ok(took < 5000, `${Math.round(took)} ミリ秒かかった`);
  });
  test('ネットワークの送り口が、計算した値を system に載せる', async () => {
    const systems: string[] = [];
    const inner: ChatProvider = {
      id: 'fake', locality: 'local',
      async health() { return { ok: true }; },
      async listModels() { return [{ id: 'fake:m', providerId: 'fake', model: 'm', displayName: 'm', locality: 'local' }]; },
      async *chat(req): AsyncIterable<ProviderChunk> { systems.push(String(req.system ?? '')); yield { type: 'done', finishReason: 'stop' }; },
    };
    const registry = new ProviderRegistry();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m'], { lister: { list: async () => [] } }));
    for await (const _ of new ChatOrchestrator(registry).run({ candidates: ['network:network'], messages: [{ role: 'user', content: '1234 × 5678 は?' }] }, new AbortController().signal)) { /* */ }
    assert.ok(systems.some((s) => s.includes('1234 × 5678 = 7006652')), systems.join('|'));
  });
  /** 偽の送り口に渡った system を集める。 */
  async function systemsFor(messages: Message[]): Promise<string[]> {
    const systems: string[] = [];
    const inner: ChatProvider = {
      id: 'fake', locality: 'local',
      async health() { return { ok: true }; },
      async listModels() { return [{ id: 'fake:m', providerId: 'fake', model: 'm', displayName: 'm', locality: 'local' }]; },
      async *chat(req): AsyncIterable<ProviderChunk> { systems.push(String(req.system ?? '')); yield { type: 'done', finishReason: 'stop' }; },
    };
    const registry = new ProviderRegistry();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m'], { lister: { list: async () => [] } }));
    for await (const _ of new ChatOrchestrator(registry).run({ candidates: ['network:network'], messages }, new AbortController().signal)) { /* */ }
    return systems;
  }
  test('押し戻しの回にも、その前の利用者の一言の式の値を system に載せる', async () => {
    const systems = await systemsFor([
      { role: 'user', content: '1234 × 5678 は?' },
      { role: 'assistant', content: '7001052 です。' },
      { role: 'user', content: '確かめてから、答え直してください。', nudge: true },
    ]);
    assert.ok(systems.some((s) => s.includes('1234 × 5678 = 7006652')), systems.join('|'));
  });
});

/**
 * Windows の work（run 42466889666）: 「明日の東京の天気は?」のあとの「明日の天気は?」で、挙げる段のあと約 8 秒（取る段の時間切れ）
 * 空いてから答えに入り、天気が載らなかった（入力 215 トークン。一つ目は 394）。取る段の失敗は黙って捨てられ、記録にも何も無かった。
 * 天気の一言は、挙げる段・前の回・蔵の経験の件に関わらず毎回取りに行き、落ちたら取り直し、何をしたかを記録に書く。
 */
describe('天気の一言は毎回取りに行き、この回に載せる', () => {
  async function session(opts: { failFirst: number; shelfNote?: boolean }) {
    const systems: string[] = [];
    const logs: string[] = [];
    const inner: ChatProvider = {
      id: 'fake', locality: 'local',
      async health() { return { ok: true }; },
      async listModels() { return [{ id: 'fake:m', providerId: 'fake', model: 'm', displayName: 'm', locality: 'local' }]; },
      async *chat(req): AsyncIterable<ProviderChunk> {
        systems.push(String(req.system ?? ''));
        yield { type: 'text', delta: '答え' };
        yield { type: 'done', finishReason: 'stop' };
      },
    };
    const om = fakeOpenMeteo();
    let fails = 0;
    const flaky = (async (input: string | URL, init?: RequestInit) => {
      // 二つ目の問いの最初の取り方を、時間切れで落とす
      if (fails < opts.failFirst && om.calls.length >= 2) { fails += 1; throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }
      return om.impl(input, init);
    }) as typeof fetch;
    const shelf = new KnowledgeShelf(join(await tempDir('wx-'), 'k'));
    // 前の回の経験の件（言葉が重なる）。天気の代わりにこれを当ててはいけない
    if (opts.shelfNote) await shelf.upsert({ question: '明日の天気を確認する依頼に対して', answer: 'ツールを使って確かめる', sourceUrl: 'aas:experience', fetchedAt: new Date().toISOString() });
    const registry = new ProviderRegistry();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m'], {
      shelf,
      // 小さいモデルの挙げ方（日付で言い換える・天気でない問いを混ぜる）
      lister: { list: async () => ['2026年11月9日の天気', '明日の天気を確認する依頼'] },
      source: new DefaultSource({ fetchImpl: flaky }),
      log: (level, m) => logs.push(`${level} ${m}`),
      liveRetryWaitMs: 0,
    }));
    const messages: Message[] = [];
    async function ask(m: Message) {
      messages.push(m);
      const before = systems.length;
      for await (const ev of new ChatOrchestrator(registry).run({ candidates: ['network:network'], messages: [...messages] } as never, new AbortController().signal)) void ev;
      messages.push({ role: 'assistant', content: '答え' });
      return systems.slice(before).join('|');
    }
    return { ask, logs, om };
  }

  test('場所つきのあとの場所の無い問いで、一度目の取得が時間切れでも取り直して載せる', async () => {
    const s = await session({ failFirst: 1, shelfNote: true });
    assert.match(await s.ask({ role: 'user', content: '明日の東京の天気は?' }), /東京の2026-11-08.*雨/);
    const second = await s.ask({ role: 'user', content: '明日の天気は?' });
    assert.match(second, /東京の2026-11-08.*雨/, `二つ目に天気が載っていない: ${second}`);
    assert.ok(s.logs.some((l) => /^warn ネットワーク: 今の事実を取れませんでした（1 回目）: failed/.test(l)), s.logs.join('\n'));
    assert.ok(s.logs.some((l) => /^info ネットワーク: 今の事実を取りました（2 回目）: https:\/\/api\.open-meteo\.com/.test(l)), s.logs.join('\n'));
    assert.ok(s.logs.some((l) => /要る事実 \[\]、今の事実 "明日の天気は\?"/.test(l)), s.logs.join('\n'));
    assert.ok(s.logs.some((l) => /載せた事実 \d+ 件: "明日の天気は\?"/.test(l)), s.logs.join("\n"));
  });

  test('つながるのが遅い回線でも、取り直すたびに時間切れを延ばして取る（run 46219196308）', async () => {
    // Windows の work: 「明日の東京の天気は?」で 8 秒の時間切れが 6 回続き、蔵だけを見て「無い」と答えた。
    // 一回の取得が一回目の時間切れより掛かる回線を、偽の Open-Meteo の遅れで作る（一回目の時間切れ 40ms、応答 60ms）
    const om = fakeOpenMeteo();
    const slow = (async (input: string | URL, init?: RequestInit) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 60);
        init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(init.signal!.reason); }, { once: true });
      });
      return om.impl(input, init);
    }) as typeof fetch;
    const systems: string[] = [];
    const logs: string[] = [];
    const inner: ChatProvider = {
      id: 'fake', locality: 'local',
      async health() { return { ok: true }; },
      async listModels() { return [{ id: 'fake:m', providerId: 'fake', model: 'm', displayName: 'm', locality: 'local' }]; },
      async *chat(req): AsyncIterable<ProviderChunk> {
        systems.push(String(req.system ?? ''));
        yield { type: 'text', delta: '答え' };
        yield { type: 'done', finishReason: 'stop' };
      },
    };
    const registry = new ProviderRegistry();
    registry.register(inner);
    registry.register(new NetworkProvider(registry, () => ['fake:m'], {
      shelf: new KnowledgeShelf(join(await tempDir('wx-slow-'), 'k')),
      lister: { list: async () => [] },
      source: new DefaultSource({ fetchImpl: slow }),
      log: (level, m) => logs.push(`${level} ${m}`),
      liveRetryWaitMs: 0,
      liveTimeoutMs: 40,
    }));
    for await (const ev of new ChatOrchestrator(registry).run({ candidates: ['network:network'], messages: [{ role: 'user', content: '明日の東京の天気は?' }] } as never, new AbortController().signal)) void ev;
    assert.match(systems.join('|'), /東京の2026-11-08.*雨/, logs.join('\n'));
    assert.ok(logs.some((l) => /^warn ネットワーク: 今の事実を取れませんでした（1 回目）: failed/.test(l)), logs.join('\n'));
    assert.ok(logs.some((l) => /^info ネットワーク: 今の事実を取りました（2 回目）/.test(l)), logs.join('\n'));
  });

  test('取り直しても取れなければ、取れなかったと記録に書く（黙って捨てない）', async () => {
    const s = await session({ failFirst: 99 });
    await s.ask({ role: 'user', content: '明日の東京の天気は?' });
    await s.ask({ role: 'user', content: '明日の天気は?' });
    assert.equal(s.logs.filter((l) => /今の事実を取れませんでした/.test(l)).length, 3, s.logs.join('\n'));
  });

  test('押し戻しの回でも、押し戻しの文ではなく利用者の一言で天気を取って載せる', async () => {
    const s = await session({ failFirst: 0 });
    await s.ask({ role: 'user', content: '明日の天気は?' });
    const nudged = await s.ask({ role: 'user', nudge: true, content: giveUpNudge(false) });
    assert.match(nudged, /東京の2026-11-08.*雨/, `押し戻しの回に天気が載っていない: ${nudged}`);
  });

  test('Windows の work の諦めの答えを、試さずに分からないと言ったと読む', () => {
    assert.equal(givesUp('知識の蔵に「明日の天気」のデータはありません。\n「今」の日付（2026 年 11 月 8 日）から明日（11 月 9 日）の気象情報を取得するには、外部の気象データや天気予報サービスにアクセスする必要があります。\n知識の蔵に気象データが載っていないため、その情報を取得することはできません。'), true);
    assert.equal(givesUp('2026 年 11 月 9 日（月）の天気は、知識の蔵から確認できません。'), true);
  });
});
