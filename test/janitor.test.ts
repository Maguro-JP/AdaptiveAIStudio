/**
 * 清掃員（JANITOR）— 汚いコードを、振る舞いを変えずに片付ける役職。
 *
 * 見ること:
 *   - 権限の形: 書けて走らせられるが、外へ出る道（network・mcp）は持たない
 *   - 使われている物を消させない: まだ呼ばれている名前の宣言を消す書き込みは、書く前に断る
 *     （「消さないでください」と頼むのではなく、配るツールの側で止める）
 *   - 命令でファイルを書き換える道（sed -i・rm・--fix）も断る。試験の確かめは走らせられる
 *   - 整理担当（文書と記録）と持ち場が重ならない
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tempDir } from './tmp.ts';
import { editFileTool, writeFileTool } from '../src/agent/tools/fs.ts';
import { RoleRegistry, toolsFor } from '../src/roles/registry.ts';
import { BUILTIN_ROLES, janitor, librarian, worker } from '../src/roles/builtin.ts';
import { declarations, exportsOf, commandRewrites } from '../src/agent/cleanup.ts';
import type { Tool, ToolContext } from '../src/agent/tools/types.ts';
import type { Role } from '../src/roles/role.ts';

const fakeTool = (name: string, calls: string[] = []): Tool => ({
  schema: { name, description: '', parameters: {} },
  async run(args) { calls.push(String((args as { command?: unknown }).command ?? name)); return { content: 'ok' }; },
});

const ran: string[] = [];
const pool = {
  read: [fakeTool('read_file'), fakeTool('search_text')],
  write: [writeFileTool, editFileTool],
  execute: [fakeTool('run_command', ran)],
  network: [fakeTool('fetch_url')],
  mcp: [fakeTool('github__create_issue')],
};

const ctxAt = (root: string): ToolContext => ({ root, signal: new AbortController().signal, approve: () => Promise.resolve(true) });

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await tempDir('aas-janitor-');
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), body);
  }
  return root;
}

const tool = (role: Role, name: string): Tool => {
  const t = toolsFor(role, pool).find((x) => x.schema.name === name);
  assert.ok(t, `${role.id} に ${name} が渡っていない`);
  return t;
};

const A_TS = [
  'export function used(): number {',
  '  return 1;',
  '}',
  '',
  'export function unused(): number {',
  '  return 2;',
  '}',
  '',
].join('\n');
const B_TS = "import { used } from './a.ts';\n\nconsole.log(used());\n";

describe('清掃員の権限の形', () => {
  test('名簿に居て、利用者の語（清掃員）で呼ばれる', () => {
    const r = new RoleRegistry().get('janitor');
    assert.ok(r, '清掃員が名簿に居ない');
    assert.equal(r.name, '清掃員');
    assert.equal(r.codename, 'JANITOR');
    assert.ok(BUILTIN_ROLES.includes(janitor));
  });

  test('書けて走らせられるが、外へ出る道（network・mcp）は持たない', () => {
    assert.ok(janitor.access.includes('write'), '片付けられない');
    assert.ok(janitor.access.includes('execute'), '片付けの前後で試験を回せない');
    assert.ok(!janitor.access.includes('network'), '清掃員が外へ出られる');
    assert.ok(!janitor.access.includes('mcp'), '清掃員が外のツールを動かせる');
    const names = toolsFor(janitor, pool).map((t) => t.schema.name);
    assert.ok(!names.includes('fetch_url') && !names.includes('github__create_issue'), names.join(','));
  });

  test('名簿に入れても write を落とされない（外へ出る道を持たないので）', () => {
    const reg = new RoleRegistry();
    assert.deepEqual([...reg.get('janitor')!.access].sort(), ['execute', 'read', 'write']);
    assert.ok(!reg.droppedWrite.some((t) => t.startsWith('janitor')), reg.droppedWrite.join('\n'));
  });

  test('設定で network を足しても、書く手（write・execute）は落ちる', () => {
    const reg = new RoleRegistry([{ id: 'janitor', access: ['read', 'write', 'execute', 'network'] }]);
    assert.deepEqual(reg.get('janitor')!.access, ['read', 'network']);
  });

  test('何を片付けるかと、確かめ方が指示に落ちている', () => {
    for (const word of ['使われていない', '重複', '長すぎる', '古いコメント', 'lint']) {
      assert.ok(janitor.responsibility.includes(word), `担当に「${word}」が無い`);
    }
    assert.ok(janitor.instructions.some((i) => /試験を回/.test(i) && /前/.test(i)), '片付けの前に試験を回させていない');
    assert.ok(janitor.instructions.some((i) => /同じ試験を回し/.test(i)), '片付けの後に試験を回させていない');
    assert.ok(janitor.instructions.some((i) => /試験の無い所は片付けない/.test(i)));
    assert.ok(janitor.instructions.some((i) => /search_text/.test(i)), '検索で確かめさせていない');
  });

  test('整理担当と持ち場が重ならない（整理担当は文書と記録、清掃員はコード）', () => {
    assert.ok(librarian.instructions.some((i) => /清掃員/.test(i) && /触らない/.test(i)), '整理担当がコードの片付けに手を出す');
    assert.ok(janitor.instructions.some((i) => /整理担当/.test(i) && /触らない/.test(i)), '清掃員が文書の整理に手を出す');
  });
});

describe('清掃員は、使われている物を消さない', () => {
  test('**ほかのファイルで呼ばれている関数を消す edit は、書く前に断る**（ファイルは変わらない）', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: 'export function used(): number {\n  return 1;\n}\n\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /used/);
    assert.match(r.content, /src\/b\.ts:1/, '使っている所を言っていない');
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), A_TS, '断ったのに書いている');
  });

  test('どこからも呼ばれていない関数は消せる', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: '\nexport function unused(): number {\n  return 2;\n}\n', replace: '',
    }, ctxAt(root));
    assert.ok(!r.isError, r.content);
    const after = await readFile(join(root, 'src/a.ts'), 'utf8');
    assert.ok(!after.includes('unused'), after);
    assert.ok(after.includes('export function used'), after);
  });

  test('write_file で全文を書き直して消すのも同じく断る', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'write_file').run({ path: 'src/a.ts', content: 'export function unused(): number {\n  return 2;\n}\n' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.equal(await readFile(join(root, 'src/a.ts'), 'utf8'), A_TS);
  });

  test('名前を変えて、呼んでいる所を直さないのも断る', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: 'export function used()', replace: 'export function usedRenamed()' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
  });

  test('宣言を残して export だけを外すのも、使っている所があれば断る', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(janitor, 'edit_file').run({ path: 'src/a.ts', find: 'export function used()', replace: 'function used()' }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /export を外す/);
  });

  test('同じファイルでまだ使っている import は消させない。使っていない import は消せる', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS, 'src/c.ts': "import { unused } from './a.ts';\n\nexport const c = 1;\n" });
    const keep = await tool(janitor, 'edit_file').run({ path: 'src/b.ts', find: "import { used } from './a.ts';\n\n", replace: '' }, ctxAt(root));
    assert.equal(keep.isError, true, keep.content);
    // 書いた後の姿では、import の 2 行が消えて console.log(used()) が 1 行目になる
    assert.match(keep.content, /used: 書いた後の src\/b\.ts の 1 行目/);
    const drop = await tool(janitor, 'edit_file').run({ path: 'src/c.ts', find: "import { unused } from './a.ts';\n\n", replace: '' }, ctxAt(root));
    assert.ok(!drop.isError, drop.content);
  });

  test('文書に名前が残っているだけでも、使われているとして消させない（消すと文書が古くなる）', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'docs/API.md': '`unused()` は 2 を返す。\n' });
    const r = await tool(janitor, 'edit_file').run({
      path: 'src/a.ts', find: '\nexport function unused(): number {\n  return 2;\n}\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
    assert.match(r.content, /docs\/API\.md:1/);
  });

  test('Python の def も、ほかのファイルで使われていれば消させない', async () => {
    const root = await workspace({
      'pkg/util.py': 'def helper():\n    return 1\n\n\ndef spare():\n    return 2\n',
      'pkg/main.py': 'from pkg.util import helper\n\nprint(helper())\n',
    });
    const used = await tool(janitor, 'edit_file').run({ path: 'pkg/util.py', find: 'def helper():\n    return 1\n\n\n', replace: '' }, ctxAt(root));
    assert.equal(used.isError, true, used.content);
    const spare = await tool(janitor, 'edit_file').run({ path: 'pkg/util.py', find: '\n\ndef spare():\n    return 2\n', replace: '' }, ctxAt(root));
    assert.ok(!spare.isError, spare.content);
  });

  test('守りは清掃員のツールだけに付く（作業担当の書き込みは今までどおり）', async () => {
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(worker, 'edit_file').run({
      path: 'src/a.ts', find: 'export function used(): number {\n  return 1;\n}\n\n', replace: '',
    }, ctxAt(root));
    assert.ok(!r.isError, r.content);
  });

  test('清掃員を元にして設定で足した役職にも、守りが受け継がれる', async () => {
    const reg = new RoleRegistry([{ id: 'gentle-janitor', extends: 'janitor', name: '穏やかな清掃員' }]);
    const role = reg.get('gentle-janitor')!;
    assert.equal(role.removesOnlyUnused, true);
    const root = await workspace({ 'src/a.ts': A_TS, 'src/b.ts': B_TS });
    const r = await tool(role, 'edit_file').run({
      path: 'src/a.ts', find: 'export function used(): number {\n  return 1;\n}\n\n', replace: '',
    }, ctxAt(root));
    assert.equal(r.isError, true, r.content);
  });
});

describe('清掃員の命令', () => {
  test('ファイルを書き換える命令は断り、試験や lint の確かめは走らせる', async () => {
    const run = tool(janitor, 'run_command');
    ran.length = 0;
    const root = await workspace({ 'a.ts': '' });
    for (const command of [
      "sed -i 's/x/y/' src/a.ts", 'rm src/a.ts', 'node -e "require(\'fs\').writeFileSync(\'a.ts\', \'\')"',
      'npx eslint --fix .', 'git checkout -- src/a.ts', 'echo x > src/a.ts', 'python -c "open(\'a\',\'w\')"',
    ]) {
      const r = await run.run({ command }, ctxAt(root));
      assert.equal(r.isError, true, `${command} を通した`);
      assert.match(r.content, /edit_file/);
    }
    assert.deepEqual(ran, [], `断ったはずの命令が走った: ${ran.join(' / ')}`);
    for (const command of ['npm test', 'node --test test/a.test.ts', 'npx eslint .', 'git diff', 'npx tsc --noEmit']) {
      const r = await run.run({ command }, ctxAt(root));
      assert.ok(!r.isError, `${command} を断った: ${r.content}`);
    }
    assert.equal(ran.length, 5);
  });

  test('書き換えの形の見分け（直に）', () => {
    assert.ok(commandRewrites('prettier --write src'));
    assert.ok(commandRewrites('git stash'));
    assert.equal(commandRewrites('npm run lint'), undefined);
    assert.equal(commandRewrites('git log --oneline -5'), undefined);
  });
});

describe('宣言の拾い方', () => {
  test('関数・クラス・型・export した変数は広く、import と字下げのある変数は狭く拾う', () => {
    const d = declarations([
      "import a, { b as c, type D } from './x.ts';",
      'import {',
      '  e,',
      '  f as g,',
      "} from './y.ts';",
      "import * as ns from './z.ts';",
      "export { h, i as j } from './w.ts';",
      'export async function run(): Promise<void> {',
      '  const local = 1;',
      '}',
      'export class Box {',
      '  open(n: number): void {',
      "    describe('x', () => {",
      '  }',
      '}',
      'export type T = string;',
      'interface U { x: number }',
      'const top = 2;',
    ].join('\n'), 'm.ts');
    for (const n of ['a', 'c', 'D', 'e', 'g', 'ns', 'local']) assert.equal(d.get(n), 'local', n);
    for (const n of ['h', 'j', 'run', 'Box', 'open', 'T', 'U', 'top']) assert.equal(d.get(n), 'wide', n);
    assert.equal(d.has('describe'), false, '呼び出しを宣言として拾った');
    assert.equal(d.has('if'), false);
  });

  test('外へ出している名前', () => {
    const e = exportsOf("export function a() {}\nfunction b() {}\nexport { b as c };\nexport const d = 1;\n", 'm.ts');
    assert.deepEqual([...e].sort(), ['a', 'c', 'd']);
    assert.equal(exportsOf('def a():\n  pass\n', 'm.py').size, 0);
  });
});
