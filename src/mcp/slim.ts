/**
 * 外のツールが返した JSON から、モデルが使えない部分を落とす。
 *
 * REST の返りをそのまま渡す相手がいる（同梱の GitHub のサーバーは、issue 3 件の一覧で 20,623 字、1 件で 6,473 字を返した。
 * 2027-01-02 に本物で測った）。大半は、字下げと、GitHub の API のほかの口の住所（`comments_url`、`events_url` など）で、
 * 手元の小さいモデルは、読むだけで何分も使い、一覧を取ると文脈から溢れる。
 *
 * 落とすのは、読み手にとっての意味が変わらない物だけ:
 *   ・字下げと改行（詰めて書き直す。JSON としては同じ物）
 *   ・名前が `url` か `_url` で終わり、値が `https://api.github.com/` で始まる文字列のメンバー（モデルが呼べない、API の口の住所）
 * 残す物: 人が開く頁の住所（`html_url`）、画像やファイルの住所（`avatar_url`、`download_url`）、ほかの相手の `*_url`、
 * 空の値（`null`、`[]`。「担当が居ない」「閉じていない」という中身なので、落とさない）、配列の要素の数と並び。
 * JSON として読めない返りと、短い返りは、そのまま返す。
 */

/** これより短い返りは、詰めない（字）。 */
export const SLIM_FROM = 1_000;

/** モデルが呼べない、API の口の住所。 */
const API_LINK = /^https:\/\/api\.github\.com\//;

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === 'string' && (key === 'url' || key.endsWith('_url')) && API_LINK.test(raw)) continue;
    out[key] = strip(raw);
  }
  return out;
}

export function slimJson(text: string): string {
  if (text.length < SLIM_FROM) return text;
  const head = text.trimStart()[0];
  if (head !== '{' && head !== '[') return text;
  let slim: string | undefined;
  try {
    slim = JSON.stringify(strip(JSON.parse(text)));
  } catch {
    // JSON として読めない返り（文の中の波括弧・途中で切れた JSON）と、入れ子が深すぎる返りは、そのまま渡す
    return text;
  }
  return slim !== undefined && slim.length < text.length ? slim : text;
}
