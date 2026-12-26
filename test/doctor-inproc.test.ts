/**
 * doctor が、この中で読む道（inproc）を知っていること。
 *
 * 案内が古いままだと、**使える道があるのに「土台がありません」と言う**。
 * 実際にそうなっていた（Ollama と llama.cpp しか出さなかった）。
 *
 * doctor は上から下まで走る書き方なので、子として起こして出力を読む。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { writeFile, mkdir, chmod } from 'node:fs/promises';
import { tempDir } from './tmp.ts';
import { installRoot, isAsciiPath } from '../src/core/home.ts';
import { needsStripFlag } from '../src/core/node-flags.ts';
import { cleanAasEnv } from './env.ts';
import { PINNED_TAG } from '../src/runtime/llama-release.ts';

async function runDoctor(env: Record<string, string>): Promise<string> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const at = join(installRoot(), 'src', 'cli', 'doctor.ts');
  // 型を剥がす旗は、要る版にだけ付ける（`src/ui/tasks.ts` と同じ判断）。
  // 付けずに 22.13 で起こすと、doctor の中身を見る前に「.ts が読めない」で落ちる。
  const flags = needsStripFlag(process.versions.node) ? ['--experimental-strip-types'] : [];
  const out = await run(process.execPath, [...flags, '--no-warnings', at], {
    // 報告をプログラムの隣に撒かない（実際に撒いて、利用者に送られてきた）。
    // 外から立っている AAS_* に、この世界を乗っ取らせない（`test/env.ts`）。
    env: cleanAasEnv({ AAS_REPORT_DIR: join(tmpdir(), 'aas-doc-reports'), ...env, NO_COLOR: '1' }),
    // CPU だけの Windows では、読むものの確かめだけで 60 秒を超えた（実測）。
    timeout: 300_000,
  }).catch((e: { stdout?: string; stderr?: string }) => e);
  // 未了があると終了コードが立つ。中身は読めるので、そのまま使う。
  // eslint-disable-next-line no-control-regex
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');
  // 途中で落ちた出力を「通った」と読まない。締めの一行まで出ていること。
  // 型のずれ（import 漏れ）で途中で落ちていても、文字の一致だけなら通ってしまう。
  assert.match(text, /動かせます|かたづければ動きます/, `締めまで出ていない:\n${text.slice(-600)}`);
  return text;
}

async function scratch(): Promise<{ home: string; models: string; config: string }> {
  const dir = await tempDir('aas-doc-');
  const models = join(dir, 'models');
  await mkdir(models, { recursive: true });
  return { home: join(dir, 'home'), models, config: join(dir, 'aas.config.json') };
}

describe('doctor は、この中で読む道を知っている', () => {
  test('設定が無ければ、この中で読むのが既定。置き場に GGUF を置けと言う', async () => {
    // 既定が Ollama だった頃は、製品の形で何もしないと「Provider が起動しているか」で
    // 止まっていた。二つ目の実行ファイルの要らない道を既定にする。
    const { home } = await scratch();
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: join(home, 'なし.json') });
    assert.match(text, /既定値 \(aas\.config\.json なし/);
    assert.match(text, /GGUF がありません/);
    assert.match(text, /この中で読む/);
  });

  test('動かし方を書いていない設定でも、この中で読む道になる', async () => {
    /*
     * 前は、ここで Ollama 扱いになっていた（設定が無いときは inproc なのに、
     * ファイルが在って書いていないときだけ別の道）。Ollama を入れていない
     * 機械では、モデルを取ってくる所も `ollama pull` へ行って必ず失敗し、
     * **GGUF を1つ置けば動く道に辿り着けない。**
     */
    const { home, config } = await scratch();
    await writeFile(config, JSON.stringify({ runtime: {} }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /GGUF がありません/);
    assert.doesNotMatch(text, /Ollama を入れて/, 'Ollama を入れろと言っている');
  });

  test('Ollama と書いてあって何も無いときは、両方の道を案内する', async () => {
    // 選べることを、片方だけ出して必須のように見せない。
    const { home, config } = await scratch();
    await writeFile(config, JSON.stringify({ runtime: { kind: 'ollama' } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /モデルを動かす土台がまだありません/);
    assert.match(text, /この中で読む（実行ファイルは増えません）/);
    assert.match(text, /"kind": "inproc"/);
    // 何も入れられない機械が、いちばん困る。だから先に出す。
    const a = text.indexOf('A. この中で読む');
    const b = text.indexOf('B. Ollama');
    assert.ok(a > 0 && b > a, '増える実行ファイルが少ない順に並んでいない');
  });

  test('GGUF を1つ置けば、それで通る', async () => {
    const { home, models, config } = await scratch();
    await writeFile(join(models, 'qwen2.5-3b-instruct-q4_k_m.gguf'), 'GGUF');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /1 件: qwen2\.5-3b-instruct-q4_k_m\.gguf/);
    // 「動かせます」は、モデルを読むライブラリ（node-llama-cpp）が在って初めて言える。
    // 素の npm ci（bundle 前）では入っていないので、doctor は正しく「入れてください」と言う。
    // ここを決め打つと、ライブラリの無い CI で必ず落ちる（実際に落ちた）。
    if (hasLib) assert.match(text, /動かせます。/);
    else assert.match(text, /node-llama-cpp が入っていません/);
  });

  test('繋ぎ先を、外へ見に行かない', async () => {
    // 口はこのプログラムの中に立つ。外から見に行っても、モデルを読むまで
    // 立たないので必ず「繋がりません」になる。**それは不足ではない。**
    const { home, models, config } = await scratch();
    await writeFile(join(models, 'm.gguf'), 'GGUF');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    // 札が設定の id（ollama）のままだと「Ollama を入れなければ」と読まれる。
    // ここは接続の札が inproc で、口がこの中に立つこと。ライブラリの有無に依らない。
    assert.match(text, /接続 \(この中で読む\)/);
    assert.doesNotMatch(text, /接続 \(ollama\)/);
    assert.match(text, /この中に立てます/);
    // ライブラリが在れば不足ゼロで「動かせます」。無い環境では node-llama-cpp が
    // 唯一の不足として挙がる（外を見に行った結果ではない）。
    if (hasLib) assert.doesNotMatch(text, /件かたづければ動きます/);
    else assert.match(text, /node-llama-cpp が入っていません/);
  });

  test('llamacpp のときは、使っていない Ollama を不足として数えない', async () => {
    const { home, models, config } = await scratch();
    await writeFile(join(models, 'm.gguf'), 'GGUF');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'llamacpp', modelsDir: models } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /繋がりません（使っていません）/);
  });
});

