/**
 * 困ったときに送るものを、一つのファイルにまとめる。
 *
 * ここまで、診断の結果・テストの結果・本体の記録・設定は別々の場所にあり、
 * 利用者が画面から文字を拾ったり、ファイルを何枚も送ったりしていた
 * （実際に doctor の記録を 10 枚以上送ってもらうことになった）。
 * 不具合の報告に要るものは決まっている。版・機械・設定（トークンは名前だけ）・
 * モデル・doctor・直近の記録・直近の点検の結果。**押したら一つ出る**。
 *
 * 使い方: node src/cli/report.ts   （画面の 診断 → 「ここまでの記録を一つにまとめる」から）
 */
import { StringDecoder } from 'node:string_decoder';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cpus, totalmem, platform, arch, release } from 'node:os';
import { currentVersion, describeVersion } from '../core/version.ts';
import { REPORT_NAME, reportOrder } from '../runtime/cleanup.ts';
import { aasHome, stateDir, productRoot, modelsDir } from '../core/home.ts';
import { configPath, loadConfig } from '../config.ts';
import { listGguf } from '../runtime/inproc.ts';
import { saveReport, tellWhereItWent, plain } from './report-file.ts';
import { needsStripFlag } from '../core/node-flags.ts';

import { redactSecrets } from '../core/redact.ts';

const say = (line = ''): void => { console.log(line); };

export { redactSecrets } from '../core/redact.ts';

async function tailOf(path: string, lines: number): Promise<string> {
  const text = await readFile(path, 'utf8').catch(() => '');
  if (!text) return '（無し）';
  const all = text.replace(/\n$/, '').split('\n');
  const cut = all.slice(-lines);
  return (all.length > lines ? `（先頭 ${all.length - lines} 行は省きました）\n` : '') + cut.join('\n');
}

/**
 * 直近の doctor は、新しければ使い回す。
 *
 * doctor は実機で 1〜2 分かかる。サポート用レポートを押すたびに回すと、
 * その間ずっと待たせる。直近に回した結果が新しければ、それを使う。
 * 古ければ回す（機械の様子が変わっているかもしれないので）。
 */
export const DOCTOR_REUSE_MS = 10 * 60_000;

async function recentDoctor(
  dirs: string[], maxAgeMs: number, now = Date.now(),
): Promise<{ text: string; ageMs: number; file: string } | undefined> {
  let best: { file: string; mtime: number } | undefined;
  for (const dir of dirs) {
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const f of names) {
      // doctor-YYYYMMDD-HHMM.txt（同じ分なら -N 付き）。自分（report-）や他の点検は見ない。
      if (REPORT_NAME.exec(f)?.[1] !== 'doctor') continue;
      const at = join(dir, f);
      const st = await stat(at).catch(() => undefined);
      if (!st) continue;
      // 時刻が今より大きく先の結果（機械の時計が進んでいた間に残した）は、いつの結果か分からないので、数えない。数えると、時計が追いつくまで
      // 新しいと見て使い回し、「-N 分前」と出していた。少しだけ先の時刻（置いた先の時計のずれ、時刻の丸め）は、今の結果として数える
      if (st.mtimeMs - now > maxAgeMs) continue;
      if (!best || st.mtimeMs > best.mtime) best = { file: at, mtime: st.mtimeMs };
    }
  }
  if (!best) return undefined;
  const ageMs = Math.max(0, now - best.mtime);
  if (ageMs > maxAgeMs) return undefined;
  const text = await readFile(best.file, 'utf8').catch(() => undefined);
  return text === undefined ? undefined : { text, ageMs, file: best.file };
}

/** 直近の点検の結果。reports/ の中で、名前ごとにいちばん新しいもの。 */
async function latestReports(dir: string): Promise<{ name: string; file: string }[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const newest = new Map<string, string>();
  for (const f of names.filter((n) => n.endsWith('.txt')).sort(reportOrder)) {
    const name = REPORT_NAME.exec(f)?.[1] ?? f.replace(/\.txt$/, '');
    newest.set(name, f); // 古い順に並べたので、後のものが残る
  }
  return [...newest.entries()].map(([name, file]) => ({ name, file: join(dir, file) }));
}

/** doctor をその場で回す。時間がかかるので、進み具合は流す。 */
function runDoctor(root: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const flags = needsStripFlag(process.versions.node) ? ['--experimental-strip-types'] : [];
    const child = spawn(process.execPath, [...flags, '--no-warnings', join(root, 'src', 'cli', 'doctor.ts')], {
      cwd: root, env: { ...env, NO_COLOR: '1' },
    });
    let out = '';
    // 塊の境目で割れた多バイト文字を壊さない（塊ごとに utf8 で読んでいたので、日本語が U+FFFD に化けることがあった）。出口ごとに一つずつ持つ
    const take = (decoder: StringDecoder) => (b: Buffer) => { out += decoder.write(b); process.stdout.write(b); };
    const outDec = new StringDecoder('utf8');
    const errDec = new StringDecoder('utf8');
    child.stdout?.on('data', take(outDec));
    child.stderr?.on('data', take(errDec));
    const timer = setTimeout(() => { child.kill(); out += `\n（${Math.round(timeoutMs / 1000)} 秒で打ち切りました）\n`; }, timeoutMs);
    child.on('close', () => { clearTimeout(timer); out += outDec.end() + errDec.end(); resolve(plain(out)); });
    child.on('error', (e) => { clearTimeout(timer); resolve(`${out}\n（doctor を起こせませんでした: ${e.message}）`); });
  });
}

