/**
 * そのモデルで、コードの作業がまともに通るか（docs/CODING.md の「どの大きさから、まともに通るか」）。
 *
 * **測った数字だけを根拠にする。**コードを書く力の物差し（scripts/check-code.mjs、checks/code.json）を、
 * そのモデル 1 つだけで回した結果を `MEASURED` に写す。数字の無いモデルには「測っていない」と出す
 * （大きさや名前から「通るはず」と言わない）。
 *
 * 線の決め方（私の推測。利用者が決めた値ではない）:
 *   ・まともに通る: 回した全部の回で、全部の課題が通った
 *   ・崩れることがある: 通った回も落ちた回も在る
 *   ・通らない: 1 回も通らなかった
 * 測ったのは 1 つの機械・1 つの量子化（Q4_K_M）。機械が変わっても通る課題は変わらない見込みだが、
 * 1 つの課題を待つ長さ（`minutes`）で止めた回は、遅い機械ほど増える。
 */
export type CodingFitnessState = 'steady' | 'shaky' | 'fails' | 'unmeasured';

export interface CodingMeasure {
  /** モデルの名前に当てる形（小文字にして当てる）。 */
  match: RegExp;
  /** 通った数（課題 × 回）。 */
  passed: number;
  /** 回した数（課題 × 回）。 */
  total: number;
}

/**
 * 測った結果。足すときは、docs/CODING.md の表と同じ数字を書く（`test/coding-fitness.test.ts` が突き合わせる）。
 * 数字は docs/CODING.md の「どの大きさから、まともに通るか」に、測った日・機械・設定と一緒に在る。
 */
export const MEASURED: readonly CodingMeasure[] = [
];

export function fitnessState(passed: number, total: number): CodingFitnessState {
  if (total <= 0) return 'unmeasured';
  if (passed === total) return 'steady';
  return passed > 0 ? 'shaky' : 'fails';
}

export const CODING_FITNESS_LABEL: Record<CodingFitnessState, string> = {
  steady: 'まともに通る',
  shaky: '崩れることがある',
  fails: '通らない',
  unmeasured: '測っていない',
};

export interface CodingFitness {
  state: CodingFitnessState;
  /** 画面に出す 1 行（`コードの作業: 崩れることがある（30 回中 21 回）`）。 */
  line: string;
  passed?: number;
  total?: number;
}

/** モデルの名前（ファイルの名前でも、一覧の id でも）から、測った結果を引く。 */
export function codingFitness(ref: string, measured: readonly CodingMeasure[] = MEASURED): CodingFitness {
  const name = ref.toLowerCase();
  const hit = measured.find((m) => m.match.test(name));
  if (!hit) return { state: 'unmeasured', line: `コードの作業: ${CODING_FITNESS_LABEL.unmeasured}` };
  const state = fitnessState(hit.passed, hit.total);
  return {
    state, passed: hit.passed, total: hit.total,
    line: `コードの作業: ${CODING_FITNESS_LABEL[state]}（${hit.total} 回中 ${hit.passed} 回）`,
  };
}
