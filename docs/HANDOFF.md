# 引き継ぎ

次に入る人（または次のセッション）が、ここから続けるための入口。
今の状態はここに写さない。写すと古くなるので、どこを読めば分かるかと、変わりにくいことだけを書く。

## いまの状態を知る所

| 知りたいこと | 読む所 |
|---|---|
| 版 | `package.json` の `version`。リポジトリでは `npm run doctor` が、結果の最初に出す。入れた物では、画面の「設定 → 情報」の「版」 |
| 配る形 | `setup.exe` だけ。入れて、アプリのウィンドウで開く。portable と Zip 版は配らない。組むのは `.github/workflows/release.yml` |
| いま作っている物と、その完成条件 | [成果物](reports/deliverables.md) |
| 直していないバグ | [バグの帳簿](reports/bugs.md) |
| 利用者が決めるもの | [判断待ち](reports/pending.md) |
| 直近でやったこと | `git log`、`docs/reports/daily/` と `docs/reports/weekly/` の新しいもの |
| ほかのセッションからの引き継ぎと連絡 | ブランチ `claude/handoff-talk`。読み方は [AGENTS.md](../AGENTS.md) |
| 作業ブランチの次の一手 | `npm run pr-flow`（[PR を出してマージするまで](PR-FLOW.md)） |

## 先に読むもの

1. [CLAUDE.md](../CLAUDE.md): このリポジトリの決まりと前提。前提を変えられるのは利用者だけ
2. [DECISIONS.md](DECISIONS.md): 決めたことと理由。日付順なので、末尾から遡るのが速い
3. [ARCHITECTURE.md](ARCHITECTURE.md)、[UI.md](UI.md)、[NETWORK-MODEL.md](NETWORK-MODEL.md): 作りの地図と、根幹のネットワークモデル
4. `.claude/skills/`: `/auto-dev` など、ここで使う手順

守らせているものは、文章ではなく実行の手前に置いてある。`.githooks/pre-push` が `scripts/check.mjs` を回す
（入れ方と、確かめずに通す形は [.githooks/README.md](../.githooks/README.md)）。
回っている間は、モデルを読むものを別に走らせない（重なると、モデルのプロセスが途中で終わって落ちる。実際に落とした）。

## 手元で確かめられることと、確かめられないこと

Linux のセッションで開発するときの範囲。

| 手元で確かめられる | 手元では確かめられない |
|---|---|
| 型とテスト | Windows での動き。CI の Windows のランナーで見る |
| 画面を押して回る（`playwright-core` と Chromium が在るとき。無ければ飛ばして、そう言う） | 人の PC に `setup.exe` を入れて使うこと。CI は、ランナーに黙って入れて画面を押す所まで |
| 乱数の重みの模型（`scripts/tiny-gguf.mjs`）で、送って返る道 | GPU の付いた機械で、GPU の道が選ばれること |
| `npm run bundle` で組んだ中身 | 本物のスマホから繋ぐこと |

`npm run real-model` の「本物」は、node-llama-cpp の本物の読み込みの道という意味。重みは乱数で、答えの中身は見ない。
本物の重みで答えの中身まで見るのは、`scripts/real-answer.mjs`、`scripts/check-user.mjs`、`scripts/check-work.mjs`
（[働くかの確かめ](USAGE-WORK-CHECK.md)）。CI では `.github/workflows/ci.yml` を手で起こし、`real`・`user`・`work` などの入力を選ぶ。
手元で組んだ物には、node-llama-cpp を入れておかないと、中でモデルを読む部分が入らない（配る物には `release.yml` が入れる）。

`npm run check` の終わりが「確かめていないこと」の一覧を出す（`scripts/not-checked.mjs`）。
そこに並んでいるものは、その回では一つも確かめていない。報告に写すときは要約しない。
一行目の版は、確かめを始めた時点のもの。汚れたワークツリーで回したなら、そうも書く。

## 私が外したところ

同じ轍を踏まないために、自分がやったことだけで書く。

- 本物の重みを一度も読まないうちから、乱数の重みで「通った」と報告していた。
  配った先で毎回そこで壊れ、そのたびに利用者が記録を送る側に回った。
  → 本物の重みで、答えの中身まで見る（`scripts/real-answer.mjs`、`scripts/check-work.mjs`）。
- 「テストが緑」を「使える」として報告した。
  → 報告に「確かめていないこと」を同じ長さで並べる（`scripts/not-checked.mjs` の出力を
  そのまま写す）。一度貼ったら、中身が変わるまで貼り直さない。
- 同じ穴に二度落ちた。行末（CRLF）で Windows だけ落ちる試験を、一度目は読む側で
  そろえて直し、二度目も読む側で `\n` を直に書いた。
  → 原因の側（`.gitattributes`）で消し、git に聞いて確かめる試験を置いた。
- 片方にだけ足した。パネルの種類を画面側（`TITLES`）にだけ足し、配置を受け取る側
  （`PANEL_KINDS`）に足さなかった。試験は通り、画面を開いたら中身の無いカードが出た。
  → 二箇所に分かれているものは、一致することを試験で留める（`test/panel-kinds.test.ts`）。
- 確かめずに書いた注釈が、前提として残った。「戻せる形（`setRangeText`）」と
  コードに書き、一つずつの置換をそれで書いた。Chromium で押してみると戻らない
  （丸ごと代入も同じ。人が打ったのと同じ扱いで入る `execCommand('insertText')` だけが
  戻し履歴に乗る）。直したつもりの所が、直っていないまま「直した」と書いてあった。
  → ブラウザの中で決まることは、ブラウザで押して測ってから書く。測った結果は
  `scripts/sweep.mjs` に置いて、次に崩れたら落ちるようにする。
- 走らせる機械で結果が変わる確かめを、また作った。乱数の模型は終わりの合図を出さず、
  遅い機械では吐き切るまで何分もかかる。308 秒で通った次の回は 600 秒でも終わらなかった。
  → 出す量の側を決める（`maxTokens` 32）。待つ上限を伸ばさない。

## ほかの一覧に載っていない残り

- 外のツール（MCP）には、読んでから書く規則と、同じものを書き続けるのを止める規則が効かない
  （`src/harness/builtin-rules.ts` が `isWriteTool` で見ている）。どちらも書く中身が先に要るが、外のツールでは分からない。
  守っているファイルの規則は、外のツールにも効く（`mayWriteFiles`）
- 点検の子プロセスを後ろに下げる `setPriority`（`src/ui/tasks.ts`）が、Windows で本当に効くかは確かめていない

## 手順の要点

```
npm test              # テストだけ（型は見ない）
npm run typecheck     # 型
npm run check         # 型 + テスト + 画面 + モデルの道 + 「確かめていないこと」の一覧
npm run check:bundle  # 配る形に組んで、その中でもう一度
npm run bundle        # 手元で bundle を作る（今の Node ごと）
npm run shot          # README の画面の例を撮り直す（画面を変えたら）
npm run pr-flow       # 作業ブランチの次の一手を 1 つ言う
```

- CI は、PR・手で起こしたとき・週に一度に回る。Windows のテストは、draft でない PR でも回る。
  `bundle`（Windows で、配る形に組んで動かす）は PR では回らない。要るときは手で起こす
- 版は `package.json` で上げる。`setup.exe` は、`v*` のタグか `release/v*` のブランチを押したときと、毎月の回に組まれて Releases に出る。
  Release とタグは、頼まれたときだけ出す（致命的なバグの修正版を除く）
- PR は squash で main へ入れる。マージのあとは、作業ブランチを main に合わせてから次を始める（[PR-FLOW.md](PR-FLOW.md)）
