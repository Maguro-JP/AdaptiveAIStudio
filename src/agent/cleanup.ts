/**
 * 清掃員（janitor）の守り — 使われている物を消させない。
 *
 * 片付けで一番悪いのは、使われている関数を「使われていない」と思い込んで消すこと。振る舞いが変わり、しかも
 * 「片付けただけ」と報告される。小さいモデルは検索を一度もせずに「未使用です」と言い切る。頼んでも守られないので、
 * **書く手前で、消える宣言の名前を作業場全体で探し、まだ呼ばれていれば書かせない。**
 *
 * 後の姿は、ハーネスの規則と同じ当て方で作る（`plannedContent`。edit_file と同じ `applyEdit`）。前の姿と後の姿の
 * 宣言を比べ、消えた名前を、後の姿の同じファイルと、ほかの全部のファイルで探す。
 *
 * 見る宣言（行の形で拾う。文法までは解かない。拾い過ぎは「消させない」側に倒れるので構わない）:
 *   広い  関数・クラス・型・メソッド（`foo(a) {` の形）・Python の def、字下げの無い const/let/var
 *         → 同じファイルと、ほかの全部のファイルで探す
 *   狭い  import で受けた名前・require で受けた名前・字下げのある const/let/var
 *         → 同じファイルだけで探す（ほかのファイルからは見えない）
 */
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { type Tool, type ToolContext, fail } from './tools/types.ts';
import { isWriteTool, plannedContent, writePath } from './tools/write-kind.ts';
import { workspaceFiles } from './tools/fs.ts';
import { realSafeResolve, safeResolve, toDisplayPath } from './tools/paths.ts';
import { decodeForReading } from './tools/decode.ts';
import { isAbsent, readRegularText } from '../harness/put-back.ts';
import { commandWriteTargets, unshell } from '../harness/builtin-rules.ts';

export type DeclScope = 'wide' | 'local';

const ID = '[A-Za-z_$][\\w$]*';
/** メソッドの形（`name(…) {`）に見えても宣言ではない語 */
const NOT_NAMES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'constructor', 'else', 'do', 'try', 'with',
  'new', 'typeof', 'await', 'super', 'import', 'export', 'class', 'const', 'let', 'var', 'yield', 'void', 'delete',
]);
/** 一度の書き込みで確かめる名前の上限。多すぎるなら分けて消させる（一度に大きく消すほど、取り違えに気づけない）。 */
const MAX_NAMES = 40;
/** これより大きいファイルは中を見ない。ソースの拡張子なら「見ていない」として消させない */
const MAX_SCAN_BYTES = 2_000_000;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|vue|svelte|swift|scala|lua|sh|ps1)$/i;

/** 行の形で拾う宣言。 */
const FUNCTION_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(${ID})`);
const CLASS_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?class\\s+(${ID})`);
const TYPE_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+)?(?:enum|interface)\\s+(${ID})`);
const ALIAS_DECL = new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?type\\s+(${ID})\\s*(?:<[^=]*>)?\\s*=`);
/** 字下げ（1）・export（2）・名前（3）。字下げが無いか export があれば広い */
const VAR_DECL = new RegExp(`^(\\s*)(export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+(${ID})\\s*[=:;,]`);
/**
 * メソッド（`  async foo(a: T): R {`）。呼び出し（`foo('x', () => {`）と分けるため、引数に引用符・`=>`・入れ子の括弧が無く、
 * 行が `{` で終わる形だけを宣言とする
 */
const METHOD_DECL = new RegExp(`^\\s+(?:(?:public|private|protected|static|readonly|async|override|get|set)\\s+)*#?(${ID})\\s*(?:<[^>()]*>)?\\s*\\(([^()'"\`]*)\\)\\s*(?::[^{=]*)?\\{\\s*$`);

/** import の受け口（`a, { b as c, type d }`・`* as e`）から名前を取る。 */
function importNames(clause: string): string[] {
  return clause.replace(/[{}]/g, ',').split(',')
    .map((s) => s.trim().replace(/^type\s+/, ''))
    .filter((s) => s !== '')
    .map((s) => s.match(/(?:^|\s)as\s+([A-Za-z_$][\w$]*)$/)?.[1] ?? s)
    .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s) && s !== 'type');
}

/**
 * 宣言の名前と広さ。同じ名前が広い・狭いの両方で出たら、広い方を取る（探す範囲を狭めない）。
 * `path` は拡張子で書き方（Python かそれ以外か）を決めるためだけに使う。
 */
