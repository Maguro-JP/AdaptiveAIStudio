/**
 * ツールを渡した会話と、Qwen3.5 の公式の型が書いた文字（`qwen-official.test.ts` と `inproc-contract.test.ts` が使う）。
 *
 * `OFFICIAL_TEXT` は、Qwen3.5-4B の GGUF の `tokenizer.chat_template` に同じ会話を渡した出力を、そのまま写した（Python の jinja2、考えごとなし。2027-01-02）。
 */
const call = (name: string, params: object, result: string): object => ({ type: 'functionCall', name, params, result });
const str = { type: 'string' };

export const OFFICIAL_TOOLS = [
  { name: 'read_file', description: 'ファイルを読む', parameters: { type: 'object', properties: { path: str, offset: { type: 'number' } }, required: ['path'] } },
  {
    name: 'edit_file', description: '"find" を "replace" に\n置き換える',
    parameters: { type: 'object', properties: { path: str, find: str, replace: str, all: { type: 'boolean' }, edits: { type: 'array', items: { type: 'object' } } }, required: ['path'] },
  },
];

/** 促しの一言。ライブラリの `prompt()` に渡す物で、公式の並びには無い。 */
export const OFFICIAL_NUDGE = '続けてください。';

/** 1 手目で読み、2 手目で 2 つ並べて直した会話（履歴の形）。 */
export const OFFICIAL_TALK = [
  { type: 'system', text: '決まり\n' },
  { type: 'user', text: 'a.js を直して' },
  { type: 'model', response: ['まず読みます。', call('read_file', { path: 'a.js', offset: 1 }, '1\tconst a = "x";\n2\t\treturn a;\n')] },
  { type: 'user', text: OFFICIAL_NUDGE },
  {
    type: 'model',
    response: [
      call('edit_file', { path: 'a.js', find: 'const a = "x";', replace: 'const a = "y";\n  const b = 1;', all: true }, '直しました'),
      call('edit_file', { path: 'b.js', edits: [{ find: 'a', replace: 'b' }] }, 'ERROR: 見つかりません'),
    ],
  },
  { type: 'user', text: OFFICIAL_NUDGE },
  { type: 'model', response: [] },
];

export const OFFICIAL_TEXT = String.raw`<|im_start|>system
# Tools

You have access to the following functions:

<tools>
{"type": "function", "function": {"name": "read_file", "description": "ファイルを読む", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "offset": {"type": "number"}}, "required": ["path"]}}}
{"type": "function", "function": {"name": "edit_file", "description": "\"find\" を \"replace\" に\n置き換える", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "find": {"type": "string"}, "replace": {"type": "string"}, "all": {"type": "boolean"}, "edits": {"type": "array", "items": {"type": "object"}}}, "required": ["path"]}}}
</tools>

If you choose to call a function ONLY reply in the following format with NO suffix:

<tool_call>
<function=example_function_name>
<parameter=example_parameter_1>
value_1
</parameter>
<parameter=example_parameter_2>
This is the value for the second parameter
that can span
multiple lines
</parameter>
</function>
</tool_call>

<IMPORTANT>
Reminder:
- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags
- Required parameters MUST be specified
- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after
- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls
</IMPORTANT>

決まり<|im_end|>
<|im_start|>user
a.js を直して<|im_end|>
<|im_start|>assistant
<think>

</think>

まず読みます。

<tool_call>
<function=read_file>
<parameter=path>
a.js
</parameter>
<parameter=offset>
1
</parameter>
</function>
</tool_call><|im_end|>
<|im_start|>user
<tool_response>
1	const a = "x";
2		return a;
</tool_response><|im_end|>
<|im_start|>assistant
<think>

</think>

<tool_call>
<function=edit_file>
<parameter=path>
a.js
</parameter>
<parameter=find>
const a = "x";
</parameter>
<parameter=replace>
const a = "y";
  const b = 1;
</parameter>
<parameter=all>
True
</parameter>
</function>
</tool_call>
<tool_call>
<function=edit_file>
<parameter=path>
b.js
</parameter>
<parameter=edits>
[{"find": "a", "replace": "b"}]
</parameter>
</function>
</tool_call><|im_end|>
<|im_start|>user
<tool_response>
直しました
</tool_response>
<tool_response>
ERROR: 見つかりません
</tool_response><|im_end|>
<|im_start|>assistant
<think>

</think>

`;
