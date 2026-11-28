/**
 * aas clean — 溜まったものを片づける。
 *
 * 既定では**見せるだけ**。消すのは --yes を付けたときだけ。
 * 消える物を見ないまま消させると、次に何かが無くなったときに
 * この道具を疑うことになる。
 */
import { findRemovable, remove, describe, mb } from '../runtime/cleanup.ts';
import { PINNED_TAG } from '../runtime/llama-release.ts';
import { c } from './colors.ts';
import { how } from './how.ts';
import { loadConfig } from '../config.ts';
import { savedModelsDir } from '../ui/settings.ts';
import { extensionDataDir, listExtensions } from '../extensions/registry.ts';
import { join } from 'node:path';
import { FEED_CACHE_FILE } from '../extensions/ideas/feeds.ts';

// 取ってくる側が落とす先も見る（設定の runtime.modelsDir と、画面で選んだ保存先）。設定が読めなくても、既定の保存先だけで片づけは進める
const modelsDirs: string[] = [];
// 切ってある拡張機能のデータも挙げる。設定が読めなければ挙げない（入っているかが分からないものを、消す一覧に出さない）
let offExtensions: Array<{ name: string; dir: string }> = [];
// 入っている拡張機能の、取り直せるキャッシュ（アイデアのフィード。docs/IDEAS-DESIGN.md）
let caches: Array<{ name: string; path: string }> = [];
try {
  const config = loadConfig().config;
  const dir = config.runtime?.modelsDir;
  if (dir) modelsDirs.push(dir);
  offExtensions = listExtensions(config).filter((e) => !e.enabled).map((e) => ({ name: e.name, dir: extensionDataDir(e.id) }));
  caches = listExtensions(config).filter((e) => e.enabled && e.id === 'ideas')
    .map((e) => ({ name: `「${e.name}」のフィードから取った見出し`, path: join(extensionDataDir(e.id), FEED_CACHE_FILE) }));
} catch { /* 設定が壊れていても片づけは止めない（壊れていることは doctor が言う） */ }
modelsDirs.push(await savedModelsDir().catch(() => ''));
const items = await findRemovable({ keepTag: PINNED_TAG, modelsDirs: modelsDirs.filter(Boolean), offExtensions, caches });

console.log(c.cyan('AdaptiveAIStudio') + c.dim(' — clean\n'));
console.log(describe(items));

if (items.length === 0) process.exit(0);

if (!process.argv.includes('--yes')) {
  console.log('');
  // **打てる形で言う。**配った形に npm は無いので、入口の呼び方で出す。
  console.log(c.dim(`  消すときは --yes を付けてください:  ${how('clean', '--yes')}`));
  process.exit(0);
}

console.log('');
const { freed, failed } = await remove(items);
console.log(c.green(`  ${mb(freed)} 空けました`));
for (const f of failed) {
  console.log(c.yellow(`  消せませんでした（使用中かもしれません）: ${f}`));
}
// 消せなかったものがあれば、失敗として返す（呼んだ側が「片づいた」と受け取らないように）
if (failed.length > 0) process.exitCode = 1;
