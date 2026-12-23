/**
 * ロールの一覧（画面）に、清掃員と強めた安全担当が、利用者の語で並ぶ。
 *
 * 前は権限を中の語（read/write/execute）のまま並べ、指したときに出すのは気質だけで、何をする人かが画面から分からなかった。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installDom, createNode, type StubNode } from './dom-stub.ts';
import { RoleRegistry } from '../src/roles/registry.ts';
import { loadConfig } from '../src/config.ts';
import { collectState } from '../src/ui/state.ts';
import { tempDir } from './tmp.ts';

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

/** 設定ファイルに `roles` を書いて読み、本体が画面へ渡す状態のまま描く。黄色の行（warn）の文だけを返す。 */
async function warnsWith(roles: unknown): Promise<string[]> {
  const dir = await tempDir('aas-roster-');
  const path = join(dir, 'aas.config.json');
  await writeFile(path, JSON.stringify({ roles }));
  const prev = { AAS_STATE_DIR: process.env.AAS_STATE_DIR, AAS_CONFIG: process.env.AAS_CONFIG };
  process.env.AAS_STATE_DIR = join(dir, 'state');
  process.env.AAS_CONFIG = path;
  try {
    const { config, source } = loadConfig(dir);
    assert.equal(source, path, '書いた設定を読んでいない');
    const state = await collectState(config);
    let render!: (s: unknown) => void;
    const body = createNode('div');
    PANELS.roster!(body, { onState: (fn: (s: unknown) => void) => { render = fn; } });
    // 画面へは JSON で渡る
    render(JSON.parse(JSON.stringify(state)));
    rowOf(body, 'JANITOR');
    return body.children.filter((c) => c.className.split(' ').includes('warn')).map((c) => c.textContent);
  } finally {
    for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test('設定の役職を読まなかった・項目を外したときは、その理由が一覧に出る（黙ると、書いたのに居ない理由が分からない）', async () => {
  const warns = await warnsWith([null, { id: 'lonely', name: '名前だけ' }, { id: 'x', extends: 'scout', prefers: 'turbo' }]);
  assert.equal(warns.length, 3, warns.join(' / '));
  assert.ok(warns.some((t) => /形の違う一件/.test(t)), warns.join(' / '));
  assert.ok(warns.some((t) => /lonely: .*読みませんでした/.test(t)), warns.join(' / '));
  assert.ok(warns.some((t) => /x: prefers/.test(t)), warns.join(' / '));
  // 並びでない roles は、一件も読まない
  const notList = await warnsWith({ id: 'x', extends: 'scout' });
  assert.ok(notList.length === 1 && /並びではない/.test(notList[0]!), notList.join(' / '));
});

test('設定の役職を全部読めたときは、理由の行を出さない', async () => {
  assert.deepEqual(await warnsWith([{ id: 'x', extends: 'scout', name: '別の斥候' }]), []);
});
