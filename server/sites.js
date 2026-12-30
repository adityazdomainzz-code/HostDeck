import { resolve4 } from 'node:dns/promises';
import os from 'node:os';
import { open, stat } from 'node:fs/promises';
import { isAdmin, mine, ownerId } from './access.js';
import { all, exec, get, getSetting, insert, log, update } from './db.js';
import { assertQuota } from './quota.js';
import { folderSize } from './services.js';
import { config } from './config.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { exclusive, freePort } from './lib/util.js';
import { S, body } from './lib/validate.js';
import * as web from './webserver.js';

const TYPES = ['static', 'php', 'node', 'proxy', 'redirect'];
// Caddy treats spaces, quotes and braces specially, so none of them are accepted.
const PATH = /^\/[\w\-./~%*]*$/;
const URL_OR_PATH = /^(?:https?:\/\/[\w.-]+(?::\d{1,5})?)?(?:\/[\w\-./~%?=&+#:@!,]*)?$/;
const PROXY_TARGET = /^(?:https?:\/\/)?[\w.-]+:\d{1,5}$/;

export function getSite(id) {
  const site = get('SELECT * FROM sites WHERE id = ?', id);
  if (!site) throw notFound('Website');
  return site;
}

const IP = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F]*:[0-9a-fA-F:.]+)(?:\/\d{1,3})?$/;
const optionFields = {
  maintenance: { type: 'boolean' }, hsts: { type: 'boolean' }, spa: { type: 'boolean' }, phpErrors: { type: 'boolean' },
  phpMemory: { enum: [128, 256, 512, 1024] }, uploadMb: { enum: [16, 64, 128, 256, 512] },
  blockedIps: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 50 } },
  passwordUser: { type: 'string', pattern: '^[A-Za-z0-9_.-]{0,40}$' }, password: { type: 'string', maxLength: 72 },
};
/** Merges new options into the stored ones. The site password is stored only as a hash. */
async function toOptions(input, stored) {
  const { password, ...rest } = input;
  const next = { ...stored, ...rest };
  for (const ip of next.blockedIps || []) if (!IP.test(ip)) throw bad(`"${ip}" is not an IP address or network`);
  if (rest.passwordUser === '') delete next.passwordHash;
  else if (password) {
    if (!/^[\x20-\x7e]{6,72}$/.test(password)) throw bad('The site password needs 6 to 72 letters, digits or symbols');
    if (!next.passwordUser) throw bad('Enter a username for the site password');
    next.passwordHash = await web.hashSitePassword(password);
  } else if (rest.passwordUser && !stored.passwordHash) throw bad('Enter a password');
  return next;
}

export const siteFields = {
  options: body([], optionFields),
  type: { enum: TYPES },
  ssl: { enum: ['auto', 'internal', 'off'] },
  www: { type: 'boolean' },
  target: { type: 'string', maxLength: 300 },
  phpVersion: { type: 'string', maxLength: 5 },
  startCommand: { type: 'string', maxLength: 300 },
  redirects: { type: 'array', maxItems: 100, items: body(['from', 'to', 'code'], {
    from: { type: 'string', maxLength: 300 }, to: { type: 'string', maxLength: 500 }, code: { enum: [301, 302] },
  }) },
};

