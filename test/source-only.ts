/**
 * 作業場にしか無い物と、試験がリポジトリの根から開く道の読み取り。
 *
 * `test/source-only.test.ts`（飛ばす手を持つか）と `test/bundle-target.test.ts`（配る形に入っているか）が
 * 同じ読み方をするよう、ここに一つだけ置く。片方だけが読む形が在ると、そこから漏れる（帳簿の B-048）。
 *
 * 構文を全部は読まない。文字列・注釈・正規表現を空白に潰してから、括弧を数えて範囲を決める。
 */

/** 作業場にしか無い物（根の直下の名前）。配る形（`scripts/bundle.mjs` の PAYLOAD）には入れない。 */
export const SOURCE_ONLY: readonly string[] = ['.github', '.githooks', '.gitattributes', '.claude', 'installer', 'package-lock.json'];

/** 文字列・注釈・正規表現の中を空白にする（長さと改行はそのまま）。引用符と `${ }` の中のコードは残す。 */
export function mask(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < Math.min(to, out.length); k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  const template = () => {
    i++;
    while (i < text.length && text[i] !== '`') {
      if (text[i] === '\\') { blank(i, i + 2); i += 2; }
      else if (text.startsWith('${', i)) { i += 2; code(true); i++; }
      else { blank(i, i + 1); i++; }
    }
    i++;
  };
  /** コードの続き。`inner` なら、対になる `}` の手前で止まる。 */
  const code = (inner: boolean) => {
    let depth = 0;
    while (i < text.length) {
      const c = text[i]!;
      if (inner && c === '}' && depth === 0) return;
      const rest = text.slice(i, i + 2);
      if (rest === '//' || rest === '/*') {
        const end = rest === '//' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 2;
        const to = end < i + 2 ? text.length : end;
        blank(i, to);
        i = to;
        continue;
      }
      if (c === '`') { template(); continue; }
      // `/` が正規表現の始まりか割り算かは、直前の字で決める
      const regex = c === '/' && /(?:^|(?<![\w)\]])!|[(,=:[&|?{};+>]|\b(?:return|typeof|case))\s*$/.test(out.slice(Math.max(0, i - 200), i).join(''));
      if (c === "'" || c === '"' || regex) {
        const from = i++;
        let inClass = false;
        while (i < text.length && text[i] !== '\n' && (inClass || text[i] !== c)) {
          if (regex && text[i] === '[') inClass = true;
          else if (regex && text[i] === ']') inClass = false;
          i += text[i] === '\\' ? 2 : 1;
        }
        blank(from + 1, i);
        i++;
        continue;
      }
      if (c === '{') depth++;
      if (c === '}') depth--;
      i++;
    }
  };
  code(false);
  return out.join('');
}

interface Decl { name: string; at: number; from: number; to: number; lazy: boolean; scope: number[] }
interface Call { at: number; from: number; to: number; args: [number, number][] }
export interface Read { path: string; at: number }

/** 一つの試験のファイルを読んだもの。 */
export class TestSource {
  readonly text: string;
  readonly code: string;
  readonly decls: Decl[];
  readonly calls: Call[];
  /** その場所を囲む一番内側の `{`（無ければ -1）。 */
  private readonly brace: Int32Array;

