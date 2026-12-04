/**
 * 置き場所の決め方。
 *
 * 三つの事情（全角のユーザー名・ASCII への設置・持ち運び）が
 * どれも「根を移したい」だけなので、根を一つにしてある。
 */
import { test, describe, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tempDir } from './tmp.ts';
import { aasHome, stateDir, binDir, modelsDir, isPortable, installRoot, isAsciiPath, asciiModelsDir, insideDir } from '../src/core/home.ts';
import { lookup, toCommand } from '../scripts/run.mjs';

/**
 * 作業場にしか無いものを見る試験の印。
 *
 * CI の設定も、用意用も、bundle には**入れるべきでない**。
 * だからbundle の中で走らせると、確かめようがない。
 * そこで落とすのは嘘（何も壊れていない）なので、飛ばしてそう言う。
 */
const sourceOnly = existsSync(join(installRoot(), '.github'))
  ? {}
  : { skip: '作業場にしか無いものを見る試験です（bundle では確かめられません）' };

/**
 * git に聞く試験だけに付ける条件。
 *
 * 取り出し方（.gitattributes）を確かめるには git が要る。ZIP で落とした
 * ものには `.git` が無いので、そこで落とすのは嘘になる。
 */
const gitOnly = existsSync(join(installRoot(), '.git'))
  ? {}
  : { skip: 'git のクローンでしか確かめられません' };

const KEYS = ['AAS_HOME', 'AAS_STATE_DIR', 'AAS_BIN_DIR', 'AAS_MODELS_DIR'];
/*
 * **入れた機械の env を持ち込まない。**
 *
 * ここは `afterEach` でしか消していなかったので、**外から `AAS_HOME` が
 * 立っている場所では、一つ目の試験がそのまま落ちる。**
 * インストーラが書く入口は `set "AAS_HOME=%COMMONPROGRAMDATA%\AdaptiveAIStudio"`
 * を立てるので、**入れた機械では selftest が毎回 NG と言う。**
 * 壊れていないのに壊れていると言うテストは、あるほうが悪い。
 * 始める前に消す（走らせる場所で結果が変わらないようにする）。
 */
for (const k of KEYS) delete process.env[k];
afterEach(() => { for (const k of KEYS) delete process.env[k]; });

// どの OS でも絶対の道（`join('C:', 'AAS')` は Linux では相対になり、プログラムのフォルダから解かれる）
const ABS_HOME = resolve(sep, 'AAS');

describe('根の決め方', () => {
  // 置かれ方で答えが変わる関数なので、**どこに置かれているか**を毎回渡す。
  // 渡さずに書くと、持ち運び版の中で走らせたときだけ落ちる試験になる
  // （実際に一度そうなった。走らせる場所で結果が変わる試験は、試験ではない）。
  let plain: string;
  before(async () => { plain = await tempDir('aas-plain-'); });

  test('何も指定しなければ ~/.aas', () => {
    assert.equal(aasHome(plain), join(homedir(), '.aas'));
  });

  test('AAS_HOME を書けば、記録も実行ファイルもモデルも一度に移る', () => {
    process.env.AAS_HOME = join(ABS_HOME);
    assert.equal(stateDir(plain), join(ABS_HOME));
    assert.equal(binDir(plain), join(ABS_HOME, 'bin'));
    assert.equal(modelsDir(plain), join(ABS_HOME, 'models'));
  });

  test('空の指定は無視する（消し忘れで ~/.aas を見失わない）', () => {
    process.env.AAS_HOME = '   ';
    assert.equal(aasHome(plain), join(homedir(), '.aas'));
  });

  test('個別の指定は今までどおり効く。設定済みの人を壊さない', () => {
    process.env.AAS_HOME = join(ABS_HOME);
    process.env.AAS_MODELS_DIR = join('D:', 'gguf');
    assert.equal(modelsDir(plain), join('D:', 'gguf'), '個別の指定が根に負けている');
    assert.equal(binDir(plain), join(ABS_HOME, 'bin'), '指定していない方まで動いている');
  });
});

describe('持ち運び版', () => {
  test('目印があれば、隣に置く。環境変数は要らない', async () => {
    const root = await tempDir('aas-portable-');
    await writeFile(join(root, '.portable'), '');
    assert.equal(isPortable(root), true);
  });

  test('目印が無ければ持ち運び版ではない', async () => {
    const root = await tempDir('aas-normal-');
    assert.equal(isPortable(root), false);
  });

  test('AAS_HOME があれば、持ち運びより明示が勝つ', async () => {
    const root = await tempDir('aas-portable-');
    await writeFile(join(root, '.portable'), '');
    process.env.AAS_HOME = join(ABS_HOME);
    assert.equal(aasHome(root), join(ABS_HOME));
  });
});

describe('用意する道具', () => {
  test('バッチは CRLF で配ると宣言してある', sourceOnly, async () => {
    // LF のままだと cmd.exe が goto や括弧の塊を読み違える。
    // ただし**作業コピーのバイトを見てはいけない**。取り出すときに git が
    // 直すので、見る場所を間違えると走らせる環境で結果が変わる試験になる。
    // 保証しているのは .gitattributes なので、そちらを見る。
    const raw = await readFile(join(installRoot(), '.gitattributes'), 'utf8');
    assert.match(raw, /^\*\.cmd\s+text\s+eol=crlf/m, 'cmd を CRLF で配る宣言が無い');
  });

  /**
   * **取り出したときの行末が、どの機械でも同じであること。**
   *
   * 既定のままだと Windows の git が CRLF に直す。リポジトリの文章を読んで
   * `\n` を探す試験は、そこでだけ当たらなくなる。同じことで二度落ちた
   * （DECISIONS の読む順、README のメニューの番号）。一度目は読む側で
   * そろえて直したが、**二度目も読む側で書いてしまった。**
   * 直す場所を取り出しの側へ移し、ここで止める。
   *
   * 宣言の文字を見るのではなく、**git に聞く。**書いてあっても、
   * 後の行に負けていれば効かない。
   */
  test('**文章は LF で取り出す。バッチだけ CRLF**', gitOnly, async () => {
    const asked = await new Promise<string>((done, fail) => {
      execFile('git', ['check-attr', 'eol', '--', 'README.md', 'docs/DECISIONS.md', 'start.cmd'],
        { cwd: installRoot() }, (err, out) => (err ? fail(err) : done(out)));
    });
    assert.match(asked, /^README\.md: eol: lf$/m, 'README が LF で取り出されない');
    assert.match(asked, /^docs\/DECISIONS\.md: eol: lf$/m, 'docs が LF で取り出されない');
    assert.match(asked, /^start\.cmd: eol: crlf$/m, 'バッチが CRLF で取り出されない');
  });

});

