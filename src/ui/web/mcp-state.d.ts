/** 画面側の素の JS に、型だけ添える。中身は mcp-state.js が持つ。 */
export interface McpServerState {
  name?: string;
  command: string;
  enabled: boolean;
  canRun: boolean;
  running: boolean;
  /** 立ち上げの途中（繋がったか、繋がらなかったかが、まだ決まっていない）。 */
  starting?: boolean;
  tools: number;
  withheld: number;
  failure?: string | null;
  hint?: string | null;
  tried: boolean;
}
/** 外の相手の繋がり具合の、一行。 */
export function mcpStateText(s: McpServerState): string;