// describe の中では await できない。上で決めておく。
const libDir = join(installRoot(), 'node_modules', 'node-llama-cpp');
const hasLib = await import('node:fs/promises').then((fs) => fs.stat(libDir)).then(() => true, () => false);
const onlyWithLib = { skip: hasLib ? false : 'node-llama-cpp が入っていません' };

describe('doctor は「入っていない」と「壊れている」を分ける', () => {

  test('本体が読めるなら「入っていません」とは言わない', onlyWithLib, async () => {
    const { home, models, config } = await scratch();
    await writeFile(join(models, 'a.gguf'), 'GGUF');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.doesNotMatch(text, /node-llama-cpp が入っていません/);
    assert.doesNotMatch(text, /在るのに読み込めません/);
    // この機械むけの binary が在れば「何で読むか」が出る。無ければ「がありません」。どちらかであること。
    assert.match(text, /node-llama-cpp。(GPU|CPU) で読みます|この機械むけの binary がありません/);
    // 向こうの声（console.warn 直書き）を、貼る出力に混ぜない。
    assert.doesNotMatch(text, /prebuilt binary/i, 'ライブラリの警告がそのまま出ている');
  });
});

describe('doctor は、どれを読むかを、読む側の backend が分かってから言う', () => {
  /*
   * 選び方は画面と同じ（DECISIONS 2026-11-28）。何も選んでいなければ、速いメモリ（VRAM と RAM）に丸ごと入るもののうち、
   * いちばん大きいものを読む。doctor は速いメモリの計画を渡していなかったので、GPU の無い PC で、画面と違う小さい方の名前を出した（B-027）。
   * PC の側を固定する: 検出の結果は GPU なし、メモリは渡した量
   */
  const GB = 1024 ** 3;
  async function modelLine(ram: number): Promise<string> {
    const { home, models, config } = await scratch();
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'machine.json'), JSON.stringify({
      vramBytes: 0, ramBytes: totalmem(), ramBandwidthBytesPerSec: 40 * 1024 ** 3, vramBandwidthBytesPerSec: 0,
      bandwidthEstimated: true, detectedAt: Date.now(),
    }));
    await writeFile(join(models, 'big.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(4 * 1024 * 1024)]));
    await writeFile(join(models, 'small.gguf'), 'GGUF');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models, gpu: 'off' } }));
    const text = await runDoctor({
      AAS_HOME: home, AAS_CONFIG: config, AAS_TEST_RAM_BYTES: String(ram), AAS_TEST_VRAM_BYTES: '0',
    });
    // 何で読むかは「モデルを読むもの」に出る。ライブラリが無い CI では「入っていません」、
    // win-x64 の binary だけ入れた release の組み立て（linux）では「この機械むけの binary がありません」。
    assert.match(text, /モデルを読むもの\s+node-llama-cpp。(GPU|CPU) で読みます|node-llama-cpp が入っていません|この機械むけの binary がありません/);
    return /読むモデル\s+.*/.exec(text)?.[0] ?? `「読むモデル」の行が無い: ${text.slice(-1500)}`;
  }
  test('B-027: 速いメモリに丸ごと入るなら、GPU が無くても大きい方（画面と同じ）', async () => {
    assert.match(await modelLine(4 * GB), /big\.gguf（この PC の速いメモリ（VRAM と RAM）に丸ごと入るもののうち、いちばん大きいもの/);
  });
  test('速いメモリに丸ごと入るものが無い PC（1GB）で、GPU で読めないなら、載るもののうち小さい方', async () => {
    assert.match(await modelLine(1 * GB), /small\.gguf（GPU が無いので、載るもののうち小さい方/);
  });
});

