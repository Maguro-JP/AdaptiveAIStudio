/**
 * 見本帳から一つ繋ぐ、という一つの手続き。
 *
 * 画面からも、会話からも、同じものを使う。**二重に書かない。**
 * 二つに書くと、片方だけ直したときに「画面からは繋がるが、
 * 言っても繋がらない」になる。
 */
import { join } from 'node:path';
import { aasHome } from './home.ts';
import { writeEnvValue, setOutsideEnvFile } from './env.ts';
import { saveMcpServer, removeMcpServer, savedMcpServer } from '../ui/settings.ts';
import { findEntry, specFrom, missingSecrets, needsNpx, CATALOG, type CatalogEntry } from '../mcp/catalog.ts';
import { githubLaunch } from './github-mcp.ts';
import { canRun } from './which.ts';
import { McpClient, hideSpecSecrets, type McpServerSpec } from '../mcp/client.ts';
import { deliverableCount } from '../mcp/tools.ts';

export interface ConnectResult {
  ok: boolean;
  id?: string;
  /** 設定を書いた場所。 */
  path?: string;
  /** まだ足りていない合言葉。**足りないものは、足りないと言う。** */
  missing: { env: string; about: string; where?: string }[];
  /** 言っておくこと（廃止、npm が要る、など）。 */
  notes: string[];
  error?: string;
  /** `onlyIfAbsent` で、もう在ったので書かなかったときの、在ったもの */
  already?: Record<string, unknown>;
  /**
   * 設定へ書いた、立ち上げ方そのもの。
   *
   * **いま動いているセッションへ足すために返す。**ここまでは設定を書くだけで、
   * 動いている側は次に立ち上げ直すまで何も変わらなかった。
   * 「次の依頼から使えます」と言いながら、その依頼では使えない。
   */
  spec?: McpServerSpec;
}

export interface ConnectOptions {
  /**
   * どちらで繋ぐか。既定は遠く（npm が要らない）。
   * 遠くが駄目だったときだけ `local`。
   */
  prefer?: 'remote' | 'local';
  /** 場所を渡す道具に入れる、いまの作業場。 */
  root?: string;
  /** 合言葉。名前 → 値。**渡された分だけ**置き場の .env に書く。 */
  secrets?: Record<string, string>;
  enabled?: boolean;
  /** 起こせる形のものが設定に在れば書かない（書く直前に錠の中で見る）。在ったものは `ConnectResult.already` に入る */
  onlyIfAbsent?: boolean;
}

