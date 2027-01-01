# AdaptiveAIStudio

LLMを動かす場所ではなく、AIが動く場所。

AIサービスの利用制限・障害・提供終了に開発が左右されない、
個人向けの長期運用可能なAI開発基盤。

依頼を待つだけでなく、待機中に自分で調べて提案する。
実行するかは必ず利用者が決める。

![AdaptiveAIStudio の画面。左にファイルの一覧、中央のエディタで hello.ts を開き、右のチャットで AI が read_file を呼んで答えている。](docs/images/main-screen.png)

画面の例（見本のプロジェクトを開いたところ）。左で選び、中央で直し、右で頼む。
AI が読んだファイル・書いたファイルは、その場でカードとして表示されます。

![ブロックでつくる画面。左にブロックの一覧、真ん中で FizzBuzz を組んだブロックが線でつながり、右に同じ中身の JavaScript、下に結果が出ている。](docs/images/blocks-editor.png)

コードを書かずに、ブロックをつないでプログラムを組むこともできます（左上の ▦。[ブロックでつくる](docs/BLOCKS.md)）。
同じ Wi-Fi のスマホからも頼めます（設定 → スマホ。[スマホから使う](docs/PHONE.md)）。
GitHub に繋ぐと、会話から issue や PR を読み、PR を作れます（設定 → 外の道具。[GitHub に繋ぐ](docs/GITHUB.md)）。
行き詰まったら、パネル「アイデア」が、今の作業の語と外の世界の仕組みを掛け合わせた札を出します（⊞ 表示 → アイデア。[アイデア](docs/IDEAS.md)）。

## はじめに（ここから）

Node.js 22.6 以降だけ用意すれば、`npm install` は要りません。
実行時の依存はゼロで、ビルドもありません。
（開発者向けの型チェックと全部のテストだけは TypeScript が要るので、そのときは `npm ci`。下の「テスト」）

### 1. 取ってくる

```
git clone https://github.com/Maguro-JP/AdaptiveAIStudio.git
cd AdaptiveAIStudio
```

### 2. いま何が足りないかを見る

```
npm run doctor
```

```
  ok   Node.js         v22.22.2
  ok   設定            既定値 (aas.config.json なし。書くなら <保存先>\aas.config.json)
  ok   この機械        NVIDIA GeForce RTX 4060 8GB / RAM 32GB
 未了  モデル          <保存先>\models に GGUF がありません
       → この置き場に .gguf を1つ入れるだけで動きます。
```

設定が無いときは この中で読む（inproc） が既定。実行ファイルは増えない。
GGUF を1つ置き場に入れ、画面の 設定 → モデル で選べば動く。
Ollama や llama.cpp（llama-server）に切り替えたいときだけ、設定を書く。

足りないものには、次に打つ一手が必ず付きます。 駄目出しで終わらせません。

### 3. 開く

`start.cmd`（Windows）/ `start.sh`（mac・Linux）をダブルクリックします。
やることを番号で選べます。

```
  AdaptiveAIStudio
  ----------------------------------------
   1  画面をひらく          （ふだんはこれだけ）
   2  新しくする
   3  困ったとき（この環境を見てもらう）
   4  動くか確かめる
   5  本当に答えるか確かめる
   0  やめる
```

4 は、開く前に一度だけ通すものです。立ち上がるか・使えるかを言えるか・
設定が返るか・会話が作れるか・送ったときの断り方まで見て、ok と NG を並べます。
モデルを置いていなくても通ります（無いなら「無い」と言えることを見ます）。

5 は、モデルに本当に答えさせます。置いてあるモデルを読み、`1+1=` を送って、
返ってきた答え・モデル名・読み込みにかかった秒・tok/s を出します。
この機械で動くかどうかは、ここでしか分かりません（こちらで確かめられるのは
linux と、乱数の重みの小さな模型までです）。うまくいかないときも、まずこれを
実行して、出たものをそのまま貼ってください。

このコンソールは起動の入口で、操作の場所ではありません。
点検・モデル・片づけ・設定は、画面の `⚙ 設定`（Ctrl+,）の中にあります。
コンソールに並べると、起動したあとにコンソールが使えなくなり、見たいものが見られなくなります。

このコンソールは失敗しても自動では閉じません。一瞬で閉じて何も分からない、が一番困るためです。
`start.cmd doctor` のように、端末から直接呼ぶこともできます。

`2`（新しくする）は、新しくなっているかを確かめ、何が入るのかを見せてから取り込みます。

mac・Linux の入口（`start.sh`）は、端末で使う分の番号が多めに並びます
（番号はそちらのメニューに出ているものが正です。この頁に写すとずれるので、
番号ではなく、出ている文字で選んでください）。

打ち込む方が早ければ、こちらでも同じです。

```
npm run ui
```

