import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectRoot } from '../scripts/lib/project.mjs';

const drive = fileURLToPath(new URL('../scripts/drive.mjs', import.meta.url));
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
