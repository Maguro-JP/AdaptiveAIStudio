/**
 * 確かめたワークツリーと、押すワークツリーが同じか。
 *
 * pre-push が見るのは**いまの作業のワークツリー**で、押されるのは git が push の時点で
 * 読み直した ref の先。同じだと思い込んでいたが、違う。10 分の確かめが試験の段を
 * 終えたあと、その裏で次の作業を commit した。確かめは前のワークツリーを見たまま
 * 「通りました」と言い、push は新しい commit を出した。
 * **一度も試験を通っていないものが、通った顔で外に出た。**
 *
 * 判断そのもの（`pushedTree`）と、**フックが本当に止めるところ**の両方を見る。
 * 前に同じ形のものを足したときは判断だけを試験にして、フックの側は手で押して
 * 確かめた。手で押した回は、別のファイルを巻き込んで**確かめたつもりになった**。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, copyFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname, delimiter } from 'node:path';
import { tempDir } from './tmp.ts';
// @ts-expect-error 型定義を置かない開発用の script。ここだけ読む。
import { pushedTree } from '../scripts/pushed-tree.mjs';

const ZERO = '0'.repeat(40);
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const clean = (head: string) => ({ head, dirty: [] as string[] });

/**
 * フックを見る試験だけに付ける条件。
 *
 * `.githooks/` は作業場にだけ在り、bundle には入れない（利用者の手元で push はしない）。
 * bundle の中で走らせると、写す元が無くて落ちる。それは嘘の赤なので、飛ばしてそう言う。
 * 判断そのもの（`pushedTree`）の試験は、どこでも走らせる。
 *
 * **フックが在るかで決めない。**それだと作業場でフックを消したとき、フックを守る
 * 試験が落ちる代わりに黙って飛ぶ。bundle であること（一つ上に `.portable` が在る）か、git の
 * クローンでないことで決める。
 */
const inBundle = existsSync(join(import.meta.dirname, '..', '..', '.portable'))
  || !existsSync(join(import.meta.dirname, '..', '.git'));
const sourceOnly = inBundle
  ? { skip: 'フックは作業場にしか無いので、bundle では確かめられません' }
  : {};

describe('確かめたワークツリーと、押すワークツリー', () => {
  test('同じなら通す', () => {
    assert.equal(pushedTree({ sending: A, before: clean(A), after: clean(A) }), undefined);
  });

  test('**確かめている間に HEAD が動いたら止める**', () => {
    // 実際に起きたずれ方。確かめは A を見て、push は B を出した。
    const why = pushedTree({ sending: A, before: clean(A), after: clean(B) });
    assert.ok(why, '止めていない');
    assert.match(why, /動きました/);
    assert.match(why, /aaaaaaa/, `どのワークツリーを確かめたのかを言っていない: ${why}`);
    assert.match(why, /bbbbbbb/, `何が出るのかを言っていない: ${why}`);
  });

  test('commit していない直しがあれば止める', () => {
    const why = pushedTree({
      sending: A, before: { head: A, dirty: [' M src/a.ts'] }, after: clean(A),
    });
    assert.ok(why, '止めていない');
    assert.match(why, /src\/a\.ts/, `何が汚れているのかを言っていない: ${why}`);
    assert.match(why, /stash|commit/, `どうすればよいかを言っていない: ${why}`);
  });

  test('押す先が、いま出ている HEAD と違えば止める', () => {
    const why = pushedTree({ sending: B, before: clean(A), after: clean(A) });
    assert.ok(why, '止めていない');
    assert.match(why, /違います/);
  });

  test('確かめている間に汚れたら止める', () => {
    const why = pushedTree({
      sending: A, before: clean(A), after: { head: A, dirty: ['?? src/b.ts'] },
    });
    assert.ok(why, '止めていない');
    assert.match(why, /src\/b\.ts/);
  });

  test('押す先が突き合わせられないときは、突き合わせだけ飛ばす', () => {
    /*
     * タグを押すときの sha は commit ではないので、HEAD と比べると必ず食い違う。
     * 突き合わせは飛ばすが、**汚れているか・動いたかは見る**（確かめるワークツリーは同じ）。
     */
    assert.equal(pushedTree({ sending: '', before: clean(A), after: clean(A) }), undefined);
    assert.equal(pushedTree({ sending: ZERO, before: clean(A), after: clean(A) }), undefined);

    const dirty = pushedTree({ sending: '', before: { head: A, dirty: [' M x'] }, after: clean(A) });
    assert.ok(dirty, '汚れているのに通した');
    const moved = pushedTree({ sending: '', before: clean(A), after: clean(B) });
    assert.ok(moved, '動いたのに通した');
  });

  test('汚れが多いときは切る。全部並べると一行目が流れる', () => {
    const dirty = Array.from({ length: 30 }, (_, i) => ` M src/f${i}.ts`);
    const why = pushedTree({ sending: A, before: { head: A, dirty }, after: clean(A) });
    assert.ok(why);
    assert.match(why, /ほか 20 件/);
    assert.ok(why.split('\n').length < 20, `長すぎます: ${why.split('\n').length} 行`);
  });
});

