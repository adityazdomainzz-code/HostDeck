import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mine, ownerId } from './access.js';
import { APP_MEMORY } from './catalog.js';
import { assertQuota } from './quota.js';
import { all, exec, get, insert, log, update } from './db.js';
import { config } from './config.js';
import { run, tryRun } from './lib/exec.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { exclusive, freePort, randomPassword } from './lib/util.js';
import { S, body } from './lib/validate.js';
import { assertDomainFree, createSite, deleteSite } from './sites.js';

const mariadb = (db, password) => ({
  image: 'mariadb:11.4',
  restart: 'unless-stopped',
  environment: { MARIADB_DATABASE: db, MARIADB_USER: db, MARIADB_PASSWORD: password, MARIADB_RANDOM_ROOT_PASSWORD: 'yes' },
  volumes: ['db:/var/lib/mysql'],
  healthcheck: { test: ['CMD', 'healthcheck.sh', '--connect', '--innodb_initialized'], interval: '5s', timeout: '5s', retries: 60 },
});
const afterDb = { db: { condition: 'service_healthy' } };

/** Each app returns its services, volumes and the credentials to show the user. `web` gets the public port. */
const CATALOG = {
  wordpress: {
    name: 'WordPress', category: 'Website', memoryMb: 512,
    description: 'The most popular website builder and blog. Choose the admin account on first visit.',
    build: () => {
      const password = randomPassword();
      return {
        port: 80,
        services: {
          web: {
            image: 'wordpress:6-apache', depends_on: afterDb,
            environment: { WORDPRESS_DB_HOST: 'db', WORDPRESS_DB_NAME: 'wordpress', WORDPRESS_DB_USER: 'wordpress', WORDPRESS_DB_PASSWORD: password },
            volumes: ['data:/var/www/html'],
          },
          db: mariadb('wordpress', password),
        },
        volumes: ['data', 'db'],
        credentials: { 'Setup page': '/wp-admin/install.php', 'Database user': 'wordpress', 'Database password': password },
      };
    },
  },
  ghost: {
    name: 'Ghost', category: 'Publishing', memoryMb: 1024,
    description: 'Fast publishing platform for blogs and newsletters. Create the owner account at /ghost.',
    build: ({ url }) => {
      const password = randomPassword();
      return {
        port: 2368,
        services: {
          web: {
            image: 'ghost:6-alpine', depends_on: afterDb,
            environment: {
              url, server__host: '0.0.0.0', database__client: 'mysql', database__connection__host: 'db', database__connection__user: 'ghost',
              database__connection__password: password, database__connection__database: 'ghost',
            },
            volumes: ['content:/var/lib/ghost/content'],
          },
          // Ghost supports MySQL 8 only, not MariaDB.
          db: {
            image: 'mysql:8.4', restart: 'unless-stopped',
            environment: { MYSQL_DATABASE: 'ghost', MYSQL_USER: 'ghost', MYSQL_PASSWORD: password, MYSQL_RANDOM_ROOT_PASSWORD: 'yes' },
            volumes: ['db:/var/lib/mysql'],
            healthcheck: { test: ['CMD-SHELL', 'mysqladmin ping -h 127.0.0.1 -u ghost -p"$MYSQL_PASSWORD" --silent'], interval: '5s', timeout: '5s', retries: 60 },
          },
        },
        volumes: ['content', 'db'],
        credentials: { 'Admin page': '/ghost', 'Database user': 'ghost', 'Database password': password },
      };
    },
  },
  nextcloud: {
    name: 'Nextcloud', category: 'Files', memoryMb: 1024,
    description: 'Your own cloud for files, calendars and contacts. The admin account is created for you.',
    build: ({ url }) => {
      const password = randomPassword();
      const admin = randomPassword(16);
      const { protocol, host, hostname } = new URL(url);
      return {
        port: 80,
        services: {
          web: {
            image: 'nextcloud:apache', depends_on: afterDb,
            environment: {
              MYSQL_HOST: 'db', MYSQL_DATABASE: 'nextcloud', MYSQL_USER: 'nextcloud', MYSQL_PASSWORD: password,
              NEXTCLOUD_ADMIN_USER: 'admin', NEXTCLOUD_ADMIN_PASSWORD: admin, NEXTCLOUD_TRUSTED_DOMAINS: `${hostname} ${host}`,
              OVERWRITEPROTOCOL: protocol.slice(0, -1), OVERWRITECLIURL: url, TRUSTED_PROXIES: '172.16.0.0/12 192.168.0.0/16',
              PHP_UPLOAD_LIMIT: '10G',
            },
            volumes: ['data:/var/www/html'],
          },
          db: mariadb('nextcloud', password),
        },
        volumes: ['data', 'db'],
        credentials: { 'Admin user': 'admin', 'Admin password': admin, 'Database password': password },
      };
    },
  },
  nodejs: {
    name: 'Node.js app', category: 'Developer', memoryMb: 256,
    description: 'Runs an app from a public Git repository, or a sample app if you leave the address empty.',
    options: { repo: true, startCommand: true },
    build: ({ repo, startCommand }) => ({
      port: 3000,
      services: {
        web: {
          image: 'node:24-bookworm', working_dir: '/app',
          environment: { PORT: '3000', HOST: '0.0.0.0', NODE_ENV: 'production', REPO: repo, START: startCommand || 'npm start' },
          volumes: ['app:/app'],
          command: ['sh', '-c', [
            'set -e',
            'if [ -z "$(ls -A /app)" ]; then',
            '  if [ -n "$REPO" ]; then git clone --depth 1 -- "$REPO" /app; else',
            '    printf \'%s\' \'{"name":"app","private":true,"scripts":{"start":"node server.js"}}\' > package.json',
            '    printf \'%s\\n\' "require(\'http\').createServer((q, r) => r.end(\'Your Node.js app is running\\n\')).listen(process.env.PORT)" > server.js',
            '  fi',
            'fi',
            'if [ -f package.json ]; then npm install --include=dev --no-audit --no-fund; fi',
            'exec sh -c "$START"',
          ].join('\n')],
        },
      },
      volumes: ['app'],
      credentials: repo ? { Repository: repo, 'Start command': startCommand || 'npm start' } : {},
    }),
  },
};

