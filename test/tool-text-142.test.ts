import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractToolCalls, readXmlCall, ToolTextFilter } from '../src/agent/tool-text.ts';
import { dropEmptyOptional, nullableOptional } from '../src/mcp/optional-args.ts';

const known = (n: string) => n === 'read_file';

test('考えの中に書いた呼び出しの形は、呼び出しとして拾わない', () => {
  const r = extractToolCalls('<think>例えば <tool_call>{"name":"read_file","arguments":{"path":"x"}}</tool_call> と書けるが、やめる</think>答えは 2', known);
  assert.deepEqual(r.calls, []);
  assert.equal(r.text, '答えは 2');
});

test('閉じない考えの後ろは全部外し、何も呼ばない', () => {
  const r = extractToolCalls('<think>考え中 {"name":"read_file","arguments":{"path":"x"}}', known);
  assert.deepEqual(r.calls, []);
});

test('考えの後の本物の呼び出しは拾う', () => {
  const r = extractToolCalls('<think>a</think><tool_call>{"name":"read_file","arguments":{"path":"y"}}</tool_call>', known);
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0]!.args, { path: 'y' });
});

test('配列で並べた呼び出しの跡（[,]）を本文に残さない。答えの中の [] は消さない', () => {
  const r = extractToolCalls('[{"name":"read_file","arguments":{"path":"a"}},{"name":"read_file","arguments":{"path":"b"}}]', known);
  assert.equal(r.calls.length, 2);
  assert.equal(r.text, '');
  const keep = extractToolCalls('arr = [] にしてから {"name":"read_file","arguments":{"path":"a"}}', known);
  assert.match(keep.text, /arr = \[\]/);
});

test('流して返すときも、考えの中の呼び出しを拾わない', () => {
  const f = new ToolTextFilter();
  f.push('<think>例 {"name":"read_file","arguments":{"path":"x"}}</think>ok');
  assert.deepEqual(f.end(known).calls, []);
});

/** 読む・直すの 2 つの定義。XML の形の引数は、この型で読む。 */
const TOOLS = [
  { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'edit_file', parameters: { type: 'object', properties: { path: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' } } } },
];

test('Qwen の XML の形の呼び出しを読む（値は、ツールの定義の型で読む）', () => {
  const r = extractToolCalls('見ます\n<tool_call>\n<function=read_file>\n<parameter=path>\nsrc/a.ts\n</parameter>\n<parameter=limit>\n20\n</parameter>\n</function>\n</tool_call>', known, TOOLS);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0]!.name, 'read_file');
  assert.deepEqual(r.calls[0]!.args, { path: 'src/a.ts', limit: 20 });
  assert.equal(r.text, '見ます');
});

test('XML の形でも、ツールに無い名前は拾わない', () => {
  const r = extractToolCalls('<tool_call>\n<function=delete_file>\n<parameter=path>\nx\n</parameter>\n</function>\n</tool_call>', known);
  assert.deepEqual(r.calls, []);
});

test('XML の形の文字の引数は、書いたまま受ける（引用符を外さず、数にしない。続けて書いた 2 つ目も読む）', () => {
  const one = (find: string, replace: string) => `<tool_call>\n<function=edit_file>\n<parameter=path>\na.js\n</parameter>\n<parameter=find>\n${find}\n</parameter>\n<parameter=replace>\n${replace}\n</parameter>\n</function>\n</tool_call>`;
  const filter = new ToolTextFilter();
  assert.equal(filter.push(`直します。\n${one('"Hello, "', '"Hi, "')}\n${one('1', '2')}`), '直します。\n');
  const r = filter.end((n) => n === 'edit_file', TOOLS);
  assert.deepEqual(r.calls.map((c) => c.args), [{ path: 'a.js', find: '"Hello, "', replace: '"Hi, "' }, { path: 'a.js', find: '1', replace: '2' }]);
  assert.equal(r.text, '');
});

test('外のツールの、付けない引数に書いた null・None は、付けなかったのと同じに届く。必須の引数は、null を受ける物だけ null にする', () => {
  const schema = {
    type: 'object',
    properties: {
      repo: { type: 'string' }, since: { type: 'string', format: 'date-time' }, head: { type: 'string' },
      state: { type: 'string', enum: ['open', 'closed'] }, assignee: { type: ['string', 'null'] }, labels: { type: 'array', items: { type: 'string' } }, page: { type: 'number' },
    },
    required: ['repo', 'assignee'],
  };
  const shown = [{ name: 'list_issues', parameters: nullableOptional(schema) }];
  for (const none of ['null', 'None']) {
    const given = { repo: none, assignee: none, since: none, head: none, state: none, labels: none, page: none };
    const text = `<tool_call>\n<function=list_issues>\n${Object.entries(given).map(([k, v]) => `<parameter=${k}>\n${v}\n</parameter>\n`).join('')}</function>\n</tool_call>`;
    assert.deepEqual(dropEmptyOptional(readXmlCall(text, shown)!.args, schema), { repo: none, assignee: null });
  }
});
