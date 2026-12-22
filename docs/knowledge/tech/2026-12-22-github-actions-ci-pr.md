# GitHub Actions が CI を飛ばす合図と、PR で見るコミット

- 日付: 2026-12-22
- 語: skip ci,合図,CI,pull_request,pre-push,GitHub Actions

## 情報

出所は GitHub の文書 2 つと REST の文書 1 つ（2026-12-22 に読んだ。引用は、取りに行ったエージェントの報告の写し）と、このリポジトリでの観測 1 回。

- [Skipping workflow runs](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/skipping-workflow-runs): 合図は `[skip ci]`、`[ci skip]`、`[no ci]`、`[skip actions]`、`[actions skip]` の 5 つ
- 同じページ: 飛ばされるのは push と pull_request のイベントだけ。pull_request_target は飛ばされない
- 同じページ: PR では、先頭のコミット（the HEAD commit of a pull request）のメッセージを見る。push でどのコミットを見るかは書いていない
- 同じページ: メッセージの終わりに空行を 2 つ置いて `skip-checks:true` か `skip-checks: true` を書いても飛ぶ。ほかの trailer が在るときは、最後に置く
- 同じページ: 大文字と小文字を区別するか、題だけを見るか本文も見るかは、書いていない
- 同じページ: 飛ばされた workflow のチェックは Pending のままになり、そのチェックを必須にしていると PR をマージできない
- 動かして確かめたこと: PR #271 で、先頭のコミットの題に `[skip ci]` の付いた push をして、その先頭で PR を開いたら、チェックが 0 件だった（途中のコミットはコードだった）
- [Managing the automatic deletion of branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-the-automatic-deletion-of-branches): Automatically delete head branches を入れると、PR をマージしたあとに head のブランチが消える。ブランチの保護の決まりが在ると消えない。fork からの PR は、fork の側の設定に従う。squash と、API からのマージについては書いていない
- REST の Update a repository: `delete_branch_on_merge`（boolean。既定は false）

## 知識

- 合図は、先頭のコミットにだけ効く。途中のコミットに在っても効かない。合図の付いた文書のコミットを先頭にしてコードを一緒に押すと、コードが CI を通らないまま PR に載る。コードのコミットを先頭にすれば、途中に合図の付いたコミットが在っても CI は起きる
- 文書に書いていない所（大文字と小文字、空行の足りない skip-checks）は、判定の向きで読み方を変える。止める判定は「飛ばすかもしれない」ものを全部読み、通す判定は「飛ばすと書いてある」綴りだけを読む。どちらに外れても、確かめていないコードが PR に載る側には倒れない
- 使えない場合: pull_request_target、workflow_dispatch、schedule には効かない。必須のチェックを置いているリポジトリでは、合図で飛ばすと PR がマージできなくなる
- 限界: 合図の読み方の出所は GitHub の文書 1 つで、観測は 1 回。大文字の合図を GitHub が実際に飛ばすかは、動かして確かめていない

## アルゴリズム

入力は、押す範囲で変わったファイルの並び、押す先頭のコミットのメッセージ、押す先頭と `<remote>/main` の差分のファイルの並び。出力は、止める理由の文か、止めない（undefined）。

1. 変わったファイルが 1 つも無ければ、止めない
2. 変わったファイルが全部文書で、メッセージに文書の綴りの合図（5 つ）が無ければ、止める（文書だけの push。開いている PR の CI が 1 回起きる）
3. 変わったファイルから、押す先頭での中身が main と同じファイルを外す（main を取り込んだ・main の上に載せ直した分は、この push が新しく出すものではない）
4. 残りにコードが在り、メッセージに合図（大文字と小文字を区別しない 5 つか、`skip-checks: true` の行）が在れば、止める
5. それ以外は、止めない

端の場合: リモートにまだ無いブランチは、main との分かれ目からの差分で 3 と 4 だけを見る。main が手元に無ければ 3 を飛ばす（外さない）。範囲が読めなければ止めない。
費用: push 1 回につき、git diff を 2 回と git log を 1 回。

## 技術

- 場所: `scripts/docs-only-push.mjs` の `hasSkipMark`（止める側の読み方）、`skipsForSure`（通す側の読み方）、`skippedCodePush`、`docsOnlyPush`
- 場所: `scripts/docs-only-check.mjs`（push の範囲を読んで、上の判定を呼ぶ入口。`.githooks/pre-push` が呼ぶ）
- 場所: `scripts/pr-flow.mjs` の `nextStep`（PR を作る前と、チェックが 0 件のときに、合図を見て `ci_skipped` と言う）
- テスト: `test/docs-only-push.test.ts`、`test/pushed-tree.test.ts`（本物の git で押す）、`test/pr-flow.test.ts`

## 実装

当てた所は、このリポジトリの push の手前（`.githooks/pre-push`）。合図の付いた文書のコミットを、コードのコミットの後ろに積んで押したときに出る文（`test/pushed-tree.test.ts` の中の本物の push。担当の報告の写し）:

```
== 押す先頭のコミットに CI を飛ばす合図が在り、押す範囲にコードが在ります（1 ファイル。src/a.ts など）。
このまま出すと PR の CI が起きず、押したコードが確かめられないまま PR に載ります。
  ・先頭のコミットのメッセージから合図を外す（git commit --amend）
  ・合図の付いた文書のコミットを先に、コードのコミットを最後に置く
```

`node scripts/run-tests.mjs docs-only same-as-main pushed-tree hooks pr-flow` の結果（2026-12-22）:

```
# tests 138
# pass 138
# fail 0
```
