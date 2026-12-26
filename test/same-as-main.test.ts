/**
 * 押すツリーが外の main と同じなら、push の手前の確かめを飛ばす（`scripts/same-as-main.mjs`）。
 *
 * 飛ばしてよいのは「外に新しく出るものが無い」ときだけ。飛ばしすぎると、確かめていない
 * ものが外に出る。**飛ばさない側の形を、飛ばす側と同じだけ見る。**
 * フックが本当に飛ばす・飛ばさないは `test/pushed-tree.test.ts` で見る。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { onlyWithGit } from './git-here.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { sameAsMain, SKIP_EXIT } from '../scripts/same-as-main.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';

const M = 'm'.repeat(40);
const X = 'x'.repeat(40);

describe('main と同じツリーなら飛ばす', () => {
  test('押すブランチのツリーが全部 main と同じなら、理由を言って飛ばす', () => {
    const why = sameAsMain({ trees: [M], mainTree: M, other: false, remote: 'origin' });
    assert.ok(why, '飛ばしていない');
    assert.match(why, /origin\/main と同じ/);
    assert.match(why, /mmmmmmm/, `どのツリーかを言っていない: ${why}`);
  });

  test('一つでも違えば飛ばさない', () => {
    assert.equal(sameAsMain({ trees: [M, X], mainTree: M, other: false, remote: 'origin' }), undefined);
    assert.equal(sameAsMain({ trees: [X], mainTree: M, other: false, remote: 'origin' }), undefined);
  });

  test('タグなど、ブランチ以外が混ざれば飛ばさない（release の合図になる）', () => {
    assert.equal(sameAsMain({ trees: [M], mainTree: M, other: true, remote: 'origin' }), undefined);
  });

  test('比べる相手（手元の main）が無ければ飛ばさない。押すブランチが無くても飛ばさない', () => {
    assert.equal(sameAsMain({ trees: [M], mainTree: undefined, other: false, remote: 'origin' }), undefined);
    assert.equal(sameAsMain({ trees: [], mainTree: M, other: false, remote: 'origin' }), undefined);
  });
});

/** squash マージのあと、残りのコミットを main の上に載せ直して押す形。中身は押す先に既に在り、変わるのは履歴だけ。 */
describe('押す先に今在るコミットと同じツリーなら飛ばす', () => {
  const T = 't'.repeat(40);
  const at = (trees: string[], there: (string | undefined)[], over: Record<string, unknown> = {}): string | undefined =>
    sameAsMain({ trees, there, mainTree: M, other: false, remote: 'origin', ...over });

  test('押す先と同じなら、押す先と同じだと言って飛ばす。main が手元に無くても飛ばす', () => {
    for (const over of [{}, { mainTree: undefined }]) {
      const why = at([T], [T], over);
      assert.ok(why, '飛ばしていない');
      assert.match(why, /押す先に今在るコミットと同じ/);
      assert.doesNotMatch(why, /origin\/main/, `main とは違うのに、main と同じと言った: ${why}`);
    }
  });

  test('片方が main、片方が押す先と同じなら、両方を言って飛ばす', () => {
    const why = at([M, T], [X, T]);
    assert.ok(why, '飛ばしていない');
    assert.match(why, /origin\/main と同じ/);
    assert.match(why, /押す先に今在るコミットと同じ/);
  });

  test('1 本だけ違う・タグが混ざる・押す先が読めない・比べる相手が無いなら、飛ばさない', () => {
    assert.equal(at([T, X], [T, T]), undefined, '1 本は、main とも押す先とも違う');
    assert.equal(at([X, T], [T, X]), undefined, 'ほかのブランチの押す先と同じでも、自分の押す先とは違う');
    assert.equal(at([T], [T], { other: true }), undefined, 'タグが混ざっている');
    assert.equal(at([T], [undefined]), undefined, 'main と違い、押す先も読めない（まだ無い）');
    assert.equal(at([T], [undefined], { mainTree: undefined }), undefined, 'main も押す先も無い');
  });

  test('main と同じツリーなら、押す先が読めなくても飛ばす（外に新しく出るものは無い。前からの動きを変えない）', () => {
    const why = at([M], [undefined]);
    assert.ok(why, '押す先が読めないだけで、main と同じツリーを確かめた');
    assert.match(why, /origin\/main と同じ/);
  });
});

describe('フックから起こしたとき', onlyWithGit, () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'same-as-main.mjs');
  /** origin/main を自分で置いた仮のリポジトリ。走らせる場所の clone に頼らない */
  async function repo(): Promise<{ cwd: string; head: string }> {
    const cwd = await tempDir('aas-same-as-main-repo-');
    const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    git('add', '-A');
    git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    return { cwd, head: git('rev-parse', 'HEAD') };
  }
  const run = (path: string, cwd: string, rev: string): number | null =>
    spawnSync(process.execPath, [path, 'origin', '0', rev], { cwd, encoding: 'utf8' }).status;

  test('**飛ばす合図は 10。0 は飛ばす合図にしない**（何もせずに 0 で終わったものを「飛ばす」と読まない）', async () => {
    const { cwd, head } = await repo();
    assert.notEqual(SKIP_EXIT, 0);
    assert.equal(run(script, cwd, head), SKIP_EXIT);
    assert.equal(run(script, cwd, '0'.repeat(40)), 3, '読めないものを飛ばした');
    // 押す先が全部 0 は「まだ無いブランチ」、手元に無い sha は「読めない」。取り違えると、知らないコミットの上書きを飛ばす
    assert.equal(run(script, cwd, `${head}:${'0'.repeat(40)}`), SKIP_EXIT);
    assert.equal(run(script, cwd, `${head}:${'1'.repeat(40)}`), SKIP_EXIT, 'main と同じツリーなのに、押す先が読めないだけで確かめた');
    // main と違うツリーは、押す先と同じときだけ飛ばす。読めない押す先とは比べられない
    const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const commit = (text: string): string => {
      writeFileSync(join(cwd, 'b.txt'), text);
      git('add', '-A');
      git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', text.trim());
      return git('rev-parse', 'HEAD');
    };
    const there = commit('b\n');
    const rebuilt = git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit-tree', `${there}^{tree}`, '-p', head, '-m', '作り直した');
    assert.equal(run(script, cwd, `${rebuilt}:${there}`), SKIP_EXIT, '押す先と同じツリーなのに確かめた');
    assert.equal(run(script, cwd, `${rebuilt}:${'1'.repeat(40)}`), 3, 'main と違い、押す先も読めないのに飛ばした');
    assert.equal(run(script, cwd, `${rebuilt}:${head}`), 3, '押す先とツリーが違うのに飛ばした');
  });

  test('**リンクを通した道から起こしても、判定を走らせる**（前は一致せずに何もせず 0 で終わった）', async () => {
    const { cwd, head } = await repo();
    const dir = await tempDir('aas-same-as-main-link-');
    symlinkSync(dirname(script), join(dir, 'scripts'), 'junction');
    assert.equal(run(join(dir, 'scripts', 'same-as-main.mjs'), cwd, head), SKIP_EXIT);
  });
});