/** 使い捨ての repository を組む。押す先も、フックも、確かめの代役も置く。 */
async function sandbox(check: string): Promise<{ work: string; remote: string; ran: string }> {
  const base = await tempDir('aas-pushed-tree-');
  const remote = join(base, 'remote.git');
  const work = join(base, 'work');
  const here = join(import.meta.dirname, '..');

  execFileSync('git', ['init', '--bare', '-q', remote]);
  await mkdir(join(work, 'scripts'), { recursive: true });
  await mkdir(join(work, '.githooks'), { recursive: true });
  await mkdir(join(work, 'src'), { recursive: true });

  /*
   * scripts/ は**丸ごと**写す。名前を並べていたら、`git-tree.mjs` を切り出した
   * ときに写し漏れて 7 件落ちた。フックが呼ぶ物の依存まで数え上げるのは、
   * 足すたびに漏れる形。並べずに全部持っていく。
   */
  for (const f of await readdir(join(here, 'scripts'))) {
    if (f.endsWith('.mjs')) await copyFile(join(here, 'scripts', f), join(work, 'scripts', f));
  }
  await copyFile(join(here, '.githooks', 'pre-push'), join(work, '.githooks', 'pre-push'));
  /*
   * 確かめの代役。10 分の本物は回せないので、同じ場所で同じことをする物を置く。
   * **走ったことが分かる形**にしておく（走らせずに止めたかを見るため）。
   *
   * マーカーは作業のワークツリーの**外**へ置く。中に置くと、それ自体が「汚れ」として数えられて
   * 通る回まで止まる（実際に止めた）。
   */
  const ran = join(base, 'ran.txt');
  await writeFile(join(work, 'scripts', 'check.mjs'),
    "import { writeFileSync } from 'node:fs';\n"
    + `writeFileSync(${JSON.stringify(ran)}, 'ran');\n` + check);
  await writeFile(join(work, 'src', 'a.ts'), 'export const a = 1;\n');

  const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('config', 'core.hooksPath', '.githooks');
  git('remote', 'add', 'origin', remote);
  git('add', '-A');
  git('commit', '-q', '-m', '最初のコミット');
  return { work, remote, ran };
}

/** `node` を PATH に載せた env。フックは `node` と書いて呼ぶ。 */
function hookEnv(): NodeJS.ProcessEnv {
  // 区切りは `delimiter`（Windows は `;`）。名前も元の綴り（Windows は `Path`）に合わせる。
  // `PATH` を別に足すと二つ並び、子へはどちらか一方しか渡らない。
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...process.env, [key]: `${dirname(process.execPath)}${delimiter}${process.env[key] ?? ''}` };
}

/** 押してみる。止まったかどうかと、出てきた文を返す。 */
function push(work: string, args: string[] = ['-u', 'origin', 'main']): { ok: boolean; text: string } {
  const env = hookEnv();
  try {
    const out = execFileSync('git', ['push', ...args],
      { cwd: work, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, text: out };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, text: `${err.stdout ?? ''}\n${err.stderr ?? ''}` };
  }
}

