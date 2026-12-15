/**
 * zip を自前で開けるか。
 *
 * 検査用の zip は python の zipfile で作ってある（test/fixtures/sample.zip）。
 * **自作の書き出しで作った zip を自作の読み取りで読んでも、証明にならない**ため、
 * 別の実装が作った本物を相手にする。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { unzip } from '../src/runtime/unzip.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sample = await readFile(join(here, 'fixtures', 'sample.zip'));

describe('zip の読み取り', () => {
  test('中身を全部取り出せる', () => {
    const entries = unzip(sample);
    const paths = entries.map((e) => e.path).sort();
    assert.deepEqual(paths, ['build/bin/README.txt', 'build/bin/llama-server', 'build/bin/run.sh']);
  });

  test('圧縮されているものを展開できる（deflate）', () => {
    const e = unzip(sample).find((x) => x.path.endsWith('llama-server'));
    assert.ok(e);
    assert.equal(e.data.toString('utf8'), 'これは実行ファイルのつもり\n'.repeat(40));
  });

  test('圧縮していないものも読める（stored）', () => {
    const e = unzip(sample).find((x) => x.path.endsWith('README.txt'));
    assert.equal(e?.data.toString('utf8'), 'ちいさい\n');
  });

  test('実行できるかどうかを引き継ぐ', () => {
    const entries = unzip(sample);
    assert.equal(entries.find((e) => e.path.endsWith('run.sh'))?.executable, true,
      '実行ビットが落ちている（取り出しても動かせない）');
    assert.equal(entries.find((e) => e.path.endsWith('README.txt'))?.executable, false);
  });

  test('ディレクトリそのものは項目にしない', () => {
    assert.ok(!unzip(sample).some((e) => e.path.endsWith('/')));
  });

  test('zip でないものは、そう言って断る', () => {
    assert.throws(() => unzip(Buffer.from('これは zip ではありません')), /zip として読めません/);
  });

  test('壊れていれば、黙って空を返さない', () => {
    // 末尾の目印だけ残して中身を削る
    const broken = Buffer.concat([Buffer.alloc(64), sample.subarray(sample.length - 22)]);
    assert.throws(() => unzip(broken));
  });
});

/**
 * 展開後の合計の上限（B-008）。
 * 圧縮率の高い小さな zip（ゼロが続く中身）を試験の中で作り、上限を小さく渡して、途中で止まることを見る。
 * ここで作る zip は「読めるか」の証明ではなく「止まるか」を見るためのもの（読めることは上の sample.zip が見る）。
 */
function makeZip(files: { name: string; data: Buffer; method: 0 | 8 }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const body = f.method === 8 ? deflateRawSync(f.data) : f.data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(f.method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(f.method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

describe('展開後の合計の上限', () => {
  const bomb = makeZip([{ name: 'a.bin', data: Buffer.alloc(1024 * 1024), method: 8 }]);

  test('圧縮率の高い 1 件が上限を超えたら、途中で止めて理由を言う', () => {
    assert.ok(bomb.length < 4096, `試験の zip が小さくない: ${bomb.length}`);
    assert.throws(() => unzip(bomb, { maxTotalBytes: 64 * 1024 }), /展開後の大きさが上限/);
  });

  test('1 件ずつは上限の内でも、合計で超えたら止める', () => {
    const half = Buffer.alloc(40 * 1024);
    const z = makeZip([
      { name: 'x.bin', data: half, method: 8 },
      { name: 'y.bin', data: half, method: 0 },
    ]);
    assert.throws(() => unzip(z, { maxTotalBytes: 64 * 1024 }), /展開後の大きさが上限/);
  });

  test('上限の内なら、今まで通り全部を返す', () => {
    const entries = unzip(bomb, { maxTotalBytes: 1024 * 1024 });
    assert.equal(entries[0]?.data.length, 1024 * 1024);
  });
});
