/**
 * 命令の文字列を、殻（`/bin/sh` か cmd.exe）の読み方で 1 字ずつ読む。
 *
 * 引用符と `\` を正規表現で消して読んでいたので、`"…\"…>…"` の中の `>` をリダイレクトと読んで普通の命令を止め、
 * 引用符の外の `\"` を引用符と読んで外への書き込みを通していた（帳簿の B-033）。
 * 書き込み先を照らすためだけのもので、命令は走らせず、変数も展開しない（利用者のフォルダだけは、私用領域の 1 字に置き換える）。
 */

/** 殻の種類。`sh` は `/bin/sh -c`、`cmd` は cmd.exe（`src/agent/shell-exec.ts` の `spawnPlan` が選ぶ方）。 */
export type ShellKind = 'sh' | 'cmd';

/** 命令 1 つ分。`end` は、その命令を終えた繋ぎ（文字列の終わりなら空）。 */
export interface ShellCommand {
  words: string[];
  /** リダイレクトで書く道。 */
  writes: string[];
  end: string;
}

/** 命令の並び。`(` と `)` は、殻がフォルダの移動を中だけに留める範囲（sh の括弧と、裸の `$( )`・バッククォート）。 */
export type ShellItem = ShellCommand | '(' | ')';

/** 殻が利用者のフォルダに置き換える綴り。語の中では私用領域の 1 字にしておき、道にするときと人に見せるときに戻す。 */
const HOME_FORMS = ['~', '$HOME', '${HOME}', '%USERPROFILE%', '%HOMEDRIVE%%HOMEPATH%'];
const HOME_BASE = 0xe000;
const HOME_MARK = /[\ue000-\ue004]/g;
const homeMark = (form: string): string => String.fromCharCode(HOME_BASE + HOME_FORMS.indexOf(form));
/** 走るときに中身が決まる所の頭（変数の `$`・`%`、命令の置き換え）。引用符や `\` で外した、ただの文字の `$` と分ける。 */
const LIVE_DOLLAR = '\ue010';
const LIVE_PERCENT = '\ue011';

/** 利用者のフォルダ（`~`）を指す道。命令に綴りが出ない書き込み先（`git config --global`）を組むため。 */
export const HOME_WORD = homeMark('~');

/** 私用領域の字を、書かれていた綴りに戻す。 */
export function spelled(word: string): string {
  return word.replace(HOME_MARK, (c) => HOME_FORMS[c.charCodeAt(0) - HOME_BASE]!)
    .replaceAll(LIVE_DOLLAR, '$').replaceAll(LIVE_PERCENT, '%');
}

/** 利用者のフォルダを表す字を、その道に置き換える。ほかの変数は綴りのまま。 */
export function withHome(word: string, home: string): string {
  return spelled(word.replace(HOME_MARK, () => home));
}

/** 走るときに中身が決まる語か（利用者のフォルダは読めるので含めない）。 */
export function isDynamic(word: string): boolean {
  return word.includes(LIVE_DOLLAR) || word.includes(LIVE_PERCENT);
}

/** sh で、命令の名前の前に来る予約語。 */
export const SH_KEYWORDS: ReadonlySet<string> = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', '}']);

/** 入れ子（`$( $( … ) )`）を読む深さの上限。これより深い所は、ただの文字として読む。 */
const MAX_DEPTH = 50;

type Expect = 'write' | 'dup' | 'read' | 'body';

/** 語とリダイレクトを組み立てる所。sh と cmd で同じ。 */
class Builder {
  readonly items: ShellItem[] = [];
  words: string[] = [];
  writes: string[] = [];
  /** 書きかけの語。undefined は、語の外。 */
  cur: string | undefined;
  /** 書きかけの語が、引用符も `\` も含まないか。 */
  bare = true;
  expect: Expect | undefined;
  /** ヒアドキュメントの区切りの語を読んだ。 */
  onBody: (delimiter: string) => void = () => {};

  add(text: string, quoted = false): void {
    this.cur = (this.cur ?? '') + text;
    if (quoted) this.bare = false;
  }

