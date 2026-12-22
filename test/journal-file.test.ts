/**
 * 暇の実績（`idle.json`）と当番の記録（`duties.json`）を、読めないときに空で上書きしない・途中で落ちても半分にしない。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, readdir, mkdir, rm, lstat, symlink, open } from 'node:fs/promises';
import { statSync, type Stats } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
import { readJournal, loadJournal, saveJournal, saveMerged, writeWhole, wayToSave, wayToSaveAt } from '../src/core/journal-file.ts';
import { IdleScheduler } from '../src/harness/idle.ts';
import { BUILTIN_IDLE_MODES } from '../src/harness/idle-modes.ts';
import { DutyRoster } from '../src/harness/duties.ts';
import { BUILTIN_DUTIES } from '../src/harness/builtin-duties.ts';
import { loadJournals, saveJournals } from '../src/core/journals.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';

const busy = (code: string) => async (): Promise<string> => {
  throw Object.assign(new Error(code), { code });
};
const idle = () => new IdleScheduler(BUILTIN_IDLE_MODES, { perHour: 12, minGapMs: 600_000, maxPerChange: 2 });
const MODE = BUILTIN_IDLE_MODES[0]!.id;
const stat = (runs: number, lastRunAt?: number) =>
  ({ mode: MODE, runs, produced: runs, accepted: 0, rejected: 0, spent: runs, ...(lastRunAt ? { lastRunAt } : {}) });

describe('読む', () => {
  test('無いのは missing、在って読めないのは unreadable（EACCES）', async () => {
    const dir = await tempDir('aas-journal-');
    assert.equal((await readJournal(join(dir, 'none.json'))).kind, 'missing');
    assert.equal((await readJournal(join(dir, 'x.json'), { read: busy('EACCES') })).kind, 'unreadable');
  });

  test('**EBUSY が続くのは読めない扱い、途中で読めれば値**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'x.json');
    assert.equal((await readJournal(path, { read: busy('EBUSY') })).kind, 'unreadable');
    let n = 0;
    const r = await readJournal(path, { read: async () => { if (n++ < 2) throw Object.assign(new Error('b'), { code: 'EBUSY' }); return '﻿[1]'; } });
    assert.deepEqual(r, { kind: 'value', value: [1] });
  });

  test('**壊れた JSON は脇へ移して空で始める。移せなければ読めない扱い**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    await writeFile(path, '[{"mode":');
    assert.equal((await readJournal(path)).kind, 'missing');
    const names = await readdir(dir);
    assert.ok(names.some((n) => n.startsWith('idle.json.broken-')), names.join(','));
    assert.equal(await readFile(join(dir, names.find((n) => n.startsWith('idle.json.broken-'))!), 'utf8'), '[{"mode":');

    await writeFile(path, '[{"mode":');
    assert.equal((await readJournal(path, { setAside: async () => false })).kind, 'unreadable');
  });
});

describe('暇の実績', () => {
  test('**形の違う一件（null・数でない回数）は除き、残りは読む**（投げると残りを読まず、次の保存で消していた）', () => {
    const s = idle();
    assert.doesNotThrow(() => s.restore([null, { mode: MODE, runs: 'many' }, stat(4, 1000)] as never));
    assert.equal(s.stats().find((x) => x.mode === MODE)!.runs, 4);
    assert.doesNotThrow(() => s.restore({} as never));
  });

  test('**起動のときに読めなかったら、読めるまで書かない。読めたら足して書く**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    await writeFile(path, JSON.stringify([stat(7, 5000)]));
    const s = idle();
    await loadJournal(s, path, (v) => s.restore(v as never), { read: busy('EPERM') });
    assert.equal(s.stats().find((x) => x.mode === MODE)!.runs, 0);
    s.restore([stat(2, 9000)]); // 空で始めた後に数えた分

    const text = () => JSON.stringify(s.stats());
    assert.equal(await saveJournal(s, path, text, (v) => s.absorb(v), { read: busy('EPERM') }), false);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), [stat(7, 5000)], '読めないまま上書きした');

    assert.equal(await saveJournal(s, path, text, (v) => s.absorb(v)), true);
    const saved = (JSON.parse(await readFile(path, 'utf8')) as ReturnType<typeof stat>[]).find((x) => x.mode === MODE)!;
    assert.equal(saved.runs, 9);
    assert.equal(saved.lastRunAt, 9000);

    // 一度読めたら、次からは読み直さずに書く（足し直して倍にしない）
    assert.equal(await saveJournal(s, path, text, (v) => s.absorb(v)), true);
    assert.equal((JSON.parse(await readFile(path, 'utf8')) as ReturnType<typeof stat>[]).find((x) => x.mode === MODE)!.runs, 9);
  });

  test('読めた記録から始めたときは、そのまま書く（対）', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    await writeFile(path, JSON.stringify([stat(3)]));
    const s = idle();
    await loadJournal(s, path, (v) => s.restore(v as never));
    let absorbed = false;
    assert.equal(await saveJournal(s, path, () => JSON.stringify(s.stats()), () => { absorbed = true; }), true);
    assert.equal(absorbed, false);
    assert.equal((JSON.parse(await readFile(path, 'utf8')) as ReturnType<typeof stat>[]).find((x) => x.mode === MODE)!.runs, 3);
  });

  test('**並んで呼んだら、呼んだ順に書く**（先の書き込みが遅くても、後の分を上書きしない）', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    const s = idle();
    const slowFirst = async (tmp: string, text: string) => {
      if (text.includes('"runs":0')) await new Promise((r) => setTimeout(r, 80));
      await writeFile(tmp, text);
    };
    await Promise.all([0, 1].map((i) =>
      saveJournal(s, path, () => JSON.stringify([stat(i)]), () => undefined, { write: slowFirst })));
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), [stat(1)]);
    assert.deepEqual(await readdir(dir), ['idle.json']);
  });

  test('**書いている途中で落ちても、元のファイルは残り、一時ファイルも残さない**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    await writeFile(path, JSON.stringify([stat(3)]));
    const s = idle();
    const halfThenFail = async (tmp: string, text: string) => {
      await writeFile(tmp, text.slice(0, 5));
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    };
    assert.equal(await saveJournal(s, path, () => JSON.stringify([stat(9)]), () => undefined, { write: halfThenFail }), false);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), [stat(3)]);
    assert.deepEqual(await readdir(dir), ['idle.json']);
  });

  test('**読めた記録を足したとき、次に考えてよい時刻を古い記録で巻き戻さない**', () => {
    const s = idle();
    s.begin(BUILTIN_IDLE_MODES[0]!, 9000); // 空で始めた後に考えた
    s.absorb([stat(7, 5000)]);
    assert.equal(s.nextAllowedAt(), 9000 + 600_000);
    const fresh = idle();
    fresh.absorb([stat(7, 5000)]); // 空で始めて何も考えていなければ、記録の時刻から
    assert.equal(fresh.nextAllowedAt(), 5000 + 600_000);
  });
});

describe('当番の記録', () => {
  test('**読めなかった後で読めたら、回数を足し、その間に済ませた期を残す**', () => {
    const id = BUILTIN_DUTIES[0]!.id;
    const d = new DutyRoster(BUILTIN_DUTIES);
    const now = Date.now();
    d.complete(id, now);
    const mine = d.records().find((r) => r.dutyId === id)!;
    const period = mine.lastPeriod;
    d.absorb([null, { dutyId: id, completions: 5, missed: 2, lastPeriod: 'old', lastAt: 1 }]);
    const after = d.records().find((r) => r.dutyId === id)!;
    assert.equal(after.completions, 6);
    assert.equal(after.missed, 2);
    assert.equal(after.lastPeriod, period);
    assert.equal(after.lastAt, now);

    const other = BUILTIN_DUTIES[1]!.id;
    d.absorb([{ dutyId: other, completions: 3, missed: 0, lastPeriod: 'p' }]);
    assert.equal(d.records().find((r) => r.dutyId === other)!.lastPeriod, 'p');
  });
});

describe('起動から保存まで（loadJournals → saveJournals）', () => {
  test('**起動のときに読めなかった idle.json は、後で読めたら足して書く。当番の記録は普通に書く**', async () => {
    const dir = await tempDir('aas-journal-');
    const saved = process.env.AAS_STATE_DIR;
    process.env.AAS_STATE_DIR = dir;
    try {
      await mkdir(join(dir, 'idle.json')); // 読めない（EISDIR）
      const j = await loadJournals(DEFAULT_CONFIG);
      j.idle.restore([stat(1)]);
      assert.deepEqual(await saveJournals(j), [join(dir, 'idle.json')], '読めないまま書かなかったことを返していない');
      await rm(join(dir, 'idle.json'), { recursive: true });
      await writeFile(join(dir, 'idle.json'), JSON.stringify([stat(6)]));
      assert.deepEqual(await saveJournals(j), []);
      const idleSaved = (JSON.parse(await readFile(join(dir, 'idle.json'), 'utf8')) as ReturnType<typeof stat>[]).find((x) => x.mode === MODE)!;
      assert.equal(idleSaved.runs, 7, '読めなかった間の空で上書きした');
      assert.ok(Array.isArray(JSON.parse(await readFile(join(dir, 'duties.json'), 'utf8'))));
      assert.deepEqual((await readdir(dir)).sort(), ['duties.json', 'idle.json']);
    } finally {
      if (saved === undefined) delete process.env.AAS_STATE_DIR; else process.env.AAS_STATE_DIR = saved;
    }
  });
});

describe('丸ごと書く（画面の並び・見た目）', () => {
  test('**並んで呼んだら、呼んだ順に書く**（先の書き込みが遅くても、後の分を上書きしない）', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'layout.json');
    const slowFirst = async (tmp: string, text: string) => {
      if (text === 'first') await new Promise((r) => setTimeout(r, 80));
      await writeFile(tmp, text);
    };
    await Promise.all(['first', 'second'].map((t) => writeWhole(path, t, { write: slowFirst })));
    assert.equal(await readFile(path, 'utf8'), 'second');
  });

  test('**付け替えが EPERM・EBUSY で一時的に断られても、待って付け替え直す。続けば諦めて一時ファイルを残さない**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'layout.json');
    let n = 0;
    const flaky = async (from: string, to: string) => {
      if (n++ < 2) throw Object.assign(new Error('locked'), { code: n === 1 ? 'EPERM' : 'EBUSY' });
      const { rename } = await import('node:fs/promises');
      await rename(from, to);
    };
    assert.equal(await writeWhole(path, 'x', { rename: flaky }), true);
    assert.equal(await readFile(path, 'utf8'), 'x');
    assert.equal(await writeWhole(path, 'y', { rename: async () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }); } }), false);
    assert.equal(await readFile(path, 'utf8'), 'x');
    assert.deepEqual(await readdir(dir), ['layout.json']);
  });
});

describe('保存先が普通のファイルでないとき', { skip: process.platform === 'win32' ? 'Windows には /dev/null も mkfifo も無い' : false }, () => {
  /** 本物の /dev/null に触らないように、書く・付け替える・脇へ移すを全部受けて、呼ばれたことだけを覚える。 */
  const recorder = () => {
    const calls: string[] = [];
    return {
      calls,
      ops: {
        write: async (to: string) => { calls.push(`write ${to}`); },
        rename: async (_from: string, to: string) => { calls.push(`rename ${to}`); },
        setAside: async (at: string) => { calls.push(`setAside ${at}`); return true; },
      },
    };
  };
  const stillDevice = () => assert.ok(statSync('/dev/null').isCharacterDevice(), '/dev/null が文字デバイスでなくなった');

  test('**文字デバイス（/dev/null）には、一時ファイルを作らずにそのまま書き、付け替えない**', async () => {
    stillDevice();
    for (const [name, save] of [
      ['saveMerged', (ops: object) => saveMerged({}, '/dev/null', () => '[]', () => undefined, ops)],
      ['saveJournal', (ops: object) => saveJournal({}, '/dev/null', () => '[]', () => undefined, ops)],
      ['writeWhole', (ops: object) => writeWhole('/dev/null', '[]', ops)],
    ] as const) {
      const { calls, ops } = recorder();
      assert.equal(await save(ops), true, name);
      assert.deepEqual(calls, ['write /dev/null'], name);
    }
    stillDevice();
    // 受けずに本物へ書いても、捨てる先として成功する（root でない利用者でも同じ）
    assert.equal(await saveMerged({}, '/dev/null', () => '[]', () => undefined), true);
    stillDevice();
  });

  test('**文字デバイスを読んだ中身が JSON でなくても、壊れた記録として脇へ移さない**', async () => {
    stillDevice();
    const { calls, ops } = recorder();
    assert.deepEqual(await readJournal('/dev/null', ops), { kind: 'missing' });
    assert.deepEqual(calls, []);
    stillDevice();
  });

  test('**FIFO は付け替えずに、書けなかったと返す。一時ファイルも残さない**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'layout.json');
    execFileSync('mkfifo', [path]);
    assert.equal(await writeWhole(path, 'x'), false);
    assert.ok((await lstat(path)).isFIFO(), 'FIFO を普通のファイルに置き換えた');
    assert.deepEqual(await readdir(dir), ['layout.json']);
  });

  test('**書き方を、保存先の種類ごとに決める**', async () => {
    const kinds = { isFile: false, isSymbolicLink: false, isCharacterDevice: false };
    const like = (kind?: keyof typeof kinds) => Object.fromEntries(
      Object.keys(kinds).map((k) => [k, () => k === kind])) as unknown as Stats;
    assert.equal(wayToSave(undefined), 'replace');
    assert.equal(wayToSave(like('isFile')), 'replace');
    assert.equal(wayToSave(like('isSymbolicLink')), 'replace');
    assert.equal(wayToSave(like('isCharacterDevice')), 'direct');
    assert.equal(wayToSave(like()), 'refuse', 'ディレクトリ・FIFO・ソケット・ブロックデバイス');

    const dir = await tempDir('aas-journal-');
    await symlink('/dev/null', join(dir, 'link'));
    assert.equal(await wayToSaveAt('/dev/null'), 'direct');
    assert.equal(await wayToSaveAt(join(dir, 'link')), 'replace', 'リンクは辿らない');
    assert.equal(await wayToSaveAt(join(dir, 'none')), 'replace');
    assert.equal(await wayToSaveAt(dir), 'refuse');
  });

  /** 読みが FIFO の書き手を待って止まったら、`timeout` を返す。止まった読み手は、書き手として開いて放す。 */
  const within = async <T>(path: string, p: Promise<T>): Promise<T | 'timeout'> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), 2000); });
    const got = await Promise.race([p, late]);
    clearTimeout(timer);
    if (got === 'timeout') { await (await open(path, 'w')).close(); await p; }
    return got;
  };

  test('**FIFO を読むと、書き手を待たずに「無い」と返し、保存は書けなかったと返す。脇へも移さない**', async () => {
    stillDevice();
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    execFileSync('mkfifo', [path]);
    const target = {};
    assert.equal(await within(path, loadJournal(target, path, () => assert.fail('中身を渡した'))), 'missing');
    assert.equal(await within(path, saveMerged(target, path, () => '[]', () => undefined)), false);
    assert.ok((await lstat(path)).isFIFO(), 'FIFO を普通のファイルに置き換えた');
    assert.deepEqual(await readdir(dir), ['idle.json']);
    stillDevice();
  });

  test('ディレクトリは「読めない」と返し、脇へ移さず、保存は書けなかったと返す（対）', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    await mkdir(path);
    assert.deepEqual(await readJournal(path), { kind: 'unreadable' });
    assert.equal(await saveMerged({}, path, () => '[]', () => undefined), false);
    assert.ok((await lstat(path)).isDirectory());
    assert.deepEqual(await readdir(dir), ['idle.json']);
  });

  test('**読んだ後に保存先が FIFO に替わっていても、脇へ移さない**', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'idle.json');
    const read = async () => { execFileSync('mkfifo', [path]); return '壊れた中身'; };
    assert.deepEqual(await readJournal(path, { read }), { kind: 'missing' });
    assert.deepEqual(await readdir(dir), ['idle.json']);
  });

  test('ディレクトリは、書けなかったと返して残す（対）', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'layout.json');
    await mkdir(path);
    assert.equal(await writeWhole(path, 'x'), false);
    assert.ok((await lstat(path)).isDirectory());
    assert.deepEqual(await readdir(dir), ['layout.json']);
  });

  test('シンボリックリンクは、今までどおりリンクそのものを普通のファイルに付け替える（対）', async () => {
    const dir = await tempDir('aas-journal-');
    const path = join(dir, 'layout.json');
    await writeFile(join(dir, 'real.json'), 'old');
    await symlink(join(dir, 'real.json'), path);
    assert.equal(await writeWhole(path, 'new'), true);
    assert.ok((await lstat(path)).isFile());
    assert.equal(await readFile(join(dir, 'real.json'), 'utf8'), 'old');
    assert.equal(await readFile(path, 'utf8'), 'new');
  });
});