export async function buildReport(opts: {
  root: string; state: string; home: string; models: string;
  doctor?: (root: string) => Promise<string>;
  /** 直近の doctor をどれだけ古くまで使い回すか。既定 `DOCTOR_REUSE_MS`。 */
  doctorMaxAgeMs?: number;
  /**
   * 進み具合を言う先。既定は標準出力。試験では黙らせる（node の試験の受け口は子の標準出力を記録の道として
   * 読むので、割り込んだ行で壊れた。2026-09-24 と 09-26 の check:bundle）。
   */
  say?: (line: string) => void;
}): Promise<string> {
  const tell = opts.say ?? say;
  const parts: string[] = [];
  /*
   * **どの節も、出す前に伏せる。**設定だけ伏せていたが、記録（`ui.log`）や
   * 点検の出力にもトークンが出うる（見出しを丸ごと出した行、外のツールのエラー）。
   * 出す所を一本にして、そこで通す。
   */
  const section = (title: string, body: string) => {
    parts.push(`## ${title}`, '', redactSecrets(body).trimEnd(), '');
  };

  const v = await currentVersion().catch(() => undefined);
  section('版', [
    `版: ${v ? describeVersion(v) : '（読めませんでした）'}`,
    `Node: ${process.version}`,
    `OS: ${platform()} ${release()} ${arch()}`,
    `CPU: ${cpus().length} 本 / RAM ${(totalmem() / 1024 ** 3).toFixed(1)} GB`,
    `program: ${opts.root}`,
    `home: ${opts.home}`,
  ].join('\n'));

  const machine = await readFile(join(opts.state, 'machine.json'), 'utf8').catch(() => '（無し）');
  section('機械（machine.json）', machine);

  const cfgAt = configPath();
  const cfg = await readFile(cfgAt, 'utf8').catch(() => '（無し。既定のまま）');
  section(`設定（${cfgAt}）`, redactSecrets(cfg));

  const models = await listGguf(opts.models).catch(() => []);
  section(`モデル（${opts.models}）`, models.length
    ? models.map((m) => `${m.ref}  ${((m.sizeBytes ?? 0) / 1024 ** 3).toFixed(2)} GB`).join('\n')
    : '（GGUF はありません）');

  // 直近の doctor が新しければ、使い回す（毎回 1〜2 分待たせない）。
  const reuseMs = opts.doctorMaxAgeMs ?? DOCTOR_REUSE_MS;
  const cached = await recentDoctor([join(opts.state, 'reports'), opts.state], reuseMs);
  let doctorBody: string;
  if (cached) {
    const min = Math.round(cached.ageMs / 60_000);
    tell(`… 直近の doctor（${min} 分前）を使い回します（押してすぐ出すため）`);
    doctorBody = `直近の doctor（${min} 分前・${cached.file}）を使い回しました。`
      + '押してすぐ出すため、その場では回していません。'
      + '新しく見たいときは、診断 → 「この環境を見てもらう」を回してから、もう一度作ってください。'
      + `\n\n${cached.text}`;
  } else {
    tell('… doctor を回します（この機械では 1〜2 分かかります）');
    const out = await (opts.doctor ?? ((root) => runDoctor(root, { ...process.env, AAS_REPORT_DIR: join(opts.state, 'reports') }, 240_000)))(opts.root);
    doctorBody = `その場で doctor を回しました。\n\n${out}`;
  }
  section('doctor', doctorBody);

  section('直近の記録（logs/ui.log の末尾）', await tailOf(join(opts.state, 'logs', 'ui.log'), 400));
  // 設定で場所を変えていれば、そちらを読む（既定の場所だけを見ていたので、変えた人の報告は「無し」になっていた）
  let auditAt = join(opts.state, 'audit.jsonl');
  try {
    // メモ帳で保存した設定は先頭に BOM が付く（本体の読み込みと同じく取ってから読む）
    const set = (JSON.parse(cfg.replace(/^\uFEFF/, '')) as { harness?: { auditLog?: unknown } }).harness?.auditLog;
    if (typeof set === 'string' && set !== '') auditAt = set;
  } catch { /* 設定が無い・読めない。既定の場所 */ }
  section(`直近の操作（${auditAt} の末尾）`, await tailOf(auditAt, 50));

  const reports = await latestReports(join(opts.state, 'reports'));
  for (const r of reports) {
    if (r.name === 'report' || r.name === 'doctor') continue; // 自分自身と、いま回した doctor
    const st = await stat(r.file).catch(() => undefined);
    section(`直近の点検: ${r.name}（${r.file}${st ? `、${st.mtime.toISOString()}` : ''}）`, await tailOf(r.file, 400));
  }
  if (reports.length === 0) section('直近の点検', '（まだ回していません）');

  return ['AdaptiveAIStudio — 困ったときの報告', '', ...parts].join('\n');
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && (process.argv[1] === here || process.argv[1].endsWith('report.ts'))) {
  const root = productRoot();
  const state = stateDir();
  say('AdaptiveAIStudio — 困ったときの報告をまとめます');
  say();
  // 保存先は設定で変えたものを見る（画面の報告と同じ。既定の場所を見て「GGUF はありません」と言い、同じ報告の doctor と食い違っていた）
  let models = modelsDir();
  try { models = loadConfig().config.runtime?.modelsDir ?? models; } catch { /* 設定が壊れているなら既定の場所を見る（壊れていることは doctor が言う） */ }
  const body = await buildReport({ root: join(root, ...(await stat(join(root, 'app', 'src')).then(() => ['app']).catch(() => []))), state, home: aasHome(), models });
  say();
  for (const line of tellWhereItWent(await saveReport('report', body, [join(state, 'reports'), state, root]))) say(`  ${line}`);
  say();
}
