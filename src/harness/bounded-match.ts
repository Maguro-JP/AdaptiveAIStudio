/**
 * 正規表現を、時間の上限つきで名前に当てる。
 *
 * 命令に書かれた正規表現（`pnpm run "/…/"`）や、`*` の多い型から作った正規表現は、長い名前に当てると、照合が何秒も
 * （重い物は何時間も）返らないことが在る。その間、規則の判定は返らず、命令を走らせる手前で固まる（帳簿の B-046）。
 * Node の vm の時間の上限は、照合の途中でも止められるので、それで囲む。走らせる文は決まった 1 行で、命令の文字は入らない。
 */
import { runInNewContext } from 'node:vm';

/** 1 回の照らし合わせ（全部の名前の合計）に使ってよい時間（ミリ秒）。 */
export const MATCH_BUDGET_MS = 100;

/**
 * `re` に当たる名前を返す。時間の上限を超えたら、全部の名前を返す（当たる側に倒す。ツールが選ぶ物を、落とさない）。
 */
export function matchingNames(re: RegExp, names: readonly string[], budgetMs = MATCH_BUDGET_MS): string[] {
  /*
   * 上限は、壁の時計で数える。機械が混んでいて、照合が待たされただけの回（CPU をほとんど使っていない）を、
   * 重い正規表現と取り違えないように、CPU を上限の半分より使っていなければ、当て直す（3 回まで）。
   */
  for (let tries = 0; tries < 3; tries += 1) {
    const before = process.cpuUsage();
    try {
      const hit: unknown = runInNewContext('names.filter((name) => re.test(name))', { re, names }, { timeout: budgetMs });
      return Array.isArray(hit) ? hit.filter((name): name is string => typeof name === 'string') : [...names];
    } catch {
      const used = process.cpuUsage(before);
      if ((used.user + used.system) / 1000 >= budgetMs / 2) break;
    }
  }
  return [...names];
}