  constructor(text: string) {
    this.text = text;
    this.code = mask(text);
    this.brace = new Int32Array(this.code.length + 1).fill(-1);
    const open: number[] = [];
    for (let k = 0; k < this.code.length; k++) {
      if (this.code[k] === '{') open.push(k);
      else if (this.code[k] === '}' && open.pop() === undefined) throw new Error(`括弧が合わない（${k} 字目の } が余る）`);
      this.brace[k + 1] = open.at(-1) ?? -1;
    }
    // 読み違えたまま「何も無い」と言わない
    if (open.length > 0) throw new Error(`括弧が合わない（${open.at(-1)} 字目の { が閉じない）`);
    this.decls = [...this.code.matchAll(/\b(?:(?:const|let|var)\s+(\w+)(?:\s*:[^=;]+)?\s*=(?![=>])|function\s*\*?\s*(\w+)\s*\()/g)].map((m) => {
      const from = m[1] ? m.index + m[0].length : m.index;
      const to = m[1] ? this.until(from, ';') : this.functionEnd(m.index + m[0].length - 1);
      const lazy = !m[1] || /^\s*(?:async\s*)?(?:\([^()]*(?:\([^()]*\)[^()]*)*\)(?:\s*:[^=]+?)?|\w+)\s*=>/.test(this.code.slice(from, to));
      return { name: (m[1] ?? m[2])!, at: m.index, from, to, lazy, scope: this.scopeOf(m.index) };
    });
    this.calls = [...this.code.matchAll(/(?<![.\w])(?:test|it|describe)(?:\.\w+)?\(/g)].map((m) => {
      const open = m.index + m[0].length - 1;
      const args: [number, number][] = [];
      let k = open + 1;
      for (;;) {
        const end = this.until(k, ',');
        args.push([k, end]);
        if (this.code[end] !== ',') return { at: m.index, from: open, to: end, args };
        k = end + 1;
      }
    });
  }

  /** `from` から、同じ深さの `stop` か、括弧の終わりまで。 */
  private until(from: number, stop: string): number {
    let depth = 0;
    for (let k = from; k < this.code.length; k++) {
      const c = this.code[k]!;
      if (depth === 0 && c === stop) return k;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c) && depth-- === 0) return k;
    }
    return this.code.length;
  }

