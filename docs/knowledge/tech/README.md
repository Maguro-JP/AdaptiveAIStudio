# 調べ物から作った知識と技術

調べ物を 情報 → 知識 → アルゴリズム → 技術 → 実装 の段で残した一覧。`knowledge.py --index` が書き直す。手で直さない。
調べる前に `knowledge.py --find <語>` でここを探す。

| 題 | 段 | 技術の場所 | 日付 |
|---|---|---|---|
| [GitHub の MCP サーバーを本物に繋いで測った大きさと、配るツールの絞り方](2027-01-02-github-mcp.md) | 実装 | `src/mcp/tool-sets.ts` | 2027-01-02 |
| [手元のモデルに読ませる会話は、GGUF に入っている公式の型の出力と、1 文字ずつ並べて確かめる](2027-01-02-qwen-official-turns.md) | 実装 | `src/runtime/tool-turns.ts` | 2027-01-02 |
| [手元のモデルの文法は、ツールの引数を全部必須にする（付けなくてよい引数は、値か null で見せる）](2027-01-02-tool-args-all-required.md) | 実装 | `src/mcp/optional-args.ts` | 2027-01-02 |
| [正規表現が長い入力で固まる形（長さの 2 乗の時間）と、見つけ方・直し方](2026-12-28-regex-quadratic-time.md) | 実装 | `src/core/arithmetic.ts` | 2026-12-28 |
| [中で読むモデルの答えが回によって変わるわけ（温度と種）](2026-12-28-sampling-temperature-seed.md) | 知識 |  | 2026-12-28 |
| [git apply がパッチから書き換える道を決める読み方](2026-12-26-git-apply.md) | 実装 | `src/harness/git-apply.ts` | 2026-12-26 |
| [node の試験の既定の出し方（reporter）は、版で変わる](2026-12-26-node-reporter.md) | 実装 | `scripts/run-tests.mjs` | 2026-12-26 |
| [npm が dependencies の scripts を走らせる条件と、npm explore](2026-12-26-npm-dependencies-scripts-npm-explore.md) | 実装 | `src/harness/package-calls.ts` | 2026-12-26 |
| [ps の出力は、ロケールと COLUMNS で変わる（引数の中の全角と、行の幅）](2026-12-26-ps-columns.md) | 実装 | `src/runtime/cleanup.ts` | 2026-12-26 |
| [GitHub Actions が CI を飛ばす合図と、PR で見るコミット](2026-12-22-github-actions-ci-pr.md) | 実装 | `scripts/docs-only-push.mjs` | 2026-12-22 |
