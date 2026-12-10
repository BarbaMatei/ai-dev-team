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
  fs.writeFileSync(file, JSON.stringify({ origin, cookies: kept, local, session }), { mode: 0o600 });
  return { cookies: kept.length, local: Object.keys(local).length, session: Object.keys(session).length };
}
