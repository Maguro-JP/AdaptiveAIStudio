/**
 * ツールを続けて呼ぶ会話と、その並びの見本（`tool-turns.test.ts` と `inproc-contract.test.ts` が使う）。
 *
 * 並びは、Qwen3.5-4B の GGUF の `tokenizer.chat_template` に同じ会話を渡した出力から写した。違えてあるのは 2 つ。
 * - 空の考えごと（`<think>`）は入れない。ライブラリが、書かせる直前に別に足す
 * - 呼び出しの引数は、ライブラリの書き方（`params` に JSON で 1 つ）のまま。ここで見るのは、結果のあとの並び
 */
export const NUDGE = '続けてください。';

const call = (name: string, result: string): object => ({ type: 'functionCall', name, params: {}, result });

/** 1 手目で読み、2 手目で 2 つ並べて呼んだ会話。手の終わりごとに、促しの一言が足してある。 */
export const TALK: object[] = [
  { type: 'system', text: '決まり' },
  { type: 'user', text: 'a.js を直して' },
  { type: 'model', response: ['まず読みます。', call('read_file', '1\tconst a = "x";\n2\t\treturn a;')] },
  { type: 'user', text: NUDGE },
  { type: 'model', response: [call('list_files', 'a.js'), call('find_code', '0 件')] },
  { type: 'user', text: NUDGE },
  { type: 'model', response: [] },
];

const written = (name: string): string => `<tool_call>\n<function=${name}>\n<parameter=params>\n{}\n</parameter>\n</function>\n</tool_call>`;

export const OFFICIAL = '<|im_start|>system\n決まり<|im_end|>\n'
  + '<|im_start|>user\na.js を直して<|im_end|>\n'
  + `<|im_start|>assistant\nまず読みます。${written('read_file')}<|im_end|>\n`
  + '<|im_start|>user\n<tool_response>\n1\tconst a = "x";\n2\t\treturn a;\n</tool_response><|im_end|>\n'
  + `<|im_start|>assistant\n${written('list_files')}\n${written('find_code')}<|im_end|>\n`
  + '<|im_start|>user\n<tool_response>\na.js\n</tool_response>\n<tool_response>\n0 件\n</tool_response><|im_end|>\n'
  + '<|im_start|>assistant\n';

/** 結果のあとに、変わった決まりを足した会話（`carryOver`）。公式の型に無い並びなので、決まりの 1 回として書く。 */
export const MID_RULE: object[] = [
  { type: 'user', text: 'a.js を直して' },
  { type: 'model', response: [call('read_file', '1\tx')] },
  { type: 'system', text: '足した決まり' },
  { type: 'user', text: NUDGE },
  { type: 'model', response: [] },
];
export const MID_RULE_TEXT = '<|im_start|>user\na.js を直して<|im_end|>\n'
  + `<|im_start|>assistant\n${written('read_file')}<|im_end|>\n`
  + '<|im_start|>user\n<tool_response>\n1\tx\n</tool_response><|im_end|>\n'
  + '<|im_start|>system\n足した決まり<|im_end|>\n'
  + '<|im_start|>assistant\n';
