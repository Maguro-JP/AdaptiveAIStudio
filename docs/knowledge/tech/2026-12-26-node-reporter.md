# node の試験の既定の出し方（reporter）は、版で変わる

- 日付: 2026-12-26
- 語: node,test,reporter,TAP,spec,Node24,selftest,出力

## 情報

出所は、Node v24 の文書（https://nodejs.org/docs/latest-v24.x/api/test.html の Test reporters。2026-12-26 に読んだ）と、
手元の 2 つの版（v22.23.5 と v24.22.3）で同じ試験を回した出力（2026-12-26）、PR の CI の Windows（Node 24.x）のログ（2026-12-26）。

- 文書（v24）: 「`spec` The `spec` reporter outputs the test results in a human-readable format. This is the default reporter.」
- 動かして確かめたこと（v22.23.5）: `node --test` の出力を、端末でない所（パイプ）で受けると、TAP になる（`TAP version 13`、`ok 1 - 名前`、終わりに `# pass 2`・`# fail 0`）
- 動かして確かめたこと（v24.22.3）: 同じ呼び方で、spec になる（`✔ 名前`、終わりに `ℹ pass 2`・`ℹ fail 0`）。`# fail 0` の行は出ない
- 動かして確かめたこと: `--test-reporter=tap` を渡すと、v22 でも v24 でも、TAP になる
- CI のログ: windows-latest / Node 24.x の回は、`ℹ tests 5736` の形。ubuntu-latest / Node 22.x の回は、`# tests 5755` の形

## 知識

- `node --test` の出力を読んで決める仕組み（通ったか、何件か、どれが落ちたか）は、出し方を自分で決める（`--test-reporter=tap`）。既定に任せると、Node の版で読めなくなる
- 終了コードは、版に関わらず同じ（落ちた物が在れば 0 でない）。通ったかだけなら、終了コードで足りる。件数と名前を読むときに、出し方が要る
- 試験の中から `node --test` を起こすときは、親の合図（`NODE_TEST_CONTEXT`）を継がない。継ぐと、子は親へ報告する形になり、自分の出力を出さず、落ちても 0 で終わる
- 限界: v22.23.5 と v24.22.3 で確かめた。どの版で既定が変わったかは、確かめていない（23 は見ていない）。spec の形（`ℹ` の行）は、読む約束の無い見え方なので、読まない

## アルゴリズム

入力は、回す試験のファイルの並び。出力は、終了コードと、TAP の出力。

1. `node --test-reporter=tap --test <ファイル…>` を起こす（ほかの選択肢は、今までどおり）
2. 出力を流しながら溜める
3. 通ったかは、終了コードが 0 で、`# fail 0` の行が在り、`# cancelled` が 1 以上でないことで決める（`testsPassed`）
4. 件数は `# pass N` の行から、落ちた試験の名前は `not ok N - 名前` の行から読む（診断の塊の中は読まない）

端の場合: 試験の中から起こすときは、`NODE_TEST_CONTEXT` を外す。
費用: 選択肢が 1 つ増えるだけ。

## 技術

- 場所: `scripts/run-tests.mjs` の `main`（`--test-reporter=tap`）と `failedNames`
- 場所: `src/cli/tests-verdict.ts` の `testsPassed`、`src/cli/selftest.ts`（件数の読み）
- テスト: `test/tests-verdict.test.ts`（この Node で走らせ役を起こした出力を、読む側に渡す）、`test/bundle-tests.test.ts`（配る形の中の回の出力を読む）

## 実装

当てた所は、配った先の自己診断（selftest）が、全部通った回を「失敗あり」と言う不具合（帳簿の B-100）。同梱の Node は 24 で、
走らせ役が出し方を決めていなかった。走らせ役に `--test-reporter=tap` を足した。

直す前の出力（2026-12-26。`node scripts/run-tests.mjs node-flags` を、2 つの版で回した）:

```
v24.22.3: exit=0  ℹ tests 2 ℹ pass 2 ℹ fail 0   testsPassed: false  件数の読み: ?
v22.23.5: exit=0  # tests 2 # pass 2 # fail 0   testsPassed: true
```

再現の試験（`node scripts/run-tests.mjs tests-verdict`）の結果（2026-12-26）:

```
直す前・Node 22: exit=0  # tests 5 # pass 5 # fail 0
直す前・Node 24: exit=1  ℹ tests 5 ℹ pass 4 ℹ fail 1
直した版・Node 22: exit=0  # tests 32 # pass 32 # fail 0（関わる試験も一緒に回した）
直した版・Node 24: exit=0  # tests 32 # pass 32 # fail 0
```