export function declarations(text: string, path: string): Map<string, DeclScope> {
  const out = new Map<string, DeclScope>();
  const put = (name: string | undefined, scope: DeclScope) => {
    if (!name || NOT_NAMES.has(name)) return;
    if (out.get(name) !== 'wide') out.set(name, scope);
  };
  const body = text.replace(/\r\n/g, '\n');

  if (extname(path).toLowerCase() === '.py') {
    for (const m of body.matchAll(/^[ \t]*(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)/gm)) put(m[1], 'wide');
    for (const m of body.matchAll(/^[ \t]*class[ \t]+([A-Za-z_]\w*)/gm)) put(m[1], 'wide');
    // 字下げの無い代入は、ほかのファイルから import できる
    for (const m of body.matchAll(/^([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)/gm)) put(m[1], 'wide');
    // `from x import a, b as c`（括弧で複数行に分けた形も）・`import a.b as c`
    for (const m of body.matchAll(/^[ \t]*from[ \t]+[\w.]+[ \t]+import[ \t]+(\([\s\S]*?\)|[^\n]+)/gm)) {
      for (const part of m[1]!.replace(/[()]/g, '').split(',')) {
        const name = part.trim().match(/(?:^|\s)as\s+(\w+)\s*$/)?.[1] ?? part.trim().split(/\s+/)[0];
        if (name && name !== '*' && /^\w+$/.test(name)) put(name, 'local');
      }
    }
    for (const m of body.matchAll(/^[ \t]*import[ \t]+([^\n]+)/gm)) {
      for (const part of m[1]!.split(',')) {
        const p = part.trim();
        const name = p.match(/\sas\s+(\w+)$/)?.[1] ?? p.split('.')[0];
        if (name && /^\w+$/.test(name)) put(name, 'local');
      }
    }
    return out;
  }

  // import（複数行に分けた `{ … }` も。副作用だけの `import './x'` は受け口が無い）
  for (const m of body.matchAll(/^[ \t]*import[ \t]+(?:type[ \t]+)?([\w$\s,{}*]+?)\s+from\s*['"]/gm)) {
    const clause = m[1]!.replace(/\*\s*as\s+/g, '');
    for (const name of importNames(clause)) put(name, 'local');
  }
  // まとめて外へ出す形（`export { a, b as c } from './x'`・`export { a }`）。ほかのファイルが import するので広い
  for (const m of body.matchAll(/^[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]*)\}/gm)) {
    for (const name of importNames(m[1]!)) put(name, 'wide');
  }
  for (const m of body.matchAll(new RegExp(`^[ \\t]*import[ \\t]+(${ID})[ \\t]*=[ \\t]*require\\(`, 'gm'))) put(m[1], 'local');
  for (const m of body.matchAll(new RegExp(`^[ \\t]*(?:const|let|var)[ \\t]+(${ID})[ \\t]*=[ \\t]*require\\(`, 'gm'))) put(m[1], 'local');
  for (const m of body.matchAll(/^[ \t]*(?:const|let|var)[ \t]*\{([^}]*)\}[ \t]*=[ \t]*require\(/gm)) {
    for (const part of m[1]!.split(',')) put(part.match(/:\s*([A-Za-z_$][\w$]*)\s*$/)?.[1] ?? part.trim(), 'local');
  }

  for (const line of body.split('\n')) {
    if (/\brequire\(/.test(line) && /^\s*(?:const|let|var)\b/.test(line)) continue; // 上で狭いとして拾った
    put(line.match(FUNCTION_DECL)?.[1], 'wide');
    put(line.match(CLASS_DECL)?.[1], 'wide');
    put(line.match(TYPE_DECL)?.[1], 'wide');
    put(line.match(ALIAS_DECL)?.[1], 'wide');
    const v = line.match(VAR_DECL);
    if (v) put(v[3], v[1] === '' || v[2] ? 'wide' : 'local');
    const method = line.match(METHOD_DECL);
    if (method && !method[2]!.includes('=>')) put(method[1], 'wide');
  }
  return out;
}

const EXPORT_DECL = new RegExp(`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\s*\\*?|(?:abstract\\s+)?class|const\\s+enum|const|let|var|enum|interface|type)\\s+(${ID})`);

/**
 * 外へ出している名前（JS/TS の `export`）。宣言を残したまま export だけを外しても、ほかのファイルからは使えなくなる。
 * Python には外へ出す書き方が無いので空。
 */
export function exportsOf(text: string, path: string): Set<string> {
  const out = new Set<string>();
  if (extname(path).toLowerCase() === '.py') return out;
  const body = text.replace(/\r\n/g, '\n');
  for (const line of body.split('\n')) {
    const m = line.match(EXPORT_DECL);
    if (m && !NOT_NAMES.has(m[1]!)) out.add(m[1]!);
  }
  for (const m of body.matchAll(/^[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]*)\}/gm)) {
    for (const name of importNames(m[1]!)) out.add(name);
  }
  return out;
}

