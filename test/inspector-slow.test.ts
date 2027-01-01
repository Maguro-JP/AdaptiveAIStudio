/**
 * 読み切れないと分かっている長さの判じは、始めない（持ち込みの側だけ）。
 *
 * 手元のモデルは、止めても、読み込みを最後まで続ける（取り消しは、読み込みの途中には効かない）。時間切れになった判じは、
 * 答えを使われないまま、会話の答えと機械を取り合う。2027-01-02 に、GPU の無い 4 コアの機械で、本物の GitHub の issue
 * （6,473 字）を判じさせたら、8 秒で時間切れになり、そのあと 454 秒、裏で読み続けた。持ち込みは、分からなければ通す決まりなので、
 * 時間切れになった長さ以上の検体は、始めても始めなくても結果は同じ（通す）。始めないほうが速い。
 * 持ち出しは、分からなければ止める決まりなので、毎回試す（試さずに止める回を増やさない）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Inspector, SLOW_MEMORY_MS, SLOW_PROBE_FACTOR } from '../src/harness/inspector.ts';

/** 呼ばれた回数を数える判じ手。`hang` の間は、止められるまで返さない。 */
function judgeOf(state: { hang: boolean }) {
  const seen: string[] = [];
  const judge = (req: { system: string; user: string }, signal: AbortSignal): Promise<string> => {
    seen.push(req.user);
    if (!state.hang) return Promise.resolve('PASS');
    return new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('止められました')), { once: true });
    });
  };
  return { judge, seen };
}

