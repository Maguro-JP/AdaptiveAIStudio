/**
 * そのモデルが、どの段で使えるか（docs/CODING.md の「どの大きさから、まともに動くか」）。
 *
 * 段は 3 つ（利用者が決めた分け方）:
 *   ・agent（エージェントに使える）: ツールを何手も続けて使い、複数のファイルにまたがる作業を、自分で確かめながら最後まで終えられる
 *   ・subagent（サブエージェントなら使える）: 狭く切った 1 つの仕事は安定して通るが、何手も続く作業では崩れる
 *   ・useless（全く使い物にならない）: 狭い仕事でも、ツールの呼び出しや答えの形が崩れる
 *
 * **測った数字だけを根拠にする。**物差し（scripts/check-code.mjs、checks/code.json）を、そのモデル 1 つだけで回した結果を
 * `MEASURED` に写す。課題は 2 組（narrow: 狭く切った 1 つの仕事。multi: 何手も続く作業）。数字の無いモデルには「測っていない」と出す
 * （大きさや名前から「使えるはず」と言わない）。
 *
 * 段の境（私の推測。利用者が決めた値ではない）:
 *   ・agent: multi の通った割合が `AGENT_MIN` 以上で、narrow も `SUBAGENT_MIN` 以上
 *   ・subagent: narrow の通った割合が `SUBAGENT_MIN` 以上（multi は届かない）
 *   ・useless: narrow が `SUBAGENT_MIN` に届かない
 */
export type CodingTier = 'agent' | 'subagent' | 'useless' | 'unmeasured';

/** 何手も続く作業が、これ以上の割合で通れば「エージェントに使える」（私の推測）。 */
export const AGENT_MIN = 0.9;
/** 狭い仕事が、これ以上の割合で通れば「サブエージェントなら使える」（私の推測）。 */
export const SUBAGENT_MIN = 0.8;

export interface GroupCount {
  /** 通った数（課題 × 回）。 */
  passed: number;
  /** 回した数（課題 × 回）。 */
  total: number;
}

export interface CodingMeasure {
  /** モデルの名前に当てる形（小文字にして当てる）。 */
  match: RegExp;
  narrow: GroupCount;
  multi: GroupCount;
}

/**
 * 測った結果。足すときは、docs/CODING.md の表と同じ数字を書く（`test/coding-fitness.test.ts` が突き合わせる）。
 * 測った日・機械・設定は docs/CODING.md に在る。
 */
export const MEASURED: readonly CodingMeasure[] = [
];

const rate = (g: GroupCount): number => (g.total > 0 ? g.passed / g.total : 0);

/** 2 組の通った数から、段を決める。どちらかの組を回していなければ「測っていない」。 */
export function tierOf(narrow: GroupCount, multi: GroupCount): CodingTier {
  if (narrow.total <= 0 || multi.total <= 0) return 'unmeasured';
  if (rate(narrow) < SUBAGENT_MIN) return 'useless';
  return rate(multi) >= AGENT_MIN ? 'agent' : 'subagent';
}

export const CODING_TIER_LABEL: Record<CodingTier, string> = {
  agent: 'エージェントに使える',
  subagent: 'サブエージェントなら使える',
  useless: '全く使い物にならない',
  unmeasured: '測っていない',
};

export interface CodingFitness {
  tier: CodingTier;
  /** 画面に出す 1 行（`コードの作業: サブエージェントなら使える（狭い仕事 25/27・続く作業 9/15）`）。 */
  line: string;
  narrow?: GroupCount;
  multi?: GroupCount;
}

/** モデルの名前（ファイルの名前でも、一覧の id でも）から、測った結果と段を引く。 */
export function codingFitness(ref: string, measured: readonly CodingMeasure[] = MEASURED): CodingFitness {
  const name = ref.toLowerCase();
  const hit = measured.find((m) => m.match.test(name));
  if (!hit) return { tier: 'unmeasured', line: `コードの作業: ${CODING_TIER_LABEL.unmeasured}` };
  const tier = tierOf(hit.narrow, hit.multi);
  return {
    tier, narrow: hit.narrow, multi: hit.multi,
    line: `コードの作業: ${CODING_TIER_LABEL[tier]}（狭い仕事 ${hit.narrow.passed}/${hit.narrow.total}・続く作業 ${hit.multi.passed}/${hit.multi.total}）`,
  };
}

/** 段の強さ（割り当てで比べるため）。測っていないものは、使い物にならないものより上・サブエージェントより下に置く（分からないものを主にしない）。 */
export const TIER_RANK: Record<CodingTier, number> = { agent: 3, subagent: 2, unmeasured: 1, useless: 0 };
