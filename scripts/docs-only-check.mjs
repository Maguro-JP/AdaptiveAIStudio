/**
 * pre-push から呼ぶ入口。押すものを受け取って、止める理由があれば 1 で終わる。
 *
 *   node scripts/docs-only-check.mjs <remote> <押すもの>...
 *     <前の sha>..<押す sha>  リモートに在る ref。文書だけの push と、合図の付いた先頭でコードを押す形を見る
 *                             （前の sha を手元に持っていなければ、下と同じに見る）
 *     <押す sha>              リモートにまだ無いブランチ。合図の付いた先頭でコードを押す形だけを見る
 *
 * 判断そのものは docs-only-push.mjs に置いてある（押せる形にするため。
 * ここに書くと、シェル越しでしか確かめられない）。
 */
import { execFileSync } from 'node:child_process';
import { docsOnlyPush, skippedCodePush } from './docs-only-push.mjs';

/** git に訊く。訊けなければ投げる。 */
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * 変わったファイル。-z で訊く（日本語の名前が引用符付きの別の文字列になり、文書をコードと読んで止めてしまう）。
 * --no-renames も付ける（コードを docs/ へ移した差分が、文書だけに見える）。
 */
const changed = (from, to) => git('diff', '--name-only', '--no-renames', '-z', from, to, '--').split('\0').filter(Boolean);

const [remote = 'origin', ...rest] = process.argv.slice(2);
const main = `refs/remotes/${remote}/main`;

/** 訊けなければ undefined。落ちたことを、差分が無いこと（空の並び）と取り違えないために分ける。 */
const quiet = (ask) => {
  try {
    return ask();
  } catch {
    return undefined;
  }
};

/** 手元に在るコミットか。 */
const known = (rev) => quiet(() => git('rev-parse', '--verify', '-q', `${rev}^{commit}`)) !== undefined;

/**
 * この push が新しく外に出すファイルだけを残す。
 *
 * 前の先頭との差分には、main を取り込んだ分・main の上に載せ直した分（main のコード）が混ざる。それは main に在る
 * 中身そのままで、この push が新しく出すものではない（合図の付いた文書を積んだだけの push を、コードの push と読んで
 * 止めていた）。外すのは、次の両方が成り立つファイルだけ:
 *   ・前の先頭での中身が、そのときの main との分かれ目と同じ（このブランチが、前に手を入れていない）
 *   ・押す先頭での中身が、main の今の先頭か、main との分かれ目と同じ（main の中身そのまま。取り込んだあとに main が
 *     同じファイルで先へ進んでいても、分かれ目と同じなら main の中身）
 * このブランチが前に変えていたファイルは、main の中身に戻っただけに見えても外さない（足したコードを消す、main の版に
 * 戻す。ブランチの組み合わせとしては新しく、合図の付いた先頭では CI が見ない）。
 * 比べられないとき（main が手元に無い、分かれ目が取れない）は、外さない（止める側に倒す）。
 *
 * @param {readonly string[]} files 前の先頭（まだ無いブランチなら、main との分かれ目）から押す先頭までに変わったファイル
 * @param {string | undefined} from 前の先頭。まだ無いブランチと、手元に無い先頭は undefined
 * @param {string} to 押す先頭
 */
function newlyPushed(files, from, to) {
  const baseNew = quiet(() => git('merge-base', main, to).trim());
  const vsMain = quiet(() => new Set(changed(main, to)));
  const vsBaseNew = baseNew && quiet(() => new Set(changed(baseNew, to)));
  if (!vsMain || !vsBaseNew) return files;
  let touched = new Set();
  if (from) {
    const baseOld = quiet(() => git('merge-base', main, from).trim());
    const before = baseOld && quiet(() => new Set(changed(baseOld, from)));
    if (!before) return files;
    touched = before;
  }
  return files.filter((f) => touched.has(f) || (vsMain.has(f) && vsBaseNew.has(f)));
}

// 押すものは一つずつ渡る（二本以上を押すと、二つ以上。前は最後の一つしか見なかった）。どれか一つでも止めるなら止める
for (const item of rest) {
  let why;
  try {
    const [first, second] = item.split('..');
    const to = second ?? first;
    const message = git('log', '-1', '--format=%B', to);
    if (second && known(first)) {
      const files = changed(first, to);
      why = docsOnlyPush({ files, message }) ?? skippedCodePush({ files: newlyPushed(files, first, to), message });
    } else {
      // 前の sha が無い（まだ無いブランチ）か、手元に無い（ほかの人が進めた先頭を、取ってきていない）。
      // 範囲は main との分かれ目から。文書だけかは見ない（前の先頭と比べられないので、言えない）
      const base = git('merge-base', main, to).trim();
      why = skippedCodePush({ files: newlyPushed(changed(base, to), undefined, to), message });
    }
  } catch {
    // 範囲が読めないなら、止めない。止める側が勝手に止まるのがいちばん困る。
    continue;
  }
  if (!why) continue;
  process.stdout.write(`== ${why}\n`);
  process.exit(1);
}
process.exit(0);
