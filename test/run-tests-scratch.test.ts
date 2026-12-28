import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { promisify } from 'node:util';
import { onlyWithGit } from './git-here.ts';
import { tempDir } from './tmp.ts';
import { cleanAasEnv } from './env.ts';
import { installRoot } from '../src/core/home.ts';
import { needsStripFlag } from '../src/core/node-flags.ts';
// @ts-expect-error 型の無い .mjs
import { sweepStale, hideProgramData } from '../scripts/run-tests.mjs';

test('止めた回の一時フォルダは消し、動いている回と関係の無いものには触らない', async () => {
  const dir = await tempDir('aas-sweep-');
  for (const n of ['run-111', 'run-222', 'other']) await mkdir(join(dir, n));
  const removed = sweepStale(dir, (pid: number) => pid === 222);
  assert.deepEqual(removed, ['run-111']);
  assert.deepEqual((await readdir(dir)).sort(), ['other', 'run-222']);
});

test('試験は回ごとの一時フォルダの中で走る', () => {
  assert.match(tmpdir(), /aas-tests[\\/]run-\d+$/);
});

test('試験の家（HOME）は回ごとの場所で、使う人の家に書かない', () => {
  assert.match(homedir(), /aas-tests[\\/]run-\d+[\\/]home$/);
});

/*
 * 本物の ProgramData を、試験に見せない（帳簿の B-104）。
 *
 * 根に全角が混ざると、製品は、モデルだけを ProgramData の下の AdaptiveAIStudio/models へ逃がす（`src/core/home.ts` の `asciiModelsDir`）。
 * 利用者の名前が全角の機械では、一時の場所も全角なので、試験が作る仮の根がみな全角になる。走らせ役が ProgramData を本物のまま
 * 渡していた間は、試験の中の既定のモデルの保存先が、使っている人の本物の保存先になり、自己診断を回すと、試験が起こす片付けが、
 * そこの取りかけのモデルを消した。
 */
test('**試験からは、本物の ProgramData が見えない**（Windows は回ごとの場所、ほかは無い）', () => {
  const seen = Object.entries(process.env).filter(([key]) => key.toLowerCase() === 'programdata');
  if (process.platform !== 'win32') {
    assert.deepEqual(seen, [], '試験に ProgramData が渡っている');
    return;
  }
  assert.equal(seen.length, 1, JSON.stringify(seen));
  assert.match(seen[0]![1] ?? '', /aas-tests[\\/]run-\d+[\\/]ProgramData$/, '本物の ProgramData が、試験に渡っている');
});

test('走らせ役は、ProgramData を、綴りの大文字と小文字に関わらず外す。Windows では、回ごとの場所を立て直す', () => {
  const scratch = join('X:', 'tmp', 'aas-tests', 'run-1');
  for (const spelled of ['ProgramData', 'PROGRAMDATA', 'programdata']) {
    const win: NodeJS.ProcessEnv = { [spelled]: 'C:\\ProgramData', PATH: 'p' };
    hideProgramData(win, scratch, 'win32');
    assert.deepEqual(win, { PATH: 'p', ProgramData: join(scratch, 'ProgramData') }, spelled);
    const other: NodeJS.ProcessEnv = { [spelled]: '/srv/pd', PATH: 'p' };
    hideProgramData(other, scratch, 'linux');
    assert.deepEqual(other, { PATH: 'p' }, spelled);
  }
});

