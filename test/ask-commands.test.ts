/**
 * 頼みに書いてある確かめの命令を、本体が自分で回して、落ちたら直させる。
 *
 * package.json の無い作業場では確かめの命令が決まらず、「node stack.test.js が通るように」と頼まれても 1 回も確かめていなかった。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { startFakeServer } from './fake-server.ts';
import { askedCommand } from '../src/agent/ask-commands.ts';
import { Session } from '../src/core/session.ts';
import { DEFAULT_CONFIG, type AasConfig } from '../src/config.ts';

const all = (): boolean => true;

async function workspace(): Promise<string> {
  const root = await tempDir('aas-ask-');
  await mkdir(join(root, 'test'));
  for (const name of ['stack.test.js', 'sum.js', 'a.mjs', 'b.cjs', 'test/deep.test.js']) await writeFile(join(root, name), '');
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { unit: 'node --test' } }));
  return root;
}

describe('頼みから確かめの命令を拾う', () => {
  test('決めた形を拾う', async () => {
    const root = await workspace();
    const cases: Array<[string, string]> = [
      ['node stack.test.js が通るように、stack.js を書き足してください', 'node stack.test.js'],
      ['stack.js を直して、`node stack.test.js` を通して。', 'node stack.test.js'],
      ['「node test/deep.test.js」がパスするようにして', 'node test/deep.test.js'],
      ['node test\\deep.test.js が通るように', 'node test/deep.test.js'],
      ['node a.mjs が通るように', 'node a.mjs'],
      ['node b.cjs が通るように', 'node b.cjs'],
      ['次が通るように直して: node stack.test.js', 'node stack.test.js'],
      ['Write stack.js. Make sure node stack.test.js passes.', 'node stack.test.js'],
      ['node --test が通るように', 'node --test'],
      ['npm test が通るように', 'npm test'],
      ['npm run unit が通るように', 'npm run unit'],
      ['pytest が green になるように', 'pytest'],
      ['python -m pytest を通して', 'python -m pytest'],
      ['cargo test が通るように', 'cargo test'],
      ['go test ./... が通るように', 'go test ./...'],
      // 例に挙げた命令ではなく、通ることを求めた命令を取る
      ['node sum.js のように動く物を書き、node stack.test.js が通るように', 'node stack.test.js'],
    ];
    for (const [said, want] of cases) assert.equal(await askedCommand(said, root, all), want, said);
  });

  test('ほかの並びは拾わない', async () => {
    const root = await workspace();
    const outside = await tempDir('aas-ask-out-');
    await writeFile(join(outside, 'x.js'), '');
    // 権限の無い Windows ではリンクを作れない。そのときは、無いファイルとして拾わない
    await symlink(join(outside, 'x.js'), join(root, 'link.js')).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EPERM') throw e;
    });
    const cases = [
      'node stack.test.js; rm -rf x が通るように',
      'node stack.test.js && node sum.js が通るように',
      'node stack.test.js | cat が通るように',
      'node stack.test.js > out が通るように',
      'node $HOME/stack.test.js が通るように',
      'node `echo stack.test.js` が通るように',
      '`node stack.test.js; ls` が通るように',
      'node stack.test.js\nが通るように',
      'node ../x.js が通るように',
      'node test/../stack.test.js が通るように',
      `node ${join(outside, 'x.js')} が通るように`,
      'node link.js が通るように',
      'node none.test.js が通るように',
      'node test が通るように',
      'npm run none が通るように',
      'npm run toString が通るように',
      // 引数つき、別の命令の一部
      'node stack.test.js --only が通るように',
      'uv run pytest が通るように',
      // 通ることを求めていない
      'node sum.js 1 2 3.5 のように、引数を足し算する物を書いて',
      'node sum.js のように動いて、試験も通るようにして',
      'node stack.test.js は何をしていますか',
      'node stack.test.js を読んで。あとで通るようにする',
      'pass the list to node sum.js',
      'node pass.js を書いて',
    ];
    for (const said of cases) assert.equal(await askedCommand(said, root, all), undefined, said);
  });

  test('この機械で打てない命令は拾わない', async () => {
    const root = await workspace();
    assert.equal(await askedCommand('pytest が通るように', root, () => false), undefined);
  });

  test('長い並びで固まらない', { timeout: 20_000 }, async () => {
    const root = await workspace();
    const long = [
      '1'.repeat(100_000), ' '.repeat(50_000), `node ${'a'.repeat(100_000)}`, 'node '.repeat(20_000), '`'.repeat(50_001),
      '通るよう'.repeat(20_000), 'node stack.test.js '.repeat(5_000), 'node x.js が'.repeat(10_000), '.'.repeat(100_000),
    ];
    for (const s of long) assert.equal(await askedCommand(`${s}\nnode sum.js が通るように`, root, all), 'node sum.js', s.slice(0, 20));
    for (const s of long) await askedCommand(`${s} が通るように`, root, all);
  });
});

const BAD = 'module.exports = () => 1;\n';
const GOOD = 'module.exports = () => 2;\n';

function config(root: string, baseUrl: string): AasConfig {
  return {
    ...DEFAULT_CONFIG,
    providers: [{ id: 'local', kind: 'openai-compatible', baseUrl, locality: 'local', models: ['m'] }],
    candidates: ['local:m'],
    agent: { root, approval: 'auto' },
  } as AasConfig;
}

/** 1 回目に間違った stack.js を書き、確かめが落ちたあとに読んで書き直すモデル。起きた確かめの出来事を返す。 */
async function ask(said: string, opts: { fromUser?: boolean } = {}): Promise<{ root: string; verify: string[]; types: string[]; checked: unknown }> {
  const root = await tempDir('aas-ask-session-');
  await writeFile(join(root, 'stack.test.js'), "require('node:assert').equal(require('./stack.js')(), 2);\n");
  const first = { name: 'write_file', args: { path: 'stack.js', content: BAD } };
  const fake = await startFakeServer({ kind: 'steps', calls: [first], then: '書きました。' });
  const session = await Session.create(config(root, fake.baseUrl), { approve: () => Promise.resolve(true) });
  const verify: string[] = [];
  const types: string[] = [];
  let checked: unknown;
  try {
    for await (const ev of session.send(said, opts)) {
      types.push(ev.type);
      if (ev.type === 'settled') checked = ev.checked;
      if (ev.type !== 'verify') continue;
      verify.push(ev.event.type === 'running' ? `running ${ev.event.command}` : ev.event.type);
      if (ev.event.type === 'failed') {
        fake.setBehavior({
          kind: 'steps', then: '直しました。',
          calls: [first, { name: 'read_file', args: { path: 'stack.js' } },
            { name: 'write_file', args: { path: 'stack.js', content: GOOD } }],
        });
      }
    }
  } finally {
    await session.close();
    await fake.close();
  }
  return { root, verify, types, checked };
}

describe('拾った命令で確かめる', () => {
  test('落ちたら差し戻し、直したら通る', { timeout: 60_000 }, async () => {
    const r = await ask('node stack.test.js が通るように、stack.js を書き足してください');
    assert.deepEqual(r.verify, [
      'running node stack.test.js', 'failed', 'fixing', 'running node stack.test.js', 'passed',
    ]);
    assert.equal(r.checked, 'passed');
    assert.ok(!r.types.includes('baseline'), '作業前を測っている');
    assert.equal(await readFile(join(r.root, 'stack.js'), 'utf8'), GOOD);
  });

  test('頼みに命令が無ければ、今までどおり確かめない', { timeout: 60_000 }, async () => {
    const r = await ask('stack.js を書き足してください');
    assert.deepEqual(r.verify, []);
    assert.equal(r.checked, 'notRun');
    assert.equal(await readFile(join(r.root, 'stack.js'), 'utf8'), BAD);
  });

  test('こちらが組み立てた文の回では、拾わない', { timeout: 60_000 }, async () => {
    const r = await ask('node stack.test.js が通るように、stack.js を書き足してください', { fromUser: false });
    assert.deepEqual(r.verify, []);
  });
});
