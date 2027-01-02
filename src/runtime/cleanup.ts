/**
 * 溜まったものを片づける。
 *
 * 使っているうちに、要らないものが確実に増える。
 *
 *   ・llama-server の古い版（1つ 150MB〜、cudart を含めると 500MB 超）
 *   ・取得の途中で切れたファイル（.part）
 *   ・古い記録
 *
 * 放っておくと、**気づいたときには数GB**になる。しかも増えているものが
 * 何なのか利用者からは見えない。だから、何をどれだけ消すのかを先に見せ、
 * 消した量を必ず言う。
 *
 * **黙って消さない。**消す物を決めるのはこちらだが、
 * 消したことを隠すと、次に何かが無くなったときに疑う先が増える。
 */
import { existsSync } from 'node:fs';
import { readdir, stat, rm, readFile, open } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { binDir, modelsDir, stateDir } from '../core/home.ts';
import { INDEX_FORMAT } from '../agent/code-index.ts';
import { headFiles } from './head-store.ts';
import { historyFile, readHistory } from './placement-history.ts';

/**
 * 同じ名前の記録を、これだけ残す。
 *
 * **押すたびに一つ増えて、減るものが無かった。**作業場に
 * doctor-20260912-1126.txt が 37 個並び、横の一覧がそれで埋まった（実機）。
 * 押した人が欲しいのは直前の一つで、半年前のものではない。
 */
export const KEEP_REPORTS = 10;

/**
 * 記録の名前の形。`<名前>-YYYYMMDD-HHMM.txt`、同じ分に二つ目からは `-2` `-3` が付く（report-file.ts が付ける）。
 * 読む側（最新の報告・点検の使い回し・片づけ）は、ここと `reportOrder` だけを使う。形を一か所に置く。
 */
export const REPORT_NAME = /^([a-z][a-z0-9-]*?)-(\d{8}-\d{4})(?:-(\d+))?\.txt$/;

/** 古い順に並べる比べ方。時刻、同じ分なら付いた番号（無いものが 1 番目）を数として比べる（`-10` を `-2` より前にしない）。 */
export function reportOrder(a: string, b: string): number {
  const x = REPORT_NAME.exec(a), y = REPORT_NAME.exec(b);
  if (!x || !y) return a < b ? -1 : a > b ? 1 : 0;
  if (x[2] !== y[2]) return x[2]! < y[2]! ? -1 : 1;
  return Number(x[3] ?? 1) - Number(y[3] ?? 1);
}

export interface Removable {
  path: string;
  bytes: number;
  /** なぜ要らないのか。人に見せる。 */
  why: string;
}

async function sizeOf(path: string): Promise<number> {
  const s = await stat(path).catch(() => undefined);
  if (!s) return 0;
  if (s.isFile()) return s.size;
  let total = 0;
  for (const name of await readdir(path).catch(() => [])) {
    total += await sizeOf(join(path, name));
  }
  return total;
}

/**
 * `ps` の 1 行から、`base`（`bin` の道。終わりは区切り）の下の版を拾う形。拾った版は 1 番目の括弧に入る。
 *
 * ASCII の所は文字どおりに当てる。**ASCII でない所は、何に置き換わっていても当てる。**`ps` は、ロケールが UTF-8 でないと、
 * ASCII でない字を別の字に置き換えて出す（procps-ng 4.0.4 は、1 バイトごとに `?`。FreeBSD の `ps` の説明書きも、複数バイトの字の
 * 入った引数は正しく出せないと書いている）。文字どおりに探していたので、保存先の道に全角が入ると、動いている版を見つけられず、
 * 消す一覧に挙げていた（帳簿の B-102）。置き換え方は `ps` ごとに違うので、決め打ちにせず、長さの上限だけを見る
 * （1 バイトにつき 4 字まで。`\` と 8 進の 3 桁で書く形までが入る幅）。
 *
 * 当てすぎる側に倒してある。当てすぎても、動いていない古い版を 1 つ残すだけで、当て損ねると、動いている版を消す。
 */
