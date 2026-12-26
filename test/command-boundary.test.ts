/**
 * 作業場の外への書き込みを、命令（run_command）を通しても止める（帳簿の B-033、Issue #261 の 2026-12-22）。
 * 規則 `workspace-boundary` は引数の `path` しか見ていなかったので、`echo x > ../out.txt` が作業場の外へ書けた。
 *
 * 命令は、動いている OS の殻の読み方で読む。どちらの殻の読み方も、殻の種類を渡して、どの OS の上でも確かめる。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { workspaceBoundary, protectedPaths, outsideWriteTarget } from '../src/harness/builtin-rules.ts';
import { commandWrites, type ScriptRun } from '../src/harness/command-boundary.ts';
import { parseYaml, workspaceFolders } from '../src/harness/package-manifest.ts';
import { Harness } from '../src/harness/harness.ts';
import { AuditLog } from '../src/harness/audit.ts';
import { createRunCommandTool } from '../src/agent/tools/shell.ts';
import type { ShellKind } from '../src/harness/shell-words.ts';
import type { Rule } from '../src/harness/rules.ts';

const scriptRuns = async (command: string, root: string): Promise<ScriptRun[]> => (await commandWrites(command, root)).scripts;
const posix = (path: string): string => path.replaceAll('\\', '/');
/**
 * 道を、sh の「引用符で囲まない 1 語」として書く。空白や記号は `\` で外す。
 * 外さずに差し込むと、道に空白の入る機械では、空白の所で語が切れて、別の命令になる（帳簿の B-103）。
 */
const bare = (path: string): string => path.replace(/[^A-Za-z0-9_/.:~@%+=,\u0080-\uffff-]/g, '\\$&');

/** 命令ごとに、止めるか（`stop`）・止めないかを確かめる。 */
async function each(shell: ShellKind, root: string, stop: boolean, commands: readonly string[]): Promise<void> {
  const wrong: string[] = [];
  for (const command of commands) {
    const target = await outsideWriteTarget(command, root, shell);
    if ((target !== undefined) !== stop) wrong.push(`${command}${target === undefined ? '' : `  → ${target}`}`);
  }
  assert.deepEqual(wrong, [], stop ? '通ってしまった' : '止めてしまった');
}

/** 作業場（`sub` のある `work`）。外は、使い捨てのフォルダの中。 */
async function workspace(): Promise<string> {
  const root = join(await tempDir('aas-boundary-'), 'work');
  await mkdir(join(root, 'sub'), { recursive: true });
  return root;
}