describe('doctor は、置いた GGUF の中身も見る', () => {
  test('名前だけ .gguf の別物に印を付ける', async () => {
    const { home, models, config } = await scratch();
    await writeFile(join(models, 'page.gguf'), '<!doctype html>');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /page\.gguf は GGUF ではありません/);
  });
  test('本物には付けない（対）', async () => {
    const { home, models, config } = await scratch();
    await writeFile(join(models, 'real.gguf'), 'GGUF');
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.doesNotMatch(text, /GGUF ではありません/);
  });
});

describe('置き場を書いていない（既定）ときも、中身を見る', () => {
  test('既定の置き場の GGUF でも、締めまで出る', async () => {
    // config.runtime.modelsDir が無い経路。ここで既定の置き場を引く関数が
    // 無い（import 漏れ）まま、検査は書いた置き場ばかりで通っていた。
    const { home } = await scratch();
    const { modelsDir } = await import('../src/core/home.ts');
    const prevHome = process.env.AAS_HOME;
    process.env.AAS_HOME = home;
    try {
      const dir = modelsDir();
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'page.gguf'), '<!doctype html>');
    } finally { if (prevHome === undefined) delete process.env.AAS_HOME; else process.env.AAS_HOME = prevHome; }
    const config = join(home, 'aas.config.json');
    await mkdir(home, { recursive: true });
    await writeFile(config, JSON.stringify({ runtime: { kind: 'inproc' } }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /page\.gguf は GGUF ではありません/);
  });
});

