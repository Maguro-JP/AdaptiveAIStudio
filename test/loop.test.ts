/**
 * ループエンジンの検証。
 * 新しいループを足したときに安全装置が自動で付くことを確かめる。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runLoop, type LoopCheck, type LoopEvent } from '../src/harness/loop.ts';

async function drain<C extends LoopCheck>(gen: AsyncGenerator<LoopEvent<C>, unknown>) {
  const events: LoopEvent<C>[] = [];
  let next = await gen.next();
  while (!next.done) { events.push(next.value); next = await gen.next(); }
  return { events, result: next.value as { passed: boolean; rounds: number; reason: string } };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('ループエンジン', () => {
  test('既に到達していれば何も試さない', async () => {
    let attempts = 0;
    const { result } = await drain(runLoop(
      { name: 'test' },
      async () => ({ passed: true, digest: 'ok' }),
      async () => { attempts += 1; },
      new AbortController().signal,
    ));
    assert.equal(result.passed, true);
    assert.equal(result.rounds, 1);
    assert.equal(attempts, 0, '到達済みなのに試行している');
  });

  test('改善すれば到達し、そこで止まる', async () => {
    let state = 0;
    const { result } = await drain(runLoop(
      { name: 'test' },
      async () => ({ passed: state >= 2, digest: `s${state}`, feedback: `now ${state}` }),
      async () => { state += 1; },
      new AbortController().signal,
    ));
    assert.equal(result.passed, true);
    assert.equal(result.rounds, 3);
  });

  test('同じ状態が続けば諦める（回数上限を待たない）', async () => {
    let attempts = 0;
    const { result } = await drain(runLoop(
      { name: 'test', maxRounds: 20 },
      async () => ({ passed: false, digest: 'stuck' }),
      async () => { attempts += 1; },
      new AbortController().signal,
    ));
    assert.equal(result.reason, 'noProgress');
    assert.equal(result.rounds, 3);
    assert.equal(attempts, 2);
  });

  test('進んでいれば同じ回数でも続ける', async () => {
    let n = 0;
    const { result } = await drain(runLoop(
      { name: 'test', maxRounds: 5 },
      async () => { n += 1; return { passed: false, digest: `different-${n}` }; },
      async () => {},
      new AbortController().signal,
    ));
    assert.equal(result.reason, 'maxRounds');
    assert.equal(result.rounds, 5);
  });

  test('時間上限で止まる', async () => {
    const { result } = await drain(runLoop(
      { name: 'test', maxRounds: 50, timeBudgetMs: 30 },
      async () => ({ passed: false, digest: String(Math.random()) }),
      async () => { await sleep(20); },
      new AbortController().signal,
    ));
    assert.equal(result.reason, 'timeBudget');
  });

  test('回している間に機械の時計が戻っても、時間上限で止まる（持ち時間は、単調な時計で数える）', async () => {
    const realNow = Date.now;
    let rounds = 0;
    try {
      const { result } = await drain(runLoop(
        { name: 'test', maxRounds: 50, timeBudgetMs: 30 },
        async () => {
          rounds += 1;
          if (rounds === 1) Date.now = () => realNow() - 60 * 60 * 1000; // 始めたあとで、1 時間戻る
          return { passed: false, digest: String(Math.random()) };
        },
        async () => { await sleep(20); },
        new AbortController().signal,
      ));
      assert.equal(result.reason, 'timeBudget', `${rounds} 回まで回り続けた`);
    } finally { Date.now = realNow; }
  });

  test('中断できる', async () => {
    const ac = new AbortController();
    ac.abort();
    const { result } = await drain(runLoop(
      { name: 'test' },
      async () => ({ passed: false, digest: 'x' }),
      async () => {},
      ac.signal,
    ));
    assert.equal(result.reason, 'aborted');
  });

  test('失敗の情報が次の試行へ渡る', async () => {
    const seen: string[] = [];
    let state = 0;
    await drain(runLoop(
      { name: 'test', maxRounds: 3 },
      async () => { state += 1; return { passed: false, digest: `d${state}`, feedback: `失敗${state}` }; },
      async (feedback) => { seen.push(feedback); },
      new AbortController().signal,
    ));
    assert.deepEqual(seen, ['失敗1', '失敗2']);
  });

  test('停滞の判定回数を変えられる', async () => {
    const { result } = await drain(runLoop(
      { name: 'test', maxRounds: 20, stallLimit: 2 },
      async () => ({ passed: false, digest: 'same' }),
      async () => {},
      new AbortController().signal,
    ));
    assert.equal(result.rounds, 2);
  });

  // 直させる回が、利用者の断った命令をもう一度求めて打ち切られた形（B-077）。次を試しても同じ問いになるので、続けない
  test('試す側が「もう試しても同じ」と返したら、確かめ直して落ちたままのときに、次を試さずに訳を付けて終える', async () => {
    let attempts = 0;
    let checks = 0;
    const { events, result } = await drain(runLoop(
      { name: 'test', maxRounds: 5 },
      async () => { checks += 1; return { passed: false, digest: `d${checks}` }; },
      async () => { attempts += 1; return { halt: '断った命令をもう一度求めました' }; },
      new AbortController().signal,
    ));
    assert.equal(attempts, 1, '止めると返したあとも試している');
    assert.equal(checks, 2, '確かめ直していない（その試行の中で直っていても、分からない）');
    assert.deepEqual([result.passed, result.reason, result.rounds], [false, 'halted', 2]);
    assert.deepEqual(events.at(-1), { type: 'stopped', reason: 'halted', round: 2, detail: '断った命令をもう一度求めました' });
  });

  test('「もう試しても同じ」と返した試行の中で直っていれば、通ったと言う', async () => {
    let fixed = false;
    const { result } = await drain(runLoop(
      { name: 'test', maxRounds: 5 },
      async () => ({ passed: fixed, digest: fixed ? 'ok' : 'ng' }),
      async () => { fixed = true; return { halt: '断った命令をもう一度求めました' }; },
      new AbortController().signal,
    ));
    assert.deepEqual([result.passed, result.reason, result.rounds], [true, 'passed', 2]);
  });
});