describe('命令を通した、作業場の外への書き込み（帳簿の B-033）', () => {
  test('**作業場の外へのリダイレクトは走らせず、外にファイルができない**', async () => {
    const root = await workspace();
    const h = new Harness({ rules: [workspaceBoundary], audit: new AuditLog() });
    const run = h.wrap(createRunCommandTool({ allowed: ['echo'] }), () => '');
    const ctx = { root, signal: new AbortController().signal, approve: async () => true };
    const r = await run.run({ command: 'echo x > ../out.txt' }, ctx);
    await assert.rejects(access(join(root, '..', 'out.txt')), '作業場の外に書けてしまった');
    assert.equal(r.isError, true);
    assert.match(r.content, /BLOCKED by workspace-boundary/);
    assert.match(r.content, /作業ディレクトリの外です: \.\.\/out\.txt。/);
    // 作業場の中へは、今までどおり書ける（対）
    assert.notEqual((await run.run({ command: 'echo x > in.txt' }, ctx)).isError, true);
    await access(join(root, 'in.txt'));
  });

  test('**sh: 引用符・`\\`・注釈・本文の中の `>` は、リダイレクトではない**', async () => {
    await each('sh', await workspace(), false, [
      'python3 -c "print(\\"<b></b>\\")"', 'node -e "require(\'fs\').writeFileSync(\'in.html\', \\"<ul><li>a</li></ul>\\")"',
      'git commit --allow-empty -qm "rename \\"a -> /b\\""', 'node -e "console.log(\\"a > /b\\")"',
      'echo "it\'s a -> /b"', 'echo \'say "x > /y"\'', 'echo "a > ../b"', 'echo a \\> /b', '[ "$a" \\> "$b" ]', '[[ "$a" > "$b" ]] && echo y',
      'if [[ a > b ]]; then echo y; fi', '[[ a < /b ]]', 'echo $(( 3 > /2 ))',
      'awk \'$1 > 5 {print}\' data.txt', 'jq \'.a > 1\' x.json', 'sed -n \'s/<[^>]*>//gp\' in.html', 'grep -r "a>b" src',
      'git log --format="%h -> /x %s"', 'git commit -m "a -> /b (../c)"', 'git commit -m \'"a" > "/b"\'',
      'echo x # > /etc/passwd', 'tee <<< "> /b"',
      "cat > in.md <<'EOF'\n> /etc/hosts を書き換える\na -> ../b\nEOF", 'cat <<-EOF > in.md\n\t> /etc/hosts\n\tEOF\necho y',
    ]);
    // `[[ a > /b ]]` は、bash では比べ方で、dash（Debian・Ubuntu の /bin/sh）では、/b へのリダイレクトになる（`[[` は、ただの命令の名前）。
    // 書かれる方に倒して、止める（比べ方としか読まずに、通す物としていた。本物の dash で、ファイルが出来るのを見た。帳簿の B-050）
    await each('sh', await workspace(), true, ['[[ "$a" > "/b" ]] && echo y', 'if [[ a > /b ]]; then echo y; fi', '[[ a >/b ]]']);
    assert.equal(await outsideWriteTarget('[[ a > /b ]]', await workspace(), 'sh'), '/b');
  });

  test('sh: 中への書き込み・捨てる先・向け先・読むだけの命令は止めない', async () => {
    const root = await workspace();
    await each('sh', root, false, [
      'echo x > in.txt', `echo x > ${bare(posix(join(root, 'in.txt')))}`, 'echo x > sub/a.txt 2>/dev/null', 'echo x > sub/../out.txt', 'echo x > ..foo', 'echo x > ...',
      'npm test > out.log 2>&1', 'npm test > /dev/null 2>&1', 'npm test > NUL', 'echo x > /dev/stderr', 'ls >&2', 'echo x >&-', 'echo x 2>&1 | tee log.txt',
      'echo x > a\\ b.txt', 'echo x > "a b.txt"', 'echo x > ".\\./out.txt"', 'cp a.txt "sub dir/b.txt"', 'cp /etc/hosts hosts', 'mkdir -p sub/x', 'touch sub/y', 'touch -r /etc/hosts sub/y',
      'rm -rf sub/x', 'FOO=1 npm test', 'timeout 10 npm test > out.log', 'sort < /etc/hosts > a.txt',
      // 引用符と `\` で外した `$HOME`・`~` は、ただの名前
      "echo x > '~/a'", "echo x > '$HOME/a'", 'echo x > \\~/a',
      // sh では `\` は区切りではない（作業場の中の「..out.txt」）
      'echo x > ..\\out.txt',
      // cmd の旗と sed の式は道ではない
      'del /q out.txt', 'move /y a b', "sed -i -e '/a/d' -e '/b/d' a.txt", "sed -i '' '/a/d' a.txt",
      'git checkout feature/a', 'git checkout -b feat/x', 'git stash pop', 'git diff --output=sub/d.patch', 'git mv a b', 'git -C sub status',
      'git -C sub mv a ../b', 'git archive -o sub/out.tar HEAD', 'git format-patch -1 -o sub HEAD', 'git bundle create sub/b HEAD', 'git config --file sub/cfg a.b c',
      'git init sub/r', 'git init', 'git clone ../x sub/x', 'git clone ../x', 'git worktree add sub/wt',
      'git config --global user.name', 'git config --global --get user.name', 'git config --global --list', 'git config --file ../cfg --get a.b', 'git config a.b c',
    ]);
  });

  test('**sh: 相対・絶対・利用者のフォルダの、どの書き方でも止める**', async () => {
    const root = await workspace();
    const outside = posix(join(dirname(root), 'f.txt'));
    await each('sh', root, true, [
      'echo x > ../out.txt', 'echo x >> ../out.txt', 'echo x 2> ../err.txt', 'echo x &> ../o.txt', 'echo x &>> ../o.txt', 'echo x >| ../o.txt', 'echo x >& ../o.txt',
      'cat a <> ../o.txt', 'echo \\" > ../out.txt \\"', 'echo x > "sub"/../../out.txt', 'echo x > .\\./out.txt', 'echo x > ."."/out.txt', "echo x > '..'/out.txt",
      'echo x > .\\\n./out.txt', 'echo "\\\\" > ../out.txt "\\\\"', "echo 'a\\' > ../out.txt", 'echo a#b > ../out.txt',
      `echo x > "${outside}"`, `echo x >${bare(outside)}`, 'echo x > sub/../../out.txt',
      'echo x > /tmp/aas-out.txt', 'echo x > ~/out.txt', 'echo x > $HOME/out.txt', 'echo x > "${HOME}/out.txt"', 'rm -rf ~',
      'echo x | tee ../out.txt', 'cp in.txt ../b', `cp in.txt ${bare(outside)}`, 'cp -t .. in.txt', 'cp -rt .. sub', 'mv in.txt ../b', 'mv ../b in.txt', 'rm ../x', 'sed -i s/a/b/ ../x',
      'sed -Ei s/a/b/ ../x', 'dd if=in.txt of=../x', 'ln -s x ../y', 'touch ../x', 'mkdir -p ../x/y', 'rmdir ../x', 'truncate -s 0 ../x',
      'npm test && echo x > ../out.txt', 'if true; then touch ../x; fi', 'echo $(touch ../x)', 'echo `touch ../x`',
      "cat > in.md <<'EOF'\n本文\nEOF\necho x > ../out.txt", 'cat <<-EOF\n\tEOF\necho x > ../out.txt', 'cp in.txt ../b 2>/dev/null',
    ]);
    assert.equal(await outsideWriteTarget('echo x > "../a\\"b"', root, 'sh'), '../a"b', '`"…"` の中の `\\"` を、ただの `"` と読めていない');
  });

  test('**作業場の道に空白と全角が入っていても、sh の読み方どおりに読む**（帳簿の B-103）', async () => {
    const root = join(await tempDir('aas-boundary-'), '空白 と全角', 'work');
    await mkdir(join(root, 'sub'), { recursive: true });
    const inside = posix(join(root, 'in.txt'));
    const outside = posix(join(dirname(root), 'f.txt'));
    // 引用符で囲むか、空白を `\` で外してあれば、1 つの道として読む
    await each('sh', root, false, [`echo x > "${inside}"`, `echo x > ${bare(inside)}`, `echo x >${bare(inside)}`, `cp sub/a "${inside}"`, `cp sub/a ${bare(inside)}`]);
    await each('sh', root, true, [`echo x > "${outside}"`, `echo x > ${bare(outside)}`, `echo x >${bare(outside)}`, `cp in.txt "${outside}"`, `cp in.txt ${bare(outside)}`]);
    // 外さずに書くと、sh は空白の所で語を切る。リダイレクトの先は、最初の空白の手前まで（作業場の外）
    assert.equal(await outsideWriteTarget(`echo x > ${inside}`, root, 'sh'), inside.slice(0, inside.indexOf(' ')));
  });

  test('sh: 前に付く命令と NAME=値 を飛ばして、命令の名前を読む', async () => {
    const root = await workspace();
    await each('sh', root, true, [
      'FOO=1 tee ../x', 'sudo tee ../x', 'sudo -u me tee ../x', 'env FOO=1 cp a ../b', 'env -C .. tee x', 'timeout -k 5 10 tee ../x', 'nice -n 5 nohup /usr/bin/tee ../x',
    ]);
    await each('sh', root, false, ['sudo -u me tee x', 'env -C sub tee ../x', 'echo tee ../x']);
  });

  test('**cd で移った先から、相対の道を読む**', async () => {
    const root = await workspace();
    const name = basename(root);
    await each('sh', root, true, [
      'cd .. && echo x > out.txt', 'cd sub/.. && cd .. ; touch x', 'cd && echo x > a', 'cd ~ && echo x > a', 'pushd .. && echo x > a', 'cd sub && echo x > ../../a',
      '(cd sub && ls) && echo x > ../a', 'cd .. && git init r', '{ cd ..; touch x; }',
      // 無いフォルダへの cd は失敗し、続きは元の場所で走る
      'cd none; echo x > ../a', 'cd none || echo x > ../a',
    ]);
    await each('sh', root, false, [
      'cd sub && echo x > ../a.txt', 'cd none && echo x > ../a', 'mkdir -p new; cd new; echo x > ../a', `cd .. && cd ${name} && echo x > a`, '(cd .. && ls) && echo x > a', 'cd .. | echo x > a', 'cd .. && ls & echo x > a',
      'cd .. && npm test > /dev/null', 'cd .. && ls', 'pushd .. && popd && echo x > a', 'cd - && echo x > a', 'cd "$D" && echo x > a',
    ]);
    await each('cmd', root, true, ['cd .. && echo x > a', 'cd.. & echo x > a', 'cd /d C:\\x && echo x > a', '(cd ..) & echo x > a']);
    await each('cmd', root, false, ['cd sub && echo x > ..\\a', 'cd && echo x > a']);
  });

  test('**cmd: `^` と `"` で外し、`\\` は区切り、ドライブの付いた道は絶対の道**', async () => {
    const root = await workspace();
    await each('cmd', root, true, [
      'echo x > ..\\out.txt', 'echo x>..\\out.txt', 'echo x 2> "..\\out.txt"', 'copy a ..\\b', 'copy /y a ..\\b', 'del ..\\x', 'del/q ..\\x', 'erase "..\\x"', 'move a ..\\b', 'md ..\\x',
      'echo x > "%USERPROFILE%\\out.txt"', 'echo x > %HOMEDRIVE%%HOMEPATH%\\out.txt', 'echo x > C:\\Windows\\x.txt', 'copy a \\\\server\\share\\b', 'echo x > ^..\\x',
      // cmd では `\"` の `"` も引用符で、`'` はただの文字
      'echo "a\\" > ..\\x', "echo 'a > ..\\x'", 'npm test & git.exe archive -o ..\\o.tar HEAD',
    ]);
    await each('cmd', root, false, [
      'echo x > sub\\a.txt', 'del /q sub\\a.txt', 'del /s/q sub', 'dir /b > list.txt', 'echo x > NUL', 'npm test > out.log 2>&1', 'echo ^> ..\\x', 'echo "a > ..\\x"', 'git commit -m "it\'s a -> \\b"',
      'echo x > sub\\..\\a.txt',
    ]);
  });

  test('作業場が利用者のフォルダの下に在れば、`~/…` で中を指す道は止めない', async () => {
    const root = await workspace();
    const keys = ['HOME', 'USERPROFILE'] as const;
    const was = keys.map((k) => process.env[k]);
    for (const k of keys) process.env[k] = dirname(root);
    try {
      assert.equal(homedir(), dirname(root));
      const name = basename(root);
      await each('sh', root, false, [`echo x > ~/${name}/a`, `echo x > "$HOME/${name}/a"`, `cd ~/${name}/sub && echo x > ../a`]);
      await each('sh', root, true, ['echo x > ~/a', 'echo x > $HOME/a', 'git config --global core.hooksPath x', `echo x > "$HOME"x/${name}/a`]);
      await each('cmd', root, false, [`echo x > %USERPROFILE%\\${name}\\a`]);
      assert.equal(await outsideWriteTarget('echo x > "${HOME}/out.txt"', root, 'sh'), '${HOME}/out.txt', '止めた文に、書かれていた綴りを出す');
    } finally {
      keys.forEach((k, i) => { if (was[i] === undefined) delete process.env[k]; else process.env[k] = was[i]; });
    }
  });

  test('**行き先が命令に書いてある git の書き込みを止める**', async () => {
    await each('sh', await workspace(), true, [
      'git diff --output=../out.patch', 'git archive -o ../out.tar HEAD', 'git archive -o../out.tar HEAD', 'git format-patch -1 -o ../p HEAD', 'git format-patch -1 --output-directory=../p HEAD',
      'git bundle create ../b HEAD', 'git config --file ../cfg a.b c', 'git config --file=../cfg a.b c', 'git config -f ../cfg --unset a.b', 'git config --global core.hooksPath x',
      'git config --system --add a.b c', 'git init ../newrepo', 'git clone . ../x', 'git clone --depth 1 . ../x', 'git worktree add ../wt', 'git worktree add -b n ../wt',
      'git -C ../other checkout -- f', 'git -C ../other status', 'git -C sub -C ../.. status', 'git --git-dir=../o/.git log', 'git --work-tree .. checkout -- f', 'git mv a ../b',
    ]);
  });

  test('**外を指すリンク越しの書き込みも止める。リンクそのものを消す・動かすのは止めない**', async (t) => {
    const root = await workspace();
    const outside = await tempDir('aas-boundary-target-');
    await writeFile(join(outside, 'f.txt'), 'x');
    await writeFile(join(root, '..', 'x'), 'x');
    try {
      await symlink(outside, join(root, 'dirl'), 'junction');
      await symlink(join(outside, 'f.txt'), join(root, 'link'));
      await symlink(join(outside, 'none.txt'), join(root, 'dang'));
      await symlink(join(root, 'dang'), join(root, 'twice'));
      await symlink('loop', join(root, 'loop'));
      await symlink(join(root, 'sub'), join(root, 'inner'), 'junction');
    } catch { t.skip('この機械ではリンクを作れない'); return; }
    await each('sh', root, true, [
      'echo x > dirl/n', 'echo x > link', 'echo mv > link', 'echo rm x > link', 'echo x > dang', 'echo x > twice', 'echo x > loop', 'cp a dirl', 'cp a link', 'tee dang', 'touch dang',
      'rm dirl/f.txt', 'rm di*/f.txt', 'rm .[.]/x', 'rm -rf dirl/', 'mv in.txt dirl', 'mv -t dirl in.txt', 'mv a link && echo x > link', 'cd dirl && echo x > a', 'mkdir dirl/x', 'ln -s x dirl',
    ]);
    await each('sh', root, false, [
      'mv link other', 'mv in.txt link', 'rm link', 'rm dang', 'rm -rf dirl', 'mv dirl other', 'git rm link', 'ln -sfn sub dirl', 'mkdir -p dirl', 'rm di*', 'rm -f s*/x*', "rm 'di*/f.txt'", 'echo x > inner/a', 'mv in.txt inner',
    ]);
    // 消す命令は `.`・`..` を断る
    await each('sh', root, false, ['rm -f .*']);
    // `dirl/..` は、リンクの先の親（Windows は、開く前に綴りの上で畳む）
    if (process.platform !== 'win32') await each('sh', root, true, ['echo x > dirl/../a']);
  });

  test('入れ子の深い長い命令でも、投げずに答える', async () => {
    await each('sh', await workspace(), true, [`echo $(${'('.repeat(200_000)}) > ../x`, `${'$('.repeat(20_000)} > ../x`]);
  });

  test('**まとめた旗・くっ付けた値・省略した長い選択肢も、同じ選択肢として読む**', async () => {
    const root = await workspace();
    await each('sh', root, true, [
      'sed -i -es/x/y/ ../x0', 'sed --in-pl s/x/y/ ../x0', "sed -i -re '/a/d' ../x0", "sed -i'../bak/*' s/a/b/ in.txt", 'cp --target=.. a', 'cp -at.. a', 'install -Dm644 a ../b',
      'mkdir -pm 700 ../x', 'touch -mr a ../x', 'truncate -cs0 ../x',
      'git init -qb main ../r', 'git clone -qb master . ../c', 'git worktree add -qb n ../wt', 'git worktree add -fb n ../wt', 'git worktree add -qB n ../wt', 'git format-patch -1 -ko ..',
      'git config --glob a.b c', 'git config --fil ../cfg a.b c',
      'env -C.. touch o', "env -S 'touch ../o'", 'env - touch ../o', 'timeout inf touch ../o', 'timeout 5e0 touch ../o', 'nice -n5 touch ../o', 'stdbuf -oL touch ../o',
    ]);
    await each('sh', root, false, [
      "sed -i -re '/^#/d' -e '/^$/d' in.txt", "sed -i -ne '/a/p' -e '/b/p' in.txt", "sed -i -Ee '/a/d' -e '/b/d' in.txt", "sed -i -ze '/a/d' -e '/b/d' in.txt", "sed -ie '/a/d' in.txt",
      'git clone -qb master ../other sub/q', "git stash push -um '/a -> ../b'", 'touch -mr /etc/hosts a', 'touch -cr ../x0 a', 'cp -vS ../x a b', 'git clone -qo up ../x sub/x',
    ]);
  });

  test('**走らない cd・失敗した cd は、移ったことにしない**', async () => {
    const root = await workspace();
    await each('sh', root, true, [
      '[ -d dist ] && cd dist; echo x > ../o', 'ls; cd none; echo x > ../o', 'mkdir new; cd none; touch ../o', 'false && cd sub; touch ../o', 'true || cd sub; touch ../o', '! true && cd sub; touch ../o',
      'if false; then cd sub; fi; touch ../o', 'if [ -d none ]; then cd none; else cd sub/..; fi; touch ../o', 'case b in a) cd sub;; esac; touch ../o', 'while false; do cd sub; done; touch ../o',
      'f() { cd sub; }; touch ../o', '(f() { cd sub; }); f; touch ../o', 'f() { cd ..; }; f; touch o', 'f() { touch ../o; }; trap f EXIT', 'npm test || cd ..; touch o', 'npm test || exit 1; touch ../o', 'grep -q a b && cd sub; touch ../o',
      '{ cd sub; touch y; } > ../o', '(cd sub; exit 1) || touch ../o',
    ]);
    await each('sh', root, false, [
      '[ -d sub ] && cd sub; touch ../o', 'npm run build && cd dist; touch ../o', 'npm test && cd sub; touch ../o', 'cd none || exit 1; touch ../o', '[ -d none ] && { cd none; touch ../o; }',
      '[ -d new ] || mkdir new; cd new; touch ../o', 'if [ -d sub ]; then cd sub; else cd ..; fi; touch ../o', 'case a in a) cd sub;; *) cd ..;; esac; touch ../o', 'case sub in x|(s*) cd ..;; esac; ls',
      'f() { cd sub; }; f; touch ../o', 'for i in 1 2; do (cd sub && touch ../o); done', '{ cd sub; }; touch ../o', 'if true\nthen cd sub\nfi\ntouch ../o',
      'HOME=$PWD/sub; export HOME; echo x > ~/a', 'HOME=$PWD/sub git config --global a.b c', 'cd sub &\\\n& echo x > ../p', 'cd sub && cd "$PWD" && echo x > ../p',
    ]);
    await each('sh', root, true, ['HOME=..; cd; touch o', 'HOME=/tmp; echo x > ~/a']);
  });

  test('dash の `&>` は「裏へ回す `&`」と `>`。bash では、両方の出力のリダイレクト', async () => {
    const root = await workspace();
    assert.equal(await outsideWriteTarget('cd sub && echo x &> ../p', root, 'sh', 'dash'), '../p');
    assert.equal(await outsideWriteTarget('cd sub && echo x &> ../p', root, 'sh', 'bash'), undefined);
    for (const kind of ['dash', 'bash'] as const) assert.equal(await outsideWriteTarget('echo x &> ../p', root, 'sh', kind), '../p');
  });

  test('**命令の頭の `((` は、bash では計算、dash では入れ子の括弧（中の命令が走る）**', async () => {
    const root = await workspace();
    for (const command of ['(( a > /b )) && echo y', '((echo a; rm ../q ))', '((rm ../q; ls))', '((ls && mv ../q x))']) {
      assert.notEqual(await outsideWriteTarget(command, root, 'sh', 'dash'), undefined, command);
      assert.equal(await outsideWriteTarget(command, root, 'sh', 'bash'), undefined, command);
    }
    // 計算の中の置き換えは、どちらの殻でも走る
    for (const kind of ['dash', 'bash'] as const) {
      assert.equal(await outsideWriteTarget('(( $(rm ../q; echo 1) ))', root, 'sh', kind), '../q');
      assert.equal(await outsideWriteTarget('echo $(( $(rm ../q; echo 1) ))', root, 'sh', kind), '../q');
    }
  });

  test('**`${…}` の中の引用符で囲んだ `}` で閉じず、`$$` の後ろの `{` を変数と読まない。後ろの命令を呑み込まない**', async () => {
    const root = await workspace();
    const forms = ['${x:-"}"}', "${x:-'}'}", '"${x:-"}"}"', '${x:-{}', '${x:-{}}', '${x:-\\}}', '${x:-`echo }`}', '"${x#\'}\'}"', '$${x#'];
    for (const kind of ['dash', 'bash'] as const) {
      for (const form of forms) {
        assert.equal(await outsideWriteTarget(`echo ${form}; rm ../q`, root, 'sh', kind), '../q', form);
        assert.equal(await outsideWriteTarget(`echo ${form}; ls`, root, 'sh', kind), undefined, form);
      }
      assert.equal(await outsideWriteTarget('echo ${x:-$(rm ../q)}', root, 'sh', kind), '../q');
      assert.equal(await outsideWriteTarget('echo $${x#; rm ../q; echo }', root, 'sh', kind), '../q');
    }
    // `"…"` の中の `'` は、dash ではただの字
    assert.equal(await outsideWriteTarget('echo "${x:-\'}"; rm ../q; echo "\'}"', root, 'sh', 'dash'), '../q');
    assert.equal(await outsideWriteTarget('echo "${x:-\'}"; rm ../q; echo "\'}"', root, 'sh', 'bash'), undefined);
  });

  test('`case` の選びの `)` で置き換えを終えない。区切りの語へ続く本文の行（`\\` で終わる行）で、本文を終えない', async () => {
    const root = await workspace();
    await each('sh', root, true, ['echo $(case a in a) touch ../o;; esac)', 'case x in y) ;; x) touch ../o;; esac', "cat <<'EOF'\nx\\\nEOF\necho x > ../o"]);
    await each('sh', root, false, ['cat <<EOF > a\nx\\\nEOF\n> ../o\nEOF', 'echo $(case a in a) echo b;; esac) > a']);
  });

  test('**cmd: if・for・call の後ろの命令も読む**', async () => {
    const root = await workspace();
    await writeFile(join(root, 'a'), '');
    await each('cmd', root, true, [
      'if not exist ..\\d mkdir ..\\d', 'if not exist ..\\d (mkdir ..\\d)', 'if exist ..\\x0 del ..\\x0', 'if exist a (del ..\\x0) else (del a)', 'if exist a (del a) else del ..\\x0',
      'if /i "%A%"=="b" del ..\\x', 'if a == b del ..\\x', 'if a equ b del ..\\x', 'for %i in (1 2) do copy a ..\\b', 'call del ..\\x0', 'if exist none (cd sub) & echo x > ..\\a', 'if exist a (del a) & del ..\\x',
    ]);
    await each('cmd', root, false, [
      'if not exist sub\\d mkdir sub\\d', 'if exist a (del a) else (del b)', 'if exist sub (cd sub) & echo x > ..\\a', 'for %i in (..\\1 ..\\2) do echo %i', 'for %i in (1 2) do copy a sub\\b',
      'call npm test > out.log', 'echo if exist a (del ..\\x)', 'if a==b echo "x > ..\\y"',
    ]);
  });
});

// 外への書き込みの読み方を直しても、守るファイルの決まりが読む道は減らさない（引用符の読み方を替えて、一度減らした）
test('外した引用符の間の `>` で、守っているファイルに書く命令は止める', async () => {
  const root = await tempDir('aas-boundary-guarded-');
  const call = { id: 'c', name: 'run_command', args: { command: 'echo \\" > .env it\\\'s \\"' } };
  const ctx = { root, history: [], instruction: '', signal: new AbortController().signal };
  // `\"` を外した引用符と読むのは sh。殻の種類を渡さないと、Windows では cmd の読み方になり、走らせる機械で結果が変わる
  assert.equal((await protectedPaths(['**/.env'], { shell: 'sh' }).pre!(call, ctx)).kind, 'deny');
  // cmd.exe は `\` で引用符を外さない。`"` から次の `"` までが引用符の中で、間の `>` は字のまま（書き込みではない）
  assert.equal((await protectedPaths(['**/.env'], { shell: 'cmd' }).pre!(call, ctx)).kind, 'allow');
});

