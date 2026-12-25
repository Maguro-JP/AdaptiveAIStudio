# スキルの要請

Ciel に作ってほしい・直してほしいスキル。1 件 1 節で、Ciel の skill-upkeep が週 1 回拾う（skill-request）。
急ぐときは Ciel のセッションに「要請を見て」と言う。状態は 未対応・対応中（Ciel #N）・対応済み（Ciel #N）・見送り（理由）。

## 2026-12-05 docs_check がコードの囲みの中のリンクを見ないようにする
- 何が欲しいか: docs-upkeep の docs_check.py が、Markdown のコードの囲み（```）の中のリンクと言及を、壊れたリンク・無いファイルへの言及として数えないようにしてほしい
- 場面: validate と precheck で docs_check.py を回したとき
- 今どう困るか: 配られた readme-showcase の references/structure.md:141 の、README の例の中の [LICENSE](LICENSE) が、LICENSE の無いリポジトリで「壊れたリンク」の誤りになり、docs_check.py が exit 1 で終わる。配られたファイルなので、このリポジトリの側では直せない
- 例: コードの囲みの中の [LICENSE](LICENSE) は数えず、囲みの外の同じリンクは今まで通り誤りにする
- 完成条件: LICENSE の無いリポジトリで docs_check.py の誤りが 0 になり、囲みの外の壊れたリンクを足すと誤りが 1 つ出る
- 状態: 対応済み（Ciel #158）

## 2026-12-15 done_check のターンの区切りに、ルーティンと通知の起動も数える
- 何が欲しいか: verify-before-done の hooks/done_check.py が、ルーティン（scheduled trigger）や Actions の通知で始まった返答も、新しいターンの始まりとして数えるようにしてほしい
- 場面: long-dev のルーティンや PR の通知で、ユーザーの発言の無いまま何日も返答が続いたとき
- 今どう困るか: done_check.py:237-246 はターンの区切りを人の発言だけで取るため、最後のユーザーの発言（2026-12-02）から後の ❓ を全部数え、❓ の無い返答にも「❓ が 5 行ある」を毎回出す。2026-12-12〜15 に同じ差し戻しが続いた
- 例: ルーティンの起動（ReadNotifications の結果に scheduled trigger がある回）と、ツールの結果ではない通知の行の後を、区切りに数える。人の発言の扱いは今のまま
- 完成条件: 通知で始まった返答に ❓ が無ければ差し戻さず、同じ返答の中に ❓ が 2 行あれば今まで通り差し戻す試験が通る
- 状態: 未対応（Ciel #187 の週でも直せていない。done_check.py の編集が、Ciel のセッションでは権限の層に止められる）

## 2026-12-21 run.sh が、標準入力の閉じた起動でエラーの文をフックの入力に混ぜる
- 何が欲しいか: .claude/hooks/run.sh を、標準入力が閉じているときもフックに空の入力を渡すように直してほしい
- 場面: precheck が follow-instructions/scripts/test_rejects.py を回したとき（SYNC 2026-12-12、#267 から）
- 今どう困るか: test_closed_stdin_does_not_stop_the_hook が sh と bash の両方で落ちる。フックの標準入力に「…/.claude/hooks/run.sh: <行>: …」というシェルのエラーの文が入り、期待の 'out::' が 'out:/home/…' になる。precheck が NG 93/95 で終わる
- 例: `sh .claude/hooks/run.sh hooks/echo.py 0 <&-` で、フックの受け取る標準入力が空になる
- 完成条件: test_rejects.py が sh と bash の両方で通る
- 状態: 対応済み（Ciel #187）

## 2026-12-22 squash マージのあとは、新しい名前のブランチに載せ直す手順を solo-pr-flow と tidy に足す
- 何が欲しいか: solo-pr-flow の「マージのあと」と tidy に、作業ブランチが決まっているセッション（Claude Code のクラウドのセッション）での載せ直しの手順を足してほしい。リモートのブランチを書き換える push（force push）が断られたら、main を取り込んで進めずに、新しい名前のブランチ（元の名前に時刻を足した名前）に載せ直して、普通の push で出す。教訓にも足してほしい（場面: squash、マージのあと、force push、作業ブランチ。次から: 断られたら、main を取り込まずに、リモートを書き換えない道で載せ直す）。作業ブランチが決まっているセッションでは、新しい名前の push も断られた（2026-12-22）。そのときの手順（マージした PR のブランチを GitHub が消す設定を入れて、消えたあとに同じ名前で載せ直す。設定が無ければ人の承認を待つ）も書いてほしい
- 場面: PR を squash でマージしたあと、同じセッションで次の作業を始めるとき
- 今どう困るか: 2026-12-06 に force push を自動の権限の判定に断られ、main を取り込んで進めた。済んだコミットが 190 本残り、precheck の commit messages（origin/main..HEAD）が古いメッセージを拾って pr_gate が PR の作成を止め（2026-12-21）、main を取り込むたびに帳簿が衝突した
- 例: このリポジトリの scripts/realign.mjs（--new-branch）と scripts/pr-flow.mjs（次の一手を 1 つ言う。step の値に new_branch と realign）。スキルの側に同じ道具を置くなら、この 2 つを元にできる
- 完成条件: squash マージのあとの手順が、force push が出来る所と断られる所の両方について書いてあり、断られた所で main を取り込む形を勧めていない
- 状態: 対応済み（Ciel #187）

## 2026-12-22 handoff-talk の push が、リポジトリの pre-push に止められたときに原因を言う
- 何が欲しいか: handoff-talk の htstore.py が、専用のブランチ（claude/handoff-talk）への push を断られたときに、断ったのがリポジトリの pre-push かどうかを見分けて、原因を 1 行で言うようにしてほしい。入れるとき（repo-bootstrap、skill-sync）に、pre-push のあるリポジトリで試しの push が通るかも見てほしい
- 場面: push の手前で確かめを回すフック（.githooks/pre-push、husky など）のあるリポジトリに、handoff-talk を入れたとき
- 今どう困るか: このリポジトリの pre-push が、専用のブランチへの push を「文書だけの push」として止めていた。毎ターン「引き継ぎ: push できない」とだけ出て、原因が分からないまま 2026-12-12 から 10 日続いた。原因は `git push --dry-run origin refs/handoff-talk/local:refs/heads/claude/handoff-talk` の出力で分かった
- 例: push の出力に pre-push の文が在れば「リポジトリの pre-push が止めた: <最初の 1 行>」と出す。このリポジトリの側は、専用のブランチだけを押すときは確かめずに通す形に直した（.githooks/pre-push）
- 完成条件: pre-push が専用のブランチへの push を止めるリポジトリで、断られた原因が 1 行で出る試験が通る
- 状態: 対応済み（Ciel #187。入れるときに、pre-push のフックがあることも知らせる）

## 2026-12-23 code-check の V02 が、正規表現の exec を child_process の exec と取り違える
- 何が欲しいか: code-check の vuln_scan.py の V02（JavaScript・TypeScript）が、正規表現のリテラルに続く `.exec(` を数えないようにしてほしい（`/…/.exec(x)` と、旗の付いた `/…/i.exec(x)`）
- 場面: 正規表現の exec を使っているファイルを、足した・別のファイルへ移したとき
- 今どう困るか: 行に `\s+` のような綴り（英字のあとの `+`）が在ると、文字列を繋いでいると読み、child_process の物かを見る前に重大にする。2026-12-23 に、足した・移した 10 行が重大になり、1 行ずつ抑止（code-check: ignore）を書いた
- 例: `const item = /^\s*-\s+(.*)$/.exec(line);` が「V02 child_process.exec に組み立てた文字列を渡している」の重大になる
- 完成条件: 正規表現のリテラルの `.exec(` が重大にならず、`exec('rm -rf ' + p)`（child_process の exec）は重大のまま、の試験が通る
- 状態: 対応済み（Ciel #187）

## 2026-12-23 actions-watch のマージの手前のフックが、失敗したマージの呼び出しを「通知のあとの push」に数える
- 何が欲しいか: actions-watch の ci_state.py（pushed_after）が、gh api のマージの呼び出しのうち、マージできていない物（結果に `"merged": true` が無い物）を、通知のあとの push に数えないようにしてほしい。あわせて、check-runs を読む道（checks_clear）が、長い出力（記録には先頭だけが残る）でも使えるようにしてほしい
- 場面: 通った通知のあとの最初のマージのコマンドが、gh の側の誤り（渡すファイルが無い、引数の書き間違い）で失敗し、後ろのパイプで終了コードが 0 になったとき
- 今どう困るか: 2026-12-23 に、PR のチェックが 2 本とも success になった通知のあと、マージのコマンドが「渡すファイルが無い」で失敗した。結果に失敗の印が付かないので、フックはその呼び出しを「通知のあとの push」に数え、そのあとのマージを全部止めた。check-runs を --jq なしで読む道は、14 本の check で出力が 49KB になり、記録には先頭の 2KB しか残らないので、読めずに止まる。通った PR をマージする道が、次の push で CI を回し直すことだけになった
- 例: `gh api -X PUT repos/<o>/<r>/pulls/<n>/merge … -F commit_message=@<無いファイル> | cut -c1-300` のあと、同じ PR のマージが「通知のあとに push している」で止まり続ける
- 完成条件: 失敗したマージの呼び出しのあとでも、通った通知が生きている試験と、check が 14 本在る PR で check-runs の道が使える試験が通る
- 状態: 対応済み（Ciel #187）
