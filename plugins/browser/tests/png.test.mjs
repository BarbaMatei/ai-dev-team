import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { decodePng, encodePng } from '../scripts/lib/png.mjs';

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

function filterRow(type, row, prev, bpp) {
  return row.map((x, i) => {
    const a = i >= bpp ? row[i - bpp] : 0;
    const b = prev[i];
    const c = i >= bpp ? prev[i - bpp] : 0;
    const sub = [0, a, b, (a + b) >> 1, paeth(a, b, c)][type];
    return (x - sub) & 255;
  });
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  return out;
}

function pngOf(width, height, colourType, rows, filters, { bitDepth = 8, interlace = 0 } = {}) {
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType] * (bitDepth / 8);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([bitDepth, colourType, 0, 0, interlace], 8);
  const raw = [];
  rows.forEach((row, y) => {
    const prev = y ? rows[y - 1] : row.map(() => 0);
    raw.push(filters[y], ...filterRow(filters[y], row, prev, bpp));
  });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from(raw))),
    chunk('IEND', []),
  ]);
}

const px = (x, y) => [x * 40 + y, y * 30 + x, 200 - x - y];
const rows = [0, 1, 2, 3, 4].map((y) => [0, 1, 2].flatMap((x) => px(x, y)));
const expectedRgba = [0, 1, 2, 3, 4].flatMap((y) => [0, 1, 2].flatMap((x) => [...px(x, y), 255]));

test('a real encoder 1x1 RGBA PNG with a Sub row decodes to its pixel', () => {
  const b = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const p = decodePng(b);
  assert.deepEqual([p.width, p.height, ...p.data], [1, 1, 255, 0, 0, 127]);
});

test('all five row filters of an 8-bit RGB image are reversed', () => {
  const p = decodePng(pngOf(3, 5, 2, rows, [0, 1, 2, 3, 4]));
  assert.deepEqual([...p.data], expectedRgba);
});

test('grey and grey-alpha expand to RGBA', () => {
  assert.deepEqual([...decodePng(pngOf(2, 1, 0, [[10, 200]], [0])).data], [10, 10, 10, 255, 200, 200, 200, 255]);
  assert.deepEqual([...decodePng(pngOf(1, 1, 4, [[10, 7]], [0])).data], [10, 10, 10, 7]);
});

test('palette, 16-bit, interlaced, truncated and non-PNG input throw a one-line reason', () => {
  assert.throws(() => decodePng(pngOf(1, 1, 3, [[0]], [0])), /^Error: unsupported PNG \(colour type 3\)$/);
  assert.throws(() => decodePng(pngOf(1, 1, 2, [[0, 0, 0, 0, 0, 0]], [0], { bitDepth: 16 })), /unsupported PNG \(bit depth 16\)/);
  assert.throws(() => decodePng(pngOf(1, 1, 2, [[0, 0, 0]], [0], { interlace: 1 })), /unsupported PNG \(interlaced\)/);
  assert.throws(() => decodePng(pngOf(3, 5, 2, rows, [0, 0, 0, 0, 0]).subarray(0, 40)), /^Error: truncated PNG$/);
  assert.throws(() => decodePng(Buffer.from('drive log')), /not a PNG/);
});

test('a chunk cut inside its header or body throws truncated PNG, not a RangeError', () => {
  const whole = pngOf(3, 5, 2, rows, [0, 0, 0, 0, 0]);
  for (const cut of [34, 37, whole.length - 15]) {
    assert.throws(() => decodePng(whole.subarray(0, cut)), /^Error: truncated PNG$/);
  }
});

test('encodePng output decodes to the same pixels and every chunk CRC is valid', () => {
  const rgba = Uint8Array.from([1, 2, 3, 255, 4, 5, 6, 128, 7, 8, 9, 0, 10, 11, 12, 255]);
  const b = encodePng(2, 2, rgba);
  assert.deepEqual([...decodePng(b).data], [...rgba]);
  assert.equal(b.subarray(-4).toString('hex'), 'ae426082');
  assert.equal(b.readUInt32BE(29), 0x72b60d24);
  if (!zlib.crc32) return;
  for (let o = 8; o < b.length; ) {
    const len = b.readUInt32BE(o);
    assert.equal(b.readUInt32BE(o + 8 + len), zlib.crc32(b.subarray(o + 4, o + 8 + len)));
    o += 12 + len;
  }
});