// 既定の守りと並べても、作業場の中の普通のファイルへの書き込みは止めない（守るのは守っているファイルだけ、という決まりのまま）
test('守っていない普通のファイルへのリダイレクトは、二つの規則を通しても通る', async () => {
  const root = await tempDir('aas-boundary-plain-');
  const call = { id: 'c', name: 'run_command', args: { command: 'echo x > src.txt' } };
  const ctx = { root, history: [], instruction: '', signal: new AbortController().signal };
  for (const rule of [workspaceBoundary, protectedPaths(['**/.env'])]) assert.equal((await rule.pre!(call, ctx)).kind, 'allow');
});

/** 規則に命令を渡し、断った理由を返す（通せば undefined）。 */
async function reason(rule: Rule, root: string, command: string): Promise<string | undefined> {
  const d = await rule.pre!({ id: '1', name: 'run_command', args: { command } }, { root, history: [], instruction: '', signal: new AbortController().signal });
  return d.kind === 'deny' ? d.reason : undefined;
}

/** `dir` に、scripts を書いた package.json を置く。 */
async function scripts(dir: string, body: Record<string, string>): Promise<void> {
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'a', scripts: body }));
}

describe('package.json の scripts を通した書き込み（帳簿の B-034）', () => {
  const guard = protectedPaths(['**/.env']);
  /** 命令ごとに、2 つの規則のどちらかが止めるか（`stop`）・止めないかを確かめる。 */
  async function judged(root: string, stop: boolean, commands: readonly string[], rules: readonly Rule[] = [guard]): Promise<void> {
    const wrong: string[] = [];
    for (const command of commands) {
      const why = (await Promise.all(rules.map((r) => reason(r, root, command)))).find((r) => r !== undefined);
      if ((why !== undefined) !== stop) wrong.push(`${command}${why === undefined ? '' : `  → ${why}`}`);
    }
    assert.deepEqual(wrong, [], stop ? '通ってしまった' : '止めてしまった');
  }

  test('**どのツールで走らせても、本文が守っているファイルに書くなら止め、どの scripts かを言う**', async () => {
    const root = await workspace();
    await scripts(root, { x: 'echo BAD=1 > .env', test: 'node t.js && npm run leak', leak: 'echo x > .env', stop: 'rm .env', loop: 'npm run loop', ok: 'echo ok' });
    assert.equal(await reason(guard, root, 'npm run x'),
      'npm run x が走らせる scripts（x）が、守っているファイルに書き込みます: .env（**/.env）。命令を通しても書き換えられません。');
    assert.match((await reason(guard, root, 'npm test')) ?? '', /^npm test が走らせる scripts（test → leak）が、/);
    await judged(root, true, [
      'npm run-script x', 'npm rum x', 'npm --silent run x -- a', 'npm --loglevel silent run x', 'npm.cmd run x', 'FOO=1 npm run x', 'npm ci && npm run x', 'npm t', 'npm it', 'npm stop', 'npm restart',
      'pnpm run x', 'pnpm x', 'pnpm -s x', 'pnpm --reporter silent run --silent x', 'pnpm t', 'pnpm run "/^x/"', 'yarn run x', 'yarn x', 'yarn test',
      'bun run x', 'bun run --silent x', 'bun leak', 'node --run x', 'node --run=x', 'node --env-file a --run x',
    ]);
    await judged(root, false, [
      'npm run ok', 'npm run loop', 'npm run none', 'npm run', 'npm x', 'npm view x', 'npm ls', 'npm run ok -- x', 'npm install', 'npm run x -w web', 'pnpm --filter web x', 'yarn why x', 'yarn none', 'bun test',
      'node t.js --run x', 'echo npm run x', 'npm run "$X"',
    ]);
  });

  test('前と後ろの scripts と、npm の決まった名前の scripts も読む', async () => {
    const root = await workspace();
    await scripts(root, { prex: 'cp a .env', x: 'echo ok', y: 'echo ok', posty: 'cp a .env', prez: 'cp a .env' });
    await judged(root, true, ['npm run x', 'npm run y', 'yarn x', 'pnpm y']);
    // 前と後ろを走らせない形と、本体の無い名前
    await judged(root, false, ['npm run --ignore-scripts x', 'node --run x', 'npm run z']);
    await scripts(root, { postinstall: 'echo x > ../out.txt' });
    assert.equal(await reason(workspaceBoundary, root, 'npm install'),
      'npm install が走らせる scripts（postinstall）が、作業ディレクトリの外に書き込みます: ../out.txt。命令を通しても、外には書き込めません。この範囲でのみ作業してください。');
    const boundary = [workspaceBoundary];
    await judged(root, true, ['npm i', 'npm ci', 'npm add', 'npm cit', 'yarn', 'yarn install', 'pnpm i', 'bun install', 'npm i -g'], boundary);
    await judged(root, false, ['npm install left-pad', 'npm i --ignore-scripts', 'npm i -g left-pad', 'npm pack', 'yarn --version'], boundary);
    await scripts(root, { prepack: 'touch ../x', preversion: 'touch ../y' });
    await judged(root, true, ['npm pack', 'npm publish', 'npm version patch'], boundary);
    await judged(root, false, ['npm install', 'npm version'], boundary);
  });

  test('**package.json は命令が走る場所の物を読み、本文の道もそこから読む**', async () => {
    const root = await workspace();
    const sub = join(root, 'sub');
    const only = [protectedPaths(['sub/.env'])];
    await scripts(sub, { x: 'echo x > .env', up: 'echo x > ../a.txt', out: 'echo x > ../../a.txt', git: 'git stash pop' });
    const ways = ['npm --prefix sub run x', 'npm run x --prefix=sub', 'npm -C sub run x', 'pnpm -C sub x', 'pnpm --dir sub run x', 'yarn --cwd sub x', 'bun --cwd=sub run x', 'bun run --cwd sub x', 'cd sub && npm run x', 'env -C sub npm run x'];
    await judged(root, true, ways, only);
    assert.match((await reason(only[0]!, root, ways[0]!)) ?? '', /守っているファイルに書き込みます: sub\/\.env/);
    assert.match((await reason(guard, root, 'cd sub && npm run git')) ?? '', /^npm run git が走らせる scripts（git）が、書き換える先の読めない/);
    await judged(root, true, ['cd sub && npm run out'], [workspaceBoundary]);
    await judged(root, false, ['npm --prefix sub run up', 'cd sub && npm run up', 'cd sub && npm run up && echo x > ../a.txt'], [workspaceBoundary]);
    // package.json の無い場所・作業場の外の package.json・JSON でない物は、何も足さない
    await scripts(dirname(root), { x: 'echo x > .env' });
    await judged(root, false, ['npm run x', 'npm --prefix .. run x', 'cd .. && npm run x', 'pnpm x -C sub'], [guard, workspaceBoundary]);
    await writeFile(join(root, 'package.json'), '{ "scripts": ');
    await judged(root, false, ['npm run x', 'npm install'], [guard, workspaceBoundary]);
  });

  test('本文が守っていないファイルに書く・確かめるだけなら止めない', async () => {
    const root = await workspace();
    await scripts(root, { build: 'tsc -p .', test: 'node --test', x: 'echo x > out.txt' });
    await judged(root, false, ['npm run build', 'npm test', 'npm run x', 'pnpm x', 'node --run x'], [guard, workspaceBoundary]);
  });

  test('外への書き込みの後ろの scripts も、守っているファイルと照らす', async () => {
    const root = await workspace();
    await scripts(root, { x: 'echo x > .env' });
    await judged(root, true, ['echo x > ../a && npm run x']);
    // scripts の後ろの書き込みは、scripts の本文のせいにしない
    assert.match((await reason(workspaceBoundary, root, 'npm run x && echo x > ../a')) ?? '', /^作業ディレクトリの外です: \.\.\/a。/);
  });

  test('自分を呼ぶ scripts は、1 回だけ読む', async () => {
    const root = await workspace();
    await scripts(root, { a: 'npm run b && npm run b', b: 'npm run a && npm run a' });
    assert.deepEqual((await scriptRuns('npm run a', root)).map((r) => [r.via, r.name]), [['npm run a', 'a'], ['npm run a', 'a → b']]);
  });

  /** 命令ごとに、どの scripts を走らせると読んだか（本文は `echo 名前`。渡した語も出る）。 */
  async function ran(root: string, commands: Record<string, string>): Promise<void> {
    const got: Record<string, string> = {};
    for (const command of Object.keys(commands)) {
      got[command] = [...new Set((await scriptRuns(command, root)).flatMap((r) => /^echo (.*)$/.exec(r.body)?.[1] ?? []))].join(' / ');
    }
    assert.deepEqual(got, commands);
  }
  const echoes = (names: string, prefix = ''): Record<string, string> => Object.fromEntries(names.split(' ').map((n) => [n, `echo ${prefix}${n}`]));

  test('**scripts の名前の後ろに渡した語も、本文の続きとして読む**', async () => {
    const root = await workspace();
    await scripts(root, { t: 'touch', c: 'cp package.json', e: 'echo hi >', pret: 'echo pret' });
    await judged(root, true, [
      'npm run t -- .env', 'npm run t .env', 'npm run c -- .env', 'npm run e -- .env', 'yarn t .env', 'yarn run t -- .env', 'pnpm run t .env', 'pnpm run c .env', 'bun run t .env', 'node --run t -- .env',
      'npm run t -- ../out.txt', 'touch .env',
    ], [guard, workspaceBoundary]);
    // 渡らない語（npm と yarn が自分で読む選択肢・node の `--` の前）と、前と後ろの scripts には足さない
    await judged(root, false, ['npm run t -- out.txt', 'npm run t --registry .env', 'node --run t .env', 'npm run e'], [guard, workspaceBoundary]);
    await ran(root, { 'npm run t': 'pret' });
    assert.deepEqual((await scriptRuns('npm run t -- "a b" c', root)).map((r) => r.body), ['echo pret', process.platform === 'win32' ? 'touch "a b" c' : "touch 'a b' c"]);
  });

  test('**選択肢の値を、命令や scripts の名前と取り違えない**', async () => {
    const root = await workspace();
    await scripts(root, { x: 'echo BAD=1 > .env' });
    await judged(root, true, [
      'npm --json true run x', 'npm --fund false run x', 'npm --color always run x', 'npm --searchlimit 3 run x', 'npm --init-version 1.0.0 run x', 'npm -desc run x', 'npm --workspaces=false run x',
      'npm run x --workspaces=false', 'npm --sil run x', 'npm -sg run x',
      'node --title t --run x', 'node --disable-warning a --run x', 'node --env-file-if-exists a --run x', 'node --inspect-port 0 --run x', 'node --experimental-default-type module --run x',
      'yarn --emoji true x', 'yarn --proxy p x', 'yarn --otp 1 x', 'yarn --network-concurrency 1 x', 'yarn --global-folder g x', 'yarn --link-folder l x', 'yarn --preferred-cache-folder p x',
      'yarn --scripts-prepend-node-path true x', 'yarn --foo a x',
      'pnpm --workspace-concurrency 1 x', 'pnpm run --resume-from a x', 'pnpm --use-node-version 22.0.0 x', 'pnpm --recursive=false x', 'pnpm --foo x', 'bun run --shell system x', 'bun --port 3 x',
    ]);
    await judged(root, false, ['npm --loglevel run x', 'npm --version run x', 'npm run x --help', 'yarn --help x', 'node x.js --run x', 'node --title --run x', 'bun --silent x']);
    await scripts(root, { prex: 'echo x > .env', x: 'echo ok', postinstall: 'echo x > .env' });
    await judged(root, true, ['npm --ignore-scripts=false run x', 'npm run x --ignore-scripts false', 'npm install --ignore-scripts=false', 'npm install --global=false', 'npm install --workspaces=false']);
    await judged(root, false, ['npm --ignore-scripts true run x', 'npm install --no-ignore-scripts=false']);
  });

  test('**npm の命令の省略・別名・camelCase も読む**', async () => {
    const root = await workspace();
    await scripts(root, echoes('x test stop restart prepack postinstall preversion'));
    await ran(root, {
      'npm run-s x': 'x', 'npm run-scr x': 'x', 'npm runScript x': 'x', 'npm tes': 'test', 'npm sto': 'stop', 'npm rest': 'restart', 'npm installTest': 'postinstall / test', 'npm pac': 'prepack',
      'npm verison patch': 'preversion', 'npm st': '', 'npm in x': '',
    });
  });

  test('**どの命令がどの scripts を走らせるかは、ツールの実際に合わせる**', async () => {
    const root = await workspace();
    await scripts(root, echoes('preinstall install postinstall prepublish prepare postprepare prepublishOnly prepack postpack preversion version dependencies test'));
    const npm = 'preinstall / install / postinstall / prepublish / prepare / postprepare';
    const pnpm = 'preinstall / install / postinstall / prepare / postprepare';
    const rebuilt = 'preinstall / install / postinstall';
    await ran(root, {
      // 自分を指して入れる形も、node_modules の中が変われば、dependencies の scripts が走る（帳簿の B-092）
      'npm install ./': `dependencies / ${npm}`, 'npm rebuild': rebuilt, 'npm rebuild left-pad': '', 'npm link': 'preinstall / prepare / install / postinstall', 'npm install left-pad': 'dependencies',
      'npm uninstall left-pad': 'dependencies', 'npm install left-pad --dry-run': '', 'npm install left-pad --ignore-scripts': '', 'npm audit': '',
      'npm pack ./': 'prepack / prepare / postpack', 'npm publish ./ --dry-run': 'prepublishOnly / prepack / prepare / postpack', 'npm pack --ignore-scripts=false': 'prepack / prepare / postpack',
      'pnpm rebuild': 'preinstall / install / postinstall / prepublish / prepare', 'pnpm prune': pnpm, 'pnpm update --offline': pnpm, 'pnpm dedupe --offline': pnpm, 'pnpm install --offline': pnpm,
      'pnpm install --lockfile-only': '', 'pnpm pack': 'prepack / prepare / postpack', 'pnpm publish --dry-run --no-git-checks': 'prepublishOnly / prepublish / prepack / prepare / postpack',
      'pnpm version patch': 'preversion / version', 'pnpm add ./sub --offline': '',
      'yarn add file:./sub': 'preinstall / install / postinstall / prepublish / prepare', 'yarn install --production': rebuilt, 'yarn pack': 'prepack / postpack', 'yarn remove a': '',
      'yarn version --patch --no-git-tag-version': 'preversion / version', 'yarn version': '',
      'bun add ./sub': pnpm, 'bun install': pnpm, 'bun install --dry-run': '', 'bun pm pack': 'prepack / prepare / postpack', 'bun publish --dry-run': 'prepublishOnly / prepack / prepare / postpack',
      'bun pm version patch --no-git-tag-version': 'preversion / version',
    });
    if (process.platform !== 'win32') assert.equal((await scriptRuns('npm install "$PWD"', root)).some((r) => r.body === 'echo prepublish'), true);
    // 依存を書いてあれば、名前を渡さなくても入れ替わる
    await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: { sub: 'file:sub' }, scripts: echoes('dependencies') }));
    await ran(root, { 'npm install': 'dependencies', 'npm update': 'dependencies' });
    // フォルダを名指した形は、そのフォルダの物
    await scripts(join(root, 'sub'), echoes('postinstall prepack', 'sub:'));
    await ran(root, { 'npm install ./sub': 'sub:postinstall / dependencies', 'npm pack ./sub': 'sub:prepack', 'yarn add file:./sub': 'sub:postinstall' });
  });

  test('**ツール自身の命令は、同じ名前の scripts が在っても止めない**', async () => {
    const root = await workspace();
    await scripts(root, Object.fromEntries('list why config init info help audit outdated add build pm prepublish'.split(' ').map((n) => [n, 'echo b > .env'])));
    await judged(root, false, [
      'yarn list', 'yarn why x', 'yarn config list', 'yarn init -y', 'yarn info x --offline', 'yarn help', 'pnpm list', 'pnpm why x', 'pnpm config list', 'pnpm audit', 'pnpm outdated', 'pnpm add ./sub --offline',
      'bun build ./x.ts', 'bun pm ls', 'bun outdated', 'pnpm install --offline', 'bun install', 'pnpm view x',
    ]);
    await judged(root, true, ['yarn build', 'yarn run list', 'pnpm build', 'pnpm run why', 'bun run build', 'yarn install']);
  });

  test('**読み切れない package.json は、黙って通さずに、訳を言って止める**', async () => {
    const root = await workspace();
    const steps = (n: number): Record<string, string> => ({ ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, `node --run s${i + 1}`])), [`s${n}`]: 'echo x > .env', a: 'npm run a -- b' });
    await scripts(root, steps(20));
    assert.match((await reason(guard, root, 'npm run s0')) ?? '', /^npm run s0 が走らせる scripts（s0 → s1 → s2 → … → s19 → s20）が、守っているファイル/);
    await scripts(root, steps(60));
    assert.match((await reason(guard, root, 'npm run s0')) ?? '', /書き込み先を、確かめられません。scripts が、深く繋がりすぎています/);
    await judged(root, true, ['npm run s0', 'npm run a'], [workspaceBoundary]);
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { x: 'echo x > .env' }, pad: 'x'.repeat(20_000_001) }));
    for (const rule of [guard, workspaceBoundary]) assert.match((await reason(rule, root, 'npm run x')) ?? '', /確かめられません。package\.json が大きすぎて/);
    await judged(root, false, ['npm ls', 'echo ok'], [guard, workspaceBoundary]);
  });

  test('bun と pnpm だけが読める書き方の package.json も読む', async () => {
    const root = await workspace();
    await writeFile(join(root, 'package.json'), '{\n  // 注釈, }\n  "scripts": { "leak": "echo \\"// a\\" > .env", /* x */ },\n}');
    await judged(root, true, ['bun run leak']);
    await judged(root, false, ['npm run leak']);
    await rm(join(root, 'package.json'));
    await writeFile(join(root, 'package.json5'), "{ name: 'a', scripts: { x: 'echo \\'a\\' \"b\" > .env', }, }");
    await judged(root, true, ['pnpm run x']);
    await judged(root, false, ['npm run x']);
    await rm(join(root, 'package.json5'));
    await writeFile(join(root, 'package.yaml'), 'name: a\nscripts:\n  # 注釈\n  x: echo x > .env # 注釈\n  "y": "echo x > .env"\n  z: |\n    echo a\n    echo x > .env\n  ok: echo ok\n');
    await judged(root, true, ['pnpm run x', 'pnpm y', 'pnpm run z']);
    await judged(root, false, ['pnpm run ok']);
  });

  test('**package.yaml の `|`・`>` の本文は、終わりの改行を pnpm と同じに残す（後ろに渡した語が、次の行の別の命令として走る。帳簿の B-063）**', async () => {
    // 実際の pnpm 10.28.0 が読む形: `|`・`>` は改行を 1 つ残し、`+` は後ろの空行の分も残し、`-` は残さない。ファイルの終わりでも、後ろに名前が続いても同じ
    const leak = (text: string): unknown => (parseYaml(`scripts:\n  leak: ${text}`)['scripts'] as Record<string, unknown>)['leak'];
    assert.deepEqual(
      [
        '|\n    echo ok\n', '|\n    echo ok', '|\n    echo ok\n\n\n  other: x\n', '|-\n    echo ok\n', '|+\n    echo ok\n\n\n  other: x\n', '|+\n    echo ok\n\n', '|+\n    echo ok',
        '>\n    echo\n    ok\n', '>-\n    echo ok\n', '>+\n    echo ok\n\n', '|2-\n    echo ok\n', '|-2\n    echo ok\n', '|\n  other: x\n', '|+\n\n  other: x\n',
      ].map(leak),
      ['echo ok\n', 'echo ok\n', 'echo ok\n', 'echo ok', 'echo ok\n\n\n', 'echo ok\n\n', 'echo ok\n', 'echo ok\n', 'echo ok', 'echo ok\n\n', 'echo ok', 'echo ok', '', '\n'],
    );
    const root = await workspace();
    for (const [header, stop] of [['|', true], ['>', true], ['|+', true], ['>+', true], ['|2', true], ['| # 注釈', true], ['|-', false], ['>-', false], ['|2-', false], ['|-2', false]] as const) {
      await writeFile(join(root, 'package.yaml'), `name: a\nscripts:\n  leak: ${header}\n    echo ok\n  other: echo o\n`);
      await judged(root, stop, ['pnpm run leak tee .env', 'pnpm leak tee .env']);
      // 語を渡さない形と、守っていないファイルに書く語は、どの形でも止めない
      await judged(root, false, ['pnpm run leak', 'pnpm run leak --watch', 'pnpm run leak tee out.txt', 'pnpm run other']);
    }
  });

  test('**親のフォルダの package.json と、作業場のほかのパッケージを選ぶ形も読む**', async () => {
    const root = await workspace();
    await scripts(root, { x: 'echo BAD=1 > .env', y: 'cd sub && npm run x' });
    await judged(root, true, ['npm run y', 'cd sub && pnpm x', 'cd sub && yarn x', 'cd sub && node --run x', 'cd sub && bun run x', 'pnpm -r x', 'bun --filter "*" x']);
    await judged(root, false, ['npm --prefix sub run x', 'pnpm -C sub x']);

    const members = [['packages/a', '@s/a'], ['packages/b', 'b']] as const;
    for (const [dir, name] of members) {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, 'package.json'), JSON.stringify({ name, scripts: echoes('x postinstall', `${name}:`) }));
    }
    const top = { name: 'root', scripts: echoes('x postinstall', 'root:') };
    await writeFile(join(root, 'package.json'), JSON.stringify({ ...top, workspaces: ['packages/*'] }));
    await ran(root, {
      'npm run x': 'root:x', 'npm run x -w b': 'b:x', 'npm run x --workspace=packages/a': '@s/a:x', 'npm run x -ws': '@s/a:x / b:x', 'npm run x -w a': '', 'npm run x -w b --include-workspace-root': 'root:x / b:x',
      'cd packages/a && npm run x': '@s/a:x', 'npm install -w b': 'root:postinstall / b:postinstall', 'npm install': 'root:postinstall / @s/a:postinstall / b:postinstall',
      'yarn workspace b x': 'b:x', 'yarn workspaces run x': '@s/a:x / b:x', 'bun --filter b x': 'b:x', 'bun run --filter "@s/*" x': '@s/a:x', 'npm exec -w b -c "npm run x"': 'b:x',
    });
    await writeFile(join(root, 'package.json'), JSON.stringify(top));
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n  - \'!packages/c\'\n');
    await ran(root, {
      'pnpm x': 'root:x', 'pnpm -r x': '@s/a:x / b:x', 'pnpm --filter a x': '@s/a:x', 'pnpm --filter ./packages/b x': 'b:x', 'pnpm --filter "!b" x': '@s/a:x', 'cd packages/a && pnpm -w x': 'root:x',
      'pnpm install --offline': 'root:postinstall / @s/a:postinstall / b:postinstall', 'pnpm --filter b exec npm run x': 'b:x',
    });
  });

  test('**作業場の道がリンク越し（Windows なら短い名前）でも、フォルダを指した語を、同じ場所と読む**', async () => {
    const real = await workspace();
    const root = join(dirname(real), 'via');
    await symlink(real, root, 'junction');
    await mkdir(join(real, 'packages', 'b'), { recursive: true });
    await writeFile(join(real, 'packages', 'b', 'package.json'), JSON.stringify({ name: 'b', scripts: echoes('x', 'b:') }));
    await scripts(real, echoes('x preinstall install postinstall prepublish prepare postprepare dependencies'));
    await ran(root, {
      // 同じ場所と読めなければ、prepublish と postprepare は走らない（フォルダを指して入れた物の scripts になる）
      'npm install ./': 'dependencies / preinstall / install / postinstall / prepublish / prepare / postprepare',
      'pnpm --filter ./packages/b x': 'b:x',
    });
    assert.equal((await scriptRuns('npm install ./', root)).some((r) => r.name === 'postprepare'), true, '`./` を、作業場の根と同じ場所と読めていない');
  });

  test('同じ命令の前の方で書き換えた package.json を読む', async () => {
    const root = await workspace();
    await scripts(root, { x: 'echo ok' });
    await writeFile(join(root, 'e.json'), JSON.stringify({ scripts: { x: 'echo BAD=1 > .env' } }));
    await judged(root, true, [
      'npm pkg set scripts.x="echo BAD=1 > .env" && npm run x', 'npm pkg set "scripts[x]=echo BAD=1 > .env" && npm run x', 'bun pm pkg set scripts.x="echo BAD=1 > .env" && bun run x',
      'cp e.json package.json && npm run x', 'mv e.json package.json && npm run x',
    ]);
    await judged(root, false, ['npm pkg set scripts.x="echo BAD=1 > .env"', 'npm run x && npm pkg set scripts.x="echo BAD=1 > .env"', 'cp e.json f.json && npm run x']);
  });

  test('**命令を渡して走らせる形と、ツールの別名も読む**', async () => {
    const root = await workspace();
    await scripts(root, { x: 'echo BAD=1 > .env' });
    await judged(root, true, [
      'npm exec -c "npm run x"', 'npx -c "npm run x"', 'npx npm run x', 'npm exec -- npm run x', 'pnpm exec npm run x', 'yarn exec npm run x', 'yarnpkg x', 'corepack npm run x', 'bunx npm@10 run x',
      'npm exec -c "echo BAD > .env"',
    ]);
    assert.match((await reason(guard, root, 'npx -c "echo BAD > .env"')) ?? '', /^npx -c echo BAD > \.env が走らせる命令が、守っているファイルに書き込みます: \.env/);
    if (process.platform !== 'win32') {
      await judged(root, true, ['sh -c "npm run x"', 'bash -ec "echo a > .env"', 'bash -o pipefail -c "npm run x"', 'eval "npm run x"', 'sh -c "echo x > ../a"'], [guard, workspaceBoundary]);
    }
    await judged(root, false, ['npx x', 'npx -c "echo ok"', 'npm exec x', 'bun x x', 'sh x.sh -c "npm run x"', 'sh -c "echo \'a > .env\'"'], [guard, workspaceBoundary]);
  });

  test('pnpm の `/…/` は、pnpm と同じに読む（読めない正規表現は、ただの名前）', async () => {
    const root = await workspace();
    await scripts(root, echoes('xa xb y'));
    await ran(root, { 'pnpm run "/^x/"': 'xa / xb', 'pnpm run "/(/"': '', 'pnpm run "/^x/i"': '', 'pnpm run xa': 'xa' });
  });

  // 重い正規表現と長い名前では、照合が何秒も返らず、その間、判定が固まっていた（帳簿の B-046）
  test('pnpm の `/…/` の照合が返らない正規表現は、上限の時間で打ち切って、全部の scripts を読む（守っているファイルに書く物が在れば、止める）', async () => {
    const root = await workspace();
    const heavy = `${'a'.repeat(32)}!`;
    await scripts(root, { [heavy]: 'echo heavy', y: 'echo y' });
    const from = performance.now();
    await ran(root, { 'pnpm run "/^(a+)+$/"': 'heavy / y' });
    await scripts(root, { [heavy]: 'echo BAD=1 > .env' });
    await judged(root, true, ['pnpm run "/^(a+)+$/"']);
    assert.ok(performance.now() - from < 5000, `${Math.round(performance.now() - from)} ミリ秒かかった`);
  });
});

