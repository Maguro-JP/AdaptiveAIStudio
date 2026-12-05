/**
 * 思考モード — 暇なときに何を考えるか。
 *
 * 一種類だけだと、同じ角度からしか見なくなる。
 * 人が暇なときにやることも一つではない。
 * 見回りもするし、ニュースも見るし、振り返りもするし、
 * 「あのときこうしていたら」とも考える。
 *
 * それぞれに前提条件を付けるのが要点。
 * **何も変わっていないのに考え直すのは、思考ではなく空回り。**
 */
import type { IdleMode } from './idle.ts';

const MINUTE = 60_000;

/** RECON — 手元のコードを見回り、気になる箇所を探す。 */
export const recon: IdleMode = {
  id: 'recon',
  codename: 'RECON',
  name: '見回り',
  purpose: 'コードを見て回り、壊れそうな箇所や手が入っていない箇所を探す。',
  // 何かが変わったときだけ。変わっていないコードは前回と同じ結論になる。
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.lastChangeAt > ctx.lastRunAt,
  cooldownMs: 2 * MINUTE,
  cost: 2,
  basePriority: 7,
};

/** PATROL — 検査を回す。壊れていないかを確かめる。 */
export const patrol: IdleMode = {
  id: 'patrol',
  codename: 'PATROL',
  name: '巡回検査',
  purpose: 'テストや型検査を流し、いま壊れていないかを確かめる。',
  // 変更後に一度だけ回せばよい。変わっていないなら結果も変わらない。
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.lastChangeAt > ctx.lastRunAt,
  cooldownMs: 5 * MINUTE,
  cost: 1,
  basePriority: 8,
};

/** BRIEFING — 外の情報を取りに行く。ENVOY の担当。 */
export const briefing: IdleMode = {
  id: 'briefing',
  triggeredBy: 'time',
  codename: 'BRIEFING',
  name: '外部情報',
  purpose: '依存パッケージの更新や既知の不具合など、外の情報を取りに行く。',
  // 外の世界は分単位では変わらない。頻繁に見に行っても無駄。
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.now - ctx.lastRunAt > 6 * 60 * MINUTE,
  cooldownMs: 60 * MINUTE,
  cost: 3,
  basePriority: 4,
};

/** RETROSPECT — 済んだ作業を振り返る。 */
export const retrospect: IdleMode = {
  id: 'retrospect',
  codename: 'RETROSPECT',
  name: '振り返り',
  purpose: '最近の変更を見直し、急いで済ませた箇所や決め切れなかった点を洗い出す。',
  // 振り返る材料が要る。直近に作業していなければ意味がない。
  precondition: (ctx) => ctx.now - ctx.lastChangeAt < 60 * MINUTE
    && (ctx.lastRunAt === undefined || ctx.lastChangeAt > ctx.lastRunAt),
  cooldownMs: 20 * MINUTE,
  cost: 2,
  basePriority: 5,
};

/** FORECAST — これから起きそうなことを考える。 */
export const forecast: IdleMode = {
  id: 'forecast',
  triggeredBy: 'time',
  codename: 'FORECAST',
  name: '先読み',
  purpose: '今の作りのままだと、次に何で困りそうかを考える。',
  // 手元が変わっていないなら、先読みの結論も前回と同じになる。
  // 30分ごとに繰り返すと、静かな時間の埋め草になってしまう。
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.now - ctx.lastRunAt > 90 * MINUTE,
  cooldownMs: 90 * MINUTE,
  cost: 2,
  basePriority: 3,
};

/**
 * WHATIF — 別の道を考える。
 *
 * 「あのとき別の作りにしていたら」は、後知恵ではなく設計の検算になる。
 * ただし始終やられると邪魔なので、間隔は長く取る（3時間）。
 */
