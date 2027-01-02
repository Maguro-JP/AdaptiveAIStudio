/**
 * 外のツールの、付けなくてよい引数の扱い（見せる形と、渡す形）。
 *
 * 手元のモデルは、ツールの引数を文法で縛って書く。その文法は、引数の名前を全部必須として扱う（node-llama-cpp 3.22 の型の注釈:
 * 「`required` is always set to all keys in `properties`」）。モデルは、付けなくてよい引数にも値を書くしかない。
 *
 * 本物の GitHub と Qwen3.5-4B で通した回（2027-01-02。帳簿の B-128）:
 *   ・「open の issue を 3 件挙げて」に、list_issues を `since: ""`・`labels: []` つきで呼び、GitHub に
 *     「Invalid datetime for since」と断られ、同じ呼び出しを 3 回繰り返して、答えを出さずに止まった
 *   ・「open の PR を全部挙げて」に、list_pull_requests を `head: "all"`・`base: "all"` つきで呼び、その名前のブランチの PR を
 *     探して 0 件が返り、「open の PR はありません」と答えた（本物は 3 件）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { wrapTool, shownArgs, SHOWN_ARGS_CHARS } from '../src/mcp/tools.ts';
import { dropEmptyOptional, dropNullOptional, nullableOptional } from '../src/mcp/optional-args.ts';
import type { McpClient } from '../src/mcp/client.ts';
import type { ToolContext, ApprovalRequest } from '../src/agent/tools/types.ts';

/** 同梱の GitHub のサーバーの list_issues の引数の形（2027-01-02 に、出している形を写した。必須は owner と repo だけ）。 */
const LIST_ISSUES = {
  type: 'object',
  properties: {
    owner: { type: 'string' }, repo: { type: 'string' }, direction: { type: 'string', enum: ['asc', 'desc'] },
    labels: { type: 'array', items: { type: 'string' } }, page: { type: 'number' }, per_page: { type: 'number' },
    since: { type: 'string' }, sort: { type: 'string', enum: ['created', 'updated', 'comments'] },
    state: { type: 'string', enum: ['open', 'closed', 'all'] },
  },
  required: ['owner', 'repo'],
};
/** 本物の回で、モデルが書いた引数。 */
const WRITTEN = { owner: 'o', repo: 'r', direction: 'desc', labels: [], page: 1, per_page: 3, since: '', sort: 'created', state: 'open' };

describe('手元のモデルが書いた引数から、付けなくてよい引数の null を落とす', () => {
  const schema = { type: 'object', required: ['path', 'note'], properties: { path: { type: 'string' }, note: { type: ['string', 'null'] }, replace: { type: 'string' }, all: { type: 'boolean' } } };
  test('付けなくてよい引数の null だけを落とす。必須の引数の null と、空の値と、形に無い名前は残す', () => {
    assert.deepEqual(
      dropNullOptional({ path: 'a', note: null, replace: '', all: null, other: null }, schema),
      { path: 'a', note: null, replace: '', other: null },
    );
  });
  test('引数の形を出していないツールと、入れ物でない引数は、そのまま返す', () => {
    assert.deepEqual(dropNullOptional({ a: null }, undefined), { a: null });
    assert.equal(dropNullOptional('x', schema), 'x');
  });
});

