/**
 * 補助の呼び出し（判じ手など）が会話の口に回るとき、会話の続きを持っている口を使わない。
 *
 * 空いている口は、最後に返された物から貸す（会話の続きは前と同じ口に戻るので、読んだ分をそのまま使える）。
 * 補助の呼び出しは、補助の口に入り切らないと会話の口に回る。そのときも、最後に返された口を貸していたので、会話の続きを
 * 上書きし、次の回は全部を読み直していた（2027-01-02 に、本物の GitHub の返りで測った。10,750 トークンを頭から読み直した）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { LanePool, type ChatLane } from '../src/runtime/inproc.ts';
import { Priority } from '../src/providers/contract.ts';

const lane = (): ChatLane => ({ prompt: async () => '', setChatHistory: () => {} });

describe('会話の口に回った補助の呼び出し', () => {
  test('**会話が最後に使った口ではない方を借りる。会話の続きは、前と同じ口に戻る**', async () => {
    const pool = new LanePool([lane(), lane()]);
    const talk = (await pool.acquire())!;
    pool.release(talk);
    const side = (await pool.acquire({ priority: Priority.preferred, cold: true }))!;
    assert.notEqual(side, talk, '会話の続きを持っている口を、補助の呼び出しに貸している');
    // 補助の呼び出しが終わっていなくても、会話は前と同じ口を借りられる
    assert.equal(await pool.acquire(), talk);
  });

  test('**補助の呼び出しが口を返したあとも、会話は前と同じ口を借りる**', async () => {
    const pool = new LanePool([lane(), lane()]);
    const talk = (await pool.acquire())!;
    pool.release(talk);
    const side = (await pool.acquire({ cold: true }))!;
    pool.release(side);
    assert.equal(await pool.acquire(), talk, '補助の呼び出しが返した口を、会話の続きに貸している');
  });

  test('口が 1 本でも、借りて返せる（対）', async () => {
    const pool = new LanePool([lane()]);
    const side = (await pool.acquire({ cold: true }))!;
    assert.ok(side);
    pool.release(side);
    assert.equal(await pool.acquire(), side);
  });

  test('普通の呼び出しは、今までどおり、最後に返された口を借りる（対）', async () => {
    const pool = new LanePool([lane(), lane()]);
    // 2 本とも借りるのは、上の級だけ（高・中・低は、半分を上のために空けておく）
    const a = (await pool.acquire({ priority: Priority.preferred }))!;
    const b = (await pool.acquire({ priority: Priority.preferred }))!;
    pool.release(a);
    pool.release(b);
    assert.equal(await pool.acquire(), b);
  });

  test('補助の呼び出しが返した口は、待っている人が居れば、その人に渡る', async () => {
    const pool = new LanePool([lane()]);
    const side = (await pool.acquire({ cold: true }))!;
    const waiting = pool.acquire();
    pool.release(side);
    assert.equal(await waiting, side);
  });
});