describe('npm 無しで仕事を動かす', () => {
  test('package.json に載っている仕事を引ける', async () => {
    assert.equal(typeof await lookup('doctor'), 'string');
    assert.equal(await lookup('そんな仕事はない'), undefined);
  });

  test('node で始まる仕事だけを動かせる形にする', () => {
    assert.deepEqual(toCommand('node scripts/run-tests.mjs'), ['scripts/run-tests.mjs']);
    assert.deepEqual(toCommand('node --experimental-strip-types src/cli/ui.ts'),
      ['--experimental-strip-types', 'src/cli/ui.ts']);
  });

  test('殻に渡さない。書いてある文字列を命令として実行しない', () => {
    // package.json を書き換えられる筋が、そのまま実行の筋になってはいけない。
    for (const s of [
      'node x.mjs && curl evil.example',
      'node x.mjs; rm -rf /',
      'node $(whoami).mjs',
      'node x.mjs | sh',
      'rm -rf /',
    ]) {
      assert.equal(toCommand(s), undefined, `通してしまっている: ${s}`);
    }
  });

  test('全部の仕事が、この入口から動く形になっている', async () => {
    // 一つでも npm を要る形にすると、持ち運び版でそこだけ動かなくなる。
    const pkg = JSON.parse(await readFile(join(installRoot(), 'package.json'), 'utf8'));
    for (const [name, script] of Object.entries(pkg.scripts as Record<string, string>)) {
      assert.ok(toCommand(script), `npm 無しでは動かせない仕事: ${name} → ${script}`);
    }
  });
});

/*
 * **200MB を、試験ごとに組み直さない。**
 *
 * ここは bundle を 11 回組んでいた。この機械で 105 秒のうち大半がこれで、
 * 配る先（Windows・同期フォルダの下）では 1 件で 233 秒かかって落ちた。
 * **入口の 6 番を、押せない形にしていたのは、この作り。**
 *
 * 同じ組み方のものは一度だけ組んで、読む側で使い回す。
 * 組み方（渡す条件）が違うものだけ、別に組む。
 */
const built = new Map<string, Promise<{ out: string; result: Awaited<ReturnType<typeof import('../scripts/bundle.mjs')['bundle']>> }>>();

/** 渡す偽の node.exe。中身は見ないので、一つを使い回す。 */
let fakeNodeExe: Promise<string> | undefined;
function fakeNode(): Promise<string> {
  fakeNodeExe ??= (async () => {
    const at = join(await tempDir('aas-fake-'), 'node.exe');
    await writeFile(at, 'dummy');
    return at;
  })();
  return fakeNodeExe;
}

function sharedBundle(
  key: string,
  opts: { nodeHere?: boolean; nodeExe?: string; nodeName?: string; version: string },
): Promise<{ out: string; result: Awaited<ReturnType<typeof import('../scripts/bundle.mjs')['bundle']>> }> {
  const had = built.get(key);
  if (had) return had;
  const making = (async () => {
    const out = await tempDir(`aas-bundle-${key}-`);
    const { bundle } = await import('../scripts/bundle.mjs');
    const result = await bundle({ out, srcRoot: installRoot(), ...opts });
    return { out, result };
  })();
  built.set(key, making);
  return making;
}

describe('bundle の形', () => {
  test('利用者が最初に見るものは、普通の名前になっている', async () => {
    const { out } = await sharedBundle('plain', { version: 'test-plain' });

    const { readdir } = await import('node:fs/promises');
    const top = (await readdir(out)).sort();
    // 日本語のファイル名を表に置かない。中身は日本語でよい。
    assert.deepEqual(top, ['.portable', 'AdaptiveAIStudio.cmd', 'README.txt', 'VERSION', 'app']);
  });

  test('中の道が深すぎるものを配らない', async () => {
    // Windows は道の全体が 260 文字を超えると開けない。深いまま配ると、
    // 利用者の展開が途中で止まる（実際に警告が出た）。**組むときにしか気づけない。**
    const { DEPTH_BUDGET } = await import('../scripts/bundle.mjs');
    const { out, result: r } = await sharedBundle('plain', { version: 'test-plain' });
    assert.ok(r.deepest <= DEPTH_BUDGET, `深すぎます: ${r.deepest} > ${DEPTH_BUDGET}`);
    // 置き場所に使える文字数を、README に書いてあること。
    // 数字だけ合っていても、読む所に無ければ利用者には届かない。
    const readme = await readFile(join(out, 'README.txt'), 'utf8');
    const room = (260 - 1) - 1 - r.deepest;
    assert.match(readme, new RegExp(`${room} 文字までにしてください`), readme.slice(0, 400));
    // はじめての人は、モデルが無いことと、その取り方を知らない。読む所に書いてあること
    assert.match(readme, /はじめて動かすとき/);
    assert.match(readme, /「これを取ってくる」/);
    // 帯のボタンの名前と README の言い方がそろっていること（画面の文を変えたら README も直す）
    assert.match(readme, /小さいモデル（約[\d.]+GB）を取ってくる/);
    assert.match(await readFile(join(out, 'app', 'src', 'ui', 'web', 'app.js'), 'utf8'), /小さいモデル（約\$\{f\.approxGB\}GB）を取ってくる/);
    assert.doesNotMatch(readme, /画面右上の ⚙/, '⚙ は左上にある');
    assert.match(readme, /アプリのウィンドウで画面が開きます/);
    assert.doesNotMatch(readme, /ブラウザで画面が開きます/, '画面はアプリのウィンドウで開く');
    // 書いた釦の名前が、画面に本当に在ること（画面で名前を変えると、案内が嘘になる）
    assert.match(await readFile(join(out, 'app', 'src', 'ui', 'web', 'index.html'), 'utf8'), />これを取ってくる</);
  });

  test('版は VERSION に、そのまま書いてある', async () => {
    const { out } = await sharedBundle('plain', { version: 'test-plain' });
    assert.equal((await readFile(join(out, 'VERSION'), 'utf8')).trim(), 'test-plain');
  });

  test('版を渡さなくても、手元の印まで書く', sourceOnly, async () => {
    // 手元で組んだものが全部 0.1.0 では、どの中身で組んだか辿れない。
    // git の作業コピーでしか確かめられない。bundle の中では落ちる（実際に落ちた）。
    const { guessVersion } = await import('../scripts/bundle.mjs');
    const v = guessVersion(installRoot());
    // ここは git の作業コピー。package.json の版に短い印が付く。
    assert.match(v, /^\d+\.\d+\.\d+\+[0-9a-f]{7,}/, `印が付いていない: ${v}`);
  });

  test('git に訊けない場所では、package.json の版だけ（対）', async () => {
    const { guessVersion } = await import('../scripts/bundle.mjs');
    const dir = await tempDir('aas-nogit-');
    await writeFile(join(dir, 'package.json'), '{"version":"9.9.9"}');
    assert.equal(guessVersion(dir), '9.9.9');
  });

  test('data は app の外に出る', async () => {
    const { out } = await sharedBundle('plain', { version: 'test-plain' });
    // 中身（app）の中に記録が混ざると、更新のたびに巻き添えで消える。
    assert.equal(aasHome(join(out, 'app')), join(out, 'data'));
  });
});

