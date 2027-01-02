/**
 * edit_file の引数を、当てる直しの並びにする。
 *
 * 書き込むツール（`fs.ts`）と、守りの規則が見る「後の姿」（`write-kind.ts` の `plannedContent`）が、同じ並びを使う。
 * 読み方が 2 つに分かれると、規則が見た姿と、書かれる中身が食い違う。
 *
 * 渡し方は 2 つ（1 か所なら find・replace、まとめて直すなら edits）だが、手元のモデルは、付けなくてよい引数も文法で全部書かされる
 * ので、両方が来る（4B の 18 回の呼び出しの全部）。片方だけを見ると、もう片方の直しが黙って消える（B-138）。
 */

/** 直し 1 つ。`all` は、当てはまる所が複数あるときに全部を置き換えるか。 */
export interface EditStep { find: string; replace: string; all?: boolean }

const EXAMPLE = '例: {"path":"calc.js","find":"return a - b;","replace":"return a + b;"}';

/**
 * 当てる直しを、当てる順に返す。形が崩れていれば、モデルに返す文（何を直せばよいか）。
 *
 * - 違う場所の直しなら、find・replace の分を先に、edits を後に、全部当てる
 * - 同じ find なら、後に書いた edits の側を採る（書き損じを edits で直してくる）。all は、どちらかが true なら全部
 * - 何も変えない組（find と replace が同じ）は外す。全部がそうなら、書いたことにせず、そう返す
 */
export function editSteps(args: Record<string, unknown>): EditStep[] | string {
  const listed = (Array.isArray(args.edits) ? args.edits : []) as (Record<string, unknown> | null)[];
  const steps: EditStep[] = [];
  for (const [i, e] of listed.entries()) {
    if (e?.find === '' && e.replace === '') continue; // 使わない引数を、空で埋めてきた形
    const one = readStep(e ?? {}, `edits[${i}].`);
    if (typeof one === 'string') return one;
    if (one.find !== one.replace) steps.push(one);
  }
  const same = steps.filter((e) => e.find === args.find);
  if (same.length > 0) {
    if (args.all === true) for (const e of same) e.all = true;
  } else if (listed.length === 0 || (typeof args.find === 'string' && args.find !== '')) {
    if (Array.isArray(args.edits) && typeof args.find !== 'string') return `edits が空です。直す場所を 1 つ以上渡してください。${EXAMPLE}`;
    const top = readStep(args, '');
    if (typeof top === 'string') return top;
    if (top.find !== top.replace) steps.unshift(top);
  }
  if (steps.length === 0) return `find と replace が同じなので、何も変わりません。replace には、置き換えた後の文字を書いてください。${EXAMPLE}`;
  return steps;
}

/** 1 組を読む。`at` は、断る文で、どの組かを言う（`edits[0].`）。 */
function readStep(one: Record<string, unknown>, at: string): EditStep | string {
  if (typeof one.find !== 'string') return `${at}find が必要です。${at ? '' : EXAMPLE}`;
  if (typeof one.replace !== 'string') return `${at}replace が必要です。`;
  if (one.find.length === 0) return `${at}find が空です。置き換える場所が決まりません。`;
  let replace: string | undefined = one.replace;
  // 混ざった引数より前に、置き換えた後の文字があれば、それだけを使う。同じ崩れを繰り返して止まるより、
  // 前の部分を当てて結果を確かめる方が進む（4B は例を返しても同じ形を 3 回繰り返した）
  if (leakedArgs(replace)) replace = beforeLeak(replace);
  if (replace === undefined || leakedArgs(replace)) {
    return `replace の中にツールの引数（find・edits・all）が混ざっています。置き換えた後の文字だけを渡してください。${EXAMPLE}`;
  }
  return { find: one.find, replace, ...(one.all === true ? { all: true } : {}) };
}

/**
 * 置き換えの中に、ツールの引数そのもの（`find:` と `edits:` など）が紛れていないか。
 *
 * 小さいモデルが引数の形を崩し、`replace` の値に `return a + b; all: true, edits: [{'find': …}]` と残りの引数まで書いた。
 * そのまま当てると、ファイルが構文から壊れる（check-user、Qwen3.5-4B）。当てずに、渡し方の例を返す。
 */
function leakedArgs(replace: string): boolean {
  // 普通のコードの `{ find: x, replace: y }` は断らない。引数の並び（edits）の中に、引用符つきの find があるときだけ
  if (/(^|[\s{,'"])edits['"]?\s*:\s*\[/.test(replace) && /['"]find['"]\s*:/.test(replace)) return true;
  // 末尾に `all: true` だけが残った形（`return a + b; all: true`）。文の終わり（; か }）の後ろか、引用符つきの "all" のときだけ
  // （check-user で calc.js に `return a + b; all: true` がそのまま書かれた）
  // 文の終わりの後ろに、引数の名前と値の組が 2 つ以上並んで終わる形（`return a + b; all: true, edits: []`）。
  // 1 つ目の確かめは引用符つきの find が要り、2 つ目は all で終わる形だけを見ていたので、空の edits が後ろに付くと
  // すり抜けて、そのままファイルに書かれた（Windows の check-user、5f68925）。後ろに閉じ損ねた `}{` が残った形も同じ
  // （`return a + b; all: true, edits: []}{`、Windows の check-user、755581f）
  if (/[;}]\s*,?\s*(?:['"]?(?:all|edits|find|replace|path)['"]?\s*:\s*(?:true|false|\[[\s\S]*\]|"[^"]*"|'[^']*')\s*,?\s*){2,}[\s{}\[\],]*$/.test(replace)) return true;
  return /[;}]\s*,?\s*all\s*:\s*(?:true|false)\s*,?\s*$/.test(replace)
    || /['"]\s*,?\s*['"]all['"]\s*:\s*(?:true|false)\s*,?\s*$/.test(replace)
    || /(?:^|[;}\s,])['"]all['"]\s*:\s*(?:true|false)\s*,?\s*$/.test(replace);
}

/** 混ざった引数（`all:` `edits:` `find:`）が始まる手前までを返す。手前が空なら undefined。 */
function beforeLeak(replace: string): string | undefined {
  const m = /[\s,]*['"]?\s*,?\s*(?:all|edits|find)['"]?\s*:/.exec(replace);
  if (!m) return undefined;
  const head = replace.slice(0, m.index).replace(/[\s'",]+$/, '');
  return head.length > 0 ? head : undefined;
}
