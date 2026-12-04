# 実際に開いた窓（windowOf）を Session へ届ける配線

バグ捜し報告書（2026-12-02）の AdaptiveAIStudio #1「windowOf が上の層に届いていない」
への設計メモと、直し方の記録。

## 追った経路

### 窓が生まれる所

- inproc: `src/runtime/inproc.ts` の `windowOf(ref)` が、配置計画どおりに実際に開いた
  コンテキストウィンドウを返す。子プロセス版は `src/runtime/inproc-host-client.ts`。
- llamacpp: `src/runtime/llamacpp.ts` の `windowOf(ref)` が、起動中の計画
  （`#running.get(ref).plan.contextLength`）を返す。プランナ
  （`src/runtime/planner.ts` の `planExecution`）は機械に合わせて
  `desiredContext` から context を縮める（劣化の3番目）ことがあり、
  **実際に開く窓は希望値以下**になる。llama-server には
  `--ctx-size = contextLength × parallel` で渡る。
- どちらも `LocalRuntime.windowOf?`（`src/runtime/local-runtime.ts`）として
  インターフェースには載っている。

### 窓が Session に届く所（inproc だけだった）

- `src/ui/server.ts` の `#configForSession()`： `runtime.kind` が inproc の
  ときだけ、読み込み済みモデルの `windowOf` を `config.runtime.contextSize` に
  写して Session へ渡す。kind が llamacpp なら冒頭で素通りする。
- `src/core/local-ready.ts` の `readyLocalModel()` / `withLocalCandidate()`：
  同じく inproc 専用（`runtime.id !== 'inproc'` で早期リターン）。
  こちらは ask-once（selftest）の道で、Session の予算は使わない。

### 窓が落ちる所

- `src/core/session.ts` の `Session.contextTokens` は
  `config.runtime.contextSize ?? config.runtime.desiredContext ?? 8192` だけを見る。
  llamacpp では contextSize が写されないので、**プランナが 2048 に縮めて開いても
  Session は desiredContext（例 32768）を返し続ける**。
- `contextTokens` は全予算の源：送り口の依頼（session.ts の Agent 生成）、
  考えごと、前置きの配分（SYSTEM_SHARE）、道具の出力予算・@メンション予算・
  stride の段決め（`src/agent/window.ts` ほか）。つまり見積りが大きいままだと
  刈り込みが全部甘くなり、開いた窓に入らない依頼が llama-server へ届き、
  **入らない分は llama-server が黙って落とす**（返事が来ない・途中で切れる、
  としてしか見えない）。

### なぜ「組むときに写す」方式では llamacpp に届かないか

- 窓はモデルを開いたときに決まる。Session は画面を開いた時点など、
  モデルを読む前に組まれることが普通にある。
- inproc では「候補が空なら組み直す」（`#rebuildIfCandidatesMissing`）が
  読み込み後に効くので、写す方式でも結果的に届いていた。
- llamacpp では候補は読み込みと無関係に決まる（設定の候補・繋ぎ先の一覧）
  ため、組み直しのきっかけが窓と連動しない。**写す方式のままでは、
  先に組まれた Session には永遠に届かない。**

## 直し方（最小）

**Session が、要るたびに実際の窓を訊く。**

- `SessionOptions` に `actualWindow?: () => number | undefined` を足す。
  ランタイムを持つ入口（画面）だけが渡す。既存の `abilities` や `escalate` と
  同じ「訊かれるたびに今の状態を読む」形で、この codeベースの流儀に合わせた。
- `Session.contextTokens` は、実際の窓が分かればそれを正とする。
  分からなければ従来の見積り（contextSize → desiredContext → 8192）。
  inproc の写し込み（contextSize = 実際の窓）とは矛盾しない（同じ値が返る）。
- **黙らない**： 実際の窓が見積りより狭いときは、warn を一度だけ流れに出す
  （同じ組合わせでは繰り返さない）。広いときは黙ってよい（刈りすぎは
  壊れる方向ではない）。
- 画面（`src/ui/server.ts` の `#buildSession`）は、`#runtime` の
  読み込み済み先頭モデルについて `windowOf` を引く関数を渡す。
  `#runtime` は送信の支度（`#readyToThink`）で必ず作られるので、
  送る時点では実物が入っている。まだ何も読んでいなければ undefined を返し、
  その間は従来の見積りで動く（今と同じ）。

### 触らないもの

- プランナ（planner.ts）の縮め方そのもの。縮める判断は正しい。届いていないのが問題。
- `#configForSession` の候補の組み立て。inproc の写し込みもそのまま
  （二重になっても同じ値なので害はない。片方だけ直してずれる形にしない）。
- preload の担い手（報告書 #2・#4）は別担当の作業範囲なので触らない。
