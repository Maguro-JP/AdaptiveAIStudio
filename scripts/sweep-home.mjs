/**
 * sweep（`scripts/sweep.mjs --no-model`）で使うデータの場所（AAS_HOME）を作る。
 *
 * `scripts/check.mjs` が、ここで作った場所で画面を起こす。試験（`test/sweep-home.test.ts`）も
 * 同じものを作って中身を見るので、起こす側と確かめる側で中身がずれない。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {string} root リポジトリの根（作業場の既定を、画面と同じ決め方で求めるのに使う）
 * @param {string} home 空のフォルダ（AAS_HOME に渡すもの）
 * @returns {Promise<{ config: string; undoSeen: number }>} 設定のファイルの場所と、一覧に見える戻り先の数
 */
export async function prepareSweepHome(root, home) {
  /*
   * **モデルを置いていない状態を、回している間ずっと保つ。**
   *
   * 本体は、モデルが一つも無いと、起こしたときに推奨のモデル（約 2.5GB）を自分から取りに行く。
   * 配布元へ繋がる機械では、sweep の途中に取り終わり、「モデルが無いとき」の確かめが
   * モデルの在る画面を押すことになった（2026-12-02、claude.ai のクラウドで 4 件落ちたうちの 3 件）。
   * 繋がらない機械では取りに行って失敗し、モデルの無いまま進むと読んでいる（そちらでは確かめていない）。
   * どちらにしても、走らせる場所で結果が変わる形だった。
   * 取りに行くかどうかは設定 `runtime.autoFetch` で止められる（`scripts/check-ideas.mjs` と同じ）。
   * 書くのはこの一つだけ。ほかは設定が無いときと同じ既定で起きる（`loadConfig` が埋める）。
   */
  const config = join(home, 'aas.config.json');
  writeFileSync(config, `${JSON.stringify({ runtime: { autoFetch: false } }, null, 2)}\n`);

  /*
   * **使い込んだ状態を作ってから押す。**
   *
   * ここはまっさらな置き場で立ち上げていたので、溜まってから出る崩れが
   * 一度も再現しなかった。実際に「戻す」の一覧が 30 件並んで横の並びを占領し、
   * その下の「会話」と「作業場」が画面の外へ出た。押せないので、機能が
   * 在っても無いのと同じになる。**利用者が先に見つけた。**
   *
   * 溜まるものは、溜めた状態で押す。
   */
  const undoDir = join(home, 'undo');
  mkdirSync(undoDir, { recursive: true });
  /*
   * 戻り先は作業場の根を持ち、画面は今の作業場のものだけを出す。根を持たせないと一覧は空になり、
   * 30 件を溜めたつもりで空の一覧を押して通る。画面と同じ決め方で根を求め、溜めた分が見えることを先に確かめる。
   */
  const { defaultWorkRoot } = await import('../src/core/home.ts');
  const { UndoStore, rootKey } = await import('../src/core/undo.ts');
  const savedHome = process.env.AAS_HOME;
  process.env.AAS_HOME = home;
  const workRoot = defaultWorkRoot(root);
  if (savedHome === undefined) delete process.env.AAS_HOME; else process.env.AAS_HOME = savedHome;
  for (let i = 0; i < 30; i += 1) {
    const id = `u-check-${i}`;
    writeFileSync(join(undoDir, `${id}.json`), JSON.stringify({
      id,
      at: Date.now() - i * 60_000,
      request: `src/a.txt を書き換えて（テストのために作ったもの ${i}）`,
      paths: ['src/a.txt'],
      files: [{ path: 'src/a.txt', content: '' }],
      root: rootKey(workRoot),
    }));
  }
  const undoSeen = (await new UndoStore(workRoot, undoDir).list()).length;

  /*
   * 会話も溜めておく。
   *
   * ここまで、押して回るときの一覧は**必ず空**だった。空の一覧では
   * 「開く」も「消す」も押す相手がいないので、**素通りしていた。**
   * 実際に「会話が消せない」「新規で会話が開けない」不具合が残っていた。
   * その二つを、こちらでは一度も押していなかったことになる。
   */
  const convDir = join(home, 'conversations');
  mkdirSync(convDir, { recursive: true });
  for (let i = 0; i < 3; i += 1) {
    const id = `c20260101-00000${i}-000${i}`;
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    writeFileSync(join(convDir, `${id}.jsonl`), [
      JSON.stringify({ t: 'meta', id, title: `テストのために作った会話 ${i}`, createdAt: at }),
      JSON.stringify({ t: 'msg', at, m: { role: 'user', content: `確かめ ${i}` } }),
      JSON.stringify({ t: 'msg', at, m: { role: 'assistant', content: `はい ${i}` } }),
    ].join('\n') + '\n');
  }
  return { config, undoSeen };
}
