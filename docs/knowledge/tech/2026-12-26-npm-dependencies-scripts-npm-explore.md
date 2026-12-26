# npm が dependencies の scripts を走らせる条件と、npm explore

- 日付: 2026-12-26
- 語: npm,dependencies,scripts,reify,node_modules,explore,守り

## 情報

出所は、入っている npm 10.9.9 の文書（docs/content/using-npm/scripts.md）とソース（node_modules/@npmcli/arborist/lib/arborist/reify.js と lib/commands/explore.js。
2026-12-26 に読んだ）と、本物の npm 10.9.9 を、一時の場所で `--offline` を付けて走らせた結果（2026-12-26）。bun は 1.4.4 を走らせた。

- 文書: 「The `dependencies` script is run any time an `npm` command causes changes to the `node_modules` directory」「Does NOT run in global mode」
- ソース（reify.js）: `!this.options.dryRun && !ignoreScripts && this.diff && this.diff.children.length` のときに、predependencies・dependencies・postdependencies を、この順に走らせる
- 動かして確かめたこと: 依存を書いていない package.json でも、node_modules に余計な物（包み、package.json の無いフォルダ、ただのファイル、@scope の包み）が在ると、
  `npm install`・`npm prune`・`npm update`・`npm dedupe`・`npm install-test`・`npm install ./` が、dependencies の scripts を走らせた。点で始まる名前だけなら、走らせなかった
- 動かして確かめたこと: `npm ci` は、node_modules を空にしてから組むので、余計な物が在っても走らせなかった。依存に無い包み（フォルダへのリンク）を挙げた lock を置くと、`npm ci` は、それを入れて、走らせた
- 動かして確かめたこと: `npm init -y -w packages/a` は、作ったパッケージを node_modules に繋いで、走らせた。`--no-workspaces-update` と `--ignore-scripts` では、走らせなかった
- 動かして確かめたこと: `npm uninstall 名前` は、依存にも node_modules にも当たる物が無ければ、走らせなかった。依存に書いてあるが入っていない物を消すとき（`--no-save` でも）も、走らせなかった
- 動かして確かめたこと: `--ignore-scripts`・`--dry-run`・`--package-lock-only` では、node_modules に余計な物が在っても、走らせなかった。`npm rebuild`・`npm ls`・`npm pack`・`npm version` も、走らせなかった
- ソース（explore.js）: `npm explore 包み [-- 命令]` は、`join(this.npm.dir, join('/', 包み))` に移り、後ろの語を空白で繋いだ文（無ければ、殻そのもの）を、scripts と同じ仕組みで走らせる
- 動かして確かめたこと: `npm explore extra -- touch ../../x` が、作業場の根に x を作った。`--prefix` の先と、親のフォルダの node_modules も使った。package.json の無いフォルダは、断った。
  `npm expl`（explain とも explore とも読める）は、知らない命令として断った
- 動かして確かめたこと（bun 1.4.4）: `bun remove 名前` は、依存の欄が 1 つも無いときだけ、何も走らせない。ほかの依存が在れば、名指した物が無くても、入れ直して、preinstall と postinstall を走らせた

## 知識

- npm が node_modules を組み直す命令は、中が変わったときだけ、dependencies の scripts を走らせる。変わるかどうかは、package.json の依存だけでは決まらない
  （node_modules に在る余計な物、lock が挙げる包み、workspaces）
- 走らせる前に「走らない」と言い切れるのは、選択肢で決まる場合だけ（`--ignore-scripts`・`--dry-run`・`--package-lock-only`・`-g`）
- 走る前に本文を読んで止める仕組み（守り）では、組み直す命令を、走らせる物として読む。「依存が無ければ走らない」と読むと、node_modules に物を置いてから `npm prune` を渡す形を、読み落とす。
  走らないと読める条件を node_modules から読んでも、同じ命令の前の方で崩せる
- `npm explore` は、渡した命令を、包みのフォルダで走らせる入口。`npm exec -c` と同じに、渡した命令を読む
- 限界: npm 10.9.9 だけで確かめた。npm の版で、組み直しの条件は変わりうる。`npm audit fix` は、オフラインでは失敗したので、走らせるかを見ていない（組み直す命令として読む）

## アルゴリズム

入力は、npm の後ろの語。出力は、走らせる scripts の名前の並びか、渡された命令と、それが走る場所。

1. 選択肢を、npm（nopt）と同じに読み、命令の名前を、別名と縮めた綴りから決める（2 つの命令の頭になる綴りは、npm が断るので、何も返さない）
2. 命令が install・ci・uninstall・update・dedupe・prune・link・`audit fix` か、`-w` を付けた init（`--no-workspaces-update` でない）なら、
   `--ignore-scripts`・`--dry-run`・`--package-lock-only`・`-g` のどれも無いときに、根の package.json の predependencies・dependencies・postdependencies を挙げる
3. 名前を渡さない install と ci は、続けて、根の preinstall・install・postinstall・prepublish・preprepare・prepare・postprepare を挙げる
4. explore なら、包みの名前の `..` を落とし、後ろの語を空白で繋いだ文を、根の node_modules/名前 で走る命令として返す。根は、`--prefix` の先か、
   今いる場所から上へ探した、package.json か node_modules の在るフォルダ（どれになるかを決めきれないときは、候補の全部で読む）。`-g` なら、作業場の外で走る物として返す

端の場合: explore に命令を書かない形は、殻が標準入力から読むので、読めない（何も返さない）。
費用: 選択肢を読むだけで、ファイルは読まない（explore の根を探すときだけ、フォルダを上へ見る）。

## 技術

- 場所: `src/harness/package-calls.ts` の `npmCalls`（`changes`・`installs`・`init`・`explore`）
- 場所: `src/harness/command-boundary.ts` の `packageScripts`・`npmRoots`
- テスト: `test/npm-reify-and-explore.test.ts`、`test/command-boundary.test.ts`（どの命令がどの scripts を走らせるか）

## 実装

当てた所は、守り（作業場の外の決まりと、守っているファイルの決まり）が、npm の命令から、走る scripts の本文を読む所（帳簿の B-092・B-093）。
帳簿の B-044（消す物が無いときの `npm uninstall` の止めすぎ）は、この知識から、直さない物にした（`docs/DECISIONS.md`）。

本物の npm 10.9.9 の出力（2026-12-26。scripts は、走ると `ran-…` のファイルを作る）:

```
== A 依存なし・node_modules に余計な包み: install
exit=0 ran=[ran-deps ran-postinstall ] node_modules=[.package-lock.json ] ← npm install
== B 同じ: prune
exit=0 ran=[ran-deps ] node_modules=[.package-lock.json ] ← npm prune
== M 依存なし・node_modules なし: install
exit=0 ran=[ran-postinstall ] node_modules=[] ← npm install
```

`node scripts/run-tests.mjs npm-reify-and-explore` の結果（2026-12-26）:

```
# tests 8
# pass 8
# fail 0
```
