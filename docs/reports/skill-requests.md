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
- 状態: 未対応
