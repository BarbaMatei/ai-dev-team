import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng } from '../scripts/lib/png.mjs';

const script = fileURLToPath(new URL('../scripts/compare.mjs', import.meta.url));
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'browser compare-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;

function img(w, h, changes = []) {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set([200, 200, 200, 255], i * 4);
  for (const [x, y, r, g, b] of changes) d.set([r, g, b, 255], (y * w + x) * 4);
  return encodePng(w, h, d);
}

function setup(before, after) {
  const root = path.join(base, `case ${n++}`);
  const dirs = { root, before: path.join(root, 'before dir'), after: path.join(root, 'after dir'), out: path.join(root, 'out dir') };
  for (const [side, files] of [['before', before], ['after', after]]) {
    fs.mkdirSync(dirs[side], { recursive: true });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dirs[side], name), content);
  }
  return dirs;
}

const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 30000 });
const lines = (r) => r.stdout.trim().split(/\r?\n/);
const oneLine = (r) => {
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split(/\r?\n/).length, 1);
  assert.ok(!r.stderr.includes('\n    at '));
  return r.stderr.trim();
};

test('two identical folders exit 0, every page is same, other files are ignored', () => {
  const f = { 'a@390x844.png': img(8, 8), 'b@390x844.png': img(8, 8, [[1, 1, 0, 0, 0]]), 'drive.log': 'x' };
  const d = setup(f, f);
  const r = run([d.before, d.after]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r), ['same a@390x844.png', 'same b@390x844.png', 'compared 2: 2 same, 0 within tolerance, 0 different, 0 missing, 0 new']);
});

test('one changed pixel on a 1280x800 page is listed with count, rounded-up percent, box and a diff image', () => {
  const d = setup({ 'a.png': img(1280, 800) }, { 'a.png': img(1280, 800, [[3, 4, 0, 0, 0]]) });
  const r = run([d.before, d.after, '--out', d.out]);
  assert.equal(r.status, 1);
  assert.equal(lines(r)[0], `differs a.png 1 px (0.001%) box 3,4 1x1 diff ${path.join(d.out, 'a.png')}`);
  const dd = decodePng(fs.readFileSync(path.join(d.out, 'a.png')));
  const px = (x, y) => [...dd.data.subarray((y * 1280 + x) * 4, (y * 1280 + x) * 4 + 4)];
  assert.deepEqual(px(3, 4), [255, 0, 0, 255]);
  assert.deepEqual(px(0, 0), [239, 239, 239, 255]);
});

test('pixel-identical files with different bytes are the same', () => {
  const a = img(6, 6);
  const text = Buffer.from('0000000074455874', 'hex');
  const withText = Buffer.concat([a.subarray(0, 33), text, Buffer.alloc(4), a.subarray(33)]);
  const d = setup({ 'a.png': a }, { 'a.png': withText });
  const r = run([d.before, d.after]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lines(r)[0], 'same a.png');
});

test('a difference within --tolerance passes as within, above it differs', () => {
  const d = setup({ 'a.png': img(10, 10) }, { 'a.png': img(10, 10, [[3, 4, 0, 0, 0]]) });
  const ok = run([d.before, d.after, '--tolerance', '2']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(lines(ok)[0], 'within a.png 1 px (1%)');
  const bad = run([d.before, d.after, '--tolerance', '0.5']);
  assert.equal(bad.status, 1);
  assert.ok(lines(bad)[0].startsWith('differs a.png 1 px (1%) box 3,4 1x1'));
});

test('a size change, a missing and a new file are listed and exit 1', () => {
  const d = setup({ 'a.png': img(10, 10), 'b.png': img(4, 4) }, { 'a.png': img(10, 12), 'c.png': img(4, 4) });
  const r = run([d.before, d.after]);
  assert.equal(r.status, 1);
  assert.deepEqual(lines(r), ['size a.png 10x10 -> 10x12', 'missing b.png', 'new c.png', 'compared 3: 0 same, 0 within tolerance, 1 different, 1 missing, 1 new']);
});

test('a truncated PNG exits 2 naming the file', () => {
  const good = img(10, 10);
  const d = setup({ 'a.png': good }, { 'a.png': good.subarray(0, 30) });
  const r = run([d.before, d.after]);
  assert.equal(oneLine(r), `compare: ${path.join(d.after, 'a.png')}: truncated PNG`);
});

test('--out equal to or inside a compared folder exits 2 and writes nothing', () => {
  const d = setup({ 'a.png': img(4, 4) }, { 'a.png': img(4, 4, [[0, 0, 0, 0, 0]]) });
  const sub = path.join(d.before, 'sub');
  for (const out of [d.before, d.after, sub]) {
    const r = run([d.before, d.after, '--out', out]);
    assert.equal(oneLine(r), 'compare: --out must not be a compared folder');
  }
  assert.deepEqual(fs.readdirSync(d.before), ['a.png']);
  assert.deepEqual(fs.readdirSync(d.after), ['a.png']);
});

test('a missing folder, folders without PNGs and a bad tolerance exit 2 with one line', () => {
  const d = setup({ 'a.txt': 'x' }, { 'b.txt': 'y' });
  const gone = path.join(d.root, 'gone');
  assert.equal(oneLine(run([d.before, gone])), `compare: folder not found: ${gone}`);
  assert.equal(oneLine(run([d.before, d.after])), `compare: no PNG files in ${d.before} or ${d.after}`);
  assert.ok(oneLine(run([d.before, d.after, '--tolerance', '100'])).startsWith('usage: compare.mjs'));
  assert.ok(oneLine(run([d.before])).startsWith('usage: compare.mjs'));
});

test('a symlink already in --out is replaced, not followed onto an input screenshot', { skip: process.platform === 'win32' }, () => {
  const d = setup({ 'a.png': img(4, 4) }, { 'a.png': img(4, 4, [[0, 0, 0, 0, 0]]) });
  fs.mkdirSync(d.out);
  fs.symlinkSync(path.join(d.before, 'a.png'), path.join(d.out, 'a.png'));
  const original = fs.readFileSync(path.join(d.before, 'a.png'));
  const r = run([d.before, d.after, '--out', d.out]);
  assert.equal(r.status, 1, r.stderr);
  assert.ok(fs.readFileSync(path.join(d.before, 'a.png')).equals(original));
  assert.equal(fs.lstatSync(path.join(d.out, 'a.png')).isSymbolicLink(), false);
});

test('--out spelled in different letter case as a compared folder is refused', { skip: process.platform !== 'win32' }, () => {
  const d = setup({ 'a.png': img(4, 4) }, { 'a.png': img(4, 4, [[0, 0, 0, 0, 0]]) });
  const r = run([d.before, d.after, '--out', d.before.toUpperCase()]);
  assert.equal(oneLine(r), 'compare: --out must not be a compared folder');
});

test('--out pointing at an existing file exits 2 with one line and nothing on stdout', () => {
  const d = setup({ 'a.png': img(4, 4) }, { 'a.png': img(4, 4, [[0, 0, 0, 0, 0]]) });
  const file = path.join(d.root, 'plain.txt');
  fs.writeFileSync(file, 'x');
  assert.ok(oneLine(run([d.before, d.after, '--out', file])).startsWith('compare: '));
});

test('the same folder as before and after exits 2 instead of proving it identical', () => {
  const d = setup({ 'a.png': img(4, 4) }, {});
  for (const after of [d.before, path.join(d.before, '.')]) {
    assert.equal(oneLine(run([d.before, after])), 'compare: before and after are the same folder');
  }
});