describe('CI の使い方', () => {
  test('押すたびにbundle を組み立てない', sourceOnly, async () => {
    // Windows の枠は2倍で数えられる。前に使い切って1日検査できなくなった。
    const raw = await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8');
    // 印（タグ）と、印と同じ意味のブランチ（release/v*）でだけ回す。main や普通のブランチでは回さない。
    // release/v* を許すのは、作業場によってはタグを押せない（中継が落とす）ため。
    const branches = [...raw.matchAll(/^\s*branches:\s*\[([^\]]*)\]/gm)].map((m) => (m[1] ?? "").trim());
    assert.deepEqual(branches, ["'release/v*'"], '印以外のブランチへの push で組み立てている');
    assert.match(raw, /tags:/, 'タグでしか回らない形になっていない');
  });

  test('bundle は毎月 1 日 09:23 JST に組み、setup.exe も同じ版で組む', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    // UTC の 1 日 00:23 が JST の 1 日 09:23。2 日・3 日は 1 日の分が落ちたときの取り戻し（下の試験）。
    // ほかの予定（毎週など）を足さない
    assert.deepEqual([...raw.matchAll(/cron:\s*'([^']+)'/g)].map((m) => m[1]), ['23 0 1-3 * *']);
    assert.match(raw, /installer:\n\s+if:[^\n]*github\.event_name == 'schedule'/, '毎月の分で setup.exe を組まない');
    assert.match(raw, /needs\.prepare\.outputs\.tag/, 'setup.exe の版を prepare と別に決めている');
  });

  /*
   * 毎時 0 分の schedule は混むと遅れ、落ちることもある（docs.github.com の schedule の説明）。
   * 0 分にしていた間、11 月の回は 5 時間半、12 月の回は 15 時間半遅れた。
   * 分をずらし、1 日に落ちても 2 日・3 日に取り戻す。取り戻しの回が、出した後にもう一度組むと
   * 版が二つ上がるので、今月の分が出ていれば何もしない段（monthly-check）を前に置く。
   */
  test('毎月の分は 0 分を避け、1 日に落ちても 2 日・3 日に取り戻す', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const cron = /cron:\s*'([^']+)'/.exec(raw)?.[1];
    assert.ok(cron, 'cron が無い');
    const [minute, hourUtc, dom, month, dow] = cron!.split(' ');
    assert.notEqual(minute, '0', '毎時 0 分は混む（遅れる・落ちる）');
    assert.equal(hourUtc, '0', 'JST の 09 時（UTC の 00 時）でない');
    assert.equal(dom, '1-3', '1 日に落ちたときに取り戻す日が無い');
    assert.equal(month, '*');
    assert.equal(dow, '*');
  });

  test('毎月の分は、今月もう出していれば何もしない（版を二つ上げない）', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const jobs = ciJobs(raw);
    const check = jobs.find((j) => j.startsWith('monthly-check:'));
    assert.ok(check, '今月の分を見る段（monthly-check）が無い');
    // 今月の回を数えるには actions を読む権限が要る（workflow の既定は contents: write だけ）
    assert.match(check, /permissions:\n\s+actions: read\n/, 'actions を読めない（今月の回を数えられない）');
    // schedule 以外（タグ、release/v*、手動）は止めない
    assert.match(check, /if \[ "\$\{GITHUB_EVENT_NAME\}" != "schedule" \]; then\n\s+echo "go=true"/,
      'タグや release/v* の push まで止める形になっている');
    // 今月の schedule の回を、この回を除いて見る
    assert.match(check, /-f event=schedule -f "created=>=\$\{SINCE\}"/, '今月の schedule の回を見ていない');
    assert.match(check, /select\(\.id != \$\{GITHUB_RUN_ID\}\)/, 'この回自身を数えている（いつも止まる）');
    // 成功した回があれば止める。公開まで済んで落ちた回（Release がその回のコミットを指す）でも止める
    assert.match(check, /grep -q '\^success '[^\n]*then GO=false/, '成功した回があっても止めない');
    assert.match(check, /target_commitish/, '公開まで済んだかを Release で見ていない');
    assert.match(check, /grep -qxF "\$\{SHA\}"; then GO=false/, '公開まで済んで落ちた回で止めない');
    // 止める行は、GO=true の後に置く。前に置くと GO=true が上書きして止まらない（並べ替え 1 行で外れる）
    assertStopsAfterGo(check, ["grep -q '^success '", 'grep -qxF "${SHA}"; then GO=false']);
    // 止めたら、版を決める prepare も setup.exe の installer も回らない
    const prepare = jobs.find((j) => j.startsWith('prepare:'));
    assert.ok(prepare, 'prepare が無い');
    assert.match(prepare, /needs: monthly-check\n/, 'prepare が monthly-check を待たない');
    assert.match(prepare, /if: needs\.monthly-check\.outputs\.go == 'true'\n/, 'prepare が monthly-check の答えを見ない');
    const installer = jobs.find((j) => j.startsWith('installer:'));
    assert.ok(installer, 'installer が無い');
    assert.match(installer, /needs: prepare\n/, 'installer が prepare を待たない（止めても setup.exe を組む）');
  });

  /*
   * 1 日の回が落ちて、取り戻しに release/v* のブランチを押して今月の版を出した場合
   * （別のコミットから手で出した場合も同じ）。その Release は毎月の分の回のコミットを指さないので、
   * 回と Release の突き合わせだけでは止まらず、2 日・3 日の回が版をもう一つ上げていた。
   * 今月公開した版の Release があれば止める。
   */
  test('今月の版を release/v* やタグで出した後も、毎月の分は組まない（版を二つ上げない）', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const check = ciJobs(raw).find((j) => j.startsWith('monthly-check:'));
    assert.ok(check, '今月の分を見る段（monthly-check）が無い');
    // 版の名前の形。タグの v1.2.3 と release/v1.2.3 のブランチを版に数え、portable などは数えない
    const ver = /VER='([^']+)'/.exec(check)?.[1];
    assert.ok(ver, '版の名前の形（VER）が無い');
    const isVersion = new RegExp(ver);
    for (const name of ['v0.12.11', 'release/v0.12.11', 'v1.0.0']) {
      assert.ok(isVersion.test(name), `${name} を版に数えない`);
    }
    for (const name of ['portable', 'main', 'v0.12', 'v0.12.11-rc1', 'release/portable', 'xv0.12.11', 'release/v0.12.11/x']) {
      assert.ok(!isVersion.test(name), `${name} を版に数えている`);
    }
    // 今月公開した Release のうち、版の名前のもの（下書きは published_at が無いので入らない）
    const monthTags = /MONTH_TAGS=\$\(gh api [^\n]*\\\n[^\n]*\n/.exec(check)?.[0];
    assert.ok(monthTags, '今月公開した版を見ていない（MONTH_TAGS が無い）');
    assert.ok(monthTags.includes('"repos/${GITHUB_REPOSITORY}/releases"'), 'Release を見ていない');
    assert.ok(monthTags.includes('select((.published_at // \\"\\") >= \\"${SINCE}\\")'), '今月公開したものに絞っていない');
    assert.ok(monthTags.includes('select(.tag_name | test(\\"${VER}\\"))'), '版の名前で絞っていない（portable なども数える）');
    // 今月の版が在れば、どこから出したものでも止める
    assert.match(check, /if \[ -n "\$\{MONTH_TAGS\}" \]; then GO=false; fi/, '今月の版が在っても止めない');
    assertStopsAfterGo(check, ['if [ -n "${MONTH_TAGS}" ]; then GO=false; fi']);
    // 今月の schedule の回は、この回を除いて見る（下の待ち合わせにも同じ絞りがあるので、回の読み方そのものを見る）
    const runs = /RUNS=\$\(gh api [^\n]*\\\n[^\n]*\\\n[^\n]*\n/.exec(check)?.[0];
    assert.ok(runs, '今月の schedule の回を読んでいない（RUNS が無い）');
    assert.ok(runs.includes('select(.id != ${GITHUB_RUN_ID})'), 'この回自身を今月の回に数えている（いつも止まる）');
  });

  /*
   * 「今月」は日本時間の月で数える。UTC の月初で数えていた間は、日本時間 1 日 00:00〜09:00 に
   * release/v* などで出した版を前の月に数え、その日の 09:23 の回が版をもう一つ上げる形だった。
   */
  test('今月の版は日本時間の月で数える（日本時間 1 日 00:00〜09:00 に出した版も今月に入る）', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const check = ciJobs(raw).find((j) => j.startsWith('monthly-check:'));
    assert.ok(check, '今月の分を見る段（monthly-check）が無い');
    const lines = check.split('\n').map((l) => l.trim());
    const since = lines.filter((l) => l.startsWith('SINCE='));
    assert.equal(since.length, 1, `SINCE を決める行が ${since.length} 行ある`);
    assert.equal(since[0], 'SINCE=$(date -u -d "${JST_MONTH}-01T00:00:00+09:00" +%Y-%m-%dT%H:%M:%SZ)',
      '今月の始まりを日本時間の 1 日 00:00 にしていない');
    assert.ok(lines.includes('NOW=$(date -u +%s)'), '今の時刻を読んでいない');
    assert.ok(lines.includes('JST_MONTH=$(date -u -d "@$((NOW + 9 * 3600))" +%Y-%m)'), '日本時間の年月を出していない');
    const at = (s: string): number => check.indexOf(s);
    assert.ok(at('NOW=') < at('JST_MONTH=') && at('JST_MONTH=') < at('SINCE='), '使う前に決めていない');
    // 書いてある 3 行を、時刻を決めて bash で動かす（Windows の bash は WSL のことがあるので、ほかの OS で）
    if (process.platform === 'win32') return;
    const run = (nowIso: string): Promise<string> => new Promise((ok, ng) => {
      const script = [`NOW=$(date -u -d '${nowIso}' +%s)`,
        lines.find((l) => l.startsWith('JST_MONTH='))!, since[0]!, 'printf %s "${SINCE}"'].join('\n');
      execFile('bash', ['-ec', script], (e, out) => (e ? ng(e) : ok(String(out))));
    });
    // 日本時間 12 月 1 日 05:30 に出した版は 12 月に入る
    assert.equal(await run('2026-11-30T20:30:00Z'), '2026-11-30T15:00:00Z');
    assert.equal(await run('2026-12-01T00:23:00Z'), '2026-11-30T15:00:00Z');
    assert.equal(await run('2026-12-03T00:23:00Z'), '2026-11-30T15:00:00Z');
    // 日本時間 11 月 30 日 23:59 は 11 月
    assert.equal(await run('2026-11-30T14:59:00Z'), '2026-10-31T15:00:00Z');
    // 年をまたぐ
    assert.equal(await run('2026-12-31T15:00:00Z'), '2026-12-31T15:00:00Z');
    // Release の公開日時との比べ（文字列の大小）が効く形（Z 付きの同じ書き方）
    assert.ok('2026-11-30T20:30:00Z' >= (await run('2026-12-01T00:23:00Z')), '日本時間 1 日 05:30 に出した版を今月に数えない');
    assert.ok(!('2026-11-30T14:59:59Z' >= (await run('2026-12-01T00:23:00Z'))), '前の月に出した版を今月に数える');
  });

  /*
   * release/v* のブランチやタグの回が版を組んでいる最中に毎月の分が起きると、まだ Release が無いので
   * 組み始め、その回の版と合わせて同じ月に版が二つ上がる。終わるのを待ってから今月の版を見る。
   * 待たずに止めると、その回が落ちたときに今月の分が出ない（止めた回は成功に数えられる）。
   */
  test('版を組んでいる最中の release/v* やタグの回があれば、終わるのを待ってから今月の版を見る', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const check = ciJobs(raw).find((j) => j.startsWith('monthly-check:'));
    assert.ok(check, '今月の分を見る段（monthly-check）が無い');
    const wait = /for _ in \$\(seq 1 (\d+)\); do\n([\s\S]*?)\n\s+done\n/.exec(check);
    assert.ok(wait, '版を組んでいる回を待たない');
    const loop = wait[2];
    assert.ok(loop, '待つ所の中身が無い');
    // 待つのは、この回を除く、終わっていない、版の名前の回（release/v* のブランチ・タグ）だけ
    assert.match(loop, /actions\/workflows\/release\.yml\/runs"/, '回を読んでいない');
    assert.match(loop, /select\(\.id != \$\{GITHUB_RUN_ID\}\)/, 'この回自身を待っている（終わらない）');
    assert.match(loop, /select\(\.status != \\"completed\\"\)/, '終わった回まで待っている');
    assert.match(loop, /select\(\(\.head_branch \/\/ \\"\\"\) \| test\(\\"\$\{VER\}\\"\)\)/,
      'main の回（手動・schedule）まで待っている');
    assert.match(loop, /if \[ -z "\$\{BUILDING\}" \]; then break; fi/, '組んでいる回が無くても待ち続ける');
    assert.match(loop, /\n\s+sleep 60$/, '1 分ずつ待っていない');
    // 待ちきれなければ落とす。成功で終えると、次の日の回が「成功した回がある」で止まる
    assert.match(check, /if \[ -n "\$\{BUILDING\}" \]; then\n(?:\s+echo [^\n]*\n)*\s+exit 1\n/, '待ちきれなくても組む・成功で終える');
    // 段の時間切れは、待つ長さ（回数 × 1 分）より長い
    const timeout = Number(/\n\s+timeout-minutes: (\d+)\n/.exec(check)?.[1]);
    assert.ok(timeout > Number(wait[1]), `段の時間切れ（${timeout} 分）が待つ長さ（${wait[1]} 分）より短い`);
    // 待つのは schedule の回だけ。待ち終えてから今月の回と Release を読む（先に読むと、組み終えた版を見落とす）
    const at = (s: string): number => check.indexOf(s);
    assert.ok(at('!= "schedule" ]') >= 0 && at('!= "schedule" ]') < at('for _ in'), 'タグや release/v* の回まで待つ');
    for (const read of ['RUNS=', 'RELEASED=', 'MONTH_TAGS=']) {
      assert.ok(at(read) > at('for _ in'), `待つ前に ${read} を読んでいる`);
    }
  });

  test('続けて押したら、前のものは打ち切る', sourceOnly, async () => {
    for (const f of ['ci.yml', 'release.yml']) {
      const raw = await readFile(join(installRoot(), '.github', 'workflows', f), 'utf8');
      assert.match(raw, /cancel-in-progress:\s*true/, `${f} に打ち切りが無い`);
    }
  });

  test('文書だけの変更では検査を回さない', sourceOnly, async () => {
    const raw = await readFile(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.match(raw, /paths-ignore/);
  });

  /*
   * **配布物に GPU 用の binary を入れる。**CPU の分だけだった間、RTX の機械でも
   * CPU で回り、記憶を使い切って答えなかった。portable と setup.exe の両方に。
   * 在るかどうかは `test -f` で組んだ後に見る（入れたつもりで欠けていた形を配ったことがある）。
   */
  test('配布物には CPU・CUDA・Vulkan の三つの binary を入れ、組んだ後に在ることを見る', sourceOnly, async () => {
    // Windows の checkout は CRLF になる。行の続き（`\\` の直後）を LF で探すと、
    // 一行目で切れて「入れていない」と嘘を言う（Windows の CI で実際にそう落ちた）。
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'release.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const installs = raw.match(/npm install[^\n]*\n(?:\s+[^\n]*\\\n)*[^\n]*/g) ?? [];
    assert.ok(installs.length >= 2, `入れる所が ${installs.length} か所しか無い（portable と setup.exe）`);
    for (const step of installs) {
      for (const pkg of ['@node-llama-cpp/win-x64', '@node-llama-cpp/win-x64-cuda', '@node-llama-cpp/win-x64-vulkan']) {
        assert.ok(step.includes(pkg), `${pkg} を入れていない:\n${step}`);
      }
    }
    for (const dll of ['win-x64-cuda/bins/win-x64-cuda/ggml-cuda.dll', 'win-x64-vulkan/bins/win-x64-vulkan/ggml-vulkan.dll']) {
      assert.ok(raw.includes(`test -f node_modules/@node-llama-cpp/${dll}`), `${dll} が在ることを見ていない`);
    }
    // 組んだ後（zip・setup.exe の中）も見る。
    assert.ok((raw.match(/win-x64-cuda\/bins\/win-x64-cuda\/llama-addon\.node/g) ?? []).length >= 2, '組んだ後の中身（setup.exe の中）を見ていない');
    const installer = await readFile(join(installRoot(), 'scripts', 'installer.mjs'), 'utf8');
    assert.ok(installer.includes('@node-llama-cpp/win-x64-cuda') && installer.includes('@node-llama-cpp/win-x64-vulkan'),
      '手元で組む installer.mjs が GPU 用を入れていない');
  });
});

