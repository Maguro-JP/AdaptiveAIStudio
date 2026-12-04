/**
 * スマホから出した頼みの記録（src/ui/requests.ts、docs/PHONE.md の「頼み」）。
 * 画面へ流す出来事を渡して、状態（待ち・作業中・終わった・止まった）と答えと変えたファイルが進むことを見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { Requests, KEPT_REQUESTS, summaryOf, isRequestId } from '../src/ui/requests.ts';

const busy = (conversationId: string, on: boolean) => ({ type: 'busy', busy: on, conversationId });
const ev = (conversationId: string, event: Record<string, unknown>) => ({ type: 'session', conversationId, event });
const settled = (conversationId: string, reason: string, more: Record<string, unknown> = {}) =>
  ev(conversationId, { type: 'settled', reason, verified: false, checked: 'none', ...more });

describe('頼みの記録', () => {
  test('待ち → 作業中 → 終わった。答えは最後に書いた分、変えたファイルは名前ごとに一つ', () => {
    let changed = 0;
    const r = new Requests({ onChange: () => { changed += 1; } });
    const a = r.add('fizzbuzz.js を作って', 'c1');
    assert.ok(isRequestId(a.id));
    assert.equal(a.state, 'waiting');
    r.observe(busy('c1', true));
    assert.equal(r.get(a.id)?.state, 'working');
    assert.ok(r.get(a.id)?.startedAt);
    r.observe(ev('c1', { type: 'text', delta: '\n作ります。' }));
    r.observe(ev('c1', { type: 'toolStart', name: 'write_file', summary: 'fizzbuzz.js を書く' }));
    r.observe(ev('c1', { type: 'diff', path: 'fizzbuzz.js', added: 5, removed: 0, created: true }));
    r.observe(ev('c1', { type: 'toolStart', name: 'edit_file' }));
    r.observe(ev('c1', { type: 'diff', path: 'fizzbuzz.js', added: 2, removed: 1, created: false }));
    r.observe(ev('c1', { type: 'text', delta: '\n\n作り' }));
    r.observe(ev('c1', { type: 'text', delta: 'ました。' }));
    r.observe(settled('c1', 'completed', { verified: true, checked: 'passed' }));
    assert.equal(r.get(a.id)?.state, 'working', '終わりの合図（busy: false）までは作業中');
    r.observe(busy('c1', false));
    const got = r.get(a.id)!;
    assert.equal(got.state, 'done');
    assert.equal(got.answer, '作りました。');
    assert.deepEqual(got.steps, ['write_file fizzbuzz.js を書く', 'edit_file']);
    assert.deepEqual(got.files, [{ path: 'fizzbuzz.js', added: 7, removed: 1, created: true }]);
    assert.equal(got.verified, true);
    assert.ok(got.endedAt);
    assert.ok(changed >= 4, `変わったことを知らせる（${changed} 回）`);
  });

  test('確かめを回していない頼みは、通ったとも落ちたとも言わない', () => {
    const r = new Requests();
    const a = r.add('1 + 1 は?', 'c1');
    r.observe(busy('c1', true));
    r.observe(ev('c1', { type: 'text', delta: '2 です' }));
    r.observe(settled('c1', 'completed'));
    r.observe(busy('c1', false));
    assert.equal(r.get(a.id)?.state, 'done');
    assert.equal('verified' in r.get(a.id)!, false);
  });

  test('ほかの会話の出来事では動かない', () => {
    const r = new Requests();
    const a = r.add('A', 'c1');
    r.observe(busy('c2', true));
    r.observe(ev('c2', { type: 'text', delta: 'よその答え' }));
    r.observe(busy('c2', false));
    r.observe({ type: 'busy', busy: true });
    assert.equal(r.get(a.id)?.state, 'waiting');
    assert.equal(r.get(a.id)?.answer, '');
  });

  test('同じ会話の二つの頼みは、古い方から進む', () => {
    const r = new Requests();
    const a = r.add('一つ目', 'c1');
    const b = r.add('二つ目', 'c1');
    r.observe(busy('c1', true));
    assert.deepEqual([r.get(a.id)?.state, r.get(b.id)?.state], ['working', 'waiting']);
    r.observe(settled('c1', 'completed'));
    r.observe(busy('c1', false));
    r.observe(busy('c1', true));
    assert.deepEqual([r.get(a.id)?.state, r.get(b.id)?.state], ['done', 'working']);
    assert.deepEqual(r.list().map((e) => e.id), [b.id, a.id], '一覧は新しい方から');
    assert.equal(r.openCount, 1);
  });

  test('止まり方: 止めるを押した・PC の画面で止めた・うまくいかなかった・終わりの合図が無い', () => {
    const r = new Requests();
    const mine = r.add('止める頼み', 'c1');
    r.observe(busy('c1', true));
    r.askStop(mine.id, { dequeued: false });
    assert.equal(r.get(mine.id)?.state, 'working', '止まったかは本体の終わり方で決める');
    r.observe(settled('c1', 'aborted'));
    r.observe(busy('c1', false));
    assert.deepEqual([r.get(mine.id)?.state, r.get(mine.id)?.cause], ['stopped', 'user']);

    const pc = r.add('PC で止めた頼み', 'c2');
    r.observe(busy('c2', true));
    r.observe(settled('c2', 'aborted'));
    r.observe(busy('c2', false));
    assert.deepEqual([r.get(pc.id)?.state, r.get(pc.id)?.cause], ['stopped', 'cancelled']);

    const bad = r.add('落ちた頼み', 'c3');
    r.observe(busy('c3', true));
    r.observe(settled('c3', 'maxTurns', { detail: '40ターンに到達しました。' }));
    r.observe(busy('c3', false));
    assert.deepEqual([r.get(bad.id)?.state, r.get(bad.id)?.cause], ['stopped', 'failed']);
    assert.match(r.get(bad.id)?.why ?? '', /手数の上限.*40ターン/);

    const none = r.add('合図の無い頼み', 'c4');
    r.observe(busy('c4', true));
    r.observe(ev('c4', { type: 'log', level: 'error', text: 'モデルに届きません' }));
    r.observe(busy('c4', false));
    assert.equal(r.get(none.id)?.state, 'stopped');
    assert.match(r.get(none.id)?.why ?? '', /始められず.*モデルに届きません/);
  });

  test('止めるを押しても、止まる前に終わっていたら「終わった」と言う', () => {
    const r = new Requests();
    const a = r.add('間に合った頼み', 'c1');
    r.observe(busy('c1', true));
    r.askStop(a.id, { dequeued: false });
    r.observe(settled('c1', 'completed'));
    r.observe(busy('c1', false));
    assert.equal(r.get(a.id)?.state, 'done');
  });

  test('待ちの頼みを止める: 順番待ちから外せたらその場で止まった。外せなければ、走り出した所で止める会話を返す', () => {
    const r = new Requests();
    const a = r.add('順番待ちの頼み', 'c1');
    r.askStop(a.id, { dequeued: true });
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.cause], ['stopped', 'user']);
    assert.equal(r.observe(busy('c1', true)), undefined, '止まった頼みは走り出さない');

    const b = r.add('読み込みを待っている頼み', 'c2');
    r.askStop(b.id, { dequeued: false });
    assert.equal(r.get(b.id)?.state, 'waiting');
    assert.equal(r.stopAsked(b.id), true);
    assert.equal(r.observe(busy('c2', true)), 'c2');
    r.observe(settled('c2', 'aborted'));
    r.observe(busy('c2', false));
    assert.deepEqual([r.get(b.id)?.state, r.get(b.id)?.cause], ['stopped', 'user']);
  });

  test('走り出す前に外れた頼み（まとめて取り消し・始められなかった）は、止まったになる', () => {
    const r = new Requests();
    const a = r.add('一つ目', 'c1');
    const b = r.add('二つ目', 'c1');
    r.dropWaiting('c1', '二つ目', 'cancelled', 'PC の画面で止められました');
    assert.deepEqual([r.get(a.id)?.state, r.get(b.id)?.state, r.get(b.id)?.cause], ['waiting', 'stopped', 'cancelled']);
    r.fail(a.id, '始められませんでした（記録を読めない）');
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.cause], ['stopped', 'failed']);
    r.fail(a.id, '二度目は効かない');
    assert.match(r.get(a.id)?.why ?? '', /記録を読めない/);
  });

  test('置いた記録から読み直せる。途中だった頼みは「止まった」になり、壊れていれば空から始める', async () => {
    const dir = await tempDir('aas-requests-');
    const file = join(dir, 'requests.json');
    const r = new Requests({ file });
    const done = r.add('終わる頼み', 'c1');
    r.observe(busy('c1', true));
    r.observe(ev('c1', { type: 'text', delta: 'できました' }));
    r.observe(settled('c1', 'completed'));
    r.observe(busy('c1', false));
    const working = r.add('途中の頼み', 'c2');
    r.observe(busy('c2', true));
    const waiting = r.add('待ちの頼み', 'c3');
    await r.flush();

    const again = await Requests.load(file);
    assert.deepEqual(again.list().map((e) => e.id), [waiting.id, working.id, done.id]);
    assert.equal(again.get(done.id)?.answer, 'できました');
    for (const id of [working.id, waiting.id]) {
      assert.deepEqual([again.get(id)?.state, again.get(id)?.cause], ['stopped', 'restart'], id);
      assert.match(again.get(id)?.why ?? '', /PC の本体が止まった/);
    }
    assert.equal(again.openCount, 0);
    // 止まったにしたことが、ファイルにも書いてある
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { requests: { state: string }[] };
    assert.deepEqual(onDisk.requests.map((e) => e.state), ['done', 'stopped', 'stopped']);

    await writeFile(file, '{ こわれている');
    assert.deepEqual((await Requests.load(file)).list(), []);
    await writeFile(file, JSON.stringify({ requests: [{ id: '../x', state: 'done' }, null, 3] }));
    assert.deepEqual((await Requests.load(file)).list(), []);
  });

  test('本体を止めるとき、途中の頼みは「人が止めた」ではなく「本体が止まった」で残る', async () => {
    const dir = await tempDir('aas-requests-');
    const r = new Requests({ file: join(dir, 'requests.json') });
    const a = r.add('途中の頼み', 'c1');
    r.observe(busy('c1', true));
    await r.shutdown();
    // 止めたあとに届く終わりの合図では変わらない
    r.observe(settled('c1', 'aborted'));
    r.observe(busy('c1', false));
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.cause], ['stopped', 'restart']);
  });

  test('本体がやり残しの続きを自分から再開したら作業中に戻す。人が止めたものは戻さない', () => {
    const r = new Requests();
    const a = r.add('落ちた頼み', 'c1');
    r.observe(busy('c1', true));
    r.observe(settled('c1', 'failed'));
    r.observe(busy('c1', false));
    r.resumed(a.id, 'c1');
    r.observe(busy('c1', true));
    assert.equal(r.get(a.id)?.state, 'working');
    assert.equal('why' in r.get(a.id)!, false);
    r.observe(settled('c1', 'completed'));
    r.observe(busy('c1', false));
    assert.equal(r.get(a.id)?.state, 'done');

    const b = r.add('止めた頼み', 'c2');
    r.askStop(b.id, { dequeued: true });
    r.resumed(b.id, 'c2');
    assert.equal(r.get(b.id)?.state, 'stopped');
  });

  test('記録する数には上限があり、古い終わった頼みから落とす。途中のものは落とさない', () => {
    const r = new Requests();
    const open = r.add('ずっと待っている頼み', 'keep');
    for (let i = 0; i < KEPT_REQUESTS + 5; i += 1) {
      r.add(`頼み ${i}`, `c${i}`);
      r.observe(busy(`c${i}`, true));
      r.observe(settled(`c${i}`, 'completed'));
      r.observe(busy(`c${i}`, false));
    }
    assert.equal(r.list().length, KEPT_REQUESTS);
    assert.equal(r.get(open.id)?.state, 'waiting');
    assert.equal(r.list().some((e) => e.text === '頼み 0'), false);
  });

  test('止めるを押して、まだ止まっていない頼みは一覧で「止めている」と分かる。止まったら消える', () => {
    const r = new Requests();
    const a = r.add('読み込みを待っている頼み', 'c1');
    const b = r.add('ほかの頼み', 'c2');
    assert.deepEqual(r.summaries().map((s) => 'stopping' in s), [false, false]);
    r.askStop(a.id, { dequeued: false });
    const byId = () => new Map(r.summaries().map((s) => [s.id, s]));
    assert.equal(byId().get(a.id)?.stopping, true);
    assert.equal('stopping' in byId().get(b.id)!, false, 'ほかの頼みには付かない');
    r.observe(busy('c1', true));
    assert.equal(byId().get(a.id)?.stopping, true, '走り出しても、止まるまでは付いたまま');
    r.observe(settled('c1', 'aborted'));
    r.observe(busy('c1', false));
    assert.equal(byId().get(a.id)?.state, 'stopped');
    assert.equal('stopping' in byId().get(a.id)!, false);
    assert.equal('answer' in byId().get(a.id)!, false, '一覧の形（答えの頭だけ）のまま');
  });

  test('本体が続ける頼み（その頼みから出たやり残しが在り、会話の最後の頼み）には resumes が付く。人が止めた・進んでいる・会話の最後でない頼みには付かない', () => {
    const r = new Requests();
    const ended = (c: string, reason: string, more: Record<string, unknown> = {}) => {
      r.observe(busy(c, true));
      r.observe(settled(c, reason, more));
      r.observe(busy(c, false));
    };
    const failed = r.add('落ちた頼み', 'c1');
    ended('c1', 'maxTurns');
    const mine = r.add('スマホで止めた頼み', 'c2');
    r.askStop(mine.id, { dequeued: true });
    const pc = r.add('PC の ■ で止めた頼み', 'c3');
    ended('c3', 'aborted');
    const unchecked = r.add('確かめが通らなかった頼み', 'c4');
    ended('c4', 'completed', { verified: false, checked: 'failed' });
    const going = r.add('進んでいる頼み', 'c5');
    r.observe(busy('c5', true));
    const older = r.add('同じ会話の前の頼み', 'c6');
    ended('c6', 'failed');
    const newer = r.add('同じ会話の後の頼み', 'c6');
    ended('c6', 'failed');
    // やり残しに在る頼みの名前（呼び手が、やり残しの requestId から渡す）
    const all = new Set([failed, mine, pc, unchecked, going, older, newer].map((e) => e.id));
    const by = new Map(r.summaries(all).map((s) => [s.id, s.resumes === true]));
    assert.deepEqual(
      [failed, mine, pc, unchecked, going, older, newer].map((e) => by.get(e.id)),
      [true, false, false, true, false, false, true],
    );
    assert.equal(r.resumes(failed.id, all), true);
    // やり残しに無い頼みには付かない（呼び手が、続ける予定の頼みだけを渡す）
    assert.equal(r.summaries(new Set()).some((s) => 'resumes' in s), false);
    // 会話の名前を渡しても付かない（やり残しが頼みから出たものかを、会話ではなく頼みの名前で見る）
    assert.equal(r.summaries(new Set(['c1', 'c4', 'c6'])).some((s) => 'resumes' in s), false);
    assert.equal(r.summaries().some((s) => 'resumes' in s), false);
  });

  test('作業中の頼みがある会話を見分ける（人が止めた頼みを、呼び手がやり残しにしないため）', () => {
    const r = new Requests();
    r.add('頼み', 'c1');
    assert.equal(r.runningIn('c1'), false, '待ちの間は作業中ではない');
    r.observe(busy('c1', true));
    assert.equal(r.runningIn('c1'), true);
    assert.equal(r.runningIn('c2'), false);
    r.observe(settled('c1', 'aborted'));
    assert.equal(r.runningIn('c1'), true, '終わりの合図（busy: false）までは作業中');
    r.observe(busy('c1', false));
    assert.equal(r.runningIn('c1'), false);
  });

  test('確かめが通らずに終わった頼みも、本体が続きを始めたら作業中に戻り、終わり方は新しい回で決まる', () => {
    const r = new Requests();
    const a = r.add('確かめが通らなかった頼み', 'c1');
    r.observe(busy('c1', true));
    r.observe(ev('c1', { type: 'text', delta: '一回目の答え' }));
    r.observe(settled('c1', 'completed', { verified: false, checked: 'failed' }));
    r.observe(busy('c1', false));
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.verified], ['done', false]);
    r.resumed(a.id, 'c1');
    assert.equal(r.get(a.id)?.state, 'waiting');
    assert.equal('verified' in r.get(a.id)!, false, '前の回の確かめの結果を残さない');
    assert.equal('endedAt' in r.get(a.id)!, false);
    r.observe(busy('c1', true));
    r.observe(ev('c1', { type: 'text', delta: '直しました' }));
    r.observe(settled('c1', 'completed', { verified: true, checked: 'passed' }));
    r.observe(busy('c1', false));
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.verified, r.get(a.id)?.answer], ['done', true, '直しました']);
  });

  test('続ける予定の頼みの「止める」: 止まっていた頼みは人が止めたになり、もう続きで作業中に戻らない。終わっていた頼みは終わったのまま', () => {
    const r = new Requests();
    const a = r.add('落ちた頼み', 'c1');
    r.observe(busy('c1', true));
    r.observe(settled('c1', 'noProgress'));
    r.observe(busy('c1', false));
    r.stopResuming(a.id);
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.cause], ['stopped', 'user']);
    assert.match(r.get(a.id)?.why ?? '', /止める.*続きを始めません/);
    assert.equal(r.resumes(a.id, new Set([a.id])), false);
    r.resumed(a.id, 'c1');
    assert.equal(r.get(a.id)?.state, 'stopped', '人が止めたものは戻さない');

    const b = r.add('確かめが通らなかった頼み', 'c2');
    r.observe(busy('c2', true));
    r.observe(settled('c2', 'completed', { verified: false, checked: 'failed' }));
    r.observe(busy('c2', false));
    r.stopResuming(b.id);
    assert.deepEqual([r.get(b.id)?.state, r.get(b.id)?.verified], ['done', false]);
  });

  test('続きで作業中に戻すのは、名指しした頼みが、続きの走る会話の最後の頼みのときだけ（別の会話・後に頼みがある・終わった頼みの名前違い）', () => {
    const r = new Requests();
    const ended = (c: string, reason: string) => {
      r.observe(busy(c, true));
      r.observe(settled(c, reason));
      r.observe(busy(c, false));
    };
    const a = r.add('落ちた頼み', 'c1');
    ended('c1', 'failed');
    // 別の会話で走る続き（段に割った続きは、いま載っている会話で走る）では戻さない
    r.resumed(a.id, 'c9');
    assert.equal(r.get(a.id)?.state, 'stopped');
    // 同じ会話に後の頼みがあれば、前の頼みは戻さない
    const older = r.add('同じ会話の前の頼み', 'c2');
    ended('c2', 'failed');
    r.add('同じ会話の後の頼み', 'c2');
    ended('c2', 'completed');
    r.resumed(older.id, 'c2');
    assert.equal(r.get(older.id)?.state, 'stopped');
    // 名前の無い頼みでは何も起きない
    r.resumed('rzzzzzzzz', 'c1');
    assert.equal(r.get(a.id)?.state, 'stopped');
    r.resumed(a.id, 'c1');
    assert.equal(r.get(a.id)?.state, 'waiting');
  });

  test('やり残しを書く回が受け持っていた頼みを引ける: 作業中の頼み、本体を止めたときに作業中だった頼み。頼みの回でなければ無い', async () => {
    const r = new Requests();
    const done = r.add('終わった頼み', 'c1');
    r.observe(busy('c1', true));
    assert.equal(r.ownerOf('c1'), done.id, '終わりの合図（busy: false）までは、その頼みの回');
    r.observe(settled('c1', 'completed'));
    r.observe(busy('c1', false));
    // 終わった頼みの会話を PC の画面で続けた回は、頼みの回ではない
    assert.equal(r.ownerOf('c1'), undefined);
    assert.equal(r.ownerOf('c0'), undefined);
    const half = r.add('途中の頼み', 'c2');
    r.observe(busy('c2', true));
    const queued = r.add('待っている頼み', 'c3');
    await r.shutdown();
    // 止めた時点で「止まった」にしてあるが、その回の終わりがどの頼みの回だったかは引ける。走っていなかった待ちの頼みは引けない
    assert.equal(r.ownerOf('c2'), half.id);
    assert.equal(r.ownerOf('c3'), undefined);
    assert.equal(r.get(queued.id)?.cause, 'restart');
  });

  test('PC の画面の ■: 受け取ったがまだ走り出していない頼みは、走り出した所で止める会話を返し、「PC の画面で止められました」になる', () => {
    const r = new Requests();
    const a = r.add('支度の間に ■ を押された頼み', 'c1');
    const b = r.add('■ の時点で待っていたほかの頼み', 'c2');
    r.cancelOpen();
    const c = r.add('■ のあとに出した頼み', 'c3');
    assert.equal(r.summaries().find((s) => s.id === a.id)?.stopping, true, '止まるまでは「止めています」');
    assert.equal(r.observe(busy('c1', true)), 'c1', '走り出した所で、止める会話を返す');
    r.observe(settled('c1', 'aborted'));
    r.observe(busy('c1', false));
    assert.deepEqual([r.get(a.id)?.state, r.get(a.id)?.cause, r.get(a.id)?.why], ['stopped', 'cancelled', 'PC の画面で止められました']);
    assert.equal(r.observe(busy('c2', true)), 'c2', '■ の時点で待っていた頼みは全部止める');
    assert.equal(r.get(b.id)?.state, 'working', '止まったかは本体の終わり方で決める');
    // ■ の後に出した頼みは止めない
    assert.equal(r.observe(busy('c3', true)), undefined);
    assert.equal('stopping' in r.summaries().find((s) => s.id === c.id)!, false);
  });

  test('一覧に出す形は答えの頭だけ。やり直しの元は、在る頼みの名前だけを受ける', () => {
    const r = new Requests();
    const a = r.add('長い答えの頼み', 'c1');
    r.observe(busy('c1', true));
    r.observe(ev('c1', { type: 'toolStart', name: 'run_command', summary: 'node fizzbuzz.js' }));
    r.observe(ev('c1', { type: 'text', delta: 'あ'.repeat(1000) }));
    const s = summaryOf(r.get(a.id)!);
    assert.equal(s.answerHead.length, 240);
    assert.equal(s.lastStep, 'run_command node fizzbuzz.js');
    assert.equal('answer' in s, false);
    assert.equal(r.add('やり直し', 'c2', a.id).retryOf, a.id);
    assert.equal('retryOf' in r.add('元が無い', 'c3', 'rzzzzzzzz'), false);
  });
});
