/**
 * 配るツールを、相手ごとの既定の組に絞る。
 *
 * GitHub の相手は、ツールを数十件持っている（2027-01-02 に本物で数えた。公式のサーバー v2.4.2 は 48 件で、名前・説明・
 * 引数の形を JSON にして 52,745 字）。全部を配ると、手元の小さいモデルは、最初の 1 字を返すまでに何分もかかる。
 * ここで見るのは、絞る仕組みが、名前の合う物だけを配り、外した物を数え、絞った結果が空になる相手では全部を配ること。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { McpClient } from '../src/mcp/client.ts';
import { describeServers, deliverableCount } from '../src/mcp/tools.ts';
import { GITHUB_TOOLS, defaultToolsFor, pickTools } from '../src/mcp/tool-sets.ts';

/** 公式のサーバー（github/github-mcp-server v2.4.2）が、既定で出したツールの名前（2027-01-02 に起こして読んだ。v1.14.0 は、このうち get_file_blame と update_issue_status の無い 46 件）。 */
const OFFICIAL = ('add_comment_to_pending_review,add_issue_comment,add_reply_to_pull_request_comment,assign_copilot_to_issue,create_branch,'
  + 'create_or_update_file,create_pull_request,create_repository,delete_file,fork_repository,get_commit,get_file_blame,get_file_contents,get_label,'
  + 'get_latest_release,get_me,get_release_by_tag,get_tag,get_team_members,get_teams,issue_read,issue_write,list_branches,list_commits,'
  + 'list_issue_fields,list_issue_types,list_issues,list_pull_requests,list_releases,list_repository_collaborators,list_tags,'
  + 'merge_pull_request,pull_request_read,pull_request_review_write,push_files,request_copilot_review,search_code,search_commits,'
  + 'search_issues,search_pull_requests,search_repositories,search_users,sub_issue_write,ui_get,update_issue_comment,update_issue_status,'
  + 'update_pull_request,'
  + 'update_pull_request_branch').split(',');

/** 同梱しているサーバー（@modelcontextprotocol/server-github 2025.4.8）のツールの名前（同じ日に起こして読んだ）。 */
const BUNDLED = ('create_or_update_file,search_repositories,create_repository,get_file_contents,push_files,create_issue,create_pull_request,'
  + 'fork_repository,create_branch,list_commits,list_issues,update_issue,add_issue_comment,search_code,search_issues,search_users,get_issue,'
  + 'get_pull_request,list_pull_requests,create_pull_request_review,merge_pull_request,get_pull_request_files,get_pull_request_status,'
  + 'update_pull_request_branch,get_pull_request_comments,get_pull_request_reviews').split(',');