describe('外のツールに渡す引数から、付けなくてよい引数の空の値を落とす', () => {
  test('**付けなくてよい引数の、空の文字列と空の並びを落とす**（本物の回の引数）', () => {
    assert.deepEqual(dropEmptyOptional(WRITTEN, LIST_ISSUES),
      { owner: 'o', repo: 'r', direction: 'desc', page: 1, per_page: 3, sort: 'created', state: 'open' });
  });

  test('null と、空白だけの文字列と、空の入れ物も落とす', () => {
    const schema = { type: 'object', properties: { a: {}, b: {}, c: {}, d: {} }, required: [] };
    assert.deepEqual(dropEmptyOptional({ a: null, b: '  \n', c: {}, d: 'x' }, schema), { d: 'x' });
  });

  test('**必須の引数は、空でも落とさない**（落とすと、足りない引数を相手が言えなくなる）（対）', () => {
    assert.deepEqual(dropEmptyOptional({ owner: '', repo: 'r', since: '' }, LIST_ISSUES), { owner: '', repo: 'r' });
  });

  test('**0 と false は値として残す**（対）', () => {
    const schema = { type: 'object', properties: { page: {}, draft: {}, title: {} }, required: ['title'] };
    assert.deepEqual(dropEmptyOptional({ page: 0, draft: false, title: 't' }, schema), { page: 0, draft: false, title: 't' });
  });

  test('引数の形を出していない相手では、何も落とさない（対）', () => {
    assert.deepEqual(dropEmptyOptional({ a: '', b: [] }, undefined), { a: '', b: [] });
    assert.deepEqual(dropEmptyOptional({ a: '', b: [] }, { type: 'object' }), { a: '', b: [] });
  });

  test('必須の並びが無い形は、全部が付けなくてよい引数（JSON Schema の決まり）', () => {
    assert.deepEqual(dropEmptyOptional({ a: '', b: null, c: 'x' }, { type: 'object', properties: { a: {}, b: {}, c: {} } }), { c: 'x' });
  });

  test('形に名前の無い引数は、空でも落とさない（付けなくてよいと分かっているのは、形に在る名前だけ）（対）', () => {
    assert.deepEqual(dropEmptyOptional({ owner: 'o', repo: 'r', extra: '' }, LIST_ISSUES), { owner: 'o', repo: 'r', extra: '' });
  });

  test('引数が入れ物でなければ、そのまま返す（対）', () => {
    assert.equal(dropEmptyOptional('x' as unknown as Record<string, unknown>, LIST_ISSUES), 'x');
    assert.deepEqual(dropEmptyOptional(undefined as unknown as Record<string, unknown>, LIST_ISSUES), undefined);
  });

  test('**相手に届く引数と、許可の画面に出る引数が、落としたあとの同じ形**', async () => {
    const got: unknown[] = [];
    const asked: string[] = [];
    const client = {
      name: 'github',
      call: async (_name: string, args: unknown) => { got.push(args); return { text: '[]', isError: false }; },
    } as unknown as McpClient;
    const tool = wrapTool(client, { name: 'list_issues', inputSchema: LIST_ISSUES });
    const ctx = {
      root: '.', signal: new AbortController().signal,
      approve: async (req: ApprovalRequest) => { asked.push(req.kind === 'command' ? req.command : ''); return true; },
    } as unknown as ToolContext;
    const r = await tool.run({ ...WRITTEN }, ctx);
    assert.notEqual(r.isError, true, r.content);
    assert.deepEqual(got, [{ owner: 'o', repo: 'r', direction: 'desc', page: 1, per_page: 3, sort: 'created', state: 'open' }]);
    assert.ok(!asked[0]!.includes('since') && !asked[0]!.includes('labels'), `許可の画面に、渡さない引数が出ている: ${asked[0]}`);
    assert.ok(asked[0]!.includes('"per_page":3'), `許可の画面に、渡す引数が出ていない: ${asked[0]}`);
  });
});

/** 同梱の GitHub のサーバーの list_pull_requests の引数の形（2027-01-02 に、出している形を写した）。 */
const LIST_PULLS = {
  type: 'object',
  properties: {
    owner: { type: 'string', description: 'Repository owner (username or organization)' },
    repo: { type: 'string', description: 'Repository name' },
    state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'State of the pull requests to return' },
    head: { type: 'string', description: 'Filter by head user or head organization and branch name' },
    base: { type: 'string', description: 'Filter by base branch name' },
    per_page: { type: 'number', description: 'Results per page (max 100)' },
    draft: { type: 'boolean' },
    labels: { type: 'array', items: { type: 'string' }, description: 'Filter by labels' },
  },
  required: ['owner', 'repo'],
  additionalProperties: false,
};

/** 凍らせる（見せる形を作る側が、もらった形を書き換えていないのを見る）。 */
function frozen<T>(value: T): T {
  if (value !== null && typeof value === 'object') { for (const v of Object.values(value)) frozen(v); Object.freeze(value); }
  return value;
}

