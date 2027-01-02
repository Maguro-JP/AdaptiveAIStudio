/**
 * 一つの会話が持つもの（`src/core/conversation.ts`）。
 *
 * 画面で二つの会話を同時に動かすため、`Session` から会話ごとの状態を分けた。
 * 二つの `Conversation` が互いの履歴・差分を持たないことと、積み直しで前の会話が残らないことを見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Conversation } from '../src/core/conversation.ts';

describe('一つの会話が持つもの', () => {
  test('二つの会話は、履歴も差分も分かれている', () => {
    const a = new Conversation();
    const b = new Conversation();
    a.history.push({ role: 'user', content: 'A' });
    a.diffs.set('x.ts', { diff: 'd', created: false });
    assert.deepEqual(b.history, []);
    assert.equal(b.diffs.size, 0);
  });

  test('積み直すと前のやりとりは残らず、切ると空になる', () => {
    const c = new Conversation();
    c.history.push({ role: 'user', content: '前の会話' });
    c.restore([{ role: 'user', content: '続き' }]);
    assert.deepEqual(c.history.map((m) => m.content), ['続き']);
    c.reset();
    assert.deepEqual(c.history, []);
  });

  test('**積み直す・切ると、前の会話の「直前の回」と、書き込みの差分は残らない**（別の会話の物を、次の回に使わない）', () => {
    // 直前の回は、利用者の一言が指摘かどうかを判じる材料。会話を替えても残っていると、別の会話の回への指摘として判じる（B-129）
    const turn = { instruction: 'issue を 1 件読んで', tools: ['github__get_issue'], changed: [], checked: 'notRun' };
    const cut = new Conversation();
    cut.lastTurn = { ...turn };
    cut.diffs.set('a.txt', { diff: '', created: false });
    cut.reset();
    assert.equal(cut.lastTurn, undefined, '切った会話に、前の会話の直前の回が残っている');
    const switched = new Conversation();
    switched.lastTurn = { ...turn };
    switched.diffs.set('a.txt', { diff: '', created: false });
    switched.restore([{ role: 'user', content: '別の会話' }]);
    assert.equal(switched.lastTurn, undefined, '積み直した会話に、前の会話の直前の回が残っている');
    assert.deepEqual([cut.diffs.size, switched.diffs.size], [0, 0], '前の会話の書き込みの差分が残っている');
  });

  test('走っているかは、止める手を持っているかで決まる', () => {
    const c = new Conversation();
    assert.equal(c.busy, false);
    c.running = new AbortController();
    assert.equal(c.busy, true);
  });
});