アプリのウィンドウ（Edge か Chrome をアドレス欄なしで開いたもの）で画面が開きます。
ウィンドウを閉じても、本体は裏で動き続けます（読み込んだモデルもそのまま）。もう一度開くと、すぐ使えます。
終わるときは、画面のコマンド（Ctrl+K）の「AdaptiveAIStudio を終了する」を使います。Edge も Chrome も無い機械では、ブラウザのタブで開きます。

モデルがまだ無くても、画面は開きます。 配置や色を触ったり、
人員や日課の一覧を眺めたりはできます。考えさせるにはモデルが要ります。

### 4. モデルを動かす土台を選ぶ

どちらでも動きます。 片方に縛られない作りにしてあります。

A. Ollama — 手早い。まずはこちら。

```
ollama serve
npm run models -- --get qwen3.6:35b-a3b-coding-nvfp4
```

B. llama.cpp — Ollama に依らない。GGUF を自分で置く。

llama-server はこの道具が自分で用意します。手で入れる必要はありません。

```
npm run llama
```

公式のリリースから、この機械に合うもの（NVIDIA があれば CUDA 版）を選んで
`~/.aas/bin` に置きます。置いたあと一度動かして、実際に起動できることまで確かめます。

モデルも取ってこられます。A（Ollama）でも B（llama.cpp）でも同じ言い方です。

```
npm run models -- --get          # まず動く軽いもの（qwen3.5:4b・約2.5GB）
npm run models -- --available    # 取ってこられるものの一覧
```

一覧に無い名前も、そのまま渡せます。
一覧は必ず古くなるので、載っているものしか取れない作りにはしていません。

新しい世代が出ていないかは、配布元に訊けます。

```
npm run models -- --new
```

```
npm run models -- --get qwen3.6:35b-a3b-coding-nvfp4        # Ollama の名前
npm run models -- --get Qwen/Qwen3-8B-GGUF     # Hugging Face の置き場名
```

- A（Ollama） — Ollama に頼みます。一覧に無いものは名前を直接渡せます（`--get gemma3:4b`）
- B（llama.cpp） — GGUF を取ってきて置き場に入れます。
  2つ目からは、同じ置き場に `.gguf` を入れるだけでも使えます

```json
{ "runtime": { "kind": "llamacpp",
               "modelsDir": "GGUF を置いた場所" } }
```

`command` は書かなくて構いません。用意したものが自動で使われます。
`modelsDir` も省略できます（既定は保存先の `models`。場所は `npm run doctor` が出します）。

B のとき、何層をGPUに載せるかは
[GGUF を直接読んで](docs/GGUF.md)計算します。Ollama の申告に頼りません。

どちらを選んでも、この場所から見えるものは変わりません
（`LocalRuntime` という同じ形で扱っているため）。
もう一度 `npm run doctor` が全部 ok になれば、画面から指示が出せます。

> なぜ「土台」が要るのか。
> モデルの重みを実際に計算する部分は、まだ自前で持っていません。
> そこを自作するのは、CUDA カーネルから書くことになり、現実的ではありません。
> 自前化の対象は「モデルをどう動かすか」の層であって、計算そのものではない。
> 詳しくは [自前化とクラウド解禁の条件](docs/INDEPENDENCE.md)。

### 5. 手元の GGUF を見る（任意）

```
npm run models -- --inspect <ファイル.gguf>
```

ファイルに書いてある層数・ヘッド数・量子化をそのまま表示します。
詳細は [GGUF を直接読む](docs/GGUF.md)。

---

## 目的

- 開発を止めない
- 利用制限に依存しない
- AIサービス終了に依存しない
- モデルを自由に交換できる
- 自分専用の開発環境を構築する

Claudeの代替を作ることが目的ではない。
Claudeが使えるときはClaudeを使い、制限・障害時にLocalLLMへ切り替えて開発を継続する。

## 基本原則

1. モデル依存禁止 — Claude専用/Ollama専用のような構成は作らない
2. UIはモデルを知らない — UIはProvider Layer経由でのみモデルへ到達する
3. 交換可能性が最優先 — 新モデルはアダプタ追加のみで導入できる
4. ローカルファースト — データは自分の手元に置き、クラウドは任意

## もう少し詳しく

### モデルを用意する

ローカル:

```
ollama serve
npm run models -- --get qwen3.6:35b-a3b-coding-nvfp4
```

7B を既定にしない。 ローカルにはトークン単価が無いので、
節約のために弱いモデルを使う理由がない。
RTX 4060 (8GB) では MoE の `qwen3.6:35b-a3b-coding-nvfp4` が最適解
（総30B・活性3.3B なので、VRAM に載りきらなくても実用速度が出る）。詳細は
[モデル運用](docs/MODEL-EFFICIENCY.md) と [32B級を動かすには](docs/RUNNING-LARGE-MODELS.md)。
メモリより大きいモデルも、分けて置いて動かします。どう置くかは、設定 → モデル に読む前に出ます（[大きいモデルを分けて置く](docs/PLACEMENT.md)）。
置き方は 1 回押して選べ、使うほど速さの目安が実測に置き換わります。確かめで押し戻された頼みだけを、置いてある大きいモデルに回します。
何も選んでいないときは、この PC の速いメモリ（VRAM と RAM）に丸ごと入るもののうち、いちばん大きいものを使います（一覧に「★ 勧め」）。選んだモデルは置き換えません。
答えの形を文法で縛る・長い文を区切って読む・大きいモデルに批評させる、は設定 → モデル の「足しの力」で入り切りします（[ネットワークモデル](docs/NETWORK-MODEL.md) の「足しの力」）。

