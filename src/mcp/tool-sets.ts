/**
 * 相手ごとの、配るツールの既定の組。
 *
 * GitHub の相手は、ツールを数十件持っている。全部を配ると、名前・説明・引数の形だけで文脈を大きく使い、手元の小さいモデルは、
 * 最初の 1 字を返すまでに何分もかかる（プロンプトを読む速さが毎秒 30 トークン台の機械で測った）。選び違いも増える。
 * 開発に使うもの（issue と PR を読む・作る、ファイルを読む、ブランチを作る）だけを配る。
 * ほかのツールは、設定の `mcp.servers.<名前>.tools` に名前を書けば配る（`["*"]` は全部）。
 *
 * 測った大きさ（2027-01-02。モデルに見える部分 = 名前・説明・引数の形を、JSON にした字数）:
 *   ・github/github-mcp-server v2.4.2（遠くの相手と同じ作りの、公式の手元のサーバー）: 48 件・52,745 字 → この組で 13 件・18,418 字
 *   ・@modelcontextprotocol/server-github 2025.4.8（同梱）: 26 件・15,827 字 → この組で 13 件・7,620 字
 */
export const GITHUB_TOOLS: readonly string[] = [
  // 読む（遠くの相手と、公式の手元のサーバーの名前）
  'get_me', 'issue_read', 'list_issues', 'pull_request_read', 'list_pull_requests', 'get_file_contents', 'list_branches', 'search_repositories',
  // 読む（同梱のサーバーの名前）
  'get_issue', 'get_pull_request', 'get_pull_request_files', 'get_pull_request_status',
  // 書く（どれも、呼ぶ前に確かめの帯が出る）
  'issue_write', 'create_issue', 'add_issue_comment', 'create_branch', 'create_pull_request', 'push_files',
];

/** 名前で決まる既定の組。決まりの無い相手は undefined（全部を配る）。 */
export function defaultToolsFor(server: string): readonly string[] | undefined {
  return server === 'github' || server === 'github-local' ? GITHUB_TOOLS : undefined;
}

/**
 * 配るツールを、名前で絞る。組が無い・`*` を含む・配列でないなら、全部を配る。
 * 外した物の名前も返す（繋がり具合に、配っていない数を出すため）。
 */
export function pickTools<T extends { name: string }>(
  tools: readonly T[], allow: readonly string[] | undefined,
): { offered: T[]; withheld: string[] } {
  if (!Array.isArray(allow) || allow.includes('*')) return { offered: [...tools], withheld: [] };
  const names = new Set<string>(allow);
  return {
    offered: tools.filter((t) => names.has(t.name)),
    withheld: tools.filter((t) => !names.has(t.name)).map((t) => t.name),
  };
}
