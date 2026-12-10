#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './lib/png.mjs';

const USAGE = 'usage: compare.mjs <before-dir> <after-dir> [--tolerance 0] [--out <dir>]';

class Fail extends Error {}
const fail = (msg) => {
  throw new Fail(msg);
};

function parseArgs(argv) {
  const dirs = [];
  let tolerance = 0;
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tolerance') {
      const v = argv[++i];
      tolerance = v !== undefined && /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
      if (!(tolerance >= 0 && tolerance < 100)) fail(USAGE);
    } else if (argv[i] === '--out') {
      out = argv[++i];
      if (!out) fail(USAGE);
    } else if (argv[i].startsWith('--')) fail(USAGE);
    else dirs.push(argv[i]);
  }
  if (dirs.length !== 2) fail(USAGE);
  return { before: dirs[0], after: dirs[1], tolerance, out };
}

function canon(p) {
  const rest = [];
  let cur = path.resolve(p);
  while (!fs.existsSync(cur) && path.dirname(cur) !== cur) {
    rest.unshift(path.basename(cur));
    cur = path.dirname(cur);
  }
  const real = path.join(fs.realpathSync(cur), ...rest);
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const pngs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.png$/i.test(e.name)).map((e) => e.name);

function load(dir, name) {
  const file = path.join(dir, name);
  try {
    return decodePng(fs.readFileSync(file));
  } catch (e) {
    return fail(`compare: ${file}: ${e.message}`);
  }
}

function diffImages(a, b) {
  const total = a.width * a.height;
  const red = new Uint8Array(total * 4);
  let count = 0;
  let x0 = a.width;
  let y0 = a.height;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]) {
      count++;
      const x = i % a.width;
      const y = (i - x) / a.width;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      red.set([255, 0, 0, 255], o);
    } else {
      const l = 0.299 * b.data[o] + 0.587 * b.data[o + 1] + 0.114 * b.data[o + 2];
      const v = Math.round(255 - (255 - l) * 0.3);
      red.set([v, v, v, 255], o);
    }
  }
  return { count, total, red, box: `${x0},${y0} ${x1 - x0 + 1}x${y1 - y0 + 1}` };
}

function main() {
  const { before, after, tolerance, out } = parseArgs(process.argv.slice(2));
  for (const d of [before, after]) if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) fail(`compare: folder not found: ${d}`);
  if (canon(before) === canon(after)) fail('compare: before and after are the same folder');
  if (out) {
    const o = canon(out);
    if ([before, after].some((d) => inside(o, canon(d)))) fail('compare: --out must not be a compared folder');
  }
  const inB = new Set(pngs(before));
  const inA = new Set(pngs(after));
  const names = [...new Set([...inB, ...inA])].sort();
  if (!names.length) fail(`compare: no PNG files in ${before} or ${after}`);
  const lines = [];
  const c = { same: 0, within: 0, different: 0, missing: 0, new: 0 };
  for (const name of names) {
    if (!inA.has(name)) {
      lines.push(`missing ${name}`);
      c.missing++;
      continue;
    }
    if (!inB.has(name)) {
      lines.push(`new ${name}`);
      c.new++;
      continue;
    }
    const bytesB = fs.readFileSync(path.join(before, name));
    if (bytesB.equals(fs.readFileSync(path.join(after, name)))) {
      lines.push(`same ${name}`);
      c.same++;
      continue;
    }
    const a = load(before, name);
    const b = load(after, name);
    if (a.width !== b.width || a.height !== b.height) {
      lines.push(`size ${name} ${a.width}x${a.height} -> ${b.width}x${b.height}`);
      c.different++;
      continue;
    }
    const d = diffImages(a, b);
    if (d.count === 0) {
      lines.push(`same ${name}`);
      c.same++;
      continue;
    }
    const pct = Math.ceil((d.count * 100000) / d.total) / 1000;
    const head = `${name} ${d.count} px (${pct}%)`;
    if ((d.count * 100) / d.total <= tolerance) {
      lines.push(`within ${head}`);
      c.within++;
      continue;
    }
    let tail = '';
    if (out) {
      fs.mkdirSync(out, { recursive: true });
      const file = path.join(out, name);
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, encodePng(a.width, a.height, d.red));
      tail = ` diff ${file}`;
    }
    lines.push(`differs ${head} box ${d.box}${tail}`);
    c.different++;
  }
  lines.push(`compared ${names.length}: ${c.same} same, ${c.within} within tolerance, ${c.different} different, ${c.missing} missing, ${c.new} new`);
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = c.different + c.missing + c.new > 0 ? 1 : 0;
}

try {
  main();
} catch (e) {
  process.stderr.write(`${e instanceof Fail ? e.message : `compare: ${e.message}`}\n`);
  process.exitCode = 2;
}
