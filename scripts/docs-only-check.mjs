/**
 * pre-push から呼ぶ入口。押すものを受け取って、止める理由があれば 1 で終わる。
 *
 *   node scripts/docs-only-check.mjs <remote> <押すもの>...
 *     <前の sha>..<押す sha>  リモートに在る ref。文書だけの push と、合図の付いた先頭でコードを押す形を見る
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
// 押すものは一つずつ渡る（二本以上を押すと、二つ以上。前は最後の一つしか見なかった）。どれか一つでも止めるなら止める
for (const item of rest) {
  let why;
  try {
    const [from, to] = item.split('..');
    if (to) {
      const push = { files: changed(from, to), message: git('log', '-1', '--format=%B', to) };
      why = docsOnlyPush(push) ?? skippedCodePush(push);
    } else {
      // 前の sha が無いので、範囲は main との分かれ目から。文書だけかは見ない（まだ PR が無いので、CI は起きない）
      const base = git('merge-base', `refs/remotes/${remote}/main`, item).trim();
      why = skippedCodePush({ files: changed(base, item), message: git('log', '-1', '--format=%B', item) });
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
