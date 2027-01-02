# GitHub に繋ぐ

アプリのウィンドウから GitHub に繋ぐと、会話の中で、リポジトリの一覧を見る・issue や PR を読む・PR を作る、を頼めます。
繋ぎ方は MCP です（`src/mcp/`）。GitHub の側へ出るたびに、確かめの帯（許可・拒否）が出ます。

## 使い方

1. GitHub でトークン（personal access token）を作ります（下の「トークンの作り方」）。
2. アプリのウィンドウで ⚙（設定）を押し、「外の道具」を開きます。
3. 「GitHub」の札の欄にトークンを貼り、「繋ぐ」を押します。
4. 押した答えを読みます。「GitHub につながりました（ツール n 件）」と出れば、次の頼みから使えます。
   続けて「AI に渡すツールは、よく使う n 件に絞っています（ほか m 件）」と出ます（下の「AI に渡すツール」）。
   つながらなかったときは、理由と次の手が同じ所に出ます（下の「うまくいかないとき」）。
5. 設定を閉じ、会話で頼みます。例: 「GitHub の私のリポジトリを一覧して」「owner/repo の issue 7 の中身は？」
   「fix/greeting から main へ PR を作って」。GitHub へ出る前に帯が出るので、中身を見て「許可」か「拒否」を押します。

アプリを立ち上げた直後や、繋いだ直後に GitHub のことを頼むと、会話に「github に繋いでいる途中です。繋がってから始めます」と出て、
繋がるのを待ってから始まります。GitHub を指していない頼みは、待ちません。

やめるときは、同じ札の「外す」を押します。外すと、その場で GitHub のツールが配られなくなります。
トークンは保存先に残ります（繋ぎ直すときに打ち直さなくて済むように）。消すときは、札の下に出ている保存先の `.env` から
`GITHUB_TOKEN=` の行を消し、GitHub の側でもそのトークンを取り消してください。

## トークンの作り方

作る頁は、札の「作る頁を開く（github.com）」で開けます（GitHub の Settings → Developer settings → Personal access tokens）。
権限の名前は、GitHub の画面の綴りのまま書きます。

| 種類 | 要る権限 |
|---|---|
| Fine-grained tokens | 使うリポジトリを選び、Repository permissions の Contents・Issues・Pull requests を Read and write、Metadata を Read-only。読むだけなら、どれも Read-only |
| Tokens (classic) | scope の repo。組織のチームも見るなら read:org |

期限を付けて作り、切れたら同じ欄で入れ直します。値はパスワードと同じに扱ってください。

## できること・できないこと

| したいこと | いまの形 |
|---|---|
| リポジトリの一覧・検索、issue と PR を読む | 会話で頼む。GitHub へ出るたびに帯が出る |
| issue を作る・コメントする、PR を作る | 会話で頼む。帯に出る中身（題・ブランチの名前）を見て許可する |
| 手元のブランチを切る・コミットする | 会話で頼むと、本体が作業場で `git` を動かす（帯が出る） |
| 手元のコミットを push する | 本体は `git push` を動かさない（取り返しのつかない操作として、規則が止める）。自分の手で push する |
| GitHub の側にブランチを作り、ファイルを載せる | GitHub のツール（ブランチを作る・ファイルを push する）で出来る。手元の `git` の履歴とは別に、GitHub の側へ直に書く |

モデルが GitHub のツールを自分で選んで正しく呼べるかは、使っているモデルによります。
小さいモデルでは、リポジトリの名前や番号を頼みの文に書くほうが通ります。手元のモデルで測った時間は、下の「手元のモデルで使うとき」に在ります。

## AI に渡すツール

GitHub の相手は、ツールを数十件持っています。全部を AI に渡すと、名前と説明だけで文脈を大きく使い、手元の小さいモデルは、
答え始めるまでが長くなります。そこで、開発でよく使う組だけを渡します（`src/mcp/tool-sets.ts`）。

| 用 | 渡すツール（相手が持っている名前のもの） |
|---|---|
| 読む | `get_me`、`issue_read`・`get_issue`、`list_issues`、`pull_request_read`・`get_pull_request`・`get_pull_request_files`・`get_pull_request_status`、`list_pull_requests`、`get_file_contents`、`list_branches`、`search_repositories` |
| 書く（帯が出る） | `issue_write`・`create_issue`、`add_issue_comment`、`create_branch`、`create_pull_request`、`push_files` |