Claude (任意): 保存先（doctor の「設定」の行に出る場所）の `.env` に、鍵を一行書く。

```
ANTHROPIC_API_KEY=sk-ant-...
```

`set` で入れた鍵は、そのウィンドウの中でしか効かない（別の窓や start.cmd から起動すると読めない）。
書かなければローカルのみで動作する。

### 設定する（任意）

モデルの指定は不要。 起動時にマシンと導入済みモデルを調べ、
自動操縦が最良のものを選び、実測に応じて裏で乗り換える。

```
環境: NVIDIA GeForce RTX 4060 8GB / RAM 32GB
担当モデル: ollama:qwen3.6:35b-a3b-coding-nvfp4
  起動時の自動選択 — 33 tok/s で 36秒 / 成功率 65%(事前値) / 1件あたり約72秒
```

`/models` で候補の順位と理由、`/metrics` で実測の蓄積を確認できる。

モデルを固定したいのは比較検証をするときだけなので、
`candidates` は書かなくてよい（書けば固定される）。

クラウド（Claude）は 既定で無効。ローカルだけで完結する。
使いたいときだけ、例の設定の claude の項目を `"enabled": true` にする。


```
cp aas.config.example.json aas.config.json      # Windows なら copy
```

省略した場合は、この中で読む（inproc）土台で、置き場の GGUF を使って起動する。
設定ファイルの場所は `AAS_CONFIG` > 隣の `aas.config.json` > データの置き場（`AAS_HOME`）の順。
製品の形（setup.exe で入れた形）ではデータの置き場に置く。画面からの保存もそこへ書く。
`candidates` は先頭から順に試され、利用制限や障害で使えなければ次へ自動で切り替わる。

### 起動する

setup.exe で入れたあと、スタートメニューかデスクトップの「AdaptiveAIStudio」を押します。アプリのウィンドウが開き、頼みは画面の入力欄に書きます。ファイルを書き換える前と、コマンドを実行する前には、画面の帯で許可を求めます。応答の下には、実際に答えたモデルが出ます。

端末で動かす入口（`npm run agent`・`npm run team`・`npm run chat`）は、アプリケーション版に絞ったので無くしました（DECISIONS 204）。

レーン（同じモデルへ同時に流す本数）は設定で決めます。

```jsonc
{ "agent": { "lanes": [
  { "id": "coder", "candidates": ["ollama:qwen3.5:9b"], "parallel": 3 },
  { "id": "cpu",   "candidates": ["ollama:qwen3.5:4b"],       "parallel": 2 }
] } }
```

### 自己検証ループ

作業が終わるとテストを流し、失敗したら自分で直させ、通るまで繰り返す。
検証コマンドは先読みが検出する（`npm test` など）。
作業場にテストのコマンドが無いときは、頼みの文に書いてある命令（「`node test.js` が通るように」）を拾って回す。
モデルが終わりの合図を出しても、頼みと作業場を照らして、残り（構文が壊れたままのファイル、触っていないファイル、1 回も動かしていないコード）が在れば、続けさせる。

```
作業前の状態を確認中: npm test
検証 1回目: npm test
✗ 検証に失敗（1回目）
修正させています...
検証 2回目: npm test
✓ 検証を通過しました
```

```jsonc
{ "agent": { "verify": {
  "enabled": true,        // 既定
  "command": "npm test",  // 省略時は自動検出
  "maxRounds": 5,
  "timeBudgetMs": 3600000,
  "baseline": true        // 作業前にも流し、既存の失敗と区別する
} } }
```

テストを消して通すことは認められません。 作業前後でテストの規模を比べ、
削除・skip による減少があれば通過とみなしません。

### 安全のしくみ

モデルにお願いするのではなく、実行の手前で止める。
詳細は [ハーネス設計](docs/HARNESS.md)。

| 止めるもの | 規則 |
|---|---|
| 作業ディレクトリの外の読み書き | `workspace-boundary` |
| `.env` / lockfile / `.git` / 鍵への書き込み | `protected-paths` |
| テストの削除・skip 化 | `test-protection` |
| `git reset --hard`、再帰削除、`curl \| sh` | `dangerous-commands` |
| 既存ファイルを読まずに全文上書き | `read-before-write` |
| 同一内容の再書き込み | `no-repeated-writes` |
| 一度の依頼で上限を超える書き換え | `blast-radius` |
| 守りの仕掛けそのものへの変更、広がりすぎた書き換え（協議を通さない限り） | `requires-deliberation` |