/** ツールの一覧だけを返す、遠くの相手の見立て。 */
async function serve(names: readonly string[]) {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(204); res.end(); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: number; method?: string };
      if (body.id === undefined) { res.writeHead(202); res.end(); return; }
      const result = body.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'つくりもの', version: '1' } }
        : { tools: names.map((name) => ({ name, description: `${name} の説明`, inputSchema: { type: 'object' } })) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function offered(name: string, names: readonly string[], tools?: string[]) {
  const s = await serve(names);
  const c = new McpClient(name, { url: s.url, ...(tools ? { tools } : {}) });
  try {
    assert.equal(await c.start(), true, c.failure);
    return { tools: c.tools.map((t) => t.name), withheld: [...c.withheld], said: describeServers([c]), count: deliverableCount(c) };
  } finally { c.stop(); await s.close(); }
}

describe('配るツールの組', () => {
  test('名前の合う物だけを残し、外した物の名前を返す', () => {
    const got = pickTools([{ name: 'a' }, { name: 'b' }, { name: 'c' }], ['c', 'a', '相手に無い名前']);
    assert.deepEqual(got.offered.map((t) => t.name), ['a', 'c']);
    assert.deepEqual(got.withheld, ['b']);
  });

  test('組が無い・`*` を含む・配列でないなら、全部を配る（対）', () => {
    const all = [{ name: 'a' }, { name: 'b' }];
    assert.equal(pickTools(all, undefined).offered.length, 2);
    assert.equal(pickTools(all, ['*']).offered.length, 2);
    assert.equal(pickTools(all, ['a', '*']).withheld.length, 0);
    assert.equal(pickTools(all, 'a' as unknown as string[]).offered.length, 2, '配列でない値で、全部を落としている');
  });

  test('**GitHub の既定の組は、開発に使う物を含み、取り返しのつかない物を含まない**', () => {
    for (const name of ['github', 'github-local']) assert.equal(defaultToolsFor(name), GITHUB_TOOLS, `${name} に既定の組が無い`);
    assert.equal(defaultToolsFor('notion'), undefined, 'GitHub でない相手まで絞っている');
    // 入れた形の確かめ（scripts/check-github.mjs）が使う 4 つは、外さない
    for (const need of ['search_repositories', 'get_issue', 'list_pull_requests', 'create_pull_request']) {
      assert.ok(GITHUB_TOOLS.includes(need), `確かめが使うツールを外している: ${need}`);
    }
    for (const need of ['issue_read', 'list_issues', 'pull_request_read', 'get_file_contents', 'create_branch', 'add_issue_comment']) {
      assert.ok(GITHUB_TOOLS.includes(need), `開発に使うツールを外している: ${need}`);
    }
    for (const never of ['merge_pull_request', 'delete_file', 'create_repository', 'fork_repository', 'update_pull_request_branch']) {
      assert.ok(!GITHUB_TOOLS.includes(never), `既定で配らないはずのツールが入っている: ${never}`);
    }
  });
});

describe('GitHub の相手は、既定の組だけを配る', () => {
  test('**公式のサーバーの 48 件は、13 件になる**', async () => {
    const got = await offered('github', OFFICIAL);
    assert.equal(OFFICIAL.length, 48);
    assert.deepEqual(got.tools.slice().sort(), ['add_issue_comment', 'create_branch', 'create_pull_request', 'get_file_contents', 'get_me',
      'issue_read', 'issue_write', 'list_branches', 'list_issues', 'list_pull_requests', 'pull_request_read', 'push_files', 'search_repositories']);
    assert.equal(got.withheld.length, 35);
    assert.equal(got.count, 13, '数える口が、外した分を数えている');
  });

  test('同梱のサーバーの 26 件は、13 件になる', async () => {
    const got = await offered('github-local', BUNDLED);
    assert.equal(BUNDLED.length, 26);
    assert.deepEqual(got.tools.slice().sort(), ['add_issue_comment', 'create_branch', 'create_issue', 'create_pull_request', 'get_file_contents',
      'get_issue', 'get_pull_request', 'get_pull_request_files', 'get_pull_request_status', 'list_issues', 'list_pull_requests', 'push_files',
      'search_repositories']);
    assert.equal(got.withheld.length, 13);
  });

  test('外した数と、全部を配る書き方を、繋がり具合に出す', async () => {
    const got = await offered('github', OFFICIAL);
    assert.match(got.said, /ツール 13 件/, got.said);
    assert.match(got.said, /ほか 35 件/, got.said);
    assert.match(got.said, /mcp\.servers\.github\.tools/, got.said);
  });

  test('設定に `["*"]` と書けば、全部を配る', async () => {
    const got = await offered('github', OFFICIAL, ['*']);
    assert.equal(got.tools.length, 48);
    assert.equal(got.withheld.length, 0);
    assert.doesNotMatch(got.said, /ほか/, got.said);
  });

  test('設定に名前を書けば、その名前だけを配る（既定の組に無い物も）', async () => {
    const got = await offered('github', OFFICIAL, ['merge_pull_request', 'issue_read']);
    assert.deepEqual(got.tools.slice().sort(), ['issue_read', 'merge_pull_request']);
  });

  test('GitHub でない相手は、絞らない（対）', async () => {
    const got = await offered('notion', OFFICIAL);
    assert.equal(got.tools.length, 48);
    assert.equal(got.withheld.length, 0);
  });

  test('**既定の組が 1 件も当たらない相手では、全部を配る**（名前を変えた新しい版で「繋がったのに使えない」にしない）', async () => {
    const got = await offered('github', ['issues_v2', 'pulls_v2']);
    assert.deepEqual(got.tools, ['issues_v2', 'pulls_v2']);
    assert.equal(got.withheld.length, 0);
  });

  test('設定に書いた名前が 1 件も当たらなければ、配らず、そう言う', async () => {
    const got = await offered('github', OFFICIAL, ['相手に無い名前']);
    assert.equal(got.tools.length, 0);
    assert.match(got.said, /ツール 0 件/, got.said);
    assert.match(got.said, /tools に書いた名前が、相手にありません/, got.said);
  });
});