  /** 語を閉じる。裸の語（引用符なし）なら、その語を返す。 */
  word(): string | undefined {
    const w = this.cur;
    if (w === undefined) return undefined;
    const bare = this.bare;
    this.cur = undefined;
    this.bare = true;
    const expect = this.expect;
    this.expect = undefined;
    if (expect === undefined) this.words.push(w);
    // `>&2`・`>&-` は向け先。`>&file` は、bash ではファイルに書く
    else if (expect === 'write' || (expect === 'dup' && !/^(\d+-?|-)$/.test(w))) this.writes.push(w);
    else if (expect === 'body') this.onBody(spelled(w));
    return expect === undefined && bare ? w : undefined;
  }

  /** リダイレクトの演算子を読んだ。直前に付いた数字（`2>`）は、語ではなく番号。 */
  redirect(expect: Expect): void {
    if (this.cur !== undefined && this.bare && /^\d+$/.test(this.cur)) this.cur = undefined;
    this.word();
    this.expect = expect;
  }

  /** 置き換えの中の命令。長いと引数の数の上限に当たるので、広げて渡さない。 */
  inner(items: readonly ShellItem[]): void {
    this.items.push('(');
    for (const item of items) this.items.push(item);
    this.items.push(')');
  }

  end(by: string): void {
    this.word();
    this.expect = undefined;
    if (this.words.length > 0 || this.writes.length > 0) this.items.push({ words: this.words, writes: this.writes, end: by });
    this.words = [];
    this.writes = [];
  }
}

/** 命令を、繋ぎで分けた命令の並びに読む。 */
export function readShell(command: string, shell: ShellKind): ShellItem[] {
  return shell === 'cmd' ? readCmd(command) : new ShReader(command).read('', 0);
}

class ShReader {
  private i = 0;
  private readonly src: string;
  private bodies: Array<{ delimiter: string; tabs: boolean }> = [];
  /** `((` の閉じを探して見つからなかった回数（探すたびに終わりまで読むので、上限を置く）。 */
  private misses = 0;

  constructor(src: string) { this.src = src; }

  /** `end`（空なら文字列の終わり、`)` なら対の閉じ括弧）まで読む。 */
  read(end: '' | ')', depth: number): ShellItem[] {
    const { src } = this;
    const b = new Builder();
    let open = 0;
    /** `[[ … ]]` の中。`>` は比べる演算子で、`&&`・`|`・括弧も命令の繋ぎではない。 */
    let test = false;
    const word = (): void => {
      const w = b.word();
      if (w === '[[' && b.words.findIndex((x) => !SH_KEYWORDS.has(x)) === b.words.length - 1) test = true;
      else if (w === ']]') test = false;
    };
    while (this.i < src.length) {
      const c = src[this.i]!;
      const next = src[this.i + 1] ?? '';
      if (c === '\\') {
        this.i += 2;
        if (next !== '\n') b.add(next === '' ? c : next, true);
      } else if (c === "'") {
        const close = src.indexOf("'", this.i + 1);
        const to = close < 0 ? src.length : close;
        b.add(src.slice(this.i + 1, to), true);
        this.i = to + 1;
      } else if (c === '"') {
        this.i += 1;
        this.doubleQuoted(b, depth);
      } else if (c === '$') {
        this.dollar(b, false, depth);
      } else if (c === '`') {
        // 引用符の外の置き換えは、その場で走る命令。中も読む
        const inner = this.backquoted();
        if (depth < MAX_DEPTH) b.inner(new ShReader(inner).read('', depth + 1));
        b.add(`${LIVE_DOLLAR}(…)`);
      } else if (c === ' ' || c === '\t') {
        word();
        this.i += 1;
      } else if (c === '\n') {
        test = false;
        word();
        b.end('\n');
        this.i += 1;
        this.skipBodies();
      } else if (c === '#' && b.cur === undefined) {
        const eol = src.indexOf('\n', this.i);
        this.i = eol < 0 ? src.length : eol;
      } else if (c === ';') {
        test = false;
        b.end(';');
        this.i += 1;
      } else if (test) {
        b.add(c);
        this.i += 1;
      } else if (c === '&' && next === '>') {
        word();
        this.i += src[this.i + 2] === '>' ? 3 : 2;
        b.redirect('write');
      } else if (c === '&' || c === '|') {
        const by = next === c ? c + c : c;
        // `|&` は、標準エラーも渡すパイプ
        this.i += by.length === 2 || (c === '|' && next === '&') ? 2 : 1;
        b.end(by);
      } else if (c === '>' || c === '<') {
        this.redirect(b);
      } else if (c === '(') {
        const at = b.cur === undefined && next === '(' && b.words.every((x) => SH_KEYWORDS.has(x)) ? this.arithmeticEnd(this.i) : -1;
        if (at >= 0) {
          this.i = at;
          b.words.push('((');
        } else {
          b.end('(');
          b.items.push('(');
          open += 1;
          this.i += 1;
        }
      } else if (c === ')') {
        if (open === 0 && end === ')') break;
        b.end(')');
        // 対の無い `)` は、`case` の選び（`a) 命令 ;;`）
        if (open > 0) { b.items.push(')'); open -= 1; }
        this.i += 1;
      } else if (c === '~' && b.cur === undefined && /^[/\s;|&<>()]?$/.test(next)) {
        b.add(HOME_WORD);
        this.i += 1;
      } else {
        b.add(c);
        this.i += 1;
      }
    }
    b.end('');
    for (; open > 0; open -= 1) b.items.push(')');
    this.i += 1;
    return b.items;
  }

