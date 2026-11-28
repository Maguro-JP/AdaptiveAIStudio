/**
 * ネットワークの送り口の中で使う、足しの力（docs/NETWORK-MODEL.md の「足しの力」）。設定 `abilities` で入り切りする。
 *
 *   shapeAnswers: 答えの形を文法で縛る（JSON Schema）。小さいモデルでも形が崩れない。既定は入り
 *   longRead:     文脈に入り切らない長い文を区切って読み、抜き書きを積んでから答えさせる。既定は入り
 *   critique:     答えを大きいモデルに批評させ、直すところがあれば直した答えを出す。大きいモデルが無いときはせず、そう 1 行言う。
 *                 答えを出し切ってから見せるので待ちが増える。既定は切り
 *
 * 合図は英語、見せる言葉は `ABILITY_LABEL`。ここは組み立てと読み取りだけで、モデルは呼ばない（呼ぶのは network-provider.ts）。
 */

export type AbilityId = 'shapeAnswers' | 'longRead' | 'critique';
export const ABILITY_IDS: readonly AbilityId[] = ['shapeAnswers', 'longRead', 'critique'];
export type Abilities = Partial<Record<AbilityId, boolean>>;

export const ABILITY_DEFAULT: Record<AbilityId, boolean> = { shapeAnswers: true, longRead: true, critique: false };

export const ABILITY_LABEL: Record<AbilityId, string> = {
  shapeAnswers: '答えの形を文法で縛る（小さいモデルでも JSON の形が崩れない）',
  longRead: '長い文は区切って読み、抜き書きを積んでから答える',
  critique: '答えを大きいモデルに批評させてから出す（待ちが増えます）',
};

export function isAbilityId(x: unknown): x is AbilityId {
  return typeof x === 'string' && (ABILITY_IDS as readonly string[]).includes(x);
}

export function abilityOn(a: Abilities | undefined, id: AbilityId): boolean {
  const v = a?.[id];
  return typeof v === 'boolean' ? v : ABILITY_DEFAULT[id];
}

/* ---------- 長い文を区切って読む ---------- */

/** これより長い利用者の一言は、区切って読む（私の推測で決めた値。コンテキストウィンドウ 8192 のモデルで、決まりと答えの場所を残す長さ）。 */
export const LONG_READ_CHARS = 6000;
/** 一区切りの長さ。 */
export const LONG_READ_CHUNK = 2500;
/** 区切りの数の上限。超えた分は読まずに、そう言う。 */
export const LONG_READ_MAX_CHUNKS = 24;
/** 積む抜き書きの上限（文字）。超えたら古い方から縮める。 */
export const LONG_READ_NOTES_CHARS = 2400;

/** 文を、段落・行の切れ目を優先して区切る。どの区切りも `size` を超えない。 */
export function splitLong(text: string, size = LONG_READ_CHUNK): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const window = rest.slice(0, size);
    let cut = window.lastIndexOf('\n\n');
    if (cut < size / 2) cut = window.lastIndexOf('\n');
    if (cut < size / 2) cut = Math.max(window.lastIndexOf('。'), window.lastIndexOf('. '));
    cut = cut < size / 2 ? size : cut + 1;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.trim().length > 0) out.push(rest);
  return out;
}

/** 頼みの手がかり: 長い文の頭と終わり（頼みは、たいてい貼った文の前か後ろに書かれる）。 */
export function askHint(text: string, each = 300): string {
  if (text.length <= each * 2) return text;
  return `${text.slice(0, each)}\n…\n${text.slice(-each)}`;
}

export const LONG_READ_SYSTEM = [
  'あなたは、長い文を区切りごとに読んで抜き書きを作る係です。',
  '頼みに答えるのに要ることだけを、短い箇条で書き出す（数・名前・決まり・手順・エラーの文はそのまま写す）。',
  '前の抜き書きにあることは繰り返さない。要るものが無ければ「なし」とだけ書く。答えそのものは書かない。',
].join('\n');

export function chunkPrompt(hint: string, notes: string, chunk: string, at: number, of: number): string {
  return [
    `頼み（文の頭と終わり）:\n${hint}`,
    notes ? `ここまでの抜き書き:\n${notes}` : '',
    `区切り ${at}/${of}:\n${chunk}`,
  ].filter(Boolean).join('\n\n');
}

