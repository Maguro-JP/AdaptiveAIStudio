/**
 * 変えた試験を、配る形（bundle）の中でも回す。
 *
 * 作業場にしか無い物（`.github`・`installer`・`.claude` など）を開く試験は、作業場では通り、配る形の中でだけ落ちる。
 * 試験の読み取り（`test/source-only.ts`）が見つけるのは、道を文字列で書いた形だけで、道を変数で渡す形
 * （`join(root, needs)`）は、週に一度の回（CI の bundle / Windows）まで見つからなかった（帳簿の B-098。
 * その前の回も、同じ種類の落ち方で赤かった。B-022・B-048）。
 *
 * 配る形に組むのは 1 秒ほどで、回すのは変えた試験だけなので、push の手前の確かめ（`scripts/check.mjs`）で回す。
 * 全部の試験を配る形の中で回すのは `npm run check:bundle`（週に一度の回と、手で回すとき）。
 *
 *   node scripts/bundle-tests.mjs               main との分かれ目から変えた試験を、配る形の中で回す
 *   node scripts/bundle-tests.mjs take home     名前で選んで回す（`scripts/run-tests.mjs` と同じ選び方）
 *   node scripts/bundle-tests.mjs --all         全部を回す
 *   node scripts/bundle-tests.mjs --all --no-git  全部を、git の無い機械の見立てで回す
 *
 * 組む先は、リポジトリの外の一時の場所にする（`placeOutside`）。配った先は git の clone の中ではないので、
 * リポジトリの中（`dist/`）に組むと、試験が呼ぶ git が、囲んでいるリポジトリに答えてもらって通る
 * （`test/bundle-target.test.ts` が、そうして通っていた。帳簿の B-099）。
 *
 * 名前も `--all` も渡さない回（push の手前の確かめ）は、選んだ試験を、2 回回す。2 回目は、git の無い機械の見立て
 * （`deafGit`）で回す。配った先には git の無い機械も在り、一時のリポジトリを本物の git で作る試験は、飛ばす手
 * （`test/git-here.ts` の `onlyWithGit`）が無いと、そこで落ちる（帳簿の B-101。19 ファイルの 198 本が落ちた）。
 *
 * 選ぶ物（`pickTests`）:
 *   ・変えた試験（`test/*.test.ts`）
 *   ・変えた、試験の側の部品（`test/fake-server.ts` など）を、直にか、ほかの部品越しに読んでいる試験
 *   ・変えた見本（`test/fixtures/` の下）の名前が、中に出てくる試験
 *   ・変えた `scripts/` のファイルの名前が、中に出てくる試験
 *   ・`scripts/bundle.mjs`（配る形に入れる物の一覧）を変えたら、全部
 * `src/` だけの変更では、選ばない（製品のコードは、作業場にしか無い物を読まない。全部は `npm run check:bundle` が回す）。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

/** これより多く選ばれたら、名前を並べずに全部を回す（命令の行の長さを、Windows の上限に収める）。 */
export const MAX_PICKED = 200;

/**
 * 変えたファイルの並びから、配る形の中で回す試験を選ぶ。
 *
 * @param {readonly string[]} changed  変えたファイル。リポジトリの根からの道（`/` 区切り）。消したファイルは入れない
 * @param {readonly { name: string, text: string }[]} files  `test/` の直下に今在る `*.ts`（試験と部品）の名前と中身
 * @returns {{ all: boolean, names: string[] }} `all` なら全部。`names` は試験のファイルの名前（`take.test.ts` の形）で、名前の順
 */
