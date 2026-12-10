import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { base, git, put, repo, run as runScript } from './helpers.mjs';
import { loadAreas } from '../scripts/lib/project.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'areas.mjs');
const run = (dir, ...args) => runScript(script, dir, args);
after(() => fs.rmSync(base, { recursive: true, force: true }));

const cfg = { areas: { auth: ['src/auth/*.ts'] }, triggers: ['pay'] };
const files = {
  '.claude/rules/pay.md': '---\npaths:\n  - "src/pay/**"\n---\n# Pay rules\n',
  'src/pay/seed.ts': 'x\n',
  'src/pay/b.ts': 'const a = Math.round(1.5);\n',
  'src/pay/dir with space/d.ts': 'd\n',
  'src/auth/seed.ts': 'x\n',
  'src/other/c.ts': 'const c = Math.round(2.5);\n',
};

test('touched lists the area, rule file and trigger', () => {
  const dir = repo(files, cfg);
  put(dir, 'src/pay/a.ts', 'a\n');
  git(dir, ['add', '-A']);
  const r = run(dir, 'touched');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), ['pay\t1 file(s)\t.claude/rules/pay.md', 'trigger: yes (pay)']);
});

test('touched with only a config area has no trigger and "-" rule file', () => {
  const dir = repo(files, cfg);
  put(dir, 'src/auth/x.ts', 'x\n');
  const r = run(dir, 'touched');
  assert.deepEqual(r.out.trim().split('\n'), ['auth\t1 file(s)\t-', 'trigger: no']);
});

test('untracked and unstaged changes count; outside-area files are not listed', () => {
  const dir = repo(files, cfg);
  put(dir, 'src/pay/new.ts', 'n\n');
  put(dir, 'src/pay/seed.ts', 'changed\n');
  put(dir, 'src/other/z.ts', 'z\n');
  const r = run(dir, 'touched');
  assert.deepEqual(r.out.trim().split('\n'), ['pay\t2 file(s)\t.claude/rules/pay.md', 'trigger: yes (pay)']);
});

test('touched diffs against an explicit base across commits', () => {
  const dir = repo(files, cfg);
  const baseSha = git(dir, ['rev-parse', 'HEAD']).trim();
  put(dir, 'src/pay/n.ts', 'n\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'more']);
  const r = run(dir, 'touched', '--base', baseSha);
  assert.match(r.out, /^pay\t1 file\(s\)/);
});

test('touched without any resolvable base exits 2', () => {
  const dir = repo(files, cfg);
  git(dir, ['branch', '-m', 'trunk']);
  const r = run(dir, 'touched');
  assert.equal(r.code, 2);
  assert.match(r.err, /review: cannot find a base; pass --base <ref>/);
});

test('touched with an unknown --base fails loudly', () => {
  const r = run(repo(files, cfg), 'touched', '--base', 'no-such-ref');
  assert.equal(r.code, 2);
  assert.equal(r.err, 'review: unknown base no-such-ref\n');
});

test('files without an area prints usage and exits 2', () => {
  const r = run(repo(files, cfg), 'files');
  assert.equal(r.code, 2);
  assert.match(r.err, /^review: usage: /);
});

test('files lists tracked files of the area, including spaced paths', () => {
  const dir = repo(files, cfg);
  put(dir, 'src/pay/untracked.ts', 'u\n');
  const r = run(dir, 'files', 'pay');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n').sort(), ['src/pay/b.ts', 'src/pay/dir with space/d.ts', 'src/pay/seed.ts']);
});

test('files with an unknown area exits 2 and lists known names', () => {
  const dir = repo(files, cfg);
  const r = run(dir, 'files', 'nope');
  assert.equal(r.code, 2);
  assert.match(r.err, /review: unknown area 'nope'; known: pay, auth/);
});

test('nearby splits matches into the touched area and elsewhere', () => {
  const dir = repo(files, cfg);
  put(dir, 'src/pay/a.ts', 'a\n');
  const r = run(dir, 'nearby', '--pattern', 'Math\\.round\\(');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), [
    'in bolt area (1):',
    'src/pay/b.ts:1: const a = Math.round(1.5);',
    'elsewhere (1):',
    'src/other/c.ts:1: const c = Math.round(2.5);',
  ]);
});

