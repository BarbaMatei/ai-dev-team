import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { projectRoot } from '../scripts/lib/project.mjs';

const drive = fileURLToPath(new URL('../scripts/drive.mjs', import.meta.url));
const shots = fileURLToPath(new URL('../scripts/shots.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-cdp.mjs', import.meta.url));
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'browser session-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;

const val = (v) => ({ result: { type: 'object', value: v } });
const calls = (log) =>
  fs
    .readFileSync(log, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
const lines = (r) => r.stdout.trim().split(/\r?\n/);

function setup(steps, { cdp = {} } = {}) {
  const dir = path.join(base, `p ${n++}`);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  const browser = { baseUrl: 'http://localhost:9', exe: [process.execPath, fake] };
  fs.writeFileSync(path.join(dir, '.claude', 'ai-dev-team.json'), JSON.stringify({ browser }));
  const file = path.join(dir, 'steps.json');
  fs.writeFileSync(file, JSON.stringify({ steps }));
  const log = path.join(dir, 'cdp.log');
  const env = { FAKE_CDP_LOG: log, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  if (Object.keys(cdp).length) {
    env.FAKE_CDP_SCRIPT = path.join(dir, 'cdp.json');
    fs.writeFileSync(env.FAKE_CDP_SCRIPT, JSON.stringify(cdp));
  }
  return { dir, file, log, tmp, out: path.join(dir, 'out dir'), env };
}

function withEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (Object.keys(extra).some((x) => x.toLowerCase() === k.toLowerCase())) delete env[k];
  Object.assign(env, extra);
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}

const runDrive = (t) => spawnSync(process.execPath, [drive, t.file, t.out], { cwd: t.dir, env: withEnv(t.env), encoding: 'utf8', timeout: 40000 });

const runShots = (t, args, replies = {}) => {
  if (Object.keys(replies).length) {
    const f = path.join(t.dir, 'cdp.json');
    fs.writeFileSync(f, JSON.stringify({ replies }));
    t.env.FAKE_CDP_SCRIPT = f;
  }
  return spawnSync(process.execPath, [shots, t.out, ...args], { cwd: t.dir, env: withEnv(t.env), encoding: 'utf8', timeout: 40000 });
};

function sessionPath(t, name) {
  const key = crypto.createHash('sha1').update(projectRoot(t.dir)).digest('hex').slice(0, 12);
  return path.join(t.tmp, 'ai-dev-team-browser', key, 'sessions', `${name}.json`);
}

const uniq = (label) => ['tok', label, process.pid, Date.now()].join('-');
const cookies = (secret) => ({
  cookies: [
    { name: 'refresh', value: secret, domain: 'localhost', path: '/api/auth', expires: 1893456000, size: 40, httpOnly: true, secure: false, session: false, sameSite: 'Strict', priority: 'Medium' },
    { name: 'theme', value: 'dark', domain: 'localhost', path: '/', expires: -1, size: 9, httpOnly: false, secure: false, session: true, priority: 'Medium' },
  ],
});

function saved(secret, secret2) {
  const t = setup([{ 'save-session': 'customer' }], {
    cdp: { replies: { 'Storage.getCookies': [cookies(secret)], 'Runtime.evaluate': [val({ origin: 'http://localhost:9', local: { signIn: '1' }, session: { pass: secret2 } })] } },
  });
  return { t, r: runDrive(t) };
}

test('save-session writes all cookies and the page origin storage to the temp folder and prints only counts', () => {
  const secret = uniq('a');
  const secret2 = uniq('b');
  const { t, r } = saved(secret, secret2);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(sessionPath(t, 'customer'), 'utf8')), {
    origin: 'http://localhost:9',
    cookies: [
      { name: 'refresh', value: secret, domain: 'localhost', path: '/api/auth', secure: false, httpOnly: true, sameSite: 'Strict', expires: 1893456000 },
      { name: 'theme', value: 'dark', domain: 'localhost', path: '/', secure: false, httpOnly: false },
    ],
    local: { signIn: '1' },
    session: { pass: secret2 },
  });
  assert.ok(lines(r).includes('session customer saved (cookies 2, localStorage 1, sessionStorage 1)'), r.stdout);
  const printed = r.stdout + r.stderr + fs.readFileSync(path.join(t.out, 'drive.log'), 'utf8');
  assert.ok(!printed.includes(secret) && !printed.includes(secret2));
  assert.equal(calls(t.log).find((c) => c.method === 'Storage.getCookies').sessionId, undefined);
});