export function pickTests(changed, files) {
  const isTest = (name) => name.endsWith('.test.ts');
  const tests = files.filter((f) => isTest(f.name));
  /** @type {Set<string>} */
  const picked = new Set();
  /** 中に、その名前が出てくる試験を選ぶ */
  const mentioning = (name) => {
    for (const t of tests) if (t.text.includes(name)) picked.add(t.name);
  };
  /** @type {Set<string>} 変えた部品。読んでいる側は、下で辿る */
  const parts = new Set();
  for (const path of changed) {
    // 配る形に入れる物の一覧が変わると、どの試験の前提も変わりうる
    if (path === 'scripts/bundle.mjs') return { all: true, names: [] };
    const [top, ...rest] = path.split('/');
    const name = rest.at(-1) ?? '';
    if (name === '') continue;
    if (top === 'test' && rest.length === 1) {
      if (!isTest(name)) parts.add(name);
      else if (tests.some((t) => t.name === name)) picked.add(name);
    } else if (top === 'test' && rest[0] === 'fixtures') mentioning(name);
    else if (top === 'scripts') mentioning(name);
  }
  // 部品を読んでいる側を辿る（部品が部品を読む形も）。読んでいるかは、`./名前` が中に出てくるかで見る
  const queue = [...parts];
  for (const part of queue) {
    for (const f of files) {
      if (f.name === part || !f.text.includes(`./${part}`)) continue;
      if (isTest(f.name)) picked.add(f.name);
      else if (!parts.has(f.name)) {
        parts.add(f.name);
        queue.push(f.name);
      }
    }
  }
  const names = [...picked].sort();
  return names.length > MAX_PICKED ? { all: true, names: [] } : { all: false, names };
}

/**
 * git がフックへ渡す、リポジトリを名指す env を外す。
 * 継いだままだと、リポジトリの外で git を呼んでも、名指されたリポジトリが答える。
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function withoutRepoEnv(env) {
  const out = { ...env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete out[key];
  return out;
}

/**
 * main との分かれ目から変えたファイル（コミットした分、まだコミットしていない分、git がまだ持っていない新しいファイル）。
 * 消したファイルは入れない。分かれ目が分からなければ（main を持っていない・git が動かない）undefined。
 *
 * @param {string} root
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[] | undefined}
 */
export function changedSinceMain(root, env = process.env) {
  /** git に訊く。訊けなければ undefined。 */
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
  };
  const base = ['origin/main', 'main'].map((ref) => git('merge-base', 'HEAD', ref)?.trim()).find(Boolean);
  if (!base) return undefined;
  const tracked = git('diff', '--name-only', '--diff-filter=ACMR', '-z', base, '--');
  const fresh = git('ls-files', '--others', '--exclude-standard', '-z');
  if (tracked === undefined || fresh === undefined) return undefined;
  return [...new Set([...tracked.split('\0'), ...fresh.split('\0')].filter(Boolean))].sort();
}

/**
 * その場所が、git の clone の中か（囲んでいるリポジトリが在るか）。git が無い・動かないなら、中ではない。
 *
 * @param {string} dir  今在るフォルダ
 * @param {NodeJS.ProcessEnv} [env]
 */
export function insideRepo(dir, env = process.env) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'],
      { cwd: dir, env: withoutRepoEnv(env), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
  } catch {
    return false;
  }
}

/**
 * 配る形を組む先を、リポジトリの外の一時の場所に取る。
 *
 * 作業場ごとに決まった名前にする（回すたびに増やさない。別の作業場の回とは、ぶつからない）。
 * 前の回の中身は消す。一時の場所が git の clone の中なら、確かめにならないので、取らずに理由を返す。
 *
 * @param {string} root  作業場の根
 * @param {string} name  何の確かめか（フォルダの名前の頭）
 * @param {{ tmp?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ ok: true, out: string } | { ok: false, why: string }}
 */
