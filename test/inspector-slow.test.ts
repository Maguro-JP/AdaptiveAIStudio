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
import { Inspector, SLOW_MEMORY_MS } from '../src/harness/inspector.ts';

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
