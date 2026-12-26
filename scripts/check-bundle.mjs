/*
 * 配る形のまま、全部のテストを回す。
 *
 * **ここまで、配る形で動かしたことが一度も無かった。**組んで、Releases に
 * 置いて、開いてもらっていた。手元では通るのに開くと動かない、が続いた元が
 * これ。手で組んで手で回したときは 17 件落ちた（そのときだけ）。
 *
 * 一つの命令にする。手順が長いと、忙しいときに飛ばす。
 *
 *   npm run check:bundle
 *
 * 組むのは**この機械むけ**（--node-here）。配る先は Windows なので、これで
 * Windows を確かめたことにはならない。確かめられるのは「配る形に組んだとき、
 * 中身が欠けていないか」まで。欠けは実際に起きている（Windows むけに組んだ
 * のに Windows の binary が入っていなかった）。
 */
import { spawn } from 'node:child_process';
import { rm, stat, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepable } from './sweepable.mjs';
import { startFakeGithub } from './fake-github.mjs';
import { awkwardName, placeOutside, plantProgramData, programDataChanges, withoutRepoEnv } from './bundle-tests.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/*
 * 組む先は、リポジトリの外の一時の場所に取る。配った先は git の clone の中ではない。
 * リポジトリの中（dist/）に組んでいた間は、試験が呼ぶ git に、囲んでいるリポジトリが答えて、
 * 配った先では落ちる試験が、ここでは通っていた（帳簿の B-099）。
 */
const place = placeOutside(root, 'aas-check-bundle');
if (!place.ok) {
  console.error(place.why);
  process.exit(1);
}
/*
 * その中の、扱いにくい名前のフォルダ（空白と全角。Windows は、空白だけ）の下に組む。既定の入れ先は `C:\\Program Files` で、
 * 同梱の Node にも、作業場にも、道に空白が入る。半角だけで空白の無い所に組んでいた間は、道を引用符なしで命令に入れる試験が、
 * 配った先でだけ落ちた（帳簿の B-103）。試験の一時の場所も、同じ形の道にする。
 */
const far = join(place.out, awkwardName());
const out = join(far, 'bundle');
const tmp = join(far, 'tmp');

/** 飛ばしたもの。終わりに必ず出す（黙って飛ばさない）。 */
const skipped = [];

/** 走らせて、終わりを待つ。落ちたら、そこで止める。 */
function run(cmd, args, opts = {}) {
  return new Promise((ok, ng) => {
    const p = spawn(cmd, args, { stdio: 'inherit', ...opts });
    p.on('error', ng);
    p.on('exit', (code) => (code === 0 ? ok() : ng(new Error(`${cmd} が ${code} で終わりました`))));
  });
}

console.log('== 配る形に組む');
await rm(out, { recursive: true, force: true });
await run(process.execPath, [join(root, 'scripts', 'bundle.mjs'), '--node-here', '--out', out]);

