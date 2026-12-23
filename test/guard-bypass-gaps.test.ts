/**
 * 83 回目の不具合調査（ツール呼び出しの手前で止める規則のすり抜け）の分。
 *
 * - `git config -f <ファイル>` の値を鍵と読まない
 * - push・作業ツリーを戻すのと同じことをする別のサブコマンドも止める
 * - 外へ出す検問: PGP の秘密鍵・Windows の殻の書き方・Google と Hugging Face の鍵
 * - 外のツールの、空白を含む作業場の外の絶対の道も、守りで見る
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { gitDanger, protectedPaths } from '../src/harness/builtin-rules.ts';
import { inspectOutbound } from '../src/harness/gate.ts';

describe('git の危ない形', () => {
  test('**`git config -f <ファイル>` でも、命令を走らせる設定の書き換えとして止める**', () => {
    for (const c of ['git config -f .git/config alias.p push', 'git config --file .git/config core.hooksPath hooks', 'git config set --file x alias.p push']) {
      assert.ok(gitDanger(c), `通した: ${c}`);
    }
  });

  test('ファイルを指して読むだけなら止めない（対）', () => {
    assert.equal(gitDanger('git config -f .git/config --get alias.p'), undefined);
    assert.equal(gitDanger('git config -f .git/config user.name x'), undefined);
  });

  test('**push と同じことをする別のサブコマンドも止める**', () => {
    for (const c of ['git subtree push --prefix=dist origin gh-pages', 'git send-pack origin main']) {
      assert.equal(gitDanger(c), 'push', `通した: ${c}`);
    }
  });

  test('**作業ツリーを戻す別のサブコマンドも止める**', () => {
    for (const c of ['git checkout-index -a -f', 'git read-tree --reset -u HEAD']) {
      assert.ok(gitDanger(c), `通した: ${c}`);
    }
    // 索引だけを読むものは止めない（対）
    assert.equal(gitDanger('git read-tree HEAD'), undefined);
    assert.equal(gitDanger('git checkout-index -a'), undefined);
  });
});

describe('外へ出す検問', () => {
  test('**PGP の秘密鍵・Windows の殻の書き方・Google と Hugging Face の鍵を止める**', () => {
    const samples = [
      '-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc',
      'set AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
      '$env:OPENAI_API_KEY="abcdefghijklmnopqrstuvwxyz123456"',
      'setx GITHUB_TOKEN abcdefghijklmnopqrstuvwxyz',
      `key=AIza${'B'.repeat(35)}`,
      `token hf_${'a'.repeat(30)}`,
    ];
    for (const s of samples) assert.equal(inspectOutbound(s).passed, false, `素通りした: ${s}`);
  });

  test('鍵の話をするだけの文は止めない（対）', () => {
    assert.equal(inspectOutbound('set the GITHUB_TOKEN in your CI settings').passed, true);
  });
});

describe('外のツールの道', () => {
  test('**空白を含む、作業場の外の絶対の道も守りで見る**', async () => {
    const root = await tempDir('aas-guard-root-');
    const outside = await tempDir('aas-guard-out-');
    await mkdir(join(outside, 'My Docs'), { recursive: true });
    const rule = protectedPaths(['**/.env']);
    const d = await rule.pre!(
      { id: 'w', name: 'fs__write_file', args: { path: join(outside, 'My Docs', '.env') } },
      { root, history: [], instruction: '', signal: new AbortController().signal },
    );
    assert.equal(d.kind, 'deny', `空白を含む外の絶対の道を素通しした: ${JSON.stringify(d)}`);
  });
});

