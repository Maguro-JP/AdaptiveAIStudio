// アプリの絵柄: ico は置いてある PNG を詰めたもので、画面と setup.exe が同じ絵柄を指すこと
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error 型の無い .mjs
import { build, SIZES } from '../scripts/make-icon.mjs';
import { cleanup, tempDir } from './tmp.ts';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const at = (rel: string) => join(root, rel);

/**
 * installer は bundle に入らない（作業場にしか無い）。在るかで決めず、bundle であること（一つ上に `.portable`）か、
 * git の clone でないことで決める（在るかで決めると、消したとき黙って飛ぶ）。
 */
const inBundle = existsSync(join(root, '..', '.portable')) || !existsSync(join(root, '.git'));
const sourceOnly = inBundle ? { skip: 'installer は作業場にしか無いので、bundle では確かめられません' } : {};

test('置いてある ico は installer/icon の PNG を詰めたものと同じ', sourceOnly, () => {
  assert.deepEqual(readFileSync(at('installer/AdaptiveAIStudio.ico')), build(root));
});

test('ico の大きさはどれも PNG で、書かれた大きさと中身の大きさが合う', sourceOnly, () => {
  const b = readFileSync(at('installer/AdaptiveAIStudio.ico'));
  assert.equal(b.readUInt16LE(4), SIZES.length);
  SIZES.forEach((size: number, k: number) => {
    const off = b.readUInt32LE(6 + 16 * k + 12);
    assert.equal(b.subarray(off, off + 4).toString('latin1'), '\x89PNG');
    assert.equal(b.readUInt32BE(off + 16), size);
    assert.equal(b.readUInt32BE(off + 20), size);
  });
});

test('画面と setup.exe が同じ絵柄を指している', sourceOnly, () => {
  assert.match(readFileSync(at('src/ui/web/index.html'), 'utf8'), /<link rel="icon"[^>]*href="icon\.png"/);
  assert.deepEqual(readFileSync(at('src/ui/web/icon.png')), readFileSync(at('installer/icon/256.png')));
  const nsi = readFileSync(at('installer/AdaptiveAIStudio.nsi'), 'utf8');
  assert.match(nsi, /^Icon "\$\{APP\}\.ico"/m);
  assert.match(nsi, /CreateShortcut "\$DESKTOP\\\$\{APP\}\.lnk" .* "\$INSTDIR\\\$\{APP\}\.ico"/);
});

// ---------------------------------------------------------------------------
// setup.exe のアイコン。MUI2 は最初の MUI_PAGE を挿入するときに Icon と UninstallIcon を
// MUI_ICON と MUI_UNICON で書き直し、定義が無ければ NSIS の既定のアイコンを入れる
// （NSIS の Contrib/Modern UI 2/Interface.nsh）。Icon "${APP}.ico" だけを書いていた間、
// 組んだ setup.exe と Uninstall.exe は既定のアイコン（modern-install.ico と modern-uninstall.ico）だった。
// 上の試験は Icon の行を見ていたので、それを見逃した。ここでは順番と、組んだ後のアイコンを見る。
// ---------------------------------------------------------------------------

const readNsi = () => readFileSync(at('installer/AdaptiveAIStudio.nsi'), 'utf8');

/** コメント（; と # で始まる行、/* と *\/ の間）と空行を除いた行。 */
function nsiLines(text: string): string[] {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith(';') && !l.startsWith('#'));
}

/** MUI_ICON と MUI_UNICON が ${APP}.ico を指し、最初の MUI_PAGE（と MUI_UNPAGE）より前にあること。 */
function assertIconBeforePages(nsi: string): void {
  const lines = nsiLines(nsi);
  assert.match(nsi, /^!define\s+APP\s+"AdaptiveAIStudio"\s*$/m, '${APP}.ico が installer/AdaptiveAIStudio.ico を指さない');
  const firstPage = lines.findIndex((l) => /^!insertmacro\s+MUI_(UN)?PAGE_/.test(l));
  assert.ok(firstPage >= 0, 'MUI のページの挿入が見つからない');
  for (const name of ['MUI_ICON', 'MUI_UNICON']) {
    const defined = lines.findIndex((l) => new RegExp(`^!define\\s+${name}\\s+"\\$\\{APP\\}\\.ico"$`).test(l));
    assert.ok(defined >= 0, `${name} が "\${APP}.ico" で定義されていない（MUI2 が既定のアイコンを入れる）`);
    assert.ok(defined < firstPage, `${name} が最初の MUI のページより後にある（MUI2 が既定のアイコンを入れたあと）: ${lines[firstPage]}`);
    assert.ok(!lines.some((l) => new RegExp(`^!undef\\s+${name}$`).test(l)), `${name} を !undef している`);
  }
  // アイコンを決める行は、どれも同じファイルを指す（別のアイコンが後から勝たない）
  for (const l of lines.filter((x) => /^(Icon|UninstallIcon|!define\s+MUI_(UN)?ICON)\s/.test(x))) {
    assert.match(l, /\s"\$\{APP\}\.ico"$/, `別のアイコンを指している: ${l}`);
  }
}