const project = (app) => `hdapp-${app.slug}`;
export const appDir = (app) => path.join(config.appsDir, app.slug);
const composeFile = (app) => path.join(appDir(app), 'compose.json');
const compose = (app, args, opts) =>
  run('docker', ['compose', '-p', project(app), '-f', composeFile(app), ...args], opts);
/** Compose expands $NAME in values; doubling the sign keeps passwords and scripts literal. */
const escapeDollars = (value) => JSON.parse(JSON.stringify(value).replaceAll('$', '$$$$'));

export function composeSpec(app, spec) {
  const services = structuredClone(spec.services);
  services.web.restart = 'unless-stopped';
  if (app.user_id) {
    // A customer's app cannot use more memory than its plan counts for it.
    for (const service of Object.values(services)) Object.assign(service, { mem_limit: `${APP_MEMORY[app.type] * 2}m`, cpus: 1.5, pids_limit: 512 });
  }
  services.web.ports = [`${app.public ? '0.0.0.0' : '127.0.0.1'}:${app.port}:${spec.port}`];
  return { services: escapeDollars(services), volumes: Object.fromEntries(spec.volumes.map((v) => [v, {}])) };
}

export function getApp(id) {
  const app = get('SELECT * FROM apps WHERE id = ?', id);
  if (!app) throw notFound('App');
  return app;
}
export const stopApp = (app) => compose(app, ['stop'], { timeout: 180_000 });
export const startApp = (app) => compose(app, ['up', '-d'], { timeout: 1800_000 });
/** Docker volume names that belong to an app, for backups. */
export async function appVolumes(app) {
  const out = await run('docker', ['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project(app)}`]);
  return out.split('\n').filter(Boolean);
}

async function install(app) {
  try {
    await startApp(app);
    update('apps', app.id, { status: 'ready' });
    log(`${app.slug}: ${CATALOG[app.type].name} installed`);
  } catch (err) {
    await tryRun('docker', ['compose', '-p', project(app), '-f', composeFile(app), 'down', '-v'], { timeout: 180_000 });
    update('apps', app.id, { status: 'error', error: err.message });
    log(`${app.slug}: installing ${CATALOG[app.type].name} failed: ${err.message}`, 'error');
  }
}

async function states() {
  const out = await tryRun('docker', ['ps', '-a', '--filter', 'label=com.docker.compose.service=web', '--format',
    '{{.Label "com.docker.compose.project"}}\t{{.State}}']);
  return new Map((out || '').split('\n').filter(Boolean).map((l) => l.split('\t')));
}

export function startApps() {
  exec("UPDATE apps SET status = 'error', error = 'The panel restarted during installation. Delete the app and try again.' WHERE status = 'installing'");
}

export function registerApps(app) {
  app.get('/api/apps', async (req) => {
    const running = await states();
    return {
      catalog: Object.entries(CATALOG).map(([id, a]) => ({
        id, name: a.name, category: a.category, description: a.description, memoryMb: a.memoryMb, options: a.options || {},
      })),
      installed: mine(req, all('SELECT * FROM apps ORDER BY id DESC')).map((row) => ({
        ...row,
        public: !!row.public,
        owner: row.user_id ? get('SELECT username FROM users WHERE id = ?', row.user_id)?.username : null,
        name: CATALOG[row.type].name,
        credentials: JSON.parse(row.credentials),
        state: row.status === 'ready' ? running.get(project(row)) || 'missing' : row.status,
      })),
    };
  });

  app.post('/api/apps', {
    schema: { body: body(['type', 'slug'], {
      type: { enum: Object.keys(CATALOG) }, slug: S.vpsName, domain: { anyOf: [S.domain, { const: '' }] },
      repo: { type: 'string', maxLength: 300, default: '' }, startCommand: { type: 'string', maxLength: 300, default: '' },
    }) },
  }, async (req, reply) => exclusive('sites', 'Installing an app', async () => {
    const { type, slug, domain, repo, startCommand } = req.body;
    if (repo && !/^https:\/\/[\w.-]+\/[\w\-./~]+$/.test(repo)) throw bad('Enter the repository address as https://…');
    if (get('SELECT 1 FROM apps WHERE slug = ?', slug)) throw conflict(`An app named ${slug} already exists`);
    if (!domain && !config.publicIp) throw bad('Enter a domain: the public address of this server is not known');
    const owner = ownerId(req);
    if (owner && !domain) throw bad('Enter a domain for this app');
    if (domain) assertDomainFree(domain, owner);
    const port = await freePort(config.appPorts, new Set(all('SELECT port FROM apps').map((r) => r.port)));
    const url = domain ? `https://${domain}` : `http://${config.publicIp}:${port}`;
    const row = { user_id: owner, slug, type, port, public: domain ? 0 : 1, url };
    const spec = CATALOG[type].build({ url, repo, startCommand });

    await mkdir(appDir(row), { recursive: true, mode: 0o700 });
    await writeFile(composeFile(row), JSON.stringify(composeSpec(row, spec), null, 2), { mode: 0o600 });
    await chmod(composeFile(row), 0o600);
    assertQuota(owner, { apps: 1, memoryMb: APP_MEMORY[type] });
    const id = insert('apps', { ...row, credentials: JSON.stringify(spec.credentials), created: Date.now() });
    if (domain) {
      try {
        await createSite(domain, { type: 'proxy', target: `127.0.0.1:${port}`, www: false }, { app_id: id, user_id: owner });
      } catch (err) {
        exec('DELETE FROM apps WHERE id = ?', id);
        await rm(appDir(row), { recursive: true, force: true });
        throw err;
      }
    }
    install(getApp(id));
    reply.code(202);
    return { id };
  }));

  app.post('/api/apps/:id/:action(start|stop|restart)', {
    schema: { params: { type: 'object', properties: { ...S.id.properties, action: { type: 'string' } } } },
  }, async (req) => {
    const target = getApp(req.params.id);
    if (target.status !== 'ready') throw conflict('This app is not installed yet');
    return exclusive(`app-${target.id}`, 'Changing the app', async () => {
      if (req.params.action !== 'start') await stopApp(target);
      if (req.params.action !== 'stop') await startApp(target);
      log(`${target.slug}: ${req.params.action}`);
      return { ok: true };
    });
  });

  app.get('/api/apps/:id/logs', { schema: { params: S.id } }, async (req) => ({
    logs: await compose(getApp(req.params.id), ['logs', '--no-color', '--tail', '200'], { timeout: 20_000 }),
  }));

  app.delete('/api/apps/:id', { schema: { params: S.id } }, async (req) => {
    const target = getApp(req.params.id);
    if (target.status === 'installing') throw conflict('Wait until the installation has finished');
    return exclusive(`app-${target.id}`, 'Deleting the app', () => exclusive('sites', 'Deleting an app', async () => {
      await compose(target, ['down', '-v', '--remove-orphans'], { timeout: 180_000 });
      const site = get('SELECT * FROM sites WHERE app_id = ?', target.id);
      if (site) await deleteSite(site, { deleteFiles: false });
      await rm(appDir(target), { recursive: true, force: true });
      exec('DELETE FROM apps WHERE id = ?', target.id);
      log(`${target.slug}: app and its data deleted`);
      return { ok: true };
    }));
  });
}