describe('フックが、本当に止める', sourceOnly, () => {
  test('確かめが通って、ワークツリーが動いていなければ押せる', async () => {
    const { work, ran } = await sandbox('process.exit(0);\n');
    const r = push(work);
    assert.equal(r.ok, true, `押せていない: ${r.text}`);
    assert.equal(existsSync(ran), true, '確かめが走っていない');
  });

  test('**確かめの最中に HEAD が動いたら、押さない**', async () => {
    /*
     * 実際のずれ方をそのまま作る。確かめ（の代役）が走っている間に commit する。
     * 本物は 10 分かかるので、その間に別の作業を commit できる。
     */
    const { work, ran } = await sandbox(
      "import { execFileSync } from 'node:child_process';\n"
      + "const at = new URL('../src/b.ts', import.meta.url);\n"
      + "writeFileSync(at, 'export const b = 2;\\n');\n"
      // `.pathname` は Windows で `/C:/Users/...` になり、cwd として無い道なので git を起こせない（ENOENT）
      + "import { fileURLToPath } from 'node:url';\n"
      + "const cwd = fileURLToPath(new URL('..', import.meta.url));\n"
      + "execFileSync('git', ['add', '-A'], { cwd });\n"
      + "execFileSync('git', ['commit', '-q', '-m', '確かめの裏で入れた'], { cwd });\n"
      + 'process.exit(0);\n');
    const r = push(work);
    assert.equal(existsSync(ran), true, '確かめが走っていない');
    assert.equal(r.ok, false, `押せてしまった: ${r.text}`);
    assert.match(r.text, /動きました/, `理由を言っていない: ${r.text}`);
  });

  test('**汚れているなら、確かめを走らせる前に止める**', async () => {
    // 10 分待たせてから「汚れています」と言わない。
    const { work, ran } = await sandbox('process.exit(0);\n');
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 2;\n');
    const r = push(work);
    assert.equal(r.ok, false, `押せてしまった: ${r.text}`);
    assert.match(r.text, /commit していない/, `理由を言っていない: ${r.text}`);
    assert.equal(existsSync(ran), false, '確かめを走らせてしまった（待たせている）');
  });

  test('確かめの最中に汚れたら、押さない', async () => {
    const { work } = await sandbox(
      "writeFileSync(new URL('../src/a.ts', import.meta.url), 'export const a = 3;\\n');\n"
      + 'process.exit(0);\n');
    const r = push(work);
    assert.equal(r.ok, false, `押せてしまった: ${r.text}`);
    assert.match(r.text, /直しができました|直しが/, `理由を言っていない: ${r.text}`);
  });

  test('**タグは押せる（release の道を塞がない）**', async () => {
    /*
     * `v*` のタグを押すと release.yml が動く。タグの sha は commit ではないので、
     * HEAD と突き合わせると**必ず食い違って、配る道が丸ごと塞がる。**
     * 突き合わせを飛ばしていることを、ここで押さえる。
     */
    const { work } = await sandbox('process.exit(0);\n');
    execFileSync('git', ['tag', 'v0.0.1'], { cwd: work });
    const r = push(work, ['origin', 'v0.0.1']);
    assert.equal(r.ok, true, `タグが押せない: ${r.text}`);
  });

  test('タグでも、汚れていれば止める（対）', async () => {
    // 飛ばすのは突き合わせだけ。確かめるワークツリーが汚れていることは、タグでも同じ。
    const { work } = await sandbox('process.exit(0);\n');
    execFileSync('git', ['tag', 'v0.0.2'], { cwd: work });
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 9;\n');
    const r = push(work, ['origin', 'v0.0.2']);
    assert.equal(r.ok, false, `押せてしまった: ${r.text}`);
    assert.match(r.text, /commit していない/);
  });

  test('ブランチを消す push は、汚れていても通す（対）', async () => {
    /*
     * 消す push はワークツリーを運んでいない。確かめようがないので、汚れを理由に止めない。
     * ここで止めると、手元に直しがある間は片付けができなくなる。
     */
    const { work } = await sandbox('process.exit(0);\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
    git('branch', 'gone');
    assert.equal(push(work, ['origin', 'gone']).ok, true);
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 8;\n');
    const r = push(work, ['origin', ':gone']);
    assert.equal(r.ok, true, `消せない: ${r.text}`);
  });

  test('**押すツリーが外の main と同じなら、確かめを走らせずに押せる**', async () => {
    // マージの後に作業のブランチを main へ合わせ直す push。外に新しいものは出ない。
    const { work, ran } = await sandbox('process.exit(1);\n');   // 走れば落ちる代役
    // 先に main を外へ出しておく（確かめを走らせない形で。ここは手順の準備）。
    execFileSync('git', ['push', '-q', '--no-verify', '-u', 'origin', 'main'], { cwd: work });
    execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: work });
    const r = push(work, ['-u', 'origin', 'feature']);
    assert.equal(r.ok, true, `押せていない: ${r.text}`);
    assert.match(r.text, /origin\/main と同じ/, `飛ばした理由を言っていない: ${r.text}`);
    assert.equal(existsSync(ran), false, '外に新しいものが無いのに確かめを走らせた');
  });

  test('**main に文書だけの更新が入った後の合わせ直しも、文書だけの push として止めない**', async () => {
    // スキルの更新（.claude/ だけ）が main に入った後、作業のブランチを main へ合わせ直して押す形。
    // 前のブランチとの差は文書だけだが、押すツリーは外の main と同じなので、外に新しいものは出ない。
    const { work, ran } = await sandbox('process.exit(1);\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
    git('push', '-q', '--no-verify', '-u', 'origin', 'main');
    git('checkout', '-q', '-b', 'feature');
    git('push', '-q', '--no-verify', '-u', 'origin', 'feature');
    git('checkout', '-q', 'main');
    await writeFile(join(work, 'README.md'), '# 更新\n');
    git('add', '-A');
    git('commit', '-q', '-m', '文書だけ');
    git('push', '-q', '--no-verify', 'origin', 'main');
    git('checkout', '-q', '-B', 'feature', 'main');
    const r = push(work, ['--force-with-lease', 'origin', 'feature']);
    assert.equal(r.ok, true, `押せていない（文書だけの push として止めた？）: ${r.text}`);
    assert.match(r.text, /origin\/main と同じ/, `飛ばした理由を言っていない: ${r.text}`);
    assert.equal(existsSync(ran), false, '外に新しいものが無いのに確かめを走らせた');
  });

  test('main と一つでも違えば、これまでどおり確かめる（対）', async () => {
    const { work, ran } = await sandbox('process.exit(0);\n');
    execFileSync('git', ['push', '-q', '--no-verify', '-u', 'origin', 'main'], { cwd: work });
    execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: work });
    await writeFile(join(work, 'src', 'b.ts'), 'export const b = 2;\n');
    execFileSync('git', ['add', '-A'], { cwd: work });
    execFileSync('git', ['commit', '-q', '-m', '足した'], { cwd: work });
    const r = push(work, ['-u', 'origin', 'feature']);
    assert.equal(r.ok, true, `押せていない: ${r.text}`);
    assert.equal(existsSync(ran), true, 'main と違うのに確かめを飛ばした');
  });

  test('**履歴だけを作り直した push は、確かめを走らせずに押せる。中身も変われば確かめる（対）**', async () => {
    // squash マージのあと、まだ main に入っていないコミットを main の上に載せ直して押す形。
    const { work, ran } = await sandbox('process.exit(0);\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
    const commit = async (file: string, message: string): Promise<void> => {
      await writeFile(join(work, 'src', file), `// ${message}\n`);
      git('add', '--', `src/${file}`);
      git('commit', '-q', '-m', message);
    };
    git('push', '-q', '--no-verify', '-u', 'origin', 'main');
    git('checkout', '-q', '-b', 'feature');
    await commit('b.ts', 'マージされる分');
    const merged = git('rev-parse', 'HEAD').trim();
    await commit('c.ts', 'まだの分');
    git('push', '-q', '--no-verify', 'origin', 'feature');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--squash', merged);
    git('commit', '-q', '-m', 'squash');
    git('push', '-q', '--no-verify', 'origin', 'main');
    git('checkout', '-q', 'feature');
    git('rebase', '-q', '--onto', 'main', merged);

    const r = push(work, ['--force-with-lease', 'origin', 'feature']);
    assert.equal(r.ok, true, `押せていない: ${r.text}`);
    assert.match(r.text, /押す先に今在るコミットと同じ/, `飛ばした理由を言っていない: ${r.text}`);
    assert.equal(existsSync(ran), false, '変わったのは履歴だけなのに確かめを走らせた');

    await writeFile(join(work, 'src', 'c.ts'), '// 直した\n');
    git('commit', '-q', '--amend', '-am', 'まだの分を直した');
    const changed = push(work, ['--force-with-lease', 'origin', 'feature']);
    assert.equal(changed.ok, true, `押せていない: ${changed.text}`);
    assert.equal(existsSync(ran), true, '中身が変わったのに確かめを飛ばした');
  });

  test('**ブランチをタグとして押すときは、main と同じツリーでも確かめる**', async () => {
    // 手元ではブランチでも、外ではタグ（release の合図）になる。
    const { work, ran } = await sandbox('process.exit(0);\n');
    execFileSync('git', ['push', '-q', '--no-verify', '-u', 'origin', 'main'], { cwd: work });
    execFileSync('git', ['branch', 'feature'], { cwd: work });
    const r = push(work, ['origin', 'feature:refs/tags/v9.9.9']);
    assert.equal(r.ok, true, `押せていない: ${r.text}`);
    assert.doesNotMatch(r.text, /origin\/main と同じ/, `タグなのに飛ばした: ${r.text}`);
    assert.equal(existsSync(ran), true, 'タグとして押すのに確かめを飛ばした');
  });

  test('**式で押しても（`HEAD~1:main`）、いま出ている HEAD と見比べる**', async () => {
    // 手元の ref が refs/heads/* のときだけ sha を拾っていたので、式で押すと見比べずに、確かめていない commit が出た
    const { work } = await sandbox('process.exit(0);\n');
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 2;\n');
    execFileSync('git', ['commit', '-q', '-am', '二つ目'], { cwd: work });
    const r = push(work, ['origin', 'HEAD~1:refs/heads/main']);
    assert.equal(r.ok, false, `確かめていない commit を押せてしまった: ${r.text}`);
    assert.match(r.text, /違います/, `理由を言っていない: ${r.text}`);
  });

  test('**二本まとめて押すときは、どちらの sha も見比べる**', async () => {
    // 最後の一本しか見ていなかったので、先に並んだ方は確かめずに出た
    const { work } = await sandbox('process.exit(0);\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
    git('branch', 'old');
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 2;\n');
    git('commit', '-q', '-am', '二つ目');
    // 並びを両方試す（どちらが最後に来ても止まること）
    for (const order of [['old', 'main'], ['main', 'old']]) {
      const r = push(work, ['origin', ...order]);
      assert.equal(r.ok, false, `${order.join(' ')} で押せてしまった: ${r.text}`);
      assert.match(r.text, /違います/, `理由を言っていない: ${r.text}`);
    }
  });

  test('確かめが落ちたら、もちろん押さない（対）', async () => {
    const { work } = await sandbox('process.exit(1);\n');
    const r = push(work);
    assert.equal(r.ok, false, `押せてしまった: ${r.text}`);
  });
});

