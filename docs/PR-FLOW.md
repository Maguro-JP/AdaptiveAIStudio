# PR を出してマージするまで

作業ブランチのコミットが main に入り、次の作業を始められる所までの手順。
つまずく所には、止める仕組みと通り道を置いてある。次の一手は、道具が 1 つ言う。

```mermaid
flowchart LR
  A[作業ブランチにコミット] --> B[push]
  B --> C[PR を作る]
  C --> D[CI]
  D --> E[squash でマージ]
  E --> F[作業ブランチを main に載せ直す]
  F --> A
```

## 次の一手を訊く

```sh
npm run pr-flow
```

手元の git と GitHub（`gh api`）を読んで、次の一手を 1 つ言う。読むだけで、何も変えない。
`-- --json` を付けると、読んだ状態と次の一手（`next.step`）を、機械が読む形で出す。
GitHub を読めなかったときは、通ったとも落ちたとも言わずに、終了コード 3 で終わる。

| `next.step` | 意味 |
|---|---|
| `commit_first` | コミットしていない変更が在る |
| `push`、`pull` | 手元とリモートの、どちらかが先に進んでいる |
| `new_branch` | 手元とリモートが分かれていて、リモートにだけ在る中身は済んでいる。新しい名前のブランチに移る |
| `diverged` | 分かれていて、リモートにだけ在るコミットが済んでいるかが分からない。読んで決める |
| `open_pr` | PR を作る |
| `mark_ready` | draft を外す |
| `ci_running`、`wait_checks` | CI の結果を待つ |
| `ci_failed` | 落ちたチェックが在る |
| `ci_skipped` | 先頭のコミットに CI を飛ばす合図が在り、待っても CI は起きない |
| `merge`、`docs_only_merge` | マージできる |
| `conflict`、`blocked` | main と衝突している。または、まだマージできない |
| `fetch_main` | 手元の origin/main が古い |
| `prune` | リモートのブランチが、GitHub からもう消えている。手元に残った古いリモート追跡ブランチ（origin/<ブランチ>）を消す |
| `realign` | マージのあと、作業ブランチを main に載せ直す |
| `aligned` | することは無い。次の作業を始めてよい |
| `github_unreadable` | GitHub を読めない。手元だけでは決めない |

## push

`.githooks/pre-push` が、型検査・テスト・画面の確かめを回してから通す（入れ方は `.githooks/README.md`）。
確かめずに通す形と、確かめの前に止める形が在る。どれも理由を一行言う。

| 押す形 | どうなる | 理由 |
|---|---|---|
| `wip/` のブランチだけ | 確かめずに通る | 作業中のものを移すだけで、main に取り込まれない |
| `claude/handoff-talk` だけ | 確かめずに通る | 引き継ぎと連絡を置くブランチで、main に取り込まれない |
| ツリーが origin/main と同じ | 確かめを飛ばす | 外に新しく出るものが無い |
| ツリーが、押す先に今在るコミットと同じ | 確かめを飛ばす | 変わるのは履歴だけで、外に新しく出るものが無い |
| 文書だけで、CI を飛ばす合図が無い | 止まる | 開いている PR の CI が 1 回起きる |
| コードが在り、先頭のコミットに CI を飛ばす合図が在る | 止まる | PR の CI が起きず、コードが確かめられないまま PR に載る |

### CI を飛ばす合図

GitHub は、PR では先頭のコミットのメッセージを見る。そこに合図が在ると、push の回も pull_request の回も起こさない。
合図は `[skip ci]`、`[ci skip]`、`[no ci]`、`[skip actions]`、`[actions skip]` と、メッセージの終わりの `skip-checks: true`
（[GitHub Docs の Skipping workflow runs](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/skipping-workflow-runs)）。

- 文書だけを押すときは、先頭のコミットの題に `[skip ci]` を付ける
- コードを押すときは、合図の無いコミットを先頭にする。合図の付いた文書のコミットは、コードのコミットより前に置く
- GitHub の文書は、大文字と小文字を区別するかを書いていない。止める側は区別せずに読み、通す側は上の綴りのままだけを読む

## PR と CI

- PR は draft にしない。draft で開いた回は、CI が起きない
- CI が通った通知を見てから、squash でマージする。読んだ先頭の sha を `sha=` で渡す（そのあとに push された物を、見ないままマージしない）
- 文書だけの PR は、CI が起きない。チェックを読んで 0 件であることを見てから、マージする

## マージのあと

squash でマージすると、作業ブランチには「中身は main に入ったのに、main からは辿れないコミット」が残る。
残したまま main を取り込んで使い続けると、PR の前の確かめが済んだコミットのメッセージを毎回拾い、
同じファイルが取り込みのたびに衝突する。次の作業の前に、作業ブランチを origin/main の上に載せ直す。

```sh
git fetch origin main
npm run realign                                            # 何をするかを言うだけ
npm run realign -- --apply --new-branch <新しい名前>       # 新しい名前のブランチに載せ直して、切り替える
git push -u origin <新しい名前>
```

- `--new-branch` は、元のブランチを手元もリモートも動かさない。push は普通の push で済む。
  新しい名前の案は、`npm run pr-flow` と、`--new-branch` を付けない `npm run realign` が言う
- `--apply` だけなら、同じ名前のまま付け替える。リモートに元のブランチが在ると、リモートを書き換える push
  （`--force-with-lease`）が要る。断られる所では、`--new-branch` を使う
- リモートに元のブランチがもう無いとき（マージした PR のブランチを消したあと）は、`--apply` だけで足り、push は普通の push になる
- 載せ直す並びを自動で決められないとき（main を取り込んだマージが間に在る、など）は、理由を言って止まる。
  `--keep <sha,sha…>` で並びを渡すか、`--squash -m <題>` で 1 本にまとめる
- 載せ直したツリーが元の先頭と少しでも違えば、何も変えずに止まる。作業のツリーと index には触らない
- リモートの元のブランチに、手元に取り込んでいないコミットが在れば止まる

マージした PR のブランチは、GitHub に残る。リポジトリの設定（Settings の General の Pull Requests に在る
Automatically delete head branches）を入れると、マージのときに GitHub が消す。消えたブランチは、PR の画面から戻せる。

### 作業ブランチが決まっている AI のセッション

Claude Code のクラウドのセッションのように、push の先のブランチが 1 つに決まっている所では、リモートを書き換える push も、
新しい名前のブランチの push も、自動の権限の判定に断られる。通るのは、決められたブランチへの、書き換えない push だけ。

- マージした PR のブランチを GitHub が消す設定（上）を入れておくと、マージのあとに、リモートの作業ブランチが無くなる。
  `--apply` だけで同じ名前のまま載せ直せて、push は、ブランチを作る普通の push になる
- リモートに元のブランチが残っているときは、載せ直した系列を出す push に、人の承認が要る。
  承認を待つ間も、main を取り込んで進めない（済んだコミットが残り続ける）。決められたブランチには、書き換えない push で控えを置ける
