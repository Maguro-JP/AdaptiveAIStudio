# GitHub の MCP サーバーを本物に繋いで測った大きさと、配るツールの絞り方

- 日付: 2027-01-02
- 語: GitHub,MCP,github-mcp-server,ツール,絞る,トークン,プロキシ

## 情報

- GitHub の MCP サーバーは 2 つ在る。公式の `github/github-mcp-server`（Go。遠くの `https://api.githubcopilot.com/mcp/` と同じ作り）と、保守の止まった `@modelcontextprotocol/server-github`（npm の 2025.4.8。この本体に同梱）。出どころ: https://github.com/github/github-mcp-server （Context7 の `/github/github-mcp-server` で 2027-01-02 に読んだ）
- 公式のサーバーの最新の版は v2.4.2（2026-12-22）。Go のモジュールのパスは `github.com/github/github-mcp-server/v2`。パスに `/v2` を付けない `@latest` は v1.14.0（2026-10-02）を返す。出どころ: https://proxy.golang.org/github.com/github/github-mcp-server/v2/@latest と、`/v2` の無い同じ口（2027-01-02 に読んだ）
- 公式の v2.4.2 を組み立てて起こすと、既定で 48 件のツールを出した（v1.14.0 は 46 件。増えたのは `get_file_blame` と `update_issue_status`）。名前・説明・引数の形を JSON にして 52,745 字。同梱のサーバーは 26 件で 15,827 字（2027-01-02 に、この本体の `McpClient` で起こして数えた）
- 同梱のサーバーは、GitHub の REST の返りを、字下げした JSON のまま返す。本物の issue 1 件で 6,473 字、open の issue 3 件の一覧で 20,623 字、open の issue の全部で 81,109 字。公式のサーバーは、要る項目だけを返す（同じ issue 1 件で 1,197 字、open の PR 3 件の一覧で 3,159 字）（2027-01-02 に、本物の公開リポジトリで測った）
- 遠くのサーバーは、トークンの形でない値には `400 Bad Request: bad request: Authorization header is badly formatted`、形だけ合った通らない値には `401 Unauthorized: unauthorized: token authentication failed` を返す（2027-01-02 に、作り物の値で見た。本物のトークンでは繋いでいない）
- 遠くのサーバーは、見出しで、ツールの組（`X-MCP-Toolsets`）・名前（`X-MCP-Tools`）・外す名前（`X-MCP-Exclude-Tools`）・読むだけ（`X-MCP-Readonly`）を受ける。手元のサーバーは `--toolsets`・`--tools`・`--read-only`。出どころ: 同じリポジトリの docs/remote-server.md と docs/server-configuration.md（Context7 で読んだ。動かしては確かめていない）
- 公式のサーバーの `list_issues` は GraphQL を使う。GraphQL を断る場所（この確かめの機械）では 403 になる。REST のツール（`issue_read`、`pull_request_read`、`list_pull_requests`、`get_file_contents`、`list_branches`）は読めた（2027-01-02 に動かした）
- Node は、既定では環境のプロキシの設定（`HTTPS_PROXY`）を読まない。22.21.0 から、`NODE_USE_ENV_PROXY=1` か `--use-env-proxy` で、`fetch` と `http`・`https` の既定のエージェントが読む。`NO_PROXY` に書いた相手は通さない。出どころ: https://nodejs.org/docs/latest-v22.x/api/http.html の Built-in Proxy Support（Context7 で 2027-01-02 に読んだ）。Node 22.24.0 で、付けると同梱のサーバーがプロキシを通ることを動かして見た。Node 24 系は v24.5.0 から（https://nodejs.org/docs/latest-v24.x/api/http.html の Built-in Proxy Support。安定度は 1.1 - Active development。Context7 で 2027-01-02 に読んだ）。本体に同梱する Node は v24.18.0（`scripts/installer.mjs` の `NODEVER`）。Windows の同梱の Node では動かしていない
- 手元のモデルを読むライブラリ（node-llama-cpp 3.22.4）は、止める合図を、次の 1 トークンが出たあとにしか見ない（入力を読んでいる途中では止まらない）。出どころ: https://github.com/withcatai/node-llama-cpp/blob/v3.22.4/docs/guide/batching.md （Context7 で読んだ）。8 秒で切った判じが、そのあと 454 秒読み続けたのを、記録で見た