describe('付けなくてよい引数を、値か null の形で見せる', () => {
  const shown = nullableOptional(LIST_PULLS) as { properties: Record<string, Record<string, unknown>>; required: string[] };

  test('**文字列・数・真偽の引数は、型に null を足す**（説明は残す）', () => {
    assert.deepEqual(shown.properties.head, { type: ['string', 'null'], description: 'Filter by head user or head organization and branch name' });
    assert.deepEqual(shown.properties.per_page, { type: ['number', 'null'], description: 'Results per page (max 100)' });
    assert.deepEqual(shown.properties.draft, { type: ['boolean', 'null'] });
  });

  test('選ぶ値の決まっている引数は、選べる値に null を足す（選べる値は減らさない）', () => {
    assert.deepEqual(shown.properties.state,
      { type: ['string', 'null'], enum: ['open', 'closed', 'all', null], description: 'State of the pull requests to return' });
  });

  test('並びや入れ物の引数は、null との二択で包み、説明は外に出す', () => {
    assert.deepEqual(shown.properties.labels,
      { description: 'Filter by labels', oneOf: [{ type: 'null' }, { type: 'array', items: { type: 'string' } }] });
  });

  test('長さや形の縛りのある文字列は、縛りを残して、null との二択で包む', () => {
    const got = nullableOptional({ type: 'object', properties: { since: { type: 'string', format: 'date-time' } }, required: [] }) as
      { properties: Record<string, unknown> };
    assert.deepEqual(got.properties.since, { oneOf: [{ type: 'null' }, { type: 'string', format: 'date-time' }] });
  });

  test('**必須の引数は、そのまま**（null を書かせない）（対）', () => {
    assert.deepEqual(shown.properties.owner, LIST_PULLS.properties.owner);
    assert.deepEqual(shown.properties.repo, LIST_PULLS.properties.repo);
    assert.deepEqual(shown.required, ['owner', 'repo']);
  });

  test('必須の並びが無い形は、全部の引数に null を足す', () => {
    const got = nullableOptional({ type: 'object', properties: { org: { type: 'string' } } }) as { properties: Record<string, unknown> };
    assert.deepEqual(got.properties.org, { type: ['string', 'null'] });
  });

  test('もう null を書ける引数と、形の無い引数は、そのまま。2 回掛けても同じ（対）', () => {
    const schema = {
      type: 'object',
      properties: {
        a: { type: ['string', 'null'] }, b: { enum: ['x', null] }, c: { oneOf: [{ type: 'null' }, { type: 'number' }] },
        d: {}, e: { anyOf: [{ type: 'string' }, { type: 'null' }] }, f: { const: null },
      },
      required: [],
    };
    assert.deepEqual(nullableOptional(schema), schema);
    assert.deepEqual(nullableOptional(nullableOptional(LIST_PULLS)), nullableOptional(LIST_PULLS));
  });

  test('引数の無い形・形でない物は、そのまま返す（対）', () => {
    const bare = { type: 'object', properties: {}, additionalProperties: true };
    assert.equal(nullableOptional(bare), bare);
    const noProps = { type: 'object' };
    assert.equal(nullableOptional(noProps), noProps);
  });

  test('もらった形を書き換えない', () => {
    const before = JSON.stringify(LIST_PULLS);
    nullableOptional(frozen(structuredClone(LIST_PULLS)));
    assert.equal(JSON.stringify(LIST_PULLS), before);
  });
});

describe('外のツールは、見せる形と渡す形を組にする', () => {
  const ctxOf = (asked: string[]): ToolContext => ({
    root: '.', signal: new AbortController().signal,
    approve: async (req: ApprovalRequest) => { asked.push(req.kind === 'command' ? req.command : ''); return true; },
  } as unknown as ToolContext);
  const clientOf = (got: unknown[]): McpClient => ({
    name: 'github',
    call: async (_name: string, args: unknown) => { got.push(args); return { text: '[]', isError: false }; },
  } as unknown as McpClient);

  test('**モデルに見せる引数の形は、付けなくてよい引数に null を書ける形**', () => {
    const tool = wrapTool(clientOf([]), { name: 'list_pull_requests', inputSchema: LIST_PULLS });
    assert.deepEqual(tool.schema.parameters, nullableOptional(LIST_PULLS));
    const props = (tool.schema.parameters as { properties: Record<string, { type?: unknown }> }).properties;
    assert.deepEqual(props.head!.type, ['string', 'null']);
    assert.equal(props.owner!.type, 'string');
  });

  test('**null と書いた引数は、相手に渡さない**（本物の回の head と base）', async () => {
    const got: unknown[] = [];
    const asked: string[] = [];
    const tool = wrapTool(clientOf(got), { name: 'list_pull_requests', inputSchema: LIST_PULLS });
    const r = await tool.run(
      { owner: 'o', repo: 'r', state: 'open', head: null, base: null, per_page: null, draft: null, labels: null }, ctxOf(asked));
    assert.notEqual(r.isError, true, r.content);
    assert.deepEqual(got, [{ owner: 'o', repo: 'r', state: 'open' }]);
    assert.ok(!asked[0]!.includes('null'), `許可の画面に、渡さない引数が出ている: ${asked[0]}`);
  });

  test('**値を書いた引数は、そのまま渡す**（対）', async () => {
    const got: unknown[] = [];
    const tool = wrapTool(clientOf(got), { name: 'list_pull_requests', inputSchema: LIST_PULLS });
    await tool.run({ owner: 'o', repo: 'r', state: 'closed', head: 'o:fix', base: 'main', per_page: 5, draft: false, labels: ['bug'] }, ctxOf([]));
    assert.deepEqual(got, [{ owner: 'o', repo: 'r', state: 'closed', head: 'o:fix', base: 'main', per_page: 5, draft: false, labels: ['bug'] }]);
  });

  test('引数の形を出していない相手には、今までどおり、何でも書ける形を見せる（対）', () => {
    const tool = wrapTool(clientOf([]), { name: 'anything' });
    assert.deepEqual(tool.schema.parameters, { type: 'object', properties: {}, additionalProperties: true });
  });
});

