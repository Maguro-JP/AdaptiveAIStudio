/**
 * 決まり（system）のうち、問いごとに作り直して末尾に足す資料の、最初の行。
 *
 * 作る側（`describeSnapshot`・`renderMap`・`expandShortUtterance`・`nowLine`・`arithmeticBlock`・`knowledgeBlock`）が、ここの文で始める。
 * 読む側（手元のモデルの口）は、どこからが資料かを、これで見分ける。
 *
 * 続けて頼まれた会話は、前の回に読ませた形の続きとして組む（`inproc.ts` の `carryOver`）。前の回の決まりは読ませたまま残るので、
 * 消えた段落・書き直した段落の古い文も、モデルからは見え続ける。資料（計算した値、ファイルの一覧）なら、新しい物を後ろに足せば済む。
 * 決まり（利用者の決まり、二度としないこと）は、それでは済まない。本物の 4B で、消した決まり「答えは必ず英語で」を、次の問いの
 * 直前で「外れました」と伝えても、英語で答え続けた。伝え方を 7 通り比べて、どの問いでも効いたのは 1 通りだけだった（2027-01-02）。
 * だから、資料より前の段落が消えたか変わった回は、続きとして組まずに頭から読み直す。決まりを変えるのは稀なので、読み直しも稀になる。
 */
export const NOTE_HEADS = {
  workspace: '# 事前に調べたこの作業ディレクトリの状況',
  repoMap: '作業場の地図（呼ばれている数の多い順。行番号は定義の位置）:',
  reading: '## 今の一言の読み方',
  now: '## 今',
  calc: '## 計算（この機械で計算した正しい値。計算し直さず、この値で答える）',
  knowledge: '## 知識の蔵から（出どころつき。答えに使うときは出どころを添える）',
} as const;

const HEADS: ReadonlySet<string> = new Set(Object.values(NOTE_HEADS));

/** 決まりを段落に分ける。 */
export const paragraphsOf = (system: string): string[] => system.split(/\n{2,}/);

/** 資料より前の段落（だれとして答えるか、利用者の決まり、二度としないこと）。資料の見出しが無ければ、全部。 */
export function standingRules(system: string): string[] {
  const all = paragraphsOf(system);
  const at = all.findIndex((p) => HEADS.has(p.trim().split('\n', 1)[0]!));
  return at < 0 ? all : all.slice(0, at);
}