## 知識

- 手元の小さいモデル（GPU の無い機械で、入力を毎秒 30 トークン台で読む）では、答えが出るまでの時間は、ほとんどが入力を読む時間で決まる。外のツールを繋ぐと増える入力は、ツールの定義（毎回）と、返り（呼ぶたび）の 2 つ
- ツールの定義は、会話の頭に在って毎回同じなので、2 回目からは読んだ分を使い回せる。ただし、別の呼び出しが同じ口を使って上書きすると、頭から読み直す
- 返りの大きさは、相手の作りで 5 倍違う（同じ issue で 6,473 字と 1,197 字）。大きい相手の返りは、字下げと、API の口の住所が半分を占める。この 2 つは、落としても読み手にとっての意味が変わらない。空の値（`assignee: null`）と、ほかの相手の住所（`image_url`）は、中身なので落とせない
- 止めても読み続ける相手（手元のモデル）に、時間の上限の短い仕事（8 秒の判じ）を投げると、答えは使われないのに、読む分の計算だけが残る。読み切れない長さだと分かっている仕事は、投げない
- 使えない場面: GPU の在る機械や、外のモデルでは、入力を読む時間は小さく、絞る効き目は小さい（選び違いが減る分は残る）。ツールの名前を変えた新しい版の相手では、既定の組が当たらなくなる（そのときは全部を配る）

## アルゴリズム

配るツールを決める（`McpClient` が、相手の一覧を受けたとき）:

1. 入力: 相手の名前、相手が出したツールの一覧、設定の `tools`（無いことがある）
2. 設定に `tools` が在れば、その名前の組を使う。無ければ、相手の名前で決まる既定の組（GitHub は開発に使う 18 の名前。相手が持つのは、そのうち 13）。既定も無ければ、全部を配る
3. 組が `*` を含めば、全部を配る
4. 一覧から、名前が組に在る物を配り、無い物を「外した物」に数える
5. 端の場合: 既定の組が 1 件も当たらなければ、全部を配る（絞った結果が空で、繋がったのに使えない、にしない）。利用者が書いた組は、当たらなくても広げず、繋がり具合で、当たらなかったと言う
6. 費用: 一覧の長さに比例。繋ぐたびに 1 回

返りを渡す（`wrapTool`。呼ぶたび）:

1. 返りが 1,000 字以上で、全体が JSON として読めれば、詰めて書き直し、名前が `url` か `_url` で終わって値が `https://api.github.com/` で始まる文字列のメンバーを落とす。読めなければ、そのまま
2. 文脈の大きさが分かっていれば、組み込みのツールと同じ取り分（履歴の取り分の 35%、上限は半分）に入る長さで切る
3. 判じ手には、渡す分だけを見せる。持ち込みの判じが時間切れになったら、その長さを覚え、10 分の間、同じ長さ以上の持ち込みは、判じ手を呼ばずに「分からない」（= 通す）にする。持ち出しは、毎回呼ぶ
4. 切ったときは、省いた字数と、絞って呼び直せることを、返りの末尾に書く

## 技術

- 場所: `src/mcp/tool-sets.ts` の `GITHUB_TOOLS`・`defaultToolsFor`・`pickTools`、`src/mcp/client.ts` の `#offer` と `withheld`
- 場所: `src/mcp/slim.ts` の `slimJson`、`src/mcp/tools.ts` の `wrapTool`（詰める・切る・判じ手に渡す分だけを見せる）
- 場所: `src/harness/inspector.ts` の `#tooLong`（時間切れになった長さの覚え）、`src/runtime/inproc.ts` の `LanePool.acquire` の `cold`（会話の続きを持つ口を、補助の呼び出しに貸さない）
- テスト: `test/mcp-tool-sets.test.ts`、`test/mcp-slim.test.ts`、`test/inspector-slow.test.ts`、`test/inproc-aux-lane.test.ts`、`test/github-connect.test.ts`
- 確かめの台本: `scripts/check-github.mjs` の `github-offers-common-tools-only`（偽の相手は、既定では配らないツールを 1 つ持っている）

## 実装

B-128（GitHub を繋いだ手元のモデルで、答えが出ない・間違う）の直しに当てた。直したあとの版で、本物の GitHub（公開のリポジトリ。読むだけの頼み）と Qwen3.5-4B を通した出力（2027-01-02。札「GitHub（手元で動かす）」）:

