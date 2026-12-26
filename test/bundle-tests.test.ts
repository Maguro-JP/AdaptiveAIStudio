/**
 * 変えた試験を、配る形の中でも回す（`scripts/bundle-tests.mjs`）。
 *
 * 作業場にしか無い物を開く試験は、作業場では通り、配る形の中でだけ落ちる。週に一度の回まで見つからなかった（帳簿の B-098）。
 * 配る形を、リポジトリの中に組んでいた間は、試験が呼ぶ git に、囲んでいるリポジトリが答えて通っていた（帳簿の B-099）。
 *
 * 半角だけで空白の無い所に組んでいた間は、道を引用符なしで命令に入れる試験が、配った先（既定の入れ先は `C:\\Program Files`）で
 * だけ落ちた（帳簿の B-103）。
 *
 * どの試験を選ぶかは、渡した並びで見る。変えたファイルの取り方と、組む先の見分けは、一時のリポジトリの本物の git で見る。
 * 組んで回す所は、本物の配る形を、リポジトリの外に組んで見る。組んだ道の形は、中で回る試験の側からも見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { onlyWithGit } from './git-here.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { MAX_PICKED, awkwardName, changedSinceMain, insideRepo, pickTests, placeOutside, plantProgramData, programDataChanges, runInBundle } from '../scripts/bundle-tests.mjs';

const root = join(import.meta.dirname, '..');

/**
 * 配る形に組むのは、作業場（git の clone）からだけ。bundle の中は、もう配る形なので、組まない。
 * 在るかで決めず、bundle であること（一つ上に `.portable`）か、git の clone でないことで決める。
 */
const inBundle = existsSync(join(root, '..', '.portable')) || !existsSync(join(root, '.git'));
const sourceOnly = inBundle ? { skip: '配る形に組むのは作業場からだけなので、bundle では確かめられません' } : {};

/** 組んだ配る形の中で回る試験の題。外の試験が、中の出力から、この題の行を探す。 */
const PROBE = 'この回の配る形と一時の場所は、扱いにくい名前のフォルダの下に在る';

/**
 * 一時のリポジトリ（main と、そこから分かれた work）と、その隣の、リポジトリの外のフォルダ。
 * 利用者の git の設定と、フックから継ぐ GIT_* には頼らない。一時の場所の上に在るリポジトリも、見に行かせない。
 */