test('nearby skips binary and oversized files and reports spaced paths', () => {
  const dir = repo(files, cfg);
  put(dir, 'src/pay/dir with space/e.ts', 'Math.round(\n');
  fs.writeFileSync(path.join(dir, 'src', 'other', 'bin.dat'), Buffer.concat([Buffer.from([0]), Buffer.from('Math.round(')]));
  fs.writeFileSync(path.join(dir, 'src', 'other', 'big.txt'), 'Math.round(\n' + 'x'.repeat(1024 * 1024 + 1));
  const r = run(dir, 'nearby', '--pattern', 'Math\\.round\\(');
  assert.ok(r.out.includes('src/pay/dir with space/e.ts:1: Math.round('));
  assert.ok(!r.out.includes('bin.dat') && !r.out.includes('big.txt'));
});

test('nearby rejects an invalid regex with exit 2', () => {
  const dir = repo(files, cfg);
  const r = run(dir, 'nearby', '--pattern', '(');
  assert.equal(r.code, 2);
  assert.match(r.err, /^review: /);
});

test('without a rules dir the config areas still work', () => {
  const dir = repo({ 'src/auth/seed.ts': 'x\n' }, { areas: { auth: ['src/auth/*.ts'] } });
  assert.equal(run(dir, 'files', 'auth').out.trim(), 'src/auth/seed.ts');
});

test('config area with a rule file name adds globs; bare and single-quoted items parse', () => {
  const dir = repo({ '.claude/rules/pay.md': "---\npaths:\n  - 'a/**'\n  - b/*.ts\n---\n" });
  const [pay] = loadAreas(dir, { areas: { pay: ['c/**'] } });
  assert.deepEqual(pay, { name: 'pay', globs: ['a/**', 'b/*.ts', 'c/**'], ruleFile: '.claude/rules/pay.md' });
});

test('a rule file without paths is an area with no globs', () => {
  const dir = repo({ '.claude/rules/misc.md': '# just text\n' });
  assert.deepEqual(loadAreas(dir, {}), [{ name: 'misc', globs: [], ruleFile: '.claude/rules/misc.md' }]);
});

test('config errors give one review: line and exit 2', () => {
  for (const bad of ['{nope', { areas: { a: 'x' } }, { triggers: 'x' }, { rulesDir: 3 }]) {
    const dir = repo({}, bad);
    const r = run(dir, 'touched');
    assert.equal(r.code, 2);
    assert.match(r.err, /^review: \.claude\/ai-dev-team\.json: .+\n$/);
  }
});

test('missing subcommand prints usage and exits 2', () => {
  const dir = repo({});
  assert.equal(run(dir).code, 2);
  assert.equal(run(dir, 'bogus').code, 2);
});

test('rule paths accept brace expansion, inline lists and comma-separated strings', () => {
  const forms = {
    block: '---\npaths:\n  - "src/**/*.{ts,tsx}"\n  - lib/*.js\n---\n',
    inline: '---\npaths: ["src/**/*.{ts,tsx}", \'lib/*.js\']\n---\n',
    quoted: '---\npaths: "src/**/*.{ts,tsx}, lib/*.js"\n---\n',
    bare: '---\npaths: src/**/*.{ts,tsx}, lib/*.js\n---\n',
  };
  for (const [name, fm] of Object.entries(forms)) {
    const dir = repo({ '.claude/rules/x.md': fm, 'src/a/b.tsx': 'x\n', 'lib/c.js': 'x\n', 'lib/d.ts': 'x\n' });
    const [x] = loadAreas(dir, {});
    assert.deepEqual(x.globs, ['src/**/*.{ts,tsx}', 'lib/*.js'], name);
    assert.deepEqual(run(dir, 'files', 'x').out.trim().split('\n'), ['lib/c.js', 'src/a/b.tsx'], name);
  }
});

test('a rule file with paths but no parsable globs warns once on stderr', () => {
  const dir = repo({ '.claude/rules/odd.md': '---\npaths:\n---\n', '.claude/rules/ok.md': '---\npaths: a/**\n---\n' });
  const r = run(dir, 'touched');
  assert.equal(r.code, 0);
  assert.equal(r.err, 'review: .claude/rules/odd.md: paths present but no globs parsed\n');
});

test('of prints every area a file belongs to, comma-separated, and "-" for none', () => {
  const dir = repo(files, { areas: { pay2: ['src/pay/*.ts'] } });
  const r = run(dir, 'of', 'src/pay/b.ts', 'src/other/c.ts');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), ['src/pay/b.ts\tpay,pay2', 'src/other/c.ts\t-']);
});