test('the saved session file is readable by its owner only', (t) => {
  if (process.platform === 'win32') return t.skip('no POSIX modes on Windows');
  const { t: c, r } = saved(uniq('a'), uniq('b'));
  assert.equal(r.status, 0, r.stderr);
  fs.chmodSync(sessionPath(c, 'customer'), 0o644);
  const again = runDrive(c);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.statSync(sessionPath(c, 'customer')).mode & 0o077, 0);
});

for (const [label, reply] of [['not the app', val({ origin: 'null', local: {}, session: {} })], ['no value', {}]]) {
  test(`save-session on a page that is not the app fails the step and saves nothing (${label})`, () => {
    const t = setup([{ 'save-session': 'customer' }], { cdp: { replies: { 'Runtime.evaluate': [reply] } } });
    const r = runDrive(t);
    assert.equal(r.status, 1);
    assert.ok(lines(r).includes('fail 1 save-session customer: save-session needs a page of the app; add a go step first'), r.stdout);
    assert.equal(fs.existsSync(sessionPath(t, 'customer')), false);
  });
}

test('a save-session name with a slash exits 2 before any browser starts', () => {
  const t = setup([{ 'save-session': '../x' }]);
  const r = runDrive(t);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /step 1: save-session name may only use letters, digits, dot, dash and underscore/);
  assert.equal(fs.existsSync(t.log), false);
});

const ARGS = ['/account', '--viewports', '390x844', '--session', 'customer'];
const at = (t) => path.join(t.out, 'account@390x844.png');
const fresh = () => {
  const { t, r } = saved(uniq('a'), uniq('b'));
  assert.equal(r.status, 0, r.stderr);
  fs.rmSync(t.log);
  return t;
};
const written = (content) => {
  const t = setup([]);
  fs.mkdirSync(path.dirname(sessionPath(t, 'customer')), { recursive: true });
  fs.writeFileSync(sessionPath(t, 'customer'), typeof content === 'string' ? content : JSON.stringify(content));
  return t;
};

test('a session saved by drive is restored by capture before the first page, then deleted', () => {
  const secret = uniq('c');
  const { t, r } = saved(secret, uniq('d'));
  assert.equal(r.status, 0, r.stderr);
  fs.rmSync(t.log);
  const s = runShots(t, ARGS, { 'Runtime.evaluate': [val('/account/')] });
  assert.equal(s.status, 0, s.stderr);
  const c = calls(t.log);
  const set = c.find((x) => x.method === 'Storage.setCookies');
  assert.equal(set.sessionId, undefined);
  assert.deepEqual(set.params.cookies, [
    { name: 'refresh', value: secret, domain: 'localhost', path: '/api/auth', secure: false, httpOnly: true, sameSite: 'Strict', expires: 1893456000 },
    { name: 'theme', value: 'dark', domain: 'localhost', path: '/', secure: false, httpOnly: false },
  ]);
  const script = c.findIndex((x) => x.method === 'Page.addScriptToEvaluateOnNewDocument');
  assert.ok(script >= 0 && script < c.findIndex((x) => x.method === 'Page.navigate'));
  assert.deepEqual(lines(s), [at(t)]);
  assert.equal(fs.existsSync(sessionPath(t, 'customer')), false);
});

