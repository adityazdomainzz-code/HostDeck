import { X509Certificate } from 'node:crypto';
import { chmod, chown, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { all, getSetting } from './db.js';
import { config } from './config.js';
import { run, tryRun } from './lib/exec.js';
import { createQueue } from './lib/util.js';

const queue = createQueue();

export const siteUser = (site) => `hdsite${site.id}`;
export const siteHome = (site) => path.join(config.webRoot, site.domain);
export const siteRoot = (site) => path.join(siteHome(site), site.type === 'node' ? 'app' : 'public');
const poolSocket = (site) => `/run/php/hostdeck-${site.id}.sock`;
const nodeUnit = (site) => `hostdeck-site-${site.id}.service`;

export async function phpVersions() {
  const versions = await readdir('/etc/php').catch(() => []);
  const found = [];
  for (const v of versions) if (await stat(`/etc/php/${v}/fpm/pool.d`).catch(() => null)) found.push(v);
  return found.sort().reverse();
}

/* ---------- Caddy ---------- */

function tlsLine(ssl, email) {
  if (ssl === 'internal') return '  tls internal';
  return ssl === 'auto' && email ? `  tls ${email}` : null;
}

/** Virtual-host config for one site. Every value has passed a strict pattern before it gets here. */
export function siteConfig(site, email) {
  const scheme = site.ssl === 'off' ? 'http://' : '';
  const tls = tlsLine(site.ssl, email);
  const lines = [`# ${site.domain} - written by HostDeck, changes here are overwritten`];
  if (site.www) {
    lines.push(`${scheme}www.${site.domain} {`, tls,
      `  redir ${site.ssl === 'off' ? 'http' : 'https'}://${site.domain}{uri} permanent`, '}', '');
  }
  lines.push(`${scheme}${site.domain} {`, tls, '  encode zstd gzip',
    '  header {', '    X-Content-Type-Options nosniff', '    -Server', '  }');
  for (const r of JSON.parse(site.redirects)) lines.push(`  redir ${r.from} ${r.to} ${r.code}`);
  if (site.type === 'static' || site.type === 'php') {
    lines.push(`  root * ${siteRoot(site)}`, '  @private path */.git* */.env* */.ht*', '  error @private 404');
    if (site.type === 'php') lines.push(`  php_fastcgi unix/${poolSocket(site)}`);
    lines.push('  file_server');
  } else if (site.type === 'node') {
    lines.push(`  reverse_proxy 127.0.0.1:${site.port}`);
  } else if (site.type === 'proxy') {
    lines.push(`  reverse_proxy ${site.target}`);
  } else {
    lines.push(`  redir ${site.target.replace(/\/$/, '')}{uri} permanent`);
  }
  lines.push('  log {', `    output file /var/log/caddy/${site.domain}.log {`, '      roll_size 20MiB', '      roll_keep 5', '    }', '  }', '}', '');
  return lines.filter((l) => l !== null).join('\n');
}

function panelConfig(domain, email) {
  return [`${domain} {`, tlsLine('auto', email), `  reverse_proxy https://127.0.0.1:${config.port} {`,
    '    transport http {', '      tls_insecure_skip_verify', '    }', '  }', '}', ''].filter((l) => l !== null).join('\n');
}

const exists = (file) => stat(file).then(() => true, () => false);

/** Writes all site files, checks them with Caddy, and puts the old files back if Caddy rejects them. */
export const applyCaddy = () => queue(async () => {
  const email = getSetting('acmeEmail', '');
  const next = `${config.caddyDir}.next`;
  const old = `${config.caddyDir}.old`;
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { recursive: true });
  await chmod(next, 0o755);
  for (const site of all('SELECT * FROM sites')) {
    await writeFile(path.join(next, `site-${site.id}.caddy`), siteConfig(site, email), { mode: 0o644 });
  }
  const panelDomain = getSetting('panelDomain', '');
  if (panelDomain) await writeFile(path.join(next, 'panel.caddy'), panelConfig(panelDomain, email), { mode: 0o644 });

  await rm(old, { recursive: true, force: true });
  if (await exists(config.caddyDir)) await rename(config.caddyDir, old);
  await rename(next, config.caddyDir);
  try {
    // Validate as the caddy user: validating as root would create log files that Caddy cannot write.
    await run('runuser', ['-u', 'caddy', '--', 'caddy', 'validate', '--config', config.caddyfile, '--adapter', 'caddyfile'],
      { cwd: '/', env: { HOME: '/var/lib/caddy' } });
    await run('systemctl', ['reload-or-restart', 'caddy'], { timeout: 60_000 });
  } catch (err) {
    await rm(config.caddyDir, { recursive: true, force: true });
    if (await exists(old)) await rename(old, config.caddyDir);
    else await mkdir(config.caddyDir);
    await tryRun('systemctl', ['reload-or-restart', 'caddy']);
    // Caddy logs JSON lines first; only its final message is useful.
    const reason = err.message.split('Error: ').at(-1);
    throw Object.assign(new Error(`The web server rejected the configuration: ${reason}`), { statusCode: 500, expose: true });
  }
  await rm(old, { recursive: true, force: true });
});

