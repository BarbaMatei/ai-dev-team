import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function stateDir(root) {
  const key = crypto.createHash('sha1').update(root).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), 'ai-dev-team-browser', key);
}

export const sessionFile = (root, name) => path.join(stateDir(root), 'sessions', `${name}.json`);

const PAGE = '({ origin: location.origin, local: { ...localStorage }, session: { ...sessionStorage } })';

const refuse = (message) => Object.assign(new Error(message), { code: 2 });

export function checkPrivate(file) {
  if (typeof process.getuid !== 'function') return;
  for (let dir = path.dirname(file), i = 0; i < 3; dir = path.dirname(dir), i++) {
    let st;
    try {
      st = fs.lstatSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o022) !== 0) throw refuse(`browser: session folder ${dir} is not a private folder of this user; remove it and try again`);
  }
}

export async function saveSession(page, browserSend, file) {
  const r = await page.send('Runtime.evaluate', { expression: PAGE, returnByValue: true });
  const where = r.result?.value;
  if (typeof where?.origin !== 'string' || !/^https?:\/\//.test(where.origin)) throw new Error('save-session needs a page of the app; add a go step first');
  const { cookies } = await browserSend('Storage.getCookies', {});
  const kept = cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(c.sameSite && { sameSite: c.sameSite }),
    ...(!c.session && { expires: c.expires }),
  }));
  const { origin, local, session } = where;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  checkPrivate(file);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, JSON.stringify({ origin, cookies: kept, local, session }), { flag: 'wx', mode: 0o600 });
  return { cookies: kept.length, local: Object.keys(local).length, session: Object.keys(session).length };
}

const HOURS_12 = 12 * 3600 * 1000;
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function readSession(file, name, now = Date.now()) {
  let stat;
  checkPrivate(file);
  try {
    stat = fs.statSync(file);
  } catch {
    throw refuse(`browser: no saved session "${name}"; run a drive steps file that ends with { "save-session": "${name}" }`);
  }
  if (stat.mtimeMs < now - HOURS_12) throw refuse(`browser: saved session "${name}" is older than 12 hours; sign in and save it again`);
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof s.origin !== 'string' || !Array.isArray(s.cookies) || !isPlain(s.local) || !isPlain(s.session)) throw new Error('shape');
    return s;
  } catch {
    throw refuse(`browser: saved session "${name}" is unreadable; sign in and save it again`);
  }
}

export function restoreScript({ origin, local, session }) {
  const saved = JSON.stringify({ origin, local, session });
  return `(() => {
  const s = ${saved};
  if (location.origin !== s.origin) return;
  for (const [store, items] of [[localStorage, s.local], [sessionStorage, s.session]]) {
    for (const k of Object.keys(items)) if (store.getItem(k) === null) store.setItem(k, items[k]);
  }
})();`;
}

export async function applySession(page, browserSend, state) {
  if (state.cookies.length) await browserSend('Storage.setCookies', { cookies: state.cookies });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: restoreScript(state) });
}