/** 抜き書きを積む。「なし」は積まない。上限を超えたら古い方を削る。 */
export function stackNotes(notes: string, add: string, max = LONG_READ_NOTES_CHARS): string {
  const t = add.trim();
  if (!t || /^なし[。.]?$/.test(t)) return notes;
  const next = notes ? `${notes}\n${t}` : t;
  return next.length <= max ? next : next.slice(next.length - max);
}

/** 原文から写す箇所の上限（文字）。 */
export const LONG_READ_EXCERPT_CHARS = 1800;
/** 原文を写す一片の長さの上限。 */
const PIECE_CHARS = 400;

function bigrams(s: string): Set<string> {
  const t = s.replace(/\s+/g, '');
  const out = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2));
  return out;
}

/**
 * 頼みに近い箇所を、原文のまま写す（モデルを呼ばない）。小さいモデルは抜き書きで要るものを落とす
 * （Qwen3-0.6B はキーワードの入った区切りにも「なし」と書いた）ので、抜き書きと並べて原文の当たりも渡す。
 * 一片は行で区切り、頼み（文の頭と終わり）と重なる 2 文字の並びで点を付ける。多くの片に出る並びは軽くする（同じ文の繰り返しに当てない）。
 */
export function pickExcerpts(text: string, ask: string, budget = LONG_READ_EXCERPT_CHARS): string[] {
  const pieces: string[] = [];
  for (const line of text.split('\n')) {
    for (let i = 0; i < line.length; i += PIECE_CHARS) {
      const p = line.slice(i, i + PIECE_CHARS).trim();
      if (p) pieces.push(p);
    }
  }
  const grams = pieces.map(bigrams);
  const df = new Map<string, number>();
  for (const g of grams) for (const x of g) df.set(x, (df.get(x) ?? 0) + 1);
  const want = bigrams(ask);
  const scored = pieces.map((p, i) => {
    let score = 0;
    for (const x of grams[i]!) if (want.has(x)) score += 1 / (df.get(x) ?? 1);
    return { p, i, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i);
  const kept: { p: string; i: number }[] = [];
  let used = 0;
  for (const x of scored) {
    if (used + x.p.length > budget) continue;
    kept.push(x);
    used += x.p.length;
  }
  return kept.sort((a, b) => a.i - b.i).map((x) => x.p);
}

/** 長い一言の置き換え。抜き書きと、原文の当たりと、頼みの手がかりで組み直す。 */
export function digestMessage(original: string, notes: string, chunks: number, skipped: number, excerpts: readonly string[] = []): string {
  return [
    `（長い文（${original.length} 字）を ${chunks} 区切りに分けて読み、抜き書きを積みました${skipped > 0 ? `。後ろの ${skipped} 区切りは読んでいません` : ''}）`,
    `抜き書き:\n${notes || '（要るものは見つかりませんでした）'}`,
    excerpts.length > 0 ? `頼みに近い箇所（原文のまま）:\n${excerpts.join('\n')}` : '',
    `頼み（文の頭と終わり）:\n${askHint(original)}`,
  ].filter(Boolean).join('\n\n');
}

/* ---------- 批評させてから出す ---------- */

export const CRITIQUE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: { ok: { type: 'boolean' }, fixed: { type: 'string' } },
  required: ['ok', 'fixed'],
};

export const CRITIQUE_SYSTEM = [
  'あなたは、別の係が書いた答えを確かめる批評役です。',
  '頼みに対して、答えに誤り・抜け・頼みと違う所があれば ok を false にし、fixed に直した答えの全文を書く。',
  '直す所が無ければ ok を true にし、fixed は空にする。答えの言語は頼みに合わせる。',
  '答えは JSON だけ: {"ok": true か false, "fixed": "直した答え"}',
].join('\n');

/** 批評の返事を読む。形が違えば undefined（批評しなかったものとして元の答えを出す）。 */
export function parseCritique(text: string): { ok: boolean; fixed: string } | undefined {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  try {
    const v = JSON.parse(m[0]) as { ok?: unknown; fixed?: unknown };
    if (typeof v.ok !== 'boolean') return undefined;
    const fixed = typeof v.fixed === 'string' ? v.fixed.trim() : '';
    // 直すと言いながら直した答えが無いものは、直さなかったものとする
    if (!v.ok && !fixed) return undefined;
    return { ok: v.ok, fixed };
  } catch {
    return undefined;
  }
}