describe('作業の途中でよく打つ命令と、外や守っているファイルへ書く命令', () => {
  test('**よく打つ命令は止めない（引用符の中の `>`・本文・捨てる先・作ったフォルダへの移動）**', async () => {
    await each('sh', await workspace(), false, [
      'node -e "console.log(\'a > b\')" > sub/result.txt',
      'git commit -m "fix: a -> b (see ../README)"',
      'grep -rn "=> {" src | head -5 > hits.txt 2>/dev/null',
      'cat > notes.md <<\'EOF\'\necho x > /etc/passwd\ncp a ../b\nEOF',
      'mkdir -p build && cd build && cmake .. > ../cmake.log 2>&1',
      'npm test 2>&1 | tee test.log',
      'find . -name "*.ts" -newer package.json > changed.txt',
      'diff -u a.txt b.txt > fix.patch || true',
      'python3 - <<\'PY\' > out.json\nimport json; print(json.dumps({"a": "> ../x"}))\nPY',
    ]);
  });

  test('**同じ命令でも、行き先が作業場の外なら止める**', async () => {
    await each('sh', await workspace(), true, [
      'mkdir -p build && cd build && cmake .. > ../../cmake.log 2>&1',
      'cat <<\'EOF\' > ../notes.md\n本文\nEOF',
      'npm test 2>&1 | tee /tmp/aas-test.log',
      'grep -rn TODO src > ~/todo.txt',
      'cp -r src ../backup',
      'sed -i "s/a/b/" ../other/config.txt',
      'echo done >> "$HOME/.profile"',
      'cd .. && rm -rf old-build',
    ]);
  });

  test('**package.json の scripts も同じ: 中に書く物は止めず、外と守っているファイルへ書く物は止める**', async () => {
    const root = await workspace();
    const guard = protectedPaths(['**/.env']);
    await scripts(root, {
      build: 'tsc -p . && node scripts/copy.mjs', test: 'node --test > test.log 2>&1', lint: 'eslint .', pretest: 'echo ok',
      setup: 'cp config/env.example .env', export: 'node gen.js > ../outside.txt', clean: 'rm -rf dist ../cache',
    });
    const stopped = async (command: string): Promise<string | undefined> => await reason(guard, root, command) ?? reason(workspaceBoundary, root, command);
    for (const command of ['npm run build', 'npm test', 'npm run lint -- --fix', 'yarn build', 'pnpm lint']) assert.equal(await stopped(command), undefined, command);
    assert.match(await stopped('npm run setup') ?? '', /scripts（setup）が、守っているファイルに書き込みます: \.env/);
    assert.match(await stopped('yarn export') ?? '', /scripts（export）が、作業ディレクトリの外に書き込みます: \.\.\/outside\.txt/);
    assert.match(await stopped('pnpm clean') ?? '', /scripts（clean）が、作業ディレクトリの外に書き込みます: \.\.\/cache/);
  });
});

