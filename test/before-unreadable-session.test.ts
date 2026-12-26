/**
 * 作業の前にテストを読めなかった回を、送り口と段取りが「検証を通りました」と言わない。
 *
 * 比べる相手が無いので、減っていないとは言えない。前は、読めなかったテストを見ずに合格にし、
 * 記録そのものが取れなかった回は、送り口が確かめを黙って飛ばし、段取りが比べずに合格にしていた。
 *
 * 読めなさは fs/promises の関数を、担当が note.txt を書くまでのあいだ、その道だけ失敗させて作る（権限に頼らない）。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tempDir } from './tmp.ts';
import { startFakeServer, type FakeServer } from './fake-server.ts';

process.env.AAS_STATE_DIR = await tempDir('aas-before-unread-state-');
const { Session } = await import('../src/core/session.ts');

const fsp = createRequire(import.meta.url)('node:fs/promises') as Record<string, unknown>;

let fake: FakeServer;
before(async () => {
  fake = await startFakeServer({ kind: 'toolcall', name: 'write_file', args: { path: 'note.txt', content: 'x' }, then: '書きました。' });
});
after(async () => { await fake.close(); });

type Broken = 'none' | 'file' | 'record';

/** note.txt が書かれるまで、テストのファイルを読めなく（`file`）、または数える所ごと失敗させる（`record`）。 */
async function during<T>(root: string, broken: Broken, fn: () => Promise<T>): Promise<T> {
  if (broken === 'none') return fn();
  const name = broken === 'file' ? 'readFile' : 'readdir';
  const at = broken === 'file' ? join(root, 'test', 'a.test.ts') : join(root, 'test');
  const real = fsp[name] as (...a: unknown[]) => Promise<unknown>;
  let hit = 0;
  fsp[name] = (p: unknown, ...rest: unknown[]) => {
    if (p !== at || existsSync(join(root, 'note.txt'))) return real(p, ...rest);
    hit += 1;
    // 一覧の代わりに読めない物を返すと、フォルダを歩く所の外側まで失敗が届く
    return broken === 'file' ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' })) : Promise.resolve([null]);
  };
  syncBuiltinESMExports();
  try {
    const out = await fn();
    assert.ok(hit > 0, '前提: 作業の前に読めない場面が作れていない');
    return out;
  } finally {
    fsp[name] = real;
    syncBuiltinESMExports();
  }
}

async function open() {
  const root = await tempDir('aas-before-unread-');
  await mkdir(join(root, 'test'));
  await writeFile(join(root, 'test', 'a.test.ts'), "test('one', () => {});\n");
  const session = await Session.create({
    providers: [{ id: 'local', kind: 'openai-compatible', baseUrl: fake.baseUrl, locality: 'local', models: ['m'] }],
    candidates: ['local:m'], runtime: { kind: 'none' },
    agent: { root, approval: 'auto', maxTurns: 3, verify: { command: 'node -e "process.exit(0)"' } },
    harness: { rollbackOnGiveUp: true },
    initiative: { enabled: false },
  } as never, { approve: () => Promise.resolve(true) });
  return { root, session };
}

async function sent(broken: Broken): Promise<{ checked?: string; detail: string; kept: boolean }> {
  const { root, session } = await open();
  try {
    return await during(root, broken, async () => {
      let checked: string | undefined;
      let detail = '';
      for await (const ev of session.send('note.txt を作って')) {
        if (ev.type === 'settled') checked = ev.checked;
        if (ev.type === 'verify' && ev.event.type === 'giveUp') detail = ev.event.detail;
      }
      return { checked, detail, kept: existsSync(join(root, 'note.txt')) };
    });
  } finally { await session.close(); }
}

async function planned(broken: Broken): Promise<{ verified?: string; kept: boolean }> {
  const { root, session } = await open();
  try {
    return await during(root, broken, async () => {
      let verified: string | undefined;
      for await (const ev of session.plan('note.txt を作って')) if (ev.type === 'accepted') verified = ev.report.verified;
      return { verified, kept: existsSync(join(root, 'note.txt')) };
    });
  } finally { await session.close(); }
}

describe('作業の前にテストを読めなかった回', { timeout: 60_000 }, () => {
  test('送り口: 前も後も読めれば、今までどおり通る（対）', async () => {
    assert.equal((await sent('none')).checked, 'passed');
  });
  for (const broken of ['file', 'record'] as const) {
    test(`送り口: 通ったと言わず、訳を出し、書いた物は残す（${broken}）`, async () => {
      const got = await sent(broken);
      assert.equal(got.checked, 'unsure');
      assert.match(got.detail, /作業の前にテストを読めませんでした/);
      assert.equal(got.kept, true, '読めなかっただけなのに巻き戻した');
    });
  }
  test('段取り: 前も後も読めれば、今までどおり通る（対）', async () => {
    assert.equal((await planned('none')).verified, 'passed');
  });
  for (const broken of ['file', 'record'] as const) {
    test(`段取り: 通ったと言わず、書いた物は残す（${broken}）`, async () => {
      assert.deepEqual(await planned(broken), { verified: 'unsure', kept: true });
    });
  }
});
