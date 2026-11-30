/**
 * コードの作業（ツールを使う・ファイルを書く頼み）に使うモデルを選ぶ（docs/CODING.md）。
 *
 * 小さいモデルは、コードを書く・直す作業で崩れやすい（ツールの呼び出しの形が崩れる、直していない所を壊す）。
 * 押し戻されてから大きいモデルに回す道（`large-model.ts`）は在るが、それは崩れたあとの話。
 * ここは、作業の頼みを最初から大きいモデルに回す。会話（ツールを使わない問いかけ）は、今までどおり選んだモデルで答える。
 *
 * 設定 `coding`:
 *   ・書かない（おまかせ）: 置いてある中で、今のモデルより大きく、この PC の計画で動くもの。コード向きの名前のものを先に、その中で大きいものを先に
 *   ・`model`（指名）: そのモデルをそのまま使う。速いメモリに入り切らなくても断らない（待ちが増えることは、呼ぶ側が 1 行で言う）
 *   ・`enabled: false`（使わない）: 回さない
 * おまかせのとき、利用者が会話のモデルを指名していれば置き換えない（指名されたものをそのまま使う）。
 * おまかせは、測った段（`coding-fitness.ts`）も使う: 今のモデルが「エージェントに使える」段なら置き換えない。
 * 置いてある中に「エージェントに使える」段のモデルが在れば、それを先に使う（今のモデルより小さくても）。
 * 「全く使い物にならない」段のモデルには回さない。段の分からないもの（測っていない）は、今までどおり大きさで選ぶ。
 * 狭く切った 1 つの仕事（段取りの担当の 1 件。`narrow`）は、今のモデルが「サブエージェントなら使える」段なら置き換えない
 * （エージェントの段を何手も続く作業に、サブエージェントの段を小分けの仕事に）。
 * **ここは選ぶだけ。**ファイルも機械も読まない（動くか・どの具合かは、呼ぶ側が `plan` で答える）。
 */
export interface CodingCandidate {
  ref: string;
  sizeBytes?: number;
}

/** 設定の読み方。合図は英語。 */
export type CodingMode = 'auto' | 'named' | 'off';

export interface CodingConfig {
  enabled?: boolean;
  model?: string;
}

export function codingMode(cfg: CodingConfig | undefined): CodingMode {
  if (cfg?.enabled === false) return 'off';
  return cfg?.model ? 'named' : 'auto';
}

/** この PC での具合（置き方の計画の `fit`）。 */
export interface CodingPlan {
  possible: boolean;
  fit?: string;
}

export type CodingPick =
  /** 設定で切ってある。 */
  | { state: 'off' }
  /** 回す先が在る。`fit` は、この PC での具合。`named` は、利用者が指名したものか。 */
  | { state: 'ready'; ref: string; fit?: string; named: boolean }
  /** 置き換えない（今のモデルのまま）。会話には何も言わない。設定の画面には理由を出す。 */
  | { state: 'keep'; why: string }
  /** 指名されたモデルを使えない（置いて無い・計画で動かない）。理由を 1 行で言う。 */
  | { state: 'none'; why: string };

/** コード向きの名前か（`coder`・`coding`・`code`）。名前で見るだけ（中身は読まない）。 */
export function looksCoding(ref: string): boolean {
  return /(^|[^a-z])(coder|coding|code)([^a-z]|$)/i.test(ref);
}

