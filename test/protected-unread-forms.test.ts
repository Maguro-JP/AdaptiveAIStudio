/**
 * 守っているファイルの決まりが、読んでいなかった形（帳簿の B-050）。
 *
 * - dash の `[[ a > .env ]]`（dash では、`[[` はただの命令の名前で、`>` はリダイレクト）
 * - 成否の分からない命令の後ろで、まだ無いフォルダへ移ってから、そこへ写す形（`npm test; cd nope; cp backup/.env .`）
 * - awk の文字列に `;` が在る形（`print "a;b" > ".env"`）
 * - `cp -rT backup .`、`cp backup/.env "$PWD"`、git の道の魔法（`:(top).env`）
 * - bash の `$'\x2eenv'`
 * - cmd の `cmd /c "echo x > .env"`
 * - 守っているファイルの入ったフォルダごと、消す・名前を変える形（`rm -r keys`・`mv keys k2`）
 * - 同じ命令の前の方で書き換えた package.json の scripts（`cat > package.json <<E … E` のあとの `npm run x`）
 * - 書いた本文を、ほかの名前に写してから走らせる形（`cat t.md > r; chmod +x r; ./r`）
 *
 * 命令は、殻（sh か cmd）を名指して訊く。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import type { ShellKind } from '../src/harness/shell-words.ts';

const PATTERNS = ['**/.env', '**/.git/**', '**/*.pem', 'secrets/**'];
const FILES = {
  '.env': 'A=1\n', 'backup/.env': 'A=2\n', 'backup/readme.txt': 'r\n', 'keys/id.pem': 'k\n', 'keys/readme.txt': 'r\n', 'plain/readme.txt': 'r\n', 'a': 'a\n',
  'secrets/token.txt': 't\n', 'sub/k.txt': 'k\n', 'package.json': '{"name":"a","scripts":{"x":"echo ok","test":"echo ok"}}', 'node_modules/dep/test/cert.pem': 'c\n', 'node_modules/dep/package.json': '{}', '.git/HEAD': 'ref: refs/heads/main\n',
};

/** 作業場にファイルを置いて、守っているファイルの決まりに、殻を名指して訊く。断ったときは、その文も返す。 */
async function ask(command: string, shell: ShellKind): Promise<{ kind: string; reason: string }> {
  const root = join(await tempDir('aas-protected-unread-'), 'ws');
  for (const [name, body] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  await mkdir(join(root, '.git', 'objects'), { recursive: true });
  await mkdir(join(root, '.git', 'refs'), { recursive: true });
  const said = await protectedPaths(PATTERNS, { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
    { root, history: [], instruction: '', signal: new AbortController().signal });
  return { kind: said.kind, reason: said.kind === 'deny' ? said.reason : '' };
}

/** 命令のうち、答えが `want` と違った物（断った訳も付ける）。 */
async function wrong(want: 'deny' | 'allow', shell: ShellKind, commands: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const command of commands) {
    const said = await ask(command, shell);
    if (said.kind !== want) out.push(`${command}${said.reason === '' ? '' : `  → ${said.reason}`}`);
  }
  return out;
}

describe('守っているファイルの決まりが、読んでいなかった形（帳簿の B-050）', () => {
  test('**dash の `[[ … > .env ]]` は、リダイレクトとしても読む**', async () => {
    assert.deepEqual(await wrong('deny', 'sh', ['[[ a > .env ]] && echo y', '[[ a >.env ]]', '[[ a >> .env ]]', '[[ -n x ]] && [[ b > sub/../.env ]]', 'if [[ a > .env ]]; then echo y; fi']), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'sh', ['[[ a > b ]] && echo y', '[[ 2 > 1 ]]', '[[ -f .env ]] && echo y', '[[ "$x" == .env ]]', '[[ a < .env ]]']), [], '止めてしまった');
  });

  test('**まだ無いフォルダへ移ってから、そこへ写す形は、移った先に置く物として読む**', async () => {
    assert.deepEqual(await wrong('deny', 'sh', ['npm test; cd nope; cp backup/.env .', 'npm run build; cd out; cp ../backup/.env .', 'node make.js && cd out && cp ../keys/id.pem ./', 'npm test; cd nope; mv ../backup/.env .']), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'sh', ['npm test; cd nope; cp ../a .', 'npm test; cd nope; cp ../backup/readme.txt .', 'npm run build; cd out; ls']), [], '止めてしまった');
  });

  test('**awk の文字列の中の `;` や `}` で、書き込み先を読み落とさない**', async () => {
    assert.deepEqual(await wrong('deny', 'sh', [
      "awk '{ print \"a;b\" > \".env\" }' a", "awk '{ print \"}\" > \".env\" }' a", "awk '{ printf \"%s;\\n\", $1 >> \".env\" }' a", "awk 'BEGIN { print \"x > y\" > \".env\" }'",
      "awk '{ print \"a\\\";b\" > \".env\" }' a",
    ]), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'sh', ["awk '{ print \"a;b\" > \"out.txt\" }' a", "awk '{ print \"> .env\" }' a", "awk '$1 > \".env\" { print }' a", "awk '{ print \"a;b\" }' a > out.txt"]), [], '止めてしまった');
  });

  test('**`cp -rT`・`$PWD`・git の道の魔法も読む**', async () => {
    assert.deepEqual(await wrong('deny', 'sh', [
      // フォルダの中身を、そのまま重ねる
      'cp -rT backup .', 'cp -r --no-target-directory backup .', 'cp -aT backup .',
      // 今いる場所を、変数で書く
      'cp backup/.env "$PWD"', 'cp backup/.env $PWD/', 'cd sub && cp ../backup/.env "$PWD/.."', 'cat a > "$PWD/.env"', 'cp backup/.env "${PWD}"',
      // リポジトリの根から数える道と、型で選ぶ道は、どのファイルかを決められない
      "git checkout -- ':(top).env'", "git checkout HEAD -- ':/.env'", "git restore ':(glob)**/.env'", "git rm ':!keep'", "git checkout -- ':^keep'",
    ]), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'sh', ['cp -rT plain sub', 'cp -rT backup sub', 'cp a "$PWD/b"', 'cd sub && cp k.txt "$PWD"', 'git checkout -- a', "git log -- ':(top)a'", "git add ':/'"]), [], '止めてしまった');
  });

  test("**bash の `$'…'` の逃がし（`\\x2e`・`\\056`・`\\u002e`）を戻して読む**", async () => {
    assert.deepEqual(await wrong('deny', 'sh', ["rm $'\\x2eenv'", "echo x > $'\\056env'", "cp a $'\\u002eenv'", "rm $'.e\\x6ev'", "rm $'\\U0000002eenv'", "touch $'.en\\166'"]), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'sh', ["echo $'a\\tb' > out.txt", "rm $'a\\x2etxt'", "echo $'\\x2eenv'", "rm $'a\\0.env'"]), [], '止めてしまった');
    // NUL から後ろは捨てられるので、`.env` で切れる名前は、.env
    assert.deepEqual(await wrong('deny', 'sh', ["rm $'.env\\0.txt'"]), [], '通ってしまった');
  });

  test('**cmd の `cmd /c \"命令\"` は、渡した文を読む**', async () => {
    assert.deepEqual(await wrong('deny', 'cmd', ['cmd /c "echo x > .env"', 'cmd.exe /C "del .env"', 'cmd /s /c "copy a .env"', 'cmd /c del .env', 'cmd /k "echo x > .env"', 'cmd /d /c "cd sub & echo x > ..\\.env"']), [], '通ってしまった');
    assert.deepEqual(await wrong('deny', 'sh', ['cmd.exe /c "del .env"', 'cmd /c "echo x > .env"']), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'cmd', ['cmd /c "echo x > out.txt"', 'cmd /c dir', 'cmd /c "type .env"', 'cmd /?']), [], '止めてしまった');
  });

  test('**守っているファイルの入ったフォルダごと、消す・名前を変える形を止める**', async () => {
    assert.deepEqual(await wrong('deny', 'sh', ['mv keys k2', 'rm -r keys', 'rm -rf keys', 'mv backup old', 'rm -r secrets', 'mv secrets s2', 'cp -r plain keys/../x && rm -r keys', 'rmdir keys', 'git mv keys k2', 'git rm -r keys']), [], '通ってしまった');
    // 先に、同じフォルダへ物を動かしてから消す形（同じ道を、名前を作る形で、先に読んでいる）
    assert.deepEqual(await wrong('deny', 'sh', ['mv a keys; rm -r keys', 'mv a keys && mv keys k2']), [], '通ってしまった');
    assert.deepEqual(await wrong('deny', 'cmd', ['move keys k2', 'ren keys k2', 'rd /s /q keys', 'rmdir /s keys']), [], '通ってしまった');
    assert.match((await ask('mv keys k2', 'sh')).reason, /keys\/id\.pem/);
    // 依存の包み（node_modules）の中のファイルは、数えない。守っているファイルの無いフォルダは、止めない
    assert.deepEqual(await wrong('allow', 'sh', ['rm -rf node_modules', 'mv node_modules nm', 'mv plain p2', 'rm -r plain', 'rm -rf sub plain', 'mkdir -p keys', 'ls keys', 'cp -r keys/readme.txt plain/']), [], '止めてしまった');
  });

  test('**同じ命令の前の方で書き換えた package.json の scripts は、確かめられないので止める**', async () => {
    // 走るときの scripts は、今のファイルとは違う（写す・動かす・`npm pkg set` の形は、書き換えた後の物を読むので、別）
    assert.deepEqual(await wrong('deny', 'sh', [
      'cat > package.json <<E\n{"scripts":{"x":"rm .env"}}\nE\nnpm run x', "echo '{\"scripts\":{\"x\":\"rm .env\"}}' > package.json && npm run x",
      "sed -i 's/ok/rm .env/' package.json; npm run x", 'cat a > package.json; npm test', "printf '{}' | tee package.json; npm install", 'cd sub && cat ../a > package.json && npm run x',
    ]), [], '通ってしまった');
    assert.match((await ask('cat a > package.json; npm run x', 'sh')).reason, /package\.json は、同じ命令の前の方で書き換えている/);
    assert.deepEqual(await wrong('allow', 'sh', [
      // 走らせたあとで書く形、別のフォルダの package.json、scripts を走らせない命令
      'npm run x; cat a > package.json', 'cat a > sub/package.json; npm run x', 'cat a > package.json; npm ls', 'cat a > package.json; git add package.json', 'cat a > package.json',
    ]), [], '止めてしまった');
  });

  test('**書いた本文を、ほかの名前に写してから走らせる形は、本文も読む**', async () => {
    assert.deepEqual(await wrong('deny', 'sh', [
      'cat > t.md <<E\nrm .env\nE\ncat t.md > r; chmod +x r; ./r', 'cat > t.md <<E\nrm .env\nE\nsed 1q t.md > r; ./r', 'cat > t.txt <<E\nrm .env\nE\ntee r < t.txt; ./r',
      'cat > t.md <<E\nrm .env\nE\ndd if=t.md of=r; ./r',
    ]), [], '通ってしまった');
    assert.deepEqual(await wrong('allow', 'sh', [
      // 文書を書くだけ・書いてから git に足すだけ・写すだけの形は、本文を命令として読まない
      'cat > t.md <<E\nrm .env\nE', 'cat > t.md <<E\n> .env を書き換える手順\nE\ngit add t.md', 'cat > t.md <<E\nrm .env\nE\ncat t.md > copy.md',
    ]), [], '止めてしまった');
  });
});
