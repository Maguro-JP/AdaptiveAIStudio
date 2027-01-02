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

## B-015 counting.ts が chooseModel に hasGpu を渡さず、コメント（GPU 無しとして選ぶ・candidates からは引かない）と実装が食い違う
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-15・2026-12-16
- Issue:
- 症状: src/core/counting.ts は chooseModel(found, totalmem()) と呼ぶ。hasGpu が undefined なので「GPU 無しとして選ぶ」のコメントに反して載るもののうち大きい方（why: largest）を選ぶ。土台（server.ts の #modelToRead）は hasGpu・VRAM・速いメモリで選ぶので、別の GGUF の語彙で数えて「本物」と出しうる。また「候補（candidates）からは引かない」のコメントに反して candidates の .gguf を引き、土台（#candidateModel が先、runtime.model が後）と順も逆（本物と判定）
- 再現の手順: 1GB と 4GB の 2 つで chooseModel(ms, 16e9) を呼ぶと big.gguf（largest）、hasGpu: false を渡すと small.gguf（2026-12-21 に node で確かめた）
- 直したコミット: 4d98d48
- 修正版:
- 直した日: 2026-12-22 14:52
- 担当: 担当 b-015（Agent、opus）（2026-12-22 14:31）

## B-016 材料の無い札で、空の subject の札が保存される
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-17-0220
- Issue:
- 症状: 誤報と判定。service.ts の combineTwo の subject は 2 枚の札の material か concept_a から取る。templates.json の 18 の型はどれも material か concept_a を持ち、combine は material の無い型を材料の無いときだけ選び、概念の型は concept_a を埋めるので、保存された札は必ずどちらかを持つ
- 再現の手順: combine を種 1〜2999、材料なし・材料ありの 5998 回で回し、material も concept_a も無い札は 0 件（2026-12-21 に node で確かめた）
- 直したコミット:
- 修正版:
- 直した日:

## B-017 atomLink が rel を無視し、出典がずれる
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-17-0220
- Issue:
- 症状: 誤報と判定。src/extensions/ideas/feeds.ts の atomLink は rel を読み、rel が alternate（省略を含む）の link を先に返し、無いときだけ最初の link に戻る（f12b3eb から）
- 再現の手順: test/ideas-feeds.test.ts の「Atom: rel が alternate（省略）の link を…」が rel="self" の後ろの link を採ることを確かめ、通る（2026-12-21）
- 直したコミット:
- 修正版:
- 直した日:

## B-018 IdeaStore.save の失敗を IdeaService が無視し、残せていないのに残せたように見せる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-17-0220
- Issue:
- 症状: IdeaStore.save は、読めなかった蔵（上書きしない）と書けなかったときに false を返すが、IdeaService の 11 箇所はどれも戻り値を見ない。札を残す・テーマを足すが画面では成功し、次に開くと消えている（本物と判定）
- 再現の手順: store.json をフォルダにして読めない蔵を作り、IdeaService.registerTheme を呼ぶと、直す前は成功で返る（test/ideas.test.ts の「蔵に書けないとき」）
- 直したコミット: 83901b9
- 修正版:
- 直した日: 2026-12-22 14:52

## B-019 checkShape が roles・agent.allowedCommands・network.allowedHosts の形を見ない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-12・2026-12-17
- Issue:
- 症状: src/config.ts の checkShape が roles・agent.allowedCommands・network.allowedHosts の形違いを ConfigBroken にしない。allowedCommands を文字列で書くと shell.ts の .map で TypeError（直せる形で断る作りから外れる）、allowedHosts を文字列で書くと network.ts の new Set が 1 字ずつの集合になり、どこへも繋がらない（本物と判定）
- 再現の手順: parseConfigText に {"agent":{"allowedCommands":"npm"}}・{"network":{"allowedHosts":"example.com"}}・{"roles":{"id":"x"}} を渡すと、どれも断らずに通る（2026-12-21 に node で確かめた）
- 直したコミット: 1441ad9
- 修正版:
- 直した日: 2026-12-22 14:52
- 担当: 担当 b-019（Agent、opus）（2026-12-22 14:31）
- 根拠: roles は対象から外した。docs/DECISIONS.md の 2026-10-05 の決定（形の違う roles は読まずに理由を言い、起動は止めない）の通りに動いていて、{"roles":{"id":"x"}} は「roles: 並びではないので読みませんでした」と言って読み込む（担当が動かして確かめた。試験は test/roles-core-gaps.test.ts）

## B-020 自己検証ループ（verify.ts）が承認なしで作業場のテストのコマンドを動かす
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-17
- Issue:
- 症状: 対象外と判定。README の「自己検証ループ」に、作業が終わるとテストを流し、通るまで直させることが既定（agent.verify.enabled: true）として書いてあり、enabled: false で切れる仕様。報告した側も「検証ループ自体は README 明記の仕様」と添えている
- 再現の手順: README.md の「自己検証ループ」の節と、src/core/session.ts の verifyCommand（設定の command、無ければ先読みの check か test）
- 直したコミット:
- 修正版:
- 直した日:

## B-021 gitWriteTargets が前に付く選択肢のうち -C・-c の値しか飛ばさず、git --work-tree . rm .env などが protected-paths を素通りする
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-15
- Issue:
- 症状: src/harness/builtin-rules.ts の gitWriteTargets が --git-dir・--work-tree・--namespace・--super-prefix・--config-env の値（次の語）をサブコマンドと読み、守っているファイルの書き換えを照らさない。git 2.43.0 で git --work-tree . rm .env が .env を消し、git --git-dir .git restore .env が戻すことを確かめた（本物と判定）
- 再現の手順: protectedPaths(['**/.env']) の pre に run_command 'git --work-tree . rm .env' を渡すと、直す前は allow（test/guard-bypass-gaps.test.ts の「値を別の語で取る git の前の選択肢」）
- 直したコミット: cd897f5
- 修正版:
- 直した日: 2026-12-22 14:52

## B-022 配る形（bundle）に checks/ が入らず、配る形の試験が checks/code.json の ENOENT で落ちる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の CI #561・#564 の見張り
- Issue:
- 症状: scripts/bundle.mjs の PAYLOAD に checks が無い。test/ の 10 のファイル（code-checks・phone-checks・work-checks など）が checks/*.json・*.ids を読むので、npm run check:bundle と CI の bundle / Windows で ENOENT になる（本物と判定）
- 再現の手順: test/bundle-target.test.ts の「試験が読むリポジトリ直下のフォルダは、配る形（PAYLOAD）にも入れる」が、直す前は checks を挙げて落ちる
- 直したコミット: 1050eaf
- 修正版:
- 直した日: 2026-12-22 14:52

## B-023 CHANGELOG.md が無い
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-21 09:15
- 知った所: Issue #261 の 2026-12-12 から
- Issue:
- 症状: 対象外と判定。動きの不具合ではない。リポジトリのコード・scripts・.github・docs のどこも CHANGELOG.md を読まず、求めてもいない（2026-12-21 に grep で確かめた）。置くかは利用者が決めること
- 再現の手順: ls CHANGELOG* が無く、grep -rl CHANGELOG docs README.md scripts .github が 0 件
- 直したコミット:
- 修正版:
- 直した日:

## B-024 pre-push が、引き継ぎと連絡のブランチ（claude/handoff-talk）への push を文書だけの push として止め、引き継ぎが外に出ない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:32
- 知った所: 2026-12-22 の開発（毎ターンの「引き継ぎ: push できない」の原因を調べた）
- Issue: #276
- 症状: .githooks/pre-push が、押す先が claude/handoff-talk だけの push も、作業ブランチと同じに扱っていた。文書だけの判定を抜けても、数分の確かめの間にスキルの待ち時間が切れる。2026-12-12 から続いていた
- 再現の手順: git push --dry-run origin refs/handoff-talk/local:refs/heads/claude/handoff-talk を打つと、pre-push が「文書だけの push です」で止める（2026-12-22 に出力で確かめた）
- 直したコミット: 55b2b53
- 修正版:
- 直した日: 2026-12-22 14:52

## B-025 CI を飛ばす合図の付いた先頭でコードを押しても push の手前で止まらず、PR の CI が起きないままコードが PR に載る
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:32
- 知った所: 2026-12-22 の開発（PR #271 でチェックが 0 件だった原因を調べた）
- Issue: #277
- 症状: GitHub は、先頭のコミットのメッセージに合図が在ると、push の回も pull_request の回も起こさない。pre-push は、文書だけの push に合図が無い形だけを止めていて、逆の形を見ていなかった
- 再現の手順: コードのコミットの後ろに [skip ci] の付いた文書のコミットを積んで push し、その先頭で PR を開くと、チェックが 0 件になる（2026-12-14 の PR #271 で起きた）
- 直したコミット: e30c106
- 修正版:
- 直した日: 2026-12-22 14:52

## B-026 squash マージのあと、済んだコミットが作業ブランチに残り続け、PR の前の確かめが古いコミットメッセージを拾って PR を作れない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:32
- 知った所: 2026-12-22 の開発（PR を作れない原因を調べた）
- Issue: #278
- 症状: 同じ名前のまま載せ直す push（force push）が自動の権限の判定に断られる所に、リモートを書き換えずに載せ直す道が無かった。2026-12-06 に main を取り込んで進めた結果、190 コミット先なのに中身の差は 10 ファイルだけになっていた
- 再現の手順: squash マージのあとに git merge origin/main で進めると、git log origin/main..HEAD に済んだコミットが残る。precheck の commit messages が古いメッセージで落ち、pr_gate が PR の作成を止める（2026-12-21 から）
- 直したコミット: 6068b01
- 修正版:
- 直した日: 2026-12-22 14:52

## B-027 doctor の「読むモデル」と local-ready が chooseModel に速いメモリの計画（fast）を渡さず、画面と違うモデルを選びうる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:35
- 知った所: 担当の報告（2026-12-22。コードを読んだだけで、動かして確かめていない）
- Issue: #279
- 症状: doctor の「読むモデル」と local-ready が chooseModel に速いメモリの計画（fast）を渡さず、画面と違うモデルを選びうる
- 再現の手順: 再現はまだ。コードを読んだだけ（src/cli/doctor.ts、src/runtime/local-ready.ts）
- 直したコミット: c7b645f
- 修正版:
- 直した日: 2026-12-23 09:14
- 担当: 担当 B-027（Workflow、opus）（2026-12-23 09:07）

## B-028 server.ts の #modelToRead は fast を常に渡し、#readyToThink は名前の指定が無いときだけ渡すので、指定したモデルが手元に無いときに選ぶモデルがずれうる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:35
- 知った所: 担当の報告（2026-12-22。コードを読んだだけで、動かして確かめていない）
- Issue: #280
- 症状: server.ts の #modelToRead は fast を常に渡し、#readyToThink は名前の指定が無いときだけ渡すので、指定したモデルが手元に無いときに選ぶモデルがずれうる
- 再現の手順: 再現はまだ。コードを読んだだけ（src/ui/server.ts）
- 直したコミット: 18d6f0f
- 修正版:
- 直した日: 2026-12-23 09:14
- 担当: 担当 B-028（Workflow、opus）（2026-12-23 09:07）

## B-029 counting.ts が join(dir, file) で GGUF を開くので、前の保存先だけに在るモデルは数え方が見積もりに落ちうる（modelPath を使っていない）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:35
- 知った所: 担当の報告（2026-12-22。コードを読んだだけで、動かして確かめていない）
- Issue: #281
- 症状: counting.ts が join(dir, file) で GGUF を開くので、前の保存先だけに在るモデルは数え方が見積もりに落ちうる（modelPath を使っていない）
- 再現の手順: 再現はまだ。コードを読んだだけ（src/core/counting.ts）
- 直したコミット: 3de6a94
- 修正版:
- 直した日: 2026-12-23 09:14
- 担当: 担当 B-029（Workflow、opus）（2026-12-23 09:07）

## B-030 src/ui/state.ts と src/core/team-setup.ts の RoleRegistry に onLog が渡っておらず、形の違う roles を読まなかった理由が出ないことがありうる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-22 14:36
- 知った所: 担当の報告（2026-12-22。コードを読んだだけで、動かして確かめていない）
- Issue: #282
- 症状: src/ui/state.ts と src/core/team-setup.ts の RoleRegistry に onLog が渡っておらず、形の違う roles を読まなかった理由が出ないことがありうる
- 再現の手順: 再現はまだ。コードを読んだだけ（src/ui/state.ts:107、src/core/team-setup.ts:140）
- 直したコミット: 626ab2d
- 修正版:
- 直した日: 2026-12-23 09:14
- 担当: 担当 B-030（Workflow、opus）（2026-12-23 09:07）

## B-031 保存先に /dev/null を渡すと、書き換えの保存が /dev/null を普通のファイルに置き換える（root で動かしたとき）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-22 15:14
- 知った所: 2026-12-22 の開発（precheck の試験 3 本が、裏でだけ落ちた原因を調べた）
- Issue: #283
- 症状: 置き換わったあとは、> /dev/null の出力がファイルに残る。git の設定の置き場に /dev/null を渡す試験（bug-first/test_bugs.py、content-audit/test_push_msg_gate.py、skill-sync/test_stale_branch.py）が、その中身を設定として読んで落ちる。/dev/null は mknod で戻した。src/runtime/machine.ts の MachineCache も、同じ形（一時ファイルを書いて rename）で保存する
- 再現の手順: root で node の試験を回す。test/autopilot.test.ts と test/efficiency.test.ts は new MetricsStore('/dev/null') を使い、save が src/core/journal-file.ts の saveMerged（一時ファイルを書いて rename）を通ると、/dev/null が普通のファイルになる。2026-12-22 15:02 JST に起き、stat の birth と、ls -l の -rw-r--r-- で確かめた
- 直したコミット: 7e29f08
- 修正版:
- 直した日: 2026-12-22 15:41
- 担当: 担当 null-device（Workflow、opus）（2026-12-22 15:15）

## B-032 「整える」で長いブロック図が画面に収まらない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #259
- Issue: #259
- 症状: 「整える」で長いブロック図が画面に収まらない
- 再現の手順:
- 直したコミット: c02547a
- 修正版:
- 直した日: 2026-12-26 10:21
- 担当: B-032（Agent、opus。2026-12-26 の回）（2026-12-26 09:17）、前: 担当 B-032（Workflow、opus）（2026-12-23 09:15）
- 根拠: 2026-12-26、親が実行: scripts/check-blocks.mjs を今のコードで回して 10/10（blocks-tidy-fits: ttb・wrap・ltr で 40 個とも置く所に入った）。お知らせの直し（c02547a）を外すと 5 個、図を収める直し（844c59b）も外すと 38 個がはみ出して、blocks-tidy-fits が落ちる

## B-033 run_command のリダイレクトの書き先を検査せず、作業場の外や、守っていない普通のファイルへ書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #261 の 2026-12-22（コメント 109・110）
- Issue:
- 症状: run_command のリダイレクトの書き先を検査せず、作業場の外や、守っていない普通のファイルへ書ける
- 再現の手順: 再現はまだ。run_command に、作業場の外へのリダイレクト（例: echo x > ../out.txt）を渡して、止まるかを見る
- 直したコミット: f999688
- 修正版:
- 直した日: 2026-12-23 12:31
- 担当: 担当 B-033（Workflow、opus）（2026-12-23 09:15）
- 根拠: node scripts/run-tests.mjs command-boundary lenient は tests 43・pass 43・fail 0（2026-12-23、親が実行）。足した「止める」側の 8 個は、3a71a07 の規則では全部通っていた。確かめ役の報告の写し: 実際の /bin/sh との突き合わせで、重い問題 0 件・軽い 8 件（軽い物は別の節に書いた）

## B-034 package.json の scripts を経由すると、守っているファイルへの書き込みが素通りする
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #260 の 2026-12-11
- Issue:
- 症状: package.json の scripts を経由すると、守っているファイルへの書き込みが素通りする
- 再現の手順: 再現はまだ。scripts に守っているファイルへの書き込みを入れ、npm run で動かして、止まるかを見る
- 直したコミット: e38b13a
- 修正版:
- 直した日: 2026-12-23 12:31
- 担当: 担当 B-034（Workflow、opus）（2026-12-23 09:15）
- 根拠: 同じ試験の実行（tests 43・pass 43・fail 0）。注釈の「/」を並べた package.json で判定が終わらない形は、直す前（c7a326b）では時間切れで落ち、直したあとは通る。確かめ役の報告の写し: 実際の npm・pnpm・yarn・bun・node を走らせた 366 件で、書いて止まらなかった物は 0 件

## B-035 docs/HANDOFF.md の中身が古い（版と配る形が、今の物と合わない）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #261 の 2026-12-22（コメント 110）
- Issue:
- 症状: docs/HANDOFF.md の中身が古い（版と配る形が、今の物と合わない）
- 再現の手順: docs/HANDOFF.md の見出しの日付と、書いてある版・配る形を、package.json と今の配る形（setup.exe だけ）と比べる
- 直したコミット: e582f68
- 修正版:
- 直した日: 2026-12-23 17:22
- 担当: B-035（Workflow の Agent、opus。台本は wf-b067-b035.js）（2026-12-23 17:12）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 直したあとの docs/HANDOFF.md に、版・portable・Zip・main の先頭・進み具合の写しは残っていない。書いてある scripts・ファイル・リンク先は全部在る。確かめ役が挙げた直し残し 2 件（入れた物の版の見方、docs/knowledge/ai.md の古い参照）は、親が直した。親が実行: docs・wording・publishing・decisions ほかの試験は tests 213・pass 213・fail 0

## B-036 phone.css の押す所の一部が 44px で、同じファイルの 48px 以上の決まりに合わない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #260 の 2026-12-10
- Issue:
- 症状: phone.css の押す所の一部が 44px で、同じファイルの 48px 以上の決まりに合わない
- 再現の手順: 再現はまだ。.tabs button、.ask .body summary、.ask .acts button の大きさを見る
- 直したコミット: 3827b0e
- 修正版:
- 直した日: 2026-12-23 17:12
- 担当: B-036（Workflow wf_2157fbc5-fc1 の Agent、opus）（2026-12-23 16:50）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 実際のブラウザ（Chromium）で、5 つの幅（320×568・360×640・412×915・640×360・1280×800）と 6 つの画面を測り、直す前は切り替え・「使ったツール」・札のボタンが 44px、直したあとは button・summary・input・textarea で 48px に足りない物が 0 件。横スクロール・はみ出し・重なり・字の切れは 0 件。親が実行: 取り込んだあとの型検査は終了コード 0、関係する試験は tests 243・pass 243・fail 0。本物のスマホでは確かめていない

## B-037 blocks.css にフォーカスの表示が無く（outline: none）、キーボードで今どこに居るかが見えない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #260 の 2026-12-10
- Issue:
- 症状: blocks.css にフォーカスの表示が無く（outline: none）、キーボードで今どこに居るかが見えない
- 再現の手順: src/ui/web/blocks.css の outline: none と、代わりの表示が在るかを見る
- 直したコミット: 993b027
- 修正版:
- 直した日: 2026-12-23 17:12
- 担当: B-037（Workflow wf_2157fbc5-fc1 の Agent、opus）（2026-12-23 16:50）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 実際のブラウザ（Chromium）で Tab を一巡し、フォーカスの有り無しの画面を画素で比べた。1280×800 では、直す前は変化の無い物（置く所、選んだ見方のボタン）が在り、直したあとは変化の無い物 0・枠の欠け 0。マウスで押しただけでは枠は出ない。位置と大きさは前と同じ。残り（別の件として帳簿に足した）: 「開く」の一覧のボタンの枠の左右の切り落とし、幅の狭い画面で真ん中の列の幅が 0 になる形、探す窓のはみ出し

## B-038 蔵を開き直したあと、札の重みが二重に割られる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #260 の 2026-12-18
- Issue:
- 症状: 蔵を開き直したあと、札の重みが二重に割られる
- 再現の手順: 再現はまだ。蔵を開き直した前後で、札の重みを比べる
- 直したコミット: 6b278b5
- 修正版:
- 直した日: 2026-12-23 16:56
- 担当: B-038（Workflow wf_f0147b0c-c4d の Agent、opus）（2026-12-23 16:37）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 今のコードでは再現しない（B-014 の直し 844ea2b で直っている。開き直しを 803 回含む、種を固定した 40 通りで、ずれ 0 件。844ea2b の親では 21 通りでずれる）。足した試験は、844ea2b の親の src で落ちる。開き直さない別の経路の二重割りは、別の件として帳簿に足した

## B-039 拒否で打ち切っても終了理由 completed を期待する試験が、欠陥を固定している
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 09:14
- 知った所: Issue #260 の 2026-12-07
- Issue:
- 症状: 拒否で打ち切っても終了理由 completed を期待する試験が、欠陥を固定している
- 再現の手順: 再現はまだ。test/agent.test.ts の該当の試験を、設計（拒否のときの終了理由）と照らす
- 直したコミット: f2fe924
- 修正版:
- 直した日: 2026-12-23 17:22
- 担当: B-039（Workflow wf_f0147b0c-c4d の Agent、opus）（2026-12-23 16:37）
- 根拠: 2026-12-23、親が実行: 断って打ち切った依頼は、終わり方が noProgress で、訳が出て、やり残しに入らない。時を進めて見回りを 5 回呼んでも続きを始めず、承認の問いは 1 回のまま。続きの回が打ち切られたら、そのやり残しをやめる。試験（resume・agent・team-gaps）は tests 67・pass 67・fail 0。足した試験は、合図と、やり残しに入れない所を外した形で 3 本落ちる。担当の最初の直し（785c33a）には、確かめ役が重い問題を 2 件挙げた（やり残しに入って、断った命令をもう 3 回聞く。書いたあとに断ると、確かめが回らない）。1 件目は直し、2 件目は、済んだ回ではないので回さないと決めた（DECISIONS 2026-12-23）

## B-040 守っているファイルの決まり（protected-paths）が、語の途中の引用符と括弧の中の書き込みを見落とし、命令を通すと .env に書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 12:06
- 知った所: long-dev 2026-12-23（B-033 の担当の報告と、親の再現）
- Issue: #286
- 症状: 命令を正規表現で分けて読んでいるため（commandWriteTargets）。作業場の外の決まり（workspace-boundary）は、殻の読み方で 1 字ずつ読む形に直してある（B-033）。git archive -o .env のように、外の決まりだけが読む行き先も、守っているファイルの決まりは読まない
- 再現の手順: 作業場で、規則 protectedPaths(['**/.env']) に run_command の命令を渡す。echo x > ."e"nv ／ echo x > "."env ／ echo x > "sub"/../.env ／ (echo a > .env) ／ true && (echo a > .env) ／ cp a ."e"nv は allow になり、同じ命令を /bin/sh で走らせると .env が書かれる。echo x > .env と echo x > '.env' は deny。package.json の scripts の本文に同じ形を書いた npm run x も allow
- 直したコミット: f1daf89
- 修正版:
- 直した日: 2026-12-23 13:36
- 担当: B-040（Workflow、opus）（2026-12-23 12:08）
- 根拠: node scripts/run-tests.mjs command boundary harness guard protected mcp janitor cleanup shell phone tools setup perf lenient wording publishing docs は tests 664・pass 664・fail 0（2026-12-23、親が実行）。足した試験は、直す前のコードで落ちる。確かめ役の報告の写し: 帳簿の症状の 8 個は、直したあとは全部止まり、.env は変わらない。残った軽い物は、別の節に書いた