/** 語として当たる形（`foo` は `foobar`・`$foo` に当てない）。 */
function wordPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
}

/** 文の中で、その名前が出てくる最初の行（1 から）。無ければ 0。 */
function firstLineOf(text: string, name: string): number {
  const re = wordPattern(name);
  const lines = text.split('\n');
  const i = lines.findIndex((l) => re.test(l));
  return i + 1;
}

export interface References {
  /** 名前 → 見つかった所（`path:行`。名前ごとに 3 件まで） */
  hits: Map<string, string[]>;
  /** 作業場を全部は見られなかった理由。在れば「使われていない」とは言えない */
  incomplete?: string;
}

/**
 * 名前が、ほかのファイルで使われているか。作業場を一度だけ見て回り、全部の名前をまとめて探す。
 * 注釈・文字列・文書の中に出てくる名前も「使われている」に数える（消したら文書が古くなる。消させない側に倒す）。
 */
export async function findReferences(
  root: string, names: string[], exceptPath: string, signal?: AbortSignal,
): Promise<References> {
  const hits = new Map<string, string[]>();
  if (names.length === 0) return { hits };
  const listed = await workspaceFiles(root);
  const skipped: string[] = listed.incomplete ? [listed.incomplete] : [];
  const patterns = names.map((n) => [n, wordPattern(n)] as const);
  for (const rel of listed.files) {
    if (signal?.aborted) { skipped.push('止めたので、途中までしか探していません'); break; }
    if (rel === exceptPath) continue;
    const abs = await realSafeResolve(root, rel);
    if (!abs) continue;
    let text: string;
    try {
      const info = await stat(abs);
      if (info.size > MAX_SCAN_BYTES) {
        if (SOURCE_EXT.test(rel)) skipped.push(`大きすぎて中を見ていないソース: ${rel}`);
        continue;
      }
      const decoded = decodeForReading(await readFile(abs));
      if (decoded.kind === 'binary') continue;
      text = decoded.text;
    } catch (e) {
      if (!isAbsent(e)) skipped.push(`読めずに見ていないファイル: ${rel}`);
      continue;
    }
    // 速く外すため、まず文字として含むかだけを見る
    for (const [name, re] of patterns) {
      if (!text.includes(name)) continue;
      const found = hits.get(name) ?? [];
      if (found.length >= 3) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && found.length < 3; i += 1) {
        if (re.test(lines[i]!)) found.push(`${rel}:${i + 1}`);
      }
      if (found.length > 0) hits.set(name, found);
    }
  }
  return skipped.length > 0 ? { hits, incomplete: skipped.slice(0, 3).join('。') } : { hits };
}

/**
 * 書き込みで消える宣言のうち、まだ使われているもの。消してよければ undefined、止めるならその理由。
 * 前の姿・後の姿が分からない（作るファイル、当たらない edit）は、書くツール自身が断るか、消える宣言が無いので通す。
 */
