/**
 * トークンをどう数えるかを、一箇所で決める。
 *
 * 決め方が会話の土台（session）の中にしか無いと、**点検（doctor）から見えない。**
 * 本物で数えているのか見積もりなのかは、窓の勘定の精度そのもので、
 * 見えないと、切れ方がおかしいときに「モデルが悪い」としか言えない。
 *
 * 決め方を二箇所に書くと、片方だけ直して食い違う。ここだけに書く。
 */
import { join } from 'node:path';
import { counterForGguf, type Counter } from '../agent/tokenizer.ts';
import { readGguf } from '../runtime/gguf.ts';
import { listGguf, chooseModel } from '../runtime/inproc.ts';
import { suitsHere } from '../runtime/large-model.ts';
import { MachineCache } from '../runtime/machine.ts';
import { reportedRam } from '../runtime/placement.ts';
import { planHere } from '../runtime/placement-machine.ts';
import { totalmem } from 'node:os';
import { modelsDir, modelPath, stateDir } from './home.ts';
import type { AasConfig } from '../config.ts';

export interface Counting {
  counter?: Counter;
  /** 数え方を取ったファイル。分かったときだけ。 */
  file?: string;
  /** 人に見せる一行。**見積もりに戻った理由まで言う。** */
  why: string;
}

/**
 * どう数えるかを決める。
 *
 * **当てずっぽうに一つ選ばない。**複数あって決められないときは見積もりに戻る。
 * 別のモデルの数え方で数えるくらいなら、粗いほうがまだ読める。
 */
export async function resolveCounting(config: AasConfig): Promise<Counting> {
  const rc = config.runtime ?? {};
  if (rc.kind !== 'inproc') {
    return { why: '見積もり（この中で読む道ではないので、語彙が分かりません）' };
  }
  const dir = rc.modelsDir ?? modelsDir();

  /*
   * どの GGUF を読むか。**土台と同じ決め方をする。**
   *
   * 決め方が二つあると、別のモデルの数え方で数えることになる。
   * 土台（画面の `#readyToThink`）は、手元に在る候補（candidates）、設定の名前（runtime.model）、
   * 機械に合うもの（`chooseModel`）の順で選ぶ。ここも同じ順で見る。
   * 手元に無い候補（クラウドのモデルや ollama の名前）は見ない。実際に読むファイルではない。
   */
  const found = await listGguf(dir).catch(() => []);
  const wanted = candidateOnDisk(config, found) ?? rc.model;
  let file = wanted ? found.find((m) => m.ref === wanted)?.ref : undefined;
  if (!file) {
    if (found.length === 1) file = found[0]!.ref;
    else if (found.length > 1) file = await pickForMachine(dir, found, wanted);
  }
  if (!file) return { why: '見積もり（GGUF がありません）' };

  const counter = await counterForGguf(modelPath(dir, file), readGguf);
  if (!counter) return { file, why: `見積もり（${file} の語彙を読めませんでした）` };
  return { counter, file, why: `本物（${file} に書いてある通りに数えます）` };
}

type Found = Awaited<ReturnType<typeof listGguf>>;

/** 候補のうち、手元に在る最初のもの（画面の `#candidateModel` と同じ見方）。候補は `provider名:モデル名` の形で並ぶ。 */
function candidateOnDisk(config: AasConfig, found: Found): string | undefined {
  const providerIds = new Set((config.providers ?? []).map((p) => p.id));
  for (const c of config.candidates ?? []) {
    const sep = c.indexOf(':');
    const ref = sep > 0 && providerIds.has(c.slice(0, sep)) ? c.slice(sep + 1) : c;
    if (found.some((m) => m.ref === ref)) return ref;
  }
  return undefined;
}

/**
 * 名前で決まらないときに、この機械で読むもの（画面の `#readyToThink` と同じ `chooseModel` の渡し方）。
 * 読む側の backend はここから訊けないので、GPU と VRAM は機械の検出結果（machine.json）で見る。
 */
async function pickForMachine(dir: string, found: Found, wanted: string | undefined): Promise<string | undefined> {
  const machine = await new MachineCache(join(stateDir(), 'machine.json')).get();
  const hasGpu = machine.gpuName !== undefined;
  const backend = hasGpu ? { gpu: machine.gpuName!, vramBytes: machine.vramBytes } : undefined;
  const fast = new Set<string>();
  // 名前の指定が在る（が手元に無い）ときは、画面も速いメモリの計画を使わない
  if (!wanted) {
    for (const m of found) {
      try {
        const { plan } = await planHere({
          modelsDir: dir, ref: m.ref, path: modelPath(dir, m.ref),
          ...(m.sizeBytes !== undefined ? { sizeBytes: m.sizeBytes } : {}), ...(backend ? { backend } : {}),
        });
        if (suitsHere(plan.fit, plan.possible)) fast.add(m.ref);
      } catch { /* 計画を立てられないものは、合うと言わない（画面と同じ） */ }
    }
  }
  return chooseModel(found, reportedRam(totalmem()), wanted, {
    hasGpu, ...(backend ? { vramBytes: backend.vramBytes } : {}), fast,
  })?.chosen.ref;
}