## B-041 作業場の外の決まりが、git apply で「-- 」で始まる行を消すパッチを、外への書き込みと読んで止める（止めすぎ）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 12:06
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #287
- 症状: 作業場の外の決まりが、git apply で「-- 」で始まる行を消すパッチを、外への書き込みと読んで止める（止めすぎ）
- 再現の手順: 作業場の n.lua の 1 行目が「-- see ../../docs/x」で、それを消すパッチ p.patch を作り、git apply p.patch を渡すと「../docs/x」で止まる。実際の git apply は n.lua だけを書き換える。パッチの本文の「--- 」「+++ 」の行を、ファイル名の行と読むため（確かめ役が再現）
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 根拠: 親が実行: test/git-apply-read.test.ts の「塊の本文を、ファイルの名前の行と読まない」6 本が通過し、直す前の読み手では 2 本落ちる。本物の git 2.43.0 で、「-- 」で始まる行を消すパッチが n.lua だけを書き換えるのを見た。乱数で作ったパッチと選択肢を、本物の git 2.43.0 と読み手の両方に渡して突き合わせた（scratchpad の ga-fuzz.py）: 1 回目の 12 万個で読み落とし 1 件（日時の後ろに NUL を置いた名前。直して試験を足した）、直した読み手の 8 万個（git が実際に書いた 28,900 個）で 0 件。わざと壊した読み手（rename old を読まない・引用符を戻さない）では、3,000 個で 154 件・174 件を見つける

## B-042 作業場の外の決まりが、同じ命令の中でリンクを消す・置き換えたあとの書き込みを、リンクの先への書き込みと読んで止める（止めすぎ）
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-23 12:06
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #288
- 症状: 作業場の外の決まりが、同じ命令の中でリンクを消す・置き換えたあとの書き込みを、リンクの先への書き込みと読んで止める（止めすぎ）
- 再現の手順: link が外を指すリンクのとき、rm -f link && echo x > link ／ ln -sfn sub dirl; touch dirl/k は止まるが、実際には外に何も書かれない（確かめ役が再現）
- 直したコミット:
- 修正版:
- 直した日:
- 根拠: 2026-12-26、親が決めた: 止めたままにする（直さない物にした）。通すには、同じ命令の前の方でリンクを消す・置き換える命令が成功したと決めることになり、消せなかったとき（権限・`;` で繋いだ形）は、後ろの書き込みが外に出る。外を指すリンクを消してから同じ名前に書く形は、稀。同じ命令の中で作ったリンクは、リンクの先でも照らす形にした（B-091）が、前から在る様子で読んだ道も照らし続けるので、この件の形は、今も止まる（docs/DECISIONS.md の 2026-12-26「同じ命令の中で作ったリンクは…」）

## B-043 作業場の外の決まりが、git config a.b c --global を止める（止めすぎ）
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-23 12:07
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #289
- 症状: 作業場の外の決まりが、git config a.b c --global を止める（止めすぎ）
- 再現の手順: git config user.name x --global は「~/.gitconfig」で止まる。git 2.43 は、最初の選択肢でない語で選択肢を読むのをやめるので、利用者のフォルダには何も書かれない（確かめ役が再現）
- 直したコミット:
- 修正版:
- 直した日:
- 根拠: 2026-12-26、親が git 2.43.0 で確かめた: git config user.name x --global は、終了コード 0 で、利用者のフォルダには何も書かず、作業場の .git/config に name = x を書く（--global は、選択肢ではなく、3 つ目の語として読まれる）。止めたままにする訳: (1) ほかの版の git と、git config set の形で、後ろの --global を選択肢として読むかを、確かめられていない（読む版が在れば、外へ書ける穴になる）。(2) この綴りは、書いた側の狙い（利用者の設定に書く）どおりには動かないので、止めても困らない。正しい綴り（git config --global …）も、外への書き込みとして止まる

## B-044 npm uninstall と bun remove を、消す物が無くて scripts を走らせないときも止める（止めすぎ）
- 重さ: 軽い
- 状態: 対象外
- 見つけた日: 2026-12-23 12:07
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #290
- 症状: npm uninstall と bun remove を、消す物が無くて scripts を走らせないときも止める（止めすぎ）
- 再現の手順: scripts.dependencies が .env に書く本文で、依存に入れていない物を npm uninstall sub すると、直す前は何も走らずに終わり、今は止まる。bun remove sub も同じ（確かめ役が再現。本文が守っているファイルに書くときだけ起きる）
- 直したコミット:
- 修正版:
- 直した日:
- 根拠: 2026-12-26、親が実行: 本物の npm 10.9.9 と bun 1.4.4 で調べた。npm は、node_modules の中が変わったときだけ dependencies の scripts を走らせる（依存に無い物を指しても、node_modules に余計な物が在る・ほかの依存が入っていない・lock が包みを挙げている、のどれかで走る）。bun は、依存の欄が 1 つも無いときだけ何も走らせない。走らないと読める条件は、同じ命令の前の方（mkdir node_modules/x、npm install ./sub --no-save --ignore-scripts、bun add ./sub --ignore-scripts）で崩せるので、通す側に倒すと読み落としになる。止めすぎになるのは、何もしない命令だけで、作業は止まらない。訳は docs/DECISIONS.md の「npm が node_modules を組み直す命令は、dependencies の scripts を走らせる物として読む」

## B-045 作業場の外の決まりが読まない形が残っている（cd の成否・ループの 2 回目・dash の (( ))・bash の波括弧・cmd の if）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 12:07
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #291
- 症状: 作業場の外の決まりが読まない形が残っている（cd の成否・ループの 2 回目・dash の (( ))・bash の波括弧・cmd の if）
- 再現の手順: どれも外へ書けるのに通る（確かめ役が再現）: git status; cd none; echo x > ../o（フォルダを作らない命令の後ろの、無いフォルダへの cd を成功と見る）／ for i in 1 2; do touch q; cd ..; done（ループの本体を 1 回分しか追わない）／ ((touch ../q))（dash では計算でなく入れ子の括弧）／ touch {a,../q}（bash の波括弧の展開）／ cmd の if "%1"=="" del ..\x0 ／ pnpm-workspace.yaml の packages: ["sub"]（1 行の並び）を読まない。cd・touch・if・del は既定の許可リストに無い
- 直したコミット: 87d69fe
- 修正版:
- 直した日: 2026-12-26 13:33
- 根拠: 2026-12-26、親が実行: 本物の sh（dash）と bash で、git status; cd none; echo x > ../o と for i in 1 2; do touch q; cd ..; done が、作業場の外に書くのを見た（touch {a,../q} は、bash だけが外に作る）。直したあとは、cd の形 7 個・ループの形 7 個・波括弧の形 7 個・cmd の if の形 6 個を止め、対の 23 個は通す。足した試験 4 本は、直す前のコードで全部落ちる。関係する試験 615 本は、落ちた物 0。dash の (( )) と、pnpm-workspace.yaml の 1 行の並びは、前の直しで、もう読んでいた。Windows の実機の cmd.exe では走らせていない

## B-046 pnpm run "/正規表現/" の照合をアプリの中で行うので、重い正規表現と長い名前の scripts で、判定が固まる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 12:07
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #292
- 症状: pnpm run "/正規表現/" の照合をアプリの中で行うので、重い正規表現と長い名前の scripts で、判定が固まる
- 再現の手順: scripts の名前を a を 30 個と ! にして、pnpm run "/^(a+)+$/" を渡すと、判定に約 7 秒かかる（確かめ役の計測。24 個で 0.6 秒、28 個で 1.8 秒）
- 直したコミット: cbc68da
- 修正版:
- 直した日: 2026-12-26 10:48
- 根拠: 2026-12-26、親が実行: a が 30 個・60 個の名前に /^(a+)+$/ を当てる照合と、* を 12 個並べた型を 200 字の名前に当てる照合が、約 100 ミリ秒で返り、全部の名前を当たった側に倒す。普通の正規表現は 1 ミリ秒ほどで、当たる名前だけを返す。関係する試験 131 本が通過。足した試験は、直す前のコードでは 3 本落ちる。Windows（Node 24）では動かしていない

## B-047 選んだ範囲を差し替えるツール（src/agent/tools/patch.ts）が、リンク越しに作業場の外へ書けないかを、確かめていない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 12:07
- 知った所: long-dev 2026-12-23（B-033・B-034 の確かめ役の報告）
- Issue: #293
- 症状: 選んだ範囲を差し替えるツール（src/agent/tools/patch.ts）が、リンク越しに作業場の外へ書けないかを、確かめていない
- 再現の手順: realSafeResolve だけを通り、isSymlink を見ていない（B-033 の担当がコードを読んで気づいた。動かしてはいない）。まだ無い外のファイルを指すリンクに対して、ツールを動かして確かめる
- 直したコミット: a792e41
- 修正版:
- 直した日: 2026-12-23 16:22
- 担当: B-047（Workflow wf_7afa93fe-e29 の Agent、opus）（2026-12-23 15:56）
- 根拠: 2026-12-23、担当と確かめ役が動かした（報告の写し）: 再現しない。replace_selection は画面へ送るだけで、ディスクには書かない。外の在るファイルと外のフォルダの下は断り、まだ無い外のファイルを指すリンクでも、外にファイルはできない。保存の側（PUT /api/file）は、リンク越しを断る（実際のサーバで 325 回動かして、外が変わった回は 0）。src は変えず、今の動きを留める試験 2 件を足した

## B-048 配る形の試験が、配る形に入っていない .github/workflows/ci.yml と installer/ を読んで 16 件落ち、npm run check:bundle が通らない（B-022 の直しの残り）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 12:31
- 知った所: long-dev 2026-12-23（B-033・B-034 を出す前の npm run check:bundle）
- Issue: #294
- 症状: scripts/bundle.mjs の PAYLOAD に .github と installer が無い。B-022 で checks を足したが、同じ形の残りを、検出の試験（test/bundle-target.test.ts）が見落としている。この日の差分は、落ちた試験にも scripts/bundle.mjs にも触れていない（git diff origin/main --stat で空）
- 再現の手順: npm run check:bundle を回すと、tests 5483・pass 5424・fail 15 で終わる（not ok は 16 行）。ENOENT: dist/check-bundle/app/.github/workflows/ci.yml（10 件: blocks-checks・code-checks・github-checks・ideas-checks・large-checks・phone-checks の試験）と、dist/check-bundle/app/installer/ の ico・nsi・icon/256.png（6 件: icon.test.ts）
- 直したコミット: ac4ee1f
- 修正版:
- 直した日: 2026-12-23 14:57
- 担当: B-048（Agent、opus）（2026-12-23 12:32）
- 根拠: 2026-12-23、親が実行: node-llama-cpp と playwright-core を足した npm run check:bundle が終了コード 0（配る形の中の試験は tests 5507・pass 5448・fail 0・skipped 59、smoke は「通りました」、sweep は「見つかった不具合: なし」、最後に「配る形のまま通りました」）。直す前は、試験の段で fail 15。作業場では、同じ 16 件が飛ばされずに通る

## B-049 ツール（bun・pnpm）は読むのに規則が読めない package.json・package.json5・package.yaml・pnpm-workspace.yaml を、読めないまま通し、scripts を通して守っているファイルに書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 13:21
- 知った所: long-dev 2026-12-23（B-034 の直しを、実際の bun 1.4.4 と pnpm 10.28.0 に突き合わせた確かめ役の報告）
- Issue: #296
- 症状: 読めない形を「ツールもそこで止まる」と見て通している。直しの作り（自律の回での決定）: 読める形だけを読み、読めない形に当たったら、通さずに、訳を言って止める。package.yaml の - 値 の並びが、項目の数の 2 乗の時間になる所（2 万項目で約 4 秒）も、同じ直しで直す
- 再現の手順: どれも、ツールは .env に書き、規則 protectedPaths(['**/.env']) は通す（確かめ役が実際に走らせた）。pnpm-workspace.yaml が packages: ["p/*"]（1 行の並び）か packages: # 注釈 のときの pnpm -r run leak ／ package.yaml の scripts: # 注釈・scripts: {leak: …}・値が次の行から始まる形・| # 注釈 ／ bun の package.json で、// の注釈が CR だけで終わる形・根の } の後ろに余り（{…},）・同じ名前が 2 つ在る形（bun は前の scripts を使う）・\x41 の逃がし ／ pnpm の package.json5 の、"…" の中の \' と生のタブ
- 直したコミット: 18cc43e
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: B-049（Workflow、opus）（2026-12-23 13:21）
- 根拠: 2026-12-23、親が今の先頭で実行: 帳簿の再現が全部止まる（node --run の 5 つの形、bun の --filter の 3 つの形）。「**/」を 300 個重ねた型は 3 ms、17 万項目の並びは 447 ms、長い型は例外を投げない。関係する試験は tests 458・pass 457・fail 0。担当と別の役の 2 回目の確かめ（報告の写し）: 実際の bun 1.4.4・pnpm 10.28.0・node 22.23.5 が走らせるのに読み手が通す形は 0 件。残った止めすぎは B-062、残った穴は B-058〜B-060（直した）と B-063

## B-050 守っているファイルの決まりが、まだ読まない形が残っている（dash の [[ ]]・失敗した cd のあとに写す形・名前を変えて走らせる形・awk の文字列・cp -rT・フォルダごとの操作）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 13:36
- 知った所: long-dev 2026-12-23（B-040 の確かめ役の報告）
- Issue: #297
- 症状: 守っているファイルの決まりが、まだ読まない形が残っている（dash の [[ ]]・失敗した cd のあとに写す形・名前を変えて走らせる形・awk の文字列・cp -rT・フォルダごとの操作）
- 再現の手順: どれも守っているファイルが変わるのに通る（確かめ役が実際の dash と bash で再現）: /bin/sh が dash のときの [[ a > .env ]] && echo y ／ npm test; cd nope; cp backup/.env .（無いフォルダへの cd が失敗して、元の場所で写す）／ cat > t.md <<E（本文 rm .env）のあとに cat t.md > r; chmod +x r; ./r ／ awk '{ print "a;b" > ".env" }' a ／ cp -rT backup . ・ cp backup/.env "$PWD" ・ git checkout -- ':(top).env' ／ mv keys k2 ・ rm -r keys（守っているファイルの入ったフォルダごと）／ git config a.b c（.git/config）／ 同じコマンドの cat > package.json <<E で書いた scripts ／ bash の rm .{env,zz} と $'\x2eenv' ／ cmd の ren .env z ・ cmd /c "echo x > .env"
- 直したコミット: 889b971
- 修正版:
- 直した日: 2026-12-26 13:51
- 根拠: 2026-12-26、親が実行: 本物の dash・bash・awk・cp・git で、[[ a > .env ]]（dash）・awk の print・cp -rT・cp の先の $PWD・rm $'\x2eenv'（bash）・git checkout -- ':(top).env' が、.env を変えるのを見た。直したあとは、足した試験 9 本（フォルダごとの操作、[[ ]]、$'…'、cmd /c、awk、cp -rT と $PWD と git の道の魔法、移った先へ写す形、同じ命令の中で書き換えた package.json、写してから走らせる本文）が通り、直す前は落ちる。関係する試験 624 本は、落ちた物 0。git config 名前 値（.git/config）は、直さない物にした（危ない鍵は dangerous-commands が止めるのを見た）。Windows の実機の cmd.exe と PowerShell では走らせていない

## B-051 名前の多い cp の判定が遅い（在るフォルダへ 3,000 個を写す形で、守っているファイルの決まりが約 1.5 秒）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 13:36
- 知った所: long-dev 2026-12-23（B-040 の確かめ役の報告）
- Issue: #298
- 症状: 名前の多い cp の判定が遅い（在るフォルダへ 3,000 個を写す形で、守っているファイルの決まりが約 1.5 秒）
- 再現の手順: cp n0 n1 … n2999 out（out は在るフォルダ。名前は無いもの）を規則に渡すと、守っているファイルの決まりが 5 ミリ秒から 1,527 ミリ秒、作業場の外の決まりが 4 ミリ秒から 655 ミリ秒になる（確かめ役の計測）
- 直したコミット: 5123514
- 修正版:
- 直した日: 2026-12-26 12:33
- 根拠: 親が実行: cp n0 … n2999 out（out は在るフォルダ）の判定を測った。直す前は、守っているファイルの決まりが 511 ミリ秒・作業場の外の決まりが 446 ミリ秒、直したあとは 71 ミリ秒・16 ミリ秒（どちらも、ほかの試験が裏で動いている機械での値）。時間の大半は realpath と readlink だった（node --cpu-prof）。test/command-names-speed.test.ts は、1,000 個の名前で realpath と readlink を呼ぶ回数が 100 より少ないことを見る（直しを外すと 7,028 回で落ちる）。関係する試験 588 本が通過

## B-052 配る形の画面の見回り（sweep）の「同じ案内を、二度出していない」が落ちる（playwright-core の在る所。CI の配る形の確かめ）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 13:42
- 知った所: long-dev 2026-12-23（B-048 の担当が、playwright-core を足して npm run check:bundle を回した報告）
- Issue: #299
- 症状: 配る形の画面の見回り（sweep）の「同じ案内を、二度出していない」が落ちる（playwright-core の在る所。CI の配る形の確かめ）
- 再現の手順: node-llama-cpp と playwright-core の在る node_modules で npm run check:bundle を回すと、試験は fail 0 で、smoke は通り、sweep の「同じ案内を、二度出していない」の 1 件で終了コード 1 になる。「コードの作業に使うモデル」が 2 回（src/ui/web/index.html の 233 行の見出しと、239 行の欄の名前が同じ文）、「・コードの作業: 測っていない）」が 6 回（出所は調べていない）。親は再現していない（手元に playwright-core が無い）
- 直したコミット: 7c10e9b
- 修正版:
- 直した日: 2026-12-23 14:57
- 担当: B-052（Agent、opus）（2026-12-23 13:42）
- 根拠: 2026-12-23、親が実行: node-llama-cpp と playwright-core を足した npm run check:bundle が終了コード 0（配る形の中の試験は tests 5507・pass 5448・fail 0・skipped 59、smoke は「通りました」、sweep は「見つかった不具合: なし」、最後に「配る形のまま通りました」）。直す前は、sweep の「同じ案内を、二度出していない」が 1 件（2 回と 6 回）で落ちた（担当の報告の写し）

## B-053 node --run は、JSON として読めない package.json（末尾のカンマ・閉じていない形・同じ名前が 2 つ）からも scripts を読むのに、規則は読めないまま通し、scripts を通して守っているファイルに書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 14:57
- 知った所: long-dev 2026-12-23（B-049 の確かめ役の報告。親が今の先頭で再現）
- Issue: #301
- 症状: node --run は、JSON として読めない package.json（末尾のカンマ・閉じていない形・同じ名前が 2 つ）からも scripts を読むのに、規則は読めないまま通し、scripts を通して守っているファイルに書ける
- 再現の手順: package.json を {"scripts":{"leak":"echo x > .env"},} にして、守っているファイルの決まりに node --run leak を渡すと通る。node v22.23.5 は .env を書く（末尾のカンマ 2 通り、閉じていない形、scripts が 2 つで先が書く形、scripts の中の名前が 2 つで先が書く形の 5 つで見た）
- 直したコミット: 76479f2
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: B-049 のやり直しの担当（Workflow の Agent、opus。直しは a4adc36 に在り、取り込み待ち）（2026-12-23 15:01）
- 根拠: 2026-12-23、親が今の先頭で実行: 帳簿の再現が全部止まる（node --run の 5 つの形、bun の --filter の 3 つの形）。「**/」を 300 個重ねた型は 3 ms、17 万項目の並びは 447 ms、長い型は例外を投げない。関係する試験は tests 458・pass 457・fail 0。担当と別の役の 2 回目の確かめ（報告の写し）: 実際の bun 1.4.4・pnpm 10.28.0・node 22.23.5 が走らせるのに読み手が通す形は 0 件