/**
 * monthly-check の GO の並びを見る。GO=true の代入は 1 回だけで、止める行（GO=false）は全部その後ろ、
 * 答えを書く行（go=${GO}）は全部の後ろ。止める行を GO=true の前へ 1 行動かすと、上書きされて止まらない。
 */
function assertStopsAfterGo(check: string, stops: string[]): void {
  const at = (s: string): number => check.indexOf(s);
  assert.equal(check.split('GO=true').length - 1, 1, 'GO=true の代入が 1 回でない');
  const go = at('GO=true');
  const out = at('echo "go=${GO}"');
  assert.ok(out > go, 'GO を決める前に答えを書いている');
  // 書いてある GO=false の全部
  let i = check.indexOf('GO=false');
  let n = 0;
  while (i >= 0) {
    n += 1;
    assert.ok(i > go, `GO=false の ${n} 個目が GO=true より前にある（上書きされて止まらない）`);
    assert.ok(i < out, `GO=false の ${n} 個目が答えを書いた後にある（効かない）`);
    i = check.indexOf('GO=false', i + 1);
  }
  assert.ok(n >= 3, `止める行が ${n} 個しか無い`);
  for (const s of stops) {
    const p = at(s);
    assert.ok(p >= 0, `止める行が無い: ${s}`);
    assert.ok(p > go && p < out, `止める行が GO=true と答えの間に無い: ${s}`);
  }
}