test('of resolves absolute, ./ and subdirectory-relative paths against the project root and prints them as given', () => {
  const dir = repo(files, cfg);
  const abs = path.join(dir, 'src', 'pay', 'b.ts');
  const r = run(dir, 'of', abs, './src/pay/b.ts');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split(/\r?\n/), [`${abs}\tpay`, './src/pay/b.ts\tpay']);
  const sub = runScript(script, path.join(dir, 'src', 'pay'), ['of', 'b.ts']);
  assert.deepEqual(sub.out.trim().split(/\r?\n/), ['b.ts\tpay']);
});

test('of matches a file reached through a linked spelling of the project directory', (t) => {
  const dir = repo(files, cfg);
  const link = dir + '-link';
  try {
    fs.symlinkSync(dir, link, 'junction');
  } catch (e) {
    t.skip("cannot create a directory link here: " + e.code);
    return;
  }
  const viaLink = path.join(link, 'src', 'pay', 'b.ts');
  const r = run(dir, 'of', viaLink);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), viaLink + "	pay");
});

test('of without a file prints usage and exits 2', () => {
  const r = run(repo(files, cfg), 'of');
  assert.equal(r.code, 2);
  assert.match(r.err, /^review: usage: /);
});

test('nearby --max with more sites than the cap prints nothing and exits 3', () => {
  const dir = repo(files, cfg);
  const r = run(dir, 'nearby', '--pattern', 'Math\\.round\\(', '--max', '1');
  assert.equal(r.code, 3);
  assert.equal(r.out, '');
  assert.equal(r.err, 'review: pattern matched 2 sites (max 1); narrow it\n');
});

test('nearby --max at or above the site count prints the sites as without it', () => {
  const dir = repo(files, cfg);
  const r = run(dir, 'nearby', '--pattern', 'Math\\.round\\(', '--max', '5');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim().split('\n').length, 4);
});

test('nearby --max must be a positive integer', () => {
  const dir = repo(files, cfg);
  for (const bad of [['--max', 'abc'], ['--max', '0'], ['--max']]) {
    const r = run(dir, 'nearby', '--pattern', 'x', ...bad);
    assert.equal(r.code, 2, bad.join(' '));
    assert.match(r.err, /^review: usage: /);
  }
});

const excl = { areas: { web: ['src/web/**', '!**/*.spec.ts'], none: ['!src/**'] } };
const exclFiles = { 'src/web/a.ts': 'a\n', 'src/web/a.spec.ts': 's\n' };

test('files leaves out files a ! glob excludes', () => {
  const r = run(repo(exclFiles, excl), 'files', 'web');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), ['src/web/a.ts']);
});

test('of reports no area for an excluded file', () => {
  const r = run(repo(exclFiles, excl), 'of', 'src/web/a.spec.ts');
  assert.equal(r.out.trim(), 'src/web/a.spec.ts\t-');
});

test('an area of only ! globs holds nothing', () => {
  const r = run(repo(exclFiles, excl), 'files', 'none');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '');
});

test('touched ignores a change to an excluded file', () => {
  const dir = repo(exclFiles, excl);
  put(dir, 'src/web/a.spec.ts', 'changed\n');
  assert.equal(run(dir, 'touched').out.trim(), 'trigger: no');
});

test('rules maps a file to every rule file whose area holds it', () => {
  const dir = repo({ ...files, '.claude/rules/money.md': '---\npaths:\n  - "src/pay/b.ts"\n---\n# Money\n' }, cfg);
  const r = run(dir, 'rules', 'src/pay/b.ts', 'src/auth/seed.ts', 'src/pay/dir with space/d.ts');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n').sort(), [
    '.claude/rules/money.md\tsrc/pay/b.ts',
    '.claude/rules/pay.md\tsrc/pay/b.ts',
    '.claude/rules/pay.md\tsrc/pay/dir with space/d.ts',
  ]);
});

test('rules without a file prints usage and exits 2', () => {
  const r = run(repo(files, cfg), 'rules');
  assert.equal(r.code, 2);
  assert.match(r.err, /^review: usage: /);
});