#### 検問所（出入りの検査）

外部との出入りは、行き先の照合だけでなく中身を検める。

| 方向 | 止めるもの |
|---|---|
| 持ち込み | 指示の上書き、役割の乗っ取り、内部情報の要求（＋見えない文字・道具の呼び出しは記録） |
| 持ち出し | 秘密鍵、APIキー・トークン、資格情報を含む設定（＋手元の絶対パスは記録） |

判定は当てはめで機械的に行う。「怪しいものは報告してください」とモデルに頼む形にすると、
頼まれた側が見落とした時点で素通りするため。止めた場合、中身はモデルに渡さない。

二段目に検査官（`GATEKEEPER` / 関所担当）が立つ。 持ち場が関所しかない役で、
権限は空（読む・書く・外に出るのいずれもできない）。渡されるのは荷物の中身だけで、
できるのは `PASS` か `BLOCK: <符丁>` を一行返すことだけ。会話も持たない。

やり取りは英語の符丁、画面は日本語。日本語で答えさせていたときは打ち消しの形が多く、
`通すべきではない` を「通す」と読み違えて実際に素通りさせていました。
理由も自由文ではなく符丁（`INSTRUCTION_OVERRIDE` など）から選ばせ、
表示のときに日本語へ引き直します。鍵は機械が読みやすい形、値は利用者の言葉。

見張りと当事者を同じ人にしてはいけない。作業を進めている本体には *やり遂げたい仕事* があるので、
通した方が前に進む。この役は通しても何も進まないので、判断が厳しい側へ倒れる。

検査官が落ちている・間に合わないときの扱いは方向で分ける。
持ち込みは通して記録に残し（二段目が落ちただけで一段目まで止めない）、
持ち出しは止める（一度出たものは戻せない）。

すり抜けは前提。止めた記録と通した記録の両方を残す。

#### 協議（重大な変更）

守りの仕掛けそのもの（`src/harness/**`、`harness-setup`、`paths`、`network`）への変更と、
広範囲の書き換えは、`deliberate` で 何を変えるか / なぜ / 何に影響するか / どう戻すか / 対象
を先に出さない限り実行できない。禁止ではなく、判断を言葉として残させるための関所。

協議は `approval: "auto"` でも自動承認しない。人が読まない協議は記録しか残らないため。

拒否は例外ではなく、次にどうすればよいかを添えてモデルへ返す。
止めるのではなく誘導するため。

`/rules` で適用中の規則、`/audit` で発動回数を確認できる。

このほか、承認モード（ask / autoEdit / auto）、Git状態の確認、
並列時の書き込みロック、堂々巡りの停止が効いている。

長時間の自律実行に切り替えたい場合は設定で承認モードを変える。

```jsonc
{ "agent": { "approval": "ask" } }       // 毎回確認する
{ "agent": { "approval": "autoEdit" } }  // 書き込みは自動、コマンドのみ確認（既定）
{ "agent": { "approval": "auto" } }      // 全自動（git管理下での利用を前提）
```

既定は `autoEdit`。自律実行が本題なので、書き込みで毎回止めない。
戻すための備えは Git であり、開始前に未コミットの変更を警告する。

### チャットのコマンド

| コマンド | 説明 |
|---|---|
| `/models` | 利用可能なモデル一覧 |
| `/model <id>` | 使用モデルを固定 |
| `/auto` | 固定を解除し設定の候補順に戻す |
| `/health` | 各Providerの到達性と冷却状態 |
| `/new` | 履歴を破棄 |
| `/models` | 候補の順位と選択理由 |
| `/metrics` | 実測の蓄積（成功率・実測速度） |
| `/warm` | 常駐しているモデルの状態 |
| `/context` | 先読みで把握している状況 |
| `/proposals` | AIからの提案（未処理） |
| `/do <id>` / `/reject <id>` | 提案を実行 / 却下 |
| `/acks` / `/ack <id>` / `/unack <id>` | 了解した警告の一覧 / 了解して次から出さない / また出す（作業場ごと） |
| `/think` | いま考えさせる |
| `/roles` | 配属されている役職と気質 |
| `/idle` | 思考モードの実績と、次に考えること |
| `/duties` | 日課の状態と次回 |
| `/plan <依頼>` | 依頼を分解し、複数の担当に同時に働いてもらう。担当は優先度「中」。inproc の既定 2 本では一人ずつ順に走る（二人同時なら `runtime.parallel` を 4 に） |
| `/memory [語]` | 覚えていることを見る |
| `/remember <文>` | 覚えさせる（`決定: 〜` で方針として） |
| `/panel [対象]` | 気質の違う担当に同時に見てもらう。担当は優先度「中」。inproc の既定 2 本では一人ずつ順に走る（二人同時なら `runtime.parallel` を 4 に） |
| `/rules` / `/audit` / `/harness` | 規則の一覧・発動回数・効き具合 |