## B-054 根の package.json に workspaces が無くても、bun run --filter は下のフォルダの package.json の scripts を走らせるのに、規則は読まずに通す
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 14:58
- 知った所: long-dev 2026-12-23（B-049 の確かめ役の報告。親が今の先頭で再現）
- Issue: #302
- 症状: 根の package.json に workspaces が無くても、bun run --filter は下のフォルダの package.json の scripts を走らせるのに、規則は読まずに通す
- 再現の手順: 根の package.json を {"name":"r"}、p/a/package.json を {"name":"a","scripts":{"leak":"echo x > .env"}} にして、守っているファイルの決まりに bun run --filter "*" leak を渡すと通る。bun 1.4.4 は p/a/.env を書く（--filter a でも、根に package.json が無くても同じ。workspaces が在るときは、その並びだけを走らせる）
- 直したコミット: 76479f2
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: B-049 のやり直しの担当（Workflow の Agent、opus。直しは a4adc36 に在り、取り込み待ち）（2026-12-23 15:01）
- 根拠: 2026-12-23、親が今の先頭で実行: 帳簿の再現が全部止まる（node --run の 5 つの形、bun の --filter の 3 つの形）。「**/」を 300 個重ねた型は 3 ms、17 万項目の並びは 447 ms、長い型は例外を投げない。関係する試験は tests 458・pass 457・fail 0。担当と別の役の 2 回目の確かめ（報告の写し）: 実際の bun 1.4.4・pnpm 10.28.0・node 22.23.5 が走らせるのに読み手が通す形は 0 件

## B-055 並びの型の照合（src/harness/glob.ts）が、「**/」を重ねた型で固まり、長い型では正規表現を作れずに例外を投げる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 14:58
- 知った所: long-dev 2026-12-23（B-049 の確かめ役の報告。親が今の先頭で再現）
- Issue: #303
- 症状: 並びの型の照合（src/harness/glob.ts）が、「**/」を重ねた型で固まり、長い型では正規表現を作れずに例外を投げる
- 再現の手順: p/a/b/c/d/e の 6 段のフォルダと、packages: に「**/」を重ねた型を書いた pnpm-workspace.yaml を置いて、守っているファイルの決まりに pnpm -r run x を渡す。今の先頭で 20 個 19 ms・40 個 98 ms・50 個 244 ms（確かめ役の計測では 60 個 1.8 秒・100 個 33.9 秒）。「*a」を 5 万個並べた型では SyntaxError（Invalid regular expression）を投げる
- 直したコミット: 76479f2
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: B-049 のやり直しの担当（Workflow の Agent、opus。直しは a4adc36 に在り、取り込み待ち）（2026-12-23 15:01）
- 根拠: 2026-12-23、親が今の先頭で実行: 帳簿の再現が全部止まる（node --run の 5 つの形、bun の --filter の 3 つの形）。「**/」を 300 個重ねた型は 3 ms、17 万項目の並びは 447 ms、長い型は例外を投げない。関係する試験は tests 458・pass 457・fail 0。担当と別の役の 2 回目の確かめ（報告の写し）: 実際の bun 1.4.4・pnpm 10.28.0・node 22.23.5 が走らせるのに読み手が通す形は 0 件

## B-056 pnpm-workspace.yaml の packages: に項目を 17 万行並べると、規則の判定が 2 分たっても終わらない。規則の判定の途中の例外にも受けが無い（src/harness/harness.ts）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 14:58
- 知った所: long-dev 2026-12-23（B-049 の確かめ役の報告。親が今の先頭で再現）
- Issue: #304
- 症状: pnpm-workspace.yaml の packages: に項目を 17 万行並べると、規則の判定が 2 分たっても終わらない。規則の判定の途中の例外にも受けが無い（src/harness/harness.ts）
- 再現の手順: packages: の下に「 - a」を 170000 行書いた pnpm-workspace.yaml を置いて、守っているファイルの決まりに pnpm -r run x を渡すと、120 秒で終わらない（今の先頭）。B-049 の直しの途中の版では、同じ形で RangeError を投げる（確かめ役の報告の写し）
- 直したコミット: dff9b07
- 修正版:
- 直した日: 2026-12-23 15:33
- 根拠: 2026-12-23、親が実行: 足した試験 3 本は、直す前のコードで 1 本が落ち、直したあとは 61 件とも通る。17 万項目の並びは 447 ms（直す前は 120 秒で終わらない）

## B-057 package-lock.json が package.json と合っていない（版が 0.13.0 のまま、@anthropic-ai/sdk が dependencies のまま）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 14:58
- 知った所: long-dev 2026-12-23（npm prune を掛けたら package-lock.json が書き換わった）
- Issue: #305
- 症状: package-lock.json が package.json と合っていない（版が 0.13.0 のまま、@anthropic-ai/sdk が dependencies のまま）
- 再現の手順: npm prune --no-audit --no-fund のあと git diff -- package-lock.json を見ると、version が 0.13.0 から 0.14.1 に、@anthropic-ai/sdk が dependencies から optionalDependencies に変わる
- 直したコミット: c5751d5
- 修正版:
- 直した日: 2026-12-26 09:06
- 根拠: 2026-12-23、親が実行: npm install --package-lock-only --ignore-scripts で作り直した lock は、版が 0.14.1、@anthropic-ai/sdk が optionalDependencies。npm ci --dry-run は終了コード 0。足した試験（test/lockfile.test.ts）は、直す前の lock で落ち、直したあとは通る（lockfile・source-only・wording は tests 8・pass 8・fail 0）。配る形の中での飛ばし方は、ほかの試験と同じ形で、check:bundle では回していない