test('check reports a glob whose folder moved, and exits 0 once it is fixed', () => {
  const dir = repo(files, cfg);
  git(dir, ['mv', 'src/auth', 'src/login']);
  const r = run(dir, 'check');
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, 'auth\tsrc/auth/*.ts\n');
  put(dir, '.claude/ai-dev-team.json', JSON.stringify({ ...cfg, areas: { auth: ['src/login/*.ts'] } }));
  const fixed = run(dir, 'check');
  assert.equal(fixed.code, 0, fixed.err);
  assert.equal(fixed.out, '');
});

test('check sees a move that is not staged yet', () => {
  const dir = repo(files, cfg);
  fs.renameSync(path.join(dir, 'src', 'auth'), path.join(dir, 'src', 'login'));
  assert.equal(run(dir, 'check').out, 'auth\tsrc/auth/*.ts\n');
});

test('check ignores ignored folders and counts new untracked files', () => {
  const dir = repo({ ...files, '.gitignore': 'build/\n' }, { areas: { gen: ['build/**'], fresh: ['src/fresh/*.ts'] } });
  put(dir, 'build/out.ts', 'x\n');
  put(dir, 'src/fresh/a.ts', 'x\n');
  const r = run(dir, 'check');
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, 'gen\tbuild/**\n');
});

test('check reports an exclusion glob that matches nothing', () => {
  const r = run(repo(files, { areas: { auth: ['src/auth/*.ts', '!src/auth/gone/*.ts'] } }), 'check');
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, 'auth\t!src/auth/gone/*.ts\n');
});

test('check names a trigger that no area defines', () => {
  const r = run(repo(files, { ...cfg, triggers: ['pay', 'billing'] }), 'check');
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, 'trigger: billing (no such area)\n');
});

test('unowned lists files in no area and exits 1; adding the file to an area clears it', () => {
  const dir = repo(files, cfg);
  const r = run(dir, 'unowned', '--ext', 'ts');
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, 'src/other/c.ts\n');
  const fixed = run(repo(files, { ...cfg, areas: { ...cfg.areas, other: ['src/other/**'] } }), 'unowned', '--ext', 'ts');
  assert.equal(fixed.code, 0, fixed.err);
  assert.equal(fixed.out, '');
});

test('unowned without --ext lists every file in no area', () => {
  const r = run(repo(files, cfg), 'unowned');
  assert.deepEqual(r.out.trim().split('\n'), ['.claude/ai-dev-team.json', '.claude/rules/pay.md', 'src/other/c.ts']);
});

test('unownedIgnore hides files, --ext takes dots and any case, ignored files never show', () => {
  const dir = repo({ ...files, '.gitignore': 'build/\n' }, { ...cfg, unownedIgnore: ['src/other/**'] });
  put(dir, 'build/gen.cs', 'x\n');
  put(dir, 'src/new/x.cs', 'x\n');
  const r = run(dir, 'unowned', '--ext', '.CS,ts');
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, 'src/new/x.cs\n');
});

test('unowned honours ! exclusions in area globs and in unownedIgnore', () => {
  const c = { areas: { src: ['src/**', '!src/other/**'] }, unownedIgnore: ['.claude/**', '!.claude/rules/**'] };
  assert.deepEqual(run(repo(files, c), 'unowned').out.trim().split('\n'), ['.claude/rules/pay.md', 'src/other/c.ts']);
});

test('check and unowned give the same answer from a sub-folder and in a linked worktree', () => {
  const dir = repo(files, cfg);
  git(dir, ['mv', 'src/auth', 'src/login']);
  git(dir, ['commit', '-q', '-m', 'move']);
  const wt = path.join(base, 'wt-areas');
  git(dir, ['worktree', 'add', '-q', wt, '-b', 'wt']);
  for (const cwd of [path.join(dir, 'src', 'pay'), wt]) {
    assert.equal(runScript(script, cwd, ['check']).out, 'auth\tsrc/auth/*.ts\n');
    assert.equal(runScript(script, cwd, ['unowned', '--ext', 'ts']).out, 'src/login/seed.ts\nsrc/other/c.ts\n');
  }
});

test('unowned refuses a bad unownedIgnore or a missing --ext value with exit 2', () => {
  const bad = run(repo(files, { ...cfg, unownedIgnore: 'src/**' }), 'unowned');
  assert.equal(bad.code, 2);
  assert.equal(bad.err, 'review: .claude/ai-dev-team.json: unownedIgnore must be an array of strings\n');
  const noExt = run(repo(files, cfg), 'unowned', '--ext');
  assert.equal(noExt.code, 2);
  assert.match(noExt.err, /^review: usage: areas\.mjs /);
});
