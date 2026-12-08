/**
 * ロールの一覧（画面）に、清掃員と強めた安全担当が、利用者の語で並ぶ。
 *
 * 前は権限を中の語（read/write/execute）のまま並べ、指したときに出すのは気質だけで、何をする人かが画面から分からなかった。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, createNode, type StubNode } from './dom-stub.ts';
import { RoleRegistry } from '../src/roles/registry.ts';

installDom();
const { PANELS, ACCESS_WORDS } = await import('../src/ui/web/panels.js') as {
  PANELS: Record<string, (body: StubNode, ctx: unknown) => void>;
  ACCESS_WORDS: Record<string, string>;
};

/** 本体が画面へ渡すのと同じ形（src/ui/state.ts の collectState）で描く。 */
function draw(): StubNode {
  const roles = new RoleRegistry().roster().map((r) => ({
    id: r.id, codename: r.codename, name: r.name, responsibility: r.responsibility, disposition: r.disposition,
    access: r.access as string[], retired: r.retired, succeededBy: r.succeededBy, formerly: r.formerly,
  }));
  let render!: (s: unknown) => void;
  const body = createNode('div');
  PANELS.roster!(body, { onState: (fn: (s: unknown) => void) => { render = fn; } });
  render({ roles });
  return body;
}

/** codename の札を持つ行。 */
function rowOf(body: StubNode, codename: string): StubNode {
  let hit: StubNode | undefined;
  const walk = (n: StubNode) => {
    if (n.className.split(' ').includes('row') && n.children.some((c) => c.textContent === codename)) hit = n;
    for (const c of n.children) walk(c);
  };
  walk(body);
  assert.ok(hit, `${codename} の行が無い`);
  return hit;
}

test('清掃員が一覧に並び、権限は普通の言葉で、指せば何をする人かが出る', () => {
  const row = rowOf(draw(), 'JANITOR');
  const texts = row.children.map((c) => c.textContent);
  assert.ok(texts.includes('清掃員'), texts.join(' | '));
  assert.ok(texts.includes('読む・書く・実行'), texts.join(' | '));
  assert.match(row.title, /整理が必要なコードを、振る舞いを変えずに片付ける/);
});

test('安全担当は「読む」だけで、指せば脆弱性を見張ることが出る', () => {
  const row = rowOf(draw(), 'SENTINEL');
  assert.ok(row.children.some((c) => c.textContent === '読む'), row.children.map((c) => c.textContent).join(' | '));
  assert.match(row.title, /脆弱性/);
});

test('権限の語は全部、画面の言葉を持つ（足し忘れると中の語がそのまま出る）', () => {
  for (const a of ['read', 'write', 'execute', 'network', 'mcp']) {
    assert.ok(ACCESS_WORDS[a] && !/^[a-z]+$/.test(ACCESS_WORDS[a]!), `${a} の言葉が無い`);
  }
  const body = draw();
  const walk = (n: StubNode): string[] => [n.textContent, ...n.children.flatMap(walk)];
  assert.ok(!walk(body).some((t) => /\b(read|write|execute)\b/.test(t)), '中の語がそのまま出ている');
});
