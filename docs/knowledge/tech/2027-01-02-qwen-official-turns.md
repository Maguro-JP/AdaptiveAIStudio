# 手元のモデルに読ませる会話は、GGUF に入っている公式の型の出力と、1 文字ずつ並べて確かめる

- 日付: 2027-01-02
- 語: Qwen3.5,Qwen3.6,node-llama-cpp,chat_template,並び,ツールの結果,tool_response,ツールの引数,parameter,促しの一言,会話の型

## 情報

- GGUF のファイルは、モデルを作った側が決めた会話の型を `tokenizer.chat_template` に持つ（Jinja）。Qwen3.5-4B（Q4_K_M。配布元は https://huggingface.co/unsloth/Qwen3.5-4B-GGUF ）の中身を 2027-01-02 に取り出して読み、動かして確かめた。2B・9B も同じ型だった
- Qwen3.5 の型は、ツールの結果を、利用者の回の中に `<tool_response>` で囲んで、そのままの文字で書く。続けて呼んだ結果は、同じ回に並べる。結果のあとは、すぐ次の返事の回が始まる

```
<|im_start|>assistant
（本文）

<tool_call>
…
</tool_call><|im_end|>
<|im_start|>user
<tool_response>
1	const a = "x";
2		return a;
</tool_response><|im_end|>
<|im_start|>assistant
```

- node-llama-cpp 3.22.5 の Qwen の型（`QwenChatWrapper`）に、OpenAI の形の履歴を `setChatHistory` で渡し、`prompt()` で続きを書かせると、次の 3 つが公式と違った（`generateContextState` の出力を文字にして、公式の型の出力と並べた）
  - 結果が `"1\\tconst a = \"x\";\\n2…"` のように、JSON の文字列として 1 行で書かれる（`_flatFunctionResultString` が false のとき）
  - `prompt()` は人の言葉を必ず要るので、渡した一言が、利用者の回として結果のあとに入る
  - 履歴の、呼び出しで終わる返事を閉じるときに、空の返事の回（`<|im_start|>assistant\n<|im_end|>`）が入る
- Jinja の型は、`@huggingface/jinja`（npm）の `Template` で、そのまま動かせる。ライブラリと一緒に入っている
- 呼び出しは、公式では、引数を 1 つずつ、生の文字で書く。文字はそのまま、並びと入れ物は JSON、数と真偽は Python の `str()` の形（`20`、`True`）。本物の 4B も、自分で `True` と書く。JavaScript の Jinja で動かすと `true` になるので、見本は Python の jinja2 で作る
- 公式の形で書く 4B は、付けなくてよい引数を、書かずに済ませる（GitHub のツールと同じ名前と引数の 4 つの頼みで、付けた引数は頼みに在る物だけ）。外のツールの付けない引数は「値か null」の形で見せているので、`null`・`None` と書いたときは、付けなかったのと同じに読む

```
<tool_call>
<function=edit_file>
<parameter=path>
greet.js
</parameter>
<parameter=find>
"Hello, "
</parameter>
</function>
</tool_call>
```

- node-llama-cpp 3.22.5 の型（`QwenChatWrapper`、variation `3.5`）は、`<parameter=params>` の中に、引数を全部まとめた 1 つの JSON を書かせる。付けなくてよい引数も、全部書かせる（文法が、全部の名前を必須にするため）
- ツールの定義の文も違う。公式は、決まり（system）の前に `# Tools` で始まる英語の文と、`<tools>` の中に 1 行 1 つの JSON を置く。ライブラリは、決まりの後に自分の文を置く
- 型の版は 3 通り在った（2027-01-02 に、配布元の GGUF の先頭 26MB だけを取って比べた）。3.5 の 4B と 9B は同じ。3.5 の 27B と 35B-A3B は、考えごとを書くかの既定だけが逆。3.6 の 27B と 35B-A3B は、それに加えて、始めに 2 つ続く決まりを 1 つにまとめ、途中の決まりは断らずに黙って読み飛ばし（3.5 は断る）、前の返事の考えごとを残す指定（`preserve_thinking`）を持つ。ツールの定義・呼び出し・結果の書き方は、どれも同じ。ライブラリは、5 つとも `Qwen`・`3.5` と見分ける

## 知識

- ライブラリが型を選んでくれても、履歴の渡し方しだいで、モデルが学んだ並びとは違う文字になる。落ちるわけでも、警告が出るわけでもなく、「同じ手を繰り返す」「的外れな答え」として現れるので、モデルの質と区別が付かない
- 本物の 4B では、促しの一言をそのまま答えとして返した課題があった。ファイルの中身を 1 行の文字列で読まされた回では、直す場所を写し間違えた
- 見分け方は 1 つだけで、モデルが読む文字を全部出して、公式の型の出力と並べる。履歴の入れ物（JSON）を見ても分からない
- 使えない場面: GGUF に型が入っていないモデルと、ライブラリが当てずっぽうの型を選んだモデル（比べる相手が無い）

## アルゴリズム

並びを確かめる手順（モデルの型を足す・ライブラリの版を上げるたび）:

1. GGUF から `tokenizer.chat_template` を取り出す（`src/runtime/gguf.ts` の `readGguf`）
2. 見本の会話を作る。決まり、問い、本文つきの呼び出しと結果、2 つ並べた呼び出しと結果、書かせる手前、を 1 つに入れる
3. 公式の型を Jinja で動かし、見本の会話の文字を得る（`add_generation_prompt: true`、`enable_thinking: false`）
4. 製品と同じ渡し方（`toHistory` → ライブラリの型の `generateContextState`）で、同じ会話の文字を得る
5. 2 つを 1 文字ずつ比べる。違いは、直すか、違えてある理由を見本の説明に書く

会話を文字にする所での直し方（履歴の形は変えない）:

1. 呼び出しで終わる返事のあとの、促しの一言を外し、前後の返事を 1 つの続きにする。続きの最初の呼び出しに、別の回の呼び出しだと付ける
2. 結果は、そのままの文字で書かせる
3. 出来た並びから、空の返事の回を除く（記号の部分だけを見る。利用者やツールの文字は触らない）

## 技術

- 場所: `src/runtime/tool-turns.ts` の `shapeToolTurns`（型を包む）と `joinToolTurns`（返事をつなぐ）
- 場所: `src/runtime/inproc.ts` の `#loadOn`（口を作る所で、1 つずつ包む）
- テスト: `test/tool-turns.test.ts`（見本は `test/tool-turns-fixture.ts`。公式の型の出力から写した）、`test/inproc-contract.test.ts`（本物のライブラリの型で、同じ見本になる）

## 実装

B-139（結果が 1 行の文字になる）と B-140（結果のあとの一言と空の返事）の直しに当てた。直したあとに、本物の Qwen3.5-4B が読んだ文字を出して、
上の並びになっているのを見た（2027-01-02）。引数の書き方（公式は、引数を 1 つずつ、生の文字で書く）は、まだ違う（帳簿の B-141）。