/**
 * `ci.yml` を仕事ごとに切る。
 *
 * **注釈を先に落とす。**落とさずに切ると、次の仕事の頭に付いている注釈が
 * 前の仕事の塊に入る。そのせいで「Windows でテストを回す仕事」を探す条件
 * （`check:bundle` を含まない）が、隣の注釈に書いてある語で外れた。
 */
function ciJobs(raw: string): string[] {
  const body = raw.slice(raw.indexOf('\njobs:'))
    .split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  return body.split(/\n  (?=[a-z][\w-]*:\n)/).slice(1);
}

describe('CI は押すたびに回さない', () => {
  test('push では回らない', sourceOnly, async () => {
    // 1回あたりを安くしても、回数が減らなければ意味がない。
    // 直しを10回押せば10回回る、という作りが枠を使い切った元凶だった。
    const raw = await readFile(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8');
    const on = raw.slice(raw.indexOf('\non:'), raw.indexOf('\njobs:'));
    assert.equal(/^\s{2}push:/m.test(on), false, 'push で回る形になっている');
  });

  test('PR と手動と週1回では回る', sourceOnly, async () => {
    const raw = await readFile(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8');
    const on = raw.slice(raw.indexOf('\non:'), raw.indexOf('\njobs:'));
    for (const trigger of ['pull_request:', 'workflow_dispatch:', 'schedule:']) {
      assert.match(on, new RegExp(trigger), `${trigger} が無い`);
    }
  });

  test('週1回の時刻は、JST で決めてから UTC に直してある', sourceOnly, async () => {
    // JST の何時かを先に決めないと、1日ずれる（実際に一度ずらした）。
    const raw = await readFile(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8');
    const cron = /cron:\s*'([^']+)'/.exec(raw)?.[1];
    assert.ok(cron, 'cron が無い');
    const [, hourUtc, , , dowUtc] = cron!.split(' ');
    // JST = UTC+9。土曜 09:00 JST → 土曜 00:00 UTC。
    assert.equal(hourUtc, '0');
    assert.equal(dowUtc, '6', 'JST の土曜にしたいなら UTC も土曜（0時なので日をまたがない）');
  });

  /**
   * **draft のうちは Windows を回さない。**
   *
   * Windows は2倍で数えられる。draft は「まだ見せていない」という合図なのに、
   * そこへ押すたびに Linux と Windows の両方が回っていた。直しを 3 回押しただけで
   * Windows が 3 回走る（この PR で実際に 3 回押した）。
   *
   * 回数だけを減らす。**見る中身は減らさない**（Ready にした時点で全部回る）。
   */
  test('**draft の PR では Windows を回さない。Ready にしたら回る**', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8')).replace(/\r\n/g, '\n');
    // Windows で `npm test` を回す仕事に、draft を除く条件が付いていること。
    const jobs = ciJobs(raw);
    const winTest = jobs.find((j) => /runs-on: windows-latest/.test(j) && /npm test/.test(j) && !/check:bundle/.test(j));
    assert.ok(winTest, 'Windows でテストを回す仕事が見つからない');
    // PR では draft の間だけ回さない（public になり無料なので、Ready の PR では回す）。
    assert.match(winTest, /\(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.draft == false\)/,
      `draft の PR を除く条件が無い:\n${winTest.slice(0, 400)}`);
    // Ready にした時点で回るように、合図に ready_for_review が入っていること。
    const on = raw.slice(raw.indexOf('\non:'), raw.indexOf('\njobs:'));
    assert.match(on, /types:\s*\[[^\]]*ready_for_review/,
      'ready_for_review が無い。draft を外しても Windows が回らない');
    // 安い方（Linux）は押すたびに回す。止めるのは「draft で開いた」その一回だけ
    // （開いてすぐ Ready にすると、Ready の回に打ち切られて途中までの分を払うだけになる）。
    const linuxTest = jobs.find((j) => /runs-on: ubuntu-latest/.test(j) && /npm test/.test(j));
    assert.ok(linuxTest, 'Linux でテストを回す仕事が見つからない');
    const cond = /if: >-\n([\s\S]*?)\n    runs-on:/.exec(linuxTest)?.[1] ?? /if: (.*)/.exec(linuxTest)?.[1] ?? '';
    assert.doesNotMatch(cond, /draft != true/, 'Linux 側まで draft の間ずっと止めている（安い方は押すたびに回す）');
    // **否定まで見る。**`!(` を落とすと、Linux は draft で開いた回にだけ回り、他の回では全部飛ぶ。
    assert.match(cond, /&& !\(github\.event\.action == 'opened' && github\.event\.pull_request\.draft == true\)/,
      `draft で開いた回だけを止める条件（否定付き）が無い:\n${cond}`);
  });

  test('どの仕事にも上限がある（暴走した1本で枠を溶かさない）', sourceOnly, async () => {
    const raw = (await readFile(join(installRoot(), '.github', 'workflows', 'ci.yml'), 'utf8')).replace(/\r\n/g, '\n');
    const jobs = ciJobs(raw);
    assert.ok(jobs.length >= 4, `仕事が ${jobs.length} つしか読めていない`);
    for (const job of jobs) {
      const name = /^\s*([a-z][\w-]*):/.exec(job)?.[1] ?? '(不明)';
      assert.match(job, /timeout-minutes:\s*\d+/, `${name} に timeout-minutes が無い`);
    }
  });
});

