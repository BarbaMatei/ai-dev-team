import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const BPP = { 0: 1, 2: 3, 4: 2, 6: 4 };

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const x of buf) c = CRC_TABLE[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function readChunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  const chunks = [];
  let o = 8;
  while (true) {
    if (buf.length - o < 12) throw new Error('truncated PNG');
    const len = buf.readUInt32BE(o);
    if (o + 12 + len > buf.length) throw new Error('truncated PNG');
    const type = buf.toString('latin1', o + 4, o + 8);
    if (!chunks.length && type !== 'IHDR') throw new Error('not a PNG');
    chunks.push({ type, data: buf.subarray(o + 8, o + 8 + len) });
    if (type === 'IEND') return chunks;
    o += 12 + len;
  }
}

function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[row + i - bpp] : 0;
      const b = y ? out[row - stride + i] : 0;
      const c = y && i >= bpp ? out[row - stride + i - bpp] : 0;
      const add = [0, a, b, (a + b) >> 1, paeth(a, b, c)][type];
      if (add === undefined) throw new Error(`unsupported PNG (filter ${type})`);
      out[row + i] = (raw[src + i] + add) & 255;
    }
  }
  return out;
}

export function decodePng(buf) {
  const chunks = readChunks(buf);
  const ihdr = chunks[0].data;
  if (ihdr.length < 13) throw new Error('truncated PNG');
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const [depth, colour, , , interlace] = ihdr.subarray(8, 13);
  if (depth !== 8) throw new Error(`unsupported PNG (bit depth ${depth})`);
  if (!(colour in BPP)) throw new Error(`unsupported PNG (colour type ${colour})`);
  if (interlace) throw new Error('unsupported PNG (interlaced)');
  const bpp = BPP[colour];
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  } catch {
    throw new Error('truncated PNG');
  }
  if (raw.length < height * (1 + width * bpp)) throw new Error('truncated PNG');
  const px = unfilter(raw, width, height, bpp);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * bpp;
    const o = i * 4;
    const grey = bpp < 3;
    data[o] = px[s];
    data[o + 1] = grey ? px[s] : px[s + 1];
    data[o + 2] = grey ? px[s] : px[s + 2];
    data[o + 3] = bpp === 4 ? px[s + 3] : bpp === 2 ? px[s + 1] : 255;
  }
  return { width, height, data };
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