export const whatif: IdleMode = {
  id: 'whatif',
  triggeredBy: 'time',
  codename: 'WHAT-IF',
  name: '別案',
  purpose: '今の作りとは別のやり方を考え、比べて利点と欠点を出す。',
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.now - ctx.lastRunAt > 3 * 60 * MINUTE,
  cooldownMs: 3 * 60 * MINUTE,
  cost: 3,
  basePriority: 2,
};

/** REVIEW — 期をまたいだ変更をまとめて見る。「昨日の分」の確認。 */
export const digest: IdleMode = {
  id: 'digest',
  codename: 'DIGEST',
  name: '通し確認',
  purpose: '前回からの変更をまとめて見直し、見落としが無いかを確かめる。',
  precondition: () => true, // 日課として時間で起きるので、変化は前提にしない
  cooldownMs: 30 * MINUTE,
  cost: 2,
  basePriority: 5,
  dutyOnly: true,
};

/** AGENDA — この先の段取りを組む。 */
export const agenda: IdleMode = {
  id: 'agenda',
  codename: 'AGENDA',
  name: '段取り',
  purpose: '溜まっている提案と残作業を見て、次に何から手を付けるべきかを整理する。',
  precondition: () => true,
  cooldownMs: 60 * MINUTE,
  cost: 1,
  basePriority: 6,
  dutyOnly: true,
};

/**
 * UPKEEP — 道具そのものの手入れ。
 *
 * BRIEFING と**分けてある**。あちらは利用者の仕事に関する外の情報で、
 * こちらは道具の側の話（使っているモデルより良いものが出ていないか）。
 * 混ぜると、利用者にとって必要な報告が道具の都合に押し出される。
 *
 * 間隔は長い。モデルは時間単位では出ないので、頻繁に見に行っても無駄。
 */
export const upkeep: IdleMode = {
  id: 'upkeep',
  codename: 'UPKEEP',
  name: '整備',
  purpose: 'いま使っているモデルや実行基盤より良いものが出ていないかを確かめる。',
  triggeredBy: 'time',
  // 半日に一度で足りる。手元が変わっても、外の世界は変わらない。
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.now - ctx.lastRunAt > 12 * 60 * MINUTE,
  cooldownMs: 12 * 60 * MINUTE,
  cost: 2,
  // 出番は少ないが、当たったときの効きは大きい（乗り換えは全体に効く）。
  basePriority: 4,
};

/**
 * IDEA — 発想。いまの材料と、普段結びつかない語を衝突させてアイデアを出す。
 *
 * IDEAMAN の生成エンジンを持ってきたもの。手元のコードを調べる他の思考と違い、
 * 材料は「いま取り組んでいること」の語で、答えはモデルに考えさせるのではなく
 * 機械の抽選で作る（磨きだけモデルに通す）。提案キューに積むところは他と同じ。
 * 手元が変わらなくても新しい組み合わせは尽きないが、騒がしくならないよう間隔は長く取る。
 */
export const idea: IdleMode = {
  id: 'idea',
  triggeredBy: 'time',
  codename: 'IDEA',
  name: '発想',
  purpose: 'いま取り組んでいる材料と、普段結びつかない語を衝突させて、アイデアを提案する。',
  precondition: (ctx) => ctx.lastRunAt === undefined || ctx.now - ctx.lastRunAt > 3 * 60 * MINUTE,
  cooldownMs: 3 * 60 * MINUTE,
  cost: 1,
  basePriority: 2,
};

/**
 * WATCH — 脆弱性の見回り。SENTINEL（安全担当）の担当。
 *
 * 依存の棚卸しと既知の脆弱性の照会、秘密の混入・危ない呼び出し・作業場の外への書き出しを、
 * 機械が先に数えて渡す（`src/agent/security-watch.ts`）。照会は本体が一度だけ行い、役職は外へ出ない。
 *
 * **毎日は見ない。**新しく出た脆弱性の知らせを日ごとに追っても、見るたびに照会と読む手間がかかるだけで、
 * 手を打つ速さはほとんど変わらない。週に一度の日課（VULN WATCH）からだけ起きる。
 */