export async function removalProblem(
  name: string, args: Record<string, unknown>, ctx: Pick<ToolContext, 'root' | 'signal'>,
): Promise<string | undefined> {
  const path = writePath(args);
  if (!path) return undefined;
  const abs = safeResolve(ctx.root, path);
  if (!abs) return undefined; // 作業場の外は、書くツールが断る
  let before: string;
  try {
    before = (await readRegularText(abs)).replace(/\r\n/g, '\n');
  } catch (e) {
    if (isAbsent(e)) return undefined; // 新しく作る。消える物は無い
    return `${path} を読めないので、消える宣言を確かめられません。書いていません（${e instanceof Error ? e.message : String(e)}）`;
  }
  let after: string | undefined;
  try {
    after = await plannedContent(name, args, ctx.root);
  } catch (e) {
    // 前の姿は読めたのに後の姿を作れない。確かめられないまま書かせない（黙って通すと、守りの抜け道になる）
    return `${path} の書いた後の姿を作れないので、消える宣言を確かめられません。書いていません（${e instanceof Error ? e.message : String(e)}）`;
  }
  if (after === undefined) return undefined; // 当たらない edit。書くツールが「見つかりません」と返す
  after = after.replace(/\r\n/g, '\n');

  const was = declarations(before, path);
  const now = declarations(after, path);
  const gone = [...was].filter(([n]) => !now.has(n));
  // 宣言は残したまま export だけを外した名前（ほかのファイルからは使えなくなる）
  const stillExported = exportsOf(after, path);
  const shut = [...exportsOf(before, path)].filter((n) => now.has(n) && !stillExported.has(n));
  if (gone.length === 0 && shut.length === 0) return undefined;
  if (gone.length + shut.length > MAX_NAMES) {
    return `一度に消す宣言が多すぎます（${gone.length + shut.length} 個）。${MAX_NAMES} 個以下に分けて、一つずつ使われていないことを確かめながら消してください。書いていません`;
  }

  const shown = toDisplayPath(ctx.root, abs);
  const problems: string[] = [];
  for (const [n] of gone) {
    const line = firstLineOf(after, n);
    if (line > 0) problems.push(`${n}: 書いた後の ${shown} の ${line} 行目でまだ使われています`);
  }
  const wide = [
    ...gone.filter(([n, scope]) => scope === 'wide' && firstLineOf(after!, n) === 0).map(([n]) => n),
    ...shut,
  ];
  const refs = await findReferences(ctx.root, wide, shown, ctx.signal);
  for (const n of wide) {
    const at = refs.hits.get(n);
    if (!at) continue;
    problems.push(shut.includes(n)
      ? `${n}: export を外すと、使っているほかのファイルが読めなくなります（${at.join(', ')}）`
      : `${n}: ほかのファイルでまだ使われています（${at.join(', ')}）`);
  }
  if (problems.length > 0) {
    return [
      '使われている物を消そうとしているので、書いていません（清掃員は、使われていないと検索で確かめた物だけを消します）。',
      ...problems.map((p) => `  - ${p}`),
      '呼んでいる所を先に直すか、消すのをやめてください。注釈や文書に名前が残っているだけなら、そちらを先に直してください。',
    ].join('\n');
  }
  if (refs.incomplete && wide.length > 0) {
    return `作業場を全部は探せなかったので、${wide.join(', ')} が使われていないとは確かめられません（${refs.incomplete}）。書いていません`;
  }
  return undefined;
}

/** 命令で作業場を書き換える形か。清掃員には差分の見えるツールで書かせる（命令の書き換えは、消える宣言を確かめられない）。 */
export function commandRewrites(command: string): string | undefined {
  const flat = unshell(command);
  if (commandWriteTargets(command).length > 0) return 'ファイルへ書き出す・移す・消す命令';
  // 中で何を書くか読めない形（`node -e`・`python -c`）
  if (/(?:^|[;&|]\s*)(?:node|deno|bun)\b[^;&|]*\s(?:-e|--eval|-p|--print)\b/i.test(flat)) return '命令の中に書いた script';
  if (/(?:^|[;&|]\s*)(?:python3?|py)\b[^;&|]*\s-c\b/i.test(flat)) return '命令の中に書いた script';
  // 作業場のファイルを替える git の操作
  if (/\bgit\b[^;&|]*\s(?:apply|checkout|restore|rm|mv|stash|reset|clean|am|cherry-pick|merge|rebase|revert|pull|switch)\b/i.test(flat)) return '作業場のファイルを替える git の操作';
  // 自分で直す lint・整形（どのファイルを直したかが差分に出ない）
  if (/\s--(?:fix|write)\b/i.test(flat) || /\bgofmt\b[^;&|]*\s-w\b/i.test(flat)) return '自分で直す lint・整形';
  return undefined;
}

/**
 * 清掃員のツールを包む。書くツールは消える宣言を確かめてから通し、命令は作業場を書き換える形を断る。
 * ほかのツール（読む・探す・協議）はそのまま。
 */
export function guardRemovals(tool: Tool): Tool {
  const name = tool.schema.name;
  if (isWriteTool(name)) {
    return {
      schema: tool.schema,
      async run(args, ctx) {
        const problem = await removalProblem(name, args, ctx);
        if (problem) return fail(problem);
        return tool.run(args, ctx);
      },
    };
  }
  if (name === 'run_command') {
    return {
      schema: tool.schema,
      async run(args, ctx) {
        const command = typeof args.command === 'string' ? args.command : '';
        const why = commandRewrites(command);
        if (why) {
          return fail(`清掃員は${why}を走らせません: ${command}。片付けは edit_file / write_file で行ってください`
            + '（消す前に、使われていないかを確かめるため）。試験や lint の確かめ（書き換えない形）は走らせられます');
        }
        return tool.run(args, ctx);
      },
    };
  }
  return tool;
}