export function placeOutside(root, name, { tmp = tmpdir(), env = process.env } = {}) {
  // Windows の一時の場所は、短い名前（RUNNER~1）で渡ってくることが在る。配った先と同じ、長い名前の道にする
  const base = realpathSync.native(tmp);
  if (insideRepo(base, env)) {
    return { ok: false, why: `配る形を組む一時の場所（${base}）が、git の clone の中です。配った先は clone の中ではないので、ここに組むと確かめになりません。TMPDIR（Windows は TEMP）を、clone の外にしてください` };
  }
  const out = join(base, `${name}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  return { ok: true, out };
}

/**
 * git の無い機械の見立てに使う、答えない git を置いたフォルダを作る。Windows では作れない（undefined）。
 *
 * PATH の先頭に置くと、`git` は見つかるが、何もせずに終了コード 127 で終わる。本当に無い機械（起こせない）とは
 * 少し違うが、git が答えないことは同じで、git を使う試験が、飛ばす手を持っているかは、これで分かる。
 * Windows は、名前だけで起こせるのが .exe なので、台本を置いても git の代わりにならない。
 *
 * @param {string} box  今在る、一時のフォルダ
 * @returns {string | undefined}
 */
export function deafGit(box) {
  if (process.platform === 'win32') return undefined;
  const dir = join(box, 'no-git');
  mkdirSync(dir);
  writeFileSync(join(dir, 'git'), '#!/bin/sh\necho "git: git の無い機械の見立てです（scripts/bundle-tests.mjs）" >&2\nexit 127\n', { mode: 0o755 });
  return dir;
}

/**
 * ProgramData に見立てた場所に、取りかけのモデルに見立てたファイルを置く。置いた物の、名前と中身の一覧を返す。
 *
 * 取りかけ（`.gguf.part` と `.part.tag`）は、3 時間前の時刻にする。片付けは、1 時間より古い取りかけを消す。
 *
 * @param {string} dir  まだ無いフォルダ
 * @returns {Record<string, string>} 道（`dir` からの相対。区切りは `/`）から、中身へ
 */
export function plantProgramData(dir) {
  const models = join(dir, 'AdaptiveAIStudio', 'models');
  mkdirSync(models, { recursive: true });
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const kept = {};
  for (const [name, text] of [['kept-model.gguf', 'GGUF'], ['kept-big.gguf.part', 'part'], ['kept-big.gguf.part.tag', 'tag']]) {
    writeFileSync(join(models, name), text);
    utimesSync(join(models, name), old, old);
    kept[`AdaptiveAIStudio/models/${name}`] = text;
  }
  return kept;
}

/**
 * ProgramData に見立てた場所が、置いたときから変わった所。変わっていなければ、空。
 *
 * @param {string} dir
 * @param {Record<string, string>} kept  `plantProgramData` が返した一覧
 * @returns {string[]} 「消えた: 道」「変わった: 道」「増えた: 道」の並び
 */
export function programDataChanges(dir, kept) {
  const found = [];
  const walk = (at, rel) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(at, entry.name), next);
      else found.push(next);
    }
  };
  try { walk(dir, ''); } catch { return [`読めない: ${dir}`]; }
  // 並びは、名前の順に決める（フォルダの読める順は、ファイルシステムで変わる）
  found.sort();
  const out = [];
  for (const rel of Object.keys(kept).sort()) {
    if (!found.includes(rel)) out.push(`消えた: ${rel}`);
    else if (readFileSync(join(dir, rel), 'utf8') !== kept[rel]) out.push(`変わった: ${rel}`);
  }
  for (const rel of found) if (!(rel in kept)) out.push(`増えた: ${rel}`);
  return out;
}

/**
 * 配った先の機械に近い、扱いにくい道の名前。配る形と、試験の一時の場所を、この名前のフォルダの下に置く。
 *
 * 既定の入れ先は `C:\\Program Files`（空白が入る）で、利用者の名前に空白や全角が入る機械では、一時の場所の道にも入る。
 * 半角だけで空白の無い所に組んで回していた間は、道を引用符なしで命令に入れる試験と、一時の場所が半角だと決めている試験が、
 * push の手前を通って、配った先でだけ落ちた（帳簿の B-103）。
 *
 * Windows は、空白だけにする（既定の入れ先と同じ形）。全角の道を Windows で回すのは、まだ確かめていない。
 *
 * @param {NodeJS.Platform} [platform]
 */
export function awkwardName(platform = process.platform) {
  return platform === 'win32' ? 'Program Files' : '空白 と全角';
}

/**
 * 配る形に組んで、その中で、同梱の Node に試験を回させる。配る形も、試験の一時の場所も、`awkwardName` の道に置く。
 *
 * @param {string} root  作業場の根
 * @param {readonly string[]} names  回す試験の名前（空なら全部）
 * @param {{ quiet?: boolean, noGit?: boolean }} [opts]  quiet なら、出力を画面に流さずに返す。noGit なら、git の無い機械の見立てで回す
 * @returns {{ status: number, out: string, left?: string, skipped?: string, at?: { bundle: string, tmp: string } }} status が 0 なら通った。
 *   left は、消せずに残った、組んだ場所。skipped は、回さなかった訳（noGit を、見立てを作れない機械で頼まれたとき）。
 *   at は、配る形を組んだ場所と、試験に渡した一時の場所（どちらも、終わりに消してある）
 */
export function runInBundle(root, names, { quiet = false, noGit = false } = {}) {
  if (noGit && process.platform === 'win32') return { status: 0, out: '', skipped: 'Windows では、git の無い機械の見立てを作れません' };
  const base = realpathSync.native(tmpdir());
  if (insideRepo(base)) return { status: 1, out: `配る形を組む一時の場所（${base}）が、git の clone の中です。TMPDIR（Windows は TEMP）を、clone の外にしてください` };
  // 回ごとの場所に組んで、終わりに消す（並べて回しても、ぶつからない）
  const box = mkdtempSync(join(base, 'aas-bundle-tests-'));
  /** 組んだ場所を消す。Windows では、終わった直後のファイルを、ほかのプログラムが掴んでいることが在るので、少し待ってやり直す */
  const cleaned = (got) => {
    try {
      rmSync(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      return got;
    } catch {
      // 消せなくても、確かめの結果は変えない。残った場所を、呼ぶ側に言う
      return { ...got, left: box };
    }
  };
  const far = join(box, awkwardName());
  const out = join(far, 'bundle');
  const tmp = join(far, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const at = { bundle: out, tmp };
  const built = spawnSync(process.execPath, [join(root, 'scripts', 'bundle.mjs'), '--node-here', '--out', out], { cwd: root, encoding: 'utf8' });
  if (built.status !== 0) return cleaned({ status: built.status ?? 1, out: `配る形に組めませんでした:\n${built.stdout}${built.stderr}`, at });
  // 同梱した Node を使う（`scripts/check-bundle.mjs` と同じ。入れた側の Node では、配った先の形にならない）
  const node = join(out, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  const app = join(out, 'app');
  const env = withoutRepoEnv(process.env);
  // 試験の中から呼ばれたときの合図（NODE_TEST_CONTEXT）も継がない。継ぐと、中の回は親へ報告する形になり、落ちても 0 で終わる
  delete env.NODE_TEST_CONTEXT;
  // 試験の一時の場所も、同じ形の道にする（走らせ役は、ここの下に、回ごとの場所を作る）
  env.TMPDIR = tmp; env.TMP = tmp; env.TEMP = tmp;
  /*
   * 使っている人の ProgramData に見立てた場所。半角の道に置いて、中に、取りかけのモデルに見立てたファイルを置く。
   * 根に全角が混ざると、製品は、モデルだけを ProgramData の下へ逃がす。試験が、ここを読み書きしたら、使っている人の機械では、
   * 本物のモデルの保存先を読み書きしている（帳簿の B-104。走らせ役が、試験には渡さない）。回のあとに、変わっていないことを見る
   */
  const programData = join(box, 'ProgramData');
  const kept = plantProgramData(programData);
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'programdata') delete env[key];
  env.ProgramData = programData;
  // 中の試験が、ここから起こされたと分かる合図（`test/bundle-tests.test.ts` が、道の形を中から確かめる）
  env.AAS_AWKWARD_PLACE = '1';
  const deaf = noGit ? deafGit(box) : undefined;
  if (deaf) env.PATH = `${deaf}${delimiter}${env.PATH ?? ''}`;
  // 出力を受け取る形では、試験の出力が既定の上限（1MB）を超えると、途中で打ち切られて落ちたことになる。上限を広げる
  const ran = spawnSync(node, [join(app, 'scripts', 'run-tests.mjs'), ...names],
    { cwd: app, env, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit', maxBuffer: 256 * 1024 * 1024 });
  const touched = programDataChanges(programData, kept);
  if (touched.length > 0) {
    const why = `\n試験が、ProgramData に見立てた場所を読み書きしました（使っている人の機械では、本物のモデルの保存先です）:\n${touched.map((t) => `  ${t}`).join('\n')}\n`;
    return cleaned({ status: ran.status || 1, out: `${quiet ? `${ran.stdout}${ran.stderr}` : ''}${why}`, at });
  }
  return cleaned({ status: ran.status ?? 1, out: quiet ? `${ran.stdout}${ran.stderr}` : '', at });
}

/** 何を回すかを言って、回す。終わりの符号を返す。 */
function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  let names = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const onlyNoGit = process.argv.includes('--no-git');
  // 名前も --all も渡さない回は、git の在る形と、無い機械の見立ての、両方で回す
  const both = !onlyNoGit && names.length === 0 && !process.argv.includes('--all');
  if (process.argv.includes('--all')) {
    names = [];
    console.log('（全部を回します）');
  } else if (names.length === 0) {
    if (!existsSync(join(root, '.git'))) {
      console.log('（飛ばします: ここは git の clone ではありません。配る形の中なら、全部の試験が、もう配る形の中で回っています）');
      return 0;
    }
    const changed = changedSinceMain(root);
    const files = readdirSync(join(root, 'test')).filter((n) => n.endsWith('.ts'))
      .map((name) => ({ name, text: readFileSync(join(root, 'test', name), 'utf8') }));
    // 分かれ目が分からないときは、選べないので、全部を回す（確かめる側に倒す）
    const picked = changed === undefined ? { all: true, names: [] } : pickTests(changed, files);
    if (!picked.all && picked.names.length === 0) {
      console.log('（回す物は在りません: main との分かれ目から、試験も、試験が読む部品・見本・scripts も変えていません）');
      return 0;
    }
    names = picked.names;
    if (changed === undefined) console.log('（main との分かれ目が分からないので、全部を回します）');
    else if (picked.all) console.log('（配る形に入れる物の一覧か、多くの試験に関わる所を変えたので、全部を回します）');
    else console.log(`（${names.length} 本: ${names.map((n) => n.replace(/\.test\.ts$/, '')).join(', ')}）`);
  }
  /** 回して、言うことを言う。終わりの符号を返す */
  const pass = (noGit) => {
    const got = runInBundle(root, names, { noGit });
    if (got.skipped) console.log(`（飛ばします: ${got.skipped}）`);
    if (got.out) console.error(got.out);
    if (got.left) console.error(`組んだ配る形を消せませんでした。一時の場所に残っています: ${got.left}`);
    if (got.status !== 0) {
      console.error(noGit
        ? '\ngit の無い機械の見立てで、試験が落ちました。git を使う試験（か、それを囲む describe）には、test/git-here.ts の onlyWithGit を付けます'
        : '\n配る形の中で、試験が落ちました。作業場にしか無い物を開く試験は、bundle の中で飛ばす手を付けます（test/source-only.test.ts の頭の説明）。\n'
          + `配る形と、試験の一時の場所は、「${awkwardName()}」のフォルダの下に在ります。道を命令の文字列に入れる試験は、引用符で囲むか、空白を \\ で外します`);
    }
    return got.status;
  };
  if (onlyNoGit) return pass(true);
  const first = pass(false);
  if (first !== 0 || !both) return first;
  console.log('\n== 同じ試験を、git の無い機械の見立てでも回す');
  return pass(true);
}

if (isMain(import.meta.url)) process.exit(main());
