/**
 * 最小のグロブ照合。保護パターンの指定に使う。
 * 依存を増やさないため自前で持つ。対応するのは * ** ? のみ。
 *
 * **`a/**` が何にも当たらない書き方をしていた。**
 * `(?:.*\/)?` に直していたので、末尾に置くと「区切りで終わる道」しか
 * 表さず、`a/b.txt` に当たらない。既定の保護に `.git/**` が入っていたので、
 * `.git` の中は**守られていなかった**。守っているつもりで守れていないのが
 * いちばん悪い。
 */
export interface MatchOptions {
  /**
   * 大小を区別しない。
   *
   * Windows と macOS のファイルシステムは大小を区別しないので、`.ENV` と
   * `.env` は**同じファイル**。区別して照合すると、`.ENV` に書けば `.env` の
   * 守りをすり抜ける。どの機械で動かすかは呼ぶ側が決めて渡す
   * （ここで platform を見ると、走らせる場所で検査の結果が変わる）。
   */
  nocase?: boolean;
  /**
   * 照らす手間の残り。見た所の数だけ減らし、0 を割ったら途中でやめて「当たらない」と返す。呼ぶ側は、`left` が負なら、その答えを使わない。
   */
  work?: { left: number };
}

export function minimatch(path: string, pattern: string, opts: MatchOptions = {}): boolean {
  return matcher(pattern, opts)(path);
}

/** 型の 1 つの区切り。`deep` は `**\/`（区切りを何段でも跨ぐ。0 段を含む）、`any` はその他の `**`（区切りごと何でも）。 */
type Token = { type: 'lit'; ch: string } | { type: 'one' | 'star' | 'any' | 'deep' };

/** 大小を区別しないときに比べる字（正規表現の `i` と同じ決まり）。 */
function fold(ch: string): string {
  const up = ch.toUpperCase();
  return up.length !== 1 || (ch.charCodeAt(0) >= 128 && up.charCodeAt(0) < 128) ? ch : up;
}

function tokens(pattern: string, nocase: boolean): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '*' && pattern[i + 1] === '*') {
      const deep = pattern[i + 2] === '/';
      i += deep ? 2 : 1;
      out.push({ type: deep ? 'deep' : 'any' });
    } else out.push(ch === '*' ? { type: 'star' } : ch === '?' ? { type: 'one' } : { type: 'lit', ch: nocase ? fold(ch) : ch });
  }
  return out;
}

/**
 * 1 つの型を、何度も照らす形にする。
 *
 * 道を 1 字ずつ進めて、型のどこまで当たっているかを全部持つ。正規表現に直していたときは、`**\/` を 100 個重ねた型で戻り読みが
 * 終わらず、短い pnpm-workspace.yaml でもアプリごと固まった（帳簿の B-049）。かかる時間は、型の長さと道の長さの積まで。
 */
export function matcher(pattern: string, opts: MatchOptions = {}): (path: string) => boolean {
  const nocase = opts.nocase === true;
  const parts = tokens(pattern, nocase);
  const { work } = opts;
  return (path) => {
    // 1 回の照合の始まり（下の 2 つの配列を作る分）
    if (work && (work.left -= 32 + (parts.length >> 3)) < 0) return false;
    // 1 は当たっている所、2 は `**\/` が名前の途中に居る所（区切りが来るまで、次へ進めない）
    let now = new Uint8Array(parts.length + 1);
    let next = new Uint8Array(parts.length + 1);
    let low = 0;
    let high = -1;
    const reach = (from: number): void => {
      for (let at = from; next[at] !== 1; at += 1) {
        next[at] = 1;
        if (at < low) low = at;
        if (at > high) high = at;
        const type = parts[at]?.type;
        if (type !== 'star' && type !== 'any' && type !== 'deep') return;
      }
    };
    reach(0);
    for (let i = 0; i < path.length; i += 1) {
      const ch = path[i] === '\\' ? '/' : nocase ? fold(path[i]!) : path[i]!;
      const from = low;
      const to = high;
      if (work && (work.left -= to - from + 1) < 0) return false;
      [now, next] = [next, now];
      low = parts.length + 1;
      high = -1;
      for (let at = from; at <= to; at += 1) {
        if (now[at] === 0) continue;
        now[at] = 0;
        const part = parts[at];
        if (part === undefined) continue;
        if (part.type === 'lit' ? part.ch === ch : part.type === 'one' && ch !== '/') reach(at + 1);
        // `**` は、改行の字にも当たる（正規表現の `.` は改行に当たらず、`secrets/**` が、名前に改行を含むファイルを守れていなかった）
        else if (part.type === 'star' ? ch !== '/' : part.type === 'any' || (part.type === 'deep' && ch === '/')) reach(at);
        else if (part.type === 'deep' && next[at] === 0) {
          next[at] = 2;
          low = Math.min(low, at);
          high = Math.max(high, at);
        }
      }
      if (high < 0) return false;
    }
    return next[parts.length] === 1;
  };
}