export const watch: IdleMode = {
  id: 'watch',
  triggeredBy: 'time',
  codename: 'WATCH',
  name: '脆弱性の見回り',
  purpose: '依存の既知の脆弱性と、秘密の混入・危ない呼び出し・作業場の外への書き出しを見張る。',
  precondition: () => true, // 日課として時間で起きるので、変化は前提にしない
  cooldownMs: 60 * MINUTE,
  cost: 2,
  basePriority: 5,
  dutyOnly: true,
};

export const BUILTIN_IDLE_MODES: IdleMode[] = [
  patrol, recon, retrospect, forecast, briefing, whatif, digest, agenda, upkeep, idea, watch,
];

/** モードごとの依頼文。誰に何を考えさせるかがここで決まる。 */
export const MODE_ROLE: Record<string, string> = {
  recon: 'scout',
  patrol: 'tester',
  briefing: 'envoy',
  upkeep: 'quartermaster',
  retrospect: 'reviewer',
  forecast: 'planner',
  whatif: 'planner',
  digest: 'reviewer',
  agenda: 'planner',
  idea: 'planner',
  watch: 'security',
};

export function promptFor(mode: IdleMode, context: string): string {
  const asks: Record<string, string> = {
    recon: '気になる箇所を1つだけ選び、実際に読んで確かめてください。',
    patrol: '検査を実行し、失敗があればその内容を報告してください。',
    briefing:
      'この場所に関係する外部の情報を1つだけ確認し、関係を明記して報告してください。'
      + '手元（package.json、変更履歴、実際に入っている版）で分かることは先に手元で確認し、'
      + '外に出るのは手元に答えが無い一点だけにしてください。'
      + '外に出られなかった場合も、手元で分かる範囲の結論を出し、確かめられなかった点を明記してください。',
    retrospect: '直近の変更を読み、急いで済ませた箇所や決め切れていない点を1つ挙げてください。',
    forecast: '今の作りのままだと次に何で困るかを、根拠とともに1つ挙げてください。',
    whatif: '今の作りとは別のやり方を1つ考え、利点と欠点を比べてください。',
    digest: '前回の確認以降に入った変更を通しで見て、見落としがあれば1つ挙げてください。',
    agenda: '未処理の提案と残作業を見て、次に何から手を付けるべきかを理由とともに1つ示してください。',
    idea: 'いまの材料と普段結びつかない語を衝突させ、試す価値のあるアイデアを1つ示してください。',
    watch:
      '上の事実（依存の既知の脆弱性・秘密の形・危ない呼び出し・作業場の外への書き出し）から、いちばん重いものを1つだけ選び、'
      + '実際にそのファイルや依存の使われ方を読んで確かめてから報告してください。'
      + '既知の脆弱性なら、番号と、この場所がその依存のどこを使っているかを書いてください。'
      + '鍵の形に当たった所は、鍵そのものを書き写さず、ファイルと行だけを書いてください。'
      + '照会できなかった・見ていない所は、確かめていないと明記してください。',
    upkeep:
      'いま使っているモデルより良いものが出ていれば、1つだけ報告してください。'
      + '大きさと活性パラメータから、この機械で動くかどうかを必ず併せて述べてください。'
      + '動かないなら勧めないでください。新しいことは、それだけでは勧める理由になりません。'
      + '出ていなければ「問題なし」とだけ答えてください。',
  };
  return [
    `[${mode.codename}] ${mode.purpose}`,
    '',
    context,
    '',
    asks[mode.id] ?? '気づいたことを1つ報告してください。',
    '',
    '重要:',
    '- 1回につき1件だけにしてください。数を出すことが目的ではありません。',
    '- 確認していないことは書かないでください。',
    '- 報告するに値しないなら「問題なし」とだけ答えてください。',
  ].join('\n');
}