```
[4:09:06] 繋ぐ（github-local）: {"missing":[],"test":{"ok":true,"tools":13,"remote":false,"withheld":13}}
[4:13:38] issue-one: OK 271秒 許可=1 拒否=0 答え= GitHub の Maguro-JP/AdaptiveAIStudio の issue 393 の情報： **題:** `[バグ][重い] B-127 訊いただけの頼み（「a.txt の中身を教えて」「a.txt に何が書いてあるか教えて」）の答えにコードの塊が 1 つ在ると、本体が、その塊を、頼みに出てきたファイルに書き込もうとする` **状態:** closed（閉じ…（以下略）
[4:19:25] issue-list: NG 347秒 許可=1 拒否=0 答え= Maguro-JP/AdaptiveAIStudio の open issue を新しい順に 3 件挙げてみます。 1. **Issue #396** - SYNC: Ciel のスキルを最新にする（bb85cf7） 2. **Issue #394** - [バグ][重い] B-128 GitHub を繋いで issue を 1 件訊くと、GPU の無い機械の手元のモデ…（以下略）
[4:29:47] pr-list: OK 622秒 許可=1 拒否=0 答え= Maguro-JP/AdaptiveAIStudio の open PR は以下の 4 件です： - #396: SYNC: Ciel のスキルを最新にする（bb85cf7） - #270: Windows のモデル一覧から MLX 専用の Ollama タグを外す - #265: ブロックの形の決定事項を目次に追加する - #256: 小さな画面でも「整える」でブロック全体…（以下略）
[4:34:06] file-read: OK 259秒 許可=1 拒否=0 答え= package.json の version は `0.14.4` です。
```

issue-list の「NG」は、確かめの正解が古かったため（測る間に PR が 1 本開いた。相手の issue の一覧は、PR も返す）。札「GitHub」の道（公式のサーバー v2.4.2 を、HTTP の形で 127.0.0.1 に立てた）:

```
[5:04:13] 繋ぐ（github）: {"missing":[],"test":{"ok":true,"tools":13,"remote":true,"withheld":35}}
[5:11:47] issue-one: OK 454秒 許可=1 拒否=0 答え= Issue 393 の情報： **題:** `[バグ][重い] B-127 訊いただけの頼み（「a.txt の中身を教えて」「a.txt に何が書いてあるか教えて」）の答えにコードの塊が 1 つ在ると、本体が、その塊を、頼みに出てきたファイルに書き込もうとする` **状態:** closed（閉じられています） **詳細:** - バグの帳簿（`docs/reports/…（以下略）
[5:18:22] pr-list: NG 395秒 許可=1 拒否=0 答え= Maguro-JP/AdaptiveAIStudio の open PR は以下の 3 件です： 1. **No.256** - 「小さな画面でも「整える」でブロック全体を表示する」 2. **No.265** - 「ブロックの形の決定事項を目次に追加する」 3. **No.270** - 「Windows のモデル一覧から MLX 専用の Ollama タグを外す」
```

pr-list の「NG」も、正解が古かったため（測る間に 1 件がマージされ、open は 3 件になった。答えの 3 件は、GitHub で読み直した中身と合っている）。同じ回の、本体の記録（待つ知らせと、手ごとの入力）:

```
2027-01-02 05:04:16 [info] github に繋いでいる途中です。繋がってから始めます
2027-01-02 05:04:16 [info] 外のツールに繋がりました: github（13 件）
2027-01-02 05:09:25 [info] 最初の 1 トークンまで 308.0 秒（入力 8667 トークン・新しく読んだのは 8667 トークン）
2027-01-02 05:10:49 [info] 最初の 1 トークンまで 57.5 秒（入力 9484 トークン・新しく読んだのは 817 トークン）
2027-01-02 05:16:50 [info] 最初の 1 トークンまで 302.8 秒（入力 8665 トークン・新しく読んだのは 8665 トークン）
2027-01-02 05:18:02 [info] 最初の 1 トークンまで 48.8 秒（入力 9606 トークン・新しく読んだのは 941 トークン）
```

新しい会話の最初の頼みは、決まりとツールの定義を頭から読み直している（2 つ目の頼みでも 8,665 トークン、302.8 秒）。ここは直していない。