test('the restore script fills missing items on the saved origin only, keeps present ones and keeps odd values exact', () => {
  const t = written({ origin: 'http://localhost:9', cookies: [], local: { signIn: '1', kept: 'old' }, session: { pass: 'a"b\n</script>\u2028c' } });
  const s = runShots(t, ARGS, { 'Runtime.evaluate': [val('/account')] });
  assert.equal(s.status, 0, s.stderr);
  const { source } = calls(t.log).find((x) => x.method === 'Page.addScriptToEvaluateOnNewDocument').params;
  const store = (init = {}) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
  };
  const here = { location: { origin: 'http://localhost:9' }, localStorage: store({ kept: 'new' }), sessionStorage: store() };
  vm.runInNewContext(source, here);
  assert.deepEqual(Object.fromEntries(here.localStorage.m), { kept: 'new', signIn: '1' });
  assert.equal(here.sessionStorage.getItem('pass'), 'a"b\n</script>\u2028c');
  const other = { location: { origin: 'http://elsewhere.test' }, localStorage: store(), sessionStorage: store() };
  vm.runInNewContext(source, other);
  assert.equal(other.localStorage.m.size + other.sessionStorage.m.size, 0);
  assert.equal(calls(t.log).some((x) => x.method === 'Storage.setCookies'), false);
});

test('with a session, a page that lands on another path fails the run naming both and its picture is removed', () => {
  const t = fresh();
  const s = runShots(t, ARGS, { 'Runtime.evaluate': [val('/login')] });
  assert.equal(s.status, 1);
  assert.equal(s.stderr.trim(), 'browser: /account landed on /login; sign in and save the session again, or pass --allow-redirect /account if it redirects by design');
  assert.equal(s.stdout, '');
  assert.equal(fs.existsSync(at(t)), false);
  assert.equal(fs.existsSync(sessionPath(t, 'customer')), false);
});

test('--allow-redirect lets a route that redirects by design pass', () => {
  const t = fresh();
  const s = runShots(t, [...ARGS, '--allow-redirect', '/account'], { 'Runtime.evaluate': [val('/login')] });
  assert.equal(s.status, 0, s.stderr);
  assert.deepEqual(lines(s), [at(t)]);
});

test('--keep-session leaves the session file in place', () => {
  const t = fresh();
  const s = runShots(t, [...ARGS, '--keep-session'], { 'Runtime.evaluate': [val('/account')] });
  assert.equal(s.status, 0, s.stderr);
  assert.equal(fs.existsSync(sessionPath(t, 'customer')), true);
});

