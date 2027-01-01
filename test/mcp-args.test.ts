/**
 * 外のツールに渡す引数から、付けなくてよい引数の空の値を落とす。
 *
 * 手元のモデルは、ツールの引数を文法で縛って書く。その文法は、引数の名前を全部必須として扱う（node-llama-cpp 3.22 の型の注釈:
 * 「`required` is always set to all keys in `properties`」）。モデルは、付けなくてよい引数にも値を書くしかなく、
 * 思い付かない引数は、空の文字列・空の並びで埋める。
 *
 * 本物の GitHub と Qwen3.5-4B で通した回（2027-01-02）。「open の issue を 3 件挙げて」に、list_issues を
 * `since: ""`・`labels: []` つきで呼び、GitHub に「Invalid datetime for since」と断られ、同じ呼び出しを 3 回繰り返して、
 * 答えを出さずに止まった（帳簿の B-128）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { wrapTool, dropEmptyOptional } from '../src/mcp/tools.ts';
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

  test('引数の形が分からない相手（形を出していない・必須の並びが無い）では、何も落とさない（対）', () => {
    assert.deepEqual(dropEmptyOptional({ a: '', b: [] }, undefined), { a: '', b: [] });
    assert.deepEqual(dropEmptyOptional({ a: '', b: [] }, { type: 'object', properties: { a: {}, b: {} } }), { a: '', b: [] });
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
