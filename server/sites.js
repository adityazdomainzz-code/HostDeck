import { resolve4 } from 'node:dns/promises';
import os from 'node:os';
import { all, exec, get, getSetting, insert, log, update } from './db.js';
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

export const siteFields = {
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
export async function toRow(input, existing = {}) {
  const row = {
    type: input.type ?? existing.type,
    ssl: input.ssl ?? existing.ssl ?? 'auto',
    www: (input.www ?? !!(existing.www ?? 1)) ? 1 : 0,
    target: (input.target ?? existing.target ?? '').trim(),
    php_version: '', start_command: '', port: null,
    redirects: JSON.stringify(input.redirects ?? JSON.parse(existing.redirects || '[]')),
  };
  for (const r of JSON.parse(row.redirects)) {
    if (!PATH.test(r.from)) throw bad(`"${r.from}" is not a valid path. Start it with a slash, for example /old-page`);
    if (!r.to || !URL_OR_PATH.test(r.to)) throw bad(`"${r.to}" is not a valid redirect target`);
  }
  if (row.type === 'php') {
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
  if (row.type === 'redirect' && !(/^https?:\/\//.test(row.target) && URL_OR_PATH.test(row.target))) throw bad('Enter the full address to redirect to, starting with https://');
  if (!['proxy', 'redirect'].includes(row.type)) row.target = '';
  return row;
}

export function assertDomainFree(domain) {
  const bare = domain.replace(/^www\./, '');
  const clash = all('SELECT domain, www FROM sites').some((s) =>
    s.domain === domain || (s.www && `www.${s.domain}` === domain) || s.domain === `www.${bare}`);
  if (clash || domain === getSetting('panelDomain', '')) throw conflict(`${domain} is already in use on this server`);
}

export async function createSite(domain, input, extra = {}) {
  if (domain.startsWith('www.')) throw bad('Enter the domain without www. The www address is set up automatically.');
  assertDomainFree(domain);
  const row = await toRow(input);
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

const present = async (site) => ({
  ...site,
  www: !!site.www,
  redirects: JSON.parse(site.redirects),
  root: ['static', 'php', 'node'].includes(site.type) ? web.siteRoot(site) : null,
  certificate: site.ssl === 'off' ? null : await web.certificate(site.domain),
  running: site.type === 'node' ? await web.nodeActive(site) : null,
});

export function registerSites(app) {
  app.get('/api/sites', async () => ({
    sites: await Promise.all(all('SELECT * FROM sites ORDER BY domain').map(present)),
    phpVersions: await web.phpVersions(),
    publicIp: config.publicIp,
  }));
  app.get('/api/sites/:id/dns', { schema: { params: S.id } }, async (req) => dnsState(getSite(req.params.id).domain));

  app.post('/api/sites', {
    schema: { body: body(['domain', 'type'], { domain: S.domain, ...siteFields }) },
  }, async (req) => exclusive('sites', 'Changing a website', async () => {
    const { domain, ...input } = req.body;
    return present(await createSite(domain, input));
  }));

  app.patch('/api/sites/:id', {
    schema: { params: S.id, body: body([], siteFields) },
  }, async (req) => exclusive('sites', 'Changing a website', async () => {
    const before = getSite(req.params.id);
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
    if (site.type !== 'node') throw bad('This is not a Node.js website');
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
