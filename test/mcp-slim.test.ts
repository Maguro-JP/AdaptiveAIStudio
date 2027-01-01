/**
 * 外のツールが返した JSON から、モデルが使えない部分を落とす。
 *
 * 2027-01-02 に、同梱の GitHub のサーバーで本物の issue を読むと、3 件の一覧で 20,623 字、1 件で 6,473 字が返った。
 * 大半は、字下げと、GitHub の API のほかの口の住所（`comments_url` など）だった。ここで見るのは、落とす物と残す物の線引き。
 * 落とすのは、読み手にとっての意味が変わらない物だけ。空の値（担当が居ない・閉じていない）と、ほかの相手の住所は残す。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { slimJson, SLIM_FROM } from '../src/mcp/slim.ts';
import { wrapTool } from '../src/mcp/tools.ts';
import { Inspector } from '../src/harness/inspector.ts';
import type { McpClient } from '../src/mcp/client.ts';
import type { ToolContext } from '../src/agent/tools/types.ts';

/** REST の issue の形（名前は作り物）。 */
function issue(number: number) {
  const api = 'https://api.github.com/repos/octo-check/hello';
  const user = {
    login: 'octo-check', id: 1, node_id: 'U_x', avatar_url: 'https://avatars.example/u/1', gravatar_id: '',
    url: 'https://api.github.com/users/octo-check', html_url: 'https://github.com/octo-check',
    followers_url: 'https://api.github.com/users/octo-check/followers', following_url: 'https://api.github.com/users/octo-check/following{/other_user}',
    gists_url: 'https://api.github.com/users/octo-check/gists{/gist_id}', starred_url: 'https://api.github.com/users/octo-check/starred{/owner}{/repo}',
    subscriptions_url: 'https://api.github.com/users/octo-check/subscriptions', organizations_url: 'https://api.github.com/users/octo-check/orgs',
    repos_url: 'https://api.github.com/users/octo-check/repos', events_url: 'https://api.github.com/users/octo-check/events{/privacy}',
    received_events_url: 'https://api.github.com/users/octo-check/received_events', type: 'User', site_admin: false,
  };
  return {
    url: `${api}/issues/${number}`, repository_url: api, labels_url: `${api}/issues/${number}/labels{/name}`,
    comments_url: `${api}/issues/${number}/comments`, events_url: `${api}/issues/${number}/events`,
    html_url: `https://github.com/octo-check/hello/issues/${number}`, id: 1000 + number, node_id: 'I_x', number,
    title: `挨拶が出ない（${number}）`, user, labels: [], state: 'open', locked: false, assignee: null, assignees: [], milestone: null,
    comments: 0, created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z', closed_at: null, author_association: 'OWNER',
    active_lock_reason: null, body: '起動しても、挨拶が出ません。\n\n- 手順: hello を起動する\n- 期待: 「こんにちは」と出る',
    reactions: { url: `${api}/issues/${number}/reactions`, total_count: 0 }, timeline_url: `${api}/issues/${number}/timeline`,
    performed_via_github_app: null, state_reason: null,
  };
}
const pretty = (v: unknown): string => JSON.stringify(v, null, 2);

describe('JSON の返りを詰める', () => {
  test('**API の口の住所と字下げを落とし、中身は残す**', () => {
    const raw = pretty([issue(7), issue(8), issue(9)]);
    const slim = slimJson(raw);
    const back = JSON.parse(slim) as Array<Record<string, unknown>>;
    assert.equal(back.length, 3, '配列の数が変わった');
    assert.deepEqual(back.map((i) => i.number), [7, 8, 9]);
    assert.equal(back[0]!.title, '挨拶が出ない（7）');
    assert.equal(back[0]!.state, 'open');
    assert.equal(back[0]!.body, issue(7).body, '本文が変わった');
    assert.equal((back[0]!.user as { login: string }).login, 'octo-check');
    assert.equal(back[0]!.html_url, 'https://github.com/octo-check/hello/issues/7', '人が開く頁の住所を落としている');
    assert.equal(back[0]!.locked, false, 'false の値を落としている');
    assert.equal(back[0]!.comments, 0, '0 の値を落としている');
    for (const gone of ['comments_url', 'events_url', 'labels_url', 'timeline_url', 'repository_url', 'followers_url', 'repos_url']) {
      assert.ok(!slim.includes(`"${gone}"`), `API の口の住所が残っている: ${gone}`);
    }
    assert.ok(!slim.includes('api.github.com'), 'API の口の住所（url の名前のもの）が残っている');
    // 空の値は中身（担当が居ない・閉じていない・ラベルが無い）。落とすと、モデルは「分からない」としか言えない
    assert.equal(back[0]!.assignee, null);
    assert.equal(back[0]!.closed_at, null);
    assert.deepEqual(back[0]!.labels, []);
    // 画像の住所は、API の口ではない。残す
    assert.equal((back[0]!.user as { avatar_url: string }).avatar_url, 'https://avatars.example/u/1');
    assert.ok(!slim.includes('\n  '), '字下げが残っている');
    assert.ok(slim.length < raw.length / 2, `詰めたあとが、元の半分より長い（元 ${raw.length} 字、あと ${slim.length} 字）`);
  });

  test('短い返り・JSON でない返り・JSON の後ろに字が続く返りは、そのまま返す（対）', () => {
    const short = pretty({ comments_url: 'https://api.github.com/x', a: null });
    assert.ok(short.length < SLIM_FROM);
    assert.equal(slimJson(short), short);
    const prose = `issue は 3 件です。${'あ'.repeat(SLIM_FROM)}`;
    assert.equal(slimJson(prose), prose);
    const trailing = `${pretty([issue(1), issue(2)])}\n以上です`;
    assert.equal(slimJson(trailing), trailing);
    const braces = `{これは JSON ではない${'あ'.repeat(SLIM_FROM)}}`;
    assert.equal(slimJson(braces), braces);
  });

  test('**ほかの相手の住所は落とさない**（`image_url` や `download_url` は、それが答えそのもののことがある）', () => {
    const value = {
      pad: 'あ'.repeat(SLIM_FROM), image_url: 'https://files.example/made.png', download_url: 'https://raw.githubusercontent.com/o/r/main/a.txt',
      url: 'https://example.com/page', next_url: { href: 'https://api.github.com/x' }, list: [null, 1, { git_url: 'https://api.github.com/repos/o/r/git/blobs/1', keep: 1 }],
    };
    const back = JSON.parse(slimJson(pretty(value))) as Record<string, unknown>;
    assert.equal(back.image_url, value.image_url);
    assert.equal(back.download_url, value.download_url);
    assert.equal(back.url, value.url);
    assert.deepEqual(back.next_url, value.next_url, '値が文字列でないものまで落としている');
    assert.deepEqual(back.list, [null, 1, { keep: 1 }]);
  });

  test('深すぎる入れ子でも落ちない（そのまま返す）', () => {
    const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;
    assert.equal(slimJson(deep), deep);
  });
});

