/**
 * 行き先を命令に書く git のサブコマンドの、書き込み先（帳簿の B-089）。
 *
 * `git archive -o`・`git format-patch -o`・`git clone`・`git config --file` は `command-writes.ts` が読む。ここは、そのほかの、
 * 行き先の道が命令の語に出るサブコマンド。どれも、本物の git 2.43.0 で、書いた道にファイルができる・上書きされるのを確かめた。
 * 読み方は、止める側に倒す: どの語が行き先かを選択肢の並びで決めきれない所は、道の語を全部、行き先として挙げる。
 */
import { COMMAND_HOME } from './shell-words.ts';
import { UNKNOWN_WRITE, options, type WriteTarget } from './command-writes.ts';

const files = (paths: readonly string[]): WriteTarget[] => paths.filter((path) => path !== '').map((path) => ({ path, kind: 'content' as const }));
/** フォルダの中に、git が名前を決めて書くファイル（`<フォルダ>/<名前>`）。 */
const inside = (folders: readonly string[], name: string): WriteTarget[] => files(folders.map((folder) => `${folder.replace(/[\\/]+$/, '')}/${name}`));

const READERS: Record<string, (rest: readonly string[]) => WriteTarget[]> = {
  // 合わせた結果で、1 つ目のファイルを上書きする。`-p`・`--stdout` は標準出力に出し、`--object-id` はファイルを読み書きしない
  'merge-file': (rest) => {
    const got = options(rest, 'L:pq', 'stdout quiet marker-size= diff3 no-diff3 zdiff3 ours theirs union object-id diff-algorithm=');
    return got.has('p', 'stdout', 'object-id') ? [] : files(got.rest);
  },
  // メールを、伝える文とパッチの 2 つのファイルに書く
  mailinfo: (rest) => files(options(rest, 'kbunm', 'encoding= scissors no-scissors quoted-cr= message-id').rest),
  // メールを、フォルダの中の 0001・0002… に分けて書く。`-o<フォルダ>` が無ければ、道の語がフォルダ（古い書き方）
  mailsplit: (rest) => {
    const named = rest.filter((w) => /^-o./.test(w)).map((w) => w.slice(2));
    return inside(named.length > 0 ? named : rest.filter((w) => !w.startsWith('-')), '0001');
  },
  // 番号の一覧を書く
  'fast-export': (rest) => files(options(rest, '', 'export-marks= progress= signed-tags= tag-of-filtered-object= reencode= import-marks= import-marks-if-exists= '
    + 'fake-missing-tagger full-tree use-done-feature no-data refspec= anonymize anonymize-map= reference-excluded-parents show-original-ids mark-tags').values('export-marks')),
  // 番号の一覧と、パックの端を書く。`--allow-unsafe-features` を付けると、流し込む文の中（`feature export-marks=…`）から、書くファイルを決められる
  'fast-import': (rest) => {
    const got = options(rest, '', 'export-marks= export-pack-edges= allow-unsafe-features', false, true);
    return files([...got.values('export-marks', 'export-pack-edges'), ...(got.has('allow-unsafe-features') ? [UNKNOWN_WRITE] : [])]);
  },
  // `--in-place` は、渡したファイルの終わりに行を足して書き換える
  'interpret-trailers': (rest) => {
    const got = options(rest, '', 'in-place trim-empty where= if-exists= if-missing= only-trailers only-input unfold parse no-divider trailer=');
    return got.has('in-place') ? files(got.rest) : [];
  },
  // 報告のファイルを、渡したフォルダに書く（渡さなければ、今のフォルダ）
  bugreport: (rest) => inside(options(rest, 'o:s:', 'output-directory= suffix= no-suffix diagnose').values('o', 'output-directory'), 'git-bugreport.txt'),
  diagnose: (rest) => inside(options(rest, 'o:s:', 'output-directory= suffix= mode=').values('o', 'output-directory'), 'git-diagnostics.zip'),
  // 認証の情報を書く・消す（`get` は読むだけ）。行き先を書かなければ、利用者のフォルダの .git-credentials
  'credential-store': (rest) => {
    const got = options(rest, '', 'file=');
    if (got.rest.length === 1 && got.rest[0] === 'get') return [];
    const named = got.values('file');
    return files(named.length > 0 ? named : [`${COMMAND_HOME}/.git-credentials`]);
  },
  // パックと索引を、`<道>-<ハッシュ>.pack`・`.idx` に書く（`--stdout` は標準出力）
  'pack-objects': (rest) => {
    const got = options(rest, 'q', 'stdout quiet progress no-progress all-progress all-progress-implied index-version= max-pack-size= local incremental window= '
      + 'window-memory= depth= reuse-delta reuse-object delta-base-offset threads= non-empty revs unpacked all reflog indexed-objects stdin-packs cruft cruft-expiration= '
      + 'sparse thin shallow honor-pack-keep keep-pack= compression= keep-true-parents use-bitmap-index write-bitmap-index filter= missing= exclude-promisor-objects '
      + 'include-tag keep-unreachable pack-loose-unreachable unpack-unreachable delta-islands uri-protocol=');
    return got.has('stdout') ? [] : files(got.rest.map((base) => `${base}-0.pack`));
  },
  // 索引を、`-o` の道か、パックの隣（`.pack` を `.idx` にした道）に書く。`--stdin` では、パックそのものも書く
  'index-pack': (rest) => {
    // 値は、`-o <道>` のほかは `=` で続けて書く（次の語を、値として取らない）
    const got = options(rest, 'vo:', '', false, true);
    return files([...got.values('o'), ...got.rest, ...got.rest.map((pack) => pack.replace(/\.pack$/, '.idx'))]);
  },
};

/** そのサブコマンドの、命令に書いた行き先。ここで読まないサブコマンドは undefined（呼ぶ側が、ほかの読み方に回す）。 */
export function namedOutputs(sub: string, rest: readonly string[]): WriteTarget[] | undefined {
  return Object.hasOwn(READERS, sub) ? READERS[sub]!(rest) : undefined;
}
