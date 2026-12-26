# ps の出力は、ロケールと COLUMNS で変わる（引数の中の全角と、行の幅）

- 日付: 2026-12-26
- 語: ps,procps,ロケール,COLUMNS,全角,引数,幅,動いているプロセス,片付け

## 情報

出所は、手元の `ps`（procps-ng 4.0.4）で測った出力（2026-12-26）と、Linux の ps(1) の説明書き
（https://man7.org/linux/man-pages/man1/ps.1.html。2026-12-26 に読んだ）と、FreeBSD の ps(1) の説明書き
（https://man.freebsd.org/cgi/man.cgi?query=ps&sektion=1 。FreeBSD 15.1、2025-07-16 の版。2026-12-26 に読んだ）。

- 動かして確かめたこと（procps-ng 4.0.4）: `LANG` も `LC_ALL` も無いシェルで `ps -ax -o args=` を打つと、引数の中の日本語が、1 バイトごとに `?` になる（`日本語` は `?` が 9 つ）
- 動かして確かめたこと（同じ版）: `LC_ALL=C.UTF-8` を付けると、日本語がそのまま出る。入っていないロケール（`en_US.UTF-8`）を付けたときは、`?` のまま
- 動かして確かめたこと（同じ版）: `COLUMNS=40` を付けると、パイプへの出力でも、行が 40 字で切れる。`-ww` を足すと、切れない
- 動かして確かめたこと: `/proc/<pid>/cmdline` は、ロケールに関わらず、引数のバイトをそのまま持っている
- Linux の説明書き: 「-w Wide output. Use this option twice for unlimited width.」。`args` の欄は「If ps can not determine the display width, as when output is redirected (piped) into a file or another command, the output width is undefined」「The COLUMNS environment variable … may be used to exactly determine the width in this case」
- FreeBSD の説明書き: 「the default output width is that requested by the COLUMNS environment variable if present, else the line width of the terminal associated to the ps process, if any. In all other situations, the output width is unlimited」「If -w is specified more than once, ps will use as many columns as necessary」「The ps utility does not correctly display argument lists containing multibyte characters.」

## 知識

- `ps` の出力から道を探す仕組みは、道を文字どおりに探さない。ASCII でない字は、ロケール次第で、別の字に置き換わって出る
- 置き換え方は、`ps` ごとに違う（procps は 1 バイトごとに `?`。FreeBSD は「正しく出せない」とだけ書いている）。置き換えた後の形を決め打ちにしない
- 行の幅は、端末でなくても、`COLUMNS` が環境に在れば、その幅で切れる。全部を読むなら `-ww` を付ける（procps と FreeBSD の両方の説明書きに在る）
- 当て損ねの害（動いている版を消す）と、当てすぎの害（動いていない古い版を 1 つ残す）は、重さが違う。当てすぎる側に倒す
- 限界: 測ったのは procps-ng 4.0.4 だけ。macOS の `ps` と、busybox の `ps` は動かしていない（busybox は `-x` を知らず、今も「分からない」で古い版を挙げない側に倒れる、と読んでいるが、動かして確かめていない）

## アルゴリズム

入力は、`bin` の道（終わりは区切り）と、`ps -ax -ww -o args=` の出力。出力は、その下で動いている版の集まり。

1. 道を、ASCII の所と、ASCII でない所に分ける
2. ASCII の所は、文字どおりに当てる（正規表現の記号は、外す）
3. ASCII でない所は、「改行でない字が 0 字以上、UTF-8 のバイト数の 4 倍まで」として当てる（1 バイトが、`?` の 1 字にも、`\` と 8 進の 3 桁の 4 字にもなりうる、と見た幅。4 倍という値は、私の推測）
4. その後ろに続く `b` と数字を、版として拾う。1 行に何回でも拾う

端の場合: ASCII だけの道は、前と同じ（文字どおり）。`ps` を起こせなければ、分からない（古い版を 1 つも挙げない）。
費用: 行ごとに正規表現を 1 回。ASCII でない所の幅に上限が在るので、戻りの回数にも上限が在る。

## 技術

- 場所: `src/runtime/cleanup.ts` の `binTagPattern`（当てる形）と `runningBinTags`（`-ww` と、試験から渡せる env）
- テスト: `test/cleanup.test.ts` の「ps の行から、動いている版を拾う形」（置き換えた見え方の 5 つの形と、当てすぎ・当てない境）と、
  「保存先の道に全角と空白が入っていて、ps が字を置き換えても行を切っても、動いている版を見つける」（本物の `ps` を、ロケール C と `COLUMNS=40` で起こす）

## 実装

当てた所は、片付け（`npm run clean`）が、動いている古い版の llama-server を、消す一覧に挙げる不具合（帳簿の B-102）。

直す前の出力（2026-12-26。日本語の入った道に配る形を組み、一時の場所も同じ形にして、`cleanup.test.ts` を回した）:

```
not ok 1 - 動いている古い版は残し、動いていない古い版だけ挙げる
  error: '動いている版を消す一覧に挙げた'
```

直す前の出力（2026-12-26。半角の道のまま、`COLUMNS=40` を付けて、同じ試験を回した）:

```
not ok 1 - 動いている古い版は残し、動いていない古い版だけ挙げる
  error: '動いている版を消す一覧に挙げた'
# tests 25 # pass 23 # fail 2
```

直したあとの出力（2026-12-26。ふつうの環境と、`COLUMNS=40` の環境）:

```
ふつう:      # tests 28 # pass 28 # fail 0
COLUMNS=40:  # tests 28 # pass 28 # fail 0
```