describe('詰めた物を、判じ手にもモデルにも渡す', () => {
  test('**判じ手が見る文と、モデルに渡る文が同じ**（詰める前の文を判じて、詰めた文を渡さない）', async () => {
    const raw = pretty([issue(7), issue(8)]);
    const client = {
      name: 'github-local', running: true, tools: [], failure: undefined,
      async call() { return { text: raw, isError: false }; },
    } as unknown as McpClient;
    const judged: string[] = [];
    const inspector = new Inspector({ judge: async (req) => { judged.push(req.user); return 'PASS'; } });
    const tool = wrapTool(client, { name: 'list_issues' }, { inspector });
    const ctx = { root: '.', signal: new AbortController().signal, approve: async () => true } as unknown as ToolContext;
    const got = await tool.run({}, ctx);
    assert.equal(got.isError ?? false, false, got.content);
    assert.ok(got.content.includes('挨拶が出ない（7）') && got.content.includes('挨拶が出ない（8）'), got.content.slice(0, 200));
    assert.ok(!got.content.includes('comments_url'), 'モデルに渡る文に、ほかの口の住所が残っている');
    assert.equal(judged.length, 1);
    assert.ok(!judged[0]!.includes('comments_url'), '判じ手は、詰める前の文を見ている');
    assert.ok(got.content.includes(slimJson(raw)), 'モデルに渡る文が、判じ手が見た文と違う');
    assert.ok(judged[0]!.includes(slimJson(raw)));
  });
});

describe('返りの長さを、文脈の大きさに合わせる', () => {
  const long = 'あ'.repeat(40_000);
  const clientOf = (text: string): McpClient => ({
    name: 'github-local', running: true, tools: [], failure: undefined,
    async call() { return { text, isError: false }; },
  } as unknown as McpClient);
  const ctxOf = (extra: Partial<ToolContext>): ToolContext =>
    ({ root: '.', signal: new AbortController().signal, approve: async () => true, ...extra } as unknown as ToolContext);

  test('**文脈の大きさが渡っていれば、返りは、その取り分に入る長さまで**（組み込みのツールと同じ決め方）', async () => {
    const judged: string[] = [];
    const inspector = new Inspector({ judge: async (req) => { judged.push(req.user); return 'PASS'; } });
    const tool = wrapTool(clientOf(long), { name: 'list_issues' }, { inspector });
    // 履歴の取り分 4,000 トークンの半分（2,000）が、結果 1 つの上限。「あ」は 1 字 1 トークンと見積もる
    const got = await tool.run({}, ctxOf({ contextTokens: 8192, historyTokens: 4000 }));
    const body = got.content.match(/あ+/)?.[0] ?? '';
    assert.ok(body.length > 1000 && body.length <= 2000, `渡した長さ: ${body.length} 字`);
    assert.match(got.content, /以降 \d+ 字は長いので省きました/);
    assert.match(got.content, /絞る引数/, '絞って呼び直せることを、言っていない');
    // 判じ手が見るのも、渡す分だけ（渡さない分まで読ませない）
    assert.equal(judged.length, 1);
    assert.ok((judged[0]!.match(/あ+/)?.[0] ?? '').length <= 2000, '判じ手に、渡さない分まで見せている');
  });

  test('文脈の大きさが渡っていなければ、今までどおりの上限（対）', async () => {
    const tool = wrapTool(clientOf(long), { name: 'list_issues' });
    const got = await tool.run({}, ctxOf({}));
    assert.equal((got.content.match(/あ+/)?.[0] ?? '').length, 40_000);
  });

  test('取り分に入る返りは、切らない（対）', async () => {
    const tool = wrapTool(clientOf('あ'.repeat(1500)), { name: 'get_issue' });
    const got = await tool.run({}, ctxOf({ contextTokens: 8192, historyTokens: 4000 }));
    assert.equal((got.content.match(/あ+/)?.[0] ?? '').length, 1500);
    assert.ok(!got.content.includes('省きました'));
  });
});
