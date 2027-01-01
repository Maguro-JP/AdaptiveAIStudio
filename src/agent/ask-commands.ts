/**
 * 頼みの文に書いてある、確かめの命令を拾う。
 *
 * 「node stack.test.js が通るように、stack.js を書いて」と頼まれたら、その命令が確かめそのもの。package.json の無い作業場では
 * 確かめの命令が決まらず、1 回も確かめずに終わっていた。モデルに任せず、本体がここで拾った命令を回す。
 *
 * 拾うのは決めた形だけ。文の一部を切り出してシェルに渡すので、形に当てはまらない並びは、直して使わずに捨てる。
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { realSafeResolve } from './tools/paths.ts';
import { scriptCommand } from './prefetch.ts';
import { canRun } from '../core/which.ts';

/** 1 つの頼みで、在るかを調べる候補の上限（同じ文を貼り重ねた長い頼みで、ファイルを何万回も見に行かない） */
const MAX_LOOKUPS = 20;
const MAX_PATH = 300;

/** 命令が通ることを求める言い回し */
const WANTS_PASS = /通るよう|通して|通す|通る(?!か|必要|とは)|通れば|パス(?:する(?!か|必要|とは)|させ|して|できる)|成功(?:するよう|させ)|(?<![\w./-])(?:pass(?:es|ing)?|green)(?![\w/-]|\.\w)/gi;
/** 命令のすぐ後ろに在れば、例として挙げただけ */
const EXAMPLE = /^["'`」』）)]{0,3}[ \t]?(?:の(?:よう|ような|形)|みたい|といった|など)/;
const SHELL = /[;&|<>$`]/;

/** 英語の文で、命令の前後に続いてよい語。ほかの語（引数、`sudo`、`uv run`）が続く並びは、別の命令なので拾わない */
const BEFORE = new Set(['make', 'sure', 'that', 'until', 'so', 'ensure', 'get', 'have', 'and', 'then', 'with', 'the', 'command',
  'run', 'running', 'please', 'to', 'when', 'if', '-', '*', ':']);
const AFTER = new Set(['pass', 'passes', 'passing', 'is', 'are', 'to', 'should', 'must', 'succeeds', 'green', 'and', 'goes',
  'turns', 'exits', 'again', '']);

type Shape = { kind: 'node'; path: string } | { kind: 'script'; name: string } | { kind: 'fixed'; command: string };

interface Found { shape: Shape; words: number }
interface Candidate { shape: Shape; end: number }

/** 語の並びの i 番目から、決めた形の命令が始まっているか。 */
function shapeAt(words: readonly string[], i: number): Found | undefined {
  const [a, b, c] = [words[i], words[i + 1], words[i + 2]];
  if (a === 'pytest') return { shape: { kind: 'fixed', command: 'pytest' }, words: 1 };
  if (b === undefined) return undefined;
  if (a === 'node' && b === '--test') return { shape: { kind: 'fixed', command: 'node --test' }, words: 2 };
  if (a === 'node' && b.length <= MAX_PATH && !b.startsWith('-')) {
    const path = b.replaceAll('\\', '/');
    if (/^[\w@./-]+\.(?:js|mjs|cjs)$/.test(path) && !path.startsWith('/') && !path.split('/').includes('..')) {
      return { shape: { kind: 'node', path }, words: 2 };
    }
  }
  if (a === 'npm' && b === 'test') return { shape: { kind: 'fixed', command: 'npm test' }, words: 2 };
  if (a === 'npm' && b === 'run' && c !== undefined && c.length <= MAX_PATH && /^\w[\w:.-]*$/.test(c)) {
    return { shape: { kind: 'script', name: c }, words: 3 };
  }
  if (a === 'python' && b === '-m' && c === 'pytest') return { shape: { kind: 'fixed', command: 'python -m pytest' }, words: 3 };
  if (a === 'cargo' && b === 'test') return { shape: { kind: 'fixed', command: 'cargo test' }, words: 2 };
  if (a === 'go' && b === 'test' && c === './...') return { shape: { kind: 'fixed', command: 'go test ./...' }, words: 3 };
  return undefined;
}

/** 命令の後ろに続いてよい語か。文の終わりの記号（`passes.`）は外して見る。 */
function followsOk(word: string): boolean {
  return word.length <= 20 && AFTER.has(word.toLowerCase().replace(/[.,:)]+$/, ''));
}

/** 1 つの並び（間に日本語もバッククォートも挟まない）から候補を拾う。 */
function inPiece(piece: string, at: number, quoted: boolean, out: Candidate[]): void {
  const spans = [...piece.matchAll(/[^ \t]+/g)];
  const words = spans.map((m) => m[0]);
  for (let i = 0; i < words.length; i += 1) {
    const found = shapeAt(words, i);
    if (!found) continue;
    const next = words[i + found.words];
    const before = words.slice(Math.max(0, i - 2), i);
    const alone = i === 0 && next === undefined;
    const inProse = !quoted && before.every((w) => BEFORE.has(w.toLowerCase()))
      && (next === undefined || followsOk(next));
    if (!alone && !inProse) continue;
    const last = spans[i + found.words - 1]!;
    out.push({ shape: found.shape, end: at + last.index + last[0].length });
  }
}

/** 1 つの文の中の候補。シェルの記号が入った並びは、まるごと捨てる。 */
function candidatesIn(sentence: string): Candidate[] {
  const out: Candidate[] = [];
  for (const run of sentence.matchAll(/[\t\x20-\x7e]+/g)) {
    const pieces = run[0].split('`');
    if (pieces.length === 1) {
      if (!SHELL.test(run[0])) inPiece(run[0], run.index, false, out);
      continue;
    }
    // バッククォートは、命令を囲む対のときだけ認める。囲みの外に記号があれば、囲みも命令の一部とみなして捨てる
    if (pieces.length % 2 === 0 || pieces.some((p, i) => i % 2 === 0 && SHELL.test(p))) continue;
    let at = run.index;
    for (const [i, p] of pieces.entries()) {
      if (i % 2 === 1 && !SHELL.test(p)) inPiece(p, at, true, out);
      at += p.length + 1;
    }
  }
  return out.filter((c) => !EXAMPLE.test(sentence.slice(c.end, c.end + 12)));
}

