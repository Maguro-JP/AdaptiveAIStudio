/**
 * 本物の GitHub に向ける確かめの台本（scripts/check-github-real.mjs）が、どの呼び出しを許可するか。
 *
 * 本物の GitHub を読む確かめの台本に、検索のツール（search_repositories）を入れて、決めたリポジトリでない
 * リポジトリの名前が、出力に出た（2027-01-02）。読むだけのツールでも、検索は、決めた範囲の外の物まで返す。
 * 台本の側で、ツールの名前と owner・repo を見て、外れた呼び出しを拒否する。ここは、その決まりを見る。
 *
 * 許可の文は、本体が出すのと同じ形（`<相手> / <ツール>  <引数>`。src/mcp/tools.ts の shownArgs）で作る。
 * 本体の文の形が変わったら、台本の読み方も一緒に落ちる。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decide, parseRepo, READ_ONLY } from '../scripts/check-github-real.mjs';
import { shownArgs } from '../src/mcp/tools.ts';

const SCOPE = { owner: 'octo-check', repo: 'hello-world-demo' };

/** 本体が許可を求めるときの項目と同じ形。 */
const asked = (server: string, tool: string, args: unknown): { kind: string; command: string } =>
  ({ kind: 'command', command: `${server} / ${tool}  ${shownArgs(args)}` });

const verdict = (server: string, tool: string, args: unknown): { ok: boolean; why: string } => decide(asked(server, tool, args), SCOPE);