describe('外の道具（MCP）の支度を、doctor で見る', () => {
  test('合言葉が無ければ名前だけ言い、あっても値は出さない', async () => {
    const { home, models, config } = await scratch();
    await writeFile(config, JSON.stringify({
      runtime: { kind: 'inproc', modelsDir: models },
      mcp: { servers: { github: { command: process.execPath, args: ['-e', '0'], envFrom: { GITHUB_PERSONAL_ACCESS_TOKEN: 'AAS_TEST_TOKEN' } } } },
    }));
    const missing = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(missing, /外の道具 \(github\)/);
    assert.match(missing, /合言葉が環境にありません: AAS_TEST_TOKEN/);
    const present = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config, AAS_TEST_TOKEN: 'ghp_SECRET_VALUE_1234567890' });
    assert.match(present, /合言葉 AAS_TEST_TOKEN あり/);
    assert.doesNotMatch(present, /ghp_SECRET/, '値が出ている');
  });
  test('置き場の .env から読めれば、あり になる', async () => {
    const { home, models, config } = await scratch();
    await mkdir(home, { recursive: true });
    await writeFile(join(home, '.env'), 'AAS_TEST_TOKEN2=ghp_FROM_FILE\n');
    await writeFile(config, JSON.stringify({
      runtime: { kind: 'inproc', modelsDir: models },
      mcp: { servers: { github: { command: process.execPath, envFrom: { GITHUB_PERSONAL_ACCESS_TOKEN: 'AAS_TEST_TOKEN2' } } } },
    }));
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: config });
    assert.match(text, /合言葉 AAS_TEST_TOKEN2 あり/);
    assert.doesNotMatch(text, /ghp_FROM_FILE/);
  });
});

/**
 * 置いてあることを、使えることとして言わない。
 *
 * `.gguf` という名前のファイルが在れば「1 件」と数えていた。中身が GGUF で
 * なくても、締めの一行は「動かせます」だった。**実際に送ると 503 で断られる。**
 * 起動できたことを使えることとして言う、といういつもの形を、こちら側でも
 * やっていた。置いてある数ではなく、**使える数**で決める。
 */