  /** 引数の `(` から、関数の中身の `}` まで（戻り値の型の中の `{ }` は、`;` か `:` の続きなので飛ばす）。 */
  private functionEnd(open: number): number {
    let k = this.until(open + 1, '\0') + 1;
    for (;;) {
      k = this.code.indexOf('{', k);
      if (k < 0) return this.code.length;
      const end = this.until(k + 1, '\0');
      if (!/^\s*[{>[|&]/.test(this.code.slice(end + 1))) return end;
      k = end + 1;
    }
  }

  /** その場所を囲む `{` の並び（外から順）。 */
  private scopeOf(at: number): number[] {
    const open: number[] = [];
    for (let b = this.brace[at]!; b >= 0; b = this.brace[b]!) open.unshift(b);
    return open;
  }

  /** その場所で使う名前の宣言（一番内側のもの）。 */
  private declOf(name: string, at: number): Decl | undefined {
    const near = this.decls.filter((d) => d.name === name);
    if (near.length === 0) return undefined;
    const scope = this.scopeOf(at);
    return near.filter((d) => d.scope.every((s, k) => scope[k] === s))
      .sort((a, b) => b.scope.length - a.scope.length)[0];
  }

  /** 式がリポジトリの根を指すか。 */
  private isRoot(expr: string, at: number): boolean {
    const e = expr.replace(/\s+/g, '').replace(/\b(?:path\w*)\./g, '').replace(/^\((.*)\)$/, '$1');
    const here = String.raw`(?:import\.meta\.dirname|dirname\(fileURLToPath\(import\.meta\.url\)\)|join\(fileURLToPath\(import\.meta\.url\),'\.\.'\))`;
    if (new RegExp(String.raw`^(?:installRoot\(\)|(?:(?:join|resolve)\()?${here},'\.\.'\)?|dirname\(${here}\)|fileURLToPath\(newURL\('\.\.\/?',import\.meta\.url\)\))$`).test(e)) return true;
    const up = /^(?:(?:join|resolve)\()?(\w+),'\.\.'\)?$/.exec(e) ?? /^dirname\((\w+)\)$/.exec(e);
    if (up) {
      const d = this.declOf(up[1]!, at);
      return !!d && new RegExp(`^${here}$`).test(this.text.slice(d.from, d.to).replace(/\s+/g, ''));
    }
    const d = /^\w+$/.test(e) ? this.declOf(e, at) : undefined;
    return !!d && !d.lazy && d.at !== at && this.isRoot(this.text.slice(d.from, d.to), d.at);
  }

  /** 道を組む手（`const at = (rel) => join(root, rel)`）か。 */
  private isPathHelper(name: string, at: number): boolean {
    const d = this.declOf(name, at);
    const m = d?.lazy ? /^\s*\((\w+)[^)]*\)(?:\s*:\s*\w+)?\s*=>\s*(?:\w+\.)?(?:join|resolve)\(([\s\S]*),\s*(?:\.\.\.)?(\w+)\s*\)$/.exec(this.text.slice(d.from, d.to).trimEnd()) : null;
    return !!m && m[1] === m[3] && this.isRoot(m[2]!, d!.at);
  }

  /** リポジトリの根から組む道（分かる所まで）。一時フォルダの下に組む道は数えない。 */
  reads(): Read[] {
    const out: Read[] = [];
    const add = (path: string, at: number) => { if (path !== '') out.push({ path, at }); };
    for (const m of this.code.matchAll(/(?<!\w)(?:\w+\.)?(\w+)\(/g)) {
      const open = m.index + m[0].length;
      const args: string[] = [];
      for (let k = open; ;) {
        const end = this.until(k, ',');
        args.push(this.text.slice(k, end).trim());
        if (this.code[end] !== ',') break;
        k = end + 1;
      }
      const word = (s: string) => /^['"`]([^'"`$]*)['"`]$/.exec(s)?.[1] ?? (s === 'HOOKS_PATH' ? '.githooks' : undefined);
      const joined = (list: string[]) => {
        const known: string[] = [];
        for (const s of list) { const w = word(s); if (w === undefined) break; known.push(w); }
        return known.join('/').replace(/^\.\//, '');
      };
      if (m[1] === 'join' || m[1] === 'resolve') {
        if (this.isRoot(args[0]!, m.index)) add(joined(args.slice(1)), m.index);
        else if (args.length > 2 && this.isRoot(`${args[0]},${args[1]}`, m.index)) add(joined(args.slice(2)), m.index);
        else if (word(args[1] ?? '')?.startsWith('../') && this.isRoot(`${args[0]},'..'`, m.index)) add(joined([word(args[1]!)!.slice(3), ...args.slice(2)]), m.index);
      } else if (m[1] === 'URL' && args[1] === 'import.meta.url') {
        const w = /^['"`]\.\.\/([^'"`$]*)/.exec(args[0]!)?.[1];
        if (w) add(w, m.index);
      } else if (this.isPathHelper(m[1]!, m.index)) add(joined(args), m.index);
    }
    return out;
  }

  /** 作業場でないことを条件に飛ばす手か（`sourceOnly` / `inBundle` の形。いつも飛ばす物は数えない）。 */
  private isSkip(from: number, to: number): boolean {
    let seen = '';
    const visited = new Set<Decl>();
    const collect = (a: number, b: number) => {
      seen += this.text.slice(a, b);
      for (const m of this.code.slice(a, b).matchAll(/(?<![.\w])[A-Za-z_]\w*/g)) {
        const d = this.declOf(m[0], a + m.index);
        if (d && !d.lazy && !visited.has(d)) { visited.add(d); collect(d.from, d.to); }
      }
    };
    collect(from, to);
    return /\bskip\s*:/.test(seen) && /['"]\.(?:portable|github|githooks)['"]/.test(seen);
  }

  /** 作業場にしか無い物を開くのに、bundle の中で飛ばす手を持たない所（行の番号）。 */
  unguarded(): number[] {
    const bad = new Set<number>();
    const done = new Set<Decl>();
    const visit = (at: number) => {
      // 在るかを見るだけなら、無くても落ちない
      if (/existsSync\(\s*$/.test(this.code.slice(0, at))) return;
      const calls = this.calls.filter((c) => at > c.from && at < c.to);
      if (calls.some((c) => c.args.length > 2 && this.isSkip(...c.args[1]!))) return;
      const inner = calls.at(-1);
      // 関数の中と、道を組むだけの宣言は、そこでは開かない。使う所を見る
      const d = this.decls.filter((x) => at >= x.from && at < x.to && (!inner || x.at > inner.at)
        && (x.lazy || /^\s*(?:\w+\.)?(?:join|resolve|at)\($/.test(this.code.slice(x.from, this.code.indexOf('(', x.from) + 1)))).at(0);
      if (!d) { bad.add(this.text.slice(0, inner?.at ?? at).split('\n').length); return; }
      if (done.has(d)) return;
      done.add(d);
      for (const m of this.code.matchAll(new RegExp(`(?<![.\\w])${d.name}\\b(?!\\s*:)`, 'g'))) {
        if ((m.index < d.at || m.index >= d.to) && this.declOf(d.name, m.index) === d) visit(m.index);
      }
    };
    for (const r of this.reads()) if (SOURCE_ONLY.includes(r.path.split('/')[0]!)) visit(r.at);
    return [...bad].sort((a, b) => a - b);
  }
}