ほかのツール（マージ、ファイルの削除、リポジトリの作成、コードや issue の検索、レビューなど）は、既定では渡しません。
使うときは、設定のファイル（札の下に出ている保存先）の `mcp.servers` の、その札の項目に `tools` を足します。
足したあと、「繋ぎ直す」を押すか、アプリを立ち上げ直すと効きます。

```json
"github": {
  "url": "https://api.githubcopilot.com/mcp/",
  "headersFrom": { "Authorization": "GITHUB_TOKEN" },
  "enabled": true,
  "tools": ["*"]
}
```

`["*"]` は全部です。名前を並べれば、その名前だけを渡します（例: `["issue_read", "list_issues", "merge_pull_request"]`）。
渡していない数は、押した答えと、同じ頁の「いま繋がっているもの」に出ます。

GitHub から返ってきた JSON は、字下げと、GitHub の API の口の住所（`comments_url` など）を落としてから AI に渡します。
中身（題・本文・状態・人が開く頁の住所・空の値）は変えません。長い返り（issue の一覧など）は、文脈に入る長さで切り、
件数を絞って呼び直せることを AI に伝えます。

GitHub のツールには、付けなくてよい引数（絞り込みの `head`・`since`・`labels` など）が多く在ります。手元のモデルは、ツールの引数を
全部書く作りなので、付けなくてよい引数にも値を作って入れ、その値で GitHub に断られたり、0 件が返ったりしていました。
本体は、付けなくてよい引数を「値か null」の形で AI に見せ、AI が null・空の文字列・空の並びを書いた引数は、GitHub に渡しません
（`src/mcp/optional-args.ts`）。そのため、空の値を渡して中身を消す使い方（本文を空にする、ラベルを全部外す）は、会話からはできません。

GitHub へ出る前の帯には、引数のうち短い値（どのリポジトリの・何番の）を先に、長い値（一覧・本文）を後ろに並べて出します。
長い引数は、帯では途中で切れます。

## 手元のモデルで使うとき

手元のモデル（GPU の無い機械）では、答えが出るまでの時間のほとんどが、ツールの定義と GitHub の返りを読む時間です。
本物の GitHub で測りました（測った日: 2027-01-02。モデルは Qwen3.5-4B の Q4_K_M、4 コアの機械、相手は公開のリポジトリ、読むだけの頼み）。

| 頼み | 札「GitHub（手元で動かす）」 | 札「GitHub」（繋ぎ先を、手元に立てた公式のサーバーにした形） |
|---|---|---|
| issue を 1 件読む | 271 秒 | 454 秒 |
| open の issue を新しい順に 3 件挙げる | 347 秒（3 件のうち 1 件は PR でした。下の箇条書き） | 確かめていない（公式のサーバーの issue の一覧は GraphQL を使い、測った機械は GraphQL を断る） |
| open の PR を全部挙げる | 622 秒（4 件） | 395 秒（3 件。測る間に 1 件がマージされた） |
| ファイルを 1 つ読んで、値を答える | 259 秒 | 397 秒 |

issue の一覧のほかは、時間を書いた頼みの答えが、GitHub で読み直した中身と合っていました。最初の入力は、札「GitHub（手元で動かす）」で約 5,700 トークン、公式のサーバーで
約 8,700 トークンです（ツールの定義が、公式のサーバーのほうが長い）。GPU の在る機械と、外のモデルでは測っていません。

- リポジトリの名前（owner/repo）と番号を、頼みの文に書きます
- 一覧は、件数を書くと速くなります（「新しい順に 3 件」）。書かないと、相手が返した全部を読みます
- 札「GitHub（手元で動かす）」の issue の一覧には、PR も混ざります（GitHub の issue の一覧の API が、PR も返すため）
- 測った回は、頼みごとに新しい会話にしています。新しい会話では、決まりとツールの定義を頭から読み直し、それが時間の半分以上を占めます
  （公式のサーバーで issue を 1 件読んだ回は、454 秒のうち 308 秒）。同じ会話で続けて訊いたときの時間は、測っていません

## 守り

- トークンは、保存先の `.env` にだけ書きます（本人しか読めない権限）。設定のファイルには名前（`GITHUB_TOKEN`）だけを書きます
- 画面・会話・記録・ログには、トークンの値を出しません。相手が返事の中にトークンを書いて返しても、伏せてから渡します
- GitHub へ出るもの（ツールの引数）は検問所を通り、鍵や資格情報が混ざっていれば止めます。返ってきたものも検問所を通します
- GitHub へ出るたびに、確かめの帯が出ます。「拒否」を押すと、GitHub には何も届きません
- 外へ出る役職（情報担当）は、書く権限と実行の権限を持ちません（[役職](ROLES.md)）。役職を選ばない普段の頼みは、一人の作業者が全部の権限で行うので、
  GitHub から返ってきたものは、検問所を通し、外から来たものとして囲んでから渡します

