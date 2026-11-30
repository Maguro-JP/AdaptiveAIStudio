/** fake-github.mjs の形。素の JS で書いてあるので、型はここで宣言する。 */
export interface FakeGithub {
  /** MCP の口。AAS_GITHUB_MCP_URL に渡す。 */
  url: string;
  requests: Array<{ method?: string; path?: string; auth: string; rpc?: string; tool?: string }>;
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  pulls: Array<{ number: number; title: string; body: string; owner: string; repo: string; head: { ref: string }; base: { ref: string } }>;
  repos: Array<{ full_name: string }>;
  issue: { number: number; title: string; body: string };
  tools: string[];
  close(): Promise<void>;
}
export function startFakeGithub(opts: { token: string; leaky?: boolean }): Promise<FakeGithub>;