  private redirect(b: Builder): void {
    const { src } = this;
    const rest = src.slice(this.i, this.i + 3);
    const op = ['<<<', '<<-', '<<', '<>', '<&', '<', '>>', '>|', '>&', '>'].find((o) => rest.startsWith(o))!;
    this.i += op.length;
    if (op === '<<' || op === '<<-') {
      b.redirect('body');
      b.onBody = (delimiter) => this.bodies.push({ delimiter, tabs: op === '<<-' });
    } else b.redirect(op === '>&' ? 'dup' : op.startsWith('<') && op !== '<>' ? 'read' : 'write');
    // `>( … )`・`<( … )` は道ではなく、中で走る命令。語が続かないので、行き先は無い（`(` が命令を分ける）
  }

  /** ヒアドキュメントの本文（区切りの語だけの行まで）を飛ばす。命令ではない。 */
  private skipBodies(): void {
    const { src } = this;
    for (const { delimiter, tabs } of this.bodies) {
      while (this.i < src.length) {
        const eol = src.indexOf('\n', this.i);
        const line = src.slice(this.i, eol < 0 ? src.length : eol);
        this.i = eol < 0 ? src.length : eol + 1;
        if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
      }
    }
    this.bodies = [];
  }

  private doubleQuoted(b: Builder, depth: number): void {
    const { src } = this;
    b.add('', true);
    while (this.i < src.length) {
      const c = src[this.i]!;
      if (c === '"') { this.i += 1; return; }
      if (c === '\\') {
        const next = src[this.i + 1] ?? '';
        // `"…"` の中の `\` は、この字の前でだけ外す。ほかの字の前では、`\` もそのまま残る
        if (next !== '\n') b.add(/^[$`"\\]$/.test(next) ? next : c + next, true);
        this.i += 2;
      } else if (c === '$') this.dollar(b, true, depth);
      else if (c === '`') { this.backquoted(); b.add(`${LIVE_DOLLAR}(…)`, true); }
      else { b.add(c, true); this.i += 1; }
    }
  }

  /** `$` から始まる形。`quoted` は `"…"` の中（置き換えの中の命令は読まない。承認が訊く）。 */
  private dollar(b: Builder, quoted: boolean, depth: number): void {
    const { src } = this;
    const rest = src.slice(this.i + 1, this.i + 7);
    if (rest.startsWith('((')) {
      const at = this.arithmeticEnd(this.i + 1);
      if (at >= 0) { this.i = at; b.add(`${LIVE_DOLLAR}((…))`, quoted); return; }
    }
    if (rest.startsWith('(') && depth < MAX_DEPTH) {
      this.i += 2;
      const inner = this.read(')', depth + 1);
      if (!quoted) b.inner(inner);
      b.add(`${LIVE_DOLLAR}(…)`, quoted);
    } else if (rest.startsWith('{HOME}')) {
      this.i += 7;
      b.add(homeMark('${HOME}'), quoted);
    } else if (rest.startsWith('{')) {
      const from = this.i + 1;
      let depthOf = 0;
      let at = from;
      for (; at < src.length; at += 1) {
        if (src[at] === '\\') at += 1;
        else if (src[at] === '{') depthOf += 1;
        else if (src[at] === '}' && (depthOf -= 1) === 0) break;
      }
      this.i = at + 1;
      b.add(LIVE_DOLLAR + src.slice(from, at + 1), quoted);
    } else if (/^HOME(?!\w)/.test(rest)) {
      this.i += 5;
      b.add(homeMark('$HOME'), quoted);
    } else if (!quoted && rest.startsWith("'")) {
      // bash の `$'…'`。中の `\'` では閉じない
      this.i += 2;
      b.add('', true);
      while (this.i < src.length && src[this.i] !== "'") {
        const step = src[this.i] === '\\' ? 2 : 1;
        const text = src.slice(this.i, this.i + step);
        b.add(/^\\['"\\]$/.test(text) ? text[1]! : text, true);
        this.i += step;
      }
      this.i += 1;
    } else {
      this.i += 1;
      // `$"…"` は、頭の `$` が消える（言語ごとの文に替える、bash の形）
      if (!quoted && rest.startsWith('"')) return;
      b.add(/^[\w?#*@!$-]/.test(rest) ? LIVE_DOLLAR : '$', quoted);
    }
  }

  /** バッククォートの中身を返して、その後ろまで進める。 */
  private backquoted(): string {
    const { src } = this;
    let at = this.i + 1;
    while (at < src.length && src[at] !== '`') at += src[at] === '\\' ? 2 : 1;
    const inner = src.slice(this.i + 1, at).replace(/\\([$`\\])/g, '$1');
    this.i = at + 1;
    return inner;
  }

  /** `((` から、対の `))` の次の位置。計算ではない（対が隣り合わない）なら -1。 */
  private arithmeticEnd(from: number): number {
    if (this.misses > 100) return -1;
    let depth = 0;
    for (let at = from; at < this.src.length; at += 1) {
      const c = this.src[at];
      if (c === '\\') at += 1;
      else if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 1 && this.src[at + 1] === ')') return at + 2;
        if (depth <= 1) break;
      }
    }
    this.misses += 1;
    return -1;
  }
}

/** cmd.exe の読み方。`^` は次の 1 字をただの文字にし、`"` は入り切り（`\` では外れない）、`'` と `\` はただの文字。 */
function readCmd(src: string): ShellItem[] {
  const b = new Builder();
  let open = 0;
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1] ?? '';
    if (c === '%') {
      const home = /^%(USERPROFILE%|HOMEDRIVE%%HOMEPATH%)/i.exec(src.slice(i, i + 24));
      const name = home ? undefined : /^%[^%\s<>&|"^]{1,64}%/.exec(src.slice(i, i + 66));
      if (home) b.add(homeMark(home[0].toUpperCase()), quoted);
      else b.add(name ? LIVE_PERCENT + name[0].slice(1) : c, quoted);
      i += (home ?? name)?.[0].length ?? 1;
    } else if (c === '"') {
      quoted = !quoted;
      b.add('', true);
      i += 1;
    } else if (c === '\n') {
      // 閉じていない引用符も、行の終わりで閉じる
      quoted = false;
      b.end('\n');
      i += 1;
    } else if (quoted) {
      b.add(c, true);
      i += 1;
    } else if (c === '^') {
      const eol = /^\r?\n/.exec(src.slice(i + 1, i + 3));
      if (!eol) b.add(next, true);
      i += eol ? 1 + eol[0].length : 2;
    } else if (/[\s,;]/.test(c)) {
      b.word();
      i += 1;
    } else if (c === '&' || c === '|') {
      const by = next === c ? c + c : c;
      // cmd の `&` は、裏で走らせるのではなく、続けて走らせる繋ぎ
      b.end(by === '&' ? ';' : by);
      i += by.length;
    } else if (c === '>' || c === '<') {
      const op = ['>>', '>&', '<&', '>', '<'].find((o) => src.startsWith(o, i))!;
      b.redirect(op === '>&' ? 'dup' : op.startsWith('<') ? 'read' : 'write');
      i += op.length;
    } else if (c === '(' && b.cur === undefined && b.words.length === 0) {
      open += 1;
      i += 1;
    } else if (c === ')' && open > 0) {
      // cmd の括弧は、フォルダの移動を中に留めない
      b.end(';');
      open -= 1;
      i += 1;
    } else {
      b.add(c);
      i += 1;
    }
  }
  b.end('');
  return b.items;
}
