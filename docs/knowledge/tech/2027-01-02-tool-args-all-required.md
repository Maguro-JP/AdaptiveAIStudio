# 手元のモデルの文法は、ツールの引数を全部必須にする（付けなくてよい引数は、値か null で見せる）

- 日付: 2027-01-02
- 語: node-llama-cpp,ツール,引数,必須,null,oneOf,文法,MCP,GitHub

## 情報

- node-llama-cpp は、ツールの引数の形（JSON Schema）から文法を作るとき、`properties` の名前を全部必須として扱う。`required` を書いても効かない。出どころ: https://github.com/withcatai/node-llama-cpp/blob/v3.22.4/docs/guide/function-calling.md の Function Parameters（"All the parameters passed to a function are considered required by the schema"。Context7 で 2027-01-02 に読んだ）と、入っている版（3.22.5）の型の注釈（`dist/utils/gbnfJson/types.d.ts`: "`required` is always set to all keys in `properties`, and setting it has no effect"）と、文法を作る所（`getGbnfJsonTerminalForGbnfJsonSchema.js` が、どの引数にも `required: true` を置く）。3 つで同じことを確かめた
- 同じ文書は、付けなくてよい値には `oneOf` で null との二択を勧めている（"it is recommended to use oneOf. This allows the model to either set the property to null or assign it a value, ensuring that the model deliberately chooses the outcome rather than leaving it to chance"）
- 型の定義では、`type` に型の並び（`["string", "null"]`）を書ける（`GbnfJsonBasicSchema`。string・number・integer・boolean・null）。`enum` には null を入れられる。文法を作る順は、`$ref` → `oneOf` → `const` → `enum` → 入れ物 → 並び → 文字列（長さや形の縛り）→ 型で、`enum` が在れば `type` より先に読む（入っている版の中身を 2027-01-02 に読んだ）
- Qwen の型（`QwenChatWrapper`）は、引数の形を、JSON のままモデルに見せる（`getQwenFunctionSignatures` が `jsonDumps`）。Qwen3.5 の呼び出しの書き方は `<tool_call><function=名前><parameter=params>{JSON}</parameter></function></tool_call>` で、引数は 1 つの JSON（同じ版の中身を読んだ）
- 動かして確かめた（2027-01-02、Qwen3.5-4B Q4_K_M、CPU 4 コア、温度 0、同梱の GitHub のサーバーの 13 件を渡した）。今の形では、open の PR の一覧に `head: "all"`・`base: "all"`、open の issue の一覧に `since: ""`・`labels: []` と書いた。付けなくてよい引数を「値か null」で見せると、同じ頼みで `head: null`・`base: null`、`since: null`・`labels: null` と書き、指定の在る引数（`state: "open"`、`per_page: 3`、`direction: "desc"`）は値を書いた
- GitHub の REST は、`since` の空の文字列を「Validation Error: Invalid datetime for since」で断る。PR の一覧の `head` と `base` は、ブランチの名前で絞る引数で、`all` と書くと、その名前のブランチの PR を探して 0 件を返す（2027-01-02 に、本物の公開リポジトリで見た）

## 知識

- 文法で引数を縛る手元のモデルには、「付けない」という書き方が無い。付けなくてよい引数にも、必ず何かを書く。書く値が無いと、空の文字列・空の並び・もっともらしい語（`all`）を作る
- 作られた値は、2 通りに壊れる。形を確かめる相手には断られる（同じ呼び出しを繰り返して止まる）。形の合う値は通って、違う結果が返る（0 件が返り、「在りません」と答える）。後の方は、失敗に見えないので、答えが間違う
- 付けなくてよい引数を「値か null」にして見せると、モデルは、頼みに指定の無い引数に null を選ぶ。null は、相手に渡す手前で落とせば、付けなかったのと同じになる。一言（「指定の無いものは null」）を添えなくても選んだ
- 費用は、引数 1 つに数字（13 件で 312 字、112 トークン）。型に null を足すだけの形（`["string","null"]`）が、null との二択で包む形より短い
- 使えない場面: 文法で縛らない相手（外のモデル）は、付けなくてよい引数を自分で省けるので、この形は要らない（見せても害は無い）。null に意味の在る引数（null を渡すと値を消す、など）は、この形では渡せない。付けなくてよい引数を、空の文字列で消す使い方も、空の値を落とす所を通るとできない

## アルゴリズム

見せる形（ツールを配るとき。ツール 1 つに 1 回）:

1. 入力: 相手が出した引数の形（`type: object`、`properties`、`required`）
2. 付けなくてよい引数 = `properties` に在って、`required` に無い名前。`required` が無ければ、全部。`properties` が無ければ、何もしない
3. 付けなくてよい引数ごとに、形を「値か null」にする
   - もう null を書ける形（型に null、`enum` に null、`const` が null、`oneOf`・`anyOf` の中に null）と、形の無い引数（`{}`）は、そのまま
   - `enum` が在れば、`enum` に null を足す（`type` が 1 つの型なら、型にも null を足す）
   - 型が string・number・integer・boolean で、文字列の縛り（`minLength`・`maxLength`・`format`・`pattern`）が無ければ、型を `[型, "null"]` にする
   - ほか（並び、入れ物、縛りの在る文字列）は、`{ description, oneOf: [{ type: "null" }, 元の形] }` で包む（説明は外に出す）
4. 必須の引数は、そのまま。もらった形は書き換えない
5. 費用: 引数の数に比例

渡す形（呼ぶたび）:

1. 入力: モデルが書いた引数と、相手が出した引数の形
2. 付けなくてよい引数のうち、値が null・空の文字列（空白だけも）・空の並び・空の入れ物の物を落とす。0 と false は残す
3. 必須の引数と、形に名前の無い引数は、空でもそのまま
4. 落としたあとの引数を、持ち出しの確かめ・許可の帯・相手への呼び出しの 3 つに、同じ形で使う

## 技術

- 場所: `src/mcp/optional-args.ts` の `nullableOptional`（見せる形）と `dropEmptyOptional`（渡す形）
- 場所: `src/mcp/tools.ts` の `wrapTool`（`schema.parameters` に見せる形を置き、`run` の頭で渡す形にする）
- 場所: `src/runtime/inproc.ts` の `#respond`（組み込みのツールも含めて、手元のモデルに渡す定義の全部。null だけを `dropNullOptional` で落とす）
- テスト: `test/mcp-args.test.ts`（本物の回の引数、必須は落とさない・変えない、0 と false、形を出していない相手、2 回掛けても同じ、もらった形を書き換えない、許可の帯と相手に同じ形）
- 調べ物の台本（リポジトリの外）: ライブラリを直に呼び、今の形と「値か null」の形で、同じ 4 つの頼みの引数を比べる

## 実装

B-128（GitHub を繋いだ手元のモデルで、答えが出ない・間違う）の直しに当てた。ライブラリを直に呼んだ回の出力（2027-01-02、Qwen3.5-4B）:

```
## orig: ツール 13 件、定義 7998 字
  pr-list: 44.2 秒、新しく読んだ入力 2650 トークン、github-local__list_pull_requests {"owner":"Maguro-JP","repo":"AdaptiveAIStudio","state":"open","head":"all","base":"all","sort":"created","direction":"desc","per_page":100,"page":1}
  issue-list: 44.7 秒、新しく読んだ入力 2657 トークン、github-local__list_issues {"owner":"Maguro-JP","repo":"AdaptiveAIStudio","direction":"desc","labels":[],"page":1,"per_page":3,"since":"","sort":"created","state":"open"}
## nullable: ツール 13 件、定義 8310 字
  pr-list: 42.7 秒、新しく読んだ入力 2762 トークン、github-local__list_pull_requests {"owner":"Maguro-JP","repo":"AdaptiveAIStudio","state":"open","head":null,"base":null,"sort":null,"direction":null,"per_page":null,"page":null}
  issue-list: 47.4 秒、新しく読んだ入力 2769 トークン、github-local__list_issues {"owner":"Maguro-JP","repo":"AdaptiveAIStudio","direction":"desc","labels":null,"page":1,"per_page":3,"since":null,"sort":"created","state":"open"}
```

必須だけのツール（`get_issue`、`get_file_contents`）は、どちらの形でも同じ引数だった。

組み込みのツール（ファイルを読む・書く・コマンド）にも、手元のモデルに見せるときだけ、同じ形を当てた（`src/runtime/inproc.ts`）。
14 課題を 4B で通した記録で、`edit_file` の 18 回の全部が、付けなくてよい引数（find・replace・all・edits）を全部書いていて、片方が
黙って消えていた（B-138）。組み込みのツールで落とすのは null だけにする（`dropNullOptional`）。空の文字列は値
（`edit_file` の `replace: ''` は、消す直し）なので、残す。
