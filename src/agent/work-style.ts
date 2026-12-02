/**
 * 利用者の理想の働き方（`docs/WORK-STYLE.md`）のうち、コードで止められるもの。
 *
 * 文章でお願いせず、実行の手前で見る。ここは純粋な判定だけを置き、
 * 押し戻しや差し込みは `loop.ts` が行う。
 *
 * - 確かめた主張: 「通りました」「動きました」と言うのに、この依頼で
 *   コマンドが一度も成功していないなら、そのまま完了にしない（verify-before-done）
 * - 短い一言: 「続けて」「それも」だけの依頼は、前の依頼から読む形を渡す。
 *   聞き返させない（prompt-from-context）
 */

/**
 * 確かめたと言い切る言い回し。「完了」「終わりました」は入れない
 * （書いただけで終わる依頼もあり、それは終わりの合図で見ている）。
 */
const VERIFIED_CLAIM = /(テスト|ビルド|型チェック|試験|check|test)[^。\n]{0,12}(通りました|通った|通っています|成功しました|パスしました)|動作を確認しました|動くことを確認しました|動きました|動作確認(済み|しました)/i;

/** 確かめていないと自分で言っている、または通らなかったと言っている。 */
const HONEST_NEGATIVE = /確かめていない|確かめていません|確認していない|確認していません|見ていない|未確認|通りませんでした|失敗しました|落ちました/;

/** 返事が、確かめたと言い切っているか（自分で「確かめていない」と添えていれば言い切りではない）。 */
export function claimsVerified(text: string): boolean {
  const t = String(text ?? '');
  if (HONEST_NEGATIVE.test(t)) return false;
  return VERIFIED_CLAIM.test(t);
}

/** コマンドを走らせるツール。これの成功だけを「確かめた」の根拠に数える。 */
export const RUN_TOOLS: ReadonlySet<string> = new Set(['run_command']);

/** 根拠の無い言い切りへの押し戻し。 */
export const UNBACKED_CLAIM_NUDGE =
  'この依頼で、コマンドはまだ一度も成功していません。'
  + '確かめたと書くなら、確かめるコマンド（テストやビルド）を run_command で実行してください。'
  + '実行できないなら、返事を「確かめていない」と書き直してください。';

/**
 * ファイルを書いた・直したと言い切る言い回し。物差し（docs/CODING.md）で、2B と 0.6B が、ファイルを書くツールを一度も
 * 成功させないまま「slug.js を作成しました」「修正が完了しました」と答えて終わった。
 */
const WRITTEN_CLAIM = /(作成|修正|変更|追加|実装|更新|保存|書き込み|書き換え|置き換え)(が|を|は)?(完了|終わり|終了)|(作成|修正|変更|追加|実装|更新|保存|書き換え|置き換え)(しました|いたしました|済み|されました)|(作り|直し|書き|書き込み|書き換え|足し)ました/;

/** 書いていない・出来なかったと自分で言っている。 */
const HONEST_UNWRITTEN = /書いていません|書けていません|書けませんでした|作成していません|作成できません|修正していません|修正できません|出来ていません|できていません|できませんでした|出来ませんでした|失敗しました/;

/** 返事が、ファイルを書いた・直したと言い切っているか（自分で「書いていない」と添えていれば言い切りではない）。 */
export function claimsWritten(text: string): boolean {
  const t = String(text ?? '');
  if (HONEST_UNWRITTEN.test(t)) return false;
  return WRITTEN_CLAIM.test(t);
}

/**
 * 頼みが、ファイルを作る・書く・直す・足す・消すことを求めているか。
 * 読む・見る・調べる・説明するだけの頼み（「CHANGELOG.md を読んで要約して」）は入れない。そういう頼みの答えは、要約の中に
 * 「機能を追加しました」「バグを修正しました」と書くことが在り、書いていないのに書いたと言ったと取り違えて、書かせに行っていた。
 */
const ASKS_TO_CHANGE = /作っ|作成|作る|つくっ|書いて|書き足|書き換え|書き直|書き込|追記|足して|加えて|追加|直して|直す|なおして|修正|変えて|変更|置き換え|実装|更新|消して|削除|リファクタ|改名|保存して|\b(?:create|write|fix|add|implement|update|change|modify|refactor|edit|rename|remove|delete|replace)\b/i;

/** 頼みが、ファイルを変えることを求めているか（`ASKS_TO_CHANGE`）。 */
export function asksToChange(text: string): boolean {
  return ASKS_TO_CHANGE.test(String(text ?? ''));
}

/** ファイルを書くツールが一度も成功していないのに、書いた・直したと答えたときの押し戻し。 */
export const UNWRITTEN_CLAIM_NUDGE =
  'ファイルを作った・直したと答えていますが、この頼みで、ファイルを書くツールはまだ一度も成功していません（ファイルは変わっていません）。'
  + 'コードを本文に書かず、ファイルを書くツール（write_file か edit_file）を呼んで、実際に書いてください。'
  + '書けないなら、返事を「書いていない」と書き直し、何が足りないかを書いてください。';