/**
 * 引き継ぎと連絡の専用のブランチ（claude/handoff-talk）への push。
 *
 * 文書だけの push として止まり、引き継ぎが外に出ないままだった。通しすぎると、確かめていないコードが
 * 似た名前のブランチやタグで外に出るので、通さない側の形も同じだけ見る。
 */
describe('引き継ぎと連絡の専用のブランチ', sourceOnly, () => {
  const TALK = 'refs/heads/claude/handoff-talk';

  test('**専用のブランチだけなら確かめずに通し、ほかが混ざるか名前が違えば確かめる**', async () => {
    const { work, ran } = await sandbox('process.exit(0);\n');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
    /** git がフックに渡すのと同じ形で、押す先を並べて渡す。 */
    const hook = async (...refs: [local: string, remote: string][]) => {
      await rm(ran, { force: true });
      const input = refs.map(([local, remote]) => `${local} ${head} ${remote} ${ZERO}\n`).join('');
      const got = spawnSync('sh', ['.githooks/pre-push', 'origin', 'x'], { cwd: work, input, encoding: 'utf8', env: hookEnv() });
      assert.equal(got.status, 0, `${input}${got.stdout}${got.stderr}`);
      return { text: got.stdout, checked: existsSync(ran) };
    };

    for (const local of ['refs/handoff-talk/local', head]) {
      const got = await hook([local, TALK]);
      assert.equal(got.checked, false, `${local} から押したら、確かめを走らせた`);
      assert.match(got.text, /claude\/handoff-talk/, `何を通したかを言っていない: ${got.text}`);
      assert.doesNotMatch(got.text, /wip\//, `wip/ と取り違えた: ${got.text}`);
    }

    const wip = await hook(['refs/heads/wip/a', 'refs/heads/wip/a']);
    assert.equal(wip.checked, false, 'wip/ だけの push で、確かめを走らせた');
    assert.match(wip.text, /wip\/ のブランチなので、確かめずに通します/);

    const mixed: [string, string][][] = [
      [['refs/handoff-talk/local', TALK], ['refs/heads/main', 'refs/heads/main']],
      [['refs/heads/main', 'refs/heads/main'], ['refs/handoff-talk/local', TALK]],
      [['refs/handoff-talk/local', TALK], ['refs/heads/wip/a', 'refs/heads/wip/a']],
      [['refs/handoff-talk/local', TALK], ['refs/tags/v1', 'refs/tags/v1']],
      [['refs/heads/main', `${TALK}-2`]],
      [['refs/heads/main', `${TALK}x`]],
      [['refs/heads/main', `${TALK}/x`]],
      [['refs/tags/claude/handoff-talk', 'refs/tags/claude/handoff-talk']],
    ];
    for (const refs of mixed) {
      assert.equal((await hook(...refs)).checked, true, `確かめずに通した: ${refs.map((r) => r[1]).join(' と ')}`);
    }
  });

  test('**本当に押せる。前に送った引き継ぎに文書を足した push も止めない**', async () => {
    const { work, remote, ran } = await sandbox('process.exit(1);\n');   // 走れば落ちる代役
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
    // スキルと同じく、作業のワークツリーに触らずに refs/handoff-talk/local を進める
    const add = (text: string, ...parent: string[]): string => {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: work, input: text, encoding: 'utf8' }).trim();
      const tree = execFileSync('git', ['mktree'], { cwd: work, input: `100644 blob ${blob}\ta.md\n`, encoding: 'utf8' }).trim();
      const commit = git('commit-tree', tree, '-m', '引き継ぎ', ...parent.flatMap((p) => ['-p', p]));
      git('update-ref', 'refs/handoff-talk/local', commit);
      return commit;
    };
    const first = add('一通目\n');
    const one = push(work, ['origin', `refs/handoff-talk/local:${TALK}`]);
    assert.equal(one.ok, true, `一通目が押せない: ${one.text}`);
    const second = add('二通目\n', first);
    const two = push(work, ['origin', `refs/handoff-talk/local:${TALK}`]);
    assert.equal(two.ok, true, `文書だけの push として止めた？: ${two.text}`);
    assert.equal(execFileSync('git', ['rev-parse', TALK], { cwd: remote, encoding: 'utf8' }).trim(), second);
    assert.equal(existsSync(ran), false, '確かめを走らせた');
  });
});