/** PE の資源から、最初の group_icon（種類 14）に並ぶアイコン（種類 3）のバイト列を取り出す。 */
function exeIconImages(exe: Buffer): Buffer[] {
  const pe = exe.readUInt32LE(0x3c);
  assert.equal(exe.subarray(pe, pe + 4).toString('latin1'), 'PE\0\0', 'PE ではない');
  const sections = exe.readUInt16LE(pe + 6);
  const opt = pe + 24;
  const dataDirs = opt + (exe.readUInt16LE(opt) === 0x20b ? 112 : 96);
  const table = opt + exe.readUInt16LE(pe + 20);
  const offset = (rva: number): number => {
    for (let k = 0; k < sections; k++) {
      const s = table + 40 * k;
      const va = exe.readUInt32LE(s + 12);
      const size = Math.max(exe.readUInt32LE(s + 8), exe.readUInt32LE(s + 16));
      if (rva >= va && rva < va + size) return rva - va + exe.readUInt32LE(s + 20);
    }
    throw new Error(`RVA ${rva} がどの節にも無い`);
  };
  const base = offset(exe.readUInt32LE(dataDirs + 8 * 2)); // 2 番目の data directory が資源
  const entries = (dir: number) => {
    const n = exe.readUInt16LE(base + dir + 12) + exe.readUInt16LE(base + dir + 14);
    return Array.from({ length: n }, (_, k) => ({
      id: exe.readUInt32LE(base + dir + 16 + 8 * k),
      to: exe.readUInt32LE(base + dir + 16 + 8 * k + 4) & 0x7fffffff,
    }));
  };
  // 種類 → 名前 → 言語 → 中身。言語は最初のもの
  const resource = (type: number, name?: number): Buffer => {
    const t = entries(0).find((e) => e.id === type);
    assert.ok(t, `資源の種類 ${type} が無い`);
    const n = entries(t.to).find((e) => name === undefined || e.id === name);
    assert.ok(n, `資源 ${type}/${name} が無い`);
    const lang = entries(n.to)[0];
    assert.ok(lang, `資源 ${type}/${name} に中身が無い`);
    const start = offset(exe.readUInt32LE(base + lang.to));
    return exe.subarray(start, start + exe.readUInt32LE(base + lang.to + 4));
  };
  const group = resource(14);
  // GRPICONDIR は 6 バイト、続く 1 件は 14 バイト。8 バイト目からアイコンの長さ（4）、12 バイト目からアイコンの番号（2）。
  // NSIS は Uninstall.exe のアイコンを後から書き込めるよう、アイコン（種類 3）の枠を大きく取ることがある。
  // 枠の後ろの詰め物まで比べないよう、group_icon に書かれた長さで切る。
  return Array.from({ length: group.readUInt16LE(4) }, (_, k) => {
    const length = group.readUInt32LE(6 + 14 * k + 8);
    const image = resource(3, group.readUInt16LE(6 + 14 * k + 12));
    assert.ok(image.length >= length, `アイコンの枠（${image.length}）が group_icon の長さ（${length}）より短い`);
    return image.subarray(0, length);
  });
}

/** .ico の中のアイコンのバイト列。 */
function icoImages(ico: Buffer): Buffer[] {
  return Array.from({ length: ico.readUInt16LE(4) }, (_, k) => {
    const size = ico.readUInt32LE(6 + 16 * k + 8);
    const start = ico.readUInt32LE(6 + 16 * k + 12);
    return ico.subarray(start, start + size);
  });
}

/** 比べやすいよう、アイコンごとに大きさと指紋にして並べる。 */
const prints = (images: Buffer[]) =>
  images.map((b) => `${b.length}:${createHash('sha256').update(b).digest('hex').slice(0, 16)}`).sort();

