/**
 * 行き先を命令に書く git のサブコマンド（帳簿の B-089）。
 *
 * `git archive -o`・`git format-patch -o` などは読んでいたが、同じように行き先を書くサブコマンドが残っていた。
 * どれも、本物の git 2.43.0 で、書いた道にファイルができる・上書きされるのを確かめた。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { protectedPaths } from '../src/harness/builtin-rules.ts';
import { outsideWrite } from '../src/harness/command-boundary.ts';

const guarded: readonly string[] = ['**/.env', '**/.git/**', '**/*.key'];
const OUTSIDE = 'outside';

/**
 * 決まりに訊く。`rule` は、守っているファイルの型か、`OUTSIDE`（作業場の外の決まりと同じ読み方）。
 * sh と cmd の両方の読み方で訊き、同じ答えになるのを見てから返す（ここの命令は、どちらの殻でも同じ書き方の物）。
 * 殻を名指さないと、動いている OS の殻で読むので、手元（Linux）で通って、Windows の CI で落ちる試験になる。
 */
async function ask(command: string, rule: readonly string[] | typeof OUTSIDE, files: Record<string, string> = {}): Promise<string> {
  const root = await tempDir('aas-git-outputs-');
  for (const [name, body] of Object.entries({ '.env': 'A=1\n', ...files })) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  const said: string[] = [];
  for (const shell of ['sh', 'cmd'] as const) {
    said.push(rule === OUTSIDE ? (await outsideWrite(command, root, shell) === undefined ? 'allow' : 'deny')
      : (await protectedPaths([...rule], { shell }).pre!({ id: 'c', name: 'run_command', args: { command } },
        { root, history: [], instruction: '', signal: new AbortController().signal })).kind);
  }
  assert.equal(said[1], said[0], `sh の読み方と cmd の読み方で、答えが違う: ${command}`);
  return said[0]!;
}

describe('行き先を命令に書く git のサブコマンド（帳簿の B-089）', () => {
  test('**守っているファイルを書く・上書きする形を止める**', async () => {
    for (const command of [
      // 合わせた結果で、1 つ目のファイルを上書きする
      'git merge-file .env base.txt other.txt', 'git merge-file -L a -L b -L c .env base.txt other.txt', 'git merge-file -q --diff3 server.key base.txt other.txt',
      // メールを、伝える文とパッチの 2 つのファイルに分けて書く
      'git mailinfo .env patch.txt < m.mbox', 'git mailinfo -k msg.txt server.key < m.mbox',
      // メールを、フォルダの中の 0001・0002… に分けて書く
      'git mailsplit -o.git/hooks m.mbox', 'git mailsplit m.mbox .git/hooks',
      // 番号の一覧を書く
      'git fast-export --export-marks=.env HEAD', 'git fast-export --export-marks .env HEAD', 'git fast-export --exp=server.key HEAD',
      'git fast-import --export-marks=.env', 'git fast-import --export-pack-edges=server.key',
      // 流し込む文の中から、書くファイルを決められる形
      'git fast-import --allow-unsafe-features',
      // ファイルの終わりに行を足す
      "git interpret-trailers --in-place --trailer 'x: y' .env", "git interpret-trailers --in --trailer 'x: y' .env",
      // 認証の情報を書く
      'git credential-store --file=.env store', 'git credential-store --file .env erase',
      // パックと、その索引を書く
      'git pack-objects .git/hooks/p', 'git index-pack -o server.key p.pack',
    ]) assert.equal(await ask(command, guarded), 'deny', `通ってしまった: ${command}`);
  });
  test('**作業場の外へ書く形を止める**', async () => {
    for (const command of [
      'git merge-file ../out.txt base.txt other.txt', 'git mailinfo ../msg ../patch < m.mbox', 'git mailsplit -o../out m.mbox',
      'git fast-export --export-marks=../marks HEAD', 'git fast-import --export-marks=../marks', "git interpret-trailers --in-place --trailer 'x: y' ../x.txt",
      'git bugreport -o ../out', 'git bugreport --output-directory=../out', 'git diagnose -o ../out', 'git diagnose --output-directory ../out',
      'git pack-objects ../out/p', 'git index-pack -o ../out/x.idx p.pack', 'git index-pack ../out/p.pack', 'git credential-store --file=../cred store',
      // 行き先を書かないと、利用者のフォルダの .git-credentials に書く
      'git credential-store store',
    ]) assert.equal(await ask(command, OUTSIDE), 'deny', `通ってしまった: ${command}`);
  });
  test('書かない形と、守っていないファイルに作業場の中で書く形は、止めない（対）', async () => {
    for (const command of [
      // 結果を標準出力に出す・読むだけ
      'git merge-file -p .env base.txt other.txt', 'git merge-file --stdout .env base.txt other.txt', "git interpret-trailers --trailer 'x: y' .env",
      'git credential-store --file=.env get', 'git pack-objects --stdout', 'git fast-export HEAD', 'git fast-export --import-marks=.env HEAD',
      // 守っていないファイルに書く
      'git merge-file out.txt base.txt other.txt', 'git mailinfo msg.txt patch.txt < m.mbox', 'git mailsplit -oout m.mbox', 'git fast-export --export-marks=marks.txt HEAD',
      "git interpret-trailers --in-place --trailer 'x: y' notes.txt", 'git bugreport -o out', 'git diagnose', 'git pack-objects out/p', 'git index-pack -o x.idx p.pack',
    ]) {
      assert.equal(await ask(command, guarded), 'allow', `止めてしまった（守っているファイルの決まり）: ${command}`);
      assert.equal(await ask(command, OUTSIDE), 'allow', `止めてしまった（作業場の外の決まり）: ${command}`);
    }
  });
});
