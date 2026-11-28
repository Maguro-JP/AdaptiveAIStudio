/**
 * 確かめで押し戻された頼みを回す、大きいモデルを選ぶ（docs/NETWORK-MODEL.md の「大きいモデルは要るときだけ」）。
 *
 * 既定は、取ってある中で、今のモデルより大きく、この機械の計画で動くもののうち、いちばん大きいもの。
 * 設定（`escalate.model`）で名前を決めてあれば、それ。置いて無い・計画で動かないときは、選ばずに理由を返す（1 行で言うため）。
 * **ここは選ぶだけ。**ファイルも機械も読まない（動くかどうかは、呼ぶ側が `canRun` で答える）。
 */
export interface LargeCandidate {
  ref: string;
  sizeBytes?: number;
}

export type LargePick =
  | { ref: string; why?: undefined }
  | { ref?: undefined; why: string };

export async function pickLargeModel(o: {
  models: readonly LargeCandidate[];
  /** いま使っているモデル。これより大きいものだけを「大きい」とする。 */
  current?: string;
  /** 設定で決めた名前。 */
  wanted?: string;
  /** この機械の計画で動くか。 */
  canRun: (m: LargeCandidate) => Promise<boolean>;
}): Promise<LargePick> {
  const size = (m: LargeCandidate): number => m.sizeBytes ?? 0;
  if (o.wanted) {
    const named = o.models.find((m) => m.ref === o.wanted);
    if (!named) return { why: `設定で決めた大きいモデル（${o.wanted}）が置いてありません` };
    if (named.ref === o.current) return { why: `設定で決めた大きいモデル（${o.wanted}）は、今のモデルです` };
    if (!(await o.canRun(named))) return { why: `設定で決めた大きいモデル（${o.wanted}）は、この PC の計画では動きません` };
    return { ref: named.ref };
  }
  // 今のモデルが分からない・一覧に無いなら選ばない（大きさの比べようが無い。0 と見なすと、今のモデル自身を「大きい」と言う）
  if (!o.current) return { why: '今のモデルが分からないので、大きいモデルを選べません' };
  const now = o.models.find((m) => m.ref === o.current);
  if (!now) return { why: `今のモデル（${o.current}）が置いてある一覧に無いので、大きいモデルを選べません` };
  const bigger = o.models
    .filter((m) => m.ref !== o.current && size(m) > size(now))
    .sort((a, b) => size(b) - size(a));
  if (bigger.length === 0) return { why: '今のモデルより大きいモデルが置いてありません' };
  for (const m of bigger) if (await o.canRun(m)) return { ref: m.ref };
  return { why: `大きいモデル（${bigger[0]!.ref}）は、この PC の計画では動きません` };
}

/**
 * この PC に合うか: 置き方の計画で、速いメモリ（VRAM と RAM）に丸ごと入る（具合が「快適」か「動く（遅い）」）。
 * SSD から読む・入らないものは合わない（読めても待ちが増える）。利用者の考え方（DECISIONS 2026-11-28）。
 */
export function suitsHere(fit: string | undefined, possible: boolean | undefined = true): boolean {
  return possible !== false && (fit === 'comfortable' || fit === 'slow');
}

/**
 * 一覧の各行に、この PC に合うか（`suits`）と、合うものの中でいちばん大きいものの勧め（`recommended`）を付ける。
 * 勧めは 1 つだけ。合うものが無ければ、どれにも付けない。
 */
export function markSuits<T extends { fit?: string; possible?: boolean }>(
  items: readonly T[], size: (t: T) => number,
): Array<T & { suits: boolean; recommended: boolean }> {
  const suits = items.map((t) => suitsHere(t.fit, t.possible));
  let best = -1;
  items.forEach((t, i) => { if (suits[i] && (best < 0 || size(t) > size(items[best]!))) best = i; });
  return items.map((t, i) => ({ ...t, suits: suits[i]!, recommended: i === best }));
}

/** 指名されたモデルが速いメモリに入り切らないときの 1 行。止めない・聞き返さない（利用者の決め、DECISIONS 2026-11-28）。 */
export function namedSlowNote(ref: string): string {
  return `指名されたモデル（${ref}）を使います。この PC の速いメモリ（VRAM と RAM）に丸ごとは入らないので、待ちが増えます`;
}
