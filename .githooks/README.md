# push の手前で止める

`pre-push` が `node scripts/check.mjs`（型チェック → テスト → 画面を押して回る）を回す。
落ちたら push できない。

入れるのは `npm install`（package.json の `prepare` が `scripts/hooks.mjs` を呼ぶ）。
`npm run check` の始めでも入れる。手で入れるなら `npm run hooks`
（中身は `git config core.hooksPath .githooks`）。

「新しく clone したときは一度だけ打つ」と書いていたが、fresh clone で誰も打たず、
フックが無いまま push が通った。`test/hooks.test.ts` は、本物の clone に入ることを見る
（この作業場の状態は見ない。CI は `npm ci` の前に `npm test` を回す）。

確かめずに通すとき・確かめを飛ばすとき・止めるときは、理由を一行言う。

- `wip/` のブランチだけ、引き継ぎと連絡のブランチ（`claude/handoff-talk`）だけを押すときは、確かめずに通す。
  どちらも main に取り込まれない
- 押すツリーが外の main と同じ（マージの後にブランチを main へ合わせ直すなど）か、押す先に今在るコミットと同じ
  （履歴だけを作り直した）なら、確かめを飛ばす（`scripts/same-as-main.mjs`）。外に新しく出るものが無いため
- 文書だけの push と、CI を飛ばす合図の付いた先頭でコードを押す push は止める（`scripts/docs-only-push.mjs`）

手順の全体は [PR を出してマージするまで](../docs/PR-FLOW.md)。

## commit の手前

`pre-commit` は、言葉の試験（`test/wording.test.ts`）と記録の目次の試験（`test/decisions.test.ts`）だけを回す（1 秒ほど）。
落ちたまま commit したことが二度あり、push の手前（12 分）まで気づかなかったため。重い試験は `pre-push` に任せる。
