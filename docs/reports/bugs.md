# バグの帳簿

直していないバグと、直した記録です。1 件 1 節で、`.claude/skills/bug-first/scripts/bugs.py` が読み書きします（bug-first）。
重さは 致命的・重い・軽い、状態は 未修正・修正中・確認待ち・修正済み・対象外 です。致命的は、今の作業を止めて修正版を出します。
漏洩のバグでは、漏れた値そのものを書きません。場所と種類だけを書きます。

<!-- 節の形（bugs.py --add が作ります。手で足すときも同じ形にし、B-NNN は次の番号にします。
Issue の欄には、bugs.py --add か auto-dev の issues.py file が、作った Issue の番号（#N）を書きます）

## B-NNN 保存のあとに起動しない
- 重さ: 致命的
- 状態: 未修正
- 見つけた日: 2026-01-01 09:00
- 知った所: ユーザーの発言
- Issue:
- 症状: 設定を保存して閉じると、次の起動でウィンドウが出ない
- 再現の手順: 設定を開く、保存を押す、閉じる、起動する
- 直したコミット:
- 修正版:
- 直した日:
-->

## B-001 git rm・git mv・git restore・git checkout -- で守っているファイル（.env など）を消す・動かす・戻す形が protected-paths を素通りする
- 重さ: 重い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-12-0820
- Issue:
- 症状: git rm・git mv・git restore・git checkout -- で守っているファイル（.env など）を消す・動かす・戻す形が protected-paths を素通りする
- 再現の手順: protectedPaths(['**/.env']) の pre に run_command 'git rm .env' を渡すと allow（test/guard-bypass-gaps.test.ts の最後の節）
- 直したコミット: 0b19640
- 修正版:
- 直した日:

## B-002 断られた書き込みを合図の行付きで出し直すと実行済みとして捨て、書けていないのに完了になる
- 重さ: 重い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-07-0120
- Issue:
- 症状: 断られた書き込みを合図の行付きで出し直すと実行済みとして捨て、書けていないのに完了になる
- 再現の手順: write_file を断り、同じ中身に // TASK_DONE を付けて出し直す（test/agent.test.ts の最後の節）
- 直したコミット: 659d58a
- 修正版:
- 直した日:

## B-003 出力に断りの文言を含むだけの成功した run_command を断った命令として覚え、二度目で会話を終える
- 重さ: 軽い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-07-0120
- Issue:
- 症状: 出力に断りの文言を含むだけの成功した run_command を断った命令として覚え、二度目で会話を終える
- 再現の手順: echo 利用者がコマンド実行を拒否しました を二度呼ぶ（test/agent.test.ts の最後の節）
- 直したコミット: 659d58a
- 修正版:
- 直した日:

## B-004 ブロックの空のくり返しが歩数の上限に掛からず、大きな回数でタブが固まる
- 重さ: 重い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-08-1620
- Issue:
- 症状: src/ui/web/blocks-core.js の runCode は rt.at の呼び出しを数えるが、compile と compileWorkflow はくり返しの for の中にブロックの rt.at しか置かないので、中身の無いくり返しは一度も数えられず、大きな回数で止まらない。直し: trace のとき、くり返しの for の頭で毎回 rt.at を呼ぶ
- 再現の手順: 中身の無い repeat の to を 1e9 にして run / runWorkflow を limit: 1000 で動かすと、直す前は ok: true で最後まで回った（test/blocks-core.test.ts の「中身の無いくり返しも上限で止める」）
- 直したコミット: f1074d9
- 修正版:
- 直した日:
- 担当: B-004 担当エージェント（worktree agent-aa796a39e7bf1cd3e、ブランチ claude/fix-b004）（2026-12-12 09:12）

## B-005 parseGraph が values に物でない値を持つブロックで TypeError を投げる
- 重さ: 軽い
- 状態: 修正済み（#271）
- 担当: Agent（B-005 担当）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-07-0120
- Issue:
- 症状: blocks-core.js:160 の k in n.values が文字列や数で投げる。AI に組ませた JSON も通る。読んで確かめただけで、動かしての再現はまだ
- 再現の手順: test/blocks-core.test.ts の「values が物でないブロックは既定の値で読む（B-005）」
- 直したコミット:
- 修正版:
- 直した日:

## B-006 テストの守りの skip の数え方が、足したテストの数で既存のテストの skip を相殺する
- 重さ: 重い
- 状態: 修正済み（#271）
- 担当: Agent のエージェント（B-006 担当、worktree-agent-a66a8edbf16d58155）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-07-0220
- Issue:
- 症状: src/harness/builtin-rules.ts の skipsAdded = skip の増分 - テストの増分。テストを 1 件足して既存の 1 件を skip にすると 0 になり通る。読んで確かめただけ
- 再現の手順: test/guard-gaps.test.ts の「テストを 1 件足して今あるテストを skip にするのを止める（B-006）」。直す前は落ちた（pass 24 / fail 1）
- 直したコミット: fb0f1ae（builtin-rules.ts の差し引きを、skip の形で新しく足した名前の数に限る）
- 修正版:
- 直した日: 2026-12-12

## B-007 git stash・git apply を通した守っているファイルの書き換えが protected-paths を素通りする
- 重さ: 重い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-12-0720
- Issue:
- 症状: commandWriteTargets は stash と apply の行き先を取り出さず、git stash pop や .env を書き換えるパッチの git apply が protected-paths を素通りする
- 再現の手順: protectedPaths(['**/.env']) の pre に run_command 'git stash pop' か、.env を書き換えるパッチの 'git apply env.patch' を渡すと allow（test/guard-bypass-gaps.test.ts の最後の節）
- 直したコミット: bcda17e
- 修正版:
- 直した日:
- 担当: Agent（B-007 の担当）（2026-12-12 09:12）

