# GitHub に繋ぐ

アプリのウィンドウから GitHub に繋ぐと、会話の中で、リポジトリの一覧を見る・issue や PR を読む・PR を作る、を頼めます。
繋ぎ方は MCP です（`src/mcp/`）。GitHub の側へ出るたびに、確かめの帯（許可・拒否）が出ます。

## 使い方

1. GitHub でトークン（personal access token）を作ります（下の「トークンの作り方」）。
2. アプリのウィンドウで ⚙（設定）を押し、「外の道具」を開きます。
3. 「GitHub」の札の欄にトークンを貼り、「繋ぐ」を押します。
4. 押した答えを読みます。「GitHub につながりました（ツール n 件）」と出れば、次の頼みから使えます。
   つながらなかったときは、理由と次の手が同じ所に出ます（下の「うまくいかないとき」）。
5. 設定を閉じ、会話で頼みます。例: 「GitHub の私のリポジトリを一覧して」「owner/repo の issue 7 の中身は？」
   「fix/greeting から main へ PR を作って」。GitHub へ出る前に帯が出るので、中身を見て「許可」か「拒否」を押します。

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
小さいモデルでは、リポジトリの名前や番号を頼みの文に書くほうが通ります。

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
| 「つながりませんでした: 401 …」 | トークンが違うか、期限が切れています。作り直して入れ、「繋ぎ直す」 |
| 「つながりませんでした: 403 …」 | トークンは届いたが断られた。権限と、組織が personal access token を許しているかを確かめる |
| 「つながりませんでした: 繋がりません: …」 | この機械から繋ぎ先へ出られません。ネットワーク（オフライン・プロキシ・ファイアウォール）を確かめる |
| 繋がったのに、PR を作る所で 403 や Not Found | トークンの権限が足りないか、そのリポジトリを選んでいません。トークンを作り直す |
| 問いを送っても GitHub を見に行かない | 札が「繋いであります」になっているかを見る。繋いであれば、issue・PR・リポジトリを訊く文にはツールが配られます |

いまの繋がり具合は、同じ頁の「いま繋がっているもの」に出ます。

## 手元で動かす道

札「GitHub（手元で動かす）」は、同梱してある MCP サーバー（`@modelcontextprotocol/server-github`）を、同梱の Node で起こします。
npm は要りません。ただし、このサーバーは作り手の側で保守が止まっています（下の「繋ぐ相手のいま」）。
起こせたかどうかは押した答えに出ますが、トークンが通るかは最初に使うときまで分かりません（このサーバーは、起きるときにトークンを確かめないため）。
遠くの相手に出られない事情が無ければ、上の「GitHub」の札を使ってください。

## 繋ぐ相手のいま

外の事実は、確かめた日と出どころを添えます（確かめた日: 2026-11-30）。

| 相手 | 確かめたこと | 出どころ |
|---|---|---|
| 遠くの MCP サーバー（札「GitHub」） | 住所は `https://api.githubcopilot.com/mcp/`。トークンは `Authorization: Bearer` で渡せる。読むだけにする口（`/readonly`、`X-MCP-Readonly`）と、ツールの組を絞る口（`X-MCP-Toolsets`）が在る | https://github.com/github/github-mcp-server と、その docs/remote-server.md |
| `github/github-mcp-server`（GitHub が出している手元のサーバー。この本体には入れていない） | MIT。保守されている（最新の版 v2.3.0、2026-11-24）。Windows・macOS・Linux の実行ファイルを Releases で配っている。トークンは `GITHUB_PERSONAL_ACCESS_TOKEN`。`GITHUB_HOST` で API の向き先を変えられる（loopback の http も受ける） | https://github.com/github/github-mcp-server 、 https://api.github.com/repos/github/github-mcp-server/releases/latest |
| `@modelcontextprotocol/server-github`（札「GitHub（手元で動かす）」。同梱） | MIT。npm の最新の版は 2025.4.8（2025-04-08）で、deprecated（"Archived and unmaintained; no security guarantees"）。元のリポジトリは 2025-05-29 に archive された。API の向き先は `https://api.github.com` に決め打ちで、変える口が無い（同梱の `dist/` を読んで確かめた） | https://registry.npmjs.org/@modelcontextprotocol/server-github 、 https://github.com/modelcontextprotocol/servers-archived |
| トークンの種類と権限 | GitHub は Fine-grained tokens を勧めている。PR は Pull requests、issue は Issues、ファイルとブランチは Contents の権限で読み書きする | https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens 、 https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens |

確かめていないこと: 遠くの MCP サーバーが出すツールの名前と数（本物のトークンで繋いでいないため）。Fine-grained tokens が遠くの MCP サーバーで通ること。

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