/** バッチは CP932 で置いてある（cmd.exe がそう読むため）。合わせて読む。 */
const cmd = (bytes: Uint8Array) => new TextDecoder('shift_jis').decode(bytes);

describe('npm 無しの入口（scripts/run.mjs）', () => {
  test('入口の判定に file:// を継ぎ足さない', async () => {
    // Windows では argv[1] が Z:\...\run.mjs、import.meta.url は
    // file:///Z:/.../run.mjs。`file://` + argv[1] では一致しないので、
    // **中身が丸ごと動かない**。何も言わず終了コード0で終わるため
    // 気づけない（実機でそうなった。画面が開かなかった）。
    for (const name of ['run.mjs', 'bundle.mjs']) {
      const src = await readFile(join(installRoot(), 'scripts', name), 'utf8');
      assert.doesNotMatch(src, /`file:\/\/\$\{process\.argv\[1\]\}`/,
        `scripts/${name} が file:// を継ぎ足している。pathToFileURL を使う`);
      if (/process\.argv\[1\]/.test(src)) {
        assert.match(src, /pathToFileURL\(process\.argv\[1\]\)\.href/,
          `scripts/${name} が pathToFileURL を使っていない`);
      }
    }
  });

  test('**リンクを挟んだ道から起こしても、入口の中身が動く**', async () => {
    // Node は起こしたファイルを実体の道で読むので、import.meta.url は実体、argv[1] は打たれた道のまま。
    // 道の途中にリンク・junction・subst のドライブ・Windows の短い名前があると一致せず、**何もせずに 0 で終わっていた**
    // （run-tests.mjs なら、試験を一つも走らせずに「通った」になる）。名前を付けずに起こすと、使い方を言って 2 で終わるはず
    const { symlink } = await import('node:fs/promises');
    const dir = await tempDir('aas-is-main-');
    const alias = join(dir, 'scripts-alias');
    // 'junction' は Windows で管理者権限なしに作れる。Linux では種類は無視される
    await symlink(join(installRoot(), 'scripts'), alias, 'junction');
    const got = await new Promise<{ code: number | null; err: string }>((done) => {
      const child = execFile(process.execPath, [join(alias, 'run.mjs')], { timeout: 30_000 }, (e, _out, err) =>
        done({ code: e ? (e as { code?: number }).code ?? 1 : 0, err: String(err) }));
      void child;
    });
    assert.equal(got.code, 2, `リンク越しに起こすと中身が動いていない（終了コード ${got.code}）: ${got.err.slice(0, 200)}`);
    assert.match(got.err, /使い方/);
  });

  test('組み立てたものを、通しで動かせる', async () => {
    // これが無かったのが根本。入口が死んでいても、部品の試験は全部通る。
    // 実機では「1 を選んでも何も起きない」という形で出た。
    const { out } = await sharedBundle('here', { nodeHere: true, version: 'here' });

    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    // 未了（モデルが無いなど）があると doctor は 1 で終える。それも「動いた」うち。1 より大きい・信号で切れたものは落とす
    const { stdout } = await run(
      process.execPath,
      [join(out, 'app', 'scripts', 'run.mjs'), 'doctor'],
      { env: { ...process.env, AAS_HOME: join(out, 'data') }, timeout: 120_000 },
    ).catch((e: { code?: number; stdout?: string }) => {
      if (e.code !== 1) throw e;
      return { stdout: e.stdout ?? '' };
    });
    // 何か言っていること。黙って終わるのが、いちばん困る形。
    assert.ok(stdout.includes('doctor'), `通しで動いていない:\n${stdout.slice(0, 400)}`);
    assert.ok(stdout.includes('Node.js'), '中身が動いていない');
  });

  test('入口として動く（中身が丸ごと死んでいないこと）', async () => {
    // 静的な検査だけだと、入口そのものが無くなっても気づけない。
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    const at = join(installRoot(), 'scripts', 'run.mjs');
    await assert.rejects(
      () => run(process.execPath, [at, 'そんな仕事はない']),
      (e: { code?: number; stderr?: string }) => {
        assert.equal(e.code, 2, '入口が動いていない');
        assert.match(e.stderr ?? '', /そういう仕事はありません/);
        return true;
      },
    );
  });
});