/** 先頭のコミットに CI を飛ばす合図が在ると、押した回も PR を開いた回も起きず、コードが確かめられないまま載る。 */
describe('CI を飛ばす合図の付いた先頭', sourceOnly, () => {
  /** main を外へ出し、作業のブランチに移った所から始める。 */
  async function started(): Promise<{ work: string; ran: string; commit: (file: string, message: string) => Promise<void>; git: (...a: string[]) => string }> {
    const { work, ran } = await sandbox('process.exit(0);\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8' });
    git('push', '-q', '--no-verify', '-u', 'origin', 'main');
    git('checkout', '-q', '-b', 'feature');
    const commit = async (file: string, message: string): Promise<void> => {
      await mkdir(dirname(join(work, file)), { recursive: true });
      await writeFile(join(work, file), `${message}\n`);
      git('add', '--', file);
      git('commit', '-q', '-m', message);
    };
    return { work, ran, commit, git };
  }

  test('**コードの後ろに合図の付いた報告を積んで押すと、まだ無いブランチでも、在るブランチでも止める**', async () => {
    const { work, ran, commit, git } = await started();
    await commit('src/b.ts', '足した');
    await commit('docs/a.md', '報告 [skip ci]');
    const fresh = push(work, ['origin', 'feature']);
    assert.equal(fresh.ok, false, `まだ無いブランチで押せてしまった: ${fresh.text}`);
    assert.match(fresh.text, /CI が起きず/, `理由を言っていない: ${fresh.text}`);

    git('push', '-q', '--no-verify', 'origin', 'main:refs/heads/feature');
    const there = push(work, ['origin', 'feature']);
    assert.equal(there.ok, false, `在るブランチで押せてしまった: ${there.text}`);
    assert.match(there.text, /CI が起きず/, `理由を言っていない: ${there.text}`);
    assert.equal(existsSync(ran), false, '止めるのに、先に確かめを走らせた（待たせている）');

    // 言った通り道（コードのコミットを最後に置く）で、本当に押せる
    await commit('src/c.ts', 'もう一つ足した');
    const last = push(work, ['origin', 'feature']);
    assert.equal(last.ok, true, `通り道で押せない: ${last.text}`);
  });

  test('**main を取り込んだあとに、合図の付いた文書だけを積む push は止めない。自分のコードも一緒なら止める（対）**', async () => {
    // 前の先頭との差分には main のコードが混ざる。それは main に在る中身そのままで、この push が新しく出すものではない
    const { work, commit, git } = await started();
    await commit('src/b.ts', '足した');
    const first = push(work, ['origin', 'feature']);
    assert.equal(first.ok, true, `合図の無いコードが押せない: ${first.text}`);
    git('checkout', '-q', 'main');
    await commit('src/other.ts', 'ほかの人のコード');
    git('push', '-q', '--no-verify', 'origin', 'main');
    git('checkout', '-q', 'feature');
    git('merge', '-q', '--no-edit', 'origin/main');
    await commit('docs/a.md', '報告 [skip ci]');
    const merged = push(work, ['origin', 'feature']);
    assert.equal(merged.ok, true, `main から来たコードを、この push のコードと読んで止めた: ${merged.text}`);

    await commit('src/c.ts', '自分のコード');
    await commit('docs/b.md', '報告 2 [skip ci]');
    const mine = push(work, ['origin', 'feature']);
    assert.equal(mine.ok, false, `自分のコードが、合図の付いた先頭で押せてしまった: ${mine.text}`);
    assert.match(mine.text, /src\/c\.ts/, `どのコードかを言っていない: ${mine.text}`);
    assert.doesNotMatch(mine.text, /src\/other\.ts/, `main のコードを数えた: ${mine.text}`);
  });

  test('**main と自分の両方が変えたファイルは、取り込んだ結果が新しい中身なので止める**', async () => {
    const { work, commit, git } = await started();
    await commit('src/b.ts', '自分の版');
    assert.equal(push(work, ['origin', 'feature']).ok, true);
    git('checkout', '-q', 'main');
    await commit('src/b.ts', 'main の版');
    git('push', '-q', '--no-verify', 'origin', 'main');
    git('checkout', '-q', 'feature');
    // 衝突を自分の側で解いた形。出来た中身は、前の先頭とも main とも違う
    spawnSync('git', ['merge', '-q', '--no-edit', 'origin/main'], { cwd: work });
    await writeFile(join(work, 'src', 'b.ts'), '解いた版\n');
    git('add', '--', 'src/b.ts');
    git('commit', '-q', '-m', '取り込んだ [skip ci]');
    const r = push(work, ['origin', 'feature']);
    assert.equal(r.ok, false, `取り込んで出来た新しい中身が、合図の付いた先頭で押せてしまった: ${r.text}`);
    assert.match(r.text, /src\/b\.ts/);
  });

  test('**main を取り込んだあとに、main が同じファイルで先へ進んでいても、合図の付いた文書だけの push は止めない**', async () => {
    const { work, commit, git } = await started();
    await commit('src/b.ts', '自分のコード');
    assert.equal(push(work, ['origin', 'feature']).ok, true);
    const onMain = async (text: string): Promise<void> => {
      git('checkout', '-q', 'main');
      await commit('src/other.ts', text);
      git('push', '-q', '--no-verify', 'origin', 'main');
      git('checkout', '-q', 'feature');
    };
    await onMain('main の 1 回目');
    git('merge', '-q', '--no-edit', 'origin/main');
    await onMain('main の 2 回目'); // 取り込んだあとに、同じファイルが main で先へ進む
    await commit('docs/a.md', '報告 [skip ci]');
    const r = push(work, ['origin', 'feature']);
    assert.equal(r.ok, true, `取り込んだ main のコードを、この push のコードと読んで止めた: ${r.text}`);
  });

  test('**このブランチが足したコードを消す・main の版に戻す変更は、合図の付いた先頭では止める**', async () => {
    // main と同じ中身に戻っても、ブランチの組み合わせとしては新しい（消したファイルを import する側が残る、など）
    const { work, commit, git } = await started();
    git('checkout', '-q', 'main');
    await commit('src/base.ts', 'main の版');
    git('push', '-q', '--no-verify', 'origin', 'main');
    git('checkout', '-q', 'feature');
    git('merge', '-q', '--ff-only', 'main');
    await commit('src/b.ts', '足したコード');
    await commit('src/base.ts', 'ブランチの版');
    await commit('src/c.ts', '残るコード'); // 全部を戻すと main と同じツリーになり、確かめを飛ばす側に入る。それとは別の形を見る
    assert.equal(push(work, ['origin', 'feature']).ok, true);

    git('rm', '-q', '--', 'src/b.ts');
    git('commit', '-q', '-m', '消した [skip ci]');
    const removed = push(work, ['origin', 'feature']);
    assert.equal(removed.ok, false, `足したコードを消す変更が、合図の付いた先頭で押せてしまった: ${removed.text}`);
    assert.match(removed.text, /src\/b\.ts/, removed.text);

    git('commit', '-q', '--amend', '-m', '消した');
    assert.equal(push(work, ['origin', 'feature']).ok, true, '合図を外しても押せない');
    await writeFile(join(work, 'src', 'base.ts'), 'main の版\n');
    git('add', '--', 'src/base.ts');
    git('commit', '-q', '-m', 'main の版に戻した [skip ci]');
    const reverted = push(work, ['origin', 'feature']);
    assert.equal(reverted.ok, false, `main の版に戻す変更が、合図の付いた先頭で押せてしまった: ${reverted.text}`);
    assert.match(reverted.text, /src\/base\.ts/, reverted.text);
  });

  test('**main が手元に無くて比べられないときは、押す範囲のコードを全部数える（止める側に倒す）**', async () => {
    const { work, commit, git } = await started();
    await commit('src/b.ts', '足した');
    assert.equal(push(work, ['origin', 'feature']).ok, true);
    git('update-ref', '-d', 'refs/remotes/origin/main');
    await commit('src/c.ts', 'もう一つ');
    await commit('docs/a.md', '報告 [skip ci]');
    const r = push(work, ['origin', 'feature']);
    assert.equal(r.ok, false, `比べられないのに、コードを数えずに通した: ${r.text}`);
    assert.match(r.text, /src\/c\.ts/, r.text);
  });

  test('**前の先頭と main の分かれ目が取れないときも、押す範囲のコードを数える（止める側に倒す）**', async () => {
    // 押す先に、main と繋がらない履歴が在る形（作り直したブランチで置き換える push）
    const { work, commit, git } = await started();
    const orphan = git('commit-tree', git('rev-parse', 'HEAD^{tree}').trim(), '-m', '繋がらない履歴').trim();
    git('push', '-q', '--no-verify', 'origin', `${orphan}:refs/heads/feature`);
    await commit('src/b.ts', '足した [skip ci]');
    const r = push(work, ['--force-with-lease', 'origin', 'feature']);
    assert.equal(r.ok, false, `分かれ目が取れないのに、コードを数えずに通した: ${r.text}`);
    assert.match(r.text, /src\/b\.ts/, r.text);
  });

  test('**押す先の今の先頭を手元に持っていなくても、合図の付いた先頭でコードを押す形は止める**', async () => {
    // ほかの人が進めた先頭を取ってきていない形。まだ無いブランチと同じに、main との分かれ目から見る
    const { work, ran, commit } = await started();
    await commit('src/b.ts', '足した [skip ci]');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${'1'.repeat(40)}\n`;
    const got = spawnSync('sh', ['.githooks/pre-push', 'origin', 'x'], { cwd: work, input, encoding: 'utf8', env: hookEnv() });
    assert.equal(got.status, 1, `止めていない: ${got.stdout}${got.stderr}`);
    assert.match(got.stdout, /CI が起きず/, got.stdout);
    assert.equal(existsSync(ran), false, '止めるのに、先に確かめを走らせた');
  });

  test('**文書だけなら、日本語の名前でも、合図を付けて押せる（対）**', async () => {
    // git は日本語の名前を引用符付きで出すことがある。そのまま読むと docs/ の下に見えず、コードとして止める
    const { work, commit } = await started();
    await commit('docs/報告.md', '報告 [skip ci]');
    const fresh = push(work, ['origin', 'feature']);
    assert.equal(fresh.ok, true, `まだ無いブランチで押せない: ${fresh.text}`);
    await commit('docs/報告.txt', '続き [ci skip]');
    const there = push(work, ['origin', 'feature']);
    assert.equal(there.ok, true, `在るブランチで押せない: ${there.text}`);
  });

  test('手元に <remote>/main が無ければ、まだ無いブランチでは止めない（範囲が決められない）', async () => {
    const { work, commit, git } = await started();
    await commit('src/b.ts', '足した [skip ci]');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    const r = push(work, ['origin', 'feature']);
    assert.equal(r.ok, true, `押せない: ${r.text}`);
  });
});

describe('使うものが、そろっている', sourceOnly, () => {
  test('フックが、この二つを呼んでいる', async () => {
    /*
     * 判断を書いても、呼ばれなければ何も守らない。**呼ぶ行を見る。**
     * 前に同じ形のもので、案内だけ残して探しに行く行を消しても通った。
     */
    const hook = await readFile(join(import.meta.dirname, '..', '.githooks', 'pre-push'), 'utf8');
    assert.match(hook, /pushed-tree-check\.mjs before/, '前の確かめを呼んでいない');
    assert.match(hook, /pushed-tree-check\.mjs after/, '後の確かめを呼んでいない');
    // main と同じツリーを飛ばす判断は、確かめより前に置く（飛ばすなら走らせない）。
    assert.ok(
      hook.indexOf('same-as-main.mjs') > 0 && hook.indexOf('same-as-main.mjs') < hook.indexOf('node scripts/check.mjs'),
      'main と同じツリーを飛ばす判断を、確かめより前で呼んでいない',
    );
    // 後の確かめは、本物の確かめより後に置く（動いたかどうかは後でしか分からない）。
    assert.ok(
      hook.indexOf('node scripts/check.mjs') < hook.indexOf('pushed-tree-check.mjs after'),
      '後の確かめが、確かめより前に置かれています',
    );
  });
});

/**
 * 押す ref が一つも渡らなかった（押す前に断られた・押すものが無い）とき、「wip/ のブランチなので」と言わない。
 *
 * 既定を「wip/ を押す」として、wip/ 以外の ref を見たら確かめる形だった。non-fast-forward で断られた push では ref が
 * 一行も渡らず、wip/ でないブランチなのに「wip/ のブランチなので、確かめずに通します」と言っていた。
 */
describe('押すものが無いとき', sourceOnly, () => {
  test('**ref が一つも渡らなければ、wip/ と取り違えず、押すものが無いと言う**', async () => {
    const { spawnSync } = await import('node:child_process');
    const hook = join(import.meta.dirname, '..', '.githooks', 'pre-push');
    const got = spawnSync('sh', [hook, 'origin', 'https://example.invalid/x.git'], { input: '', encoding: 'utf8', cwd: join(import.meta.dirname, '..') });
    assert.equal(got.status, 0, got.stderr);
    assert.doesNotMatch(got.stdout, /wip\//, `ref が無いのに wip/ と言った: ${got.stdout}`);
    assert.match(got.stdout, /押すものがありません/);
  });
});
