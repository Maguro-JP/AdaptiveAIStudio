/**
 * 作業場の外への書き込みを、命令（run_command）を通しても止める（帳簿の B-033、Issue #261 の 2026-12-22）。
 * 規則 `workspace-boundary` は引数の `path` しか見ていなかったので、`echo x > ../out.txt` が作業場の外へ書けた。
 *
 * 命令は、動いている OS の殻の読み方で読む。どちらの殻の読み方も、殻の種類を渡して、どの OS の上でも確かめる。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { workspaceBoundary, protectedPaths, outsideWriteTarget } from '../src/harness/builtin-rules.ts';
import { Harness } from '../src/harness/harness.ts';
import { AuditLog } from '../src/harness/audit.ts';
import { createRunCommandTool } from '../src/agent/tools/shell.ts';
import type { ShellKind } from '../src/harness/shell-words.ts';

const posix = (path: string): string => path.replaceAll('\\', '/');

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
      'echo "it\'s a -> /b"', 'echo \'say "x > /y"\'', 'echo "a > ../b"', 'echo a \\> /b', '[ "$a" \\> "$b" ]', '[[ "$a" > "/b" ]] && echo y',
      'if [[ a > /b ]]; then echo y; fi', '(( a > /b )) && echo y', 'echo $(( 3 > /2 ))',
      'awk \'$1 > 5 {print}\' data.txt', 'jq \'.a > 1\' x.json', 'sed -n \'s/<[^>]*>//gp\' in.html', 'grep -r "a>b" src',
      'git log --format="%h -> /x %s"', 'git commit -m "a -> /b (../c)"', 'git commit -m \'"a" > "/b"\'',
      'echo x # > /etc/passwd', 'echo "x$(echo ")" > /b)"', 'tee <<< "> /b"',
      "cat > in.md <<'EOF'\n> /etc/hosts を書き換える\na -> ../b\nEOF", 'cat <<-EOF > in.md\n\t> /etc/hosts\n\tEOF\necho y',
    ]);
  });

  test('sh: 中への書き込み・捨てる先・向け先・読むだけの命令は止めない', async () => {
    const root = await workspace();
    await each('sh', root, false, [
      'echo x > in.txt', `echo x > ${posix(join(root, 'in.txt'))}`, 'echo x > sub/a.txt 2>/dev/null', 'echo x > sub/../out.txt', 'echo x > ..foo', 'echo x > ...',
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
      `echo x > "${outside}"`, `echo x >${outside}`, 'echo x > sub/../../out.txt',
      'echo x > /tmp/aas-out.txt', 'echo x > ~/out.txt', 'echo x > $HOME/out.txt', 'echo x > "${HOME}/out.txt"', 'rm -rf ~',
      'echo x | tee ../out.txt', 'cp in.txt ../b', `cp in.txt ${outside}`, 'cp -t .. in.txt', 'cp -rt .. sub', 'mv in.txt ../b', 'mv ../b in.txt', 'rm ../x', 'sed -i s/a/b/ ../x',
      'sed -Ei s/a/b/ ../x', 'dd if=in.txt of=../x', 'ln -s x ../y', 'touch ../x', 'mkdir -p ../x/y', 'rmdir ../x', 'truncate -s 0 ../x',
      'npm test && echo x > ../out.txt', 'if true; then touch ../x; fi', 'echo $(touch ../x)', 'echo `touch ../x`',
      "cat > in.md <<'EOF'\n本文\nEOF\necho x > ../out.txt", 'cat <<-EOF\n\tEOF\necho x > ../out.txt', 'cp in.txt ../b 2>/dev/null',
    ]);
    assert.equal(await outsideWriteTarget('echo x > "../a\\"b"', root, 'sh'), '../a"b', '`"…"` の中の `\\"` を、ただの `"` と読めていない');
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
      'HOME=$PWD/sub; export HOME; echo x > ~/a', 'HOME=$PWD/sub git config --global a.b c', 'cd sub &\\\n& echo x > ../p',
    ]);
    await each('sh', root, true, ['HOME=..; cd; touch o', 'HOME=/tmp; echo x > ~/a']);
  });

  test('dash の `&>` は「裏へ回す `&`」と `>`。bash では、両方の出力のリダイレクト', async () => {
    const root = await workspace();
    assert.equal(await outsideWriteTarget('cd sub && echo x &> ../p', root, 'sh', 'dash'), '../p');
    assert.equal(await outsideWriteTarget('cd sub && echo x &> ../p', root, 'sh', 'bash'), undefined);
    for (const kind of ['dash', 'bash'] as const) assert.equal(await outsideWriteTarget('echo x &> ../p', root, 'sh', kind), '../p');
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
  assert.equal((await protectedPaths(['**/.env']).pre!(call, ctx)).kind, 'deny');
});

// 既定の守りと並べても、作業場の中の普通のファイルへの書き込みは止めない（守るのは守っているファイルだけ、という決まりのまま）
test('守っていない普通のファイルへのリダイレクトは、二つの規則を通しても通る', async () => {
  const root = await tempDir('aas-boundary-plain-');
  const call = { id: 'c', name: 'run_command', args: { command: 'echo x > src.txt' } };
  const ctx = { root, history: [], instruction: '', signal: new AbortController().signal };
  for (const rule of [workspaceBoundary, protectedPaths(['**/.env'])]) assert.equal((await rule.pre!(call, ctx)).kind, 'allow');
});