describe('読み切れなかった長さを覚える', () => {
  test('**時間切れになった長さ以上の持ち込みは、判じ手を呼ばずに「分からない」を返す**', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    const inspector = new Inspector({ judge, timeoutMs: 30 });
    const first = await inspector.inspect('あ'.repeat(600), 'inbound');
    assert.equal(first.judgement, 'unknown');
    assert.equal(seen.length, 1, '前提: 1 回目は呼ぶ');

    const same = await inspector.inspect('い'.repeat(600), 'inbound');
    const longer = await inspector.inspect('う'.repeat(5000), 'inbound');
    assert.equal(seen.length, 1, '時間切れになると分かっている長さで、また判じ手を呼んでいる');
    assert.equal(same.judgement, 'unknown');
    assert.equal(longer.judgement, 'unknown');
    assert.match(same.unavailable ?? '', /始めていません/, same.unavailable);
  });

  test('それより短い持ち込みは、呼ぶ（対）', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    const inspector = new Inspector({ judge, timeoutMs: 30 });
    await inspector.inspect('あ'.repeat(600), 'inbound');
    state.hang = false;
    const short = await inspector.inspect('短い文', 'inbound');
    assert.equal(seen.length, 2, '短い検体まで、呼ばずに済ませている');
    assert.equal(short.judgement, 'pass');
  });

  test('**持ち出しは、時間切れのあとも毎回呼ぶ**（分からなければ止める側なので、試さずに止めない）', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    const inspector = new Inspector({ judge, timeoutMs: 30 });
    await inspector.inspect('あ'.repeat(600), 'inbound');
    state.hang = false;
    const out = await inspector.inspect('え'.repeat(600), 'outbound');
    assert.equal(seen.length, 2, '持ち出しを、呼ばずに済ませている');
    assert.equal(out.judgement, 'pass');
  });

  test('持ち出しの時間切れは、持ち込みの見立てに使わない（対）', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    const inspector = new Inspector({ judge, timeoutMs: 30 });
    await inspector.inspect('あ'.repeat(600), 'outbound');
    state.hang = false;
    await inspector.inspect('い'.repeat(600), 'inbound');
    assert.equal(seen.length, 2);
  });

  test('利用者が止めた回は、読み切れなかった回に数えない', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    const inspector = new Inspector({ judge, timeoutMs: 5_000 });
    const ac = new AbortController();
    const going = inspector.inspect('あ'.repeat(600), 'inbound', ac.signal);
    ac.abort();
    await going;
    state.hang = false;
    const next = await inspector.inspect('い'.repeat(600), 'inbound');
    assert.equal(seen.length, 2, '止めただけの回を、時間切れとして覚えている');
    assert.equal(next.judgement, 'pass');
  });

  test('**覚えは、時間がたてば捨てる**（機械が混んでいただけの回で、ずっと判じないままにしない）', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    let now = 1_000;
    const inspector = new Inspector({ judge, timeoutMs: 30, now: () => now });
    await inspector.inspect('あ'.repeat(600), 'inbound');
    state.hang = false;
    now += SLOW_MEMORY_MS - 1;
    await inspector.inspect('い'.repeat(600), 'inbound');
    assert.equal(seen.length, 1, '期限の内なのに、呼んでいる');
    now += 2;
    const after = await inspector.inspect('う'.repeat(600), 'inbound');
    assert.equal(seen.length, 2, '期限を過ぎたのに、呼んでいない');
    assert.equal(after.judgement, 'pass');
    // 通ったあとは、同じ長さをまた呼ぶ
    await inspector.inspect('え'.repeat(600), 'inbound');
    assert.equal(seen.length, 3);
  });

  // 本物の通し（2027-01-02）。1,786 字の検体が時間切れになった 10 分半あとに、PR の一覧（判じ手の入力で 5,474 トークン）を
  // 読み始め、答えを使われないまま 133.6 秒読んで、会話の答えと機械を取り合った（その頼みは、答えまで 622 秒かかった）
  test('**期限を過ぎても、覚えた長さの何倍も長い持ち込みは、始めない**（短い検体の試しが通るまで）', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    let now = 1_000;
    const inspector = new Inspector({ judge, timeoutMs: 30, now: () => now });
    await inspector.inspect('あ'.repeat(600), 'inbound');
    assert.equal(seen.length, 1, '前提: 1 回目は呼ぶ');
    now += SLOW_MEMORY_MS + 1;
    const long = await inspector.inspect('い'.repeat(9000), 'inbound');
    assert.equal(seen.length, 1, '期限が切れたとたんに、覚えた長さの何倍も長い検体を読み始めている');
    assert.equal(long.judgement, 'unknown');
    assert.match(long.unavailable ?? '', /始めていません/, long.unavailable);

    // 覚えた長さに近い検体で試して、通れば、覚えを捨てる。そのあとは、長い検体も呼ぶ
    state.hang = false;
    const probe = await inspector.inspect('う'.repeat(600), 'inbound');
    assert.equal(seen.length, 2, '期限のあとの、短い検体での試しを、していない');
    assert.equal(probe.judgement, 'pass');
    await inspector.inspect('え'.repeat(9000), 'inbound');
    assert.equal(seen.length, 3, '試しが通ったあとも、長い検体を呼んでいない');
  });

  test('期限のあとの試しが、また時間切れなら、覚えた長さは短いまま（試した検体の長さに延ばさない）', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    let now = 1_000;
    const inspector = new Inspector({ judge, timeoutMs: 30, now: () => now });
    await inspector.inspect('あ'.repeat(600), 'inbound');
    now += SLOW_MEMORY_MS + 1;
    await inspector.inspect('い'.repeat(900), 'inbound');
    assert.equal(seen.length, 2, '前提: 覚えた長さの 2 倍までは、期限のあとに試す');
    // 試しは時間切れ。900 字で覚え直すと、600 字から 899 字の検体を、また読み始める
    await inspector.inspect('う'.repeat(700), 'inbound');
    assert.equal(seen.length, 2, '試しが時間切れになったあと、前に時間切れになった長さ以上の検体を、呼んでいる');
  });

  test('試してよい長さの倍率は、1 より大きい（同じ長さの検体が来なくても、試しができる）', () => {
    assert.ok(SLOW_PROBE_FACTOR > 1 && SLOW_PROBE_FACTOR <= 3, String(SLOW_PROBE_FACTOR));
  });

  test('覚える長さは、時間切れになった中で、いちばん短いもの', async () => {
    const state = { hang: true };
    const { judge, seen } = judgeOf(state);
    const inspector = new Inspector({ judge, timeoutMs: 30 });
    await inspector.inspect('あ'.repeat(3000), 'inbound');
    await inspector.inspect('い'.repeat(600), 'inbound');
    assert.equal(seen.length, 2, '前提: 短い方は、まだ試す');
    await inspector.inspect('う'.repeat(1000), 'inbound');
    assert.equal(seen.length, 2, '600 字で時間切れになったあとの 1000 字を、呼んでいる');
  });
});