/** Reads the certificate Caddy obtained for a domain, if there is one. */
export async function certificate(domain) {
  const base = '/var/lib/caddy/.local/share/caddy/certificates';
  for (const issuer of await readdir(base).catch(() => [])) {
    const pem = await readFile(path.join(base, issuer, domain, `${domain}.crt`)).catch(() => null);
    if (!pem) continue;
    const cert = new X509Certificate(pem);
    return { issuer: issuer === 'local' ? 'Self-signed' : /O=(.+)/.exec(cert.issuer)?.[1] || issuer, expires: Date.parse(cert.validTo) };
  }
  return null;
}

/* ---------- Per-site user and files ---------- */

const STARTER = {
  static: ['index.html', (d) => `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${d}</title></head>\n<body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh">\n<main><h1>${d} is live</h1><p>Replace this file with your website.</p></main>\n</body>\n</html>\n`],
  php: ['index.php', (d) => `<?php\necho '<h1>${d} is live</h1><p>PHP ' . PHP_VERSION . '</p>';\n`],
  node: ['server.js', (d) => `import http from 'node:http';\n\n// HostDeck sets PORT and HOST; the web server forwards visitors to this address.\nconst { PORT, HOST } = process.env;\nhttp.createServer((req, res) => {\n  res.setHeader('Content-Type', 'text/html; charset=utf-8');\n  res.end('<h1>${d} is live</h1><p>Node.js ' + process.version + '</p>');\n}).listen(PORT, HOST);\n`],
};

/** Each site has its own Linux user, so a hacked site cannot read the files of another. */
export async function prepareFiles(site) {
  const user = siteUser(site);
  if (!(await tryRun('id', ['-u', user]))) {
    await run('useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', siteHome(site), '--shell', '/usr/sbin/nologin', user]);
  }
  const uid = Number(await run('id', ['-u', user]));
  const caddyGid = Number(await run('id', ['-g', 'caddy']));
  await mkdir(config.webRoot, { recursive: true });
  const own = async (target, mode) => {
    await chown(target, uid, caddyGid);
    await chmod(target, mode);
  };
  const root = siteRoot(site);
  const isNew = !(await exists(root));
  await mkdir(root, { recursive: true });
  await own(siteHome(site), 0o2750);
  if (!isNew) {
    // Files kept from a deleted site belong to that site's old user; hand them over.
    if ((await stat(root)).uid !== uid) await run('chown', ['-R', '-h', `${uid}:${caddyGid}`, siteHome(site)]);
    return;
  }
  await own(root, 0o2750);
  if (!STARTER[site.type]) return;
  const [name, content] = STARTER[site.type];
  await writeFile(path.join(root, name), content(site.domain));
  await own(path.join(root, name), 0o640);
  if (site.type === 'node') {
    await writeFile(path.join(root, 'package.json'), `${JSON.stringify({ name: 'site', private: true, type: 'module', scripts: { start: 'node server.js' } }, null, 2)}\n`);
    await own(path.join(root, 'package.json'), 0o640);
  }
}

/* ---------- PHP and Node.js runtimes ---------- */