/** 繋ぐ。書くところまでで、立ち上げるのは次に土台を組むとき。 */
export async function connectService(id: string, opts: ConnectOptions = {}): Promise<ConnectResult> {
  const entry = findEntry(id);
  if (!entry) {
    return {
      ok: false, missing: [], notes: [],
      error: `見本帳にありません: ${id}（在るもの: ${CATALOG.map((e) => e.id).join(', ')}）`,
    };
  }
  try {
    const shadowed: string[] = [];
    for (const sec of entry.secrets ?? []) {
      const value = opts.secrets?.[sec.env];
      if (typeof value !== 'string' || value.trim() === '') continue;
      // 外の環境変数に同じ名前が立っていると、立ち上げ直したときにそちらが勝つ。値は出さずに、そう言う
      if (setOutsideEnvFile(sec.env)) shadowed.push(sec.env);
      await writeEnvValue(join(aasHome(), '.env'), sec.env, value.trim());
      process.env[sec.env] = value.trim();
    }

    // 選び方が来ていなければ、前に保存した形（手元か遠くか）を保つ（繋ぎ直すたびに遠くの形へ戻していた）
    const before = opts.prefer ? undefined : await savedMcpServer(entry.id);
    const prefer = opts.prefer ?? (before && typeof before.command === 'string' && entry.url ? 'local' as const : undefined);
    const spec: Record<string, unknown> = {
      ...specFrom(entry, { ...(opts.root ? { root: opts.root } : {}), ...(prefer ? { prefer } : {}) }),
      enabled: opts.enabled !== false,
    };
    // 同梱してあるなら、そちらで起こす（npx の無い機械でも動く）。
    let launch: ReturnType<typeof githubLaunch> | undefined;
    if (entry.id === 'github-local') {
      launch = githubLaunch();
      spec.command = launch.command;
      spec.args = launch.args;
    }
    let already: Record<string, unknown> | undefined;
    const path = await saveMcpServer(entry.id, spec as Parameters<typeof saveMcpServer>[1],
      opts.onlyIfAbsent ? { onlyIfAbsent: (e) => { already = e; } } : {});
    if (already) return { ok: true, id: entry.id, path, already, missing: [], notes: [] };
    // 返すのは、保存した形（手で足した項目を引き継いだもの）。札から組んだ形だけを返していたので、設定に書いた `tools` や
    // `startupTimeoutMs` が、押した直後の確かめと、その場の繋ぎには効かず、立ち上げ直すまで、設定と食い違っていた
    const saved = await savedMcpServer(entry.id);
    return {
      ok: true, id: entry.id, path, spec: { ...saved, ...spec } as McpServerSpec,
      missing: missingSecrets(entry).map((m) => ({ env: m.env, about: m.about, ...(m.where ? { where: m.where } : {}) })),
      notes: [
        ...notesFor(entry, prefer, launch),
        ...shadowed.map((env) => `環境変数 ${env} が別に立っています。立ち上げ直すと、そちらの値が使われます（ここで入れた値は使われません）`),
      ],
      };
  } catch (e) {
    return { ok: false, missing: [], notes: [], error: (e as Error).message };
  }
}

/** 外す。設定から消すだけ。合言葉は残す（繋ぎ直すたびに打ち直させない）。 */
export async function disconnectService(id: string): Promise<ConnectResult> {
  const entry = findEntry(id);
  const name = entry?.id ?? id;
  try {
    const { path, removed } = await removeMcpServer(name);
    // **繋がっていないものを「外しました」と言わない。**
    if (!removed) {
      return { ok: false, id: name, path, missing: [], notes: [], error: `繋がっていません: ${name}` };
    }
    return { ok: true, id: name, path, missing: [], notes: [] };
  } catch (e) {
    return { ok: false, missing: [], notes: [], error: (e as Error).message };
  }
}

function notesFor(entry: CatalogEntry, prefer?: 'remote' | 'local', launch?: { command: string; why?: string }): string[] {
  const notes: string[] = [];
  if (entry.retired) notes.push(entry.retired);
  // **確かめていないことは、確かめていないと言う。**
  if (entry.unverified && prefer !== 'local') {
    notes.push('この繋ぎ先はこちらの見当です（確かめていません）。'
      + '繋がらなければ「手元で動かす」を試してください。');
  }
  // 実際の起こし方で言う（同梱のツールを node で直に起こすのに「npx が無いので動きません」と言い、動くものを動かないと読ませた）
  if (launch?.why) notes.push(launch.why);
  else if ((!launch || launch.command === 'npx') && needsNpx(entry, prefer) && !canRun('npx')) {
    notes.push('この道具は npx で立ち上げます。この機械には npm が入っていないので、動きません。');
  }
  return notes;
}

/** 繋いだ直後に確かめた結果。値（トークン）は入らない。 */
export interface ConnectTest {
  ok: boolean;
  /** 配れるツールの数（繋がったとき）。 */
  tools?: number;
  /** 遠くの相手か（手元で起こす相手は、起こせてもトークンが通るかまでは分からない）。 */
  remote: boolean;
  /** 繋がらなかった理由（相手の言い分。トークンは伏せてある）。 */
  failure?: string;
  /** 次の手。理由から分かるときだけ。 */
  hint?: string;
  /** 既定の組・設定の `tools` で絞って、配らなかったツールの数（あるときだけ）。 */
  withheld?: number;
}