describe('同梱した Node の置き場所', () => {
  // 一度、start.cmd と bundle で場所が食い違い、同梱したのに見つけられない状態だった。

  test('組み立てると runtime に入る', async () => {
    const { out, result: r } = await sharedBundle('exe', { nodeExe: await fakeNode(), version: 'x' });
    assert.equal(r.bundledNode, true);
    const { stat } = await import('node:fs/promises');
    assert.ok(await stat(join(out, 'runtime', 'node.exe')));
  });

  test('入口は、展開しただけの形（隣の runtime）も探しに行く', sourceOnly, async () => {
    const raw = cmd(await readFile(join(installRoot(), 'start.cmd')));
    // 案内の文言ではなく、探しに行く行そのものを見る。
    assert.match(raw, /if exist "%HERE%runtime\\node\.exe" set "BUNDLED=%HERE%runtime"/,
      '隣の runtime を探しに行く行が無い');
  });

  test('入口は、組み立てた場所を探しに行く', sourceOnly, async () => {
    const raw = cmd(await readFile(join(installRoot(), 'start.cmd')));
    // app\ の隣の runtime\ を見ていること。
    // ただし `..` を含んだままでは見に行かない。実機（Z: の割り当て
    // ドライブ・OneDrive の下）で、同梱したのに見つけられなかった。
    assert.match(raw, /for %%i in \("%~dp0\.\."\) do set "UP=%%~fi"/, '.. を潰していない');
    assert.match(raw, /%UP%\\runtime\\node\.exe/, '製品の形を見ていない');
  });

});

describe('落としてきたものでも、版が分かる', () => {
  test('作業コピーでは、焼き込みの印を版として見せない', async () => {
    // $Format:%H$ のまま見せると、嘘の版を報告することになる。
    const { currentVersion } = await import('../src/core/version.ts');
    const v = await currentVersion();
    assert.equal(v.id?.startsWith('$Format:'), false, `印をそのまま出している: ${v.id}`);
  });

  test('書庫に版を焼き込む宣言がある', sourceOnly, async () => {
    // これが無いと、GitHub から落とした人は「どの版か分からない」まま使う。
    const raw = await readFile(join(installRoot(), '.gitattributes'), 'utf8');
    assert.match(raw, /^VERSION\s+export-subst/m);
  });
});

describe('CI が使えなくても、bundle は作れる', () => {
  test('いま動かしている Node ごと固められる', async () => {
    // 枠を使い切ると何も確かめられなくなる、を避けるための道。
    // 取ってこない（網が要らない）ので、CI にも外にも依存しない。
    const { out, result: r } = await sharedBundle('here', { nodeHere: true, version: 'here' });
    assert.equal(r.bundledNode, true);

    const { readdir } = await import('node:fs/promises');
    const runtime = await readdir(join(out, 'runtime'));
    assert.ok(runtime.some((n) => n === 'node' || n === 'node.exe'), '同梱されていない');
  });

  test('固めたものだけで、検査を回せる形になっている', async () => {
    // 持って行った先で確かめられないなら、持って行く意味がない。
    const { out } = await sharedBundle('plain', { version: 'test-plain' });
    const { stat } = await import('node:fs/promises');
    for (const p of ['app/scripts/run-tests.mjs', 'app/test', 'app/src']) {
      assert.ok(await stat(join(out, ...p.split('/'))), `入っていない: ${p}`);
    }
  });
});

describe('全角の利用者名でも、モデルは開ける場所へ置く', () => {
  // 走らせる場所で結果が変わらないよう、環境は引数で渡す。
  const env = { ProgramData: 'C:\\ProgramData' };

  test('半角だけの根は、そのまま使う', () => {
    assert.equal(asciiModelsDir('C:\\Users\\someone\\.aas', env), undefined);
  });

  test('全角が混ざる根は、モデルだけ ProgramData へ逃がす', () => {
    const got = asciiModelsDir('C:\\Users\\ｕｓｅｒ\\.aas', env);
    assert.equal(got, join('C:\\ProgramData', 'AdaptiveAIStudio', 'models'));
    assert.ok(isAsciiPath(got!), '逃がした先まで全角では意味がない');
  });

  test('逃がす先が無ければ、黙って動かさない', () => {
    // 見つからないのに勝手な場所を作らない。C: 直下に作るのがいちばん困る。
    assert.equal(asciiModelsDir('C:\\Users\\ｕｓｅｒ\\.aas', {}), undefined);
  });

  test('逃がす先自体が全角なら、逃がさない', () => {
    assert.equal(asciiModelsDir('C:\\Users\\ｕｓｅｒ\\.aas', { ProgramData: 'D:\\データ' }), undefined);
  });

  test('プログラムと記録は逃がさない（割れるほうが分かりにくい）', () => {
    // モデルだけが困る。他は全角の道でも読み書きできる。
    assert.equal(isAsciiPath('C:\\Users\\ｕｓｅｒ'), false);
    assert.equal(isAsciiPath('C:\\ProgramData\\AdaptiveAIStudio'), true);
  });
});

