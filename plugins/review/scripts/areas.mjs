import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { canonical, globToRegExp, loadConfig, loadAreas, matchesAny, projectRoot, toPosix } from './lib/project.mjs';

const USAGE = 'usage: areas.mjs touched [--base <ref>] | files <area> | of <file>... | rules <file>... | nearby --pattern <regex> [--max <n>] [--base <ref>] | check | unowned [--ext <ext,...>]';
const MAX_LINES = 30;
const MAX_BYTES = 1024 * 1024;

function fail(msg) {
  process.stderr.write(`review: ${msg}\n`);
  process.exit(2);
}

function git(cwd, args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function list(root, args) {
  const r = git(root, args);
  if (r.status !== 0) fail(`git ${args.join(' ')}: ${(r.stderr || '').split('\n')[0]}`);
  return r.stdout.split('\0').filter(Boolean).map(toPosix);
}

function findBase(root, explicit) {
  if (explicit) {
    if (git(root, ['rev-parse', '--verify', '--quiet', `${explicit}^{commit}`]).status !== 0) fail(`unknown base ${explicit}`);
    return explicit;
  }
  for (const ref of ['origin/HEAD', 'main']) {
    const r = git(root, ['merge-base', 'HEAD', ref]);
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return fail('cannot find a base; pass --base <ref>');
}

function changedFiles(root, base) {
  const sets = [
    ['diff', '--name-only', '-z', `${base}...HEAD`],
    ['diff', '--name-only', '-z', '--cached'],
    ['diff', '--name-only', '-z'],
    ['ls-files', '-z', '--others', '--exclude-standard'],
  ];
  return [...new Set(sets.flatMap((a) => list(root, a)))];
}

// Same include/exclude semantics as matchesAny, with each glob compiled once.
function tester(globs) {
  const re = (gs) => gs.map((g) => globToRegExp(g.replace(/^!/, '')));
  const inc = re(globs.filter((g) => !g.startsWith('!')));
  const exc = re(globs.filter((g) => g.startsWith('!')));
  return (f) => inc.some((r) => r.test(f)) && !exc.some((r) => r.test(f));
}

function present(root) {
  const gone = new Set(list(root, ['ls-files', '-z', '--deleted']));
  return [...new Set(list(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']))].filter((f) => !gone.has(f)).sort();
}

function check(root, areas, cfg) {
  const files = present(root);
  const out = [];
  for (const a of areas) {
    for (const g of a.globs) {
      const hit = tester([g.replace(/^!/, '')]);
      if (!files.some(hit)) out.push(`${a.name}\t${g}`);
    }
  }
  for (const t of cfg.triggers ?? []) if (!areas.some((a) => a.name === t)) out.push(`trigger: ${t} (no such area)`);
  for (const l of out) process.stdout.write(`${l}\n`);
  if (out.length) process.exitCode = 1;
}

function unowned(root, areas, cfg, args) {
  const ig = cfg.unownedIgnore;
  if (ig !== undefined && !(Array.isArray(ig) && ig.every((g) => typeof g === 'string'))) fail('.claude/ai-dev-team.json: unownedIgnore must be an array of strings');
  const extArg = flag(args, '--ext');
  if (args.includes('--ext') && (extArg === undefined || extArg.startsWith('--'))) fail(USAGE);
  const exts = extArg === undefined ? null : extArg.split(',').map((e) => e.trim().replace(/^\./, '').toLowerCase());
  const ignored = tester(ig ?? []);
  const owners = areas.map((a) => tester(a.globs));
  const out = present(root).filter((f) => (!exts || exts.includes(path.extname(f).slice(1).toLowerCase())) && !ignored(f) && !owners.some((own) => own(f)));
  for (const f of out) process.stdout.write(`${f}\n`);
  if (out.length) process.exitCode = 1;
}

const tracked = (root) => list(root, ['ls-files', '-z']);
const inArea = (area, files) => files.filter((f) => matchesAny(f, area.globs));

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function touched(root, areas, cfg, args) {
  const changed = changedFiles(root, findBase(root, flag(args, '--base')));
  const hits = areas.map((a) => [a, inArea(a, changed).length]).filter(([, n]) => n > 0);
  for (const [a, n] of hits) process.stdout.write(`${a.name}\t${n} file(s)\t${a.ruleFile ?? '-'}\n`);
  const trig = hits.map(([a]) => a.name).filter((n) => (cfg.triggers ?? []).includes(n));
  process.stdout.write(trig.length ? `trigger: yes (${trig.join(', ')})\n` : 'trigger: no\n');
}

function listFiles(root, areas, name) {
  const area = areas.find((a) => a.name === name);
  if (!area) fail(`unknown area '${name}'; known: ${areas.map((a) => a.name).join(', ')}`);
  for (const f of inArea(area, tracked(root))) process.stdout.write(`${f}\n`);
}

const relOf = (root, f) => toPosix(path.relative(canonical(root), canonical(path.resolve(process.cwd(), f))));

function of(root, areas, fileArgs) {
  for (const f of fileArgs) {
    const rel = relOf(root, f);
    const names = areas.filter((a) => matchesAny(rel, a.globs)).map((a) => a.name);
    process.stdout.write(`${f}\t${names.length ? names.join(',') : '-'}\n`);
  }
}

function rules(root, areas, fileArgs) {
  for (const f of fileArgs) {
    const rel = relOf(root, f);
    for (const a of areas) if (a.ruleFile && matchesAny(rel, a.globs)) process.stdout.write(`${a.ruleFile}\t${f}\n`);
  }
}

function nearby(root, areas, args) {
  const pattern = flag(args, '--pattern');
  if (pattern === undefined) fail('nearby needs --pattern <regex>');
  let re;
  try {
    re = new RegExp(pattern);
  } catch (e) {
    fail(`invalid --pattern: ${e.message}`);
  }
  const maxArg = args.includes('--max') ? flag(args, '--max') : undefined;
  if (args.includes('--max') && !/^[1-9]\d*$/.test(maxArg ?? '')) fail(USAGE);
  const changed = changedFiles(root, findBase(root, flag(args, '--base')));
  const all = tracked(root);
  const hit = areas.filter((a) => inArea(a, changed).length > 0);
  const near = new Set([...changed, ...hit.flatMap((a) => inArea(a, all))]);
  const candidates = [...new Set([...all, ...list(root, ['ls-files', '-z', '--others', '--exclude-standard'])])];
  const groups = { near: [], other: [] };
  for (const f of candidates) {
    let buf;
    try {
      const abs = path.join(root, ...f.split('/'));
      if (fs.statSync(abs).size > MAX_BYTES) continue;
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8192).includes(0)) continue;
    buf.toString('utf8').split(/\r?\n/).forEach((text, i) => {
      if (re.test(text)) groups[near.has(f) ? 'near' : 'other'].push(`${f}:${i + 1}: ${text.trim()}`);
    });
  }
  const total = groups.near.length + groups.other.length;
  const max = maxArg === undefined ? undefined : Number(maxArg);
  if (max !== undefined && total > max) {
    process.stderr.write(`review: pattern matched ${total} sites (max ${max}); narrow it\n`);
    process.exit(3);
  }
  for (const [key, title] of [['near', 'in bolt area'], ['other', 'elsewhere']]) {
    process.stdout.write(`${title} (${groups[key].length}):\n`);
    for (const l of groups[key].slice(0, MAX_LINES)) process.stdout.write(`${l}\n`);
  }
}

const [cmd, ...args] = process.argv.slice(2);
if (!['touched', 'files', 'of', 'rules', 'nearby', 'check', 'unowned'].includes(cmd) || ((cmd === 'files' || cmd === 'of' || cmd === 'rules') && !args[0])) fail(USAGE);
const root = projectRoot(process.cwd());
let cfg;
let areas;
try {
  cfg = loadConfig(root);
  areas = loadAreas(root, cfg, (m) => process.stderr.write(`review: ${m}\n`));
} catch (e) {
  fail(e.message);
}
if (cmd === 'touched') touched(root, areas, cfg, args);
else if (cmd === 'files') listFiles(root, areas, args[0]);
else if (cmd === 'of') of(root, areas, args);
else if (cmd === 'rules') rules(root, areas, args);
else if (cmd === 'check') check(root, areas, cfg);
else if (cmd === 'unowned') unowned(root, areas, cfg, args);
else nearby(root, areas, args);