画面（`npm run ui`）では、`/plan` に加えて `/fix` `/review` `/test` `/explain` `/refactor` と、
作業場の `.claude/skills/<name>/SKILL.md` を `/名前` で呼べる（入力欄の先頭で `/` を打つと候補が出る）。
困ったときは `⚙ 設定 → 情報` の「サポート用レポートを作る」で出来た一つのファイルを送る。
詳しくは [docs/UI.md](docs/UI.md)。
| `/system <文>` | システムプロンプト差し替え |
| `/exit` | 終了 |

生成中の `Ctrl-C` は中断のみ。入力待ちでの `Ctrl-C` は終了。

### テスト

```
npm ci                # 型チェックにだけ要る（動かすだけなら要らない）
npm test              # 全部
npm test gguf env     # 名前に含むものだけ
npm run typecheck
npm run test:bundle   # 変えた試験を、配る形（bundle）の中でも回す
```

走らせ役は `scripts/run-tests.mjs`。試験の並べ方（`test/*.test.ts` の展開）を
殻に任せない。Windows の cmd.exe は `*` を展開しないため、
`node --test test/*.test.ts` を npm から直に呼ぶと環境によって走らない。
型を剥がす指定が要るかどうかの版差も、ここで吸収している。

`test/contract.test.ts` は全Provider共通の適合テスト。
新しいProviderを追加したら、このスイートを通すことを条件とする。

### 画面の例を撮り直す

```
npm run shot          # docs/images/main-screen.png を撮り直す
npm run shot:phone    # docs/images/phone-chat.png と phone-requests.png を撮り直す
```

画面を変えたら撮り直します。古い画像は、直したはずの所を古いまま見せるためです。
撮るのは見本のプロジェクト（その場で作る）で、モデルはその場で立てる偽物。
本物のモデルは要らず、撮るたびに答えが変わることもありません。
playwright-core と Chromium が要ります（配る物には入りません）。

---

## 実装状況

土台の配管も、エージェント機能（ファイル編集・役割分担・並列実行）も動作する。
残っているのは配布形態（インストーラ）と、その先の作り込み。

| 機能 | 状態 |
|---|---|
| Provider層・正規化エラー・フォールバック・冷却 | 動作 |
| ローカルLLM (Ollama / LM Studio / vLLM / llama.cpp) | 動作 |
| Claude (公式SDK) | 動作。既定で無効（ローカルが主） |
| ファイル読み書き・コマンド実行（作業者1名） | 動作 |
| 職能・部署への人材配置 | 動作 |
| 並列実行（レーン・スケジューラ・書き込みロック） | 動作 |
| 停滞ベースのタイムアウト（低速環境で殺されない） | 動作 |
| 実行可能性プランナ（載らないモデルの実行設定を計算） | 動作 |
| 効率計算（期待実時間でモデルを選ぶ） | 動作 |
| 自動操縦（設定不要でモデルを選び、裏で乗り換え） | 動作 |
| 冗長実行（同じ作業を複数モデルへ同時投入し最速を採用） | 動作 |
| 最良選択（複数の答えを採点して最良を採用） | 動作 |
| マシン検出（GPU/VRAM/RAM） | 動作 |
| 実測の蓄積（成功率・見逃し・実測速度） | 動作 |
| llama.cpp 直接制御ランタイム（S1） | 動作 |
| ランタイム切替（ollama / llamacpp） | 動作 |
| 常時ロード（起動時に温めてロード待ちをゼロに） | 動作 |
| 先読み（待機中に索引・git・テストコマンドを把握） | 動作 |
| 自己検証ループ（テストが通るまで自分で直す） | 動作 |
| ハーネス規則（誤った選択を実行前に拒否） | 動作 |
| ループエンジン（打ち切り条件を構造で強制） | 動作 |
| 監査ログ・チェックポイント | 動作 |
| ハーネス計測（規則の効き具合を数字で見る） | 動作 |
| 自発的な調査と提案（待機中に自分で考える） | 動作 |
| 役職と気質（気質の違う担当を配属、設定で追加可能） | 動作 |
| 清掃員（整理が必要なコードを片付ける。使われている物を消す書き込みは、書く前に断る） | 動作 |
| 合議（気質の違う担当を同時に当てる） | 動作 |
| 思考モード（巡回・見回り・振り返り・先読み・外部情報・別案・通し確認・段取り・整備・発想・脆弱性の見回り） | 動作 |
| 週に一度の脆弱性の見回り（依存の既知の脆弱性・秘密の混入・危ない呼び出し・作業場の外への書き出し） | 動作 |
| 日課（今日まだやっていないことを時間で起こす） | 動作 |
| 思考の予算配分と実績評価 | 動作 |
| 指揮AI（依頼を分解して割り振る）・サブエージェント | 動作 |
| 担当から担当への申し送り | 動作 |
| 画面（ブラウザ） | 動作 |
| エディタ（開く・直す・保存・行番号・探す／置き換える・行へ飛ぶ） | 動作 |
| 直している最中に AI が書いたら、知らせて選ばせる（黙って上書きしない） | 動作 |
| 保存していない直しを、ブラウザを閉じても残す | 動作 |
| いま開いている所と選んだ所を AI に渡す | 動作 |
| AI から画面を開く（`show_file`）・選んでいる所を書き換える（`replace_selection`。保存はしない） | 動作 |
| 探した所を、押すだけで会話へ渡す | 動作 |
| 覚え書き（配置と一緒に残る） | 動作 |
| クリック起動（`start.cmd` / `start.sh`） | 動作 |
| 本物の数え方（GGUF の字句器を読む。llama.cpp と突き合わせ済み） | 動作 |
| コンテキストウィンドウに合わせた配分（決まり・ツールの説明・ツールの結果・添付・指名） | 動作 |
| 戻す（一往復ごとの戻り先。押すとそこまで書き戻す） | 動作 |
| 置き場の決まりを読む（`AGENTS.md` / `CLAUDE.md` / `.cursorrules` ほか） | 動作 |
| 見ない場所を `.gitignore` の通りにする | 動作 |
| setup.exe で入れた形（Node ごと同梱。何も入れられない機械でも動く） | 動作 |
| インストーラ（`setup.exe`） | 組めている。実機で入れるのはこれから |