describe('許可を求める文は、どこへの呼び出しかが切れない形で出す', () => {
  const ctxOf = (asked: string[]): ToolContext => ({
    root: '.', signal: new AbortController().signal,
    approve: async (req: ApprovalRequest) => { asked.push(req.kind === 'command' ? req.command : ''); return true; },
  } as unknown as ToolContext);
  const clientOf = (got: unknown[]): McpClient => ({
    name: 'github',
    call: async (_name: string, args: unknown) => { got.push(args); return { text: '[]', isError: false }; },
  } as unknown as McpClient);
  // 本物の回（2027-01-02）で、公式のサーバーの PR の一覧に、手元のモデルが書いた引数
  const WRITTEN = {
    direction: 'asc',
    fields: ['number', 'title', 'state', 'head', 'base', 'created_at', 'updated_at', 'merged_at', 'draft', 'merged', 'comments'],
    owner: 'octo-check', page: 1, perPage: 100, repo: 'hello-world-demo', state: 'open',
  };

  test('**長い一覧が先に書かれていても、owner と repo が切れない**（本物の回の PR の一覧）', async () => {
    const asked: string[] = [];
    const got: unknown[] = [];
    const tool = wrapTool(clientOf(got), { name: 'list_pull_requests' });
    await tool.run(WRITTEN, ctxOf(asked));
    assert.match(asked[0]!, /"owner":"octo-check"/, `許可の文で、owner が切れている: ${asked[0]}`);
    assert.match(asked[0]!, /"repo":"hello-world-demo"/, `許可の文で、repo が切れている: ${asked[0]}`);
    // 相手に渡す引数は、書かれたまま（並べ替えるのは、見せる文だけ）
    assert.deepEqual(got, [WRITTEN]);
    assert.deepEqual(Object.keys(got[0] as object), Object.keys(WRITTEN));
  });

  test('短い値を先に、長い値を後ろに並べる。それぞれの中では、書かれた順のまま', () => {
    assert.equal(shownArgs({ body: 'あ'.repeat(60), owner: 'o', labels: ['bug', 'help wanted', 'good first issue', 'question'], repo: 'r', title: '題' }, 1000),
      `{"owner":"o","repo":"r","title":"題","body":"${'あ'.repeat(60)}","labels":["bug","help wanted","good first issue","question"]}`);
  });

  test('長い本文が先に書かれた書き込みでも、どこへ・何を、が先に見える', () => {
    const text = shownArgs({ body: '本文'.repeat(400), owner: 'octo-check', repo: 'hello', title: '挨拶の文を直す' });
    assert.ok(text.length <= SHOWN_ARGS_CHARS, `長さの上限を超えている: ${text.length}`);
    assert.match(text, /^\{"owner":"octo-check","repo":"hello","title":"挨拶の文を直す","body":"本文/, text);
  });

  test('短い値だけの引数は、書かれたままの文（対）', () => {
    const args = { owner: 'o', repo: 'r', issue_number: 7, draft: false };
    assert.equal(shownArgs(args), JSON.stringify(args));
  });

  test('入れ物でない引数・渡せない値でも、落ちない（対）', () => {
    assert.equal(shownArgs(undefined), '{}');
    assert.equal(shownArgs(null), '{}');
    assert.equal(shownArgs([1, 2]), '[1,2]');
    assert.equal(shownArgs({ a: undefined, b: 1 }), '{"b":1}');
  });

  test('上限は、渡した長さで切る', () => {
    assert.equal(shownArgs({ owner: 'octo-check', repo: 'hello' }, 10), '{"owner":"');
  });
});