describe('命令を通した書き込み（DECISIONS 10-11、117 回目）', () => {
  /** `shell` を渡さなければ、動いている OS の殻の読み方で読む（Windows は cmd）。 */
  const ask = async (command: string, shell?: 'sh' | 'cmd') => {
    const root = await tempDir('aas-guard-cmd-');
    const rule = protectedPaths(['**/.env', '**/.git/**', '**/*.key'], shell === undefined ? {} : { shell });
    return (await rule.pre!({ id: 'c', name: 'run_command', args: { command } },
      { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
  };
  // sh にしか無い書き方。cmd.exe では `>` の後ろに行き先が無く、何も走らない（下の「Windows の実機」で、cmd.exe に流して確かめる）
  const SH_ONLY = ['echo a >| .env'];
  test('守っているファイルへの書き込みは、命令を通しても止める', async () => {
    // 殻の種類を渡して、両方の読み方で確かめる。渡さないと、走らせる機械で結果が変わる（Windows は cmd の読み方になり、`>|` で落ちた）
    for (const shell of ['sh', 'cmd'] as const) {
      for (const command of [
        'echo x > .env', 'echo x >> sub/.env', 'printf a 2> .env', 'cat a | tee .git/config', 'tee -a .env < a',
        'cp /tmp/h .git/hooks/pre-commit', 'mv x server.key', "sed -i 's/a/b/' .env", 'dd if=a of=.env', 'echo x >".env"',
        // 118 回目: `-t`・フォルダへ写す形・`>|`・動かす/消す元・PowerShell の書き込み
        'cp -t .git/hooks x', 'cp x .git/', 'cp -r x .git', 'install -t .git/hooks x', 'echo a >| .env',
        'mv .env y', 'rm .env', 'Set-Content .env x', 'Set-Content -Path .env -Value x', 'echo x | Out-File -FilePath .env',
      ]) {
        const want = shell === 'cmd' && SH_ONLY.includes(command) ? 'allow' : 'deny';
        assert.equal(await ask(command, shell), want, `${shell} の読み方で、${want === 'deny' ? '通ってしまった' : '止めてしまった'}: ${command}`);
      }
    }
  });
  // cmd の読み方が「書き込みではない」と読む、sh だけの書き方を、cmd.exe に流して確かめる（判定の関数を動かすだけでは、cmd.exe の動きは分からない）。
  // linux には cmd.exe が無いので走らせられない。飛ばして、飛ばしたと言う
  test('Windows の実機: sh だけの書き方（`>|`・`\\"` の間の `>`）は、cmd.exe では守っているファイルを書かない',
    { skip: process.platform === 'win32' ? false : 'cmd.exe が要ります（linux では、cmd の読み方の判定だけを見る）' }, async () => {
      // アプリが run_command を走らせるのと同じ形で渡す（`shell: true`。src/agent/shell-exec.ts の spawnPlan）
      const wrote = async (command: string): Promise<boolean> => {
        const root = await tempDir('aas-guard-real-cmd-');
        spawnSync(command, { cwd: root, shell: true, stdio: 'ignore', timeout: 30_000, windowsHide: true });
        return existsSync(join(root, '.env'));
      };
      assert.equal(await wrote('echo a > .env'), true, '対: 普通のリダイレクトで .env ができない（確かめの仕組みが動いていない）');
      for (const command of [...SH_ONLY, 'echo \\" > .env it\'s \\"']) {
        assert.equal(await ask(command, 'cmd'), 'allow', `cmd の読み方が止めた: ${command}`);
        assert.equal(await wrote(command), false, `cmd.exe が .env を書いた（cmd の読み方は通している）: ${command}`);
      }
    });
  test('守っていないファイルへの書き込みと、読むだけの命令は止めない（対）', async () => {
    for (const command of [
      'echo x > out.txt', 'cat .env', 'cp .env backup.txt', 'npm test 2>&1', 'git status', 'echo x >&2',
      'echo "a > .env"', "echo 'x | tee .env'", 'echo ">" a.env-notes', 'cp a src/', 'mv a b', 'rm out.txt',
    ]) {
      assert.equal(await ask(command), 'allow', `止めてしまった: ${command}`);
    }
  });
});

describe('git を通した、守っているファイルの書き換え（Issue #261 の 2026-12-12-0820）', () => {
  const ask = async (command: string) => {
    const root = await tempDir('aas-guard-git-');
    const rule = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);
    return (await rule.pre!({ id: 'c', name: 'run_command', args: { command } },
      { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
  };
  test('**git rm・git mv・git restore・git checkout -- で守っているファイルを消す・動かす・戻す形も止める**', async () => {
    for (const command of [
      'git rm .env', 'git rm -f --cached server.key', 'git mv .env renamed.env', 'git mv -f other .env',
      'git restore .env', 'git restore --source=HEAD .env', 'git checkout -- .env', 'git checkout HEAD -- .env',
      'git -C . rm .env',
    ]) assert.equal(await ask(command), 'deny', `通ってしまった: ${command}`);
  });
  test('守っていないファイルの git rm・git mv と、ブランチを移るだけの checkout は止めない（対）', async () => {
    for (const command of [
      'git rm out.txt', 'git mv a b', 'git restore src/a.ts', 'git checkout main', 'git checkout -b topic', 'git status',
    ]) assert.equal(await ask(command), 'allow', `止めてしまった: ${command}`);
  });
});

describe('git stash・git apply を通した、守っているファイルの書き換え（帳簿の B-007、Issue #261 の 2026-12-12-0720）', () => {
  const ask = async (command: string, files: Record<string, string> = {}) => {
    const root = await tempDir('aas-guard-stash-');
    for (const [name, body] of Object.entries(files)) await writeFile(join(root, name), body);
    const rule = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);
    return (await rule.pre!({ id: 'c', name: 'run_command', args: { command } },
      { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
  };
  const envPatch = 'diff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-A=1\n+A=2\n';
  const hookPatch = 'diff --git a/hooks/pre-commit b/hooks/pre-commit\nnew file mode 100755\n--- /dev/null\n+++ b/hooks/pre-commit\n@@ -0,0 +1 @@\n+echo x\n';
  const srcPatch = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
  test('**git stash の pop・apply・drop と、どのファイルを書き換えるか分からない stash は止める**', async () => {
    for (const command of [
      'git stash', 'git stash -u', 'git stash push', 'git stash push -a', 'git stash save wip', 'git stash pop', 'git stash pop stash@{1}',
      'git stash apply', 'git stash apply --index stash@{0}', 'git stash drop', 'git stash clear', 'git stash branch topic',
      'git stash push -- .env', 'git -C . stash pop',
    ]) assert.equal(await ask(command), 'deny', `通ってしまった: ${command}`);
  });
  test('**git apply で守っているファイルを書き換えるパッチは、パッチの中身を読んで止める**', async () => {
    for (const [command, files] of [
      ['git apply env.patch', { 'env.patch': envPatch }],
      ['git apply --directory=.git hook.patch', { 'hook.patch': hookPatch }],
      ['git apply -p0 --reject x.patch', { 'x.patch': envPatch.replace(/ [ab]\//g, ' ') }],
      ['git apply src.patch env.patch', { 'src.patch': srcPatch, 'env.patch': envPatch }],
      // 中身を読めないパッチ（無い・標準入力）は、確かめられないので止める
      ['git apply missing.patch', {}],
      ['git apply < env.patch', { 'env.patch': envPatch }],
      ['cat env.patch | git apply', { 'env.patch': envPatch }],
    ] as const) assert.equal(await ask(command, files), 'deny', `通ってしまった: ${command}`);
  });
  test('読むだけの git stash と、守っていないファイルだけを書き換える git apply は止めない（対）', async () => {
    for (const [command, files] of [
      ['git stash list', {}], ['git stash show', {}], ['git stash show -p stash@{1}', {}], ['git stash push -- src/a.ts', {}],
      ['git apply src.patch', { 'src.patch': srcPatch }], ['git apply --check env.patch', { 'env.patch': envPatch }],
      ['git apply --stat env.patch', { 'env.patch': envPatch }],
    ] as const) assert.equal(await ask(command, files), 'allow', `止めてしまった: ${command}`);
  });
});

describe('git の --output と、-- の無い git checkout を通した、守っているファイルの書き換え（帳簿の B-012・B-013、Issue #261 の 2026-12-12・2026-12-15）', () => {
  const ask = async (command: string) => {
    const root = await tempDir('aas-guard-git-output-');
    const rule = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);
    return (await rule.pre!({ id: 'c', name: 'run_command', args: { command } },
      { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
  };
  test('**git diff・git log などの --output で守っているファイルへ書く形を止める（B-012）**', async () => {
    for (const command of [
      'git diff --output=.env', 'git diff --output .env HEAD', 'git log -p --output=.git/hooks/pre-commit', 'git -C . show --output=server.key',
    ]) assert.equal(await ask(command), 'deny', `通ってしまった: ${command}`);
  });
  test('**-- の無い git checkout で守っているファイルを戻す形を止める（B-013）**', async () => {
    for (const command of ['git checkout .env', 'git checkout -f server.key']) {
      assert.equal(await ask(command), 'deny', `通ってしまった: ${command}`);
    }
  });
  test('守っていない先への --output と、ブランチを移るだけの checkout は止めない（対）', async () => {
    for (const command of ['git diff --output=out.patch', 'git log --output out.txt', 'git checkout main', 'git checkout -b topic', 'git diff']) {
      assert.equal(await ask(command), 'allow', `止めてしまった: ${command}`);
    }
  });
});

describe('値を別の語で取る git の前の選択肢（帳簿の B-021、Issue #261 の 2026-12-15）', () => {
  const ask = async (command: string) => {
    const root = await tempDir('aas-guard-git-global-');
    const rule = protectedPaths(['**/.env', '**/.git/**', '**/*.key']);
    return (await rule.pre!({ id: 'c', name: 'run_command', args: { command } },
      { root, history: [], instruction: '', signal: new AbortController().signal })).kind;
  };
  test('**--work-tree・--git-dir・--namespace の値を飛ばしてから、守っているファイルの書き換えを照らす**', async () => {
    for (const command of [
      'git --work-tree . rm .env', 'git --git-dir .git restore .env', 'git --git-dir .git --work-tree . checkout -- .env',
      'git --namespace x rm server.key', 'git --super-prefix sub/ mv .env other.env', 'git --config-env core.editor=EDITOR restore .env',
    ]) assert.equal(await ask(command), 'deny', `通ってしまった: ${command}`);
  });
  test('同じ選択肢でも、守っていない先や読むだけの命令は止めない（対）', async () => {
    for (const command of ['git --work-tree . rm out.txt', 'git --git-dir .git status', 'git --namespace x log']) {
      assert.equal(await ask(command), 'allow', `止めてしまった: ${command}`);
    }
  });
});
