/**
 * 決まりの末尾に、問いごとに足す資料の見分け（src/core/turn-notes.ts）。
 *
 * 作る側の関数を本物のまま呼んで、できた段落が資料と見分けられることを見る。見分けられないと、資料が変わるたびに、手元のモデルが
 * 会話を頭から読み直す（4B の CPU で、3,000 トークンに 1 分）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { NOTE_HEADS, standingRules } from '../src/core/turn-notes.ts';
import { describeSnapshot } from '../src/agent/prefetch.ts';
import { renderMap } from '../src/agent/repo-map.ts';
import { expandShortUtterance } from '../src/agent/work-style.ts';
import { arithmeticBlock } from '../src/core/arithmetic.ts';
import { knowledgeBlock } from '../src/core/knowledge.ts';
import { nowLine } from '../src/core/session.ts';

const MADE: Record<keyof typeof NOTE_HEADS, string> = {
  workspace: describeSnapshot({ ready: ['files'], kind: 'node', commands: {}, files: [], recentFiles: [], builtAt: 0 }),
  repoMap: renderMap([{ path: 'a.ts', line: 1, name: 'a', score: 1 }], { chars: 1000 }),
  reading: expandShortUtterance('続けて', 'a.ts を直して')!,
  now: nowLine(),
  calc: arithmeticBlock('12 × 34 は?'),
  knowledge: knowledgeBlock([{ question: '山は?', answer: '富士山', sourceUrl: 'https://example.com/', fetchedAt: '2027-01-02T00:00:00.000Z', hits: 0, misses: 0 }]),
};

describe('決まりの末尾に、問いごとに足す資料', () => {
  const RULES = ['あなたは開発の相棒です。', '## 言葉\n- 短く書く'];
  for (const [name, made] of Object.entries(MADE)) {
    test(`作る側の出力を、資料と見分ける（${name}）`, () => {
      assert.notEqual(made.trim(), '');
      assert.deepEqual(standingRules([...RULES, made].join('\n\n')), RULES);
    });
  }
  test('資料が無ければ、全部が決まり。資料の見出しに似た利用者の決まりは、決まりのまま', () => {
    assert.deepEqual(standingRules(RULES.join('\n\n')), RULES);
    assert.deepEqual(standingRules('決まり\n\n## 今日の作業\n- a'), ['決まり', '## 今日の作業\n- a']);
  });
});