describe('本物の GitHub に向ける確かめは、読むだけのツールを、決めたリポジトリに向けた呼び出しだけ許可する', () => {
  test('**読むだけのツールを、決めたリポジトリに向けた呼び出しは、許可する**（同梱のサーバーと、公式のサーバーの名前）', () => {
    assert.deepEqual(verdict('github-local', 'get_issue', { owner: 'octo-check', repo: 'hello-world-demo', issue_number: 12 }), { ok: true, why: 'get_issue' });
    assert.equal(verdict('github', 'issue_read', { issue_number: 12, method: 'get', owner: 'octo-check', page: 1, perPage: 1, repo: 'hello-world-demo' }).ok, true);
    // 本物の回の引数。長い一覧（fields）が先に書かれていても、本体の文は短い値を先に並べるので、owner と repo が読める
    const fields = ['number', 'title', 'state', 'head', 'base', 'created_at', 'updated_at', 'user', 'labels', 'draft', 'merged_at', 'html_url'];
    assert.equal(verdict('github', 'list_pull_requests', { fields, direction: 'asc', owner: 'octo-check', page: 1, perPage: 100, repo: 'hello-world-demo', sort: 'created', state: 'open' }).ok, true);
  });

  test('**owner と repo の大文字・小文字の違いは、同じリポジトリとして読む**（GitHub は区別しない）', () => {
    assert.equal(verdict('github-local', 'get_file_contents', { owner: 'Octo-Check', repo: 'Hello-World-Demo', path: 'package.json' }).ok, true);
    assert.equal(decide(asked('github', 'issue_read', { owner: 'octo-check', repo: 'hello-world-demo', issue_number: 1 }), { owner: 'Octo-Check', repo: 'Hello-World-Demo' }).ok, true);
  });

  test('**検索のツールは、決めたリポジトリの名前を引数に書いていても、拒否する**（決めた範囲の外の物まで返すため）', () => {
    for (const [tool, args] of [
      ['search_repositories', { query: 'user:octo-check' }],
      ['search_repositories', { query: 'hello-world-demo', owner: 'octo-check', repo: 'hello-world-demo' }],
      ['search_code', { q: 'repo:octo-check/hello-world-demo version', owner: 'octo-check', repo: 'hello-world-demo' }],
      ['search_issues', { q: 'is:open', owner: 'octo-check', repo: 'hello-world-demo' }],
      ['search_users', { q: 'octo-check' }],
    ] as const) {
      const got = verdict('github', tool, args);
      assert.equal(got.ok, false, `${tool} を許可した`);
      assert.match(got.why, /読むだけのツールでない/);
    }
  });

  test('**書くツールは、決めたリポジトリに向けていても、拒否する**（本物への書き込みは、確かめでも行わない）', () => {
    const where = { owner: 'octo-check', repo: 'hello-world-demo' };
    for (const tool of ['create_issue', 'update_issue', 'add_issue_comment', 'create_pull_request', 'merge_pull_request', 'create_branch',
      'create_or_update_file', 'push_files', 'create_repository', 'fork_repository', 'issue_write', 'update_pull_request']) {
      for (const server of ['github', 'github-local']) {
        assert.equal(verdict(server, tool, { ...where, title: '題' }).ok, false, `${server} の ${tool} を許可した`);
      }
    }
  });

  test('**ほかのリポジトリに向けた呼び出しは、拒否する**（名前の頭が同じだけのリポジトリも）', () => {
    for (const args of [
      { owner: 'someone-else', repo: 'hello-world-demo', issue_number: 1 },
      { owner: 'octo-check', repo: 'other-repo', issue_number: 1 },
      { owner: 'octo-check', repo: 'hello-world-demo-private', issue_number: 1 },
      { owner: 'octo-check-team', repo: 'hello-world-demo', issue_number: 1 },
      { owner: 'octo-check', repo: 'hello-world', issue_number: 1 },
    ]) {
      const got = verdict('github-local', 'get_issue', args);
      assert.equal(got.ok, false, `${args.owner}/${args.repo} を許可した`);
      assert.match(got.why, /決めたリポジトリへの呼び出しと読めない/);
    }
  });

  test('**owner か repo が読めない呼び出しは、拒否する**（無い・切れている）', () => {
    assert.equal(verdict('github-local', 'list_issues', { owner: 'octo-check' }).ok, false);
    assert.equal(verdict('github-local', 'list_issues', { repo: 'hello-world-demo' }).ok, false);
    assert.equal(verdict('github-local', 'list_issues', {}).ok, false);
    // 短い値がたくさん先に書かれて、文が切れた呼び出し。repo まで出ていない
    const filler = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`note${i}`, 'x'.repeat(24)]));
    const cut = asked('github-local', 'list_issues', { ...filler, owner: 'octo-check', repo: 'hello-world-demo' });
    assert.ok(!cut.command.includes('"repo"'), `見本が切れていない: ${cut.command}`);
    assert.equal(decide(cut, SCOPE).ok, false);
  });

  test('**引数の中に、決めたリポジトリが書いてあっても、向き先が別なら拒否する**', () => {
    // 文字列の値の中に書かれた owner と repo（引用符に逆斜線が付く）は、向き先として数えない
    const inText = verdict('github-local', 'get_file_contents', { owner: 'someone-else', repo: 'x', path: '{"owner":"octo-check","repo":"hello-world-demo"}' });
    assert.equal(inText.ok, false);
    // 向き先が 2 つ出ている呼び出しは、全部が決めたリポジトリのときだけ許可する
    const twice = verdict('github', 'pull_request_read', { owner: 'octo-check', repo: 'hello-world-demo', from: { owner: 'someone-else', repo: 'x' } });
    assert.equal(twice.ok, false);
  });

  test('**GitHub のツールでない許可は、拒否する**（文の途中に GitHub のツールの形が在っても）', () => {
    const inScope = '{"owner":"octo-check","repo":"hello-world-demo"}';
    for (const request of [
      { kind: 'command', command: 'npm test' },
      { kind: 'command', command: `fetch / fetch_url  {"url":"https://api.github.com/repos/octo-check/hello-world-demo"}` },
      { kind: 'command', command: `echo github / get_issue  ${inScope}` },
      { kind: 'command', command: `files / get_issue  ${inScope}` },
      { kind: 'write', path: 'a.txt' },
      { kind: 'command', command: 42 },
      undefined,
    ]) {
      const got = decide(request, SCOPE);
      assert.equal(got.ok, false, `許可した: ${JSON.stringify(request)}`);
      assert.match(got.why, /GitHub のツールでない/);
    }
  });

  test('**読むだけの組に、検索と書くツールを入れない**', () => {
    assert.ok(READ_ONLY.size > 0);
    for (const name of READ_ONLY) {
      assert.ok(/^(get_|list_)/.test(name) || name === 'issue_read' || name === 'pull_request_read', `読むだけと言えない名前: ${name}`);
      assert.ok(!name.startsWith('search_'), `検索のツールが入っている: ${name}`);
    }
  });
});

describe('確かめの相手（--repo）は、owner/name の形だけを受ける', () => {
  test('**owner/name を読む**', () => {
    assert.deepEqual(parseRepo('octo-check/hello-world-demo'), { owner: 'octo-check', repo: 'hello-world-demo' });
    assert.deepEqual(parseRepo('Octo/hello.world_demo'), { owner: 'Octo', repo: 'hello.world_demo' });
  });

  test('**形が違えば、受けない**', () => {
    for (const bad of ['octo-check', 'a/b/c', '', '/hello', 'octo-check/', 'octo check/hello', 'octo-check/hello world', '-octo/hello', undefined, 12]) {
      assert.equal(parseRepo(bad), undefined, `受けた: ${String(bad)}`);
    }
  });
});