test('**利用者の名前が全角の機械でも、試験が起こす片付けは、本物の ProgramData の下の、取りかけのモデルを消さない**', async () => {
  const flags = needsStripFlag(process.versions.node) ? ['--experimental-strip-types'] : [];
  for (const platform of ['win32', 'linux'] as const) {
    const box = await tempDir('aas-pd-');
    // 本物の ProgramData に見立てた場所（半角）。使っている人の、取りかけのモデルと、モデルが在る
    const real = join(box, 'ProgramData');
    const models = join(real, 'AdaptiveAIStudio', 'models');
    await mkdir(models, { recursive: true });
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    for (const name of ['real-big.gguf.part', 'real-big.gguf.part.tag']) {
      await writeFile(join(models, name), 'x');
      await utimes(join(models, name), old, old);
    }
    await writeFile(join(models, 'real-model.gguf'), 'GGUF');
    // 回ごとの一時の場所は、全角が混ざる（利用者の名前が全角）。試験が作る仮の根も、その下
    const scratch = join(box, '全角の利用者', 'Temp', 'aas-tests', 'run-1');
    const home = join(scratch, 'aas-home');
    await mkdir(join(home, 'models'), { recursive: true });
    // 仮の根の下の、古い取りかけ。片付けが本当に走ったことを、これが消えることで見る
    await writeFile(join(home, 'models', 'own.gguf.part'), 'x');
    await utimes(join(home, 'models', 'own.gguf.part'), old, old);
    const config = join(box, 'aas.config.json');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc' } }));

    // 走らせ役に入ってくる env には、本物の ProgramData が立っている。走らせ役と同じ手で、試験に渡す env にする
    const env = cleanAasEnv({ AAS_HOME: home, AAS_CONFIG: config, NO_COLOR: '1' });
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'programdata') delete env[key];
    env.ProgramData = real;
    hideProgramData(env, scratch, platform);

    const out = await promisify(execFile)(process.execPath, [...flags, '--no-warnings', join(installRoot(), 'src', 'cli', 'clean.ts'), '--yes'], { env, timeout: 120_000 })
      .catch((e: { stdout?: string; stderr?: string }) => e);
    const said = `${out.stdout ?? ''}${out.stderr ?? ''}`;
    assert.deepEqual((await readdir(models)).sort(), ['real-big.gguf.part', 'real-big.gguf.part.tag', 'real-model.gguf'],
      `本物の ProgramData の下を、片付けが変えた（${platform}）:\n${said.slice(-800)}`);
    assert.deepEqual(await readdir(join(home, 'models')), [], `片付けが、仮の根の下の古い取りかけを消していない（${platform}）:\n${said.slice(-800)}`);
  }
});

/*
 * コミットに署名を付ける設定の機械でも、試験は通る（帳簿の B-105）。
 *
 * 走らせ役は、利用者の git の設定を試験に渡す。署名の設定（commit.gpgsign）もそのまま渡していた間は、署名のツールが
 * 動かない所（鍵のパスフレーズを聞けない、鍵が抜けている）で、一時のリポジトリに見本を積む試験が落ち、自己診断が NG と言った。
 * 走らせ役そのものを、署名を付けられない利用者の設定で起こして、見本を積む試験が通ることを見る。
 */
test('**署名を付ける設定（commit.gpgsign）の機械で、署名を付けられなくても、見本を積む試験は通る**', onlyWithGit, async () => {
  const signing = '[user]\n\tname = t\n\temail = t@example.invalid\n\tsigningkey = none\n'
    + '[commit]\n\tgpgsign = true\n[gpg]\n\tformat = openpgp\n\tprogram = aas-no-such-signer\n';
  // 設定ファイルの在る所は三通り。どれから読んでも、同じになる
  for (const from of ['home', 'xdg', 'env'] as const) {
    const box = await tempDir('aas-signing-');
    const env = cleanAasEnv({ HOME: box, USERPROFILE: box, NO_COLOR: '1' });
    // NODE_TEST_CONTEXT を継ぐと、子は中身を走らせずに終わる（test/installed-env.test.ts）
    for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'GIT_CONFIG_GLOBAL', 'XDG_CONFIG_HOME']) delete env[key];
    if (from === 'home') await writeFile(join(box, '.gitconfig'), signing);
    if (from === 'xdg') {
      env.XDG_CONFIG_HOME = join(box, 'xdg');
      await mkdir(join(box, 'xdg', 'git'), { recursive: true });
      await writeFile(join(box, 'xdg', 'git', 'config'), signing);
    }
    if (from === 'env') {
      env.GIT_CONFIG_GLOBAL = join(box, 'my-gitconfig');
      await writeFile(env.GIT_CONFIG_GLOBAL, signing);
    }
    const out = await promisify(execFile)(process.execPath, [join(installRoot(), 'scripts', 'run-tests.mjs'), 'elsewhere-edits'], { env, timeout: 120_000 })
      .catch((e: { stdout?: string; stderr?: string }) => e);
    const said = `${out.stdout ?? ''}${out.stderr ?? ''}`;
    assert.match(said, /^# pass [1-9]/m, `子が中身を通していない（${from}）:\n${said.slice(-1500)}`);
    assert.match(said, /^# fail 0$/m, `署名を付けられない機械で落ちる（${from}）:\n${said.slice(-1500)}`);
  }
});