次に何を作るかは [docs/ROADMAP.md](docs/ROADMAP.md) を参照。

## いま無いもの（知っておいてほしいこと）

動くものを並べるだけだと、無いものが見えない。使う前に知っておいてほしい
ものを、影響と一緒に置く。

| 無いもの | 何が起きるか |
|---|---|
| ログイン（認証） | URL を知っていれば全部見られる。だから `127.0.0.1` にしか待ち受けない（[docs/UI.md](docs/UI.md)） |
| 誰がやったかの記録 | 何をしたかは残るが、誰かは埋まらない（1人で使う前提のため） |
| モデルの重みの同梱 | GGUF は自分で置く。名前も版で変わるので、選び方を案内する形にしてある |
| 記号から飛ぶ・一覧で見比べてからの承認 | 探すのは地図と `find_code`。承認は1件ずつ出る（「この依頼は以降訊かない」と、差分の一部だけ許可は在る）（[docs/ROADMAP.md](docs/ROADMAP.md)） |

置き場に何が入っていて、何が守っているかは
[docs/DATA-PROTECTION.md](docs/DATA-PROTECTION.md)。

## 確かめていないこと

確かめたことと、確かめていないことを混ぜない。通っている検査は
「そこは確かめた」であって、「全部動く」ではない。

| 何 | どこまで確かめたか |
|---|---|
| `setup.exe` | 組めている。Windows の実機で入れて動かしたことは無い |
| 配る中身を Windows で開くこと | Windows の CI で通した（2026-09-16、`.github/workflows/ci.yml` の `bundle`）。組んで、その中で全部のテストを回し、画面を起こして送って返り（乱数の重みの模型）、sweep して止まるところまで。回すのは手で頼んだときと週に一度。実機で人が開いたことは無い |
| 一覧のモデル名（`unsloth/…` など） | 生きているか確かめていない。開発している場所から huggingface へ出られない。落とせなかったときは、手で置く道を案内する |
| 先読み（token predictor） | 速くなることは測っていない。答えが変わらないことだけ、本物のモデルで確かめた |
| 組み込みのモデル実行での KV 量子化 | 入れていない。ライブラリ自身が「experimental / 不安定 / crash しうる」と書いており、手元に本物の重みが無く確かめられないため |

---


## 既定は、この道具を使う人の希望

設定で変えられることは大事だが、既定値がその道具の思想になる。
「設定すれば直せる」は、直すまで毎回不便を配ることでもある。

だからここでは、使う人が「こうであってほしい」と言ったことを、
選択肢ではなく既定に置く。選べるようにするのは、その次の話。

## ドキュメント