データの保存先と重さは [データの守り](DATA-PROTECTION.md) に書いてあります。

## うまくいかないとき

| 出る文 | すること |
|---|---|
| 「GitHub は、まだ使えません。…トークン…を上の欄に入れて、もう一度「繋ぐ」」 | トークンが入っていません。作って、欄に貼って、もう一度押す |
| 「つながりませんでした: 400 … Authorization header is badly formatted」 | 入れた値が、トークンの形ではありません（貼り付けで欠けた・別の値を入れた）。作り直して入れ、「繋ぎ直す」 |
| 「つながりませんでした: 401 …」 | トークンが違うか、期限が切れています。作り直して入れ、「繋ぎ直す」 |
| 「つながりませんでした: 403 …」 | トークンは届いたが断られた。権限と、組織が personal access token を許しているかを確かめる |
| 「つながりませんでした: 繋がりません: …」 | この機械から繋ぎ先へ出られません。ネットワーク（オフライン・プロキシ・ファイアウォール）を確かめる |
| 繋がったのに、PR を作る所で 403 や Not Found | トークンの権限が足りないか、そのリポジトリを選んでいません。トークンを作り直す |
| 「つないでいる途中です（つながったら、ここに出ます）」 | 繋ぐ相手の返事を待っています。開いたままにすると、つながったか・つながらなかったかに変わります（長くて 20 秒ほど） |
| issue の一覧に PR が混ざる | 札「GitHub（手元で動かす）」の相手は、GitHub の issue の一覧の API の返りをそのまま返し、その API は PR も返します。頼みに「PR を除いて」と書くか、札「GitHub」を使う |
| プロキシの内側で、つながらない | 本体は、プロキシの環境変数（`HTTPS_PROXY`）を読みません。Node は、環境変数 `NODE_USE_ENV_PROXY=1` を付けて起こすと読みます（同梱の Node は v24 系で、この設定は開発中の扱い）。Linux の Node 22 で、付けると同梱のサーバーがプロキシを通るのを見ました。Windows の入れた形では、動かしていません |
| 問いを送っても GitHub を見に行かない | 札が「繋いであります」になっているかを見る。繋いであれば、issue・PR・リポジトリを訊く文にはツールが配られます |

いまの繋がり具合は、同じ頁の「いま繋がっているもの」に出ます。

## 手元で動かす道

札「GitHub（手元で動かす）」は、同梱してある MCP サーバー（`@modelcontextprotocol/server-github`）を、同梱の Node で起こします。
npm は要りません。ただし、このサーバーは作り手の側で保守が止まっています（下の「繋ぐ相手のいま」）。
起こせたかどうかは押した答えに出ますが、トークンが通るかは最初に使うときまで分かりません（このサーバーは、起きるときにトークンを確かめないため）。
遠くの相手に出られない事情が無ければ、上の「GitHub」の札を使ってください。

## 繋ぐ相手のいま

外の事実は、確かめた日と出どころを添えます（確かめた日: 2027-01-02。トークンの種類と権限の行は 2026-11-30）。

| 相手 | 確かめたこと | 出どころ |
|---|---|---|
| 遠くの MCP サーバー（札「GitHub」） | 住所は `https://api.githubcopilot.com/mcp/`。トークンは `Authorization: Bearer` で渡せる。読むだけにする口（`/readonly`、`X-MCP-Readonly`）と、ツールの組を絞る口（`X-MCP-Toolsets`）が在る。トークンの形でない値には 400、形だけ合った通らない値には 401 を返す（作り物の値で見た） | https://github.com/github/github-mcp-server と、その docs/remote-server.md |
| `github/github-mcp-server`（GitHub が出している手元のサーバー。この本体には入れていない） | MIT。保守されている（最新の版 v2.4.2、2026-12-22）。`http` の形で起こすと、遠くの相手と同じ形（HTTP）で、自分の機械に立てられる。既定で 48 件のツールを出し、issue の一覧（`list_issues`）は GraphQL を使う。Windows・macOS・Linux の実行ファイルを Releases で配っている。トークンは `GITHUB_PERSONAL_ACCESS_TOKEN`。`GITHUB_HOST` で API の向き先を変えられる（loopback の http も受ける） | https://github.com/github/github-mcp-server 、 https://api.github.com/repos/github/github-mcp-server/releases/latest 、 https://proxy.golang.org/github.com/github/github-mcp-server/v2/@latest |
| `@modelcontextprotocol/server-github`（札「GitHub（手元で動かす）」。同梱） | MIT。npm の最新の版は 2025.4.8（2025-04-08）で、deprecated（"Archived and unmaintained; no security guarantees"）。元のリポジトリは 2025-05-29 に archive された。API の向き先は `https://api.github.com` に決め打ちで、変える口が無い（同梱の `dist/` を読んで確かめた） | https://registry.npmjs.org/@modelcontextprotocol/server-github 、 https://github.com/modelcontextprotocol/servers-archived |
| トークンの種類と権限 | GitHub は Fine-grained tokens を勧めている。PR は Pull requests、issue は Issues、ファイルとブランチは Contents の権限で読み書きする | https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens 、 https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens |

