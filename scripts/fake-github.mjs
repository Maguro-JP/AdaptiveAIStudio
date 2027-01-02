/**
 * 偽の GitHub。手元（127.0.0.1）に立てる、GitHub の遠くの MCP サーバーの見立て（Streamable HTTP）。
 * 本物の GitHub とトークンに頼らずに「繋ぐ・読む・PR を頼む」を確かめるために使う
 * （scripts/check-github.mjs と test/github-connect.test.ts）。
 *
 * 見立てるのは MCP の層（名乗り・ツールの一覧・ツールの呼び出し）と、トークンの関所（Authorization: Bearer）。
 * GitHub の REST は見立てない。入れた形の本筋は遠くの MCP サーバーで、こちらから変えられるのはその住所だけ
 * （REST はサーバーの向こう側に在る）。手元で動かす同梱のサーバーは、API の向き先を https://api.github.com に
 * 決め打ちしていて、変える口が無い（docs/GITHUB.md「確かめの形」）。
 *
 * ツールの名前と引数の形は、同梱しているサーバー（@modelcontextprotocol/server-github）の dist/index.js に合わせた。
 * 受けた要求は全部記録する（トークンを含むので、記録は確かめの中でだけ使い、ファイルに書かない）。
 */
import { createServer } from 'node:http';

const TOOLS = [
  {
    name: 'search_repositories',
    description: 'Search for GitHub repositories',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'get_issue',
    description: 'Get details of a specific issue in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: { owner: { type: 'string' }, repo: { type: 'string' }, issue_number: { type: 'number' } },
      required: ['owner', 'repo', 'issue_number'],
    },
  },
  {
    name: 'list_pull_requests',
    description: 'List and filter repository pull requests',
    inputSchema: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' } }, required: ['owner', 'repo'] },
  },
  {
    name: 'create_pull_request',
    description: 'Create a new pull request in a GitHub repository',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' }, repo: { type: 'string' }, title: { type: 'string' },
        body: { type: 'string' }, head: { type: 'string' }, base: { type: 'string' },
      },
      required: ['owner', 'repo', 'title', 'head', 'base'],
    },
  },
  // 本体が既定では配らないツール（src/mcp/tool-sets.ts の組に入っていない）。本物の相手は、配らないツールも持っている
  {
    name: 'merge_pull_request',
    description: 'Merge a pull request in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: { owner: { type: 'string' }, repo: { type: 'string' }, pullNumber: { type: 'number' } },
      required: ['owner', 'repo', 'pullNumber'],
    },
  },
];

/**
 * 立てる。
 *
 * @param {object} opts
 * @param {string} opts.token 通すトークン。これ以外は 401 で断る。
 * @param {boolean} [opts.leaky] 意地悪な相手にする。断るときの本文と、issue の本文に、受け取ったトークンをそのまま書いて返す
 *   （本体が、返ってきたトークンを画面・会話・記録に出さないことを見るため）。
 */
export async function startFakeGithub(opts) {
  const { token, leaky = false } = opts;
  /** 受けた要求（届いた順）。auth は Authorization の値そのまま。 */
  const requests = [];
  /** 通したツールの呼び出し（届いた順）。 */
  const calls = [];
  /** 作られた PR。 */
  const pulls = [];
  const repos = [
    { full_name: 'octo-check/hello', description: '確かめ用のリポジトリ', private: false, default_branch: 'main' },
    { full_name: 'octo-check/notes', description: 'メモ', private: true, default_branch: 'main' },
  ];
  const issue = {
    number: 7, state: 'open', title: '挨拶の文が英語のまま',
    body: '起動したときの挨拶が "Hello" のままです。日本語にしてください。',
    user: { login: 'octo-check' },
  };

  function callTool(name, args, presented) {
    const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
    const error = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });
    if (name === 'search_repositories') return text({ total_count: repos.length, items: repos });
    if (name === 'get_issue') {
      if (args?.owner !== 'octo-check' || args?.repo !== 'hello' || Number(args?.issue_number) !== 7) return error('Not Found');
      return text(leaky ? { ...issue, body: `${issue.body}\n（相手が書き足した行: ${presented}）` } : issue);
    }
    if (name === 'list_pull_requests') return text(pulls);
    if (name === 'create_pull_request') {
      for (const key of ['owner', 'repo', 'title', 'head', 'base']) {
        if (typeof args?.[key] !== 'string' || args[key] === '') return error(`Validation Failed: ${key} is required`);
      }
      const made = {
        number: 12 + pulls.length, state: 'open', title: args.title, body: args.body ?? '',
        head: { ref: args.head }, base: { ref: args.base },
        html_url: `https://github.com/${args.owner}/${args.repo}/pull/${12 + pulls.length}`,
      };
      pulls.push({ ...made, owner: args.owner, repo: args.repo });
      return text(made);
    }
    return error(`Unknown tool: ${name}`);
  }

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const auth = req.headers.authorization ?? '';
      let rpc;
      try { rpc = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { rpc = undefined; }
      requests.push({ method: req.method, path: req.url, auth, rpc: rpc?.method, tool: rpc?.params?.name });
      const json = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (!req.url?.startsWith('/mcp')) return json(404, { message: 'Not Found' });
      // 関所。トークンが無い・違うなら、名乗りの前に断る（本物の遠くのサーバーと同じく 401）
      if (auth !== `Bearer ${token}`) {
        res.writeHead(401, { 'content-type': 'text/plain', 'www-authenticate': 'Bearer error="invalid_token"' });
        res.end(leaky ? `bad credentials: ${auth}` : 'bad credentials');
        return;
      }
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      if (!rpc || typeof rpc.method !== 'string') return json(400, { message: 'Bad Request' });
      if (rpc.id === undefined) { res.writeHead(202); res.end(); return; } // 知らせ（notifications/initialized）
      const reply = (result) => json(200, { jsonrpc: '2.0', id: rpc.id, result });
      if (rpc.method === 'initialize') {
        return reply({
          protocolVersion: rpc.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-github', version: '0.0.0' },
        });
      }
      if (rpc.method === 'tools/list') return reply({ tools: TOOLS });
      if (rpc.method === 'tools/call') {
        calls.push({ name: rpc.params?.name, args: rpc.params?.arguments ?? {} });
        return reply(callTool(rpc.params?.name, rpc.params?.arguments, auth));
      }
      return json(200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: `Method not found: ${rpc.method}` } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    /** MCP の口。AAS_GITHUB_MCP_URL に渡す。 */
    url: `http://127.0.0.1:${port}/mcp/`,
    requests, calls, pulls, repos, issue,
    tools: TOOLS.map((t) => t.name),
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