/** Checks user input and turns it into database columns. */
export async function toRow(input, existing = {}, owner = existing.user_id || null) {
  const row = {
    type: input.type ?? existing.type,
    ssl: input.ssl ?? existing.ssl ?? 'auto',
    www: (input.www ?? !!(existing.www ?? 1)) ? 1 : 0,
    target: (input.target ?? existing.target ?? '').trim(),
    php_version: '', start_command: '', port: null,
    options: JSON.stringify(await toOptions(input.options || {}, JSON.parse(existing.options || '{}'))),
    redirects: JSON.stringify(input.redirects ?? JSON.parse(existing.redirects || '[]')),
  };
  for (const r of JSON.parse(row.redirects)) {
    if (!PATH.test(r.from)) throw bad(`"${r.from}" is not a valid path. Start it with a slash, for example /old-page`);
    if (!r.to || !URL_OR_PATH.test(r.to)) throw bad(`"${r.to}" is not a valid redirect target`);
  }
  const container = owner && ['static', 'php', 'node'].includes(row.type);
  if (container) {
    const used = new Set(all('SELECT port FROM sites WHERE port IS NOT NULL').map((r) => r.port));
    row.port = existing.port || await freePort(config.nodePorts, used);
  }
  if (row.type === 'php' && !owner) {
    const versions = await web.phpVersions();
    row.php_version = input.phpVersion || existing.php_version || versions[0] || '';
    if (!versions.includes(row.php_version)) throw bad('This PHP version is not installed on the server');
  }
  if (row.type === 'node') {
    row.start_command = (input.startCommand || existing.start_command || 'npm start').trim();
    if (!/^[\x20-\x7e]+$/.test(row.start_command)) throw bad('The start command must be a single line');
    const used = new Set(all('SELECT port FROM sites WHERE port IS NOT NULL').map((r) => r.port));
    row.port = existing.port || await freePort(config.nodePorts, used);
  }
  if (row.type === 'proxy' && !PROXY_TARGET.test(row.target)) throw bad('Enter the proxy target as host:port, for example 10.77.0.10:3000');
  // A customer's proxy must not reach the panel's internal services, only the customer's own servers.
  if (row.type === 'proxy' && owner) {
    const host = row.target.replace(/^https?:\/\//, '').split(':')[0];
    const app = existing.app_id && row.target === existing.target;
    if (!app && !get('SELECT 1 FROM vps WHERE ip = ? AND user_id = ?', host, owner)) throw bad('Enter the private address of one of your own VPS instances');
  }
  if (row.type === 'redirect' && !(/^https?:\/\//.test(row.target) && URL_OR_PATH.test(row.target))) throw bad('Enter the full address to redirect to, starting with https://');
  if (!['proxy', 'redirect'].includes(row.type)) row.target = '';
  return row;
}

export function assertDomainFree(domain, owner = null) {
  if (owner) {
    // Nobody may take a subdomain of a domain that belongs to someone else on this server.
    const others = [...all('SELECT domain, user_id FROM sites').filter((s) => s.user_id !== owner).map((s) => s.domain), getSetting('panelDomain', '')].filter(Boolean);
    if (others.some((d) => domain.endsWith(`.${d}`) || d.endsWith(`.${domain}`))) throw conflict(`${domain} belongs to a domain that is already used on this server`);
  }
  const bare = domain.replace(/^www\./, '');
  const clash = all('SELECT domain, www FROM sites').some((s) =>
    s.domain === domain || (s.www && `www.${s.domain}` === domain) || s.domain === `www.${bare}`);
  if (clash || domain === getSetting('panelDomain', '')) throw conflict(`${domain} is already in use on this server`);
}

export async function createSite(domain, input, extra = {}) {
  if (domain.startsWith('www.')) throw bad('Enter the domain without www. The www address is set up automatically.');
  const owner = extra.user_id || null;
  const row = extra.app_id ? { ...await toRow(input, { app_id: extra.app_id, target: input.target }, owner) } : await toRow(input, {}, owner);
  assertDomainFree(domain, owner);
  if (owner && await stat(web.siteHome({ domain })).catch(() => null)) throw conflict('Files of an earlier website with this name are still on the server. Please contact support.');
  if (!extra.app_id) assertQuota(owner, { sites: 1 });
  const id = insert('sites', { domain, ...row, ...extra, created: Date.now() });
  const site = getSite(id);
  try {
    await web.applyRuntime(site);
    await web.applyCaddy();
  } catch (err) {
    exec('DELETE FROM sites WHERE id = ?', id);
    await web.removeRuntime(site, { deleteFiles: false }).catch(() => {});
    throw err;
  }
  log(`${domain}: website added`);
  return site;
}

export async function deleteSite(site, { deleteFiles }) {
  exec('DELETE FROM sites WHERE id = ?', site.id);
  await web.applyCaddy();
  await web.removeRuntime(site, { deleteFiles });
  log(`${site.domain}: website removed${deleteFiles ? ' with its files' : ''}`);
}

function serverAddresses() {
  const own = Object.values(os.networkInterfaces()).flat().map((i) => i.address);
  return new Set([config.publicIp, ...own].filter(Boolean));
}
async function dnsState(domain) {
  const addresses = await resolve4(domain).catch(() => []);
  const mine = serverAddresses();
  return { addresses, ok: addresses.some((a) => mine.has(a)) };
}

const present = async (site) => {
  const { passwordHash, ...options } = JSON.parse(site.options || '{}');
  return {
  ...site,
  options: { ...options, hasPassword: !!passwordHash },
  owner: site.user_id ? get('SELECT username FROM users WHERE id = ?', site.user_id)?.username : null,
  container: web.inContainer(site),
  www: !!site.www,
  redirects: JSON.parse(site.redirects),
  root: ['static', 'php', 'node'].includes(site.type) ? web.siteRoot(site) : null,
  certificate: site.ssl === 'off' ? null : await web.certificate(site.domain),
  running: site.type === 'node' || web.inContainer(site) ? await web.nodeActive(site) : null,
  };
};

/** Summary of the last visits, read from the end of the site's access log. */
export function summarize(lines, now = Date.now()) {
  const recent = [];
  const hours = Array.from({ length: 24 }, (_, i) => ({ at: Math.floor(now / 3600_000 - 23 + i) * 3600_000, visits: 0 }));
  const pages = new Map();
  const visitors = new Set();
  let errors = 0;
  let bytes = 0;
  for (const line of lines) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry.request) continue;
    const at = Math.round((typeof entry.ts === 'number' ? entry.ts : Date.parse(entry.ts) / 1000) * 1000);
    const ip = entry.request.client_ip || entry.request.remote_ip || (entry.request.remote_addr || '').replace(/:\d+$/, '');
    const row = { at, ip, method: entry.request.method, path: entry.request.uri, status: entry.status };
    recent.push(row);
    const hour = hours.find((h) => at >= h.at && at < h.at + 3600_000);
    if (!hour) continue;
    hour.visits++;
    visitors.add(ip);
    bytes += entry.size || 0;
    if (row.status >= 500) errors++;
    const page = row.path.split('?')[0];
    pages.set(page, (pages.get(page) || 0) + 1);
  }
  return {
    hours, visitors: visitors.size, requests: hours.reduce((n, h) => n + h.visits, 0), errors, bytes,
    pages: [...pages].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([page, count]) => ({ page, count })),
    recent: recent.slice(-60).reverse(),
  };
}
async function visits(site) {
  const TAIL = 4 << 20;
  const handle = await open(`/var/log/caddy/${site.domain}.log`).catch(() => null);
  if (!handle) return summarize([]);
  try {
    const { size } = await stat(`/var/log/caddy/${site.domain}.log`);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(size, TAIL)), 0, Math.min(size, TAIL), Math.max(0, size - TAIL));
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    // A deleted website may have used the same domain; its old visits belong to somebody else.
    return summarize((size > TAIL ? lines.slice(1) : lines).filter((l) => l && Number(/"ts":([\d.]+)/.exec(l)?.[1] || 0) * 1000 >= site.created - 1000));
  } finally {
    await handle.close();
  }
}