- [引き継ぎ](docs/HANDOFF.md) — いまの状態を知る所・手元で確かめられないこと・手順の要点（続きから入るならまずこちら）
- [実現計画](docs/ROADMAP.md) — 到達目標と改訂フェーズ
- [組織設計](docs/ORGANIZATION.md) — 職能・部署・人材配置・並列実行の設計
- [画面](docs/UI.md) — 配置をデータで持つ。AIに頼んで模様替えできる（重要）
- [対話の核](docs/CORE.md) — 入口（CLI・画面）から切り離した本体（重要）
- [手元のモデルを使う](docs/LOCAL-MODEL.md) — GGUF を置くだけ。実行ファイルを増やさない道（重要）
- [ブロックでつくる](docs/BLOCKS.md) — 積み木のようにブロックをつないでプログラムを組む画面。手順を上から並べる形も選べる
- [スマホから使う](docs/PHONE.md) — 同じ Wi-Fi のスマホから、合言葉で PC の本体に繋いで頼む。作業を頼んで、スマホを閉じ、あとで結果を見られる
- [PR を出してマージするまで](docs/PR-FLOW.md) — push、PR、CI、マージ、マージのあとの作業ブランチの載せ直し。次の一手は `npm run pr-flow` が 1 つ言う
- [GitHub に繋ぐ](docs/GITHUB.md) — トークンの作り方と権限、繋ぎ方、うまくいかないときの手、入れた形での確かめ
- [アイデア](docs/IDEAS.md) — 今の作業の語と外の世界の仕組みを掛け合わせて、アイデアの札を出すパネル（IDEAMAN から移したもの。同梱のデータのライセンスもここ）
- [アイデアを出す仕組みの設計](docs/IDEAS-DESIGN.md) — 出し合う・探る・育てる・フィードの扱いの、IDEAMAN と共通の仕様（データの形・段取り・API・確かめ方）
- [拡張機能](docs/EXTENSIONS.md) — 同梱の機能を設定で入れたり切ったりする入れ物の決まり
- [働くかの確かめ](docs/USAGE-WORK-CHECK.md) — 本物のモデルに画面から質問と作業を頼んで、中身で判定する
- [コードの作業と大きいモデル](docs/CODING.md) — コードの作業に使うモデルの選び方と、コードを書く力の測り方（check-code）
- [動かないとき](docs/TROUBLESHOOTING.md) — LM Studio でも動かない場合を含む
- [記憶](docs/MEMORY.md) — 覚えていること。同じ失敗を繰り返さないための器（重要）
- [人員](docs/ROLES.md) — 気質の違うAIを配属する仕組み（重要）
- [IDLE](docs/IDLE.md) — 暇なら考える。ただし無駄には考えない（重要）
- [自発性](docs/INITIATIVE.md) — AIが自分で考え、提案する仕組み（重要）
- [ハーネス設計](docs/HARNESS.md) — モデルの誤りを実行前に止める仕組み（重要）
- [働き方](docs/WORK-STYLE.md) — 利用者のスキルと決めたことを、製品のエージェントのどこで守らせるか
- [パフォーマンスで戦う](docs/PERFORMANCE.md) — 計算が無料な利点をどう使うか（重要）
- [最も効率の良いモデル運用](docs/MODEL-EFFICIENCY.md) — 何を基準にモデルを選ぶか（重要）
- [GGUF を直接読む](docs/GGUF.md) — 名前からの推測をやめ、書いてある諸元を使う
- [32B級を動かすには](docs/RUNNING-LARGE-MODELS.md) — メモリ計算・速度の根拠・MoE・並列と直列
- [大きいモデルを分けて置く](docs/PLACEMENT.md) — メモリより大きいモデルを VRAM・メモリ・SSD に分けて動かす。置き方の計画と、入らないときの理由・動かす手
- [自前化とクラウド解禁の条件](docs/INDEPENDENCE.md) — 脱Ollama依存の段階計画と、クラウドを有効化する基準
- [段階的劣化](docs/DEGRADATION.md) — 遅くても動かすための設計（実行可能性プランナ・編成スタイル）
- [アーキテクチャ設計](docs/ARCHITECTURE.md) — 全体設計・Provider設計・保存データ設計・リスク
- [決めたこと](docs/DECISIONS.md) — 利用者が決めたことと理由。作業の前提（最初に読む）
- [公開の準備](docs/PUBLISHING.md) — 公開してよいかの条件と、書かないものの一覧
- [考え直す](docs/RETHINK.md) — 押しても何も起こらない状態が続いたときに、何を作っているのかから考え直した記録
- [実際に開いたコンテキストウィンドウを Session へ届ける配線](docs/WINDOW-WIRING.md) — windowOf を上の層へ届ける設計と直し方の記録

## 開発に使うスキル

このリポジトリで作業する Claude が使うスキル（`.claude/skills/`。中身は Ciel から配られる）。決まりの全部は [CLAUDE.md](CLAUDE.md)。