describe('読めないモデルしか無いとき', () => {
  test('「動かせます」と言わない', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { execFile } = await import('node:child_process');
    const { dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { tempDir } = await import('./tmp.ts');
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');

    const home = await tempDir('aas-badgguf-');
    await mkdir(join(home, 'models'), { recursive: true });
    // 名前だけ .gguf。中身は配布元の同意頁の HTML、という形がいちばん多い。
    await writeFile(join(home, 'models', 'nope.gguf'), '<!doctype html><html>同意してください</html>');

    const got = await new Promise<{ out: string }>((ok) => {
      execFile(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', join(root, 'src', 'cli', 'doctor.ts')],
        { env: cleanAasEnv({ AAS_HOME: home }), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
        (_e, stdout, stderr) => ok({ out: `${stdout}${stderr}` }),
      );
    });
    assert.match(got.out, /どれも GGUF として読めません/, `言っていない: ${got.out.slice(-600)}`);
    assert.ok(!/動かせます/.test(got.out), `動かせると言っている: ${got.out.slice(-600)}`);
  });
});

/**
 * 「在る」を「書ける」として言わない。
 *
 * 記録の保存先は、在るかどうかしか見ていなかった。読めるだけの場所
 * （読み取り専用で配られたフォルダ、権限の足りない `%ProgramData%`、
 * 同期フォルダ）でも ok と出る。**会話も、戻り先も、設定も、
 * 何ひとつ残らないのに緑が出る。**気づくのは、閉じて開き直して
 * 全部消えたとき。一度書いて、消して、確かめる。
 */
describe('記録の保存先へ書けないとき', () => {
  test('未了として出す', async () => {
    const { writeFile } = await import('node:fs/promises');
    const { join, dirname } = await import('node:path');
    const { execFile } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const { tempDir } = await import('./tmp.ts');
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');

    const home = await tempDir('aas-nowrite-');
    /*
     * **権限で塞がない。**このテストを root で走らせると、読み取り専用の
     * フォルダにも書けてしまい、通ってしまう（実際にそうなった）。
     * 保存先と同じ名前のファイルを置いて、フォルダを作れなくする。
     * これなら誰で走らせても同じ。
     */
    const state = join(home, 'state');
    await writeFile(state, '');

    const got = await new Promise<{ out: string; code: number }>((ok) => {
      execFile(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', join(root, 'src', 'cli', 'doctor.ts')],
        {
          /*
           * **報告の置き先は、別に渡す。**
           *
           * 記録の保存先を塞ぐのがこのテストの狙いだが、塞ぐと報告も置けなくなり、
           * doctor は最後の逃がし先（プログラムの隣＝このリポジトリ）へ置く。
           * 走らせるたびに作業場へ doctor-*.txt が一つ増えていた（実測）。
           * 見たいのは「保存先へ書けないと言うこと」なので、報告だけ逃がす。
           */
          env: cleanAasEnv({
            AAS_HOME: home, AAS_STATE_DIR: state,
            AAS_REPORT_DIR: join(home, 'reports'),
          }),
          encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
        },
        (e, stdout, stderr) => ok({ out: `${stdout}${stderr}`, code: (e as { code?: number } | null)?.code ?? 0 }),
      );
    });
    assert.match(got.out, /へ書けません/, `言っていない: ${got.out.slice(-600)}`);
    assert.ok(!/動かせます/.test(got.out), `動かせると言っている: ${got.out.slice(-600)}`);
    // 保存先の見出しも ok と言わない（「まだ空。初回起動で作られます」と言い、下の書き込みと食い違っていた）
    assert.match(got.out, /を開けません/, `保存先を ok と言っている: ${got.out.slice(-600)}`);
    assert.ok(!/まだ空。初回起動で作られます/.test(got.out));
    // 未了があるのに 0 で終えない（呼ぶ側は終了コードで通ったかを見る）
    assert.equal(got.code, 1);
  });

  test('報告の逃がし先に、プログラムの保存先（リポジトリの根）を使わない', async () => {
    const { writeFile, readdir } = await import('node:fs/promises');
    const { join, dirname } = await import('node:path');
    const { execFile } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const { tempDir } = await import('./tmp.ts');
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const home = await tempDir('aas-noroot-');
    const state = join(home, 'state');
    await writeFile(state, '');
    const before = new Set((await readdir(root)).filter((f) => /^doctor-.*\.txt$/.test(f)));
    const out = await new Promise<string>((ok) => {
      execFile(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', join(root, 'src', 'cli', 'doctor.ts')],
        // AAS_REPORT_DIR を渡さない。記録の保存先が塞がっているので、逃がし先が残っていればそこへ書く
        { env: cleanAasEnv({ AAS_HOME: home, AAS_STATE_DIR: state }), cwd: home, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
        (_e, stdout, stderr) => ok(`${stdout}${stderr}`),
      );
    });
    const added = (await readdir(root)).filter((f) => /^doctor-.*\.txt$/.test(f) && !before.has(f));
    assert.deepEqual(added, [], `リポジトリの根に書いた: ${out.slice(-400)}`);
  });
});

/**
 * 黙って別の場所へ置かない。
 *
 * 利用者名が全角だと根も全角になる。モデルを読むところが全角の混ざった道から
 * ファイルを開けないので、**モデルだけ** ProgramData へ逃がしている。
 * その**逃がしていること自体が、どこにも出ていなかった。**使う側から見ると
 * モデルだけ置いたはずの場所と違う所に居て、理由が分からない。
 */
describe('根に全角が混ざっているとき', () => {
  /** doctor を `cwd` で一度起こして、言ったことを返す。 */
  const doctorIn = async (cwd: string, env: Record<string, string>): Promise<string> => {
    const { execFile } = await import('node:child_process');
    return new Promise<string>((ok) => {
      execFile(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', join(installRoot(), 'src', 'cli', 'doctor.ts')],
        { cwd, env: cleanAasEnv(env), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
        (_e, stdout, stderr) => ok(`${stdout}${stderr}`),
      );
    });
  };

  /**
   * 逃がす先（ProgramData）は、半角でなければ使わない（`src/core/home.ts` の `asciiModelsDir`）。本物の ProgramData は必ず半角。
   * ここでは、起こすフォルダからの相対の名前（`pd`）で渡す。一時の場所の絶対の道で渡していたので、利用者の名前が全角の機械
   * （一時の場所も全角になる）では、逃がす先まで全角になり、逃がさないのが正しいのに「言っていない」と落ちていた（帳簿の B-103）。
   */
  const world = async (): Promise<{ base: string; home: string }> => {
    const base = await tempDir('aas-zenkaku-');
    const home = join(base, '全角の利用者');
    await mkdir(home, { recursive: true });
    await mkdir(join(base, 'pd'), { recursive: true });
    return { base, home };
  };

  test('モデルを逃がしたことを、言う', async () => {
    const { base, home } = await world();
    const said = await doctorIn(base, { AAS_HOME: home, ProgramData: 'pd' });
    assert.match(said, /逃がしています/, `逃がしたことを言っていない: ${said.slice(-500)}`);
    assert.match(said, /全角/, '理由を言っていない');

    // 逃がす先が無ければ、逃がさないし、言わない（対）
    const nowhere = await doctorIn(base, { AAS_HOME: home, ProgramData: '' });
    assert.ok(!/逃がしています/.test(nowhere), `逃がす先が無いのに出ている: ${nowhere.slice(-300)}`);
  });

  // **半角のときは出さない（対）。**いつも出ていると、出ていること自体が合図にならない。
  // 半角の根は、一時の場所が半角の機械でしか作れない（利用者の名前が全角の機械では、どこに作っても全角が混ざる）
  test('半角の根では、言わない（対）', { skip: !isAsciiPath(tmpdir()) && 'この機械の一時の場所に全角が混ざっていて、半角の根を作れない' }, async () => {
    const { base } = await world();
    const plain = await doctorIn(base, { AAS_HOME: join(base, 'pd'), ProgramData: 'pd' });
    assert.ok(!/逃がしています/.test(plain), `半角なのに出ている: ${plain.slice(-300)}`);
  });
});

describe('doctor は、Shift_JIS を読めるかを言う', () => {
  test('この Node で読めるなら、読めると一行出す（同梱の Node の確かめを製品に言わせる）', async () => {
    const { home } = await scratch();
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: join(home, 'なし.json') });
    assert.match(text, /Shift_JIS[^\n]*読めます/, `Shift_JIS の行が無い:\n${text.slice(0, 1200)}`);
  });
});

/**
 * 起こせない llama-server を「動きません」と言う。**落ちない。**
 *
 * spawn は ENOENT・EACCES 等だけを 'error' で知らせ、それ以外はその場で投げる。0 バイトの実行ファイルは
 * Windows で EFTYPE（ERROR_BAD_EXE_FORMAT）になり、投げる側。投げると一覧も締めの一行も出ずに、Node の積み上げだけを
 * 残して終わっていた。Linux では glibc の execvp が中身の無いファイルを sh で走らせ直すので投げず、直す前の版でも
 * 通る（直す前を捕まえるのは Windows の CI。Linux では「動きません」と言うことだけを見ている）
 * 名前は `.exe` にする（Windows でも Linux でも、名前のまま起こしにいく）。
 */
describe('置いてある llama-server を起こせないとき', () => {
  test('落ちずに「在りますが、動きません」と言う', async () => {
    const { home } = await scratch();
    const bin = join(home, 'bin');
    await mkdir(join(bin, PINNED_TAG), { recursive: true });
    const exe = join(bin, PINNED_TAG, 'llama-server.exe');
    await writeFile(exe, '');
    await chmod(exe, 0o755);
    const text = await runDoctor({ AAS_HOME: home, AAS_CONFIG: join(home, 'なし.json'), AAS_BIN_DIR: bin });
    assert.match(text, /在りますが、動きません/, `起こせないことを言っていない:\n${text.slice(-800)}`);
  });
});
