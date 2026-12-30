import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { authorize } from './access.js';
import { all, exec, get, getSetting, insert, log } from './db.js';
import { config } from './config.js';
import { HttpError, bad, conflict } from './lib/errors.js';
import { body } from './lib/validate.js';
import { planOf, usage } from './quota.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = '__Host-hostdeck';
const PARAMS = { N: 1 << 16, r: 8, p: 1, maxmem: 128 << 20 };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32, PARAMS);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((s) => Buffer.from(s, 'hex'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 32, PARAMS), key);
}
const dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));

export async function setAdminPassword(password, username = 'admin') {
  const hash = await hashPassword(password);
  const user = get('SELECT id FROM users WHERE username = ?', username);
  if (user) {
    exec('UPDATE users SET password = ? WHERE id = ?', hash, user.id);
    exec('DELETE FROM sessions WHERE user_id = ?', user.id);
  } else {
    insert('users', { username, password: hash, role: 'admin', created: Date.now() });
  }
}

const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function sessionFrom(req) {
  const match = /(?:^|;\s*)__Host-hostdeck=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '');
  if (!match) return null;
  const token = digest(match[1]);
  const row = get(`SELECT s.token, s.user_id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
                   WHERE s.token = ? AND s.expires > ? AND u.blocked = 0`, token, Date.now());
  return row || null;
}
export const sessionValid = (token) =>
  !!get('SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ? AND u.blocked = 0', token, Date.now());

/** True when the browser says the request came from the panel's own pages. */
export function sameOrigin(req) {
  const { origin, host } = req.headers;
  if (!origin) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Five wrong passwords from one address lock that address out for 15 minutes.
const failures = new Map();
const WINDOW = 15 * 60_000;
const recentFailures = (ip) => (failures.get(ip) || []).filter((t) => t > Date.now() - WINDOW);
setInterval(() => {
  for (const [ip, times] of signups) if (times.at(-1) < Date.now() - 3600_000) signups.delete(ip);
  for (const ip of failures.keys()) if (!recentFailures(ip).length) failures.delete(ip);
  exec('DELETE FROM sessions WHERE expires < ?', Date.now());
}, WINDOW).unref();

const cookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

const signups = new Map();
const RESERVED = new Set(['admin', 'administrator', 'root', 'support', 'hostdeck']);

function account(userId) {
  const { username, email, role } = get('SELECT username, email, role FROM users WHERE id = ?', userId);
  return role === 'admin' ? { username, role } : { username, email, role, plan: planOf(userId), usage: usage(userId) };
}
function signIn(user, req, reply) {
  const token = crypto.randomBytes(32).toString('base64url');
  const maxAge = config.sessionHours * 3600;
  insert('sessions', { token: digest(token), user_id: user.id, expires: Date.now() + maxAge * 1000 });
  log(`${user.username} signed in from ${req.ip}`);
  reply.header('Set-Cookie', cookie(token, maxAge));
  return account(user.id);
}

export function registerAuth(app) {
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const changesState = !['GET', 'HEAD'].includes(req.method);
    if (changesState && !sameOrigin(req)) throw new HttpError(403, 'Request blocked: wrong origin');
    if (req.routeOptions.config?.public) return;
    req.session = sessionFrom(req);
    if (!req.session) throw new HttpError(401, 'Please sign in');
    authorize(req);
  });

  app.post('/api/login', {
    config: { public: true },
    schema: { body: {
      type: 'object', required: ['username', 'password'],
      properties: { username: { type: 'string', maxLength: 64 }, password: { type: 'string', maxLength: 256 } },
    } },
  }, async (req, reply) => {
    const attempts = recentFailures(req.ip);
    if (attempts.length >= 5) throw new HttpError(429, 'Too many failed sign-ins. Try again in 15 minutes.');
    failures.set(req.ip, [...attempts, Date.now()]); // counted up front so parallel guesses cannot slip through
    const user = get('SELECT * FROM users WHERE username = ?', req.body.username);
    const ok = await verifyPassword(req.body.password, user?.password || dummyHash);
    if (!user || !ok) {
      log(`Failed sign-in from ${req.ip}`, 'warning');
      throw new HttpError(401, 'Wrong username or password');
    }
    failures.delete(req.ip);
    if (user.blocked) throw new HttpError(403, 'This account is blocked. Please contact support.');
    return signIn(user, req, reply);
  });

  app.post('/api/signup', {
    config: { public: true },
    schema: { body: body(['username', 'email', 'password'], {
      username: { type: 'string', pattern: '^[a-z][a-z0-9]{2,19}$' },
      email: { type: 'string', maxLength: 200, pattern: '^[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+$' },
      password: { type: 'string', minLength: 10, maxLength: 256 },
    }) },
  }, async (req, reply) => {
    if (!getSetting('signup', true)) throw new HttpError(403, 'New accounts are closed right now');
    const recent = (signups.get(req.ip) || []).filter((t) => t > Date.now() - 3600_000);
    if (recent.length >= 5) throw new HttpError(429, 'Too many new accounts from your address. Try again in an hour.');
    signups.set(req.ip, [...recent, Date.now()]);
    const { username, email, password } = req.body;
    const hash = await hashPassword(password);
    if (RESERVED.has(username) || get('SELECT 1 FROM users WHERE username = ?', username)) throw conflict('This username is taken');
    if (get('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE', email)) throw conflict('This email address already has an account');
    const id = insert('users', { username, email, password: hash, role: 'customer', created: Date.now() });
    log(`New customer: ${username}`);
    return signIn(get('SELECT * FROM users WHERE id = ?', id), req, reply);
  });

  app.post('/api/logout', async (req, reply) => {
    exec('DELETE FROM sessions WHERE token = ?', req.session.token);
    reply.header('Set-Cookie', cookie('', 0));
    return { ok: true };
  });

  app.get('/api/me', async (req) => account(req.session.user_id));

  app.post('/api/password', {
    schema: { body: {
      type: 'object', required: ['current', 'next'],
      properties: { current: { type: 'string', maxLength: 256 }, next: { type: 'string', maxLength: 256 } },
    } },
  }, async (req) => {
    const user = get('SELECT * FROM users WHERE id = ?', req.session.user_id);
    if (!(await verifyPassword(req.body.current, user.password))) throw bad('Current password is wrong');
    const least = user.role === 'admin' ? 12 : 10;
    if (req.body.next.length < least) throw bad(`Use at least ${least} characters`);
    exec('UPDATE users SET password = ? WHERE id = ?', await hashPassword(req.body.next), user.id);
    exec('DELETE FROM sessions WHERE user_id = ? AND token <> ?', user.id, req.session.token);
    log(`${user.username} changed their password`);
    return { ok: true };
  });

  app.get('/api/activity', async () => all('SELECT * FROM activity ORDER BY id DESC LIMIT 50'));
}