export function binTagPattern(base: string): RegExp {
  let body = '';
  for (const part of base.split(/([\u0080-\uffff]+)/)) {
    if (part === '') continue;
    body += /^[\u0080-\uffff]/.test(part)
      ? `[^\\n]{0,${Buffer.byteLength(part) * 4}}?`
      : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${body}(b\\d+)`, 'g');
}

/**
 * いま動いているプロセスのうち、`bin/<版>` の下の実行ファイルを使っているものの版。
 * Windows は動いている実行ファイルを消させない（消せなかったと言う）ので、見ずに空を返す。`ps` が使えなければ undefined
 *
 * `-ww` は、行を切らせないため。付けないと、`COLUMNS` が環境に在るとき、パイプへの出力でも行をその幅で切り、
 * 道が途中で切れて、動いている版を見つけられなかった（帳簿の B-102）。
 *
 * @param env  `ps` に渡す環境（試験から渡せるようにしてある。ロケールと幅は、起こした側の環境で決まるため）
 */
export function runningBinTags(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Set<string> | undefined> {
  if (platform === 'win32') return Promise.resolve(new Set());
  const pattern = binTagPattern(resolve(binDir()) + sep);
  return new Promise((done) => {
    execFile('ps', ['-ax', '-ww', '-o', 'args='], { maxBuffer: 16 * 1024 * 1024, env }, (err, out) => {
      if (err) return done(undefined);
      const tags = new Set<string>();
      for (const line of String(out).split('\n')) {
        for (const found of line.matchAll(pattern)) tags.add(found[1]!);
      }
      done(tags);
    });
  });
}

/**
 * 消せるものを挙げる。**消さない。**
 *
 * 挙げるのと消すのを分けておくと、「何が消えるのか」だけを先に見せられる。
 */
export async function findRemovable(opts: {
  keepTag: string;
  /** ほかのモデルの保存先（設定の `runtime.modelsDir`・画面で選んだ所）。既定の保存先しか見ていなかったので、そこで切れた数 GB の途中の分が一度も挙がらなかった */
  modelsDirs?: readonly string[];
  maxLogAgeMs?: number;
  maxAttachmentAgeMs?: number;
  now?: number;
  /** いま動いている llama-server の版（試験では外から渡す）。分からなければ undefined */
  runningTags?: () => Promise<Set<string> | undefined>;
  /**
   * 切ってある拡張機能のデータのフォルダ（docs/EXTENSIONS.md）。入っている拡張機能のデータは、使っているものなので挙げない。
   * 呼ぶ側が、設定を読んで渡す（ここは設定を読まない）。
   */
  offExtensions?: ReadonlyArray<{ name: string; dir: string }>;
  /** 入っている拡張機能の、取り直せるキャッシュのファイル（アイデアのフィードの `feed-cache.json`）。消しても、次に取るときに戻る。 */
  caches?: ReadonlyArray<{ name: string; path: string }>;
} ): Promise<Removable[]> {
  const found: Removable[] = [];
  const now = opts.now ?? Date.now();
  const maxLogAge = opts.maxLogAgeMs ?? 30 * 24 * 60 * 60 * 1000;
  const maxAttachmentAge = opts.maxAttachmentAgeMs ?? 24 * 60 * 60 * 1000;

  // 古い llama-server。使っている版だけ残す。いま動いている版も残す（更新の後、立ち上げ直す前に片づけると、動いている古い版を
  // 消していた。Linux と macOS は動いていても消せる）。何が動いているか分からなければ、古い版は挙げない
  const running = opts.runningTags ? await opts.runningTags() : await runningBinTags();
  for (const name of await readdir(binDir()).catch(() => [])) {
    if (name === opts.keepTag) continue;
    if (running === undefined || running.has(name)) continue;
    // 取り直したときに脇へ移した前の版（`<tag>.<pid>.prev`）。消せず・戻せずに残ったもの。移している最中のものを消さないよう、1 時間より古いものだけ
    if (/^b\d+\.\d+\.prev$/.test(name)) {
      const path = join(binDir(), name);
      const s = await stat(path).catch(() => undefined);
      if (!s || now - s.mtimeMs < 60 * 60 * 1000) continue;
      found.push({ path, bytes: await sizeOf(path), why: '取り直したときに脇へ移した前の llama-server' });
      continue;
    }
    // b で始まる版の形だけを対象にする。知らない名前は触らない。
    if (!/^b\d+$/.test(name)) continue;
    const path = join(binDir(), name);
    found.push({ path, bytes: await sizeOf(path), why: `古い llama-server（いまは ${opts.keepTag}）` });
  }

  // 途中で切れた取得。**捨てると、続きから取れなくなる**（もう一度実行すれば
  // 続きから取る作りにしてある）。それでも要らないなら片づけられるよう、
  // 何を捨てることになるかを添える。
  // 同じ場所は一度だけ見る（二度挙げると、消した量を二重に数える）
  const own = new Set([modelsDir(), binDir()].map((d) => resolve(d)));
  for (const dir of [...new Set([modelsDir(), ...(opts.modelsDirs ?? []), binDir()].map((d) => resolve(d)))]) {
    for (const name of await readdir(dir).catch(() => [])) {
      // .part.tag は途中の分がどの版かの記録。途中の分と一緒に片づける
      if (!/\.(part|partial|tmp)(\.tag)?$/i.test(name)) continue;
      // 利用者が選んだ保存先はほかのアプリと共用のことがある（Downloads など）。そこでは、このアプリが取りかけたモデルの形
      // （`*.gguf.part`）だけを挙げる。名前の形だけで挙げていたので、ほかのアプリの途中のファイルまで消しえた
      if (!own.has(dir) && !/\.gguf\.part(\.tag)?$/i.test(name)) continue;
      const path = join(dir, name);
      // いま取っている最中のものは消さない（書き続けているので新しい）。1 時間より古いものだけ
      const s = await stat(path).catch(() => undefined);
      if (!s || now - s.mtimeMs < 60 * 60 * 1000) continue;
      // .tag は取り始めに一度だけ書くので、1 時間を超えて取り続けると .tag だけが古くなる。途中の分が新しければ残す
      // （.tag を消すと、続きを取るときに版を確かめられず、古い頭と新しい尻を繋いでしまう）
      if (/\.tag$/i.test(name)) {
        const part = await stat(path.replace(/\.tag$/i, '')).catch(() => undefined);
        if (part && now - part.mtimeMs < 60 * 60 * 1000) continue;
      }
      found.push({
        path, bytes: await sizeOf(path),
        why: '取得の途中で切れたもの（消すと、続きからではなく最初から取り直しになります）',
      });
    }
  }

  /*
   * 会話の見出しを書き戻すときの一時ファイル（`<id>.jsonl.<pid>.<番号>.tmp`）。置き換えられずに残ったもの。
   * 書いている最中のものを消さないよう、1 時間より古いものだけ。
   */
  const talks = join(stateDir(), 'conversations');
  for (const name of await readdir(talks).catch(() => [])) {
    if (!/\.jsonl\.\d+\.\d+\.tmp$/.test(name)) continue;
    const path = join(talks, name);
    const s = await stat(path).catch(() => undefined);
    if (!s || now - s.mtimeMs < 60 * 60 * 1000) continue;
    found.push({ path, bytes: s.size, why: '会話の見出しを書き換えたときに残った一時ファイル' });
  }

  /*
   * 状態のファイル（記憶・やり残し・段取り・了解・ハーネスの記録・戻り先）を置き換えるときの一時ファイル。置き換えられずに
   * 残ったもの。名前は `<元の名前>.<pid>.<番号か英数字（一つ以上）>.tmp`。会話と同じく、書いている最中のものを消さないよう 1 時間より古いものだけ。
   */
  const STATE_TMP = /^(?:(?:memory|unfinished|goals)\.jsonl|(?:acks|harness-metrics|metrics|idle|duties|stride|layout|theme|roles-ledger|aas\.config)\.json)\.\d+(?:\.[a-z0-9]+)+\.tmp$/;
  const UNDO_TMP = /\.json\.\d+\.\d+\.tmp$/;
  const undoDir = join(stateDir(), 'undo');
  for (const [dir, shape] of [[stateDir(), STATE_TMP], [undoDir, UNDO_TMP]] as const) {
    for (const name of await readdir(dir).catch(() => [])) {
      if (!shape.test(name)) continue;
      const path = join(dir, name);
      const s = await stat(path).catch(() => undefined);
      if (!s || !s.isFile() || now - s.mtimeMs < 60 * 60 * 1000) continue;
      found.push({ path, bytes: s.size, why: '覚えておくファイルを書き換えたときに残った一時ファイル' });
    }
  }

  /*
   * 壊れていたので脇へ移した写し（`<名前>.broken-<時刻>`、`src/core/journal-file.ts` と提案の記録が作る）。
   * 中身を手で拾うためのものなので、すぐには消さない。**古いものだけ**（記録と同じ 30 日）。ここに載せるまで、壊れるたびに
   * 溜まって誰も片づけなかった。
   */
  const BROKEN = /\.broken-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;
  for (const name of await readdir(stateDir()).catch(() => [])) {
    const m = BROKEN.exec(name);
    if (!m) continue;
    const path = join(stateDir(), name);
    const s = await stat(path).catch(() => undefined);
    if (!s || !s.isFile()) continue;
    /*
     * **古さは、名前に入れた移した時刻で数える。**写しは名前の付け替えで作るので、最終更新は元のファイルを最後に書いた
     * 時刻のまま。長く書き換えていなかった設定（並び・見た目）が壊れると、移したその日に「40日前の写し」として挙がり、
     * `--yes` で消えた（画面では「元のファイルは残しています」と言っているのに）。読めない時刻なら最終更新に戻す。
     */
    const movedAt = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
    const since = Number.isFinite(movedAt) ? movedAt : s.mtimeMs;
    if (now - since < maxLogAge) continue;
    found.push({ path, bytes: s.size, why: `壊れていたので脇へ移した ${Math.floor((now - since) / 86_400_000)}日前の写し（中身を手で拾うためのもの）` });
  }

  /*
   * どの作業場のものか分からない古い戻り先（作業場の根を持たない）。
   * どの作業場の「戻す」にも出ないので、戻す手にならないまま残り続ける。**根を持つものは消さない**
   * （今の作業場のものでなくても、その作業場へ戻れば使う）。読めないもの・形の違うものも触らない。
   *
   * **古いものだけ**（記録と同じ 30 日）。根を持たせる前の版がまだ動いていれば、根の無い戻り先を今も書き、
   * その版の画面では使える。中身は利用者のファイルの前の姿で、ほかに写しは無い。
   */
  for (const name of await readdir(undoDir).catch(() => [])) {
    if (!name.endsWith('.json')) continue;
    const path = join(undoDir, name);
    const s = await stat(path).catch(() => undefined);
    if (!s || !s.isFile() || now - s.mtimeMs < maxLogAge) continue;
    let point: unknown;
    try { point = JSON.parse(await readFile(path, 'utf8')); } catch { continue; }
    if (typeof point !== 'object' || point === null || typeof (point as { id?: unknown }).id !== 'string') continue;
    if ((point as { root?: unknown }).root !== undefined) continue;
    found.push({ path, bytes: s.size, why: `どの作業場のものか分からない ${Math.floor((now - s.mtimeMs) / 86_400_000)}日前の戻り先（どの作業場の「戻す」にも出ません。消すと、その前の姿には戻せません）` });
  }

  /*
   * コードの索引（作業場ごとに一つ、`index/<道のハッシュ>.json`。大きい作業場では 10MB を超える）。ここに載せるまで誰も片づけず、
   * 消えた作業場・一度だけ開いたフォルダの分も溜まっていた。使っている間も中身が変わらなければ書き直さないので、古さでは決めない。
   * 作業場がもう無いものと、作り方の版が古くて使い回されないものだけを挙げる。頭だけ読む（根と版は先頭に書いてある）
   */
  const indexDir = join(stateDir(), 'index');
  for (const name of await readdir(indexDir).catch(() => [])) {
    if (!name.endsWith('.json')) continue;
    const path = join(indexDir, name);
    const s = await stat(path).catch(() => undefined);
    if (!s || !s.isFile()) continue;
    const head = await readHead(path, 4096);
    const root = /"root":("(?:[^"\\]|\\.)*")/.exec(head)?.[1];
    const format = /"format":(\d+)/.exec(head)?.[1];
    let rootPath: string | undefined;
    try { rootPath = root ? JSON.parse(root) as string : undefined; } catch { rootPath = undefined; }
    if (rootPath === undefined) continue; // 読めない形は触らない
    const gone = await stat(rootPath).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT');
    if (gone) found.push({ path, bytes: s.size, why: `もう無い作業場（${rootPath}）のコードの索引` });
    else if (format === undefined || Number(format) !== INDEX_FORMAT) found.push({ path, bytes: s.size, why: `作り方の古いコードの索引（${rootPath}。次に開いたときに作り直します）` });
  }

  // 読んだツールの定義を残したファイル（`head-store.ts`。1 つ 100MB ほど）。本体は新しく使った 3 つまでしか残さないので、使わなくなった分だけ
  try {
    for (const f of await headFiles(join(stateDir(), 'heads'))) {
      if (now - f.at < maxLogAge) continue;
      found.push({ path: f.path, bytes: f.bytes, why: `${Math.floor((now - f.at) / 86_400_000)}日使っていない、読んだツールの定義（消しても、次の頼みで読み直すだけです）` });
    }
  } catch { /* 読めない所は挙げない（ほかの片づけは止めない） */ }

  // 古い記録。新しいものは残す（直近の様子は見たいことがある）。
  const logs = join(stateDir(), 'logs');
  for (const name of await readdir(logs).catch(() => [])) {
    const path = join(logs, name);
    const s = await stat(path).catch(() => undefined);
    // フォルダは記録ではない（消すと中身ごと消える。更新時刻もフォルダ自身のもので、中身の古さではない）
    if (!s || !s.isFile() || now - s.mtimeMs < maxLogAge) continue;
    const days = Math.floor((now - s.mtimeMs) / 86_400_000);
    found.push({ path, bytes: s.size, why: `${days}日前の記録` });
  }

  // 渡された添付。その依頼が終われば要らない。**ここに載せるまで、誰も
  // 消していなかった**（sweep は書いてあったが、呼ぶ所が無かった）。
  const attachments = join(stateDir(), 'attachments');
  for (const name of await readdir(attachments).catch(() => [])) {
    const path = join(attachments, name);
    const s = await stat(path).catch(() => undefined);
    // 添付は一つずつのファイル。フォルダは添付ではない（attachments.ts の sweep と同じ）
    if (!s || !s.isFile() || now - s.mtimeMs < maxAttachmentAge) continue;
    found.push({ path, bytes: s.size, why: '前に渡した添付（1日以上前）' });
  }

  /*
   * 古い記録（doctor-…・test-…・report-… の txt）。
   *
   * **出す仕組みだけ在って、減らす仕組みが無かった。**同じ名前の新しい方から
   * KEEP_REPORTS 件を残し、それより古いものを挙げる。
   *
   * 見るのは記録の保存先だけ。**作業場（productRoot）は見ない。**
   * 利用者のコードが置いてある場所なので、こちらの判断でファイルを消す場所
   * ではない。記録の置き先を保存先へ移したので、ここから先は溜まらない。
   */
  for (const dir of [join(stateDir(), 'reports'), stateDir()]) {
    const byName = new Map<string, string[]>();
    for (const name of await readdir(dir).catch(() => [])) {
      const m = REPORT_NAME.exec(name);
      if (!m) continue;
      const list = byName.get(m[1]!) ?? [];
      list.push(name);
      byName.set(m[1]!, list);
    }
    for (const [prefix, names] of byName) {
      // 名前は `-YYYYMMDD-HHMM`（同じ分なら `-N`）で終わるので、時刻と番号の順に並べる
      names.sort(reportOrder);
      for (const name of names.slice(0, Math.max(0, names.length - KEEP_REPORTS))) {
        const path = join(dir, name);
        const s = await stat(path).catch(() => undefined);
        if (!s) continue;
        found.push({ path, bytes: s.size, why: `古い ${prefix} の記録（新しい ${KEEP_REPORTS} 件は残します）` });
      }
    }
  }

  // 置き方の実測の記録（placement-history.ts）。消すと、計画の速さは見当に戻り、読めなかった置き方ももう一度上から試す
  const history = historyFile();
  if (existsSync(history)) {
    const count = (await readHistory()).length;
    found.push({ path: history, bytes: await sizeOf(history), why: `置き方の実測の記録 ${count} 件（消すと、計画の速さは目安に戻り、読めなかった置き方ももう一度試します）` });
  }

  // 切ってある拡張機能のデータ。切っただけでは消さない（入れ直すと戻る）ので、消す道はここ
  for (const ext of opts.offExtensions ?? []) {
    if (!existsSync(ext.dir)) continue;
    found.push({ path: ext.dir, bytes: await sizeOf(ext.dir), why: `切ってある拡張機能「${ext.name}」のデータ（消すと、入れ直しても戻りません）` });
  }

  for (const cache of opts.caches ?? []) {
    if (!existsSync(cache.path)) continue;
    found.push({ path: cache.path, bytes: await sizeOf(cache.path), why: `${cache.name}（消しても、次に取るときに取り直します。設定の URL は残ります）` });
  }

  return found.sort((a, b) => b.bytes - a.bytes);
}

/** 実際に消す。消せなかったものは、消せなかったと言う。 */
export async function remove(items: Removable[]): Promise<{ freed: number; failed: string[] }> {
  let freed = 0;
  const failed: string[] = [];
  for (const item of items) {
    try {
      await rm(item.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      freed += item.bytes;
    } catch {
      // 使用中で消せないことがある（Windows）。黙らない。
      failed.push(item.path);
    }
  }
  return { freed, failed };
}

export function mb(bytes: number): string {
  // 1MB に満たないものを「0MB」と言わない（古い記録・一時ファイル・添付は小さいので、消しても「0MB 空けました」と出ていた）
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 / 1024)}MB`;
  return bytes > 0 ? `${Math.max(1, Math.round(bytes / 1024))}KB` : '0KB';
}

/** 人に見せる形。消す前に必ず出す。 */
export function describe(items: Removable[]): string {
  if (items.length === 0) return '片づけるものはありません。';
  const total = items.reduce((n, i) => n + i.bytes, 0);
  const lines = [`片づけると ${mb(total)} 空きます`, ''];
  for (const i of items.slice(0, 20)) {
    lines.push(`  ${mb(i.bytes).padStart(7)}  ${i.path}`);
    lines.push(`           ${i.why}`);
  }
  if (items.length > 20) lines.push(`  …ほか ${items.length - 20} 件`);
  return lines.join('\n');
}

/** ファイルの頭だけを読む（大きな索引を全部読まない）。読めなければ空。 */
async function readHead(path: string, bytes: number): Promise<string> {
  try {
    const fh = await open(path, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      const { bytesRead } = await fh.read(buf, 0, bytes, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await fh.close();
    }
  } catch {
    return '';
  }
}
