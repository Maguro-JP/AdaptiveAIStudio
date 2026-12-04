# スキルの要請

Ciel に作ってほしい・直してほしいスキル。1 件 1 節で、Ciel の skill-upkeep が週 1 回拾う（skill-request）。
急ぐときは Ciel のセッションに「要請を見て」と言う。状態は 未対応・対応中（Ciel #N）・対応済み（Ciel #N）・見送り（理由）。

## 2026-12-05 docs_check がコードの囲みの中のリンクを見ないようにする
- 何が欲しいか: docs-upkeep の docs_check.py が、Markdown のコードの囲み（```）の中のリンクと言及を、壊れたリンク・無いファイルへの言及として数えないようにしてほしい
- 場面: validate と precheck で docs_check.py を回したとき
- 今どう困るか: 配られた readme-showcase の references/structure.md:141 の、README の例の中の [LICENSE](LICENSE) が、LICENSE の無いリポジトリで「壊れたリンク」の誤りになり、docs_check.py が exit 1 で終わる。配られたファイルなので、このリポジトリの側では直せない
- 例: コードの囲みの中の [LICENSE](LICENSE) は数えず、囲みの外の同じリンクは今まで通り誤りにする
- 完成条件: LICENSE の無いリポジトリで docs_check.py の誤りが 0 になり、囲みの外の壊れたリンクを足すと誤りが 1 つ出る
- 状態: 未対応