export async function pickCodingModel(o: {
  models: readonly CodingCandidate[];
  /** いま使っているモデル（会話に使うもの）。 */
  current?: string;
  config?: CodingConfig;
  /** 利用者が会話のモデルを指名しているか（設定 `runtime.model`）。 */
  chatNamed?: boolean;
  plan: (m: CodingCandidate) => Promise<CodingPlan>;
  /** 測った段（`agent`・`subagent`・`useless`・`unmeasured`）。渡さなければ、どれも測っていないものとして選ぶ。 */
  tier?: (ref: string) => string;
  /** 狭く切った 1 つの仕事（段取りの担当の 1 件）か。おまかせのとき、「サブエージェントなら使える」段の今のモデルを置き換えない。 */
  narrow?: boolean;
}): Promise<CodingPick> {
  const mode = codingMode(o.config);
  if (mode === 'off') return { state: 'off' };
  if (mode === 'named') {
    const wanted = o.config!.model!;
    const named = o.models.find((m) => m.ref === wanted);
    if (!named) return { state: 'none', why: `コードの作業に指名されたモデル（${wanted}）が置いてありません` };
    const plan = await o.plan(named);
    if (!plan.possible) return { state: 'none', why: `コードの作業に指名されたモデル（${wanted}）は、この PC の計画では動きません` };
    return { state: 'ready', ref: named.ref, named: true, ...(plan.fit ? { fit: plan.fit } : {}) };
  }
  if (o.chatNamed) return { state: 'keep', why: '会話のモデルを指名してあるので、コードの作業もそのモデルで行います' };
  // 今のモデルが分からない・一覧に無いなら選ばない（大きさの比べようが無い。0 と見なすと、今のモデル自身を「大きい」と言う）
  if (!o.current) return { state: 'keep', why: '今のモデルが分からないので、コードの作業に使うモデルを選べません' };
  const now = o.models.find((m) => m.ref === o.current);
  if (!now) return { state: 'keep', why: `今のモデル（${o.current}）が置いてある一覧に無いので、コードの作業に使うモデルを選べません` };
  const size = (m: CodingCandidate): number => m.sizeBytes ?? 0;
  const tier = (m: CodingCandidate): string => o.tier?.(m.ref) ?? 'unmeasured';
  const isAgent = (m: CodingCandidate): number => Number(tier(m) === 'agent');
  // 今のモデルが、測って「エージェントに使える」段なら、そのまま使う（大きいモデルに替えて待ちを増やさない）
  if (tier(now) === 'agent') return { state: 'keep', why: '今のモデルは、測って「エージェントに使える」段のモデルです' };
  // 狭く切った 1 つの仕事は、「サブエージェントなら使える」段の今のモデルに任せる（何手も続く作業だけを、上の段のモデルに回す）
  if (o.narrow && tier(now) === 'subagent') return { state: 'keep', why: '狭く切った 1 つの仕事なので、測って「サブエージェントなら使える」段の今のモデルで行います' };
  // 回す先: 「エージェントに使える」段のもの（大きさを問わない）と、今のモデルより大きいもの。「使い物にならない」段のものは外す
  const bigger = o.models
    .filter((m) => m.ref !== o.current && tier(m) !== 'useless' && (isAgent(m) === 1 || size(m) > size(now)))
    .sort((a, b) => (isAgent(b) - isAgent(a)) || (Number(looksCoding(b.ref)) - Number(looksCoding(a.ref))) || (size(b) - size(a)));
  if (bigger.length === 0) return { state: 'keep', why: '今のモデルが、置いてある中でいちばん大きいモデルです' };
  for (const m of bigger) {
    const plan = await o.plan(m);
    if (plan.possible) return { state: 'ready', ref: m.ref, named: false, ...(plan.fit ? { fit: plan.fit } : {}) };
  }
  return { state: 'keep', why: `大きいモデル（${bigger[0]!.ref}）は、この PC の計画では動きません` };
}

/** 設定の画面と会話に出す、この PC での具合の言葉。 */
export function codingFitLabel(fit: string | undefined): string {
  if (fit === 'comfortable') return '快適';
  if (fit === 'slow') return '遅い';
  if (fit === 'ssd') return 'SSD から読む';
  return '具合は分かりません';
}

/** 速いメモリ（VRAM と RAM）に入り切らないモデルに回すときの 1 行。断らない。待ちが増えることだけを言う。 */
export function codingSlowNote(ref: string): string {
  return `コードの作業に使うモデル（${ref}）は、この PC の速いメモリ（VRAM と RAM）に入り切らず SSD から読むので、待ちが増えます`;
}

/** 設定の画面の 1 行（いま、コードの作業をどのモデルで行うか）。 */
export function codingLine(pick: CodingPick, current?: string): string {
  if (pick.state === 'off') return `使わない設定です。コードの作業も、会話のモデル${current ? `（${current}）` : ''}で行います`;
  if (pick.state === 'ready') return `コードの作業は ${pick.ref} で行います。この PC での具合: ${codingFitLabel(pick.fit)}${pick.fit === 'ssd' ? '（待ちが増えます）' : ''}`;
  if (pick.state === 'none') return `${pick.why}。コードの作業も、会話のモデル${current ? `（${current}）` : ''}で行います`;
  return `${pick.why}${current ? `（${current}）` : ''}`;
}