export function phpPool(site) {
  const user = siteUser(site);
  return `; ${site.domain} - written by HostDeck
[hostdeck-${site.id}]
user = ${user}
group = caddy
listen = ${poolSocket(site)}
listen.owner = caddy
listen.group = caddy
listen.mode = 0660
pm = ondemand
pm.max_children = 10
pm.process_idle_timeout = 30s
pm.max_requests = 500
php_admin_value[open_basedir] = ${siteHome(site)}:/tmp:${config.sqliteDir}
php_admin_value[upload_max_filesize] = 128M
php_admin_value[post_max_size] = 128M
php_admin_value[memory_limit] = 256M
`;
}

async function writePool(site, version) {
  const file = `/etc/php/${version}/fpm/pool.d/hostdeck-${site.id}.conf`;
  await writeFile(file, phpPool(site));
  try {
    await run(`php-fpm${version}`, ['-t']);
    await run('systemctl', ['reload-or-restart', `php${version}-fpm`]);
  } catch (err) {
    await rm(file, { force: true });
    throw err;
  }
}
async function removePools(site, keepVersion) {
  for (const version of await phpVersions()) {
    const file = `/etc/php/${version}/fpm/pool.d/hostdeck-${site.id}.conf`;
    if (version === keepVersion || !(await exists(file))) continue;
    await rm(file);
    await tryRun('systemctl', ['reload-or-restart', `php${version}-fpm`]);
  }
}

export function nodeService(site) {
  return `# ${site.domain} - written by HostDeck
[Unit]
Description=HostDeck site ${site.domain}
After=network.target
StartLimitIntervalSec=0

[Service]
User=${siteUser(site)}
Group=caddy
UMask=0027
WorkingDirectory=${siteRoot(site)}
Environment=NODE_ENV=production HOST=127.0.0.1 PORT=${site.port} HOME=${siteHome(site)}
Environment=PATH=${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin
ExecStart=/bin/sh ${config.siteScripts}/${site.id}.sh
Restart=always
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=${siteHome(site)}
MemoryMax=1G
TasksMax=512

[Install]
WantedBy=multi-user.target
`;
}

async function writeNodeService(site) {
  await mkdir(config.siteScripts, { recursive: true });
  // The start command lives in its own file, so it needs no systemd escaping.
  await writeFile(path.join(config.siteScripts, `${site.id}.sh`), `exec ${site.start_command}\n`, { mode: 0o644 });
  await writeFile(`/etc/systemd/system/${nodeUnit(site)}`, nodeService(site));
  await run('systemctl', ['daemon-reload']);
  await run('systemctl', ['enable', nodeUnit(site)]);
  await run('systemctl', ['restart', nodeUnit(site)]);
}
async function removeNodeService(site) {
  const file = `/etc/systemd/system/${nodeUnit(site)}`;
  if (!(await exists(file))) return;
  await tryRun('systemctl', ['disable', '--now', nodeUnit(site)]);
  await rm(file, { force: true });
  await rm(path.join(config.siteScripts, `${site.id}.sh`), { force: true });
  await tryRun('systemctl', ['daemon-reload']);
}

/** Brings users, files and runtimes in line with the site's settings. */
export async function applyRuntime(site) {
  if (['static', 'php', 'node'].includes(site.type)) await prepareFiles(site);
  if (site.type === 'php') await writePool(site, site.php_version);
  await removePools(site, site.type === 'php' ? site.php_version : null);
  if (site.type === 'node') await writeNodeService(site);
  else await removeNodeService(site);
}
export async function removeRuntime(site, { deleteFiles }) {
  await removePools(site, null);
  await removeNodeService(site);
  if (deleteFiles) {
    await rm(siteHome(site), { recursive: true, force: true });
    await tryRun('userdel', [siteUser(site)]);
  }
}

export const nodeLogs = async (site) =>
  (await tryRun('journalctl', ['-u', nodeUnit(site), '-n', '200', '--no-pager', '-o', 'short-iso'])) || '';
export const nodeActive = async (site) =>
  (await tryRun('systemctl', ['is-active', nodeUnit(site)])) !== null;
export const restartNode = (site) => run('systemctl', ['restart', nodeUnit(site)]);
export const installPackages = (site) => run('runuser', ['-u', siteUser(site), '--', 'env',
  `HOME=${siteHome(site)}`, `PATH=${path.dirname(process.execPath)}:/usr/bin:/bin`, 'npm', 'install', '--no-audit', '--no-fund'],
{ cwd: siteRoot(site), timeout: 600_000 });
