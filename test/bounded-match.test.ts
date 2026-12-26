/**
 * 正規表現を、時間の上限つきで名前に当てる（`src/harness/bounded-match.ts`。帳簿の B-046）。
 *
 * 命令に書かれた正規表現（`pnpm run "/^(a+)+$/"`）や、`*` の多い型を、長い名前に当てると、照合が何秒も返らない。
 * 直す前は、その間、規則の判定が返らなかった。ここの名前の長さは、直す前の照合が数十秒かかる大きさ
 * （上限の 100 ミリ秒では、どの機械でも終わらない）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { MATCH_BUDGET_MS, matchingNames } from '../src/harness/bounded-match.ts';
import { matchingScripts } from '../src/harness/package-scripts.ts';
import { selectFiltered } from '../src/harness/package-manifest.ts';

/** `/^(a+)+$/` を当てると、a の数ごとに、照合の手数が倍になる名前 */
const HEAVY = `${'a'.repeat(32)}!`;
/** `*` を 7 個並べた型を当てると、照合の手数が、長さの 7 乗で増える名前 */
const LONG = 'a'.repeat(100);
const STARS = `${'a*'.repeat(7)}b`;
/** 上限の時間に、vm の用意と、遅い機械の分を足した長さ（ミリ秒） */
const SOON = MATCH_BUDGET_MS + 1900;

const timed = <T>(fn: () => T): { out: T; ms: number } => {
  const from = performance.now();
  const out = fn();
  return { out, ms: performance.now() - from };
};

describe('正規表現を、時間の上限つきで名前に当てる', () => {
  test('普通の正規表現は、当たる名前だけを、渡した順のまま返す', () => {
    assert.deepEqual(matchingNames(/^lint:/, ['lint:a', 'build', 'lint:b']), ['lint:a', 'lint:b']);
    assert.deepEqual(matchingNames(/^x/, []), []);
    assert.deepEqual(matchingNames(/nothing/, ['a', 'b']), []);
  });

  test('**照合が返らない正規表現は、上限の時間で打ち切り、全部の名前を当たった側に倒す**', () => {
    const { out, ms } = timed(() => matchingNames(/^(a+)+$/, [HEAVY, 'build']));
    assert.deepEqual(out, [HEAVY, 'build'], 'ツールが選ぶかもしれない名前を、落とした');
    assert.ok(ms < SOON, `${Math.round(ms)} ミリ秒かかった`);
  });

  test('打ち切ったあとも、次の照合は普通に動く', () => {
    matchingNames(/^(a+)+$/, [HEAVY]);
    assert.deepEqual(matchingNames(/^b/, ['build', 'a']), ['build']);
  });
});

describe('scripts の名前と、パッケージの名前の照らし合わせも、上限の時間で返る', () => {
  test('pnpm の `/…/` と、`*` の型（scripts の名前）', () => {
    for (const [pattern, names] of [['/^(a+)+$/', [HEAVY, 'build']], [STARS, [LONG, 'build']]] as const) {
      const { out, ms } = timed(() => matchingScripts(pattern, [...names]));
      assert.deepEqual(out, [...names], `${pattern}: ツールが選ぶかもしれない名前を、落とした`);
      assert.ok(ms < SOON, `${pattern}: ${Math.round(ms)} ミリ秒かかった`);
    }
    // 普通の形は、今までどおり、当たる物だけ
    assert.deepEqual(matchingScripts('/^lint:/', ['lint:a', 'build']), ['lint:a']);
    assert.deepEqual(matchingScripts('lint:*', ['lint:a', 'build', 'lint:b:c']), ['lint:a', 'lint:b:c']);
    assert.deepEqual(matchingScripts('build', ['lint:a', 'build']), ['build']);
  });

  test('`--filter` の名前の型（パッケージの名前）', () => {
    const pkg = (name: string) => ({ dir: `/w/${name.slice(0, 3)}`, name, scripts: {}, deps: [], workspaces: undefined });
    const all = [pkg(LONG), pkg('web'), pkg('api')];
    const { out, ms } = timed(() => selectFiltered(all, [STARS], '/w', 'pnpm'));
    assert.deepEqual(out.map((p) => p.name), [LONG, 'web', 'api'], 'ツールが選ぶかもしれないパッケージを、落とした');
    assert.ok(ms < SOON, `${Math.round(ms)} ミリ秒かかった`);
    assert.deepEqual(selectFiltered(all, ['w*'], '/w', 'pnpm').map((p) => p.name), ['web']);
  });
});