async function repo() {
  const box = await tempDir('aas-bt-repo-');
  const cwd = join(box, 'work');
  const outside = join(box, 'outside');
  mkdirSync(join(cwd, 'test'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(box, 'gitconfig'), '');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  Object.assign(env, { GIT_CONFIG_GLOBAL: join(box, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: box });
  const git = (...args: string[]): string => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (file: string, text: string): void => {
    writeFileSync(join(cwd, file), text);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'worker');
  git('config', 'user.email', 'worker');
  for (const name of ['kept', 'edited', 'gone', 'later']) {
    write(`test/${name}.test.ts`, 'a\n');
    git('add', `test/${name}.test.ts`);
  }
  git('commit', '-q', '-m', '最初');
  git('checkout', '-q', '-b', 'work');
  return { cwd, outside, env, git, write };
}

describe('回す試験を選ぶ', () => {
  const files = [
    { name: 'a.test.ts', text: "import { fake } from './fake-server.ts';\n" },
    { name: 'b.test.ts', text: "import { helper } from './helper.ts';\n" },
    { name: 'c.test.ts', text: "import { CHECKS } from '../scripts/take.mjs';\nconst zip = join(here, 'fixtures', 'sample.zip');\n" },
    { name: 'd.test.ts', text: 'const x = 1;\n' },
    { name: 'fake-server.ts', text: 'export const fake = 1;\n' },
    // 部品が部品を読む
    { name: 'helper.ts', text: "import { fake } from './fake-server.ts';\nexport const helper = fake;\n" },
  ];
  const pick = (...changed: string[]) => pickTests(changed, files);

  test('変えた試験そのもの', () => {
    assert.deepEqual(pick('test/d.test.ts', 'test/a.test.ts'), { all: false, names: ['a.test.ts', 'd.test.ts'] });
  });

  test('変えた部品を、直にか、ほかの部品越しに読んでいる試験', () => {
    assert.deepEqual(pick('test/fake-server.ts'), { all: false, names: ['a.test.ts', 'b.test.ts'] });
    assert.deepEqual(pick('test/helper.ts'), { all: false, names: ['b.test.ts'] });
  });

  test('変えた見本と scripts の名前が、中に出てくる試験', () => {
    assert.deepEqual(pick('test/fixtures/sample.zip'), { all: false, names: ['c.test.ts'] });
    assert.deepEqual(pick('scripts/take.mjs'), { all: false, names: ['c.test.ts'] });
  });

  test('配る形に入れる物の一覧を変えたら、全部', () => {
    assert.deepEqual(pick('test/a.test.ts', 'scripts/bundle.mjs'), { all: true, names: [] });
  });

  test('製品のコードと文書だけの変更・今は無い試験の名前では、選ばない（対）', () => {
    assert.deepEqual(pick('src/core/session.ts', 'docs/DECISIONS.md', 'README.md', 'test/gone.test.ts'), { all: false, names: [] });
  });

  test('選んだ数が上限を超えたら、名前を並べずに全部。上限ちょうどなら、並べる', () => {
    const many = Array.from({ length: MAX_PICKED + 1 }, (_, i) => ({ name: `t${String(i).padStart(4, '0')}.test.ts`, text: '' }));
    assert.deepEqual(pickTests(many.map((f) => `test/${f.name}`), many), { all: true, names: [] });
    const fits = pickTests(many.slice(1).map((f) => `test/${f.name}`), many);
    assert.deepEqual([fits.all, fits.names.length], [false, MAX_PICKED]);
  });
});

describe('main との分かれ目から変えたファイル', onlyWithGit, () => {
  test('コミットした分・コミットしていない分・git がまだ持っていない新しいファイルを挙げ、消したファイルと変えていないファイルは挙げない', async () => {
    const r = await repo();
    r.write('test/edited.test.ts', 'b\n');
    r.git('add', 'test/edited.test.ts');
    r.git('rm', '-q', 'test/gone.test.ts');
    r.git('commit', '-q', '-m', '直す');
    r.write('test/later.test.ts', 'b\n');
    r.write('test/new.test.ts', 'a\n');
    assert.deepEqual(changedSinceMain(r.cwd, r.env), ['test/edited.test.ts', 'test/later.test.ts', 'test/new.test.ts']);
  });

  test('main を持っていない所と、git の clone の外では、分からないと返す（呼ぶ側が、全部を回す）', async () => {
    const r = await repo();
    assert.deepEqual(changedSinceMain(r.cwd, r.env), []);
    r.git('branch', '-q', '-D', 'main');
    assert.equal(changedSinceMain(r.cwd, r.env), undefined);
    assert.equal(changedSinceMain(r.outside, r.env), undefined);
  });
});

describe('配る形を組む先', onlyWithGit, () => {
  test('git の clone の中かを見分ける。リポジトリを名指す env を継いでいても、その場所のことを答える', async () => {
    const r = await repo();
    assert.equal(insideRepo(r.cwd, r.env), true);
    assert.equal(insideRepo(join(r.cwd, 'test'), r.env), true);
    assert.equal(insideRepo(r.outside, r.env), false);
    // フックの中では GIT_DIR が立っている。継いだまま訊くと、clone の外でも、中だと答える
    assert.equal(insideRepo(r.outside, { ...r.env, GIT_DIR: join(r.cwd, '.git') }), false);
  });

  test('clone の中の一時の場所には組まず、理由を言う。外なら、作業場ごとに決まった名前で、空にして渡す', async () => {
    const r = await repo();
    const inside = placeOutside(root, 'aas-x', { tmp: r.cwd, env: r.env });
    assert.equal(inside.ok, false);
    assert.match(inside.why, /git の clone の中です/);
    assert.deepEqual(readdirSync(r.cwd).sort(), ['.git', 'test'], 'clone の中に、組む先を作った');

    const first = placeOutside(root, 'aas-x', { tmp: r.outside, env: r.env });
    assert.ok(first.ok, JSON.stringify(first));
    writeFileSync(join(first.out, 'left'), '');
    const again = placeOutside(root, 'aas-x', { tmp: r.outside, env: r.env });
    assert.ok(again.ok);
    assert.equal(again.out, first.out);
    assert.deepEqual(readdirSync(again.out), [], '前の回の中身が残っている');
    const other = placeOutside(join(root, 'elsewhere'), 'aas-x', { tmp: r.outside, env: r.env });
    assert.ok(other.ok);
    assert.notEqual(other.out, first.out);
  });
});

describe('配る形に組んで回す', sourceOnly, () => {
  /** この回の一時の場所に残っている、組んだ物 */
  const left = () => readdirSync(realpathSync.native(tmpdir())).filter((n) => n.startsWith('aas-bundle-tests-'));
  /** 残ってよいのは、消せなかったと言われた場所だけ（Windows で、ほかのプログラムが掴んでいた回） */
  const told = (got: { left?: string }) => (got.left ? [basename(got.left)] : []);

  test('選んだ試験が、リポジトリの外に組んだ配る形の中で回る。済んだら、組んだ物を残さない', { timeout: 300_000 }, () => {
    const got = runInBundle(root, ['node-flags.test.ts'], { quiet: true });
    assert.equal(got.status, 0, got.out.slice(-2000));
    assert.match(got.out, /^# pass [1-9]/m, got.out.slice(-2000));
    assert.match(got.out, /^# fail 0$/m);
    assert.deepEqual(left(), told(got));
  });

  test('**配る形と、試験の一時の場所を、空白（Windows のほかでは、全角も）の入った道に置く。中で回る試験も、その道を見ている**', { timeout: 300_000 }, () => {
    // この試験のファイルを、中で回す。下の「組んだ配る形の道」が、飛ばずに回って通ることを見る
    const got = runInBundle(root, ['bundle-tests.test.ts'], { quiet: true });
    assert.equal(got.status, 0, got.out.slice(-2000));
    for (const place of [got.at?.bundle, got.at?.tmp]) assert.ok(place?.split(/[\\/]/).includes(awkwardName()), `扱いにくい名前のフォルダの下に無い: ${place}`);
    // 結果の行（`ok` か `not ok`）だけを見る。題は、その前の `# Subtest:` の行にも出る
    const probe = got.out.split('\n').filter((line: string) => /^\s*(?:not )?ok \d+ - /.test(line) && line.includes(PROBE));
    assert.equal(probe.length, 1, got.out.slice(-2000));
    assert.match(probe[0]!, /^\s*ok \d+ - /, probe[0]);
    assert.doesNotMatch(probe[0]!, /# SKIP/, '中の試験が、道の形を見ずに飛ばした');
    assert.deepEqual(left(), told(got));
  });

  test('git の無い機械の見立てでは、git を使う試験が、飛ばす手で飛ぶ（Windows では、見立てを作れないと言う）', { timeout: 300_000 }, () => {
    const got = runInBundle(root, ['git-timeout.test.ts'], { quiet: true, noGit: true });
    if (process.platform === 'win32') {
      assert.match(got.skipped ?? '', /Windows では/);
      return;
    }
    assert.equal(got.status, 0, got.out.slice(-2000));
    // 見立てが効いていなければ、試験は飛ばずに回る
    assert.match(got.out, /# SKIP この機械には git が無い/, got.out.slice(-2000));
    assert.match(got.out, /^# fail 0$/m);
    assert.deepEqual(left(), told(got));
  });

  test('当たる試験が無ければ、通ったことにしない', { timeout: 300_000 }, () => {
    const got = runInBundle(root, ['aas-no-such-test-name'], { quiet: true });
    assert.notEqual(got.status, 0);
    assert.match(got.out, /該当する試験がありません/);
    assert.deepEqual(left(), told(got));
  });
});

describe('組んだ配る形の道', () => {
  test('扱いにくい名前には、空白が入る。Windows のほかでは、全角も入る。Windows では、既定の入れ先と同じ名前', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) assert.match(awkwardName(platform), / /, platform);
    assert.match(awkwardName('linux'), /[^\x20-\x7e]/);
    assert.match(awkwardName('darwin'), /[^\x20-\x7e]/);
    assert.equal(awkwardName('win32'), 'Program Files');
  });

  // push の手前の確かめ（scripts/bundle-tests.mjs）が起こした回でだけ見る。入れた先の本物の道の形は、ここでは決められない
  test(PROBE, { skip: process.env.AAS_AWKWARD_PLACE !== '1' && 'push の手前の確かめが組んだ配る形の中でだけ見る' }, () => {
    const name = awkwardName();
    for (const [what, place] of [['この試験のファイル', import.meta.dirname], ['同梱の Node', process.execPath], ['一時の場所', tmpdir()]] as const) {
      assert.ok(place.split(/[\\/]/).includes(name), `${what} の道に、扱いにくい名前のフォルダが無い: ${place}`);
    }
  });
});

describe('ProgramData に見立てた場所（帳簿の B-104）', () => {
  test('置いた物は、取りかけのモデルの形で、片付けが消す古さ（1 時間より古い）にしてある', async () => {
    const dir = join(await tempDir('aas-bt-pd-'), 'ProgramData');
    const kept = plantProgramData(dir);
    assert.deepEqual(Object.keys(kept).sort(), ['AdaptiveAIStudio/models/kept-big.gguf.part', 'AdaptiveAIStudio/models/kept-big.gguf.part.tag', 'AdaptiveAIStudio/models/kept-model.gguf']);
    for (const rel of Object.keys(kept)) assert.ok(Date.now() - statSync(join(dir, rel)).mtimeMs > 60 * 60 * 1000, rel);
    assert.deepEqual(programDataChanges(dir, kept), []);
  });

  test('**消えた・変わった・増えた、のどれも挙げる。読めなければ、読めないと言う**', async () => {
    const dir = join(await tempDir('aas-bt-pd-'), 'ProgramData');
    const kept = plantProgramData(dir);
    const models = join(dir, 'AdaptiveAIStudio', 'models');
    rmSync(join(models, 'kept-big.gguf.part'));
    writeFileSync(join(models, 'kept-model.gguf'), '<!doctype html>');
    writeFileSync(join(models, 'page.gguf'), 'x');
    mkdirSync(join(dir, 'Other'));
    writeFileSync(join(dir, 'Other', 'a.txt'), 'x');
    assert.deepEqual(programDataChanges(dir, kept), [
      '消えた: AdaptiveAIStudio/models/kept-big.gguf.part', '変わった: AdaptiveAIStudio/models/kept-model.gguf',
      '増えた: AdaptiveAIStudio/models/page.gguf', '増えた: Other/a.txt',
    ]);
    rmSync(dir, { recursive: true });
    assert.deepEqual(programDataChanges(dir, kept), [`読めない: ${dir}`]);
  });
});

describe('回す所', () => {
  const read = (name: string) => readFileSync(join(root, 'scripts', name), 'utf8');

  test('push の手前の確かめ（scripts/check.mjs）が、作業場の試験のあと、sweep の前に回し、落ちたら止まる', () => {
    const text = read('check.mjs');
    const tests = text.indexOf("'run-tests.mjs')");
    const bundled = text.indexOf("'bundle-tests.mjs')");
    const sweep = text.indexOf('await sweep()');
    assert.ok(tests > 0 && tests < bundled && bundled < sweep, `${tests} ${bundled} ${sweep}`);
    assert.match(text, /const bundled = run\([^\n]+\);\nif \(bundled !== 0\) process\.exit\(bundled\);/);
  });

  test('配る形の確かめ（scripts/check-bundle.mjs）は、リポジトリの外に組む（中の dist に組まない）', () => {
    const text = read('check-bundle.mjs');
    assert.match(text, /placeOutside\(root, 'aas-check-bundle'\)/);
    assert.doesNotMatch(text, /join\(root, 'dist'/);
  });

  test('配る形の確かめは、扱いにくい名前のフォルダの下に組み、試験の一時の場所も同じ形にして、ProgramData に見立てた場所が変わらないことを見る', () => {
    const text = read('check-bundle.mjs');
    assert.match(text, /const far = join\(place\.out, awkwardName\(\)\);\nconst out = join\(far, 'bundle'\);\nconst tmp = join\(far, 'tmp'\);/);
    assert.match(text, /testEnv\.TMPDIR = tmp; testEnv\.TMP = tmp; testEnv\.TEMP = tmp;/);
    const planted = text.indexOf('const kept = plantProgramData(programData);');
    const ran = text.indexOf("await run(node, [join(app, 'scripts', 'run-tests.mjs')], { cwd: app, env: testEnv });");
    const looked = text.indexOf('const touched = programDataChanges(programData, kept);');
    assert.ok(planted > 0 && planted < ran && ran < looked, `${planted} ${ran} ${looked}`);
    assert.match(text, /if \(touched\.length > 0\) \{\n[^\n]+\n  process\.exit\(1\);\n\}/);
  });
});