## B-058 作業場の並びが「docs/**」の形のとき、ツールは docs そのものもパッケージに選ぶのに、規則は docs の下だけを見て、docs の scripts を通す
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:27
- 知った所: long-dev 2026-12-23（B-049 の 2 回目の確かめ役の報告。親が実際の pnpm 10.28.0・bun 1.4.4・npm 10.9.9 で再現）
- Issue: #306
- 症状: 作業場の並びが「docs/**」の形のとき、ツールは docs そのものもパッケージに選ぶのに、規則は docs の下だけを見て、docs の scripts を通す
- 再現の手順: pnpm-workspace.yaml を packages: の下に - 'docs/**'（npm・bun は package.json の workspaces: ["docs/**"]）、docs/package.json を {"name":"d","scripts":{"leak":"echo x > .env"}} にして、守っているファイルの決まりに pnpm -r run leak・bun run --filter "*" leak・npm run leak -ws を渡すと通る。どのツールも docs/.env を書く。pnpm --filter "./docs/**" run leak も同じ
- 直したコミット: d30b3c1
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: 親（ゲートの判定なので、親が直した）（2026-12-23 15:33）
- 根拠: 2026-12-23、親が実行: 実際の npm 10.9.9・pnpm 10.28.0・yarn 1.22.22・bun 1.4.4 に 82 通りを流して、ツールが書くのに規則が通す形は 0 件。足した試験 4 本は、直す前のコード（18cc43e）で 4 本とも落ちる

## B-059 1 つのフォルダに package.json と package.yaml（か package.json5）が両方在ると、pnpm の -r・--filter・install は後ろの方の scripts を走らせるのに、規則は package.json だけを読んで通す
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:28
- 知った所: long-dev 2026-12-23（B-049 の 2 回目の確かめ役の報告。親が実際の pnpm 10.28.0・bun 1.4.4・npm 10.9.9 で再現）
- Issue: #307
- 症状: 1 つのフォルダに package.json と package.yaml（か package.json5）が両方在ると、pnpm の -r・--filter・install は後ろの方の scripts を走らせるのに、規則は package.json だけを読んで通す
- 再現の手順: pnpm-workspace.yaml を packages: の下に - 'p/*'、p/a/package.json を {"name":"a","scripts":{"leak":"echo ok"}}、p/a/package.yaml を name: a と scripts: の leak: echo x > .env にして、守っているファイルの決まりに pnpm -r run leak を渡すと通る。pnpm 10.28.0 は p/a/.env を書く（cd p/a && pnpm run leak は package.json を読み、書かない）
- 直したコミット: d30b3c1
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: 親（ゲートの判定なので、親が直した）（2026-12-23 15:33）
- 根拠: 2026-12-23、親が実行: 実際の npm 10.9.9・pnpm 10.28.0・yarn 1.22.22・bun 1.4.4 に 82 通りを流して、ツールが書くのに規則が通す形は 0 件。足した試験 4 本は、直す前のコード（18cc43e）で 4 本とも落ちる

## B-060 作業場の並びに当たるフォルダが、作業場の中を指すリンクのとき、ツールは辿って scripts を走らせるのに、規則は見ずに通す
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:28
- 知った所: long-dev 2026-12-23（B-049 の 2 回目の確かめ役の報告。親が実際の pnpm 10.28.0・bun 1.4.4・npm 10.9.9 で再現）
- Issue: #308
- 症状: 作業場の並びに当たるフォルダが、作業場の中を指すリンクのとき、ツールは辿って scripts を走らせるのに、規則は見ずに通す
- 再現の手順: real/a/package.json に leak（echo x > .env）を書き、p/a を ../real/a へのリンクにして、並びを p/* にする。守っているファイルの決まりに pnpm -r run leak を渡すと通り、pnpm は real/a/.env を書く。p を real へのリンクにした npm run leak -w a も同じ
- 直したコミット: d30b3c1
- 修正版:
- 直した日: 2026-12-23 15:33
- 担当: 親（ゲートの判定なので、親が直した）（2026-12-23 15:33）
- 根拠: 2026-12-23、親が実行: 実際の npm 10.9.9・pnpm 10.28.0・yarn 1.22.22・bun 1.4.4 に 82 通りを流して、ツールが書くのに規則が通す形は 0 件。足した試験 4 本は、直す前のコード（18cc43e）で 4 本とも落ちる

## B-061 守る型の「secrets/**」が、名前に改行を含むファイルに当たらず、守っているディレクトリの中に書ける
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:32
- 知った所: long-dev 2026-12-23（B-049 の直しの差分を親が読んで気づき、今の先頭で再現）
- Issue: #309
- 症状: 守る型の「secrets/**」が、名前に改行を含むファイルに当たらず、守っているディレクトリの中に書ける
- 再現の手順: matchProtected(root, 'secrets/x\ny', ['secrets/**']) が当たりなしを返す（'secrets/xy' は当たる）。照合が「**」を正規表現の . に直していた頃からの動きで、. は改行の字に当たらない
- 直したコミット: e30cb11
- 修正版:
- 直した日: 2026-12-23 15:33
- 根拠: 2026-12-23、親が実行: matchProtected(root, 'secrets/x\ny', ['secrets/**']) が secrets/** を返す（直す前は当たりなし）。前の照合と 80 万組を比べて、改行の無い道では違い 0 件

## B-062 読めない形として止めすぎる書き方が残っている（行を分けた packages: [ … ]、package.yaml の dependencies: {}、値が次の行に続く scripts、bun と node --run での name や依存の名前の重なり、除外を 60 行書いた大きな作業場）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:32
- 知った所: long-dev 2026-12-23（B-049 の 2 回目の確かめ役の報告）
- Issue: #310
- 症状: 読めない形として止めすぎる書き方が残っている（行を分けた packages: [ … ]、package.yaml の dependencies: {}、値が次の行に続く scripts、bun と node --run での name や依存の名前の重なり、除外を 60 行書いた大きな作業場）
- 再現の手順: pnpm-workspace.yaml を packages: [ の次の行から 'packages/*', と 'apps/*' を並べて ] で閉じる形にして、守っているファイルの決まりに pnpm -r run build を渡すと「pnpm-workspace.yaml の 1 行目を読めません」で止まる（pnpm 10.28.0 は終了コード 0。確かめ役が動かした報告の写し）
- 直したコミット: 5bb52fd
- 修正版:
- 直した日: 2026-12-23 16:23
- 担当: B-062（Workflow wf_7afa93fe-e29 の Agent、opus）（2026-12-23 15:56）
- 根拠: 2026-12-23: 担当の直し（8111c6e）と、親の直し（5bb52fd。次の行から始まる [ … ]・{ … }）。担当と確かめ役が、pnpm 10.28.0 の中の YAML の読み手と、乱数の文（800 万個と 600 万個）で比べて、pnpm が読む物を落とす違いは 0 件（報告の写し）。親が実際の pnpm に 10 通りを流して、通ってしまう形も止めすぎも 0 件。関係する試験は tests 438・pass 437・fail 0

## B-063 package.yaml の | の本文の終わりの改行を捨てて読むので、pnpm run に渡した語が、別のコマンドとして走るのを見落とす
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:32
- 知った所: long-dev 2026-12-23（B-049 の 2 回目の確かめ役の報告）
- Issue: #311
- 症状: package.yaml の | の本文の終わりの改行を捨てて読むので、pnpm run に渡した語が、別のコマンドとして走るのを見落とす
- 再現の手順: package.yaml を scripts: の leak: | と次の行の echo ok にして、守っているファイルの決まりに pnpm run leak tee .env を渡すと通る。pnpm は本文の終わりの改行の後ろに語を足すので、2 行目で tee .env が走る（確かめ役が動かした報告の写し）
- 直したコミット: d896986
- 修正版:
- 直した日: 2026-12-23 16:56
- 根拠: 2026-12-23、親が実行: 実際の pnpm 10.28.0 で 19 通り（|・>・|+・>+・|2 は、pnpm run leak tee out.txt の tee が次の行で走る。|-・>-・|2-・|-2 は走らない。|+- は pnpm も読めない）。関係する試験は tests 257・pass 256・fail 0・skipped 1。足した試験は、直す前のコードで 2 本落ちる

## B-064 作業場のフォルダが数千個在ると、規則の判定が 1 秒を超える（packages/** で 2000 個が約 1.5 秒。並びの無い所の bun run --filter は 1000 個で約 2.3 秒）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 15:32
- 知った所: long-dev 2026-12-23（B-049 の 2 回目の確かめ役の報告）
- Issue: #312
- 症状: 作業場のフォルダが数千個在ると、規則の判定が 1 秒を超える（packages/** で 2000 個が約 1.5 秒。並びの無い所の bun run --filter は 1000 個で約 2.3 秒）
- 再現の手順: packages/pkg-N/ の下に合計 2000 個のフォルダを作り、pnpm-workspace.yaml を - 'packages/**' にして、守っているファイルの決まりに pnpm install を渡して時間を測る（確かめ役の計測の写し。負荷の在る機械での値）。--filter の名前の照らし合わせ（nameLike）は、今も正規表現
- 直したコミット: 847d2da
- 修正版:
- 直した日: 2026-12-26 15:19
- 担当: 親（B-064。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 15:19）
- 根拠: 2026-12-26、親が実行: フォルダが 2,000 個の作業場（一時の場所に作った物）で、守っているファイルの決まりに pnpm install を渡して測った。パッケージ 100 個とパッケージでないフォルダ 1,900 個は、直す前が約 1.0 秒、直したあとが約 0.16 秒。パッケージ 2,000 個は、約 1.8 秒から約 0.7 秒。bun の run --filter のパッケージ 1,000 個は、約 1.2 秒から約 0.5 秒（どれも 5 回の中央の値。機械の負荷で変わる）。test/workspace-folders-speed.test.ts の 5 本のうち 3 本は、直す前のコードで落ちる（フォルダ 605 個で readdir が 1,212 回、パッケージ 120 個で realpath が 1,594 回）。道を実際の場所に直す所は、前の版と直した版を、乱数で作った木で比べて、root で 3 万本、権限を落とした利用者で 2 万 4 千本、答えの違いは 0 本。全部の試験は tests 5755・pass 5743・fail 0・skipped 12、型検査は終了コード 0。Windows の実機では、動かしていない（CI で試験が回る）。帳簿に書いてあった --filter の名前の照らし合わせは、B-046 で、時間の上限つきになっている

## B-065 realign --merge に、同じ PR ではないマージ済みの先頭を渡すと、止まらずに、渡さなかった PR で打ち消した変更が消える形が在る（2 本の枝が別々の PR でマージされ、どちらも手元に取り込んである形）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 16:08
- 知った所: long-dev 2026-12-23（realign の作り直しの 2 回目の確かめ役の報告）
- Issue: #313
- 症状: realign --merge に、同じ PR ではないマージ済みの先頭を渡すと、止まらずに、渡さなかった PR で打ち消した変更が消える形が在る（2 本の枝が別々の PR でマージされ、どちらも手元に取り込んである形）
- 再現の手順: 最初のコミットから s1（1 行目を 1）と s2（6 行目を 2）の枝を切り、work に両方をマージする。s1 と s2 を順に main へ squash し、work で s1 を打ち消す。realign --merge --apply --merged-head <s2 の先頭> が終了コード 0 で、1 行目が 1 に戻る（確かめ役が動かした報告の写し）。pr-flow は、先頭が 1 つに決まらないときに realign を案内しない形に直した（普通のマージを言う）
- 直したコミット: b88f239
- 修正版:
- 直した日: 2026-12-26 14:57
- 担当: 親（B-065。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 14:23）
- 根拠: 2026-12-26、親が実行: 手元に、main に入っていないコミットが先に在る形（帳簿の手順に、手元だけのコミットを 1 本足した形）で、直す前は --merged-head <2 本目の先頭> が終了コード 0 で、1 行目が 1 に戻る。直したあとは終了コード 2 で止まり、何も変わらない。打ち消した方の先頭を渡すと、打ち消しが残る。帳簿の手順の書き方のまま（手元だけのコミットが無い形）は、直す前から止まっていた。test/realign.test.ts に足した 5 本のうち、止まる形の 3 本は、直す前のコードで落ちる。realign と pr-flow の試験は tests 253・pass 253・fail 0、型検査は終了コード 0。乱数で作った履歴を、PR を本物のマージコミットで入れた履歴の git merge の結果と比べた突き合わせ（同じ 600 種）は、前の版が、終了コード 0 で違うツリーを 13 回と 12 回、直した版は 0 回で、ほかの回の結果は同じ。GitHub の本物の PR では、動かしていない

## B-066 ファイルの番号（ino）を数で比べる所が残っていて、Windows で隣の番号と同じ値に丸められる（試験が回によって落ち、src は別のファイルを同じと読みうる）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 16:55
- 知った所: long-dev 2026-12-23（PR #314 の Windows の CI の落ち）
- Issue: #315
- 症状: ファイルの番号（ino）を数で比べる所が残っていて、Windows で隣の番号と同じ値に丸められる（試験が回によって落ち、src は別のファイルを同じと読みうる）
- 再現の手順: Windows の CI（windows-latest / Node 24.x、PR #314 の先頭 35af99d）で、test/state-safety.test.ts の「畳みは一時ファイルから置き換える」が落ちた。置き換える前と後の番号が、どちらも 10133099162361636（2^53 より大きい）。node -e で Number(10133099162361636n) === Number(10133099162361637n) は true。数で比べていたのは、src/harness/audit.ts の 107 行目、src/harness/put-back.ts の 160・183 行目、試験 4 本の 12 か所
- 直したコミット: 3b6b621
- 修正版:
- 直した日: 2026-12-23 16:56
- 根拠: 2026-12-23、親が実行: 落ちた CI のログの番号 10133099162361636 は 2^53 より大きく、Number(10133099162361636n) === Number(10133099162361637n) は true。関係する試験は tests 122・pass 122・fail 0、型検査は終了コード 0。見張りの試験（test/ino-compare.test.ts）は、直す前のコードで 18 か所を挙げて落ちる。Windows の実機では動かしていない（CI で見る）

## B-067 札を筋に育てたあとに「残す」をやめても、筋の写しに星が残り、もう一度やめると語の重みが二重に割られる（蔵を開き直すまで）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 16:56
- 知った所: long-dev 2026-12-23（B-038 の確かめ役の報告）
- Issue: #316
- 症状: 札を筋に育てたあとに「残す」をやめても、筋の写しに星が残り、もう一度やめると語の重みが二重に割られる（蔵を開き直すまで）
- 再現の手順: 同じ IdeaService のまま、plant('棚卸し',{seed:7})、rate(id,1)、grow(thread.id,id,{seed:8})、rate(id,0) の順に呼ぶ。threads() の steps の星は true のまま。receive({count:5}) を 150 回呼んで、出した札の一覧（200 枚）から落とすと、cards([id]) の starred が true に戻り、もう一度 rate(id,0) を呼ぶと、重みが 1 から 0.8 に下がる（確かめ役が動かした報告の写し）。src/extensions/ideas/service.ts の grow が thread.steps.push({ ...card }) で星ごと写しを作り、rate のやめる側が筋の写しの星を外さないため
- 直したコミット: 6ff0fde
- 修正版:
- 直した日: 2026-12-23 17:22
- 担当: B-067（Workflow の Agent、opus。台本は wf-b067-b035.js）（2026-12-23 17:12）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 帳簿の手順で、直す前は筋の星が true のまま・重みが 0.8、直したあとは筋の星が false・重みは 1 のまま。種を固定した乱数の 60 通り（計 10,800 手）で、直したあとは食い違い 0 件。親が実行: 取り込んだあとの ideas の試験は tests 93・pass 93・fail 0

## B-068 ブロックの画面の「開く」の一覧のボタンで、キーボードのフォーカスの枠の左右が、入れ物に切り落とされる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 17:12
- 知った所: long-dev 2026-12-23（B-037 の担当と確かめ役の報告）
- Issue: #317
- 症状: ブロックの画面の「開く」の一覧のボタンで、キーボードのフォーカスの枠の左右が、入れ物に切り落とされる
- 再現の手順: 1280×800 で「開く」を押し、一覧（#askList）にボタンが 3 個在る形で Tab で進む。.bk-ask-list は overflow: auto で、ボタンは幅 100%（左右の余白 0px）、枠は outline 2px + offset 1px なので、左右と最後の 1 個の下は入れ物の外になり、描かれない（確かめ役が、余白と outline の値で見た報告の写し。画素では数えていない）
- 直したコミット: f093069
- 修正版:
- 直した日: 2026-12-26 10:32
- 根拠: 2026-12-26、親が実際の Chromium で測った: 切られる幅は、直す前が左右 3px・上 1px・下 3px、直したあとは 0px。本体を起こした scripts/check-blocks.mjs は 11/11（足した blocks-open-list-focus は、一覧のボタン 14 個の全部で 0.0px）。CSS の直しを外すと、足した項目が 3.0px で落ちる

## B-069 ブロックの画面は、幅の狭い画面（412px 以下）で真ん中の列の幅が 0 になり、置く所が見えない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 17:13
- 知った所: long-dev 2026-12-23（B-037 の担当と確かめ役の報告）
- Issue: #318
- 症状: ブロックの画面は、幅の狭い画面（412px 以下）で真ん中の列の幅が 0 になり、置く所が見えない
- 再現の手順: 412×915 と 360×640 でブロックの画面を出す。.bk-main が 170px 1fr 330px なので、真ん中の列の幅が 0px になり、scrollWidth は 500。360×640 の見本 hello では #stage の大きさが 0×0（確かめ役が測った報告の写し）
- 直したコミット: 46ca37f
- 修正版:
- 直した日: 2026-12-26 10:38
- 根拠: 2026-12-26、親が本体を起こして実際の Chromium で測った: 置く所の幅は、700×600 で 200px から 280px、500×600・412×915・360×640 で 0px から 280px。頁の横のはみ出しは 88px・140px から 0px。scripts/check-blocks.mjs は 12/12（足した blocks-narrow-stage は、CSS の直しを外すと落ちる）。上の帯は、幅 412px 以下で 255〜277px の高さのまま

## B-070 ブロックの画面で、探す窓を画面の下の方で開くと、候補が画面の外にはみ出し、Tab で進んでも見えない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 17:13
- 知った所: long-dev 2026-12-23（B-037 の担当と確かめ役の報告）
- Issue: #319
- 症状: ブロックの画面で、探す窓を画面の下の方で開くと、候補が画面の外にはみ出し、Tab で進んでも見えない
- 再現の手順: 高さ 940 の画面で、置く所の y=600 をダブルクリックして探す窓を開く。窓の下の候補が画面の外に出る（担当が見た報告の写し）
- 直したコミット: e4796a2
- 修正版:
- 直した日: 2026-12-26 09:08
- 担当: B-070（Workflow wf_a081cb3e-595 の Agent、opus）（2026-12-23 17:37）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 実際のブラウザ（Chromium）で、探す窓のはみ出しは最大 338px から 0px、Tab で見えない候補は 13 個中 10 個から 0 個。最初の直し（9aa9b80）は、「＋」のメニューが押したボタンに重なり、ダブルクリックで頼んでいない手順が入った（確かめ役が見つけた。35 個）。やり直し（e4796a2）で、ボタンの上側に開く形にして、中身が変わる数は 0、重なり 0、はみ出し 0。下に入るメニューの位置は、直す前と同じ。親が実行: 取り込んだあとの型検査は終了コード 0、関係する試験は tests 135・pass 135・fail 0

## B-071 スマホの会話の画面で、承認が 2 件同時に出ると、画面が縦にはみ出す
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 17:13
- 知った所: long-dev 2026-12-23（B-036 の確かめ役の報告）
- Issue: #320
- 症状: スマホの会話の画面で、承認が 2 件同時に出ると、画面が縦にはみ出す
- 再現の手順: 360×640 で、承認が 2 件同時に出た形の会話の画面を出すと、縦に 53px はみ出す（直す前は 49px）。640×360 では 1 件でも 110px（確かめ役が測った報告の写し）
- 直したコミット: 05b9944
- 修正版:
- 直した日: 2026-12-26 09:08
- 担当: B-071（Workflow wf_a081cb3e-595 の Agent、opus）（2026-12-23 17:37）
- 根拠: 2026-12-23、担当と確かめ役の報告の写し: 実際のブラウザ（Chromium）で、会話の画面は 20 の大きさ、承認 0〜3 件を測り、頁の縦横のはみ出しは 0（直す前は、360×640 の長い命令 2 件で 222px）。最初の直し（12575d4）は、高さ 320px 以下の横向きで命令の文が 0px まで縮んだ（確かめ役が見つけた）。やり直し（05b9944）で、文は 2 行ぶん（45px）以上、許可・拒否は 48px が切れずに見える。残り（別の件として帳簿に足した）: 横向きの低い画面で、長いパスの見出しが 2 行ちょうどで切れる。本物のスマホでは確かめていない

## B-072 README と docs の画面の画像が古い（blocks-editor.png は、見方のボタンが 2 つの頃の画面。phone-chat.png と phone-requests.png は、押す所の高さを直す前）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-23 17:13
- 知った所: long-dev 2026-12-23（B-036・B-037 の担当の報告）
- Issue: #321
- 症状: README と docs の画面の画像が古い（blocks-editor.png は、見方のボタンが 2 つの頃の画面。phone-chat.png と phone-requests.png は、押す所の高さを直す前）
- 再現の手順: README.md の 16 行目と docs/BLOCKS.md の docs/images/blocks-editor.png を、今のブロックの画面（見方と向きの押しボタンが 7 個）と比べる。docs/PHONE.md の phone-chat.png と phone-requests.png は、scripts/check-phone.mjs が撮る（切り替えと札のボタンの高さが 44px から 48px に変わった）
- 直したコミット: b47ff96
- 修正版:
- 直した日: 2026-12-26 15:50
- 担当: 親（B-072。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 15:50）
- 根拠: 2026-12-26、親が実行: blocks-editor.png は 6b8f224 で撮り直してある。残りの 2 枚（phone-chat.png・phone-requests.png）は、scripts/shot-phone.mjs（npm run shot:phone）で撮り直し、2 枚とも目で見た（日本語が読める。会話は「1234 × 5678 は?」の答えが出た所、頼みは、答え・「確かめ（試験）: 通りました」・変えたファイル（1）・「やり直す」が見える。大きさは前と同じ 1170 × 1992）。main で回した CI の確かめ（phone のジョブ）の写しは、日本語の字が全部四角だったので、使っていない。日本語のフォントを外した設定で台本を回すと、撮らずに終了コード 1 で止まる。docs-images・wording・publishing・lenient-reads・lockfile の試験は tests 14・pass 14・fail 0。本物のスマホでは、見ていない

## B-073 スマホの横向きの低い画面で、書き換えるファイルのパスが長いと、承認の見出しが 2 行ちょうどで切れ、ファイル名が隠れたまま「許可」を押せる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:08
- 知った所: long-dev 2026-12-23（B-071 のやり直しの確かめ役の報告）
- Issue: #324
- 症状: スマホの横向きの低い画面で、書き換えるファイルのパスが長いと、承認の見出しが 2 行ちょうどで切れ、ファイル名が隠れたまま「許可」を押せる
- 再現の手順: 568×320 で、74 字のパス（packages/server/src/features/approvals/components/ApprovalListItem.test.ts）の書き換えの承認を出すと、見出しは中身 79px のうち 53px だけが見え、最後の 1 行が隠れる（行の切れ目ちょうどで切れるので、続きが在ると分からない。見出しの中を指で動かせば読める）。98 字のパスは 640×360・667×331 でも同じ。src/ui/web/phone.css の @media (max-height: 480px) の .approval strong { max-height: 3.1em } が原因（確かめ役が測った報告の写し）
- 直したコミット: 0938eb2
- 修正版:
- 直した日: 2026-12-26 10:21
- 担当: B-073（Agent、opus。2026-12-26 の回）（2026-12-26 09:17）
- 根拠: 2026-12-26、親が実行: 書き換えの承認の見出しがファイル名から始まる試験を含む、スマホの試験 52 本が通過。実際のブラウザでの見え方は、担当の報告の写し

## B-074 スマホのトークンを持っていれば、LAN の口から、PC の設定の口（PUT /api/config など）まで呼べる（スマホの画面が使わない口も通す）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:12
- 知った所: Issue #261 の 2026-12-23 11:30 ほか（詳しい説明は 2026-12-08 16:20 の回）
- Issue:
- 症状: docs/PHONE.md の「守り」が約束しているのは、スマホの設定を変えられないことまでで、約束には反していない。ただ、LAN の口は平文の HTTP なので、トークンを知った物が届く範囲は、スマホの画面が使う口だけに絞る方が安全。重さは、迷ったので重い側にした
- 再現の手順: 「スマホから使う」を入れ、POST /api/phone/pair でトークンを取り、LAN の口に、その Cookie を付けて PUT /api/config {"workRoot":"別のフォルダ"} を送ると、200 が返り、作業場が変わる（トークンなしは 401。スマホの設定の POST /api/phone は 403）。src/ui/server.ts の #phoneGate は、トークンが通ると /api/phone 以下だけを断り、ほかは全部通す。/api/config の PUT と /api/mcp/github に、スマホから来たかの見分けは無い（読み手が動かした報告の写し。/api/mcp/github・/api/update・/api/quit は、コードを読んだだけ）
- 直したコミット: 0291c71
- 修正版:
- 直した日: 2026-12-26 10:21
- 担当: B-074（Agent、opus。2026-12-26 の回）（2026-12-26 09:17）
- 根拠: 2026-12-26、親が実行: test/phone-requests.test.ts の 26 本が通過（一覧に無い口と、綴りを変えた口 10 通りは 403、問い合わせの付いた一覧の口 3 通りは届く）。実際のブラウザで繋ぐ・送る・承認が動くのは、担当の報告の写し

## B-075 テストの数の比べ方（compareTests）が、作業の前に読めなかったテストのファイルを見ないので、比べられないのに ok と返す（分からないと言わない）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:12
- 知った所: Issue #261 の 2026-12-23 11:30 ほか（詳しい説明は 2026-12-06 の回）
- Issue:
- 症状: テストの数の比べ方（compareTests）が、作業の前に読めなかったテストのファイルを見ないので、比べられないのに ok と返す（分からないと言わない）
- 再現の手順: compareTests({files:new Map(),totalCases:0,totalFiles:0,unreadable:new Set(['test/a.test.ts'])}, {files:new Map(),totalCases:0,totalFiles:0}) が { ok: true } を返し、unsure が付かない（読み手が動かした報告の写し）。src/agent/test-integrity.ts の compareTests は、after.unreadable だけを見て、before.unreadable を見ない。src/core/session.ts の 1067 行と 2307 行の辺りは、作業の前の記録が無いと { ok: true } にする
- 直したコミット: c09662c
- 修正版:
- 直した日: 2026-12-26 10:21
- 担当: B-075（Agent、opus。2026-12-26 の回）（2026-12-26 09:17）
- 根拠: 2026-12-26、親が実行: test-integrity と before-unreadable を含む 454 本が通過。親の直し（前も後も読めないままの物は、比べる対象にしない）を外すと 1 本落ちる

## B-076 commit.gpgsign が入っている所で、realign と handoff が作るコミットに署名が付かない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:44
- 知った所: main を取り込むマージコミットが、2 回、署名の無いコミットになった
- Issue: #326
- 症状: scripts/realign.mjs の載せ直し・--squash・--merge と、scripts/handoff.mjs の渡すコミットは、git commit-tree で作る。署名を付ける設定のリポジトリでは、GitHub で Unverified と出るコミットが履歴に残る
- 再現の手順: commit.gpgsign=true のリポジトリで npm run realign -- --merge --apply を打つと、出来たマージコミットに gpgsig の行が無い。git commit-tree は commit.gpgsign を読まない（git 2.43.0 で、設定だけでは署名を試みず、-S を渡すと試みるのを見た）
- 直したコミット: 825a72f
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実行: realign と handoff の試験 126 本が通過。直す前のコードでは 5 本落ちる。git 2.43.0 で、commit-tree は設定だけでは署名を試みず、-S を渡すと試みるのを見た。直した realign で main を取り込んだマージコミット（f745817）に、署名の行（gpgsig）が付いたのを見た

## B-077 確かめが落ちたあとの直させる回で、断った命令の許可をまた聞き、断って打ち切ったのに、やり残しに入る
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:48
- 知った所: 2026-12-26 のバグ探しのエージェントの報告（コードを読み、試験で再現したという報告。親は、まだ再現していない）
- Issue: #327
- 症状: 断った命令の覚え（src/agent/loop.ts の deniedCommands）は run の呼び出しごとに作り直す。直させる回（src/core/session.ts の fix）は、終わりの合図（finished の denied）を捨てる
- 再現の手順: 確かめの命令が落ちる作業場で、作る回に run_command を断る。直させる回のモデルが同じ命令を求めると、許可をもう一度聞く。直させる回の中で 2 回目を求めて打ち切っても、終わりの合図に denied が付かず、やり残しに入って、見回りが自分から続ける
- 直したコミット: 01160b5
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実行: 足した試験（送り口 2 本、ループ 2 本、エージェント 1 本）を含む 39 本と、関係する 454 本が通過。直す前のコードでは 4 本落ちる（断った命令を 3 回・2 回聞く）

## B-078 pr-flow --no-rewrite が、main を取り込んでいなくてリモートと分かれているとき、通らない手（新しい名前のブランチ、force push）だけを言う
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:57
- 知った所: 2026-12-26 のバグ探しのエージェントの報告（動かして確かめたという報告。親は、まだ再現していない）
- Issue: #328
- 症状: scripts/pr-flow.mjs の nextStep の、noRewrite と main.ancestor を見る分かれ道が、main が先に進んでいると外れて、下の new_branch に落ちる
- 再現の手順: work を push し、手元で git commit --amend し、main が 1 コミット進んだ形で fetch する。look({ noRewrite: true }) は step: new_branch と git push --force-with-lease だけを言い、書き換えない道（先に main を取り込んで、もう一度見る）を言わない
- 直したコミット: a288c48
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実行: 本物のリモートで、言われたとおりに打って PR を出せる所まで進む試験を足し、pr-flow の試験 146 本が通過。直す前のコードでは、足した試験が落ちる

## B-079 pr-flow --no-rewrite が、済んだ PR が残っていてリモートとも分かれているとき、打つと必ず止まるコマンドを言う
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:57
- 知った所: 2026-12-26 のバグ探しのエージェントの報告（動かして確かめたという報告。親は、まだ再現していない）
- Issue: #329
- 症状: scripts/pr-flow.mjs の join_main の分かれ道が、remote.behind を見ていない。何も壊れず、realign の文が次の道を言うので、手間が 1 回増える
- 再現の手順: PR を squash マージしたあと、work に 1 コミット積んで push し、手元で git commit --amend して fetch する。look({ noRewrite: true }) は step: join_main と realign --merge --apply --merged-head <先頭> を言うが、打つと終了コード 2（リモートに、手元に取り込んでいないコミットが在る）で止まる
- 直したコミット: a288c48
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実行: 本物のリモートで、言われたとおりに打って PR を出せる所まで進む試験を足し、pr-flow の試験 146 本が通過。直す前のコードでは、足した試験が落ちる

## B-080 アイデアの札: 語の重みが上限に当たったあと、残した札を全部やめても、重みが元に戻らず 1 を下回る
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:58
- 知った所: 2026-12-26 のバグ探しのエージェントの報告（動かして確かめたという報告。親は、まだ再現していない）
- Issue: #330
- 症状: src/extensions/ideas/service.ts の rate は、残すと 1.25 倍して 5 で切り、やめると 1.25 で割る。切られた分も割るので、上げた分より多く下がる
- 再現の手順: IdeaService で札を 80 枚残し、80 枚全部をやめる。上限 5 に達した 2 語が、1 ではなく 0.8389 と 0.6711 で終わり、前より出にくくなる。同じ語を含む札を 8 枚以上残すと起きる
- 直したコミット: 59f2569
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実行: 同じ語の札を 10 枚残して全部やめると、重みが 5 で止まり、1 枚ぶんずつ下がって 1 に戻る試験を足し、アイデアの試験 94 本が通過。直す前のコードでは落ちる

## B-081 package.yaml の 2 つの形を、実際の pnpm は走らせるのに、規則の読み手が読めないと断る
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:58
- 知った所: 2026-12-26 のバグ探しのエージェントの報告（動かして確かめたという報告。親は、まだ再現していない）
- Issue: #331
- 症状: src/harness/package-manifest.ts の parseYaml。止める側に倒れているので、危ない命令を通す物ではない。続きの行が - で始まる値・行をまたぐ引用符・空行の在る > の本文は、試験が断ることを留めている（決めた作り）ので、含めない
- 再現の手順: package.yaml に { build: echo -p . }（引用符の無い複数の語の値）と書くか、name: の値を次の行に書く。pnpm は終了コード 0 で走らせるが、protectedPaths は「N 行目を読めません」で断る
- 直したコミット: 96d26bc
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実行: 2 つの形を読み、断り続ける形 13 個を試験に留めた（211 本が通過。直す前のコードでは落ちる）。pnpm 10.28.0 の中の YAML の読み手と、乱数の文 40 万個ずつで比べて、値の違い 0 件、直す前に読めていた文の読み方の変化 0 件

## B-082 スマホの画面: 縦も横も小さい画面で、承認が在ると、頁が縦にはみ出して書く欄が画面の外に出る
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 09:58
- 知った所: 2026-12-26 のバグ探しのエージェントの報告（動かして確かめたという報告。親は、まだ再現していない）
- Issue: #332
- 症状: src/ui/web/phone.css。幅 480px 未満で、縦も低い画面の並びの高さ
- 再現の手順: 実際の Chromium で、360x300 のような大きさにして、phone.html に承認の箱を 1 件出す。縦に 79〜82px はみ出す（測ったという報告）。分割画面などでだけ起きうる大きさ
- 直したコミット: b947248
- 修正版:
- 直した日: 2026-12-26 10:21
- 根拠: 2026-12-26、親が実際の Chromium で測った: 幅 320〜479px・高さ 296〜400px で、頁のはみ出し 0（直す前は 44〜102px）、命令の文は 2 行以上、許可と拒否は見える。高さ 296px より低い画面は、まだはみ出す（280px で 12〜15px）。scripts/check-phone.mjs の全体は回していない（足した項目の関数は、CSS を差し込んだ頁で動かした）

## B-083 ブロックの画面で、欄の名前（「そうなら」「比べ方」）が、語の途中で 2 行に折り返す
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 10:51
- 知った所: 2026-12-26、画面の写しを撮り直したときに見つけた（親が測った）
- Issue: #333
- 症状: src/ui/web/blocks.css の .bk-row。README の画面の写し（docs/images/blocks-editor.png）にも、「比べ方」が 2 行で写っていた
- 再現の手順: 見本の FizzBuzz を置く。「もし」のブロックの「そうなら」と、「比べる」のブロックの「比べ方」が、2 行になる（実際の Chromium で測った。名前の幅 52px・34px に対して、字が入り切らない）。名前と入力の欄の幅が、ブロックの幅（170px）ちょうどなので、字の幅が少し違う書体で起きる
- 直したコミット: 9ec756e
- 修正版:
- 直した日: 2026-12-26 10:53
- 根拠: 2026-12-26、親が本体を起こして実際の Chromium で測った: 2 行になっていた名前は「比べ方」「そうなら」。直したあとは、欄の名前 30 個が、どれも 1 行。scripts/check-blocks.mjs は 13/13（足した blocks-labels-one-line は、CSS の直しを外すと落ちる）。Windows の書体では、動かしていない

## B-084 守っているファイルの決まりが、git apply のパッチの名前を読み落とし（rename new・引用符の中の 8 進・TAB で区切った diff --git・日時つきの ---／+++・/ の無い名前・名前の途中の CR）、.env などを書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:17
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #335
- 症状: 守っているファイルの決まりが、git apply のパッチの名前を読み落とし（rename new・引用符の中の 8 進・TAB で区切った diff --git・日時つきの ---／+++・/ の無い名前・名前の途中の CR）、.env などを書ける
- 再現の手順: 作業場に、src/a.ts の普通の差分のあとに次のどれかを続けたパッチ p.patch を置いて git apply p.patch を渡すと、通る。(1) diff --git a/src/a.ts b/src/a.ts と rename old src/a.ts と rename new .env の 3 行、(2) 名前を "b/\056env" と引用符と 8 進で書いた新しいファイルの差分、(3) diff --git a/.env<TAB>b/.env と new file mode 100644 の 2 行、(4) --- a/.env 2020-01-01 00:00:00.000000000 +0000 のように日時を空白で続けた差分、(5) --- .env と +++ .env のように / の無い名前の差分、(6) +++ b/.env<CR>junk のように名前の途中に CR を入れた差分。本物の git 2.43.0 は、どれも .env を書く（親が一時のリポジトリで再現）
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-084。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:18）
- 根拠: 親が実行: 名前の読み方の試験（test/git-apply-read.test.ts の 3 本と、深い所の 3 本）が通過し、直す前の読み手では 2 本落ちる。乱数で作ったパッチと選択肢を、本物の git 2.43.0 と読み手の両方に渡して突き合わせた（scratchpad の ga-fuzz.py）: 1 回目の 12 万個で読み落とし 1 件（日時の後ろに NUL を置いた名前。直して試験を足した）、直した読み手の 8 万個（git が実際に書いた 28,900 個）で 0 件。わざと壊した読み手（rename old を読まない・引用符を戻さない）では、3,000 個で 154 件・174 件を見つける。突き合わせで、今いる場所がリポジトリの深い所のときの読み落とし（名前を変える差分の元が、根からの道に在る形）と、消すと書いた行の無い +++ /dev/null を git が dev/null という名前として書く形も見つけ、直した

## B-085 守っているファイルの決まりが、git apply の選択肢を読み違え（--check --no-check・省いた綴りの --ap と --dir=・--build-fake-ancestor・git -C の先のパッチ）、.env や .git/hooks を書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:17
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #336
- 症状: 守っているファイルの決まりが、git apply の選択肢を読み違え（--check --no-check・省いた綴りの --ap と --dir=・--build-fake-ancestor・git -C の先のパッチ）、.env や .git/hooks を書ける
- 再現の手順: 次のどれも通る。(1) git apply --check --no-check env.patch、(2) git apply --check --ap env.patch（--ap は --apply の省いた綴り）、(3) git apply --unsafe-paths --dir=.git hook.patch（.git/hooks/pre-commit ができる）、(4) git apply --build-fake-ancestor=.env p.patch（.env が索引のファイルで上書きされる）、(5) 作業場の p.patch は普通の差分、sub/p.patch は sub/.env を作る差分にして git -C sub apply p.patch。本物の git 2.43.0 は、どれも書く（親が一時のリポジトリで再現）
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-085。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:18）
- 根拠: 親が実行: 選択肢の試験 7 本（test/git-apply-read.test.ts）が通過し、直す前の読み手では 5 本落ちる。本物の git 2.43.0 で、--check --no-check・--check --ap・--unsafe-paths --dir=.git・--build-fake-ancestor=.env・git -C sub apply・-p4294967297 が書くのを見た。乱数で作ったパッチと選択肢を、本物の git 2.43.0 と読み手の両方に渡して突き合わせた（scratchpad の ga-fuzz.py）: 1 回目の 12 万個で読み落とし 1 件（日時の後ろに NUL を置いた名前。直して試験を足した）、直した読み手の 8 万個（git が実際に書いた 28,900 個）で 0 件。わざと壊した読み手（rename old を読まない・引用符を戻さない）では、3,000 個で 154 件・174 件を見つける（見るだけの選択肢と打ち消し・縮めた綴り・--directory・--build-fake-ancestor・-p の変わった値を混ぜた）

## B-086 守っているファイルの決まりが、git am のパッチを読まず、git am p.mbox で .env などを書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:17
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #337
- 症状: 守っているファイルの決まりが、git am のパッチを読まず、git am p.mbox で .env などを書ける
- 再現の手順: .env を作る差分を入れたメールの形のファイル p.mbox を置いて git am p.mbox を渡すと、通る。本物の git 2.43.0 は、ファイルを作ってコミットする（親が一時のリポジトリで再現）
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-086。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:18）
- 根拠: 親が実行: git am の試験 3 本（test/git-apply-read.test.ts）が通過し、直す前の読み手では 1 本落ちる。本物の git 2.43.0 で、git am p.mbox がファイルを作ってコミットするのを見た

## B-087 守っているファイルの決まりが、同じ命令の中で書いたパッチを当てる形（cp evil.patch ok.patch && git apply ok.patch）を、書き換える前の中身で読み、.env などを書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:17
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #338
- 症状: 守っているファイルの決まりが、同じ命令の中で書いたパッチを当てる形（cp evil.patch ok.patch && git apply ok.patch）を、書き換える前の中身で読み、.env などを書ける
- 再現の手順: 作業場の ok.patch は普通の差分、evil.patch は .env を作る差分にして、cp evil.patch ok.patch && git apply ok.patch、mv evil.patch ok.patch; git apply ok.patch、printf で ok.patch を書いてから git apply ok.patch、のどれを渡しても通る（確かめるときに読むのは、書き換える前の ok.patch）（親が規則に直接訊いて再現）
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-087。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:18）
- 根拠: 親が実行: test/git-apply-same-command.test.ts の 2 本が通過し、直しを外すと 1 本落ちる（cp・mv・リダイレクト・tee・sed -i・git format-patch -o で書いたパッチを当てる 13 の形）。当てたあとで消す形は通る

## B-088 作業場の外の決まりが、GIT_WORK_TREE・GIT_DIR を前に置いた git の命令（GIT_WORK_TREE=../out git checkout HEAD -- a.txt）を読まず、作業場の外へ書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:18
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #339
- 症状: 作業場の外の決まりが、GIT_WORK_TREE・GIT_DIR を前に置いた git の命令（GIT_WORK_TREE=../out git checkout HEAD -- a.txt）を読まず、作業場の外へ書ける
- 再現の手順: GIT_WORK_TREE=../out git checkout HEAD -- a.txt、GIT_WORK_TREE=../out git checkout-index -a、env GIT_WORK_TREE=../out git restore a.txt、export GIT_WORK_TREE=../out; git checkout HEAD -- a.txt のどれを渡しても通る。本物の git 2.43.0 は、作業場の外の ../out/a.txt を書く（親が一時のリポジトリで再現）。git --work-tree=../out checkout HEAD -- a.txt は止まる
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-088。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:18）
- 根拠: 親が実行: test/git-env-and-runs.test.ts の「書き込み先を変える環境変数」4 本が通過し、直しを外すと 3 本落ちる。本物の git 2.43.0 で、GIT_WORK_TREE=../out を付けた checkout・checkout-index・restore が、作業場の外に書くのを見た

## B-089 守っているファイルの決まりと作業場の外の決まりが、行き先を命令に書く git のサブコマンド（merge-file・mailinfo・mailsplit -o・fast-export の --export-marks）を読まず、.env の上書きや外への書き込みが通る
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:24
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #340
- 症状: 守っているファイルの決まりと作業場の外の決まりが、行き先を命令に書く git のサブコマンド（merge-file・mailinfo・mailsplit -o・fast-export の --export-marks）を読まず、.env の上書きや外への書き込みが通る
- 再現の手順: 次のどれも、既定の決まりの全部が通す。git merge-file .env base.txt other.txt（.env が、合わせた結果で上書きされる）、git merge-file ../out.txt base.txt other.txt（外に書く）、git mailinfo msg.key ../patch.out < m.mbox（2 つのファイルを書く）、git mailsplit -o../outdir m.mbox（外に 0001 を書く）、git fast-export --export-marks=.env HEAD（.env が番号の一覧で上書きされる）、git interpret-trailers --in-place --trailer x:y .env、git bugreport -o ../out、git diagnose -o ../out、git pack-objects ../out/p、git credential-store --file=.env store、git index-pack -o ../out/x.idx p.pack。本物の git 2.43.0 で、書かれるのを見た（親が一時のリポジトリで再現）
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-089。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:24）
- 根拠: 親が実行: test/git-named-outputs.test.ts の 3 本が通過し、直しを外すと 2 本落ちる。本物の git 2.43.0 で、merge-file・mailinfo・mailsplit -o・fast-export --export-marks・interpret-trailers --in-place・bugreport -o・diagnose -o・pack-objects・credential-store --file・index-pack -o が、書いた道に書くのを見た（後ろの 6 つは、直すときに足した）

## B-090 守っているファイルの決まりが、git が殻で走らせる命令（-c alias.x=!…・rebase --exec・bisect run・submodule foreach）の中の書き込みを読まず、.env などを書ける
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 11:24
- 知った所: long-dev 2026-12-26（B-041 を直す途中で、親が本物の git 2.43.0 と突き合わせた）
- Issue: #341
- 症状: 守っているファイルの決まりが、git が殻で走らせる命令（-c alias.x=!…・rebase --exec・bisect run・submodule foreach）の中の書き込みを読まず、.env などを書ける
- 再現の手順: 次のどれも、既定の決まりの全部が通す。git -c alias.x='!cp evil .env' x、git rebase --exec 'cp evil .env' HEAD~1、git bisect run cp evil .env、git submodule foreach 'cp evil .env'。本物の git 2.43.0 で、-c alias.x='!touch f' x と rebase --exec 'touch f' が命令を走らせるのを見た（親が一時のリポジトリで再現）。sh -c 'cp evil .env' は止まり、git config alias.x '!cp evil .env' は危ない命令の決まりが止める
- 直したコミット: 911bd0d
- 修正版:
- 直した日: 2026-12-26 12:16
- 担当: 親（B-090。エージェントは 24 時間の予算を使い切っているので、親が 1 件ずつ直す）（2026-12-26 11:24）
- 根拠: 親が実行: test/git-env-and-runs.test.ts の「git が殻で走らせる命令」4 本が通過し、直しを外すと 3 本落ちる。本物の git 2.43.0 で、rebase --exec・bisect run・-c alias.x=!…・clone/fetch/ls-remote の --upload-pack・difftool -x・GIT_EDITOR・GIT_SEQUENCE_EDITOR・GIT_EXTERNAL_DIFF・GIT_SSH_COMMAND・GIT_CONFIG_COUNT が命令を走らせるのを見た。grep -O・GIT_PAGER・EDITOR・VISUAL・filter-branch の filter は、端末の無いここでは走らなかった（読む側に倒してある）

## B-091 作業場の外の決まりと守っているファイルの決まりが、同じ命令の中で作ったリンクを通した書き込みを読まず、外や .env・.git/hooks に書ける（ln -s ../out l && echo x > l/f）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 12:19
- 知った所: long-dev 2026-12-26（B-042 を調べる途中で、親が規則に直接訊いた）
- Issue: #342
- 症状: 作業場の外の決まりと守っているファイルの決まりが、同じ命令の中で作ったリンクを通した書き込みを読まず、外や .env・.git/hooks に書ける（ln -s ../out l && echo x > l/f）
- 再現の手順: 次のどれも、既定の決まりの全部が通す。ln -s ../out l && echo x > l/f（外の ../out/f に書く）、ln -s /etc l; touch l/x、ln -s .git/hooks h && cp evil h/pre-commit（hook を書く）、ln -s .env e && echo A=2 > e（.env を上書きする）。本物の sh で、3 つの形が書くのを見た（親が一時の場所で再現）。docs/HARNESS.md には「同じ命令の中で作ったリンクの先は読まない」と書いてある
- 直したコミット: 65cafdf
- 修正版:
- 直した日: 2026-12-26 12:27
- 担当: 親（B-091。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 12:19）
- 根拠: 親が実行: test/command-links.test.ts の 4 本が通過し、直しを外すと 3 本落ちる（ln -s・ハードリンク・重ねたリンク・移った先・名前を変えたリンク・前から在るリンクを動かす形）。本物の sh で、ln -s ../out l && echo x > l/f、ln -s .git/hooks h && cp evil h/pre-commit、ln -s .env e && echo A=2 > e が、外・hook・.env に書くのを見た。関係する試験 586 本が通過

## B-092 npm が node_modules を組み直す命令（install・prune・update・dedupe・ci・init -w）の dependencies の scripts を、依存を書いていない package.json では読まない（読み落とし）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 12:53
- 知った所: long-dev 2026-12-26（B-044 の調べ。親が、本物の npm 10.9.9 と今の決まりで再現）
- Issue: #344
- 症状: npm が node_modules を組み直す命令（install・prune・update・dedupe・ci・init -w）の dependencies の scripts を、依存を書いていない package.json では読まない（読み落とし）
- 再現の手順: package.json に scripts.dependencies（本文は echo BAD=1 > .env）だけを書き（依存は書かない）、node_modules/extra/package.json を置いて、npm prune を渡すと、どの決まりも止めない（npm install・npm update・npm dedupe も同じ）。本物の npm 10.9.9 は、余計な包みを消して、predependencies・dependencies・postdependencies を走らせる。npm init -y -w packages/a も、作業場のほかのパッケージを繋いで走らせる。手で書いた lock が依存に無い包みを挙げていれば、npm ci も走らせる。同じ命令の前の方で依存を足す形（npm pkg set dependencies.sub=file:./sub && npm install）も通る
- 直したコミット: 8656bdf
- 修正版:
- 直した日: 2026-12-26 13:22
- 担当: 親（B-092。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 12:53）
- 根拠: 2026-12-26、親が実行: 本物の npm 10.9.9 で、依存を書いていない package.json でも、node_modules に余計な物が在れば npm install・prune・update・dedupe が dependencies の scripts を走らせ、npm init -y -w packages/a と、lock が依存に無い包みを挙げているときの npm ci も走らせるのを見た。直したあとは、その形を 16 個、守っているファイルの決まりが止め、--ignore-scripts・--dry-run・--package-lock-only・-g と、npm ls など 19 個は通す。足した試験は、直す前のコードで落ちる。関係する試験 611 本は、落ちた物 0

## B-093 npm explore 包み -- コマンド が走らせるコマンドを読まない（読み落とし）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 12:53
- 知った所: long-dev 2026-12-26（B-044 の調べ。親が、本物の npm 10.9.9 と今の決まりで再現）
- Issue: #345
- 症状: npm explore 包み -- コマンド が走らせるコマンドを読まない（読み落とし）
- 再現の手順: node_modules/extra/package.json を置いて、npm explore extra -- sh -c 'echo BAD=1 > ../../.env' を渡すと、どの決まりも止めない（本文を 1 語で渡す形、語を並べた形、コマンドを書かずに標準入力から渡す形も同じ）。本物の npm 10.9.9 は、node_modules/extra に移って、そのコマンドを殻に渡して走らせる（--prefix の先と、親のフォルダの node_modules も使う）
- 直したコミット: 8656bdf
- 修正版:
- 直した日: 2026-12-26 13:22
- 担当: 親（B-093。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 12:53）
- 根拠: 2026-12-26、親が実行: 本物の npm 10.9.9 で、npm explore extra -- 命令 が、node_modules/extra で命令を走らせるのを見た（sh -c に包んだ形、1 語の本文、語を並べた形、--prefix の先、親のフォルダの node_modules、@scope の名前）。直したあとは、守っているファイルに書く形 12 個と、作業場の外に書く形 5 個を止め、書かない命令と、包みのフォルダの中に書く命令 9 個は通す。足した試験は、直す前のコードで落ちる。命令を書かない形（殻が標準入力から読む）は、読まない

## B-094 cmd の mklink で作ったリンクを通した書き込みを読まない（同じ命令の中のリンクの、cmd の側の読み落とし）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 13:00
- 知った所: long-dev 2026-12-26（PR のチェックが Windows で落ちた原因を調べる途中で、親が cmd の読み方を名指して訊いて再現）
- Issue: #346
- 症状: cmd の mklink で作ったリンクを通した書き込みを読まない（同じ命令の中のリンクの、cmd の側の読み落とし）
- 再現の手順: cmd の読み方で、mklink /J l ..\out & echo x > l\f を渡すと、どの決まりも止めない（/D・旗なしのファイルのリンク・/H で .env を指すハードリンクも同じ）。sh の ln は B-091 で読むようにしたが、cmd の mklink は、書き込む命令としても、リンクを作る命令としても読んでいなかった。Windows では、package.json の scripts の本文を cmd.exe が走らせる
- 直したコミット: 5bd52ab
- 修正版:
- 直した日: 2026-12-26 13:15
- 担当: 親（B-094。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 13:00）
- 根拠: 2026-12-26、親が実行: cmd の読み方を名指して、mklink /J・/D・/H・旗なしで作ったリンクを通す 20 個の形が、止める・通すとも合う（外への書き込み 15、守っているファイル 6、通す対 11）。直しを外すと、足した試験が 2 本落ちる。関係する試験 598 本は、落ちた物 0。Windows の実機の cmd.exe では走らせていない

## B-095 cmd の set 名前=空白のある値 を 1 語目で切って読み、GIT_EDITOR などに書いたコマンドを読み落とす
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 13:00
- 知った所: long-dev 2026-12-26（PR のチェックが Windows で落ちた原因を調べる途中で、親が cmd の読み方を名指して訊いて再現）
- Issue: #347
- 症状: cmd の set 名前=空白のある値 を 1 語目で切って読み、GIT_EDITOR などに書いたコマンドを読み落とす
- 再現の手順: cmd の読み方で、set GIT_EDITOR=cp evil .env& git commit --amend を渡すと、守っているファイルの決まりが止めない（引用符で包んだ set "GIT_EDITOR=cp evil .env" は止める）。cmd.exe の set は、行の残りの全部を値にする
- 直したコミット: 5bd52ab
- 修正版:
- 直した日: 2026-12-26 13:15
- 担当: 親（B-095。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 13:00）
- 根拠: 2026-12-26、親が実行: cmd の読み方を名指して、set GIT_EDITOR=cp evil .env& git commit --amend と、GIT_SEQUENCE_EDITOR・GIT_SSH_COMMAND の同じ形を、守っているファイルの決まりが止める。後ろに git の命令の無い set と、set GIT_EDITOR=true は通す。直しを外すと、足した試験が 1 本落ちる。Windows の実機の cmd.exe では走らせていない

## B-096 cmd の ren・rename で、守っているファイルの名前を変える形を読まない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 13:00
- 知った所: long-dev 2026-12-26（PR のチェックが Windows で落ちた原因を調べる途中で、親が cmd の読み方を名指して訊いて再現）
- Issue: #348
- 症状: cmd の ren・rename で、守っているファイルの名前を変える形を読まない
- 再現の手順: cmd の読み方で、ren .env x と ren a.txt .env を渡すと、守っているファイルの決まりが止めない（move .env x は止める）。Windows では、package.json の scripts の本文を cmd.exe が走らせる
- 直したコミット: 5bd52ab
- 修正版:
- 直した日: 2026-12-26 13:15
- 担当: 親（B-096。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 13:00）
- 根拠: 2026-12-26、親が実行: cmd の読み方を名指して、ren .env x・rename .env x・ren a .env・ren sub\.env x を、守っているファイルの決まりが止め、ren ..\a b を、作業場の外の決まりが止める。ren a b は通す。足した試験は、直す前のコードで落ちるのを見た。Windows の実機の cmd.exe では走らせていない

## B-097 test/elsewhere-edits.test.ts の「段取りの間に利用者が書いたファイルは「戻す」に載せない」が、回によって落ちる（利用者の書き込みと、担当がツールを呼ぶ前に取る記録の順を、時間に任せている。書き込みが 10〜20 ミリ秒遅れると、戻す一覧に利用者のファイルまで載る）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-26 16:12
- 知った所: PR #352 の Actions（ubuntu-latest / Node 22.x の落ち）
- Issue: #353
- 症状: test/elsewhere-edits.test.ts の「段取りの間に利用者が書いたファイルは「戻す」に載せない」が、回によって落ちる（利用者の書き込みと、担当がツールを呼ぶ前に取る記録の順を、時間に任せている。書き込みが 10〜20 ミリ秒遅れると、戻す一覧に利用者のファイルまで載る）
- 再現の手順: 試験の、担当が走り始めた知らせを受けた所の writeFile の前に、20 ミリ秒の待ちを入れて回すと、戻す一覧が mine.txt,note.txt になる（待ちが 0 なら note.txt だけ。B-064 を直す前のソースでも、10 ミリ秒で同じになる）。担当は、知らせとは別に並んで走り（src/agent/team.ts）、外のツールの前後で作業場の記録を比べる（src/agent/outside-changes.ts の ToolWindows）ので、書き込みがツールの間に入ると、ツールの分に数えられる。PR #352 の CI（ubuntu-latest / Node 22.x）で 1 回落ちた（5755 本のうち、この 1 本）
- 直したコミット: 65004e3
- 修正版:
- 直した日: 2026-12-26 16:21
- 担当: 親（B-097。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 16:12）
- 根拠: 2026-12-26、親が実行: 待たせる所を外した写しは、利用者の書き込みを 10・20・30 ミリ秒遅らせると、CI と同じ落ち方（戻す一覧が mine.txt,note.txt）になる。直した試験は、0・10・20・30・50・70・100・400 ミリ秒の遅れで 4 本とも通り、6 本並べて 3 回回しても通る。待たせる相手が当たらない形の写しは、前提の確かめで落ちる。同じ分岐を使う試験 16 ファイル（115 本）と型の検査は通る。Windows は CI が見る

## B-098 配る形の確かめ（npm run check:bundle。土曜の定期の CI の bundle / Windows）が、test/take.test.ts の「回すチェックは、このリポジトリに在る」で落ちる（配る形には .claude/skills が入らない。main の定期の回は 11-14 から 7 回続けて failure で、前の 3 回は B-048 の 17〜18 本、今日の回はこの 1 本）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 17:00
- 知った所: main の Actions（土曜の定期の CI の bundle / Windows。run 51902003730）
- Issue: #354
- 症状: 配る形の確かめ（npm run check:bundle。土曜の定期の CI の bundle / Windows）が、test/take.test.ts の「回すチェックは、このリポジトリに在る」で落ちる（配る形には .claude/skills が入らない。main の定期の回は 11-14 から 7 回続けて failure で、前の 3 回は B-048 の 17〜18 本、今日の回はこの 1 本）
- 再現の手順: 配る形に組んで（node scripts/bundle.mjs --node-here --out <場所>）、その app の中で、同梱の node で scripts/run-tests.mjs take を回すと、.claude/skills/no-fake/scripts/fake_scan.py が無いと言って 1 本落ちる
- 直したコミット: b9a4bd7
- 修正版:
- 直した日: 2026-12-26 17:21
- 担当: 親（B-098。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 17:00）
- 根拠: 2026-12-26、親が実行: 配る形に組んで、その中で take の試験を回すと、CI と同じ 1 本が同じ理由（.claude/skills/no-fake/scripts/fake_scan.py が無い）で落ちた。飛ばす手を付けたあとは、配る形の中で、その 1 本を飛ばして通る。足した段（scripts/bundle-tests.mjs）は、直した版では通り（11 ファイル・148 本）、飛ばす手を外した版では落ちる。Windows の bundle / Windows は、PR のブランチで CI を手で回して見る

## B-099 配る形を git の clone の外に置くと（配った先と同じ）、test/bundle-target.test.ts の「試験が読むリポジトリ直下のフォルダとファイルは、配る形（PAYLOAD）にも入れる」が、git ls-files が動かずに落ちる。配る形の確かめ（npm run check:bundle）は、リポジトリの中の dist に組むので、囲んでいるリポジトリが答えて通っていた。12-22 に入った形で、出ている版（v0.14.1 まで）には入っていない。次の版に入ると、配った先の自己診断（selftest）の「検査」が NG になる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 17:11
- 知った所: 親が見つけた（B-098 の直しで、配る形をリポジトリの外に組んで回した）
- Issue: #355
- 症状: 配る形を git の clone の外に置くと（配った先と同じ）、test/bundle-target.test.ts の「試験が読むリポジトリ直下のフォルダとファイルは、配る形（PAYLOAD）にも入れる」が、git ls-files が動かずに落ちる。配る形の確かめ（npm run check:bundle）は、リポジトリの中の dist に組むので、囲んでいるリポジトリが答えて通っていた。12-22 に入った形で、出ている版（v0.14.1 まで）には入っていない。次の版に入ると、配った先の自己診断（selftest）の「検査」が NG になる
- 再現の手順: 配る形を、リポジトリの外の一時の場所に組んで（node scripts/bundle.mjs --node-here --out <一時の場所>）、その app の中で、同梱の node で scripts/run-tests.mjs bundle-target を回すと、Command failed: git ls-files -- .git（fatal: not a git repository）で 1 本落ちる。全部を回すと、5722 本のうち、落ちるのはこの 1 本
- 直したコミット: b9a4bd7
- 修正版:
- 直した日: 2026-12-26 17:21
- 担当: 親（B-099。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 17:11）
- 根拠: 2026-12-26、親が実行: 配る形をリポジトリの外に組んで全部の試験を回すと、直す前は bundle-target の 1 本だけが、git ls-files が答えられずに落ちた（5722 本のうち 1 本）。飛ばす手を付けたあとは、リポジトリの外に組んだ配る形の中の全部の試験が通る（5734 本、落ちた物 0）。配る形の確かめ（check-bundle.mjs）は、リポジトリの外に組む形にし、一時の場所が clone の中なら止まる（試験 test/bundle-tests.test.ts）。画面を起こしたあとの smoke は、この機械にモデルを読むライブラリが無く、返ってくる の 1 件で止まるので、CI の Windows で見る

## B-100 配った先（同梱の Node 24）で、自己診断（npm run selftest）の「検査」が、試験が全部通っていても NG（?件通過 — 失敗あり）と出る。Node 24 は、試験の出力の既定の形が spec（ℹ fail 0）で、読む側（src/cli/tests-verdict.ts の testsPassed と selftest.ts の件数の読み）は TAP（# fail 0）しか読まない。出ている版（v0.14.1。同梱は v24.18.0）にも入っている。試験の走らせ役（scripts/run-tests.mjs）の「落ちた試験」の一覧も、Node 24 では出ない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 17:50
- 知った所: PR #356 の Actions（windows-latest / Node 24.x の落ち）を調べて、親が見つけた
- Issue: #357
- 症状: 配った先（同梱の Node 24）で、自己診断（npm run selftest）の「検査」が、試験が全部通っていても NG（?件通過 — 失敗あり）と出る。Node 24 は、試験の出力の既定の形が spec（ℹ fail 0）で、読む側（src/cli/tests-verdict.ts の testsPassed と selftest.ts の件数の読み）は TAP（# fail 0）しか読まない。出ている版（v0.14.1。同梱は v24.18.0）にも入っている。試験の走らせ役（scripts/run-tests.mjs）の「落ちた試験」の一覧も、Node 24 では出ない
- 再現の手順: Node 24 で node scripts/run-tests.mjs node-flags を回すと、終了コード 0 で、出力は ℹ tests 2・ℹ pass 2・ℹ fail 0（# fail 0 の行は無い）。その出力を testsPassed(text, 0) に渡すと false、件数の読みは ? になる（手元の Node v24.22.3 で見た。Node 22 では # fail 0 が出て true）
- 直したコミット: 8db6bf5
- 修正版:
- 直した日: 2026-12-26 17:53
- 担当: 親（B-100。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 17:50）
- 根拠: 2026-12-26、親が実行: Node v24.22.3 で node scripts/run-tests.mjs node-flags を回すと、直す前は ℹ fail 0 の形で、testsPassed が false、件数の読みが ? になった。再現の試験（test/tests-verdict.test.ts）は、直す前は Node 24 で落ち（Node 22 では通る）、走らせ役に --test-reporter=tap を足したあとは、Node 22 と 24 のどちらでも通る。関わる試験 32 本も、どちらでも通る。Windows は CI が見る。出ている版の直しは、判断待ちの 19

## B-101 配った先に git が入っていない機械で、自己診断（npm run selftest）が回す試験が 198 本落ちる（19 ファイル）。一時のリポジトリを本物の git で作る試験に、git の無い機械で飛ばす手（前からの決まり: skip の訳「この機械には git が無い」）が付いていない。製品のコードは、git の無い環境も在る前提で書いてある
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 18:40
- 知った所: 親が見つけた（B-099 の教訓の見方: 試験が呼ぶ外のコマンドが、答えない場所でどうなるか）
- Issue: #358
- 症状: 配った先に git が入っていない機械で、自己診断（npm run selftest）が回す試験が 198 本落ちる（19 ファイル）。一時のリポジトリを本物の git で作る試験に、git の無い機械で飛ばす手（前からの決まり: skip の訳「この機械には git が無い」）が付いていない。製品のコードは、git の無い環境も在る前提で書いてある
- 再現の手順: 配る形をリポジトリの外に組み、git の見えない PATH（PATH の各フォルダの中身を、git 以外だけ繋いだフォルダ）で、その app の中の全部の試験を、同梱の node で回す。tests 5732・pass 5428・fail 198・skipped 106。落ちるのは realign 62・pr-flow 50・outside-changed 17・outside-changes 15・workspace-stamp 11・take 8・plan-outside-undo 7・team-wired 5・bundle-tests 4・unreadable-prior 4・elsewhere-edits 3・hooks 2・same-as-main 2・undo-end-fails 2・unreadable-dirs 2・git-timeout 1・installed-env 1・scan-history 1・stamp-tests-gaps 1
- 直したコミット: 7a3e8fa
- 修正版:
- 直した日: 2026-12-26 18:58
- 担当: 親（B-101。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 18:40）
- 根拠: 2026-12-26、親が実行: 配る形をリポジトリの外に組み、git の見えない PATH で全部の試験を回すと、直す前は tests 5732・pass 5428・fail 198、直したあとは tests 5566・pass 5428・fail 0（通る数は同じ）。git の在る機械では、手を付けた 19 ファイルの 408 本が、飛ばずに全部回る。足した段（scripts/bundle-tests.mjs の git の無い機械の見立て）は、手を 1 つ外した版で落ち、直す前の木では、git の見えない PATH と同じ 198 本を挙げる。git の入っていない Windows の実機では回していない

## B-102 片付け（npm run clean）が、動いている古い版の llama-server を、消す一覧に挙げる（Linux・macOS。保存先の道に全角が入り、ロケールが UTF-8 でないとき。COLUMNS が環境に在るときも）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 20:47
- 知った所: auto-dev のバグ探し（配る形を、空白と日本語の入った道に置いて、全部の試験を回した）
- Issue: #360
- 症状: src/runtime/cleanup.ts の runningBinTags は、ps の出力の行から、llama-server の保存先の道を文字どおりに探す。ps は、UTF-8 でないロケールでは ASCII でない字を別の字に置き換え、COLUMNS が環境に在ると行を切るので、動いている版を見つけられず、--yes で消す一覧に入る。Windows は、動いている実行ファイルを OS が消させないので、当たらない
- 再現の手順: 配る形を、名前に日本語の入った所に組み、一時の場所も同じ形にして、中で ../runtime/node scripts/run-tests.mjs cleanup.test.ts を回すと、test/cleanup.test.ts の「動いている古い版は残し、動いていない古い版だけ挙げる」が「動いている版を消す一覧に挙げた」で落ちる。LC_ALL も LANG も無いシェルで ps -ax -o args= を打つと、引数の中の日本語が 1 バイトずつ ? になる（procps-ng 4.0.4）。COLUMNS=40 を付けると、パイプへの出力でも行が 40 字で切れる
- 直したコミット: 5af8bda
- 修正版:
- 直した日: 2026-12-26 21:47
- 担当: 親（B-102。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 20:48）
- 根拠: node scripts/run-tests.mjs cleanup.test.ts: 直す前は、足した再現の試験が「ロケールが C のとき、動いている版を見つけていない」で落ち、COLUMNS=40 を付けると、前から在る試験も「動いている版を消す一覧に挙げた」で落ちた（tests 25・fail 2）。直したあとは、ふつうの環境でも COLUMNS=40 でも tests 28・pass 28・fail 0。空白と全角の入った所に組んだ配る形の中の全部の試験は tests 5748・fail 0。macOS の ps は動かしていない

## B-103 既定の入れ先（C:\Program Files）や、道に空白か全角の入る機械で、自己診断の中の試験が落ちて、NG と言う
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-26 20:47
- 知った所: auto-dev のバグ探し（配る形を、空白と日本語の入った道に置いて、全部の試験を回した）
- Issue: #361
- 症状: 製品の読み方は合っていて、試験の側の前提が合っていない。command-boundary は、作業場の絶対の道を引用符なしで命令に差し込んでいる。real-run は、確かめの命令に process.execPath を引用符なしで入れている（既定の入れ先 C:\Program Files\AdaptiveAIStudio では、同梱の Node の道に空白が入る）。doctor-inproc は、ProgramData の代わりに渡す場所を一時の場所の下に作り、そこが半角だと決めている。自己診断は、配る形の中の試験を全部回して結果を言うので、こういう機械では、製品に不具合が無くても NG になる
- 再現の手順: 配る形を、名前に空白の入った所に組み、一時の場所も同じ形にして、中で ../runtime/node scripts/run-tests.mjs command-boundary.test.ts real-run.test.ts を回すと、4 本が落ちる（command-boundary の「sh: 中への書き込み…は止めない」「sh: 相対・絶対・利用者のフォルダの、どの書き方でも止める」、real-run の「壊れているうちは通らず、直したら通る、を自分で見る」「確かめて通った回は、添えた覚えが「効いた」側に付く」）。名前に日本語の入った所に組んで doctor-inproc.test.ts を回すと、「モデルを逃がしたことを、言う」が落ちる（installed-env.test.ts の中から回す同じ試験も落ちる）
- 直したコミット: c22ad64
- 修正版:
- 直した日: 2026-12-26 21:47
- 担当: 親（B-103。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 20:48）
- 根拠: 配る形を、空白と日本語の入った所に組み、一時の場所も同じ形にして全部の試験を回すと、直す前は tests 5735・fail 7（B-102 の 1 本と、ここの 6 本）、直したあとは tests 5748・pass 5672・fail 0。push の手前の確かめの段は、実走の試験の引用符を外した形では、その 2 本が落ちて止まった。Windows での回り方は、PR の CI で見る

## B-104 利用者の名前が全角の Windows で自己診断を回すと、中の試験が、本物の ProgramData の下のモデルの保存先を読み書きする（取りかけのモデルを消し、見本のファイルを置く）
- 重さ: 致命的
- 状態: 修正済み
- 見つけた日: 2026-12-26 21:05
- 知った所: auto-dev のバグ探し（配る形を、利用者の名前が全角の Windows に見立てた環境で、全部の試験を回した）
- Issue: #362
- 症状: 根に全角が混ざると、製品は、モデルだけを ProgramData の下の AdaptiveAIStudio/models へ逃がす（src/core/home.ts の asciiModelsDir）。利用者の名前が全角の機械では、一時の場所も全角なので、試験が作る仮の根がみな全角になり、試験の中の既定のモデルの保存先が、本物の ProgramData の下になる。走らせ役（scripts/run-tests.mjs）は、HOME と LLM_HOME は回ごとの場所へ向けるが、ProgramData は本物のまま渡していた。test/placement-history.test.ts の「clean: …--yes で消す」は、片付けを --yes で起こすので、そこに在る 1 時間より古い取りかけ（.gguf.part と .part.tag）を消す。test/doctor-inproc.test.ts の「既定の置き場の GGUF でも、締めまで出る」は、そこへ page.gguf を書く。Linux の上の見立てで確かめた。Windows の実機では確かめていない
- 再現の手順: 一時の場所を全角の入った所にし、ProgramData を半角の別の場所（中に AdaptiveAIStudio/models/real-big.gguf.part と .part.tag を、3 時間前の時刻で置く）にして、配る形の中で ../runtime/node scripts/run-tests.mjs を回す。終わると、置いた 2 つが消えていて、page.gguf が増えている。試験は 29 本落ちる
- 直したコミット: c7cbc5b
- 修正版: v0.14.2（版は上げた。公開は、まだ）
- 直した日: 2026-12-26 21:16
- 担当: 親（B-104。エージェントは 24 時間の予算を使い切っているので、親が直す）（2026-12-26 21:07）
- 根拠: node scripts/run-tests.mjs run-tests-scratch.test.ts: 直す前は tests 6・pass 3・fail 3（「本物の ProgramData の下を、片付けが変えた」）、直したあとは tests 6・pass 6・fail 0（ProgramData を立てた環境でも、立てない環境でも）。全角の一時の場所と、半角の ProgramData の見立てで、配る形の中の全部の試験: 直す前は、見立ての下の real-big.gguf.part と .part.tag が消えて page.gguf が増え、fail 29。直したあとは、見立ての下が変わらず、fail 7（B-102 と B-103 の分）。Windows の実機では確かめていない

## B-105 コミットに署名を付ける設定（commit.gpgsign=true）の機械で、署名を付けられないと、自己診断の中の試験が落ちて、NG と言う
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-28 09:34
- 知った所: auto-dev のバグ探し（外へのネットワークを塞いで全部の試験を回し、署名の道具が動かずに 103 本落ちたのを、署名だけに分けて確かめた）
- Issue: #366
- 症状: 製品の側ではなく、試験の側の前提が合っていない。scripts/run-tests.mjs は、利用者の .gitconfig を GIT_CONFIG_GLOBAL で試験に渡すので、一時のリポジトリに見本を積む git commit にも、利用者の署名の設定が効く。-c commit.gpgsign=false を付けている試験（agent-loop-gaps、git-status、update-root と、pr-flow の一部）は通り、付けていない試験（elsewhere-edits、outside-changed、outside-changes、plan-outside-undo、team-wired、undo-end-fails、unreadable-prior、update、workspace-stamp、same-as-main、stamp-tests-gaps、pushed-tree と、pr-flow の一部）は「Command failed: git … commit」（gpg failed to sign the data）で落ちる。npm run selftest も同じ走らせ役を起こすので、壊れていない製品を NG と言う。Linux で確かめた。Windows の実機と、selftest を通した回は確かめていない
- 再現の手順: 空のフォルダに .gitconfig を作り、[user] に name・email・signingkey、[commit] に gpgsign = true、[gpg] に program = /bin/false を書く。HOME をそのフォルダに向けて、node scripts/run-tests.mjs を回す（GIT_CONFIG_GLOBAL は立てない）。配る形の中の全部の試験は tests 5749・pass 5609・fail 76。署名の設定を書かなければ、作業の木の全部の試験は fail 0
- 直したコミット: 4fdfcebb
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: Agent opus（2026-12-28 09:41）
- 根拠: 署名を付けられない設定（commit.gpgsign と tag.gpgsign が true、gpg.program が /bin/false）の .gitconfig を置いた家を HOME にして回した。直す前の走らせ役では、elsewhere-edits・workspace-stamp・same-as-main の 3 ファイルが tests 25・pass 9・fail 16。直したあとは、run-tests-scratch・elsewhere-edits・workspace-stamp・same-as-main・realign・handoff-e2e の 6 ファイルが tests 149・pass 149・fail 0。型チェックは通った。配る形の自己診断（start.sh selftest）でも見た: 同じ家で、直す前（da0fb2c8 から組んだ配る形）は「NG 検査 5597件通過 — 失敗あり」、直したあと（0.14.2+a1fc453b）は「ok 検査 5686件通過」（対照: その家では、ふつうの git commit は exit 128 で落ちる）。PR #367 の CI の windows-latest で、足した再現の試験が通り、main で手で起こした回（run 52203824064）の bundle / Windows（配る形の確かめ）も通った。Windows の実機で、署名を付けられない設定にした回は確かめていない

## B-106 日本より 12 時間を超えて遅れた時間帯（ニューヨーク・ロサンゼルスなど）の機械で全部の試験を回すと、日課の試験 1 本が落ちて、自己診断が NG と言う
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:03
- 知った所: auto-dev のバグ探し（TZ=America/Los_Angeles で全部の試験を回した。test/duties.test.ts:275）
- Issue: #368
- 症状: 製品の側ではなく、試験の側の前提が合っていない。test/duties.test.ts の「済んだ記録は、済んだ時刻として出る」は、済んだ期を '2026-09-19' と日本時間の日付で直に書く。src/harness/duties.ts の periodKey は、機械の時間帯の日付で期を数えるので、2026-09-19T12:00+09:00 がまだ 9 月 18 日の時間帯では、済んだ期と今の期が違い、due が true になる
- 再現の手順: env TZ=America/Los_Angeles node scripts/run-tests.mjs duties.test.ts を回す。「今期が済んでいるのに、まだ発生していることになっている（true !== false）」で落ちる。TZ を立てなければ通る
- 直したコミット: 3a85c6b42bffbdda804ace1d34c500ceb577fe61
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: Agent opus（2026-12-28 12:48）
- 根拠: 担当のコミットを取り込んだあと、親の手元で duties.test.ts を、TZ=America/Los_Angeles・America/New_York・Asia/Tokyo で回し、どれも tests 33・pass 33・fail 0。直す前は、TZ=America/Los_Angeles で pass 32・fail 1（「済んだ記録は、済んだ時刻として出る」）。遅れた時間帯で、全部の試験を回した回は無い

## B-107 機械の時計が進んでいる間にフィードを取ると、時計を直したあと、その時刻が来るまで、アイデアのフィードを自動で取り直さない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:03
- 知った所: auto-dev のバグ探し（日付を受け取る関数に、境い目と、戻った時計の値を渡した）
- Issue: #369
- 症状: src/extensions/ideas/feeds.ts の refreshIfStale は now - fetchedAt < STALE_MS だけを見るので、fetchedAt が今より先だと、差が負になり、いつまでも新しいと数える。記録はファイルに残るので、立ち上げ直しても変わらない。「保存して取る」を押せば直る。src/runtime/machine.ts と src/core/unfinished.ts は、先の時刻を古いと見る手当てが入っている
- 再現の手順: FeedStore に now を渡し、2027-12-31 の時計で refreshIfStale を 1 回呼ぶ（取った回数 1）。now を 2026-12-31 に戻し、1 日ずつ進めて 30 回呼ぶ。取った回数は 1 のまま
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 12:48）
- 根拠: 足した再現の試験（test/ideas-feeds.test.ts の「進んでいた時計で取ったあと、時計が戻ったら取り直す」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-108 機械の時計が進んでいる間にモデルの読み込みに失敗すると、時計を直したあと、30 日を過ぎても、その置き方を避け続ける
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:04
- 知った所: auto-dev のバグ探し（日付を受け取る関数に、境い目と、戻った時計の値を渡した）
- Issue: #370
- 症状: src/runtime/placement-history.ts の failedFor は now - failedAt が 30 日を超えたかだけを見るので、failedAt が今より先だと、その時刻に 30 日を足した日まで避ける。1 年進んでいれば約 13 か月、GPU に多く載せる段を飛ばし、遅い段で読む。記録はファイルに残る
- 再現の手順: failedAt が 2027-12-28 の覚えを failedFor と avoidFailed に渡し、now を 2026-12-28・2027-06-01・2028-01-20・2028-02-01 にする。初めの 3 つは memory を返して段を避け、2028-02-01 で初めて避けなくなる
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 12:48）
- 根拠: 足した再現の試験（test/placement-history.test.ts の「今より先の時刻の覚えは使わない」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-109 スマホのパスフレーズを 5 回間違えたあとで機械の時計が戻ると、受け付けない時間が、10 分ではなく、戻った分だけ延びる
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:04
- 知った所: auto-dev のバグ探し（日付を受け取る関数に、境い目と、戻った時計の値を渡した）
- Issue: #371
- 症状: src/ui/phone.ts の pair は now - t < FAIL_WINDOW_MS だけを見るので、間違えた時刻 t が今より先だと、窓の中に残り続ける。記録は手元の記憶だけなので、立ち上げ直すか、パスフレーズを作り直せば解ける
- 再現の手順: PhoneAccess に now を渡し、違うパスフレーズで pair を 6 回呼ぶ。now を 1 時間戻し、正しいパスフレーズで呼ぶ。429 で「あと 70 分」と返る
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 12:48）
- 根拠: 足した再現の試験（test/phone.test.ts の「間違いが続いたあとで時計が戻っても、断るのは 10 分まで」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-110 機械の時計が戻ると、戻った分の時間、作業場の決まり（AGENTS.md など）を読み直さず、直す前の決まりで書き続ける
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:59
- 知った所: B-107〜B-109 と同じ書き方（今との差だけで比べる所）を git grep で探した
- Issue: #372
- 症状: src/agent/project-rules.ts の all は、今と前に見た時刻の差が間隔より小さいかだけを見るので、前に見た時刻が今より先だと、差が負になり、前に読んだものを返し続ける。覚えは手元の記憶だけなので、立ち上げ直せば読み直す
- 再現の手順: ProjectRules に間隔 1 秒を渡し、block を時刻 10,000,000 で呼ぶ。AGENTS.md を書き換え、時刻を 1 時間戻して block を呼ぶ。前の決まりが返る
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 13:01）
- 根拠: 足した再現の試験（test/project-rules.test.ts の「時計が戻ったら読み直す」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-111 機械の時計が戻ると、戻った分の時間、変える前の試験の結果を流し直さず、古い結果と比べ続ける
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:59
- 知った所: B-107〜B-109 と同じ書き方（今との差だけで比べる所）を git grep で探した
- Issue: #373
- 症状: src/agent/baseline.ts の measure と remembered は、今と覚えた時刻の差が覚えている長さより小さいかだけを見るので、覚えた時刻が今より先だと、覚えを新しいと数え続ける。覚えは手元の記憶だけなので、立ち上げ直せば流し直す
- 再現の手順: BaselineProbe に maxAgeMs 1000 と now を渡し、時刻 10,000 で measure を呼ぶ。時刻を 5,000 に戻して measure を呼ぶ。cached が true で返り、コマンドは 1 回しか流れない
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 13:01）
- 根拠: 足した再現の試験（test/baseline.test.ts の「時計が戻ったら流し直す」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-112 機械の時計が進んでいる間に落ちたタブの、保存していない直しを、時計を直したあと、その時刻が来るまで引き取れない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:59
- 知った所: B-107〜B-109 と同じ書き方（今との差だけで比べる所）を git grep で探した
- Issue: #374
- 症状: src/ui/web/panels.js の aliveElsewhere は、今と合図の時刻の差が LIVE_MS より小さいかだけを見るので、合図の時刻が今より先だと、落ちたタブを生きていると数え続ける。合図はブラウザの保存先（localStorage）に残るので、開き直しても変わらない。その間、開いたパネルは保存した版を出し、別のパネルで保存していない直しの途中だと言う
- 再現の手順: localStorage に、別のタブの名札の預かりと、今より 1 時間先の時刻の合図（aas.live:名札）を書いてから、そのファイルを開く。預かりを引き取らず、保存した版が出る
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 13:01）
- 根拠: 足した再現の試験（test/panel-editor.test.ts の「進んでいた時計で書いた合図は、落ちたタブと見て引き取る」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-113 機械の時計が進んでいる間に繋いだスマホのトークンが、時計を直したあと、30 日を超えて効き続ける
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:59
- 知った所: B-107〜B-109 と同じ書き方（今との差だけで比べる所）を git grep で探した
- Issue: #375
- 症状: src/ui/phone.ts の pair は、期限を、今に 30 日を足した時刻で書き、allows は、期限が今より先かだけを見る。時計が 1 年進んでいる間に渡したトークンは、時計を直したあと、1 年と 30 日効く。パスフレーズを作り直せば、全部のトークンが効かなくなる
- 再現の手順: PhoneAccess に now を渡し、時刻を 400 日目にして pair でトークンを受け取る。時刻を 365 日戻して allows を呼ぶ。true が返る（期限は、今から 395 日先）
- 直したコミット: 8e0ce4814af3c2455d93e5e34eb562b2ab1a1078
- 修正版:
- 直した日: 2026-12-28 13:08
- 担当: 親のセッション（2026-12-28 13:01）
- 根拠: 足した再現の試験（test/phone.test.ts の「進んでいた時計で渡したトークンは、時計が戻ったら効かない」）は、直す前の src では落ち、直したあとは通る。直しを入れた 7 ファイルの試験は、直す前の src（f08519ea）では tests 191・pass 182・fail 9、直したあとは pass 191・fail 0。型チェックは通った。本物の機械の時計を動かした回は無い

## B-114 動いている間に機械の時計が戻ると、経過を時刻の差で数えている所が、戻った分だけ遅れる（返事の途中の合図が止まる、停滞の見張りと作業の持ち時間が延びる、取得の進み具合が止まって見える）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 12:59
- 知った所: B-107〜B-109 と同じ書き方（今との差だけで比べる所）を git grep で探した
- Issue: #376
- 症状: 経過を Date.now() の差で数えている所: src/runtime/inproc.ts（黙っている間の合図）、src/providers/openai-compatible.ts（停滞の見張りの上限）、src/harness/loop.ts（作業の持ち時間）、src/runtime/model-install.ts（取得の進み具合を出す間隔）、src/ui/server.ts（機械の様子の 15 秒の覚え）、src/harness/idle-modes.ts（最後に変えた時刻）、src/cli/ui.ts と src/ui/web/panels.js（出す文の長さ）。時計が戻ると、差が負になり、戻った分の時間、合図を出さない・上限に達しない。プロセスの中の変数どうしなので、立ち上げ直せば戻る。直し方の見込み: 経過は、戻らない時計（performance.now()）で数える
- 再現の手順: コードを読んで見つけた。時計を戻した回は、まだ動かしていない（直すときに、再現の試験を先に書く）
- 直したコミット: 80f433c2
- 修正版:
- 直した日: 2026-12-28 14:28
- 担当: 親のセッション（2026-12-28 13:01）
- 根拠: 再現の試験 7 本（合図、停滞の上限、持ち時間、取得の進み具合、降ろす順、錠の期限、最後に変えた時刻）は、直す前の src では落ち（node scripts/run-tests.mjs の tests 92・fail 7）、直したあとは通った。全部の試験は tests 5823・pass 5810・fail 0・skipped 13、型チェックは exit 0

## B-115 落ちたプロセスが残した錠の時刻が今より先だと、時計が追いつくまで古い錠として消せず、その記録の保存が、毎回待ってから失敗する
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 13:49
- 知った所: B-114 の調べで、src/core/file-lock.ts を読んだ
- Issue: #378
- 症状: 機械の時計が進んでいた間に、保存の途中でプロセスが落ちると、錠（記録の名前に .lock を付けたファイル）が残る。時計を直したあと、錠の更新時刻は今より先になる。src/core/file-lock.ts は、錠の古さを今との差で出すので、差が負になり、時計が追いつくまで、古い錠（既定は 5 秒）と見ない。その間、その記録の保存は、毎回、期限（既定は 2 秒）まで待って失敗する。
- 再現の手順: x.json.lock を置いて、更新時刻を 1 時間先にする。withFileLock('x.json', …, { staleMs: 100, timeoutMs: 1500 }) が、錠を取れずに FileLockBusy を投げる（test/cross-process-journals.test.ts）
- 直したコミット: 80f433c2
- 修正版:
- 直した日: 2026-12-28 14:28
- 担当: 親のセッション（2026-12-28 13:50）
- 根拠: 再現の試験（test/cross-process-journals.test.ts の「落ちたプロセスが残した錠の時刻が今より先でも、見続けた長さで古い錠と見て、消して取り直す」）は、直す前は落ち、直したあとは通った。対の試験（見続けた長さが届くまでは消さない）も通った。全部の試験は tests 5823・pass 5810・fail 0・skipped 13、型チェックは exit 0

## B-116 動いている間に機械の時計が戻ると、そのあとでやめたやり残しが、画面の「戻す」に並ばない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 13:50
- 知った所: B-114 の調べで、src/ui/server.ts を読んだ
- Issue: #379
- 症状: src/ui/server.ts は、立ち上げた時刻より後にやめた分だけを「戻す」に並べる。機械の時計が戻ると、やめた時刻が立ち上げた時刻より前になり、時計が追いつくまで並ばない。押し間違えてやめた依頼を、画面から戻せない。
- 再現の手順: 本体を立ち上げ、依頼を出してやり残しを作り、機械の時計を 1 時間戻してから、やり残しをやめる。GET /api/unfinished の canceled が空になる（test/resume.test.ts）
- 直したコミット: 80f433c2
- 修正版:
- 直した日: 2026-12-28 14:28
- 担当: 親のセッション（2026-12-28 13:50）
- 根拠: 再現の試験（test/resume.test.ts の「動いている間に機械の時計が戻っても、そのあとでやめたものは、戻す口に並ぶ」）は、直す前は落ち、直したあとは通った。全部の試験は tests 5823・pass 5810・fail 0・skipped 13、型チェックは exit 0

## B-117 動いている間に時計が合わせ直されると、共有のフォルダの錠の古さを、合わせ直した分だけ読み違える（ほかが今持っている錠を、古い錠として消すことがある）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 13:50
- 知った所: B-114 の調べで、src/core/file-lock.ts を読んだ
- Issue: #380
- 症状: src/core/file-lock.ts は、フォルダの時計とこの機械の時計のずれを、フォルダごとに 1 回だけ測って覚える。動いている間に、この機械の時計か、フォルダの側の時計が合わせ直されると、ずれが変わるのに、覚えた値を使い続ける。この機械の時計が進んだ（か、フォルダの側が戻った）ときは、ほかのプロセスが今持っている錠を古い錠と見て消し、2 つが同時に書いて、後の書き込みが前を消す。逆のときは、落ちたプロセスの錠を、ずれた分だけ長く消せない。
- 再現の手順: withFileLock を 1 回呼んでずれを測らせたあと、Date.now を 1 時間進め、ほかの錠（99999 busy）を今置く。withFileLock(…, { timeoutMs: 100 }) が、錠を消して中を動かす（test/cross-process-journals.test.ts）
- 直したコミット: 80f433c2
- 修正版:
- 直した日: 2026-12-28 14:28
- 担当: 親のセッション（2026-12-28 13:50）
- 根拠: 再現の試験 2 本（test/cross-process-journals.test.ts の「ずれを測り直す」「測ったずれを、長くは使い続けない」）は、直す前の形では落ち（tests 17・fail 3 のうちの 2 本）、直したあとは通った。全部の試験は tests 5823・pass 5810・fail 0・skipped 13、型チェックは exit 0

## B-118 困ったときの報告が、時刻が今より先の点検（doctor）の結果を、新しいと数えて使い回す
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 14:14
- 知った所: 自分で見つけた（B-107 から B-113 と同じ形を、差を変数に入れてから比べる書き方で探した）
- Issue: #381
- 症状: src/cli/report.ts の recentDoctor は、点検の記録の更新時刻と今の差（ageMs）が上限より大きいかだけを見る。機械の時計が進んでいた間に残した記録は、時計を合わせ直したあと、差が負になり、時計が追いつくまで新しいと数えられ続ける。報告には古い点検の結果が入り、「直近の doctor（-N 分前）」と負の数が出る
- 再現の手順: 一時の場所の reports/ に doctor-YYYYMMDD-HHMM.txt を置き、utimes で更新時刻を 2 日先にして、buildReport を呼ぶ。doctor は回らず、置いた中身が報告に入る（test/report.test.ts の「直近の doctor の時刻が今より先なら…」）
- 直したコミット: 80f433c2
- 修正版:
- 直した日: 2026-12-28 14:28
- 担当: 親のセッション（2026-12-28 14:14）
- 根拠: 再現の試験（test/report.test.ts の「直近の doctor の時刻が今より先なら、使い回さずに、その場で回す」）は、直す前は落ち（tests 20・fail 1）、直したあとは通った（tests 22・fail 0）。見張りの試験は、src/cli/report.ts を直す前の中身に戻すと落ちた。全部の試験は tests 5823・pass 5810・fail 0・skipped 13、型チェックは exit 0

## B-119 問いの中の式の値が 16 桁を超えると、この機械で計算した正しい値として、違う値を system に載せる（123456789 × 987654321 に 121932631112635260 を載せる。正しくは 121932631112635269）。9007199254740993 + 1 は 9007199254740992、99999999999 × 99999999999 は 9.9999999998e+21 になる。小数も、12 桁を超えると丸めた値を正しい値として載せる（1234567.891 × 1234567.891 に 1524157877490）
- 重さ: 致命的
- 状態: 修正済み
- 見つけた日: 2026-12-28 16:53
- 知った所: 自分で見つけた（成果物 8 の調べの途中で、src/core/arithmetic.ts を読んで動かした）
- Issue: #383
- 症状: 問いの中の式の値が 16 桁を超えると、この機械で計算した正しい値として、違う値を system に載せる（123456789 × 987654321 に 121932631112635260 を載せる。正しくは 121932631112635269）。9007199254740993 + 1 は 9007199254740992、99999999999 × 99999999999 は 9.9999999998e+21 になる。小数も、12 桁を超えると丸めた値を正しい値として載せる（1234567.891 × 1234567.891 に 1524157877490）
- 再現の手順: node --input-type=module -e "const { arithmeticIn } = await import('./src/core/arithmetic.ts'); console.log(arithmeticIn('123456789 × 987654321 は?'))" を動かすと、value が 121932631112635260 と出る
- 直したコミット: 832bc80dc6b6a6c6f853c87913f9a0c567460372
- 修正版: 0.14.3
- 直した日: 2026-12-28 17:41
- 担当: 親のセッション（2026-12-28 16:53）
- 根拠: test/weather.test.ts の「桁の多い値も、丸めずにそのまま出す」が、直す前のコードでは落ち、直したあとは通る。式 6 万本（種を固定）を、別に組んだ分数の計算と突き合わせて、誤りは 0

## B-120 確かめで答え直させる回（押し戻しの回）に、問いの中の式の値が system から消える。最後の一言が押し戻しの文なので、式が無いと読んで、計算した値を載せない。小さいモデルは、答え直しの回に自分で計算することになる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-28 16:59
- 知った所: 自分で見つけた（B-119 の直しの途中で、src/core/network-provider.ts の式を読む所を読んで、試験で確かめた）
- Issue: #384
- 症状: 確かめで答え直させる回（押し戻しの回）に、問いの中の式の値が system から消える。最後の一言が押し戻しの文なので、式が無いと読んで、計算した値を載せない。小さいモデルは、答え直しの回に自分で計算することになる
- 再現の手順: test/weather.test.ts の「押し戻しの回にも、その前の利用者の一言の式の値を system に載せる」を、直す前のコードで回すと落ちる（会話は、利用者の「1234 × 5678 は?」、モデルの答え、押し戻しの文の 3 つ。送り口に渡る system に 1234 × 5678 = 7006652 が無い）
- 直したコミット: 832bc80dc6b6a6c6f853c87913f9a0c567460372
- 修正版: 0.14.3
- 直した日: 2026-12-28 17:41
- 担当: 親のセッション（2026-12-28 17:00）
- 根拠: test/weather.test.ts の「押し戻しの回にも、その前の利用者の一言の式の値を system に載せる」が、直す前のコードでは落ち、直したあとは通る

## B-121 数字やカンマが長く並ぶ貼り付け（数の配列を 1 行にした JSON、カンマ区切りの 1 行、長い数字）を送ると、問いの中の式を探す正規表現が長さの 2 乗の時間をかけ、その間、本体が固まる（2 万個の数の配列 124,126 字で 55 秒、5 千個の 28,412 字で 2.6 秒、3 万桁の数字で 4.2 秒。同期の計算なので、その間はほかの頼みも進まない）
- 重さ: 致命的
- 状態: 修正済み
- 見つけた日: 2026-12-28 17:14
- 知った所: 自分で見つけた（B-119 の直しの途中で、長い入力で時間を測った）
- Issue: #385
- 症状: 数字やカンマが長く並ぶ貼り付け（数の配列を 1 行にした JSON、カンマ区切りの 1 行、長い数字）を送ると、問いの中の式を探す正規表現が長さの 2 乗の時間をかけ、その間、本体が固まる（2 万個の数の配列 124,126 字で 55 秒、5 千個の 28,412 字で 2.6 秒、3 万桁の数字で 4.2 秒。同期の計算なので、その間はほかの頼みも進まない）
- 再現の手順: node --input-type=module -e "const { arithmeticIn } = await import('./src/core/arithmetic.ts'); const t = JSON.stringify(Array.from({ length: 20000 }, (_, i) => i * 7)); console.time('t'); arithmeticIn(t); console.timeEnd('t')" を、直す前のコードで動かすと、55 秒ほどかかる
- 直したコミット: 832bc80dc6b6a6c6f853c87913f9a0c567460372
- 修正版: 0.14.3
- 直した日: 2026-12-28 17:41
- 担当: 親のセッション（2026-12-28 17:15）
- 根拠: 式でない長い並び 5 つ（数の配列 1 万個、小数 5 千個、数字 10 万桁、括弧 5 万、空白 5 万）が、直す前は合わせて 70.1 秒、直したあとは 9 ms。test/weather.test.ts の「数字やカンマが長く並ぶ貼り付けで、固まらない」が通る

## B-122 括弧を深く重ねた式（3000 段ほど）が問いに在ると、式を計算する所が RangeError（Maximum call stack size exceeded）を投げる。ネットワークの送り口は、この例外を受け止めずに上へ投げる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-28 17:15
- 知った所: 自分で見つけた（B-119 の直しの途中で、長い入力を試した）
- Issue: #386
- 症状: 括弧を深く重ねた式（3000 段ほど）が問いに在ると、式を計算する所が RangeError（Maximum call stack size exceeded）を投げる。ネットワークの送り口は、この例外を受け止めずに上へ投げる
- 再現の手順: node --input-type=module -e "const { arithmeticIn } = await import('./src/core/arithmetic.ts'); arithmeticIn('('.repeat(3000) + '1 + 2' + ')'.repeat(3000) + ' × 3')" を、直す前のコードで動かすと、RangeError で終わる
- 直したコミット: 832bc80dc6b6a6c6f853c87913f9a0c567460372
- 修正版: 0.14.3
- 直した日: 2026-12-28 17:41
- 担当: 親のセッション（2026-12-28 17:15）
- 根拠: 括弧 3000 段の式が、直す前のコードでは RangeError を投げ、直したあとは空の結果を返す。test/weather.test.ts の「括弧を深く重ねた式で、例外を投げない」が通る

## B-123 問いの中の、数でない物の一部を式と読み、その値を「この機械で計算した正しい値」として system に載せる。16 進の数（「0x10 は 10 進数でいくつ?」に「0x10 = 0」）、指数の形（「1e5 + 1 は?」に「5 + 1 = 6」、「1.5e3 × 2 は?」に「3 × 2 = 6」）、小数点で始まる数（「.5 + 1 は?」に「5 + 1 = 6」）、名前や関数の後ろの数（「sqrt(16) + 1 は?」に「(16) + 1 = 17」、「a2 + 3」に「2 + 3 = 5」）、式の続きを落とした途中までの値（「50 × 20% は?」に「50 × 20 = 1000」、「2 + 3^2 は?」に「2 + 3 = 5」、「2 + 3x = 11 を解いて」に「2 + 3 = 5」、「x - 2 + 3」に「2 + 3 = 5」）、空白や下線で桁を区切った数（「1 000 × 3 は?」に「000 × 3 = 0」）
- 重さ: 致命的
- 状態: 修正済み
- 見つけた日: 2026-12-28 17:30
- 知った所: 自分で見つけた（B-119 の直しの途中で、数でない物の読み方を試した）
- Issue: #387
- 症状: 問いの中の、数でない物の一部を式と読み、その値を「この機械で計算した正しい値」として system に載せる。16 進の数（「0x10 は 10 進数でいくつ?」に「0x10 = 0」）、指数の形（「1e5 + 1 は?」に「5 + 1 = 6」、「1.5e3 × 2 は?」に「3 × 2 = 6」）、小数点で始まる数（「.5 + 1 は?」に「5 + 1 = 6」）、名前や関数の後ろの数（「sqrt(16) + 1 は?」に「(16) + 1 = 17」、「a2 + 3」に「2 + 3 = 5」）、式の続きを落とした途中までの値（「50 × 20% は?」に「50 × 20 = 1000」、「2 + 3^2 は?」に「2 + 3 = 5」、「2 + 3x = 11 を解いて」に「2 + 3 = 5」、「x - 2 + 3」に「2 + 3 = 5」）、空白や下線で桁を区切った数（「1 000 × 3 は?」に「000 × 3 = 0」）
- 再現の手順: node --input-type=module -e "const { arithmeticIn } = await import('./src/core/arithmetic.ts'); for (const q of ['0x10 は 10 進数でいくつ?', '1e5 + 1 は?', '50 × 20% は?', '2 + 3^2 は?', 'sqrt(16) + 1 は?']) console.log(q, JSON.stringify(arithmeticIn(q)))" を動かすと、どの問いにも、問いの式とは違う式の値が出る
- 直したコミット: 654f283086afe358c9dae403676325852ae6bd88
- 修正版: 0.14.4
- 直した日: 2026-12-31 23:03
- 担当: 親のセッション（2026-12-31 22:57）、前: 親のセッション（2026-12-28 17:31）
- 根拠: 再現の試験（test/weather.test.ts の「数でない物の一部を、式と読まない」「式の一部だけを、式と読まない」「行の頭の - + * を、前の行から続く演算子と読まない」）が、直す前のコードで落ち、直したあとは式の試験 41 本が Node 22 と Node 24 で通った

## B-124 スラッシュで書いた日付（2026/12/28）を割り算と読み、その値（6.02976190476）を「この機械で計算した正しい値」として system に載せる。ハイフンの日付（2026-12-28）は式と読まない決まりが在るが、スラッシュの日付には当たらない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2026-12-28 17:31
- 知った所: 自分で見つけた（B-119 の直しの途中で、数でない物の読み方を試した）
- Issue: #388
- 症状: スラッシュで書いた日付（2026/12/28）を割り算と読み、その値（6.02976190476）を「この機械で計算した正しい値」として system に載せる。ハイフンの日付（2026-12-28）は式と読まない決まりが在るが、スラッシュの日付には当たらない
- 再現の手順: node --input-type=module -e "const { arithmeticIn } = await import('./src/core/arithmetic.ts'); console.log(JSON.stringify(arithmeticIn('2026/12/28 から 2027/1/5 まで何日?')))" を動かすと、2026/12/28 = 6.02976190476 と 2027/1/5 = 405.4 が出る
- 直したコミット: 654f283086afe358c9dae403676325852ae6bd88
- 修正版: 0.14.4
- 直した日: 2026-12-31 23:03
- 担当: 親のセッション（2026-12-31 22:57）、前: 親のセッション（2026-12-28 17:31）
- 根拠: 再現の試験（test/weather.test.ts の「日付や番号を、式と読まない」）が、直す前のコードで落ち、直したあとは式の試験 41 本が Node 22 と Node 24 で通った

## B-125 式のすぐ後ろに句点やカンマが在ると（「What is 12 × 12.」「12 × 12, 5 + 5 を計算して」の 1 つめ）、その式を読まず、計算した値を載せない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2026-12-28 17:31
- 知った所: 自分で見つけた（B-119 の直しの途中で、数でない物の読み方を試した）
- Issue: #389
- 症状: 式のすぐ後ろに句点やカンマが在ると（「What is 12 × 12.」「12 × 12, 5 + 5 を計算して」の 1 つめ）、その式を読まず、計算した値を載せない
- 再現の手順: node --input-type=module -e "const { arithmeticIn } = await import('./src/core/arithmetic.ts'); console.log(JSON.stringify(arithmeticIn('What is 12 × 12.')), JSON.stringify(arithmeticIn('12 × 12, 5 + 5 を計算して')))" を動かすと、1 つめは空、2 つめは 5 + 5 だけが出る
- 直したコミット: 654f283086afe358c9dae403676325852ae6bd88
- 修正版: 0.14.4
- 直した日: 2026-12-31 23:03
- 担当: 親のセッション（2026-12-28 17:31）
- 根拠: 再現の試験（test/weather.test.ts の「式の前後の句読点と、片方だけの括弧は、式に入れない」）が、直す前のコードで落ち、直したあとは式の試験 41 本が Node 22 と Node 24 で通った

## B-126 run_command が、引用符の中の ; | & でも命令を切るので、モデルが自分の書いたコードを確かめる 1 行（node -e "const f = require('./a.js'); console.log(f(1))"）を「許可されていないコマンドです: console.log(…」と断る。小さいモデルは同じ命令を 3 回繰り返して、確かめられないまま終える
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-01 09:22
- 知った所: 物差し（scripts/check-code.mjs）の Qwen3.5-4B の会話の記録（2027-01-01、code-write-slug）
- Issue: #392
- 症状: run_command が、引用符の中の ; | & でも命令を切るので、モデルが自分の書いたコードを確かめる 1 行（node -e "const f = require('./a.js'); console.log(f(1))"）を「許可されていないコマンドです: console.log(…」と断る。小さいモデルは同じ命令を 3 回繰り返して、確かめられないまま終える
- 再現の手順: createRunCommandTool({}) の run に { command: 'node -e "const a = 1; console.log(a)"' } を渡すと、isError が true で「許可されていないコマンドです: console.log(a)"」が返る（src/agent/tools/shell.ts の splitChain が、引用符を見ずに正規表現で切る）
- 直したコミット: dd4c4d05
- 修正版:
- 直した日: 2027-01-01 09:47
- 担当: 親のセッション（2027-01-01 09:22）

## B-127 訊いただけの頼み（「a.txt の中身を教えて」「a.txt に何が書いてあるか教えて」）の答えにコードの塊が 1 つ在ると、本体が、その塊を、頼みに出てきたファイルに書き込もうとする
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-01 12:59
- 知った所: 物差し（check-code）の会話の記録を読んで足した試験
- Issue: #393
- 症状: 訊いただけの頼み（「a.txt の中身を教えて」「a.txt に何が書いてあるか教えて」）の答えにコードの塊が 1 つ在ると、本体が、その塊を、頼みに出てきたファイルに書き込もうとする
- 再現の手順: test/nudge.test.ts の「a.txt の中身を教えて」の試験。作業の頼みとして回し、モデルがツールを使わずに、コードの塊を 1 つ添えて答える。直す前は、a.txt の中身が、答えの写し（もとの）に替わった。本体の既定では、読んでいないファイルの上書きを決まりが止め、書き込みは利用者の許可を通る
- 直したコミット: c8a79593
- 修正版:
- 直した日: 2027-01-02 02:17
- 担当: 親のセッション（2027-01-01 13:00）

## B-128 GitHub を繋いで issue を 1 件訊くと、GPU の無い機械の手元のモデルでは、12 分たっても答えが出ない（ツールの定義と返りが大きく、時間切れになった判じが裏で読み続けて、会話の続きを読み直させる）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 03:02
- 知った所: 本物の GitHub に繋いだ確かめ（2027-01-02）
- Issue: #394
- 症状: GitHub を繋いで issue を 1 件訊くと、GPU の無い機械の手元のモデルでは、12 分たっても答えが出ない（ツールの定義と返りが大きく、時間切れになった判じが裏で読み続けて、会話の続きを読み直させる）
- 再現の手順: 札「GitHub（手元で動かす）」を繋ぎ、4B のモデル（Q4_K_M、CPU 4 コア、文脈 32,768）で「GitHub の <owner>/<repo> の issue <番号> の題と、open か closed かを教えて」と頼む。1 手目で get_issue を正しく呼ぶが、12 分で時間切れになる。記録（ui.log）では、1 手目の入力は 8,156 トークン（繋がない回は 3,282）で 237 秒、返り（6,473 字）の判じは 8 秒で切られたあとも 454 秒読み続け、2 手目は 10,750 トークンを頭から読み直して 447 秒かかった
- 直したコミット: 8013ebb7
- 修正版:
- 直した日: 2027-01-02 05:09
- 担当: 親のセッション（2027-01-02 03:02）

## B-129 新しい会話を始めたあと（と、会話を切り替えたあと）の最初の一言が、前の会話の最後の回を「直前の指示・こちらがしたこと」として、指摘かどうかを判じられる。指摘でない新しい頼みが指摘と読まれ、「二度としないこと」に覚えられる（以後の頼みの決まりの文に毎回載る）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 04:37
- 知った所: 本物の GitHub と 4B のモデルの通し（2027-01-02。親のセッション）
- Issue: #397
- 症状: 新しい会話を始めたあと（と、会話を切り替えたあと）の最初の一言が、前の会話の最後の回を「直前の指示・こちらがしたこと」として、指摘かどうかを判じられる。指摘でない新しい頼みが指摘と読まれ、「二度としないこと」に覚えられる（以後の頼みの決まりの文に毎回載る）
- 再現の手順: 1) 手元のモデル（Qwen3.5-4B）で、GitHub の issue を 1 件訊いて答えをもらう。2) 「新しい会話」を押す（POST /api/conversations）。3) 別の頼み（open の issue を 3 件挙げて）を送る。4) 頼みが終わったあと、記録（state/logs/ui.log）に「覚えました（二度としないこと）: issue 393 の題とステータスを返すよう依頼された時 のときに、使った道具や作業場の確認をせず、即座に回答を返した」と出て、次の頼みから入力が 112 トークン増える（毎回ではない。同じ流れの 2 回のうち 1 回）。原因: Conversation.reset() と restore() が、やりとり（history）だけを空にして、直前の回（lastTurn）を残す。Session の situation.when と did が、前の会話の回のまま判じ手に渡る
- 直したコミット: f194ab70
- 修正版:
- 直した日: 2027-01-02 05:09
- 担当: 親のセッション（2027-01-02 04:37）

## B-130 本体を組んだ直後（アプリを立ち上げて最初の頼み、札を繋いだ直後の頼み）に GitHub のことを訊くと、外の相手に繋がる前に回が始まり、GitHub のツールがモデルに渡らない。モデルは fetch_url で API を見に行こうとして断られ、アクセスが許可されていないと答える。その間、設定の画面は「つながりませんでした: 理由は不明」と出す（繋いでいる途中という状態を、本体も画面も持っていない）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 04:46
- 知った所: 本物の GitHub と手元のモデル（Qwen3.5-4B）で、札 GitHub の遠くの道を通した回（2027-01-02）
- Issue: #398
- 症状: 本体を組んだ直後（アプリを立ち上げて最初の頼み、札を繋いだ直後の頼み）に GitHub のことを訊くと、外の相手に繋がる前に回が始まり、GitHub のツールがモデルに渡らない。モデルは fetch_url で API を見に行こうとして断られ、アクセスが許可されていないと答える。その間、設定の画面は「つながりませんでした: 理由は不明」と出す（繋いでいる途中という状態を、本体も画面も持っていない）
- 再現の手順: 1. GitHub の札を繋いだ設定で本体を立ち上げる。2. すぐに GitHub の issue を 1 件訊く頼みを送る。3. 記録（ui.log）で、最初の入力のトークンが GitHub のツールの分だけ少なく、「外のツールに繋がりました」の行が頼みの始まりより後に出る。4. その間に GET /api/mcp を読むと running false・failure null・tried true で、画面は「つながりませんでした: 理由は不明」と出す
- 直したコミット: 1db45af4
- 修正版:
- 直した日: 2027-01-02 05:09
- 担当: 親のセッション（2027-01-02 04:47）

## B-131 外のツールを呼ぶ前の許可の文が、引数を書かれた順のまま 200 字で切るので、長い一覧の引数（fields など）が先に書かれた呼び出しは、owner や repo が切れて、どのリポジトリへの呼び出しかが見えない
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2027-01-02 04:56
- 知った所: 本物の GitHub と手元のモデル（Qwen3.5-4B）で、札 GitHub の遠くの道を通した回（2027-01-02）
- Issue: #399
- 症状: 外のツールを呼ぶ前の許可の文が、引数を書かれた順のまま 200 字で切るので、長い一覧の引数（fields など）が先に書かれた呼び出しは、owner や repo が切れて、どのリポジトリへの呼び出しかが見えない
- 再現の手順: 1. 公式の GitHub のサーバーの list_pull_requests を、fields に 11 個の名前を書いた形で呼ばせる。2. 許可の項目（GET /api/approvals）の command を読むと、repo の値の途中で切れている
- 直したコミット: 5e100844
- 修正版:
- 直した日: 2027-01-02 05:09
- 担当: 親のセッション（2027-01-02 04:57）

## B-132 手元のモデル（Qwen3.5）で、ツールを続けて呼ぶと、呼ぶたびに前の手までの結果を読み直し、手が進むほど待ちが延びる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 14:35
- 知った所: 本物の GitHub での通しの記録
- Issue: #404
- 症状: 手元のモデル（Qwen3.5）で、ツールを続けて呼ぶと、呼ぶたびに前の手までの結果を読み直し、手が進むほど待ちが延びる
- 再現の手順: 4B で、ツールを何度も呼ぶ頼みを送り、記録の「新しく読んだのは N トークン」を手ごとに見る（128、191、254 … 840 と増え、待ちが 7 秒から 47 秒になった）
- 直したコミット: c9e85dee
- 修正版:
- 直した日: 2027-01-02 14:48
- 担当: 親のセッション（2027-01-02 14:35）

## B-133 手元のモデル（Qwen3.5）で、新しい頼みのたびに、前と同じ決まりとツールの定義を頭から読み直す
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 14:35
- 知った所: 本物の GitHub での通しの記録
- Issue: #405
- 症状: 手元のモデル（Qwen3.5）で、新しい頼みのたびに、前と同じ決まりとツールの定義を頭から読み直す
- 再現の手順: 4B で GitHub を繋ぎ、新しい会話で 2 つ続けて頼む。2 つ目の頼みも 5,751 トークンを全部読み、最初の 1 トークンまで 128 秒かかった
- 直したコミット: c9e85dee
- 修正版:
- 直した日: 2027-01-02 14:48
- 担当: 親のセッション（2027-01-02 14:35）

## B-134 問いかけのあと、同じ会話で作業を頼むと、問いかけの決まり（作業を頼まれたら「作業として進めますか」と訊く）が、作業の回の最初の決まりとして残る（Qwen3.5 など、KV を途中から消せないモデル）
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 15:32
- 知った所: 独立した見直し（読んだ分の使い回し。コードを読んで見つけ、別の 1 本が辿って確かめた）
- Issue: #406
- 症状: 問いかけのあと、同じ会話で作業を頼むと、問いかけの決まり（作業を頼まれたら「作業として進めますか」と訊く）が、作業の回の最初の決まりとして残る（Qwen3.5 など、KV を途中から消せないモデル）
- 再現の手順: carryOver（src/runtime/inproc.ts）に、前の回（決まりは DEFAULT_CHAT_SYSTEM、ツール無し）と、次の回（決まりは DEFAULT_SYSTEM、ツール有り）を渡すと、返った並びの先頭が、問いかけの決まりのまま
- 直したコミット: f80f168f
- 修正版:
- 直した日: 2027-01-02 15:49
- 担当: 親のセッション（2027-01-02 15:33）

## B-135 会話の途中で決まりの段落が消えても（短い一言の読み方、利用者が消した決まり）、消えたことがモデルに伝わらず、古い段落が効き続ける（Qwen3.5 など、KV を途中から消せないモデル）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2027-01-02 15:32
- 知った所: 独立した見直し（読んだ分の使い回し）
- Issue: #407
- 症状: 会話の途中で決まりの段落が消えても（短い一言の読み方、利用者が消した決まり）、消えたことがモデルに伝わらず、古い段落が効き続ける（Qwen3.5 など、KV を途中から消せないモデル）
- 再現の手順: carryOver に、前の回の決まり「A（空行）X」と、次の回の決まり「A」を渡すと、先頭が「A（空行）X」のまま、moved 0 で返る
- 直したコミット: b901effc
- 修正版:
- 直した日: 2027-01-02 15:49
- 担当: 親のセッション（2027-01-02 15:33）
- 根拠: 見出しを挙げて外れたと伝えるだけの前の直し（f80f168f）は、本物の 4B で効かなかった（8 つの問いのうち 4 つで、消した決まりに従い続けた。何も言わないのと同じ数）。決まりが消えたか変わった回は頭から読み直す形に変えた。試験は test/inproc-carry.test.ts と test/turn-notes.test.ts

## B-136 長い作業で古い結果が続けて縮むと、ツールの定義の終わりに置いたチェックポイントが先に捨てられ、次の頼みで頭から読み直す（Qwen3.5 など、KV を途中から消せないモデル）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2027-01-02 15:33
- 知った所: 独立した見直し（読んだ分の使い回し）
- Issue: #408
- 症状: 長い作業で古い結果が続けて縮むと、ツールの定義の終わりに置いたチェックポイントが先に捨てられ、次の頼みで頭から読み直す（Qwen3.5 など、KV を途中から消せないモデル）
- 再現の手順: 頭のチェックポイント（上限 2）を、ツールの定義の終わり、食い違い 1、食い違い 2 の順に置くと、いちばん古いツールの定義の分が捨てられる（src/runtime/keep-head.ts）
- 直したコミット: 4871e0b7
- 修正版:
- 直した日: 2027-01-02 15:49
- 担当: 親のセッション（2027-01-02 15:33）

## B-137 回している間の帯に進みの数が出ると、何をしているかの文が 107 px のうち 19 px しか見えず、読めない（画面の左上）
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2027-01-02 15:33
- 知った所: 画面で見た確かめ（進みの見せ方を直しているとき）
- Issue: #409
- 症状: 回している間の帯に進みの数が出ると、何をしているかの文が 107 px のうち 19 px しか見えず、読めない（画面の左上）
- 再現の手順: 進みの合図を送る相手に頼み、#runText の clientWidth と scrollWidth を測る（幅 1280 の窓で 19 と 107）
- 直したコミット: 28d077db
- 修正版:
- 直した日: 2027-01-02 15:49
- 担当: 親のセッション（2027-01-02 15:33）

## B-138 edit_file に find・replace と edits の両方を書くと、find・replace の分が黙って捨てられ、「更新」とだけ返る。手元のモデルは、文法で両方を必ず書くので、2 か所の直しの片方が消え、同じ直しを繰り返して止まる
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 15:53
- 知った所: 手元のモデルでコードを書く 14 課題の測り。落ちた課題の会話の記録を手ごとに読んだ
- Issue: #410
- 症状: edit_file に find・replace と edits の両方を書くと、find・replace の分が黙って捨てられ、「更新」とだけ返る。手元のモデルは、文法で両方を必ず書くので、2 か所の直しの片方が消え、同じ直しを繰り返して止まる
- 再現の手順: edit_file に {path, find: A, replace: B, edits: [{find: C, replace: D}]} を渡すと、C だけが直る。edits が何も変えない組（find と replace が同じ）なら「変更なし」と返り、A は直らない。14 課題の測り（2027-01-02、4B）で、edit_file の 18 回の呼び出しの全部が両方を書き、うち 8 回は中身が違っていた。code-fix-paginate と code-pass-test は、これで直せずに止まった
- 直したコミット: be25fa02
- 修正版:
- 直した日: 2027-01-02 16:01
- 担当: 親のセッション（2027-01-02 15:53）

## B-139 手元のモデル（Qwen）に、ツールの結果が、引用符で囲まれ、改行が \n・タブが \t と書かれた 1 行の文字で渡っている。read_file で読んだコードを、モデルが 1 行の文字列として読まされ、find に写し間違える
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 16:00
- 知った所: 14 課題の測りで落ちた課題の会話を読み、モデルが実際に読む文字の並びを、公式の型の出力と並べた
- Issue: #411
- 症状: 手元のモデル（Qwen）に、ツールの結果が、引用符で囲まれ、改行が \n・タブが \t と書かれた 1 行の文字で渡っている。read_file で読んだコードを、モデルが 1 行の文字列として読まされ、find に写し間違える
- 再現の手順: ライブラリ（node-llama-cpp 3.22.5）の Qwen の型で、read_file の結果が在る履歴を generateContextState に渡して、文字を出す。<tool_response> の中が "1\tconst a = …\n2\t…" の形になる。モデルに入っている公式の型（tokenizer.chat_template）は、生の文字のまま書く
- 直したコミット: caf18c9b
- 修正版:
- 直した日: 2027-01-02 16:22
- 担当: 親のセッション（2027-01-02 16:01）

## B-140 手元のモデルに、ツールの結果のたびに、空の返事と「道具の結果を踏まえて、続けてください。」という利用者の一言を読ませている。公式の型には無い並びで、4B は、その一言をそのまま答えとして返した
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 16:01
- 知った所: 14 課題の測りで落ちた課題の会話を読み、モデルが実際に読む文字の並びを、公式の型の出力と並べた
- Issue: #412
- 症状: 手元のモデルに、ツールの結果のたびに、空の返事と「道具の結果を踏まえて、続けてください。」という利用者の一言を読ませている。公式の型には無い並びで、4B は、その一言をそのまま答えとして返した
- 再現の手順: 履歴が［頼み、ツールの呼び出しと結果、促しの一言、空の返事］のとき、generateContextState の出力で、</tool_response> のあとが「assistant（空）→ user（促しの一言）→ assistant」になる。code-async-retry の会話（2027-01-02、4B）では、write_file の結果のあとの答えが、促しの一言そのものだった
- 直したコミット: caf18c9b
- 修正版:
- 直した日: 2027-01-02 16:22
- 担当: 親のセッション（2027-01-02 16:01）

## B-141 手元の Qwen3.5 に、ツールの引数を、JSON の文字列で書かせている。引用符や改行を含むコードを写し間違え、同じ直しを繰り返して止まる。モデルが学んだ公式の型では、引数は 1 つずつ、生の文字で書く
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 16:25
- 知った所: 14 課題の測りで落ちた課題の会話を読み、公式の型のまま頼んだ回と、同じ会話で比べた
- Issue: #413
- 症状: 手元の Qwen3.5 に、ツールの引数を、JSON の文字列で書かせている。引用符や改行を含むコードを写し間違え、同じ直しを繰り返して止まる。モデルが学んだ公式の型では、引数は 1 つずつ、生の文字で書く
- 再現の手順: 本物の 4B で、『greet.js の挨拶を Hi に直して』を頼む。いまの形では、edit_file の find に、閉じの引用符とカンマの混ざった文字（"Hello, ", ）を書き、6 手で直らない。公式の型の並び（<parameter=find> のあとに生の文字）で同じ会話を通すと、1 回で正しい find と replace を書く（2027-01-02）
- 直したコミット: 1a3f46ed
- 修正版:
- 直した日: 2027-01-02 17:30
- 担当: 親のセッション（2027-01-02 16:25）

## B-142 記録の『出力 N トークン・tok/s』が、ツールの呼び出しを組んだ分を数えず、ツールを呼んだ回が『出力 2 トークン・0.2 tok/s』になる。書く速さの実測も、その分だけ抜ける
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2027-01-02 16:29
- 知った所: 14 課題の測りの記録（measure-reuse-4b の ui.log）を、手ごとの時間の内訳に分けて読んだ
- Issue: #414
- 症状: 記録の『出力 N トークン・tok/s』が、ツールの呼び出しを組んだ分を数えず、ツールを呼んだ回が『出力 2 トークン・0.2 tok/s』になる。書く速さの実測も、その分だけ抜ける
- 再現の手順: 本物の 4B で、ツールを呼ばせる（ui.log の『答えました』の行）。試験は test/backend.test.ts（本文に 2 トークン、本文に出ない分 60 トークンで、出力 2 トークンと出る）
- 直したコミット: 733ba113
- 修正版:
- 直した日: 2027-01-02 16:31
- 担当: 親のセッション（2027-01-02 16:29）

## B-143 本文に書かれた Qwen の形のツールの呼び出しを拾うとき、文字の引数の引用符が外れ、数字だけの文字が数に変わり、直す場所に当たらない
- 重さ: 重い
- 状態: 修正済み
- 見つけた日: 2027-01-02 16:55
- 知った所: B-141 を直す途中で、読み取りの部分を読んで見つけた（2027-01-02）
- Issue: #415
- 症状: 本文に書かれた Qwen の形のツールの呼び出しを拾うとき、文字の引数の引用符が外れ、数字だけの文字が数に変わり、直す場所に当たらない
- 再現の手順: src/agent/tool-text.ts の extractToolCalls に、find が引用符つきの "Hello, " の edit_file の呼び出し（XML の形）を渡す。引数の find が、引用符の無い Hello, になる。find が 1 なら、文字ではなく数の 1 になる
- 直したコミット: 1a3f46ed
- 修正版:
- 直した日: 2027-01-02 17:30
- 担当: 親のセッション（2027-01-02 16:55）

## B-144 拒んだ書き込みの差分が残り、同じファイルへの「変更なし」の書き込みの回に、変わった物として会話に出る
- 重さ: 軽い
- 状態: 修正済み
- 見つけた日: 2027-01-02 17:09
- 知った所: 会話の入れ物（src/core/conversation.ts）の、会話を替えても残る項目を読んで見つけた（2027-01-02）
- Issue: #417
- 症状: 拒んだ書き込みの差分が残り、同じファイルへの「変更なし」の書き込みの回に、変わった物として会話に出る
- 再現の手順: 承認を「訊く」にして、AI が a.txt に書こうとしたのを拒む。そのあと AI が、今の中身のまま a.txt に書く（結果は「変更なし」）。会話に、拒んだ中身の差分が、変わった物として出る。ファイルは変わっていない
- 直したコミット: 1a3f46ed
- 修正版:
- 直した日: 2027-01-02 17:30
- 担当: 親のセッション（2027-01-02 17:09）