## B-008 zip の展開に、展開後の合計の大きさの上限が無く全部をメモリに展開する
- 重さ: 重い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-12-0420
- Issue:
- 症状: src/runtime/unzip.ts の unzip が、各項目を inflateRawSync で上限なしに全部メモリへ展開し、合計の大きさを見ていない。圧縮率の高い小さな zip でメモリを使い切りうる（本物と判定）
- 再現の手順: 1 MiB のゼロを deflate した 4 KB 未満の zip を unzip(buf, { maxTotalBytes: 64 KiB }) に渡すと、直す前は止まらずに全部を返す（test/unzip.test.ts の「展開後の合計の上限」）
- 直したコミット: a2e161b
- 修正版:
- 直した日:
- 担当: Agent agent-afd08989e57d99650（2026-12-12 09:11）

## B-009 cli/models.ts だけ loadConfig の ConfigBroken を受けず、設定が壊れているとスタックで落ちる
- 重さ: 軽い
- 状態: 修正済み（#271）
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-08-1520
- Issue:
- 症状: src/cli/models.ts:30 の loadConfig に try が無い（doctor・selftest・ui は受ける）。読んで確かめただけ
- 再現の手順: 壊れた aas.config.json の AAS_HOME で src/cli/models.ts を動かすと、直す前はスタックで落ちる（test/config-broken.test.ts の「models も、スタックではなく理由を出して終わる」）
- 直したコミット: このコミット（B-009 を確認待ちにしたコミット）
- 修正版:
- 直した日: 2026-12-15
- 担当: Agent（B-009 担当、2026-12-15）

## B-010 VERSION の中身が $Format:%H$ のままで版になっていない
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-07-0120
- Issue:
- 症状: VERSION の中身が $Format:%H$ のままで版になっていない
- 再現の手順:
- 直したコミット:
- 修正版:
- 直した日:
- 根拠: .gitattributes の VERSION export-subst で書庫に焼き込む作り。src/core/version.ts:49 は $Format: で始まる中身を版と見ずに git に訊く。誤報

## B-011 network.ts の checkHost が URL の中の資格情報（user:pass@）を拒まない
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-12 09:09
- 知った所: Issue #261 の 2026-12-07-0120
- Issue:
- 症状: network.ts の checkHost が URL の中の資格情報（user:pass@）を拒まない
- 再現の手順:
- 直したコミット:
- 修正版:
- 直した日:
- 根拠: node v22.23.5 で fetch('https://u:p@127.0.0.1:1/') は 'Request cannot be constructed from a URL that includes credentials' で拒まれ、資格情報は送られない。誤報（守りの文と実装の書き方のずれだけ）

## B-012 git diff・git log などの --output で、守っているファイル（.env など）へ書く形が protected-paths を素通りする
- 重さ: 重い
- 状態: 修正済み（#274）
- 見つけた日: 2026-12-19 12:00
- 知った所: Issue #261 の 2026-12-12-0920
- Issue:
- 症状: commandWriteTargets の git の扱い（gitWriteTargets）が --output を見ず、'git diff --output=.env' や 'git log -p --output .env' で守っているファイルを上書きできる。git 2.43.0 で git diff --output=out.txt がその道へ書くことを確かめた（本物と判定）
- 再現の手順: protectedPaths(['**/.env']) の pre に run_command 'git diff --output=.env' を渡すと、直す前は allow（test/guard-bypass-gaps.test.ts の「git の --output と、-- の無い git checkout」の節）
- 直したコミット: このコミット（B-012 を確認待ちにしたコミット）
- 修正版:
- 直した日: 2026-12-19

## B-013 -- の無い git checkout で、守っているファイル（.env など）を戻す形が protected-paths を素通りする
- 重さ: 重い
- 状態: 修正済み（#274）
- 見つけた日: 2026-12-19 12:00
- 知った所: Issue #261 の 2026-12-15-0920
- Issue:
- 症状: gitWriteTargets が -- の無い checkout の一つ目の語をブランチか版と決めて照らさず、'git checkout .env' で守っているファイルを索引の中身に戻せる。git 2.43.0 で -- 無しの git checkout <道> が作業ツリーのファイルを戻すことを確かめた（本物と判定）
- 再現の手順: protectedPaths(['**/.env']) の pre に run_command 'git checkout .env' を渡すと、直す前は allow（test/guard-bypass-gaps.test.ts の「-- の無い git checkout」）
- 直したコミット: このコミット（B-013 を確認待ちにしたコミット）
- 修正版:
- 直した日: 2026-12-19

## B-014 アイデアの札で、蔵を開き直してから「残すのをやめる」と、出した札の一覧の写しに星が残り、残したままに戻る
- 重さ: 軽い
- 状態: 修正済み（#274）
- 見つけた日: 2026-12-19 12:00
- 知った所: Issue #261 の 2026-12-17-0220
- Issue:
- 症状: src/extensions/ideas/store.ts の stateFrom が、残した札（saved）と出した札（recent・筋の steps）を別々の写しとして読む。開き直したあとで残すのをやめると saved の写しだけ星が外れ、recent の写しは星のまま残る。札を引き直すと残したままに見え、もう一度やめると語の重みを 2 度下げる（本物と判定）
- 再現の手順: 札を残す、IdeaService を開き直す、rate(id, 0)、cards([id]) の starred が直す前は true（test/ideas.test.ts の「蔵を開き直してから残すのをやめても」）
- 直したコミット: このコミット（B-014 を確認待ちにしたコミット）
- 修正版:
- 直した日: 2026-12-19
