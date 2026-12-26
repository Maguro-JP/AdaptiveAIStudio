/**
 * 決まりに命令（run_command）を訊く試験は、殻を名指す。
 *
 * 作業場の外の決まりと、守っているファイルの決まりは、命令を、動いている OS の殻（`/bin/sh` か cmd.exe）の読み方で読む。
 * 殻を名指さない試験は、手元（Linux）では sh の読み方、Windows の CI では cmd の読み方になり、sh だけの書き方（`;`・一重の引用符・
 * `名前=値 命令`）の命令で落ちる。同じ落ち方を 2 回した（2026-12-23 と 2026-12-26）ので、ここで数える。
 *
 * 数えるのは、`'run_command'` を訊く試験のファイルの中の、
 *   - `shell` を渡していない `protectedPaths(…)`
 *   - `workspaceBoundary`（殻を渡せない。`outsideWrite(命令, 作業場, 殻)` で、同じ読み方を名指して訊ける）
 *   - 殻（3 つ目の引数）を渡していない `commandWrites(…)`・`outsideWrite(…)`・`outsideWriteTarget(…)`
 * 前から在る試験の数は、`KNOWN` に書いてある。増やさない。減らしたら、`KNOWN` の数も下げる。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 前から在る、殻を名指していない呼び出しの数（ファイルごと）。新しいファイルは 0。 */
const KNOWN: Record<string, number> = {
  'command-boundary.test.ts': 27,
  'guard-bypass-gaps.test.ts': 5,
  'harness-tools-gaps.test.ts': 2,
  'harness.test.ts': 7,
};

/** `at`（開き括弧の次）から、対の閉じ括弧までの中身と、いちばん外の引数の数。 */
function call(text: string, at: number): { inside: string; args: number } {
  let depth = 0;
  let args = 1;
  let quote = '';
  let empty = true;
  for (let i = at; i < text.length; i += 1) {
    const c = text[i]!;
    if (quote !== '') {
      if (c === '\\') i += 1;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; empty = false; continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) {
      if (depth === 0) return { inside: text.slice(at, i), args: empty ? 0 : args };
      depth -= 1;
    } else if (c === ',' && depth === 0) args += 1;
    if (!/\s/.test(c)) empty = false;
  }
  return { inside: text.slice(at), args };
}

/** 試験の本文の中の、殻を名指していない呼び出しの数。`'run_command'` を訊かないファイルは、数えない。 */
function unnamed(text: string): number {
  if (!text.includes("'run_command'")) return 0;
  // 読み込みの行（`import { workspaceBoundary } from …`）は、呼び出しでない
  const body = text.split('\n').filter((line) => !/^import\b/.test(line)).join('\n');
  let count = [...body.matchAll(/\bworkspaceBoundary\b/g)].length;
  for (const m of body.matchAll(/\bprotectedPaths\(/g)) {
    if (!/\bshell\b/.test(call(body, m.index + m[0].length).inside)) count += 1;
  }
  for (const m of body.matchAll(/\b(?:commandWrites|outsideWrite|outsideWriteTarget)\(/g)) {
    if (call(body, m.index + m[0].length).args < 3) count += 1;
  }
  return count;
}

test('**決まりに命令を訊く試験は、殻を名指す（名指していない呼び出しを、増やさない）**', () => {
  const dir = import.meta.dirname;
  const self = 'shell-named.test.ts';
  const grown: string[] = [];
  const shrunk: string[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.test.ts') && n !== self).sort()) {
    const now = unnamed(readFileSync(join(dir, name), 'utf8'));
    const known = Object.hasOwn(KNOWN, name) ? KNOWN[name]! : 0;
    if (now > known) grown.push(`${name}: ${known} → ${now}`);
    if (now < known) shrunk.push(`${name}: ${known} → ${now}`);
  }
  assert.deepEqual(grown, [], '殻を名指していない呼び出しが増えた。`protectedPaths(型, { shell })`・`outsideWrite(命令, 作業場, 殻)` のように、殻（sh か cmd）を渡す。'
    + 'どちらの殻でも同じ書き方の命令は、両方の読み方で訊く（test/git-apply-read.test.ts の ask）');
  assert.deepEqual(shrunk, [], '殻を名指していない呼び出しが減った。この試験の KNOWN の数も下げる');
  for (const name of Object.keys(KNOWN)) assert.ok(readdirSync(dir).includes(name), `KNOWN に、もう無いファイルが在る: ${name}`);
});

test('数え方: 殻を渡した呼び出しは数えず、渡していない呼び出しと、読み込みでない workspaceBoundary を数える', () => {
  const asks = "{ name: 'run_command' }\n";
  assert.equal(unnamed(`${asks}const g = protectedPaths(['**/.env']);`), 1);
  assert.equal(unnamed(`${asks}const g = protectedPaths(['**/.env'], { shell: 'sh' });`), 0);
  assert.equal(unnamed(`${asks}const g = protectedPaths(patterns, { shell });`), 0);
  assert.equal(unnamed(`${asks}const g = protectedPaths(['a(b)', "c)"], { nocase: true });`), 1);
  assert.equal(unnamed(`${asks}await outsideWrite(command, root);`), 1);
  assert.equal(unnamed(`${asks}await outsideWrite(command, root, 'cmd');`), 0);
  assert.equal(unnamed(`${asks}await outsideWriteTarget(f(a, b), root);\nawait commandWrites(command, root, shell);`), 1);
  assert.equal(unnamed(`import { workspaceBoundary } from './x.ts';\n${asks}await workspaceBoundary.pre!(call, ctx);`), 1);
  // 命令を訊かない試験（書き込みのツールだけを訊く）は、数えない
  assert.equal(unnamed("const g = protectedPaths(['**/.env']);\nawait g.pre!({ name: 'write_file' }, ctx);"), 0);
});