// 同梱した Node を使う。**入れた側の Node を使わない。**それでは、配った先で
// 同梱の Node が動くかどうかを確かめたことにならない。
const node = join(out, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
if (!(await stat(node).catch(() => undefined))) {
  console.error(`同梱の Node が見つかりません: ${node}`);
  process.exit(1);
}

console.log('\n== その中で、全部のテストを回す');
const app = join(out, 'app');
// git がフックへ渡す、リポジトリを名指す env は継がない（継ぐと、リポジトリの外でも、そのリポジトリが答える）
const testEnv = withoutRepoEnv(process.env);
await mkdir(tmp, { recursive: true });
testEnv.TMPDIR = tmp; testEnv.TMP = tmp; testEnv.TEMP = tmp;
/*
 * 使っている人の ProgramData に見立てた場所（半角の道。中に、取りかけのモデルに見立てたファイル）を立てて回す。
 * 試験が、ここを読み書きしたら、使っている人の機械では、本物のモデルの保存先を読み書きしている（帳簿の B-104）。
 */
const programData = join(place.out, 'ProgramData');
const kept = plantProgramData(programData);
for (const key of Object.keys(testEnv)) if (key.toLowerCase() === 'programdata') delete testEnv[key];
testEnv.ProgramData = programData;
await run(node, [join(app, 'scripts', 'run-tests.mjs')], { cwd: app, env: testEnv });
const touched = programDataChanges(programData, kept);
if (touched.length > 0) {
  console.error(`試験が、ProgramData に見立てた場所を読み書きしました（使っている人の機械では、本物のモデルの保存先です）:\n${touched.map((t) => `  ${t}`).join('\n')}`);
  process.exit(1);
}

/*
 * ここから、**組んだものを実際に起こして触る。**
 *
 * 試験が通ることと、開いて使えることは別。開いても何も出ない、を
 * 配ってから見つけてもらっていたので、ここで起こして押すところまでやる。
 */
/*
 * **モデルを置いてから起こす。**
 *
 * 置いていない状態だと、送ったときに断られる所までしか見えない。
 * それでは「配る形で1ターン通せた」と言えない。重みは乱数の小さなものを
 * ここで組む（`tiny-gguf.mjs`）。答えの中身は見ない。道が通っているかだけ。
 */
console.log('\n== モデルを置く（重みは乱数の小さなもの）');
const models = join(out, 'data', 'models');
await mkdir(models, { recursive: true });
await run(process.execPath, [join(root, 'scripts', 'tiny-gguf.mjs'), join(models, 'tiny.gguf')]);

console.log('\n== その中の画面を起こして、通す');
/*
 * **決まった口を取り合わない。**
 *
 * 既定の口（4174）で起こしていたので、前に起こしたものが残っていると
 * 「既に使われています」で終わり、ここは「画面が 1 で終わりました」としか
 * 言わなかった。**本体が言っていることを、そのまま出す。**
 * 口は空いているものを使う（AAS_UI_PORT=0）。
 */
/*
 * **吐き切るまで待たない。**
 *
 * 重みが乱数の模型は、終わりの合図を出さないので `maxTokens` まで吐き続ける。
 * 遅い機械（CI の Windows）では、それだけで何分もかかり、sweep の方が
 * 先に諦めた（`送って返る: Timeout 120000ms`）。見たいのは道が繋がっている
 * ことなので、**出す量の側を決める。**smoke も同じ理由で抑えている。
 */
const small = join(out, 'check-config.json');
await writeFile(small, JSON.stringify({ maxTokens: 32 }, null, 2));

// 画面で GitHub を繋ぐと、押した答えを返すために一度名乗りに行く。本物へ出ないよう、手元の偽の GitHub に向ける
// （通すトークンは、sweep が欄に入れる偽の値）
const fakeGithub = await startFakeGithub({ token: 'ghp_sweep_dummy' }); // code-check: ignore 偽の値（手元の偽の GitHub にだけ通る）
const ui = spawn(node, [join(app, 'scripts', 'run.mjs'), 'ui'], {
  cwd: app, stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, AAS_UI_PORT: '0', AAS_CONFIG: small, AAS_GITHUB_MCP_URL: fakeGithub.url },
});
let url = '';
try {
  let seen = '';
  url = await new Promise((ok, ng) => {
    const wait = setTimeout(() => ng(new Error('画面が出てきません')), 60_000);
    ui.stdout.on('data', (b) => {
      seen += String(b);
      const m = /(http:\/\/127\.0\.0\.1:\d+\/?)/.exec(seen);
      if (m) { clearTimeout(wait); ok(m[1]); }
    });
    ui.on('exit', (c) => {
      clearTimeout(wait);
      ng(new Error(`画面が ${c} で終わりました:\n${seen.trim() || '（何も言っていません）'}`));
    });
  });
  console.log(`  画面: ${url}`);

  console.log('\n== 起こした画面に、smoke を通す');
  await run(node, [join(app, 'scripts', 'smoke.mjs')], { cwd: app });

  console.log('\n== 起こした画面に、sweep を通す');
  // sweep は Chromium が要る。無い機械では回せないので、そのときはそう言う。
  // **黙って飛ばさない。**通ったのか、やらなかったのかが分からなくなる。
  // モデルは置いてある。`--no-model` を付けると、送りが断られるのを
  // 正しい振る舞いとして数えてしまい、**送る所を一度も押さないまま通る。**
  // 回せない機械では、**回せない理由を言って先へ進む。**ここで落ちると、
  // この先（止めて、止まったことまで見る）を一度も見ないまま終わる。
  const can = sweepable();
  if (!can.ok) {
    console.log(`  飛ばしました: ${can.why}`);
    skipped.push(`sweep: ${can.why}`);
  } else {
    await run(process.execPath, [join(root, 'scripts', 'sweep.mjs'), url], { cwd: root })
      .catch((e) => { throw new Error(`sweep が通りませんでした: ${e.message}`); });
  }
} finally {
  await fakeGithub.close();
  /*
   * 止めて、**止まったことまで見る。**
   *
   * kill() して終わりにしていたので、画面が止まらないと、この確かめ自体が
   * 終わらなかった（通ったと出したあと、いつまでも戻ってこない）。
   * 止まらないのは製品の不具合なので、それを落ちる形で出す。
   */
  const gone = await new Promise((ok) => {
    if (ui.exitCode !== null || ui.signalCode !== null) return ok(true);
    const wait = setTimeout(() => ok(false), 10_000);
    ui.once('exit', () => { clearTimeout(wait); ok(true); });
    ui.kill();
  });
  if (!gone) {
    ui.kill('SIGKILL');
    console.error('\n画面が止めても 10 秒で終わりませんでした（止まらないのは不具合です）');
    process.exitCode = 1;
  }
  // 入口だけが死んで本体が残る形を見る。止めたあとも口が答えるなら、残っている。
  if (url) {
    const alive = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
    if (alive) {
      console.error(`\n止めたのに、画面がまだ答えます: ${url}（本体が親無しで残っています）`);
      process.exitCode = 1;
    }
  }
  // 残った本体が握っていると、この確かめが終わらない。手放す。
  ui.stdout?.destroy();
}

// 後片づけで落ちた（画面が止まらない・止めたのに答える）なら、通ったと言わない（終了コードは 1 なのに、読むと逆の意味に見えていた）
if (process.exitCode) {
  console.error('\n== 配る形では通りませんでした（上の後片づけの失敗を見てください）');
  process.exit();
}
console.log('\n== 配る形のまま通りました');
console.log(`  組んだ場所: ${out}`);
console.log('  ここで確かめたのは、この機械むけに組んだ中身までです。');
if (process.platform !== 'win32') console.log('  配る先（Windows）で開いたわけではありません。');
if (skipped.length > 0) {
  console.log('\n  飛ばしたもの:');
  for (const what of skipped) console.log(`    ・${what}`);
  console.log('  「通りました」は、この分を含みません。');
}
