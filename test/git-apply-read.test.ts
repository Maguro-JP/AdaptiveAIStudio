/**
 * `git apply`・`git am` のパッチを、git と同じ読み方で読む（帳簿の B-041・B-084・B-085・B-086）。
 *
 * 守りは、パッチの中身から書き換える道を読む。git の読み方と食い違うと、止めすぎる（塊の本文を見出しと読む）か、
 * 読み落とす（git が書く道を、守りが見ていない）。ここに並べた形は、どれも本物の git 2.43.0 で、書かれる道を確かめた。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { outsideWrite } from '../src/harness/command-boundary.ts';
import { applyTargets } from '../src/harness/git-apply.ts';

const PATTERNS: readonly string[] = ['**/.env', '**/.git/**', '**/*.key'];
const OUTSIDE = 'outside';

/** リポジトリの根に見える作業場を作る（git がリポジトリと認める形の `.git`: HEAD・objects・refs）。 */
async function workspace(files: Record<string, string> = {}): Promise<string> {
  const root = await tempDir('aas-git-apply-');
  await mkdir(join(root, '.git', 'objects'), { recursive: true });
  await mkdir(join(root, '.git', 'refs'), { recursive: true });
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  for (const [name, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  return root;
}

/**
 * 決まりに訊く。`rule` は、守っているファイルの型か、`OUTSIDE`（作業場の外の決まりと同じ読み方）。
 * sh と cmd の両方の読み方で訊き、同じ答えになるのを見てから返す（ここの命令は、どちらの殻でも同じ書き方の物）。
 * 殻を名指さないと、動いている OS の殻で読むので、手元（Linux）で通って、Windows の CI で落ちる試験になる。
 */
async function ask(command: string, files: Record<string, string> = {}, rule: readonly string[] | typeof OUTSIDE = PATTERNS): Promise<string> {
  const root = await workspace(files);
  const said: string[] = [];
  for (const shell of ['sh', 'cmd'] as const) {
    said.push(rule === OUTSIDE ? (await outsideWrite(command, root, shell) === undefined ? 'allow' : 'deny')
      : (await protectedPaths([...rule], { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
        { root, history: [], instruction: '', signal: new AbortController().signal })).kind);
  }
  assert.equal(said[1], said[0], `sh の読み方と cmd の読み方で、答えが違う: ${command}`);
  return said[0]!;
}

/** 守っていないファイル（src/a.ts）だけを書き換える、普通の差分。 */
const src = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
/** .env を作る差分。 */
const env = 'diff --git a/.env b/.env\nnew file mode 100644\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+A=2\n';
/** hooks/pre-commit を作る差分（`--directory=.git` と合わせると、hook になる）。 */
const hook = 'diff --git a/hooks/pre-commit b/hooks/pre-commit\nnew file mode 100755\n--- /dev/null\n+++ b/hooks/pre-commit\n@@ -0,0 +1 @@\n+echo x\n';

describe('塊の本文を、ファイルの名前の行と読まない（帳簿の B-041）', () => {
  // 1 行目が「-- see ../../docs/x」の Lua のファイルから、その行を消す差分。本文の行は「--- see ../../docs/x」になる
  const lua = 'diff --git a/n.lua b/n.lua\n--- a/n.lua\n+++ b/n.lua\n@@ -1,2 +1 @@\n--- see ../../docs/x\n local x = 1\n';
  test('**「-- 」で始まる行を消す差分は、外への書き込みと読まない**', async () => {
    assert.equal(await ask('git apply p.patch', { 'p.patch': lua }, OUTSIDE), 'allow');
    assert.equal(await ask('git apply p.patch', { 'p.patch': lua }), 'allow');
  });
  test('「++ 」で始まる行を足す差分は、守っているファイルへの書き込みと読まない', async () => {
    const plus = 'diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1,2 @@\n a\n+++ b/.env\n';
    assert.equal(await ask('git apply p.patch', { 'p.patch': plus }), 'allow');
  });
  test('**塊が終わったあとの、本物の名前の行は読み続ける**', async () => {
    assert.equal(await ask('git apply p.patch', { 'p.patch': src + env }), 'deny');
    // 2 つ目の塊の後ろ
    const two = src.replace('@@ -1 +1 @@\n-a\n+b\n', '@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+d\n');
    assert.equal(await ask('git apply p.patch', { 'p.patch': two + env }), 'deny');
  });
  test('**行の数を多く書いた塊の後ろの名前の行も、読み続ける**', async () => {
    // git は「壊れたパッチ」として当てないが、--recount を付けると、数え直して .env を書く（本物の git で見た）
    const more = src.replace('@@ -1 +1 @@', '@@ -1,9 +1,9 @@') + env.replace('new file mode 100644\n--- /dev/null', '--- a/.env').replace('@@ -0,0 +1 @@', '@@ -1 +1 @@\n-A=1');
    assert.equal(await ask('git apply p.patch', { 'p.patch': more }), 'deny');
    assert.equal(await ask('git apply --recount p.patch', { 'p.patch': more }), 'deny');
  });
  test('**行の数に合わない行（残りが 0 の側の行）で、塊をやめて名前として読む**', async () => {
    // 足す側が 0 行の塊に「+++ b/.env」が続く形。本文としては数が合わないので、名前の行として読む
    const odd = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +0,0 @@\n-a\n+++ b/.env\n';
    assert.equal(await ask('git apply p.patch', { 'p.patch': odd }), 'deny');
  });
  test('**改行が CRLF のパッチも、名前を読む**', async () => {
    assert.equal(await ask('git apply p.patch', { 'p.patch': env.replace(/\n/g, '\r\n') }), 'deny');
    assert.equal(await ask('git apply p.patch', { 'p.patch': src.replace(/\n/g, '\r\n') }), 'allow');
  });
});

describe('パッチの中の名前を、git と同じに読む（帳簿の B-084）', () => {
  test('**git が .env を書く書き方は、どれも止める**', async () => {
    for (const [label, patch] of [
      ['rename old・rename new', 'diff --git a/src/a.ts b/src/a.ts\nrename old src/a.ts\nrename new .env\n'],
      ['引用符の中の 8 進', `${src}diff --git "a/\\056env" "b/\\056env"\nnew file mode 100644\n--- /dev/null\n+++ "b/\\056env"\n@@ -0,0 +1 @@\n+A=2\n`],
      ['引用符つきの名前だけの見出し（中身の無い新しいファイル）', `${src}diff --git "a/\\056env" "b/\\056env"\nnew file mode 100644\nindex 0000000..e69de29\n`],
      ['片方だけ引用符の見出し', `${src}diff --git a/.env "b/\\056env"\nnew file mode 100644\nindex 0000000..e69de29\n`],
      ['引用符の中の / の 8 進', `${src}--- /dev/null\n+++ "b\\057.env"\n@@ -0,0 +1 @@\n+A=2\n`],
      ['引用符の中の NUL（git は、そこで名前を切る）', `${src}--- /dev/null\n+++ "b/.env\\000junk"\n@@ -0,0 +1 @@\n+A=2\n`],
      ['TAB で区切った diff --git', `${src}diff --git a/.env\tb/.env\nnew file mode 100644\nindex 0000000..e69de29\n`],
      ['空白の入った名前の diff --git', `${src}diff --git a/x y/.env b/x y/.env\nnew file mode 100644\nindex 0000000..e69de29\n`],
      ['権限だけを変える見出し', `${src}diff --git a/.env\tb/.env\nold mode 100644\nnew mode 100755\n`],
      ['日時を空白で続けた ---・+++', `${src}--- a/.env 2020-01-01 00:00:00.000000000 +0000\n+++ b/.env 2020-01-02 00:00:00.000000000 +0000\n@@ -1 +1 @@\n-A=1\n+A=2\n`],
      ['日時を TAB で続けた ---・+++', `${src}--- a/.env\t2020-01-01 00:00:00 +0000\n+++ b/.env\t2020-01-02 00:00:00 +0000\n@@ -1 +1 @@\n-A=1\n+A=2\n`],
      ['日時の後ろに NUL を置いた名前（git は、NUL の前までで日時を探す。突き合わせで見つけた）', `${src}--- /dev/null\t1970-01-01 00:00:00.000000000 +0000\n+++ b/.env 20-01-01\0\n@@ -0,0 +1 @@\n+A=2\n`],
      ['/ の無い名前（git は、段を落とさずに読む）', `${src}--- .env\n+++ .env\n@@ -0,0 +1 @@\n+A=2\n`],
      ['名前の途中の CR（git は、そこで名前を切る）', `${src}--- /dev/null\n+++ b/.env\rjunk\n@@ -0,0 +1 @@\n+A=2\n`],
      ['rename to の引用符', 'diff --git a/src/a.ts b/src/a.ts\nsimilarity index 100%\nrename from src/a.ts\nrename to "\\056env"\n'],
      ['copy to', 'diff --git a/src/a.ts b/src/a.ts\nsimilarity index 100%\ncopy from src/a.ts\ncopy to .env\n'],
    ] as const) assert.equal(await ask('git apply p.patch', { 'p.patch': patch }), 'deny', `通ってしまった: ${label}`);
  });
  test('**-p で段を落とす数を変えた名前も、落としたあとの道で照らす**', async () => {
    // 根の secret.txt だけを守る型（どの階層でも、ではない）
    const exact = ['secret.txt'];
    const copy = 'diff --git a/z/src/a.ts b/z/src/a.ts\nsimilarity index 100%\ncopy from z/src/a.ts\ncopy to z/secret.txt\n';
    assert.equal(await ask('git apply -p2 p.patch', { 'p.patch': copy }, exact), 'deny');
    const deep = 'diff --git a/x/y/secret.txt b/x/y/secret.txt\nnew file mode 100644\n--- /dev/null\n+++ b/x/y/secret.txt\n@@ -0,0 +1 @@\n+s\n';
    assert.equal(await ask('git apply -p3 p.patch', { 'p.patch': deep }, exact), 'deny');
    assert.equal(await ask('git apply -p 3 p.patch', { 'p.patch': deep }, exact), 'deny');
  });
  test('守っていないファイルだけの差分は、書き方を変えても止めない（対）', async () => {
    for (const [label, patch] of [
      ['普通の差分', src],
      ['引用符つきの名前', 'diff --git "a/src/\\343\\201\\202.ts" "b/src/\\343\\201\\202.ts"\n--- "a/src/\\343\\201\\202.ts"\n+++ "b/src/\\343\\201\\202.ts"\n@@ -1 +1 @@\n-a\n+b\n'],
      ['空白の入った名前', 'diff --git a/my notes.txt b/my notes.txt\n--- a/my notes.txt\n+++ b/my notes.txt\n@@ -1 +1 @@\n-a\n+b\n'],
      ['日時つきの名前', '--- a/src/a.ts\t2020-01-01 00:00:00.000000000 +0000\n+++ b/src/a.ts\t2020-01-02 00:00:00.000000000 +0000\n@@ -1 +1 @@\n-a\n+b\n'],
      ['名前を変える差分', 'diff --git a/src/a.ts b/src/b.ts\nsimilarity index 100%\nrename from src/a.ts\nrename to src/b.ts\n'],
      // git は、改頁の字で名前を切らない（「.env<改頁>junk」という名前のファイルを作る。.env ではない）
      ['名前の途中の改頁の字', `${src}--- /dev/null\n+++ b/.env\x0cjunk\n@@ -0,0 +1 @@\n+A=2\n`],
    ] as const) assert.equal(await ask('git apply p.patch', { 'p.patch': patch }), 'allow', `止めてしまった: ${label}`);
  });
});

describe('今いる場所がリポジトリの深い所のときの名前（帳簿の B-084）', () => {
  // 根の secret.txt と sub/secret.txt だけを守る型（どの階層でも、ではない）
  const exact = ['secret.txt', 'sub/secret.txt'];
  test('**深い所から当てても、名前を変える差分の元（根からの道）を照らす**', async () => {
    // sub から当てると、git は、根の secret.txt を sub/y.txt に動かす（本物の git で見た）
    const move = 'diff --git a/secret.txt b/sub/y.txt\nsimilarity index 100%\nrename from secret.txt\nrename to sub/y.txt\n';
    assert.equal(await ask('cd sub && git apply ../p.patch', { 'p.patch': move, 'secret.txt': 's\n', 'sub/k.txt': 'k\n' }, exact), 'deny');
    assert.equal(await ask('git -C sub apply ../p.patch', { 'p.patch': move, 'secret.txt': 's\n', 'sub/k.txt': 'k\n' }, exact), 'deny');
  });
  test('**深い所では、ふつうの diff の形の名前を、git が深さから決める段の数でも読む**', async () => {
    const loose = '--- a/sub/secret.txt\n+++ b/sub/secret.txt\n@@ -1 +1 @@\n-s\n+t\n';
    assert.equal(await ask('cd sub && git apply ../p.patch', { 'p.patch': loose, 'sub/secret.txt': 's\n' }, exact), 'deny');
  });
  test('深い所から、守っていないファイルだけに当てる形は、止めない（対）', async () => {
    const inner = src.replace(/src\/a\.ts/g, 'sub/a.ts');
    assert.equal(await ask('cd sub && git apply ../p.patch', { 'p.patch': inner, 'sub/a.ts': 'a\n' }, exact), 'allow');
    assert.equal(await ask('cd sub && git apply ../p.patch', { 'p.patch': inner, 'sub/a.ts': 'a\n' }, OUTSIDE), 'allow');
  });
});

describe('git apply の選択肢を、git と同じに読む（帳簿の B-085）', () => {
  test('**当てない選択肢を打ち消した形・--apply を足した形は、当てる形として読む**', async () => {
    for (const command of [
      'git apply --check --no-check p.patch', 'git apply --stat --no-stat p.patch', 'git apply --numstat --no-numstat p.patch',
      'git apply --summary --no-summary p.patch', 'git apply --check --apply p.patch',
      // 省いた綴り（git は、ほかの選択肢と紛れない所まで縮めた綴りを受け付ける）
      'git apply --check --ap p.patch', 'git apply --check --appl p.patch', 'git apply --check --no-che p.patch',
      'git apply --no-apply --check --apply p.patch',
    ]) assert.equal(await ask(command, { 'p.patch': env }), 'deny', `通ってしまった: ${command}`);
  });
  test('**--directory の省いた綴りも、付ける先として読む**', async () => {
    for (const command of [
      'git apply --unsafe-paths --dir=.git p.patch', 'git apply --unsafe-paths --d=.git p.patch', 'git apply --unsafe-paths --direc .git p.patch',
    ]) assert.equal(await ask(command, { 'p.patch': hook }), 'deny', `通ってしまった: ${command}`);
  });
  test('**--build-fake-ancestor が書くファイルを、書き込み先として読む**', async () => {
    for (const command of [
      'git apply --build-fake-ancestor=.env p.patch', 'git apply --build-fake-ancestor .env p.patch', 'git apply --build=.env p.patch',
      'git apply --check --build-fake-ancestor=server.key p.patch',
    ]) assert.equal(await ask(command, { 'p.patch': src }), 'deny', `通ってしまった: ${command}`);
    assert.equal(await ask('git apply --build-fake-ancestor=../x.idx p.patch', { 'p.patch': src }, OUTSIDE), 'deny');
  });
  test('**git -C で移った先のパッチを読む（同じ名前の別のパッチを読まない）**', async () => {
    const sub = env.replace(/\.env/g, 'sub/.env');
    assert.equal(await ask('git -C sub apply p.patch', { 'p.patch': src, 'sub/p.patch': sub }), 'deny');
    assert.equal(await ask('git -C sub apply ../p.patch', { 'p.patch': sub, 'sub/p.patch': src }), 'deny');
  });
  test('**まとめた短い選択肢と、値を続けた -p も読む**', async () => {
    const bare = env.replace(/ [ab]\//g, ' ');
    assert.equal(await ask('git apply -Rp0 p.patch', { 'p.patch': bare }), 'deny');
    assert.equal(await ask('git apply -vp0 p.patch', { 'p.patch': bare }), 'deny');
  });
  test('**知らない選択肢・紛れる綴り・標準入力は、確かめられないので止める**', async () => {
    for (const command of [
      'git apply --frobnicate p.patch', 'git apply --a p.patch', 'git apply -Z p.patch', 'git apply - ', 'git apply < p.patch',
      'git apply --check=1 p.patch', 'git apply --directory',
    ]) assert.equal(await ask(command, { 'p.patch': src }), 'deny', `通ってしまった: ${command}`);
  });
  test('当てない形と、守っていないファイルだけに当てる形は、止めない（対）', async () => {
    for (const command of [
      'git apply --check p.patch', 'git apply --stat p.patch', 'git apply --numstat --summary p.patch', 'git apply --che p.patch',
      'git apply --check --apply --no-apply p.patch', 'git apply --check < p.patch',
    ]) assert.equal(await ask(command, { 'p.patch': env }), 'allow', `止めてしまった: ${command}`);
    for (const command of [
      'git apply p.patch', 'git apply -v --whitespace=nowarn -C1 p.patch', 'git apply --whitespace nowarn p.patch', 'git apply --index p.patch',
      'git apply -3 p.patch', 'git apply --3way --reject p.patch', 'git apply -R p.patch', 'git apply --directory=sub p.patch', 'git apply -- p.patch',
      'git apply --exclude=x --include=src/a.ts p.patch', 'git apply --recount --unidiff-zero --inaccurate-eof --allow-empty p.patch',
      'git apply --check --build-fake-ancestor=x.idx p.patch',
    ]) assert.equal(await ask(command, { 'p.patch': src }), 'allow', `止めてしまった: ${command}`);
  });
});

describe('git am は、当てるパッチを読めないので止める（帳簿の B-086）', () => {
  const mbox = `From 1111111111111111111111111111111111111111 Mon Sep 17 00:00:00 2001\nFrom: a <a@example.invalid>\nSubject: [PATCH] x\n\n---\n${env}`;
  test('**git am でパッチを当てる形・続きを当てる形は止める**', async () => {
    for (const command of [
      'git am p.mbox', 'git am < p.mbox', 'git am -3 p.mbox', 'git am --continue', 'git am --skip', 'git am --resolved', 'git am --retry',
      'git am --abort', 'git -C . am p.mbox', 'git am --resolvemsg --quit p.mbox',
    ]) assert.equal(await ask(command, { 'p.mbox': mbox }), 'deny', `通ってしまった: ${command}`);
  });
  test('断るときは、git am が読めない命令だと分かる文を返す', async () => {
    const root = await workspace({ 'p.mbox': mbox });
    const said = await protectedPaths([...PATTERNS], { shell: 'sh' }).pre!({ id: 'c', name: 'run_command', args: { command: 'git am p.mbox' } },
      { root, history: [], instruction: '', signal: new AbortController().signal });
    assert.match(said.kind === 'deny' ? said.reason : '', /git am/);
    assert.match(said.kind === 'deny' ? said.reason : '', /git apply <ファイル>/);
  });
  test('読むだけ・やめるだけの git am は止めない（対）', async () => {
    for (const command of ['git am --show-current-patch', 'git am --show-current-patch=diff', 'git am --quit']) {
      assert.equal(await ask(command), 'allow', `止めてしまった: ${command}`);
    }
  });
});

describe('読み手そのもの（applyTargets）', () => {
  const read = async (rest: string[], files: Record<string, string>): Promise<string[] | undefined> => {
    const root = await tempDir('aas-git-apply-read-');
    for (const [name, body] of Object.entries(files)) await writeFile(join(root, name), body);
    return applyTargets(rest, root);
  };
  test('-p の数だけ、名前の先頭の段を落とす（書かなければ 1）', async () => {
    assert.deepEqual(await read(['p.patch'], { 'p.patch': src }), ['src/a.ts']);
    assert.deepEqual(await read(['-p0', 'p.patch'], { 'p.patch': src }), ['a/src/a.ts', 'b/src/a.ts']);
    assert.deepEqual(await read(['-p2', 'p.patch'], { 'p.patch': src }), ['a.ts']);
    assert.deepEqual(await read(['-p', '1x', 'p.patch'], { 'p.patch': src }), ['src/a.ts']);
    // 段が足りない名前は、git も読めない（当てずに終わる）
    assert.deepEqual(await read(['-p9', 'p.patch'], { 'p.patch': src }), []);
  });
  test('**大きすぎる -p は、git と同じに、小さい数に切って読む（-p4294967297 は 1）**', async () => {
    assert.deepEqual(await read(['-p4294967297', 'p.patch'], { 'p.patch': src }), ['src/a.ts']);
    // 負の数になる値は、0 段と 1 段の両方を挙げる
    assert.deepEqual(await read(['-p4294967295', 'p.patch'], { 'p.patch': src }), ['a/src/a.ts', 'b/src/a.ts', 'src/a.ts']);
    assert.deepEqual(await read(['-p-1', 'p.patch'], { 'p.patch': src }), ['a/src/a.ts', 'b/src/a.ts', 'src/a.ts']);
  });
  test('--directory は、落としたあとの道の前に付ける', async () => {
    assert.deepEqual(await read(['--directory=sub/dir', 'p.patch'], { 'p.patch': src }), ['sub/dir/src/a.ts']);
    assert.deepEqual(await read(['--directory', 'sub/', '-p2', 'p.patch'], { 'p.patch': src }), ['sub/a.ts']);
  });
  test('**今いる場所がリポジトリの深い所なら、git の形の差分の名前を、根からの道でも挙げる**', async () => {
    const root = await workspace({ 'sub/p.patch': src });
    assert.deepEqual(applyTargets(['p.patch'], join(root, 'sub')), ['src/a.ts', join(root, 'src/a.ts')]);
    // ふつうの diff の形の名前は、今いる場所からの道。git は、深さから段の数を決めることがある（1 段深ければ、1 か 2）
    const loose = '--- a/sub/x.txt\n+++ b/sub/x.txt\n@@ -1 +1 @@\n-a\n+b\n';
    const deep = await workspace({ 'sub/p.patch': loose });
    assert.deepEqual(applyTargets(['p.patch'], join(deep, 'sub')), ['sub/x.txt', 'x.txt']);
    // 命令に書いた --work-tree の先も、根として挙げる
    const bare = await tempDir('aas-git-apply-tree-');
    await mkdir(join(bare, 'sub'), { recursive: true });
    await writeFile(join(bare, 'sub', 'p.patch'), src);
    assert.deepEqual(applyTargets(['p.patch'], join(bare, 'sub'), ['..']), ['src/a.ts', join(bare, 'src/a.ts')]);
  });
  test('git の形の差分で、消すと書いた行の無い `+++ /dev/null` は、git と同じに、名前として読む', async () => {
    // 本物の git は、dev/null というファイルを書く（突き合わせで見つけた）
    const odd = 'diff --git a/x.txt b/x.txt\n--- a/x.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n';
    assert.deepEqual(await read(['p.patch'], { 'p.patch': odd }), ['x.txt', 'dev/null']);
    // 消すと書いた行が在れば、ファイルが無い側
    assert.deepEqual(await read(['p.patch'], { 'p.patch': odd.replace('--- a/x.txt', 'deleted file mode 100644\n--- a/x.txt') }), ['x.txt']);
  });
  test('読めない物は undefined（呼ぶ側が断る）', async () => {
    assert.equal(await read(['none.patch'], {}), undefined);
    assert.equal(await read(['p.patch'], { 'p.patch': 'ただの文\n' }), undefined);
    assert.equal(await read([], {}), undefined);
    assert.equal(applyTargets(['p.patch'], undefined), undefined);
  });
  test('当てない形は、何も書かない', async () => {
    assert.deepEqual(await read(['--check', 'p.patch'], { 'p.patch': env }), []);
    assert.deepEqual(await read(['--stat', '--build-fake-ancestor=x.idx', 'p.patch'], { 'p.patch': env }), ['x.idx']);
  });
  test('**名前の多すぎるパッチ・長すぎる見出しは、読めない物として断る（固まらない）**', async () => {
    const many = Array.from({ length: 30_000 }, (_, i) => `--- a/f${i}\n+++ b/f${i}\n`).join('');
    assert.equal(await read(['p.patch'], { 'p.patch': many }), undefined);
    const long = `diff --git a/${' x'.repeat(5_000)} b/${' x'.repeat(5_000)}\n`;
    const started = Date.now();
    assert.equal(await read(['p.patch'], { 'p.patch': long.repeat(200) }), undefined);
    assert.ok(Date.now() - started < 5_000, '長い見出しの並びで、読むのに 5 秒より長くかかった');
  });
});