test('without --session capture sends no session calls and prints only file lines', () => {
  const t = setup([]);
  const s = runShots(t, ['/account', '--viewports', '390x844']);
  assert.equal(s.status, 0, s.stderr);
  const methods = calls(t.log).map((x) => x.method);
  for (const m of ['Storage.setCookies', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate']) assert.ok(!methods.includes(m), m);
  assert.deepEqual(lines(s), [at(t)]);
});

test('a missing session exits 2 with one line before any browser starts', () => {
  const t = setup([]);
  const s = runShots(t, ARGS);
  assert.equal(s.status, 2);
  assert.equal(s.stderr.trim(), 'browser: no saved session "customer"; run a drive steps file that ends with { "save-session": "customer" }');
  assert.equal(fs.existsSync(t.log), false);
});

test('a session older than 12 hours exits 2 and is deleted', () => {
  const t = fresh();
  const old = new Date(Date.now() - 13 * 3600 * 1000);
  fs.utimesSync(sessionPath(t, 'customer'), old, old);
  const s = runShots(t, ARGS);
  assert.equal(s.status, 2);
  assert.equal(s.stderr.trim(), 'browser: saved session "customer" is older than 12 hours; sign in and save it again');
  assert.equal(fs.existsSync(t.log), false);
  assert.equal(fs.existsSync(sessionPath(t, 'customer')), false);
});

test('an unreadable session exits 2', () => {
  const t = written('{');
  const s = runShots(t, ARGS);
  assert.equal(s.status, 2);
  assert.equal(s.stderr.trim(), 'browser: saved session "customer" is unreadable; sign in and save it again');
  assert.equal(fs.existsSync(sessionPath(t, 'customer')), false);
});

test('a session whose local or session value is null or an array exits 2 as unreadable', () => {
  for (const bad of [{ local: null, session: {} }, { local: [], session: {} }, { local: {}, session: null }, { local: {}, session: [] }]) {
    const s = runShots(written({ origin: 'http://localhost:9', cookies: [], ...bad }), ARGS);
    assert.equal(s.status, 2);
    assert.equal(s.stderr.trim(), 'browser: saved session "customer" is unreadable; sign in and save it again');
  }
});

test('--keep-session or --allow-redirect without --session exits 2 with the usage line', () => {
  for (const extra of [['--keep-session'], ['--allow-redirect', '/account']]) {
    const s = runShots(setup([]), ['/account', ...extra]);
    assert.equal(s.status, 2);
    assert.match(s.stderr, /^usage: shots.mjs /);
  }
});

test('a session name with a slash exits 2 and deletes nothing', () => {
  const t = written({ origin: 'http://localhost:9', cookies: [], local: {}, session: {} });
  const outside = path.join(path.dirname(sessionPath(t, 'x')), '..', 'victim.json');
  fs.writeFileSync(outside, '{}');
  const s = runShots(t, ['/account', '--session', '../victim']);
  assert.equal(s.status, 2);
  assert.equal(s.stderr.trim(), 'browser: session name may only use letters, digits, dot, dash and underscore');
  assert.equal(fs.existsSync(outside), true);
});

test('a terminated capture still deletes the session file', async (t) => {
  if (process.platform === 'win32') return t.skip('no POSIX signals on Windows');
  const c = fresh();
  fs.writeFileSync(path.join(c.dir, 'cdp.json'), JSON.stringify({ replies: {} }));
  c.env.FAKE_CDP_MODE = 'hang';
  const child = spawn(process.execPath, [shots, c.out, ...ARGS], { cwd: c.dir, env: withEnv(c.env), stdio: 'ignore' });
  const done = new Promise((res) => child.on('exit', res));
  for (let i = 0; i < 200 && !(fs.existsSync(c.log) && fs.readFileSync(c.log, 'utf8').includes('Page.navigate')); i++) await new Promise((r) => setTimeout(r, 50));
  child.kill('SIGTERM');
  await done;
  assert.equal(fs.existsSync(sessionPath(c, 'customer')), false);
});

function plan(t) {
  const file = sessionPath(t, 'customer');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return file;
}
const stage = (secret) => setup([{ 'save-session': 'customer' }], { cdp: { replies: { 'Storage.getCookies': [cookies(secret)], 'Runtime.evaluate': [val({ origin: 'http://localhost:9', local: {}, session: {} })] } } });

test('a link already at the session file path is replaced and its target is left unchanged', (t) => {
  if (process.platform === 'win32') return t.skip('symlinks need extra rights on Windows');
  const c = stage(uniq('a'));
  const file = plan(c);
  const target = path.join(c.dir, 'target.txt');
  fs.writeFileSync(target, 'untouched');
  fs.symlinkSync(target, file);
  const r = runDrive(c);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'untouched');
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).cookies.length > 0);
});

test('a sessions folder that is a link to another folder is refused and nothing is written there', (t) => {
  if (process.platform === 'win32') return t.skip('symlinks need extra rights on Windows');
  const c = stage(uniq('a'));
  const file = sessionPath(c, 'customer');
  const elsewhere = path.join(c.dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(path.dirname(path.dirname(file)), { recursive: true });
  fs.symlinkSync(elsewhere, path.dirname(file));
  const r = runDrive(c);
  assert.equal(r.status, 1);
  assert.ok(r.stdout.includes(path.dirname(file)), r.stdout);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('capture refuses a session read through a sessions folder that is a link', (t) => {
  if (process.platform === 'win32') return t.skip('symlinks need extra rights on Windows');
  const c = setup([]);
  const file = sessionPath(c, 'customer');
  const elsewhere = path.join(c.dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'customer.json'), JSON.stringify({ origin: 'http://localhost:9', cookies: [], local: {}, session: {} }));
  fs.mkdirSync(path.dirname(path.dirname(file)), { recursive: true });
  fs.symlinkSync(elsewhere, path.dirname(file));
  const s = runShots(c, ARGS);
  assert.equal(s.status, 2);
  assert.ok(s.stderr.includes(path.dirname(file)), s.stderr);
  assert.equal(fs.existsSync(c.log), false);
  assert.equal(fs.existsSync(path.join(elsewhere, 'customer.json')), true);
});