function hasMakensis(): boolean {
  try { execFileSync('makensis', ['-VERSION'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('MUI_ICON と MUI_UNICON は ${APP}.ico を指し、最初の MUI のページより前にある', sourceOnly, () => {
  assertIconBeforePages(readNsi());
});

test('ショートカットとコントロールパネルの表示は、入れた ${APP}.ico を指す', sourceOnly, () => {
  const nsi = readNsi();
  assert.match(nsi, /^\s*File "\$\{APP\}\.ico"\s*$/m);
  assert.match(nsi, /CreateShortcut "\$SMPROGRAMS\\\$\{APP\}\\\$\{APP\}\.lnk" .* "\$INSTDIR\\\$\{APP\}\.ico"/);
  assert.match(nsi, /WriteRegStr\s+HKLM\s+"\$\{UNINST\}"\s+"DisplayIcon"\s+"\$INSTDIR\\\$\{APP\}\.ico"/);
  // アンインストールのショートカットは Uninstall.exe のアイコンを使う（下の試験が Uninstall.exe のアイコンを見る）
  assert.match(nsi, /CreateShortcut "\$SMPROGRAMS\\\$\{APP\}\\[^"]+\.lnk" "\$INSTDIR\\Uninstall\.exe"\s*$/m);
});

test('組んだ setup.exe と Uninstall.exe のアイコンは installer/AdaptiveAIStudio.ico と同じ（makensis がある所で組む）', sourceOnly, async (t) => {
  // makensis の無い所では、順番の確かめで通る。ある所では release.yml と同じ形で組み、中のアイコンを比べる
  assertIconBeforePages(readNsi());
  if (!hasMakensis()) {
    t.diagnostic('makensis が無いので、組んだ後のアイコンは比べていない（.nsi の順番だけを見た）');
    return;
  }
  const dir = await tempDir('aas-icon-');
  try {
    const inst = join(dir, 'installer');
    mkdirSync(join(inst, 'payload'), { recursive: true });
    copyFileSync(at('installer/AdaptiveAIStudio.nsi'), join(inst, 'AdaptiveAIStudio.nsi'));
    copyFileSync(at('installer/AdaptiveAIStudio.ico'), join(inst, 'AdaptiveAIStudio.ico'));
    writeFileSync(join(inst, 'payload', 'README.txt'), 'icon test\n');
    // Uninstall.exe は入れるときに書かれる。組む途中の本物を !uninstfinalize で写し取る
    const copy = join(dir, 'copy.mjs');
    writeFileSync(copy, "import { copyFileSync } from 'node:fs';\ncopyFileSync(process.argv[2], process.argv[3]);\n");
    const uninstall = join(dir, 'Uninstall.exe');
    try {
      // release.yml と同じく、根から -DVERSION=... installer/AdaptiveAIStudio.nsi で組む。
      // release.yml は Linux で組み、Linux の makensis は BOM の無い台本を UTF-8 で読む。
      // Windows の makensis は ACP で読むので、-INPUTCHARSET UTF8 で同じ読み方にそろえる
      execFileSync('makensis', [
        '-V2', '-INPUTCHARSET', 'UTF8', '-DVERSION=0.0.0-icon-test',
        `-X!uninstfinalize '"${process.execPath}" "${copy}" "%1" "${uninstall}"'`,
        join('installer', 'AdaptiveAIStudio.nsi'),
      ], { cwd: dir, stdio: 'pipe' });
    } catch (e) {
      const err = e as { stdout?: Buffer; stderr?: Buffer };
      assert.fail(`makensis が落ちた:\n${err.stdout?.toString() ?? ''}${err.stderr?.toString() ?? ''}`);
    }
    const want = prints(icoImages(readFileSync(at('installer/AdaptiveAIStudio.ico'))));
    assert.deepEqual(prints(exeIconImages(readFileSync(join(inst, 'AdaptiveAIStudio-Setup.exe')))), want, 'setup.exe のアイコンが installer の ico と違う');
    assert.deepEqual(prints(exeIconImages(readFileSync(uninstall))), want, 'Uninstall.exe のアイコンが installer の ico と違う');
    t.diagnostic(`setup.exe と Uninstall.exe のアイコン ${want.length} 枚が installer の ico と同じ`);
  } finally {
    await cleanup(dir);
  }
});