| スキル | 中身 |
|---|---|
| [`actions-watch`](.claude/skills/actions-watch/SKILL.md) | GitHub Actions の通知を受け取る |
| [`auto-dev`](.claude/skills/auto-dev/SKILL.md) | Auto Dev |
| [`background-first`](.claude/skills/background-first/SKILL.md) | ユーザーが優先。長い処理は裏で動かし、ターンを短く終える |
| [`bug-first`](.claude/skills/bug-first/SKILL.md) | 何よりもバグ修正を優先する |
| [`bug-squad`](.claude/skills/bug-squad/SKILL.md) | 1 件のバグに 1 本の担当を着けて直す |
| [`ci-triage`](.claude/skills/ci-triage/SKILL.md) | CI Triage |
| [`code-check`](.claude/skills/code-check/SKILL.md) | 作った物をちゃんと確認する |
| [`common-sense`](.claude/skills/common-sense/SKILL.md) | 当たり前をやる・おかしいと思う・疑問は調べる・知識は古い |
| [`content-audit`](.claude/skills/content-audit/SKILL.md) | 中身の精査 |
| [`desktop-app`](.claude/skills/desktop-app/SKILL.md) | アプリはウィンドウで開き、機能は画面に置く |
| [`dev-report`](.claude/skills/dev-report/SKILL.md) | 日報・週報・月報 |
| [`docs-upkeep`](.claude/skills/docs-upkeep/SKILL.md) | README と docs を今のリポジトリに合わせる |
| [`feedback-session`](.claude/skills/feedback-session/SKILL.md) | フィードバックのセッション |
| [`finish-first`](.claude/skills/finish-first/SKILL.md) | 1つを完成させてから次へ |
| [`follow-instructions`](.claude/skills/follow-instructions/SKILL.md) | 指示に従う |
| [`handoff-talk`](.claude/skills/handoff-talk/SKILL.md) | AI どうしの引き継ぎと会話 |
| [`ja-proofread`](.claude/skills/ja-proofread/SKILL.md) | 日本語の精度 |
| [`lessons`](.claude/skills/lessons/SKILL.md) | 失敗の記録 |
| [`long-dev`](.claude/skills/long-dev/SKILL.md) | 長期開発 |
| [`no-fake`](.claude/skills/no-fake/SKILL.md) | 見せかけを作らない・動かして見せる・壊さない |
| [`patrol`](.claude/skills/patrol/SKILL.md) | 見回り |
| [`pending`](.claude/skills/pending/SKILL.md) | 判断待ち |
| [`prompt-from-context`](.claude/skills/prompt-from-context/SKILL.md) | 短い一言を全文のプロンプトにする |
| [`readme-showcase`](.claude/skills/readme-showcase/SKILL.md) | 魅せる README |
| [`repo-bootstrap`](.claude/skills/repo-bootstrap/SKILL.md) | リポジトリ初期設定 |
| [`repo-management`](.claude/skills/repo-management/SKILL.md) | リポジトリを正しく管理する |
| [`research-to-tech`](.claude/skills/research-to-tech/SKILL.md) | 調べ物を技術にする |
| [`scheduler`](.claude/skills/scheduler/SKILL.md) | スケジューリング |
| [`secret-leak-check`](.claude/skills/secret-leak-check/SKILL.md) | Secret Leak Check |
| [`self-learn`](.claude/skills/self-learn/SKILL.md) | 自律的に学ぶ |
| [`session-watch`](.claude/skills/session-watch/SKILL.md) | セッションの見張り |
| [`shared-models`](.claude/skills/shared-models/SKILL.md) | 模型は C:\LLM で共有する |
| [`skill-audit`](.claude/skills/skill-audit/SKILL.md) | Skill Audit |
| [`skill-master`](.claude/skills/skill-master/SKILL.md) | スキルを知って、呼んで、忘れない |
| [`skill-request`](.claude/skills/skill-request/SKILL.md) | スキルの要請 |
| [`skill-sync`](.claude/skills/skill-sync/SKILL.md) | Skill Sync |
| [`skill-upkeep`](.claude/skills/skill-upkeep/SKILL.md) | スキルの手入れ |
| [`solo-pr-flow`](.claude/skills/solo-pr-flow/SKILL.md) | Solo PR Flow |
| [`tidy`](.claude/skills/tidy/SKILL.md) | 掃除 |
| [`token-efficiency`](.claude/skills/token-efficiency/SKILL.md) | トークン節約 |
| [`ui-design`](.claude/skills/ui-design/SKILL.md) | インテュイティブ、ユーザーフレンドリー、ストレスフリーな UI |
| [`user-emotion`](.claude/skills/user-emotion/SKILL.md) | ユーザーの感情を読み取る |
| [`user-terms`](.claude/skills/user-terms/SKILL.md) | ユーザーの語に合わせる |
| [`verify-before-done`](.claude/skills/verify-before-done/SKILL.md) | 完了前の検証 |
| [`vuln-watch`](.claude/skills/vuln-watch/SKILL.md) | 脆弱性の見張り |
| [`work-style`](.claude/skills/work-style/SKILL.md) | 仕事の進め方 |
| [`work-together`](.claude/skills/work-together/SKILL.md) | 同時に作業しても壊さない |
| [`workspace-policy`](.claude/skills/workspace-policy/SKILL.md) | Workspace Policy |

## 同梱しているデータのライセンス

拡張機能「アイデア」に同梱している、外の世界の仕組みの文は、日本語版ウィキペディアの記事の文です（CC BY-SA 4.0）。
出典の記事の一覧と、変えた所は [src/extensions/ideas/data/NOTICE.md](src/extensions/ideas/data/NOTICE.md) に在ります（配る形にも入ります）。
語のプールと文の型は、公開のリポジトリ [IDEAMAN](https://github.com/Maguro-JP/IDEAMAN) から移したものです（[アイデア](docs/IDEAS.md)）。

## 動作想定環境

Windows / Ryzen 5 / RTX 4060 (VRAM 8GB) / RAM 32GB

## 名称

`AdaptiveAIStudio` は開発時のプロジェクト名。製品名は分離し、後日決定する。