describe('bundle の形のまま、この中で読む設定で通す', () => {
  test('組み立てたものに GGUF を置いて doctor が通る', sourceOnly, async () => {
    // 過去の不具合は、**配った形でだけ壊れる**ものに集まっている
    // （入口が丸ごと死ぬ、置き場がずれる、繋ぎ先が埋まらない）。
    // 作業コピーで通ることは、配った形で通ることの証明にならない。
    const { out } = await sharedBundle('here', { nodeHere: true, version: 'here' });

    const { mkdir: mk, writeFile: wf } = await import('node:fs/promises');
    const models = join(out, 'data', 'models');
    await mk(models, { recursive: true });
    await wf(join(models, 'qwen2.5-3b-instruct-q4_k_m.gguf'), 'GGUF');
    const cfg = join(out, 'aas.config.json');
    await wf(cfg, JSON.stringify({ runtime: { kind: 'inproc', modelsDir: models } }));

    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    const got = await run(
      process.execPath,
      [join(out, 'app', 'scripts', 'run.mjs'), 'doctor'],
      {
        env: { ...process.env, AAS_HOME: join(out, 'data'), AAS_CONFIG: cfg, NO_COLOR: '1' },
        timeout: 120_000,
      },
    ).catch((e: { stdout?: string; stderr?: string }) => e);
    // eslint-disable-next-line no-control-regex
    const text = `${got.stdout ?? ''}${got.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');

    assert.match(text, /qwen2\.5-3b-instruct-q4_k_m\.gguf/, '置いた GGUF を見つけていない');
    // 繋ぎ先はこちらで埋める。利用者に書かせない。
    assert.match(text, /この中に立てます/, '繋ぎ先が埋まっていない');
    assert.doesNotMatch(text, /モデルを動かす土台がまだありません/);
  });
});

/**
 * インストール版でも版が言える。
 *
 * bundle は VERSION を製品の根（app の親）に置く。setup.exe はそこから `.portable`
 * だけを消して入れる（残すと data\ が Program Files の隣に出来る）。根の見つけ方が
 * `.portable` 頼みだったので、インストール版では VERSION を見に行かず
 * 「分かりません（git の管理下でもbundle でもありません）」と出ていた（実機の doctor）。
 */
describe('インストール版（.portable 無し、中身が app\\）でも版が読める', () => {
  test('app の親の VERSION を読む', async () => {
    const { currentVersion, describeVersion } = await import('../src/core/version.ts');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const root = await tempDir('aas-installed-');
    await mkdir(join(root, 'app'), { recursive: true });
    await writeFile(join(root, 'VERSION'), '0.12.0-abc1234\r\n', 'utf8');
    const v = await currentVersion(join(root, 'app'));
    assert.equal(v.id, '0.12.0-abc1234');
    assert.equal(v.from, 'bundle の記録');
    assert.equal(v.builtAt, undefined, '.portable が無いので組み立て時刻は分からない');
    assert.match(describeVersion(v), /^0\.12\.0-abc1234（bundle の記録）$/);
  });

  test('中身が app\\ でなければ、親の VERSION は見ない（対）', async () => {
    // クローンが、たまたま VERSION を置いた親の下に在っても、それを版と言わない。
    const { currentVersion } = await import('../src/core/version.ts');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const root = await tempDir('aas-notapp-');
    await mkdir(join(root, 'work'), { recursive: true });
    await writeFile(join(root, 'VERSION'), '9.9.9-nope\r\n', 'utf8');
    const v = await currentVersion(join(root, 'work'));
    assert.notEqual(v.id, '9.9.9-nope');
  });
});


describe('いま居る場所がプログラムの中か', () => {
  test('Windows では、道の大文字と小文字を区別しない', () => {
    assert.equal(insideDir('c:\\program files\\adaptiveaistudio\\app', 'C:\\Program Files\\AdaptiveAIStudio', 'win32'), true);
    assert.equal(insideDir('C:\\Program Files\\AdaptiveAIStudio', 'c:\\program files\\adaptiveaistudio', 'win32'), true);
  });

  test('名前の頭が同じだけの隣は、中ではない', () => {
    assert.equal(insideDir('C:\\AAS2\\work', 'C:\\AAS', 'win32'), false);
    assert.equal(insideDir('/opt/aas2/work', '/opt/aas', 'linux'), false);
  });

  test('Windows 以外は、大文字と小文字を区別する', () => {
    assert.equal(insideDir('/opt/AAS/app', '/opt/aas', 'linux'), false);
    assert.equal(insideDir('/opt/aas/app', '/opt/aas', 'linux'), true);
  });
});

describe('共有のモデルの保存先（C:\\LLM、LLM_HOME）', () => {
  test('Windows は C:\\LLM\\gguf、LLM_HOME があればその下の gguf', async () => {
    const { sharedModelsDir } = await import('../src/core/home.ts');
    assert.equal(sharedModelsDir('win32', {}), 'C:\\LLM\\gguf');
    assert.equal(sharedModelsDir('win32', { SystemDrive: 'D:' }), 'D:\\LLM\\gguf');
    assert.equal(sharedModelsDir('win32', { LLM_HOME: '/x/llm' }), join('/x/llm', 'gguf'));
    assert.equal(sharedModelsDir('linux', { LLM_HOME: '/x/llm' }), join('/x/llm', 'gguf'));
  });

  test('Windows 以外は LLM_HOME が無ければ使わない。テストの中では既定の C:\\LLM を見ない', async () => {
    const { sharedModelsDir } = await import('../src/core/home.ts');
    assert.equal(sharedModelsDir('linux', {}), undefined);
    assert.equal(sharedModelsDir('win32', { AAS_TESTING: '1' }), undefined);
  });

  test('前の保存先にだけモデルがあれば前の保存先、共有の保存先に入ればそちら', async () => {
    const llm = await tempDir('aas-llm-');
    const home = await tempDir('aas-oldhome-');
    const saved = { ...process.env };
    try {
      process.env.AAS_HOME = home;
      delete process.env.AAS_MODELS_DIR;
      process.env.LLM_HOME = llm;
      await mkdir(join(home, 'models'), { recursive: true });
      // どちらにも無い: 共有の保存先（新しく取るのはそこ）
      assert.equal(modelsDir(), join(llm, 'gguf'));
      await writeFile(join(home, 'models', 'old.gguf'), 'GGUF');
      assert.equal(modelsDir(), join(home, 'models'), '前に取ったモデルを見失っている');
      await mkdir(join(llm, 'gguf'), { recursive: true });
      await writeFile(join(llm, 'gguf', 'new.gguf'), 'GGUF');
      assert.equal(modelsDir(), join(llm, 'gguf'));
      // 移ったあと、前の保存先に残ったものは残っていると言う（消さない）
      const { strandedModels, modelPath } = await import('../src/core/home.ts');
      assert.deepEqual(strandedModels(), { dir: join(home, 'models'), names: ['old.gguf'] });
      // 両方を同じ一覧に出し、呼び名のままどちらからでも読める。同じ名前は共有の保存先の方
      await writeFile(join(home, 'models', 'new.gguf'), 'GGUF');
      const { listGguf } = await import('../src/runtime/inproc.ts');
      assert.deepEqual((await listGguf(modelsDir())).map((m) => m.ref), ['new.gguf', 'old.gguf']);
      assert.equal(modelPath(modelsDir(), 'old.gguf'), join(home, 'models', 'old.gguf'));
      assert.equal(modelPath(modelsDir(), 'new.gguf'), join(llm, 'gguf', 'new.gguf'));
      assert.equal(modelPath(modelsDir(), 'none.gguf'), join(llm, 'gguf', 'none.gguf'), '取る先は共有の保存先');
      // 別の置き場を渡されたときは、前の保存先を混ぜない
      const other = await tempDir('aas-other-');
      assert.deepEqual(await listGguf(other), []);
    } finally {
      for (const k of ['AAS_HOME', 'AAS_MODELS_DIR', 'LLM_HOME']) {
        if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      }
    }
  });
});