確かめていないこと: 遠くの MCP サーバー（`https://api.githubcopilot.com/mcp/`）に、本物のトークンで繋ぐこと（公式のサーバーを手元に立てた形で、
13 件が配られ、読むツールが動くのは見た）。Fine-grained tokens が遠くの MCP サーバーで通ること。
書くツール（issue を作る・PR を作る）を、本物の GitHub に向けて呼ぶこと。

## 確かめの形

入れた形で動くかは、`scripts/check-github.mjs` で見ます（項目は `checks/github.ids`。足すだけで、消さない・飛ばさない）。
CI では、入力 `github` で、setup.exe を Windows に入れて回します。

```
node scripts/check-github.mjs --start "<起こす命令>" --port <口> [--work <dir>] [--shots <dir>]
```

本物の GitHub とトークンは使いません。相手は、この確かめが手元（127.0.0.1）に立てる 2 つの偽物です。

- 偽の GitHub（`scripts/fake-github.mjs`）。遠くの MCP サーバーの見立てで、トークンの関所・ツールの一覧・ツールの呼び出しを受け、届いたものを記録します。
  意地悪な相手にしてあります（断る本文と issue の本文に、受け取ったトークンを書いて返す）
- 偽のモデル。頼みの文に決まった語があれば、決まった GitHub のツールを呼び、返りをそのまま答えにします

偽物を MCP の層に立てた理由: 入れた形の本筋は遠くの MCP サーバーで、こちらから変えられるのはその住所だけです（GitHub の REST は、サーバーの向こう側に在る）。
同梱の手元のサーバーは API の向き先を決め打ちしていて、偽の REST へ向ける口がありません。
そのため、見ているのは「頼みが本体を通って相手に正しい形で届き、返りが会話に出て、トークンがどこにも出ない」までです。
MCP サーバーが GitHub の REST を正しく呼ぶことは、ここでは見ていません。モデルが自分でツールを選べるかも、見ていません。

本体は、確かめのときだけ、繋ぎ先を環境変数 `AAS_GITHUB_MCP_URL` で替えます。受けるのは https か、自分の機械（loopback）の http だけです。

確かめは、設定を作業用のファイル（`AAS_CONFIG`）、記録を作業用のフォルダ（`AAS_STATE_DIR`）に向けます。
トークンの保存先（`.env`）は、始める前に写しを取って、終わったら戻します。そこに `GITHUB_TOKEN` が入っている機械では、上書きせずに止まります。

### 本物の GitHub で通す

本物の GitHub と本物のモデルで、頼みから答えまでを通す確かめは、`scripts/check-github-real.mjs` で、手で回します（トークンが要るので、CI には入れていません）。

```
node scripts/check-github-real.mjs --repo <owner>/<name> --model-file <gguf> [--card github-local|github] [--asks <json>]
```

- 許可するのは、読むだけのツールを、`--repo` で決めたリポジトリに向けた呼び出しだけです。検索のツールと書くツールは、拒否します（本物への書き込みは、確かめでも行いません）。決まりは `test/check-github-real.test.ts` が見ています
- トークンは、環境変数 `GITHUB_TOKEN` から、起こした本体が受け取ります。この確かめは、読みも出しもしません
- 答えが合っているかは、`--asks` のファイルに `expect`（正規表現の並び）を書いた頼みだけ照らします。本物の状態は変わるので、結果を読む前に、同じ物を GitHub で読み直して照らします
- 設定・記録・作業場は、`--work` の場所（無ければ一時の場所）に作ります。利用者の設定と、保存してあるトークンには触りません
- 上の「手元のモデルで使うとき」の表は、2027-01-02 に、この確かめ（リポジトリに入れる前の、同じ作りの台本）で通した結果です