/** 文の中で、通ることを求められている命令。言い回しのすぐ前の命令を取り、無ければ後ろの最初の命令（「次が通るように: …」）。 */
function wanted(sentence: string): Shape | undefined {
  const wants = [...sentence.matchAll(WANTS_PASS)];
  if (wants.length === 0) return undefined;
  const found = candidatesIn(sentence);
  let i = 0;
  for (const w of wants) {
    while (i < found.length && found[i]!.end <= w.index) i += 1;
    if (i > 0) return found[i - 1]!.shape;
  }
  // 「値を通して node a.js に渡す」「pass the list to node a.js」を取らないよう、後ろを見るのは「〜ように」だけ
  return wants.some((w) => w[0] === '通るよう') ? found[0]?.shape : undefined;
}

async function isFileIn(root: string, path: string): Promise<boolean> {
  const abs = await realSafeResolve(root, path);
  if (!abs) return false;
  try {
    return (await stat(abs)).isFile();
  } catch {
    // 無い・見られないファイルの命令は使わない（確かめないだけで、消す・書くことは無い）
    return false;
  }
}

async function scriptsOf(root: string): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { scripts?: unknown } | null;
    const scripts = parsed?.scripts;
    return scripts && typeof scripts === 'object' ? scripts as Record<string, unknown> : {};
  } catch {
    // 無い・読めない・壊れている package.json の scripts は使わない（読めないことは、下調べの側が言う）
    return {};
  }
}

/** この作業場で打てる命令にする。打てないものは返さない（落ちたのが、直っていないからか、打てないからか、区別できなくなる）。 */
async function usable(shape: Shape, root: string, can: (command: string) => boolean): Promise<string | undefined> {
  if (shape.kind === 'node') return can('node') && await isFileIn(root, shape.path) ? `node ${shape.path}` : undefined;
  const name = shape.kind === 'script' ? shape.name : shape.command === 'npm test' ? 'test' : undefined;
  if (name === undefined) {
    const command = (shape as { command: string }).command;
    return can(command.split(' ')[0]!) ? command : undefined;
  }
  const scripts = await scriptsOf(root);
  if (shape.kind === 'script' && !(Object.hasOwn(scripts, name) && typeof scripts[name] === 'string')) return undefined;
  return scriptCommand('npm', name, scripts, can);
}

/**
 * 頼みの文（利用者が打った分）から、確かめに使える命令を 1 つ拾う。無ければ undefined。
 */
export async function askedCommand(
  said: string, root: string, can: (command: string) => boolean = canRun,
): Promise<string | undefined> {
  let lookups = 0;
  for (const sentence of said.split(/[。！？!?\r\n]|(?<=[A-Za-z)])\.(?=[ \t])/)) {
    const shape = wanted(sentence);
    if (!shape) continue;
    const command = await usable(shape, root, can);
    if (command) return command;
    lookups += 1;
    if (lookups >= MAX_LOOKUPS) return undefined;
  }
  return undefined;
}