/** 繋がったときの答え。配る数と、絞って配らなかった数を入れる（相手が何十件も持っているのに、数が少なく出る訳を、押した答えで言うため）。 */
export function connectedTest(client: Pick<McpClient, 'tools' | 'withheld'>, remote: boolean): ConnectTest {
  const held = client.withheld.length;
  return { ok: true, tools: deliverableCount(client), remote, ...(held > 0 ? { withheld: held } : {}) };
}

/**
 * 繋がらなかった理由から、次の手を言う。
 *
 * 画面は「次の依頼のときから使えます」と言うだけで、トークンが違っても、外へ出られなくても、同じ文だった。
 * 分かるのは次に頼んだときで、そのときも設定を開き直さないと理由が見えない。理由は相手の言い分のまま出し、
 * 手はこちらで足す（相手の文は英語で、何をすればいいかは書いていない）。
 */
export function connectHint(failure: string, spec: Pick<McpServerSpec, 'url' | 'command'>): string | undefined {
  let host = '繋ぎ先';
  try { if (spec.url) host = new URL(spec.url).host; } catch { /* 読めない綴りは、名前を出さない */ }
  // GitHub の遠くの相手は、トークンの形でない値（貼り付けで欠けた・別の値）には、401 でなく 400 を返す（2027-01-02 に本物で見た）
  if (/^400\b/.test(failure) && /Authorization header is badly formatted/i.test(failure)) {
    return '入れた値が、トークンの形ではありません（貼り付けで欠けた・前後に余分な字が入った・別の値を入れた）。'
      + 'トークンを作り直して上の欄に入れ、「繋ぎ直す」を押してください。';
  }
  if (/^401\b/.test(failure)) {
    return 'トークンが違うか、期限が切れています。作り直して上の欄に入れ、「繋ぎ直す」を押してください。';
  }
  if (/^403\b/.test(failure)) {
    return 'トークンは届きましたが、断られました。トークンの権限（上の説明）と、組織が personal access token を許しているかを確かめてください。';
  }
  if (/^404\b/.test(failure)) return `繋ぎ先（${host}）に、その口がありません。新しい版で直っていないか確かめてください。`;
  if (/^429\b/.test(failure)) return '相手が回数の上限で断っています。少し待って「繋ぎ直す」を押してください。';
  if (/^5\d\d\b/.test(failure)) return '相手の側の不具合です。少し待って「繋ぎ直す」を押してください。';
  if (/ms で返事がありませんでした/.test(failure)) return '返事が来ませんでした。少し待って「繋ぎ直す」を押してください。';
  if (/繋がりません|fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT/.test(failure)) {
    return `この機械から ${host} へ出られません。ネットワーク（オフライン・プロキシ・ファイアウォール）を確かめてください。`;
  }
  if (/その命令がありません|立ち上げられませんでした/.test(failure)) {
    return '手元で動かすツールを起こせません。新しい版を入れ直すと入っています。';
  }
  return undefined;
}

/**
 * 繋いだ直後に、一度だけ起こして確かめる（確かめたら止める。動いているセッションには足さない）。
 *
 * 外のツールはセッションを組むときに立ち上がるので、起こした直後の画面で繋いでも、何も試されなかった。
 * 押した答えに、繋がったか・なぜ駄目かを返すために、ここで一度だけ名乗って、ツールの一覧を取る。
 */
export async function probeService(id: string, spec: McpServerSpec): Promise<ConnectTest> {
  const remote = spec.url !== undefined;
  const client = new McpClient(id, spec);
  try {
    // start() は投げない作り。投げたら作りの誤りなので、「理由は不明」に丸めず、投げた中身を理由に返す（渡したトークンは伏せる）
    let thrown: string | undefined;
    const up = await client.start().catch((e: unknown) => {
      thrown = hideSpecSecrets(`立ち上げの途中で落ちました: ${e instanceof Error ? e.message : String(e)}`, spec);
      return false;
    });
    if (up) return connectedTest(client, remote);
    const failure = client.failure ?? thrown ?? '理由は不明';
    const hint = connectHint(failure, spec);
    return { ok: false, remote, failure, ...(hint ? { hint } : {}) };
  } finally {
    client.stop();
  }
}