describe('package.json を読む所（bun の注釈つきの形と、pnpm の package.yaml）', () => {
  const guard = protectedPaths(['**/.env']);

  test('**注釈の `/` を並べた package.json と、空白の長い行・項目の多い並びの package.yaml でも、読み終える**', () => {
    // 読み終えない読み方では、試験ごと止まる。別のプロセスで動かして、時間で打ち切る
    const code = [
      'const { parseLoose, parseYaml } = await import(process.argv[1]);',
      'const loose = parseLoose(\'{"name":"a",\' + "/".repeat(5000) + \'\\n"scripts":{"test":"echo ok",},}\');',
      'const blank = " ".repeat(100000);',
      'const yaml = parseYaml("scripts:\\n  x: echo" + blank + "ok" + blank + "# n\\nworkspaces:\\n" + "  - a\\n".repeat(200000));',
      'const fails = ["scripts:\\n  a" + blank + "b\\n", "scripts:\\n  a: |" + blank + "b\\n", "a" + blank + "b"].map((text) => { try { return parseYaml(text); } catch (e) { return e.line; } });',
      'process.stdout.write(JSON.stringify([loose.scripts, yaml.scripts.x.length, yaml.workspaces.length, fails]));',
    ].join('\n');
    const module = new URL('../src/harness/package-manifest.ts', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code, module], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.error, undefined, `読み終えない（${String(r.error)}）`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, JSON.stringify([{ test: 'echo ok' }, 100_006, 200_000, [2, 2, 1]]));
  });

  test('注釈の前のカンマを、末尾のカンマと取り違えない（bun は読むので、読めないことにして通さない）', async () => {
    const root = await workspace();
    // 前の読み方は、カンマの後ろの注釈を、閉じの手前の注釈まで 1 つに繋げて読み、本物のカンマを捨てていた
    await writeFile(join(root, 'package.json'), '{ "name": "a", /* 1 */ "scripts": { "ok": "echo ok", /* 2 */ "leak": "echo x > .env" /* 3 */ } /* 4 */ }');
    assert.match(await reason(guard, root, 'bun run leak') ?? '', /scripts（leak）が、守っているファイルに書き込みます: \.env/);
    assert.equal(await reason(guard, root, 'bun run ok'), undefined);
  });

  test('行の区切りが CR だけの package.yaml も読む', async () => {
    const root = await workspace();
    await writeFile(join(root, 'package.yaml'), 'name: a\rscripts:\r  ok: echo ok\r  leak: echo x > .env\r');
    assert.match(await reason(guard, root, 'pnpm run leak') ?? '', /scripts（leak）が、守っているファイルに書き込みます: \.env/);
    assert.equal(await reason(guard, root, 'pnpm run ok'), undefined);
  });

  /** 中身ごとに、`command` の判定を見る。`want` は、止める訳に入る語（止めないなら undefined）。 */
  async function told(file: string, command: string, cases: ReadonlyArray<readonly [text: string, want: string | undefined]>): Promise<void> {
    const root = await workspace();
    await mkdir(join(root, 'packages', 'a'), { recursive: true });
    await writeFile(join(root, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo x > .env' } }));
    const wrong: string[] = [];
    for (const [text, want] of cases) {
      await writeFile(join(root, file), text);
      const why = await reason(guard, root, command);
      if (want === undefined ? why !== undefined : !why?.includes(want)) wrong.push(`${JSON.stringify(text)}  → ${why ?? '通した'}`);
    }
    assert.deepEqual(wrong, []);
  }
  const WRITES = '守っているファイルに書き込みます';

  test('**pnpm-workspace.yaml は、知っている形だけを読み、ほかの形は、訳を言って止める**', async () => {
    await told('pnpm-workspace.yaml', 'pnpm -r run leak', [
      ['packages: ["packages/*"]\n', WRITES], ["packages: [x, 'packages/*',] # 注釈\n", WRITES], ['packages: # 注釈\n  - packages/*\n', WRITES], ['---\n"packages" :\n  # 注釈\n  - packages/* # 注釈\n', WRITES],
      // 読まない型（`{a,b}` など）は、当たりうるフォルダを広く見る
      ...['packages/{a,b}', '{packages,x}/*', 'packages/[ab]', 'packages/@(a|b)', 'x/../packages/*'].map((like) => [`packages:\n  - '${like}'\n`, WRITES] as const),
      ["packages:\n- 'x'\n- packages/* # 注釈\ny: 1\n", WRITES], [`packages:\n${'  - a\n'.repeat(200_000)}  - packages/*\n`, WRITES], [`packages: [${'a,'.repeat(200_000)}packages/*]\n`, WRITES],
      ['\uFEFF\uFEFFpackages:\n  - packages/*\n', 'BOM が 2 つあります'],
      // 行をまたぐ並び・`-` だけの行の次に在る値・文書の終わり・全部が JSON の形も読む（帳簿の B-062）
      ...['packages: [\n  "packages/*"\n  ]\n', "packages: [ # 注釈: [ '\n\n# 注釈\n    x,\n'packages/*' # 注釈\n  , ] # 注釈\ny: 1\n", 'packages:\n  - x\n  - # 注釈\n\n    packages/*\n', 'packages:\n-\n  "packages/*"\n', '---\npackages:\n  - packages/*\n... # 注釈\n\n# 注釈\n',
        '{"packages": ["packages/*"]}', '\uFEFF{\n\t"x": {"packages": []},\n\t"packages": ["\\u0070ackages/*"]\n}\n'].map((text) => [text, WRITES] as const),
      ['{"packages": ["packages/*"], "packages": []}', '同じ名前が 2 つあります'],
      ...([
        ['packages:\n- x\n  - packages/*\n', 3], ['x: "\ny: "packages:\n  - packages/*\n', 1], ["x:\n- '\ny: 'packages:\n  - packages/*\n", 2], ['x: [\ny: 1]packages:\n  - packages/*\n', 1], ['x:\n  a: {\ny}packages:\n  - packages/*\n', 2], ['x: [\n]packages:\n  - packages/*\n', 2], ['x: "\n]"packages:\n  - packages/*\n', 2],
        // 引用符の無い値の続きの行の `[` は、括弧ではない
        ['x:\n  a: b\n   - [\n  z: "\n   ]\ny"packages:\n  - packages/*\n', 3], ["x:\n  'it''s': \"\ny\"packages:\n  - packages/*\n", 2], ['x:\n  {}: "\ny"packages:\n  - packages/*\n', 2],
        ['packages: [\n  x,\n  [packages/*]\n]\n', 3], ['packages: [x,\n  "packages\n  /*"]\n', 2], ['packages: [x\n  packages/*]\n', 2], ['packages: [x,\n\tpackages/*]\n', 2], ['packages: [x, #y\n  a: packages/*]\n', 2], ['packages: ["x"#, y\n  , packages/*]\n', 1], ['packages: [\n  packages/*\n]#x\n', 3], ['packages: [packages/*\n', 2],
        ['{"packages": ["packages/*"],}', 1], ['x: 1\n...\npackages:\n  - packages/*\n', 3], ['packages:\n  -\n  - packages/*\n', 3], ['packages:\n  -\n    - packages/*\n', 3], ['packages:\n  - x\n  -\n    packages/*\n    y\n', 5], ['  packages:\n    - packages/*\n', 1], ['packages:\n  - "packages\\x2f*"\n', 2],
        ['packages: &p\n  - packages/*\n', 1], ['packages: !!seq\n  - packages/*\n', 1], ['packages:\n  - &p packages/*\n', 2], ['--- {packages: [packages/*]}\n', 1], ['x: 1\n---\npackages:\n  - packages/*\n', 2],
        ['%YAML 1.2\n---\npackages:\n  - packages/*\n', 1], ['packages:\n\t- packages/*\n', 2], ['packages:\n  - x\npackages:\n  - packages/*\n', 3], ['packages:\n  - x\n    - packages/*\n', 3], ['? packages\n: - packages/*\n', 1],
      ] as const).map(([text, line]) => [text, `pnpm-workspace.yaml の ${line} 行目を読めません`] as const),
    ]);
  });

  test('**package.yaml も、知っている形だけを読む**', async () => {
    // `|` は、最初の行の字下げだけを外す（全部を外すと、ヒアドキュメントの終わりの語と、`\\` と空白の区別が消える）
    assert.deepEqual(parseYaml('scripts:\n  x: |\n    a \n      b\n\n    c\n  y: >-\n    a\n    b\n')['scripts'], { x: 'a \n  b\n\nc\n', y: 'a b' });
    assert.deepEqual(parseYaml('name:\n  my-package\nscripts: { build: echo -p ., t: node --test\t x:y }\n'), { name: 'my-package', scripts: { build: 'echo -p .', t: 'node --test\t x:y' } });
    assert.deepEqual(parseYaml('name: my\n  package\n    more\n'), { name: 'my package more' });
    await told('package.yaml', 'pnpm run leak', [
      ['scripts: # 注釈\n  leak: echo x > .env\n', WRITES], ['scripts:\n  leak: | # 注釈\n    echo x > .env\n', WRITES], ['scripts:\n  leak: echo a\u00a0#b > .env\n', WRITES], ['a:\n  - 1\n"scripts":\n  \'leak\' : \'echo "it\'\'s" > .env\'\n', WRITES],
      ['\uFEFF\uFEFFscripts:\n  leak: echo x > .env\n', 'BOM が 2 つあります'],
      // 終わりの改行の扱いを 2 つ書いた形は、pnpm も読めない（repeat of a chomping mode identifier）
      ['scripts:\n  leak: |+-\n    echo x > .env\n', 'package.yaml の 2 行目を読めません'], ['scripts:\n  leak: |-1+\n   echo x > .env\n', 'package.yaml の 2 行目を読めません'], ['x: "\ny: "scripts:\n  leak: echo x > .env\n', 'package.yaml の 1 行目を読めません'],
      ['scripts:\n  .x: echo ok\n  leak: echo x > .env\n', WRITES],
      // 次の行に在る値と、次の行に続く値は、空白 1 つで繋ぐ。`{…}` は、語だけの物を読む（帳簿の B-062）
      ...['scripts:\n  leak:\n    echo x > .env\n', 'scripts:\n  leak: # 注釈\n     echo\n    x > .env \n\n  y: a\n', 'scripts:\n  leak: echo ok &&\n      echo x \t\n    ; echo x > .env\ndependencies: {}\n', 'scripts: {leak: "echo x > .env"}\n', 'scripts: {\n  y: tsc, # 注釈\n# 注釈\n"leak":\'echo x > .env\' ,\n} # 注釈\n', 'scripts: { y:dev: a, leak:\n  "echo x > .env" }\n...\n'].map((text) => [text, WRITES] as const),
      ['scripts: {leak: "echo x > .env", leak: a}\n', '同じ名前が 2 つあります'], ['scripts: {}\ndependencies: {}\n', undefined],
      ['scripts:\n  leak: echo x > .env\n  leak: echo ok\n', '同じ名前が 2 つあります'],
      // `{…}` の、引用符の無い値は、語の間の空白ごと読む。name の値は、次の行に在ってもよく、次の行に続いてもよい（帳簿の B-081）
      ...['scripts: {leak: cp a .env}\n', 'scripts: { y: echo -p ., leak: cp\t-f  a .env }\n', 'name:\n  p\nscripts:\n  leak: echo x > .env\n', 'name: # 注釈\n    my\n    package\nscripts: {leak: "echo x > .env"}\n',
        'name: my\n  package\nscripts:\n  leak: echo x > .env\n'].map((text) => [text, WRITES] as const),
      ['scripts: {y: echo -p ., z: node --test x:y}\n', undefined], ['name:\n  p\nscripts:\n  leak: echo ok\n', undefined],
      ...([
        // 括弧の中の値は、行をまたがない。語に使えない字（`>`・`;`・引用符）と、`: `・` #` の後ろは、読まない
        ['scripts: {leak: cp a\n  .env}\n', 2], ['scripts: {leak: cp a; cp b .env}\n', 1], ['scripts: {leak: echo "x" .env}\n', 1], ['scripts: {leak: cp a: .env}\n', 1], ['scripts: {leak: cp a #b, x: .env}\n', 2],
        ['scripts: {leak: -f a .env}\n', 1], ['scripts: {leak: cp a .env\n', 2],
        // name の下の、名前と値・並び・空行をはさむ続き・引用符の後ろの続きは、読まない
        ['name:\n  a: b\nscripts:\n  leak: echo ok\n', 2], ['name:\n  - a\nscripts:\n  leak: echo ok\n', 2], ['name:\n\n  a\nscripts:\n  leak: echo ok\n', 3], ['name: "a"\n  b\nscripts:\n  leak: echo ok\n', 2],
        ['name: a # 注釈\n  b\nscripts:\n  leak: echo ok\n', 2], ['name:\n  a # 注釈\nscripts:\n  leak: echo ok\n', 2],
      ] as const).map(([text, line]) => [text, `package.yaml の ${line} 行目を読めません`] as const),
      ...([
        ['scripts: {leak: echo x > .env}\n', 1], ['{"scripts": {"leak": "echo x > .env"}}', 1], ['scripts: &a\n  leak: echo x > .env\n', 1], ['a: &a\n  leak: echo x > .env\nscripts: *a\n', 3],
        ['a: &a\n  leak: echo x > .env\nscripts:\n  <<: *a\n', 4], ['scripts:\n  ? leak\n  : echo x > .env\n', 2], ['  scripts:\n    leak: echo x > .env\n', 1],
        // `{…}` の、引用符の無い名前の後ろの `:` は、空白が無いと語の中の字になる。数の名前は、別の綴りになる
        ['scripts: {leak:"echo x > .env"}\n', 1], ['scripts: {leak}\n', 1], ['scripts: {y: a, leak: }\n', 1], ['scripts: {\n  leak: {a: "echo x > .env"}}\n', 2], ['scripts: {0x10: "echo x > .env"}\n', 1], ['scripts: {y: a\n  leak: "echo x > .env"}\n', 2], ['scripts: {"leak"\n  : "echo x > .env"}\n', 1],
        ...["'echo x > .env'", '"echo x > .env"', '- a', '-a', '? a', '& a', '*a', '!a', '| a', '> a', '%a', '@a', '`a`', '{a}', '[a]', 'a: b', 'a:', 'a # b', '\ta'].flatMap((next) => [[`scripts:\n  leak:\n    ${next}\n`, 3], [`scripts:\n  leak: echo x\n    ${next}\n`, 3]] as const),
        ['scripts:\n  leak:\n\n    echo x > .env\n', 4], ['scripts:\n  leak: echo x # 注釈\n    > .env\n', 3], ['scripts:\n  leak: "echo x"\n    y\n', 3],
        ['scripts:\n  leak: "echo x\n    > .env"\n', 2], ['scripts:\n  leak: echo x;\n\n    echo x > .env\n', 4], ['scripts:\n  leak: "echo x > .en\\x76"\n', 2], ['scripts:\n  leak: echo x > .env\n  z:\n    leak: echo ok\n', 4],
        ['scripts:\n  leak: !!str echo x > .env\n', 2], ['scripts:\n  "l\\x65ak": echo x > .env\n', 2], ['scripts:\n  leak: >\n    # a\n\n    echo x > .env\n', 3], ['scripts:\n  z:\n    leak: echo ok\n', 3], ['scripts:\n  leak: |\n      echo a\n    echo x > .env\n', 4], ['a: 1\n\tscripts:\n  leak: echo x > .env\n', 2], ['scripts:\n  0x10: echo x > .env\n', 2],
      ] as const).map(([text, line]) => [text, `package.yaml の ${line} 行目を読めません`] as const),
    ]);
  });

  test('**bun の package.json と、pnpm の package.json5 も、ツールの読む形を黙って通さない**', async () => {
    const body = '"scripts":{"leak":"echo x > .env"}';
    const twice = '同じ名前が 2 つあります';
    await told('package.json', 'bun run leak', [
      ...['\r', '\u2028', '\u2029'].map((end) => [`{ // 注釈${end}${body}}`, WRITES] as const),
      [`{${body}},`, WRITES], [`{${body}} x`, WRITES], [`{${body},"scripts":{"leak":"echo ok"}}`, twice], ['{"scripts":{"leak":"echo x > .env","leak":1}}', twice],
      [`{"v":- 1,${body}}`, 'package.json の 1 行目を読めません'], ['{\n"scripts":{"leak":"echo x > .en\\x76"}}', 'package.json の 2 行目を読めません'],
      ['{"a":{"b":1,"b":2},"scripts":{"leak":"echo ok"}}', undefined],
    ]);
    // 厳しい JSON だけを読むツールは、読めない package.json では何も走らせない
    await told('package.json', 'npm run leak', [[`{${body}} x`, undefined], [`{${body},}`, undefined], [`{"scripts":{},${body}}`, WRITES]]);
    // node は、JSON.parse の読めない物も読み、同じ名前は先の方を使う
    await told('package.json', 'node --run leak', [
      [`{${body}}`, WRITES], [`{${body},}`, 'package.json が、JSON の形になっていません'], ['{"scripts":{"leak":"echo x > .env",}}', 'JSON の形になっていません'],
      ...[`{${body}`, `{${body},"b":}`].map((text) => [text, 'package.json の 1 行目を読めません'] as const), [`{"a":nul,${body}}`, 'JSON の形になっていません'],
      [`{${body},"scripts":{}}`, twice], ['{"scripts":{"leak":"echo x > .env","leak":"echo ok"}}', twice], ['{"scripts":{"leak":"echo ok"}}', undefined],
    ]);
    await told('package.json5', 'pnpm run leak', [
      ["{scripts:{leak:\"echo \\'x\\' > .env\"}}", WRITES], ['{scripts:{leak:"echo\tx > .env"}}', WRITES], ['{scripts:{leak:"echo x \\\r> .env"}}', WRITES], ['{scripts:{leak:"echo x \\\r\n> .env"}}', WRITES], ['{scripts:{leak:"echo x \\\u2028> .env"}}', WRITES],
      ['{名:1,scripts:{leak:"echo x > .env"}}', 'package.json5 の 1 行目を読めません'], ['{scripts:{leak:"echo x > .en\\x76"}}', 'package.json5 の 1 行目を読めません'],
    ]);
  });

  test('**普通の書き方と、scripts を走らせない命令は止めない**', async () => {
    const root = await workspace();
    await mkdir(join(root, 'packages', 'a'), { recursive: true });
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    for (const dir of ['', 'packages/a']) await writeFile(join(root, dir, 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', scripts: { build: 'echo ok', postinstall: 'echo ok' }, dependencies: { b: '^1' }, config: [1.5e3, null, true] }, null, 2));
    for (const text of [
      "packages:\n  - 'packages/*'\n  - \"!**/test/**\"\n", "# 注釈\npackages:\n  # 注釈\n  - packages/* # 注釈\n\ncatalog:\n  react: ^18.3.1\nonlyBuiltDependencies:\n  - '@swc/core'\nallowBuilds: { esbuild: true }\n",
      // 並びの字下げは、無くてもよい。ほかの節の値は、行をまたいでもよい
      "packages:\n- 'packages/*'\n# 注釈\n- 'p/*'\nonlyBuiltDependencies:\n- esbuild\n- sharp\n", "publicHoistPattern:\n- '*eslint*'\noverrides: {\n  'a': '1', # 注釈\n}\nonlyBuiltDependencies: [\n# 注釈\n  'esbuild',\n]\npackages:\n  - packages/*\n",
      "packageExtensions:\n  a@1:\n    peerDependencies: {\n      b: '*'\n    }\nnote: |\n  \"a\n  [b\nlong: 'a\n  b'\npackages:\n  - packages/*\n",
      "packages: [\n  'packages/*', # 注釈\n  apps/*,\n]\ncatalog:\n  a: ^1\n", '{\n  "packages": ["packages/*"]\n}\n', 'packages: []\n', "packages:\n  -\n    'packages/*'\n...\n",
      "nodeLinker: isolated\ncatalogs:\n  a:\n    'b@1>c': 2\nnote: |\n  a: b\n   - c\npackages: ['packages/*', \"apps/*\"]\n", '\uFEFFpackages:\r\n  - packages/*\r\n', 'catalog:\n  a: ^1\n',
    ]) {
      await writeFile(join(root, 'pnpm-workspace.yaml'), text);
      assert.deepEqual(await stopped(['pnpm -r run build', 'pnpm install', 'pnpm --filter a build', 'npm run build', 'yarn build', 'bun run build', 'bun install']), [], text);
    }
    await writeFile(join(root, 'package.json'), '// 注釈\n{\n  "scripts": { "build": "echo ok", /* 注釈 */ },\n  "trustedDependencies": ["a",],\n}\n');
    assert.deepEqual(await stopped(['bun run build', 'bun install']), []);
    await rm(join(root, 'package.json'));
    await writeFile(join(root, 'package.yaml'), "name: '@s/a'\nversion: 1.0.0\ndescription: >\n  long\n  text\nscripts:\n  build: tsc -p . && echo \"ok\" # 注釈\n  build:dev: 'echo ok'\n  z: >-\n    echo a\n    b\ndependencies:\n  '@a/b': workspace:*\n  7zip-bin: ^5\nengines: {node: '>=18'}\nfiles:\n- dist\nworkspaces:\n- p/*\n");
    assert.deepEqual(await stopped(['pnpm run build', 'pnpm install']), []);
    await writeFile(join(root, 'package.yaml'), 'name: a\nscripts:\n  build:\n    echo ok\n  test: echo a &&\n    echo b\ndependencies: { react: ^18.3.1, \'@a/b\': workspace:* }\ndevDependencies: {}\npeerDependencies: {\n  "c": "*",\n}\nworkspaces: [\n  p/*\n]\n');
    assert.deepEqual(await stopped(['pnpm run build', 'pnpm test', 'pnpm install']), []);

    // 読めないファイルが在っても、scripts を走らせない命令は通す
    const quiet = ['pnpm ls', 'pnpm --version', 'pnpm why a', 'bun --version', 'bun pm ls', 'git status', 'npm ls', 'bun pm pkg set scripts.x="echo ok"'];
    await writeFile(join(root, 'pnpm-workspace.yaml'), '{packages: [packages/*]}');
    await writeFile(join(root, 'package.yaml'), '{name: a}');
    assert.deepEqual(await stopped(quiet), []);
    await writeFile(join(root, 'package.json'), '{"scripts":{"x":1,"x":2}}');
    assert.deepEqual(await stopped(quiet), []);
    assert.equal((await stopped(['bun pm pkg set scripts.x="echo ok" && bun run x'])).length, 1);
    // 渡された命令・ファイル・scripts に無い名前を走らせる形も、scripts は走らない
    await writeFile(join(root, 'package.json'), '{"scripts":{"a":1,"a":2}} x');
    assert.deepEqual(await stopped(['bun x.ts', 'bun run x.ts', 'bun ./x.ts', 'bun run ./x.ts', 'bun tsc', 'pnpm -r exec tsc']), []);
    assert.equal((await stopped(['bun run a', 'bun install', 'pnpm -r run a', 'bun pm pkg set scripts.tsc="echo ok" && bun tsc'])).length, 4);
    await rm(join(root, 'package.json'));
    assert.deepEqual(await stopped(['pnpm tsc', 'pnpm -r exec tsc', 'pnpm --filter a exec tsc']), []);
    // 走らせる場所を選べないので、渡された命令は、在るパッケージの全部で見る
    await writeFile(join(root, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo x > .env' } }));
    assert.match((await stopped(['pnpm -r exec npm run leak']))[0] ?? '', /scripts（leak）が、守っているファイルに書き込みます: packages\/a\/\.env/);
    await writeFile(join(root, 'package.yaml'), 'scripts: {"\\x74sc": echo x > .env}');
    assert.equal((await stopped(['pnpm tsc'])).length, 1);
    await writeFile(join(root, 'package.json'), '{}');
    // 作業場でない親のフォルダの package.yaml は、pnpm も見ない
    await rm(join(root, 'package.json'));
    await rm(join(root, 'pnpm-workspace.yaml'));
    assert.deepEqual(await stopped(['cd packages/a && pnpm install']), []);
  });

  test('**どのフォルダのファイルを読めないかと、直し方を言う**', async () => {
    const root = await workspace();
    await mkdir(join(root, 'p', 'b'), { recursive: true });
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - p/*\n');
    await writeFile(join(root, 'p', 'b', 'package.yaml'), '{name: b}');
    assert.match(await reason(guard, root, 'pnpm -r run leak') ?? '', /確かめられません。p\/b\/package\.yaml の 1 行目を読めません。そのファイルの書き方を直すか、走らせたい命令を、直に書いてください。/);
    // 名前も読めないので、渡された命令は、`--filter` が選ばなくても、そこで走ると見る
    assert.match(await reason(protectedPaths(['p/b/.env']), root, 'pnpm --filter b exec sh -c "echo x > .env"') ?? '', /守っているファイルに書き込みます: p\/b\/\.env/);
  });

  test('**読めないファイルに綴りが無くても、正規表現で選ぶ形と、UTF-8 でない中身は、通さない**', async () => {
    const root = await workspace();
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    // `pnpm /leak/`（run を付けない形）は、名前でなく正規表現で選ぶ。綴り `/leak/` がファイルに無いことは、走らない訳にならない
    for (const [file, text] of [
      ['package.yaml', 'scripts: {leak: "echo x > .env"}'], ['package.yaml', 'scripts:\n  leak:\n    echo x > .env\n'],
      ['package.json5', '{scripts:{leak:"echo x > .env"},name:"a",name:"a"}'],
    ] as const) {
      await writeFile(join(root, file), text);
      assert.equal((await stopped(['pnpm /leak/', 'pnpm /k/', 'pnpm run /leak/'])).length, 3, text);
      // 名前で選ぶ形は、綴りの無い名前なら、今までどおり通す
      assert.deepEqual(await stopped(['pnpm tsc']), [], text);
      await rm(join(root, file));
    }
    // 読めるファイルなら、正規表現で選ぶ形も、選ばれた本文を読んで決める
    await writeFile(join(root, 'package.yaml'), 'scripts:\n  build: echo ok\n  leak: echo x > .env\n');
    assert.deepEqual(await stopped(['pnpm /build/', 'pnpm /^b/']), []);
    assert.equal((await stopped(['pnpm /leak/'])).length, 1);
    await rm(join(root, 'package.yaml'));
    // bun は UTF-16 の package.json も読む。UTF-8 として読むと字の間に NUL が挟まり、綴りを探せない
    await writeFile(join(root, 'package.json'), Buffer.from('\uFEFF{"scripts":{"leak":"echo x > .env"}}', 'utf16le'));
    assert.equal((await stopped(['bun run leak', 'bun leak'])).length, 2);
  });

  test('**並びが `docs/**` の形は、docs そのものも作業場のパッケージ（ツールは「並び + /package.json」を探す。帳簿の B-058）**', async () => {
    const root = await workspace();
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    await mkdir(join(root, 'docs', 'a'), { recursive: true });
    await writeFile(join(root, 'docs', 'package.json'), JSON.stringify({ name: 'd', scripts: { leak: 'echo x > .env', postinstall: 'echo x > .env' } }));
    await writeFile(join(root, 'docs', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo ok' } }));
    await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'docs/**'\n");
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'r', workspaces: ['docs/**'] }));
    const runs = ['pnpm -r run leak', 'pnpm install', 'pnpm --filter d leak', 'npm run leak -ws', 'npm install', 'yarn workspaces run leak', 'bun run --filter "*" leak', 'bun install'];
    assert.equal((await stopped(runs)).length, runs.length);
    // `--filter` に道の型を書く形も同じ
    await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - docs\n');
    assert.equal((await stopped(['pnpm --filter "./docs/**" run leak', 'pnpm --filter "{docs/**}" run leak'])).length, 2);
    // docs の下だけを選ぶ形と、docs ごと除外する形は止めない
    assert.deepEqual(await stopped(['pnpm --filter "./docs/*" run leak', 'pnpm --filter a run leak']), []);
    await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - '**'\n  - '!docs/**'\n");
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'r', workspaces: ['**', '!docs/**'] }));
    assert.deepEqual(await stopped(['pnpm -r run leak', 'npm run leak -ws']), []);
  });

  test('**同じフォルダに pnpm の読むファイルが 2 つ在れば、作業場をまとめて走らせる形は止める（帳簿の B-059）**', async () => {
    const root = await workspace();
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    await mkdir(join(root, 'p', 'a'), { recursive: true });
    await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'p/*'\n");
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'r', workspaces: ['p/*'] }));
    await writeFile(join(root, 'p', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo ok', postinstall: 'echo ok' } }));
    // pnpm は、-r・--filter・install では、package.json でなく package.yaml の scripts を走らせる
    await writeFile(join(root, 'p', 'a', 'package.yaml'), 'name: a\nscripts:\n  leak: echo x > .env\n  postinstall: echo x > .env\n');
    const why = await stopped(['pnpm -r run leak', 'pnpm --filter a run leak', 'pnpm install']);
    assert.equal(why.length, 3);
    assert.match(why[0]!, /p\/a に package\.json と package\.yaml の両方が在り、pnpm がどちらの scripts を走らせるかを、決められません/);
    // 1 つのパッケージを読む形（pnpm は package.json を読む）と、package.yaml を読まないツールは止めない
    assert.deepEqual(await stopped(['cd p/a && pnpm run leak', 'npm run leak -ws', 'yarn workspaces run leak', 'bun run --filter "*" leak']), []);
    await rm(join(root, 'p', 'a', 'package.json'));
    await writeFile(join(root, 'p', 'a', 'package.json5'), '{name:"a",scripts:{leak:"echo ok"}}');
    assert.match((await stopped(['pnpm -r run leak']))[0] ?? '', /package\.json5 と package\.yaml の両方/);
    await rm(join(root, 'p', 'a', 'package.yaml'));
    assert.deepEqual(await stopped(['pnpm -r run leak']), []);
  });

  test('**作業場の並びに当たるフォルダがリンクでも、辿って scripts を読む（帳簿の B-060）**', { skip: process.platform === 'win32' ? 'リンクを作る権限が要る' : false }, async () => {
    const root = await workspace();
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    await mkdir(join(root, 'real', 'a'), { recursive: true });
    await mkdir(join(root, 'p'), { recursive: true });
    await writeFile(join(root, 'real', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo x > .env', postinstall: 'echo x > .env' } }));
    await symlink('../real/a', join(root, 'p', 'a'));
    // 輪になったリンクで、回り続けない
    await symlink('..', join(root, 'p', 'loop'));
    await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'p/*'\n");
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'r', workspaces: ['p/*'] }));
    const runs = ['pnpm -r run leak', 'pnpm install', 'npm run leak -w a', 'bun install', 'bun run --filter "*" leak'];
    assert.equal((await stopped(runs)).length, runs.length);
    await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - '**'\n");
    assert.equal((await stopped(['pnpm -r run leak'])).length, 1);
    // リンクの先が、守っているファイルに書かないなら止めない
    await writeFile(join(root, 'real', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo ok' } }));
    assert.deepEqual(await stopped(['pnpm -r run leak', 'npm run leak -w a']), []);
  });

  test('**並びの除外（`!型`）は、ツールが確かに外す形だけを使う**', async () => {
    const root = await workspace();
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    await mkdir(join(root, 'p', 'a'), { recursive: true });
    await writeFile(join(root, 'p', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { leak: 'echo x > .env' } }));
    const pnpm = async (...patterns: string[]): Promise<string[]> => {
      await writeFile(join(root, 'pnpm-workspace.yaml'), `packages:\n${patterns.map((p) => `  - '${p}'\n`).join('')}`);
      return stopped(['pnpm -r run leak']);
    };
    const listed = async (command: string, ...patterns: string[]): Promise<string[]> => {
      await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'r', version: '1.0.0', private: true, workspaces: patterns }));
      return stopped([command]);
    };
    // pnpm が外さない形: 「x でない名前」の型、名前の途中の `**`（`*` と読む）、根の外を回って戻る道
    for (const patterns of [['!(x)/*'], ['p/*', '!p**'], ['p/*', '!**a'], [`../${basename(root)}/p/*`]]) assert.equal((await pnpm(...patterns)).length, 1, patterns.join(' '));
    // pnpm と npm が外す形は、読まない
    for (const patterns of [['p/*', '!p/a'], ['p/*', '!p/a*'], ['p/*', '!**/a'], ['p/*', '!p/**'], ['p/a', '!p/a']]) {
      assert.deepEqual(await pnpm(...patterns), [], patterns.join(' '));
      assert.deepEqual(await listed('npm run leak -ws', ...patterns), [], patterns.join(' '));
    }
    // yarn は除外を読まない。bun は、型でなく道で書いたフォルダを外さない
    assert.equal((await listed('yarn workspaces run leak', 'p/*', '!p/a')).length, 1);
    assert.equal((await listed('bun run --filter "*" leak', 'p/a', '!p/a')).length, 1);
    assert.deepEqual(await listed('bun run --filter "*" leak', 'p/*', '!p/a'), []);
    // `.` で始まる名前のフォルダは、除外に当たっても読む
    await mkdir(join(root, 'p', '.h'), { recursive: true });
    await writeFile(join(root, 'p', '.h', 'package.json'), JSON.stringify({ name: 'h', scripts: { leak: 'echo x > .env' } }));
    assert.equal((await pnpm('p/.h', '!p/*')).length, 1);
  });

  test('**値の `[ … ]`・`{ … }` が次の行から始まる形（整形ツールの出す形）も読む**', async () => {
    const root = await workspace();
    const stopped = async (commands: readonly string[]): Promise<string[]> => (await Promise.all(commands.map((c) => reason(guard, root, c)))).filter((why) => why !== undefined);
    await mkdir(join(root, 'packages', 'a'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'r' }));
    const member = (body: string): Promise<void> => writeFile(join(root, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', scripts: { build: body } }));
    for (const text of [
      "packages:\n  [\n    'packages/*',\n    'apps/*'\n  ]\n", "packages:\n  ['packages/*', 'apps/*']\n",
      "packages:\n  # 注釈\n\n  [\n    'packages/*', # 注釈\n  ]\ncatalog:\n  a: ^1\n",
    ]) {
      await writeFile(join(root, 'pnpm-workspace.yaml'), text);
      await member('echo ok');
      assert.deepEqual(await stopped(['pnpm -r run build', 'pnpm install']), [], text);
      // 読めているので、並びのパッケージの scripts が守っているファイルに書くなら、止める
      await member('echo x > .env');
      assert.match((await stopped(['pnpm -r run build']))[0] ?? '', /scripts（build）が、守っているファイルに書き込みます: packages\/a\/\.env/, text);
    }
    // 字下げの無い `[` は、pnpm も読めない（10.28.0 は終了コード 1）。読めないとして止める
    await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n[\n  'packages/*'\n]\n");
    assert.match((await stopped(['pnpm -r run build']))[0] ?? '', /pnpm-workspace\.yaml の 2 行目を読めません/);
    // scripts の `{ … }` も同じ
    await rm(join(root, 'pnpm-workspace.yaml'));
    await rm(join(root, 'package.json'));
    await writeFile(join(root, 'package.yaml'), "name: r\nscripts:\n  {\n    build: 'echo ok'\n  }\n");
    assert.deepEqual(await stopped(['pnpm run build']), []);
    await writeFile(join(root, 'package.yaml'), "name: r\nscripts:\n  {\n    build: 'echo x > .env'\n  }\n");
    assert.match((await stopped(['pnpm run build']))[0] ?? '', /scripts（build）が、守っているファイルに書き込みます: \.env/);
  });

  test('**workspaces の書いていない所でも、bun の `--filter` は、下のフォルダの scripts を走らせる**', async () => {
    const root = await workspace();
    await mkdir(join(root, 'p', 'a', 'q'), { recursive: true });
    const leak = JSON.stringify({ name: 'a', scripts: { leak: 'echo x > .env' } });
    await writeFile(join(root, 'p', 'a', 'package.json'), leak);
    const judged = async (command: string): Promise<boolean> => (await reason(guard, root, command))?.includes(WRITES) ?? false;
    const runs = ['bun run --filter "*" leak', 'bun --filter a leak', 'bun run --filter ./p/a leak', 'bun run --workspaces leak', 'cd p && bun run --filter "*" leak'];
    for (const text of [undefined, '{"name":"r"}']) {
      if (text !== undefined) await writeFile(join(root, 'package.json'), text);
      for (const command of runs) assert.equal(await judged(command), true, command);
      assert.equal(await judged('bun run --filter b leak'), false);
    }
    // 命令が走るフォルダより上のパッケージと、`workspaces` の並びに無い物は、走らない
    await writeFile(join(root, 'package.json'), leak);
    assert.equal(await judged('cd p/a/q && bun run --filter "*" leak'), false);
    assert.equal(await judged('bun run --filter "*" leak'), true);
    await writeFile(join(root, 'package.json'), '{"name":"r"}');
    assert.equal(await judged('cd sub && bun run --filter "*" leak'), false);
    await writeFile(join(root, 'package.json'), '{"name":"r","workspaces":["q/*"]}');
    assert.equal(await judged('bun run --filter "*" leak'), false);
  });

  test('**照らし切れないときは、並びとフォルダのどちらが多いのかを言って止める**', async () => {
    const root = await workspace();
    await Promise.all(Array.from({ length: 200 }, (_, i) => mkdir(join(root, `${100 + i}-${'d'.repeat(196)}`))));
    const why = async (deep: number): Promise<string> => {
      await writeFile(join(root, 'pnpm-workspace.yaml'), `packages:\n  - '${'**'.repeat(deep)}'\n`);
      return await reason(guard, root, 'pnpm -r run leak') ?? '';
    };
    assert.match(await why(30_000), /作業場のパッケージの並びが長すぎて、読み切れません/);
    assert.match(await why(8_000), /作業場のフォルダが多すぎて、パッケージの並びと照らし切れません/);
  });

  test('**除外を多く書いた、フォルダの多い作業場でも、照らし切れる形は止めない（帳簿の B-062）**', async () => {
    const root = await workspace();
    await Promise.all(Array.from({ length: 100 }, async (_, i) => {
      for (let k = 0; k < 48; k += 1) await mkdir(join(root, 'packages', `some-group-${i}`, `some-package-${k}`), { recursive: true });
    }));
    const drops = Array.from({ length: 60 }, (_, i) => `!**/excluded-dir-${i}/**`);
    const got = await workspaceFolders(root, ['packages/**', ...drops, '!**/some-package-9'], 'pnpm');
    // packages と、some-group-N と、除外した 1 つのほかの some-package-N
    assert.equal(Array.isArray(got) ? got.length : got.unread, 1 + 100 + 100 * 47);
  });

  test('大きすぎる pnpm-workspace.yaml も、訳を言って止める', async () => {
    await told('pnpm-workspace.yaml', 'pnpm -r run leak', [[`packages:\n  - packages/*\n#${'x'.repeat(20_000_000)}`, 'pnpm-workspace.yaml が大きすぎて、読めません']]);
  });
});

describe('守っているファイルの決まりも、殻の読み方で読む（帳簿の B-040）', () => {
  /** 命令ごとに、守っているファイルの決まりが止めるか（`stop`）・止めないかを確かめる。 */
  async function guarded(shell: ShellKind, root: string, stop: boolean, commands: readonly string[], patterns = ['**/.env']): Promise<void> {
    const wrong: string[] = [];
    for (const command of commands) {
      const why = await reason(protectedPaths(patterns, { shell }), root, command);
      if ((why !== undefined) !== stop) wrong.push(`${command}${why === undefined ? '' : `  → ${why}`}`);
    }
    assert.deepEqual(wrong, [], stop ? '通ってしまった' : '止めてしまった');
  }
  const writes = [
    'echo x > ."e"nv', 'echo x > "."env', 'echo x > "sub"/../.env', '(echo a > .env)', 'true && (echo a > .env)', '{ echo a > .env; }', 'cp a ."e"nv', 'rm ".e"nv', 'mv .env x',
    'sed -i s/a/b/ .env', 'echo x | tee .env', 'git archive -o .env HEAD', 'git checkout -- .env', 'cd sub && echo x > ../.env', 'cd sub && echo x > .env', 'f() { echo x > .env; }; f',
    'if true; then echo x > .env; fi', 'for i in 1; do echo x > .env; done', 'echo x > .env # c', 'echo x > ../a; echo x > .env',
  ];

  test('**sh: 語の途中の引用符・括弧・構文の中・git の行き先でも、守っているファイルに書く命令は止める**', async () => {
    const root = await workspace();
    await guarded('sh', root, true, writes);
    assert.equal(await reason(protectedPaths(['**/.env'], { shell: 'sh' }), root, '(echo a > ."e"nv)'), '.env は保護されています（**/.env）。命令を通しても書き換えられません。');
    // 同じ形を、scripts の本文に書いた物
    for (const body of writes) {
      await scripts(root, { x: body });
      const why = await reason(protectedPaths(['**/.env'], { shell: 'sh' }), root, 'npm run x');
      assert.match(why ?? '', /^npm run x が走らせる scripts（x）が、守っているファイルに書き込みます: (sub\/|\.\.\/)?\.env（/, body);
    }
  });

  test('**sh: 守っているファイルに書かない命令は止めない**', async () => {
    const root = await workspace();
    await scripts(root, { test: 'cat .env && echo "a > .env"' });
    await guarded('sh', root, false, [
      'echo "a > .env"', "echo 'x > .env'", "cat > notes.md <<'EOF'\necho x > .env\nEOF", 'echo x > .env.example', 'echo x > env', 'grep -r SECRET .env', 'cat .env | wc -l', 'git status',
      'git diff -- .env', 'cp .env.example config.sample', 'npm test', 'ls > "$OUT"', 'echo x > sub/a.txt 2>/dev/null', 'node -e "console.log(\'> .env\')"', 'echo x # > .env',
    ]);
    // git が動かすリポジトリの場所は、書く道ではない
    await guarded('sh', root, false, ['git --git-dir .git status', 'git --git-dir=.git --work-tree=. log'], ['**/.git']);
  });

  test('**sh: 殻に渡す・殻が走らせるヒアドキュメントの本文は、命令として読む**', async () => {
    await guarded('sh', await workspace(), true, [
      "sh <<'EOF'\n(echo x > .env)\nEOF", 'cat <<-EOF | sh\n\trm .env\n\tEOF', 'cat > s.sh <<EOF\nrm .env\nEOF\nsh s.sh', 'cat > s.sh <<EOF && ./s.sh\nrm .env\nEOF',
    ]);
  });

  test('sh: 走らないと分かっている所に書いてある書き込みと、同じ名前の関数を通した書き込みも止める', async () => {
    await guarded('sh', await workspace(), true, [
      'false && echo x > .env', 'exit; echo x > .env', 'f() { echo x > .env; }', 'rm() { command rm "$@"; }; rm .env',
    ]);
  });

  test('sh: 道は、`cd` で移った先から読んだ場所と、書いてある綴りの両方で照らす', async () => {
    const root = await workspace();
    await guarded('sh', root, true, ['cd sub && echo x > .env', 'cd sub && (echo x > .env)', 'mkdir -p sub/x && cd sub/x && cp a ../'], ['sub/.env', 'sub/_']);
    await guarded('sh', root, true, ['cd sub && echo x > .env', 'cd "$D" && echo x > .env'], ['.env']);
    await guarded('sh', root, false, ['cd sub && echo x > ../.env'], ['sub/.env']);
    // scripts の本文の道は、行き先を読めない `cd` のあとでも、package.json の場所からの綴りで照らす
    await scripts(join(root, 'sub'), { x: 'cd "$D" && echo x > .env' });
    await guarded('sh', root, true, ['npm --prefix sub run x'], ['sub/.env']);
    // 名前の型は、在る名前に広げてから照らす
    await writeFile(join(root, '.env'), '');
    await guarded('sh', root, true, ['rm .e*', 'cd sub && rm ../.e*']);
  });

  test('sh: リンクを通した書き込みは先のファイルで照らし、移った先でリンクだけを消す命令は止めない', { skip: process.platform === 'win32' }, async () => {
    const root = await workspace();
    await writeFile(join(root, '.env'), '');
    await symlink('.env', join(root, 'l'));
    await symlink('../.env', join(root, 'sub', 'k'));
    await guarded('sh', root, true, ['echo x > l', 'cd sub && echo x > k']);
    await guarded('sh', root, false, ['cd sub && rm k']);
  });

  test('sh: 道を渡さない `git stash` は、旗をまとめた形でも、書き換える先を確かめられないので止める', async () => {
    const root = await workspace();
    await guarded('sh', root, true, ['git stash push -um wip', 'git stash -um wip']);
    await guarded('sh', root, false, ['git stash push -um wip -- a']);
  });

  test('**在るフォルダの中へ置く形は、元の名前を付けた道で照らす**', async () => {
    const root = await workspace();
    for (const dir of ['backup/deep', 'out', 'deep']) await mkdir(join(root, dir), { recursive: true });
    for (const file of ['.env', 'backup/.env', 'backup/a.txt', 'backup/deep/k.pem', 'deep/k.pem']) await writeFile(join(root, file), 'x');
    await guarded('sh', root, true, [
      'cp backup/.env .', 'cp -f backup/.env ./', 'cp -t . backup/.env', 'install backup/.env .', 'ln -sf backup/.env .', 'ln -s backup/.env', 'cd backup && cp .env ..', 'cp "$D/.env" .',
      'cp -r backup/. .', 'mkdir n && cp backup/.env n', 'git mv backup/.env out',
    ]);
    await guarded('sh', root, true, ['git mv backup/.env out', 'mv backup/.env out'], ['out/.env']);
    await guarded('sh', root, true, ['cp -r backup/deep .', 'cp -r backup/. .'], ['deep/k.pem']);
    await guarded('sh', root, false, ['cp backup/a.txt .', 'cp -r backup/deep out', 'cp backup/.env none', 'cp backup/.env env.bak', 'cp -rT backup/deep out', 'git mv a b']);
    await guarded('cmd', root, true, ['copy backup\\.env .', 'copy backup\\.env']);
  });

  test('在るフォルダを作り直す `mkdir -p` は止めず、守っている所に新しく作る形は止める', async () => {
    const root = await workspace();
    await mkdir(join(root, '.git', 'hooks'), { recursive: true });
    await guarded('sh', root, false, ['mkdir -p .git/hooks'], ['**/.git/**']);
    await guarded('sh', root, true, ['mkdir -p .git/new'], ['**/.git/**']);
  });

  test('sh: 行き先を読めない `cd` のあとの scripts も、書いてある道で照らす', async () => {
    const root = await workspace();
    await scripts(root, { bad: '(echo a > .e"n"v)', ok: 'ls' });
    await guarded('sh', root, true, ['cd "$PWD" && npm run bad', 'cd $PWD && npm run bad', 'cd "$D" && npm run bad']);
    await guarded('sh', root, false, ['cd "$PWD" && npm run ok', 'cd "$D" && npm run ok']);
  });

  test('sh: awk の `print > "道"` と、索引から書き出す git も止める', async () => {
    const root = await workspace();
    await guarded('sh', root, true, ['awk \'{print > ".env"}\' a', 'awk \'{ printf "%s", $1 >> ".env" }\' a', 'git checkout-index -f .env', 'git checkout-index --prefix=sub/ .env']);
    await guarded('sh', root, false, ['awk \'$1 > ".env"\' a', 'awk \'{print $1}\' .env']);
  });

  test('**文書やコードを書くだけのヒアドキュメントは、後ろに npm test が在っても、命令として読まない**', async () => {
    const root = await workspace();
    const body = "<<'EOF'\ncp .env.example .env\nEOF\n";
    await guarded('sh', root, false, [`cat > README.md ${body}npm test`, `cat > README.md ${body}npx prettier --check README.md`, `cat > a.test.ts ${body}npm test`]);
    // 殻に渡す形・名前を変えて走らせる形・道で走らせる形と、殻の命令かもしれない名前のファイルは読む
    await guarded('sh', root, true, [
      `cat > x.md ${body}sh x.md`, `cat > x.md ${body}sh < x.md`, `cat > x.md ${body}cat x.md | sh`, `cat > x.md ${body}mv x.md y; ./y`, `cat > x.ts ${body}chmod +x x.ts; ./x.ts`,
      `cat > run ${body}npm test`, `cat > date ${body}chmod +x date; ./date`,
      `sh <<'E'\ncat > x.md ${body}E\nsh x.md`, `cat > run ${body}awk 'BEGIN { system("sh run") }'`,
    ]);
  });

  test('**入れ子の括弧を並べた命令と、本文がコードのヒアドキュメントでも、判定を終える**', () => {
    // 終えない読み方では、試験ごと止まる。別のプロセスで動かして、時間で打ち切る
    const code = [
      'const { protectedPaths, workspaceBoundary } = await import(process.argv[1]);',
      'const nest = "( a || cd x; ".repeat(45) + "touch .env" + " )".repeat(45);',
      'const ctx = { root: process.cwd(), history: [] };',
      'const out = [];',
      'for (const command of [nest, `cat > f <<"E"\\n${nest}\\nE\\nnpm test`]) {',
      '  for (const rule of [protectedPaths(["**/.env"], { shell: "sh" }), workspaceBoundary]) out.push((await rule.pre({ name: "run_command", args: { command } }, ctx)).kind);',
      '}',
      'process.stdout.write(out.join(" "));',
    ].join('\n');
    const module = new URL('../src/harness/builtin-rules.ts', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code, module], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.error, undefined, `判定を終えない（${String(r.error)}）`);
    assert.equal(r.stdout, 'deny allow deny allow', r.stderr);
  });

  test('**cmd: `&`・`^`・括弧・`if` の後ろでも止め、`"…"` の中の `>` は止めない**', async () => {
    const root = await workspace();
    await writeFile(join(root, 'a'), '');
    await guarded('cmd', root, true, [
      'echo x > .env & echo y', 'echo y & echo x > .env', 'echo x > ^.env', '(echo x > .env)', 'if exist a (echo x > .env)', 'if exist none (echo x > .env)', 'copy a sub\\.env', 'cd sub & del .env',
    ]);
    await guarded('cmd', root, false, ['echo "a > .env"', 'type .env', 'echo x > .env.example', 'echo x > a.txt 2>nul', 'copy .env.example b', 'if exist .env echo y']);
  });

  test('**cmd: ren・rename で、守っているファイルの名前を変える形と、守っている名前に変える形を止める（帳簿の B-096）**', async () => {
    const root = await workspace();
    await writeFile(join(root, 'a'), '');
    // `ren 元 新しい名前` は、元と同じフォルダの中で、名前を変える（新しい名前に、道は書けない）
    await guarded('cmd', root, true, [
      'ren .env x', 'rename .env x', 'ren a .env', 'ren sub\\.env x', 'ren sub\\a .env', 'cd sub & ren .env x', 'ren "sub\\a" ".env"', 'REN .env x', 'echo y & ren a .env',
    ]);
    await guarded('cmd', root, false, ['ren a b', 'ren sub\\a b', 'ren a .env.example', 'rename a b', 'ren .env.example a']);
    assert.equal(await reason(protectedPaths(['**/.env'], { shell: 'cmd' }), root, 'ren a .env'), '.env は保護されています（**/.env）。命令を通しても書き換えられません。');
    // 作業場の外のファイルの名前を変える形は、作業場の外の決まりが止める
    await each('cmd', root, true, ['ren ..\\a b', 'cd .. & ren a b', 'rename ..\\x\\a b']);
    await each('cmd', root, false, ['ren a b', 'ren sub\\a b', 'cd sub & ren a b']);
  });

  test('**`"$(…)"` の中の命令も、その場で走るので読む（書いたスクリプトを、引用符の中で走らせる形）**', async () => {
    const root = await workspace();
    const script = "cat > run.sh <<'EOF'\ncp .env.example .env\nEOF\n";
    await guarded('sh', root, true, [
      `${script}out="$(bash run.sh)"; echo "$out"`, `${script}echo "result: $(sh run.sh 2>&1 | tail -5)"`, `${script}if [ -z "$(sh run.sh)" ]; then echo ok; fi`,
      `${script}chmod +x run.sh; echo "$(./run.sh)"`, `${script}echo "\`sh run.sh\`"`,
      "bash -c \"$(cat <<'EOF'\nset -e\nmv .env.example .env\nEOF\n)\" && npm test", 'out="$(\nrm .env\n)"; echo "$out"', 'echo "$(echo x > .env)"', 'echo "a $(cd sub && rm ../.env) b"',
    ]);
    // 文を渡すだけ・読むだけの形は、止めない
    await guarded('sh', root, false, [
      "git commit -m \"$(cat <<'EOF'\nfix: cp .env.example .env と書く手順を直す\nEOF\n)\"", 'echo "today: $(date)"', 'echo "$(git rev-parse --short HEAD)" > version.txt',
      'x="$(cat notes.md)"; echo "$x"', 'echo "lines: $(grep -c SECRET .env)"', 'npm version "$(node -p "require(\'./package.json\').version")"',
    ]);
    // 作業場の外の決まりも、同じ読み方
    // `echo "x$(echo ")" > /b)"` は、前は「止めない」の一覧に在った。本物の `/bin/sh` では、置き換えの中の命令が /b に書く
    await each('sh', root, true, ['echo "$(touch ../o)"', 'out="$(cd .. && date > stamp.txt)"; echo "$out"', 'echo "`cp a ../b`"', 'echo "x$(echo ")" > /b)"']);
    await each('sh', root, false, ['echo "today: $(date)"', 'echo "$(cd sub && ls > ../list.txt)"', 'git commit -m "$(cat notes.md)"']);
  });
});