export function registerSites(app) {
  app.get('/api/sites', async (req) => ({
    sites: await Promise.all(mine(req, all('SELECT * FROM sites ORDER BY domain')).map(present)),
    phpVersions: await web.phpVersions(),
    publicIp: config.publicIp,
  }));
  app.get('/api/sites/:id', { schema: { params: S.id } }, async (req) => {
    const site = getSite(req.params.id);
    return {
      ...await present(site), publicIp: config.publicIp, phpVersions: await web.phpVersions(),
      size: ['static', 'php', 'node'].includes(site.type) ? await folderSize(web.siteRoot(site)) : 0,
    };
  });
  app.get('/api/sites/:id/visits', { schema: { params: S.id } }, async (req) => visits(getSite(req.params.id)));
  app.get('/api/sites/:id/dns', { schema: { params: S.id } }, async (req) => dnsState(getSite(req.params.id).domain));

  app.post('/api/sites', {
    schema: { body: body(['domain', 'type'], { domain: S.domain, ...siteFields }) },
  }, async (req) => exclusive('sites', 'Changing a website', async () => {
    const { domain, ...input } = req.body;
    const owner = ownerId(req);
    if (owner && input.type === 'static') input.type = 'php'; // the same container serves both
    return present(await createSite(domain, input, owner ? { user_id: owner } : {}));
  }));

  app.patch('/api/sites/:id', {
    schema: { params: S.id, body: body([], siteFields) },
  }, async (req) => exclusive('sites', 'Changing a website', async () => {
    const before = getSite(req.params.id);
    if (before.app_id && !isAdmin(req)) { delete req.body.type; delete req.body.target; }
    const undo = Object.fromEntries(Object.entries(before).filter(([k]) => !['id', 'domain', 'created'].includes(k)));
    update('sites', before.id, await toRow(req.body, before));
    const site = getSite(before.id);
    try {
      await web.applyRuntime(site);
      await web.applyCaddy();
    } catch (err) {
      update('sites', before.id, undo);
      await web.applyRuntime(before).catch(() => {});
      throw err;
    }
    log(`${site.domain}: website settings changed`);
    return present(site);
  }));

  app.delete('/api/sites/:id', {
    schema: { params: S.id, querystring: { type: 'object', properties: { files: { type: 'boolean', default: false } } } },
  }, async (req) => exclusive('sites', 'Changing a website', async () => {
    await deleteSite(getSite(req.params.id), { deleteFiles: req.query.files });
    return { ok: true };
  }));

  const nodeSite = (id) => {
    const site = getSite(id);
    if (site.type !== 'node' && !web.inContainer(site)) throw bad('This website has no process of its own');
    return site;
  };
  app.get('/api/sites/:id/logs', { schema: { params: S.id } }, async (req) => ({ logs: await web.nodeLogs(nodeSite(req.params.id)) }));
  app.post('/api/sites/:id/restart', { schema: { params: S.id } }, async (req) => {
    await web.restartNode(nodeSite(req.params.id));
    return { ok: true };
  });
  app.post('/api/sites/:id/npm-install', { schema: { params: S.id } }, async (req) => {
    const site = nodeSite(req.params.id);
    return exclusive(`site-${site.id}`, 'npm install', async () => {
      const output = await web.installPackages(site);
      await web.restartNode(site);
      return { output };
    });
  });
}
