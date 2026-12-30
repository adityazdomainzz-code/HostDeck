import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isAdmin, mine, owns } from './access.js';
import { assertQuota } from './quota.js';
import { backupServer, getServer, restoreServer } from './minecraft.js';
import { appVolumes, getApp, startApp, stopApp } from './apps.js';
import { config } from './config.js';
import { all, exec, get, getSetting, insert, log, setSetting, update } from './db.js';
import { getDatabase, sqliteFile } from './databases.js';
import { engines } from './engines/index.js';
import { run } from './lib/exec.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { createQueue, exclusive } from './lib/util.js';
import { S, body } from './lib/validate.js';
import { getSite } from './sites.js';
import { getReadyVps, withVps } from './vps.js';
import { applyRuntime, siteHome } from './webserver.js';

const LONG = { timeout: 3600_000 };
const queue = createQueue(); // one backup at a time keeps disk load bearable
const shell = (script, args, opts) => run('bash', ['-o', 'pipefail', '-c', script, 'bash', ...args], { ...LONG, ...opts });

const kinds = {
  vps: {
    find: (id) => { const v = getReadyVps(id); return { label: v.name, extension: engines[v.engine].backupExtension }; },
    backup: (id, file) => withVps(id, 'Backup', (vps, engine) => engine.backup(vps, file)),
    restore: (id, file) => withVps(id, 'Backup restore', async (vps, engine) => {
      await engine.restoreBackup(vps, file);
      if (engine.restoreDropsSnapshots) exec('DELETE FROM snapshots WHERE vps_id = ?', vps.id);
    }),
  },
  site: {
    find: (id) => {
      const s = getSite(id);
      if (!['static', 'php', 'node'].includes(s.type)) throw bad('This website has no files of its own to back up');
      return { label: s.domain, extension: 'site.tar.gz' };
    },
    backup: (id, file) => {
      const home = siteHome(getSite(id));
      return run('tar', ['-czf', file, '--numeric-owner', '-C', path.dirname(home), path.basename(home)], LONG);
    },
    restore: async (id, file) => {
      const home = siteHome(getSite(id));
      // Unpack next to the site and swap, so a broken archive never leaves a half-restored site.
      const tmp = await mkdtemp(path.join(config.webRoot, '.restore-'));
      try {
        await run('tar', ['-xzpf', file, '--numeric-owner', '-C', tmp], LONG);
        const old = path.join(tmp, 'previous');
        await rename(home, old).catch((err) => { if (err.code !== 'ENOENT') throw err; });
        await rename(path.join(tmp, path.basename(home)), home);
        if (getSite(id).user_id) await applyRuntime(getSite(id)); // the container still holds the old folder
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    },
  },
  minecraft: {
    find: (id) => {
      const s = getServer(id);
      if (s.status !== 'ready') throw conflict('This Minecraft server is not ready');
      return { label: s.name, extension: 'minecraft.tar.gz' };
    },
    backup: backupServer,
    restore: restoreServer,
  },
  app: {
    find: (id) => {
      const a = getApp(id);
      if (a.status !== 'ready') throw conflict('This app is not ready');
      return { label: a.slug, extension: 'app.tar.gz' };
    },
    backup: (id, file) => withStoppedApp(id, async (volumes, root) => {
      await run('tar', ['-czf', file, '--numeric-owner', '-C', root, ...volumes.map((v) => `${v}/_data`)], LONG);
    }),
    restore: (id, file) => withStoppedApp(id, async (volumes, root) => {
      for (const v of volumes) await run('find', [`${root}/${v}/_data`, '-mindepth', '1', '-delete'], LONG);
      await run('tar', ['-xzpf', file, '--numeric-owner', '-C', root, ...volumes.map((v) => `${v}/_data`)], LONG);
    }),
  },
  database: {
    find: (id) => ({ label: getDatabase(id).name, extension: getDatabase(id).engine === 'sqlite' ? 'db.gz' : 'sql.gz' }),
    backup: async (id, file) => {
      const { engine, name } = getDatabase(id);
      if (engine === 'mysql') await shell('mariadb-dump --single-transaction --routines --triggers -- "$1" | gzip > "$2"', [name, file]);
      if (engine === 'postgres') await shell('runuser -u postgres -- pg_dump --clean --if-exists -- "$1" | gzip > "$2"', [name, file], { cwd: '/' });
      if (engine === 'sqlite') {
        const copy = `${file}.copy`;
        await run('sqlite3', [sqliteFile(name), `.backup '${copy}'`], LONG);
        await shell('gzip -c "$1" > "$2"; code=$?; rm -f "$1"; exit $code', [copy, file]);
      }
    },
    restore: async (id, file) => {
      const { engine, name } = getDatabase(id);
      if (engine === 'mysql') await shell('gunzip -c "$2" | mariadb -- "$1"', [name, file]);
      if (engine === 'postgres') await shell('gunzip -c "$2" | runuser -u postgres -- psql -X -q --single-transaction -v ON_ERROR_STOP=1 -d "$1" > /dev/null', [name, file], { cwd: '/' });
      if (engine === 'sqlite') {
        const copy = `${sqliteFile(name)}.restore`;
        try {
          await shell('gunzip -c "$1" > "$2"', [file, copy]);
          await run('sqlite3', [sqliteFile(name), `.restore '${copy}'`], LONG);
        } finally {
          await rm(copy, { force: true });
        }
      }
    },
  },
};

async function withStoppedApp(id, fn) {
  const app = getApp(id);
  return exclusive(`app-${app.id}`, 'Backup', async () => {
    const volumes = await appVolumes(app);
    const root = `${(await run('docker', ['info', '--format', '{{.DockerRootDir}}'])).trim()}/volumes`;
    await stopApp(app);
    try {
      return await fn(volumes, root);
    } finally {
      await startApp(app);
    }
  });
}

const TABLE = { vps: 'vps', site: 'sites', app: 'apps', database: 'databases', minecraft: 'minecraft' };

function startBackup(kind, refId, scheduled = false) {
  const { label, extension } = kinds[kind].find(refId);
  const owner = get(`SELECT user_id FROM ${TABLE[kind]} WHERE id = ?`, refId)?.user_id || null;
  if (!scheduled) assertQuota(owner, { backups: 1 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  const row = { user_id: owner, kind, ref_id: refId, label, scheduled: scheduled ? 1 : 0, created: Date.now(), file: '' };
  const id = insert('backups', row);
  const file = path.join(config.backupsDir, `${kind}-${label}-${stamp}-${id}.${extension}`);
  update('backups', id, { file });
  const done = queue(async () => {
    try {
      await mkdir(config.backupsDir, { recursive: true, mode: 0o700 });
      const fs = await statfs(config.backupsDir);
      if (fs.bavail * fs.bsize < 2 ** 30) throw new Error('Less than 1 GB of disk space is free');
      await writeFile(file, '', { mode: 0o600 });
      await kinds[kind].backup(refId, file);
      update('backups', id, { status: 'ready', size: (await stat(file)).size });
      log(`Backup of ${label} finished`);
    } catch (err) {
      await rm(file, { force: true });
      update('backups', id, { status: 'error', error: err.message });
      log(`Backup of ${label} failed: ${err.message}`, 'error');
    }
  });
  return { id, done };
}

function getBackup(id) {
  const row = get('SELECT * FROM backups WHERE id = ?', id);
  if (!row) throw notFound('Backup');
  return row;
}
async function removeBackup(row) {
  await rm(row.file, { force: true });
  exec('DELETE FROM backups WHERE id = ?', row.id);
}

const targets = () => [
  ...all("SELECT id, user_id, name AS label FROM minecraft WHERE status = 'ready'").map((r) => ({ kind: 'minecraft', ...r })),
  ...all("SELECT id, user_id, name AS label FROM vps WHERE status = 'ready'").map((r) => ({ kind: 'vps', ...r })),
  ...all("SELECT id, user_id, domain AS label FROM sites WHERE type IN ('static','php','node')").map((r) => ({ kind: 'site', ...r })),
  ...all("SELECT id, user_id, slug AS label FROM apps WHERE status = 'ready'").map((r) => ({ kind: 'app', ...r })),
  ...all('SELECT id, user_id, name AS label FROM databases').map((r) => ({ kind: 'database', ...r })),
];

const DEFAULT_SCHEDULE = { enabled: false, hour: 3, keep: 7 };

async function runSchedule(schedule) {
  for (const target of targets()) {
    try {
      await startBackup(target.kind, target.id, true).done;
    } catch (err) {
      log(`Scheduled backup of ${target.label} failed: ${err.message}`, 'error');
    }
    // Only finished backups count, so a week of failures never deletes the last good copy.
    const finished = all("SELECT * FROM backups WHERE kind = ? AND ref_id = ? AND scheduled = 1 AND status = 'ready' ORDER BY id DESC", target.kind, target.id);
    for (const old of finished.slice(schedule.keep)) await removeBackup(old);
  }
}

export function startBackups() {
  exec("UPDATE backups SET status = 'error', error = 'The panel restarted during this backup' WHERE status = 'running'");
  exec("UPDATE backups SET status = 'ready', error = 'The panel restarted during a restore. Restore again.' WHERE status = 'restoring'");
  setInterval(() => {
    const schedule = getSetting('backupSchedule', DEFAULT_SCHEDULE);
    const now = new Date();
    const today = now.toDateString();
    if (!schedule.enabled || now.getHours() !== schedule.hour || getSetting('lastScheduledBackup') === today) return;
    setSetting('lastScheduledBackup', today);
    runSchedule(schedule).catch((err) => log(`Scheduled backups: ${err.message}`, 'error'));
  }, 30_000).unref();
}

export function registerBackups(app) {
  app.get('/api/backups', async (req) => ({
    backups: mine(req, all('SELECT * FROM backups ORDER BY id DESC')).map(({ file, ...b }) => ({ ...b, fileName: path.basename(file), scheduled: !!b.scheduled })),
    targets: mine(req, targets()),
    ...(isAdmin(req) && { schedule: getSetting('backupSchedule', DEFAULT_SCHEDULE), directory: config.backupsDir }),
  }));

  app.post('/api/backups', {
    schema: { body: body(['kind', 'id'], { kind: { enum: Object.keys(kinds) }, id: { type: 'integer' } }) },
  }, async (req, reply) => {
    if (!owns(req.session, TABLE[req.body.kind], req.body.id)) throw notFound('Item');
    reply.code(202);
    return { id: startBackup(req.body.kind, req.body.id).id };
  });

  app.put('/api/backups/schedule', {
    schema: { body: body(['enabled', 'hour', 'keep'], {
      enabled: { type: 'boolean' }, hour: { type: 'integer', minimum: 0, maximum: 23 }, keep: { type: 'integer', minimum: 1, maximum: 90 },
    }) },
  }, async (req) => {
    setSetting('backupSchedule', req.body);
    log(`Daily backups turned ${req.body.enabled ? 'on' : 'off'}`);
    return { ok: true };
  });

  // Large restores outlast a browser request, so this answers at once and the list shows the progress.
  app.post('/api/backups/:id/restore', { schema: { params: S.id } }, async (req, reply) => {
    const row = getBackup(req.params.id);
    if (row.status !== 'ready') throw conflict('This backup is not complete');
    if (!owns(req.session, TABLE[row.kind], row.ref_id)) throw notFound('The original');
    kinds[row.kind].find(row.ref_id); // fails with a clear message when the original was deleted
    update('backups', row.id, { status: 'restoring', error: null });
    queue(() => kinds[row.kind].restore(row.ref_id, row.file)).then(() => {
      update('backups', row.id, { status: 'ready' });
      log(`Backup of ${row.label} restored`, 'warning');
    }, (err) => {
      update('backups', row.id, { status: 'ready', error: `Restore failed: ${err.message}` });
      log(`Restoring ${row.label} failed: ${err.message}`, 'error');
    });
    reply.code(202);
    return { ok: true };
  });

  app.get('/api/backups/:id/download', { schema: { params: S.id } }, async (req, reply) => {
    const row = getBackup(req.params.id);
    if (row.status !== 'ready') throw conflict('This backup is not complete');
    reply.header('Content-Disposition', `attachment; filename="${path.basename(row.file)}"`);
    reply.header('Content-Length', (await stat(row.file)).size);
    reply.type('application/octet-stream');
    return reply.send(createReadStream(row.file));
  });

  app.delete('/api/backups/:id', { schema: { params: S.id } }, async (req) => {
    const row = getBackup(req.params.id);
    if (['running', 'restoring'].includes(row.status)) throw conflict('This backup is in use right now');
    await removeBackup(row);
    log(`Backup of ${row.label} deleted`);
    return { ok: true };
  });
}