/** 作業の頼みで、コードを本文に書いたまま出力の上限で切れた（同じ並びの繰り返しで切った回も含む）ときの押し戻し。 */
export const CODE_CUTOFF_NUDGE =
  '返事が、コードを本文に書いたまま切れました（ファイルは出来ていません）。続きを本文に書かないでください。'
  + '説明を書かずに、ファイルを書くツール（write_file）を 1 つだけ呼び、要る中身だけを短く書いてください。';

/** 対象も形も書かれていない一言。前の依頼から読む。 */
const SHORT_UTTERANCE = /^(やれ|やって|それも|それで|同じように|同じく|続けて|続き|続行|もう一回|もう一度|再開|直して|なおして|進めて|頼む|お願い|ok|okay|はい|うん|go|continue)[。！!.\s]*$/i;

/** 短い一言なら true。長さだけでは決めない（「npm test」は短いが、対象がある）。 */
export function isShortUtterance(text: string): boolean {
  return SHORT_UTTERANCE.test(String(text ?? '').trim());
}

/** 渡すのは前の依頼の頭だけ。長い依頼をまるごと二重に載せない。 */
const PREVIOUS_CHARS = 400;

/**
 * 今の一言が短ければ、前の依頼から読む形を返す（システムプロンプトの末尾に足す）。
 * 前の依頼が無い、または今の一言が短くなければ undefined。
 */
export function expandShortUtterance(now: string, previous: string | undefined): string | undefined {
  if (!isShortUtterance(now)) return undefined;
  const prev = String(previous ?? '').trim();
  if (!prev) return undefined;
  const head = prev.length > PREVIOUS_CHARS ? `${prev.slice(0, PREVIOUS_CHARS)}…` : prev;
  return [
    '## 今の一言の読み方',
    `今の一言「${now.trim()}」には対象が書かれていません。前の依頼の続きとして読んでください。聞き返さないでください。`,
    `前の依頼: ${head}`,
    '最初に、読んだ形（対象・やること）を ↩ で始まる1行で書いてから動いてください。',
  ].join('\n');
}

/** 分からないと言って終える言い回し。 */
const GIVE_UP = /わかりません|分かりません|わからない|分からない|お答えできません|答えられません|知りません|情報がありません|情報を持っていません|確認できません|確認できない|入手できていません|入手できません|手元にありません|持ち合わせていません|分かりかねます|わかりかねます|お伝えできません|提供できません|データはありません|データがありません|取得することはできません|取得することができません|取得できません|アクセスする必要があります|アクセスできません|I don'?t know|I'?m not sure|cannot (?:answer|know)|no information/i;

/** 何を試したかを書いている（試してから分からないと言っている）。 */
const TRIED = /試しました|調べましたが|取れませんでした|取得できませんでした|繋がりませんでした|足りません|見つかりませんでした/;

/** 返事が、試さずに分からないと言って終えているか。長い答えの中の「分からない」は見ない。 */
export function givesUp(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length > 300 || TRIED.test(t)) return false;
  return GIVE_UP.test(t);
}

/** 試さずに分からないと言ったときの押し戻し。ツールがあれば使わせ、無ければ何が足りないかを書かせる。 */
export function giveUpNudge(hasTools: boolean): string {
  return hasTools
    ? 'まだ何も試していません。使えるツール（ネットワークの取得、ファイルの読み、コマンド）で調べてから答えてください。'
      + '調べられなかったら、何を試して何が足りないかを具体的に書いてください。'
    : '「分かりません」だけで終えないでください。渡された知識（知識の蔵、今の日時）と計算で答えられないか考えてから答えてください。'
      + 'それでも答えられなければ、何を試して何が足りないかを具体的に書いてください。';
}

/**
 * 作業の頼みに、「直します」「作成します」と言うだけで、ツールを呼ばずに返した。
 * 本物の重み（Qwen3.5-4B、Windows の check-work）で、「calc.js の add 関数が引き算になっているので、足し算に修正します。」で
 * 止まり、ファイルは直っていなかった。言い終えの「〜します」で見る（「しました」「です」は見ない）。長い答えは見ない
 */
const ANNOUNCES = /(?:します|しましょう|いたします|していきます|しますね)[。．.!！]?$/;

/** 返事が、これからやることを言っただけで終わっているか。 */
export function announcesAction(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length > 300) return false;
  return ANNOUNCES.test(t);
}

/** 本文が無いまま出力の上限で切れた（ツールの呼び出しを組みきれなかった）ときの押し戻し。 */
export const EMPTY_CUTOFF_NUDGE = '返事が出力の上限で切れ、本文もツールの呼び出しも最後まで書けていません。'
  + '説明を書かずに、ツールを 1 つだけ呼んでください。ファイルを直すなら、要る中身だけを短く書いてください';

/** やると言っただけで止まったときの押し戻し（一度だけ）。 */
export const ANNOUNCE_NUDGE = 'やると言っただけで、まだ何もしていません。説明を書かずに、いまツールを呼んで実行してください'
  + '（ファイルを作る・直すなら、ファイルを読む・書くツール）。';
