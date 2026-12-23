/**
 * GitHub 連携の確かめ（scripts/check-github.mjs）は足すだけ（CLAUDE.md「ユーザーの決めたこと」）。
 * 一度載せた id（checks/github.ids）が消えた・飛ばす口が出来た、を止める。
 * 本物の GitHub とトークンに頼らないこと（相手は手元の偽物だけ）も、ここで止める。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const src = readFileSync(join(root, 'scripts', 'check-github.mjs'), 'utf8');
const fake = readFileSync(join(root, 'scripts', 'fake-github.mjs'), 'utf8');
const ids = readFileSync(join(root, 'checks', 'github.ids'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const now = [...src.matchAll(/^\s+id: '([^']+)'/gm)].map((m) => m[1]!);

/**
 * ci.yml は bundle に入らない（作業場にしか無い）。在るかで決めず、bundle であること（一つ上に `.portable`）か、
 * git の clone でないことで決める（在るかで決めると、消したとき黙って飛ぶ）。
 */
const inBundle = existsSync(join(root, '..', '.portable')) || !existsSync(join(root, '.git'));
const sourceOnly = inBundle ? { skip: 'ci.yml は作業場にしか無いので、bundle では確かめられません' } : {};

test('一度載せた id は、全部いまの確かめにある', () => {
  assert.deepEqual(ids.filter((id) => !now.includes(id)), []);
});
test('確かめの id は全部 checks/github.ids に記録してある', () => {
  assert.deepEqual(now.filter((id) => !ids.includes(id)), []);
});
test('確かめは 12 件以上あり、id は重なっていない', () => {
  assert.ok(now.length >= 12, String(now.length));
  assert.equal(new Set(now).size, now.length);
});
test('絞る・飛ばす口が無い', () => {
  for (const flag of ['--only', '--skip', '--exclude', 'skip:', 'todo:']) assert.equal(src.includes(flag), false, flag);
});
test('本物の GitHub とトークンに頼らない（相手は手元の偽物。外のトークンは本体に渡さない）', () => {
  // 偽の GitHub と偽のモデルは 127.0.0.1 にだけ立てる
  assert.match(fake, /server\.listen\(0, '127\.0\.0\.1'/);
  assert.match(src, /fakeModel\.listen\(0, '127\.0\.0\.1'/);
  // 本体には、替えた繋ぎ先を渡し、外の環境のトークンは渡さない
  assert.match(src, /AAS_GITHUB_MCP_URL: github\.url/);
  assert.match(src, /delete env\.GITHUB_TOKEN;/);
  // 本物の繋ぎ先を、確かめの中で叩かない
  for (const host of ['api.github.com', 'api.githubcopilot.com']) {
    const used = src.split('\n').filter((l) => l.includes(host) && !/^\s*(\*|\/\/|\/\*)/.test(l));
    assert.deepEqual(used, [], `${host} を確かめの中で使っている`);
  }
  // 保存先の .env に本物のトークンが在ったら、上書きせずに止まる。終わったら戻す
  assert.match(src, /GITHUB_TOKEN が入っています。この確かめは上書きするので、始めません/);
  assert.match(src, /if \(envBefore\) writeFileSync\(envPath, envBefore\); else rmSync\(envPath, \{ force: true \}\);/);
});
test('CI の github が check-github を回す（入力 github のときだけ動くジョブ）', sourceOnly, () => {
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ci, /scripts\/check-github\.mjs/);
  assert.match(ci, /^ {6}github:\n/m, '入力 github が無い');
  assert.match(ci, /^ {2}github:\n(?: {4}.*\n)*? {4}if: inputs\.github\n/m, 'ジョブ github が、入力 github で動く形になっていない');
  // 入れた形（setup.exe）で回す。その setup.exe には、release と同じく GitHub に繋ぐツールを入れる
  assert.match(ci, /^ {2}github:\n(?: {4}.*\n)*? {4}needs: user-setup\n/m, 'ジョブ github が、組んだ setup.exe を待っていない');
  assert.match(ci, /inputs\.large \|\| inputs\.github\)/, 'setup.exe を組むジョブが、入力 github で動かない');
  const setup = ci.slice(ci.indexOf('\n  user-setup:'), ci.indexOf('\n  user:\n'));
  assert.match(setup, /@modelcontextprotocol\/server-github/, 'CI で組む setup.exe に、GitHub に繋ぐツールを入れていない');
});
test('ジョブの env で runner の文脈を使っていない（ワークフロー全体が読めなくなる）', sourceOnly, () => {
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = ci.slice(ci.indexOf('\n  github:\n    name:'), ci.indexOf('\n  # スマホから使う'));
  assert.ok(job.includes('check-github.mjs'), 'ジョブ github を切り出せていない');
  // ジョブ直下の env（4 字下げ）に runner. を書かない。ステップの中（$env:RUNNER_TEMP）で受ける
  const jobEnv = /^ {4}env:\n((?: {6}.*\n)+)/m.exec(job)?.[1] ?? '';
  assert.equal(jobEnv.includes('runner.'), false, jobEnv);
});
test('ほかの入力で回すとき・ほかの入力が無いときの切り分けに、github が入っている', sourceOnly, () => {
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  const guards = ci.split('\n').filter((l) => l.includes('!inputs.large'));
  assert.ok(guards.length >= 3, String(guards.length));
  assert.deepEqual(guards.filter((l) => !l.includes('!inputs.github')), []);
  assert.match(ci, /inputs\.github && 'github'/, '同時に回す組（concurrency）に github が無い');
});
