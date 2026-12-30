import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { isAdmin, mine, ownerId } from './access.js';
import { all, exec, get, getSetting, insert, log, update } from './db.js';
import { assertQuota } from './quota.js';
import { config } from './config.js';
import { engines, engineStatus } from './engines/index.js';
import { OS, cpuSupportsV3 } from './images.js';
import { addForward, allocateAddress, removeForward, syncNetwork } from './network.js';
import { HttpError, bad, conflict, notFound } from './lib/errors.js';
import { currentOperation, exclusive } from './lib/util.js';
import { S, body, checkPassword } from './lib/validate.js';

export function getVps(id) {
  const vps = get('SELECT * FROM vps WHERE id = ?', id);
  if (!vps) throw notFound('VPS');
  return vps;
}
export function getReadyVps(id) {
  const vps = getVps(id);
  if (vps.status !== 'ready') throw conflict('This VPS is not ready');
  return vps;
}
const lockKey = (vps) => `vps-${vps.id}`;
/** Runs one operation at a time on a VPS and records what happened. */
export async function withVps(id, label, fn) {
  const vps = getReadyVps(id);
  return exclusive(lockKey(vps), label, async () => {
    try {
      const result = await fn(vps, engines[vps.engine]);
      log(`${vps.name}: ${label.toLowerCase()} finished`);
      return result;
    } catch (err) {
      log(`${vps.name}: ${label.toLowerCase()} failed: ${err.message}`, 'error');
      err.expose = true; // these messages describe the VPS and are meant for the user
      throw err;
    } finally {
      live.delete(vps.id);
      poll();
    }
  });
}

/* ---------- Live metrics ---------- */

const live = new Map(); // id -> latest computed sample
const previous = new Map(); // id -> last raw counters
const history = new Map(); // id -> samples for the charts
const HISTORY = 180; // 15 minutes at one sample per 5 seconds
const pollErrors = new Map();

let polling = false;
export async function poll() {
  if (polling) return;
  polling = true;
  try {
    const list = all("SELECT * FROM vps WHERE status = 'ready'");
    await Promise.all(Object.entries(engines).map(async ([engineId, engine]) => {
      const mine = list.filter((v) => v.engine === engineId);
      if (!mine.length) return;
      try {
        const stats = await engine.stats(mine);
        pollErrors.delete(engineId);
        for (const vps of mine) record(vps, stats.get(vps.id));
      } catch (err) {
        if (pollErrors.get(engineId) !== err.message) log(`Reading ${engineId} metrics: ${err.message}`, 'error');
        pollErrors.set(engineId, err.message);
        for (const vps of mine) live.set(vps.id, { state: 'unknown' });
      }
    }));
  } finally {
    polling = false;
  }
}

/** Turns ever-growing counters into rates by comparing with the previous sample. */
export function rates(sample, before, vcpus) {
  const seconds = before ? (sample.at - before.at) / 1000 : 0;
  const rate = (key) => (seconds > 0 && sample[key] >= before[key] ? (sample[key] - before[key]) / seconds : 0);
  return {
    cpu: Math.min(100, Math.round((rate('cpuNs') / 1e9 / vcpus) * 1000) / 10),
    rxRate: Math.round(rate('rx')),
    txRate: Math.round(rate('tx')),
  };
}

function record(vps, raw) {
  if (raw.state !== 'running') {
    live.set(vps.id, { state: raw.state });
    previous.delete(vps.id);
    return;
  }
  const sample = { at: Date.now(), ...raw };
  const point = { ...rates(sample, previous.get(vps.id), vps.vcpus), at: sample.at, state: 'running', memory: raw.memory, disk: raw.disk };
  previous.set(vps.id, sample);
  live.set(vps.id, point);
  const series = history.get(vps.id) || [];
  series.push({ at: point.at, cpu: point.cpu, memory: point.memory, rx: point.rxRate, tx: point.txRate });
  history.set(vps.id, series.slice(-HISTORY));
}

export function startVpsMonitor() {
  // Work that was cut off by a restart cannot be resumed; say so instead of showing it as running forever.
  exec("UPDATE vps SET status = 'error', error = 'The panel restarted while this VPS was being created. Delete it and try again.' WHERE status = 'provisioning'");
  exec("UPDATE vps SET status = 'error', error = 'The panel restarted while this VPS was being deleted. Delete it again.' WHERE status = 'deleting'");
  poll();
  setInterval(poll, 5000).unref();
}

/** Containers share the host's kernel as real root in Docker, so customers get the isolated engines unless the administrator decides otherwise. */
export const customerEngines = () => getSetting('customerEngines', ['lxc', 'qemu']);
const ownerName = (row) => (row.user_id ? get('SELECT username FROM users WHERE id = ?', row.user_id)?.username : null);

function present(vps) {
  return {
    ...vps,
    owner: ownerName(vps),
    disk_enforced: !!vps.disk_enforced,
    key_only: !!vps.key_only,
    osLabel: OS[vps.os]?.label || vps.os,
    operation: currentOperation(lockKey(vps)),
    live: live.get(vps.id) || { state: vps.status === 'ready' ? 'unknown' : vps.status },
    forwards: all('SELECT id, proto, host_port, guest_port, note FROM forwards WHERE vps_id = ? ORDER BY id', vps.id),
  };
}

/* ---------- Creating and deleting ---------- */

async function freeDiskGb(dir) {
  for (let path = dir; ; path = path.slice(0, path.lastIndexOf('/')) || '/') {
    const fs = await statfs(path).catch(() => null);
    if (fs) return (fs.bavail * fs.bsize) / 2 ** 30;
  }
}

async function validateNew(req, owner) {
  if (owner && !customerEngines().includes(req.engine)) throw bad('This engine is not available for your account');
  const image = OS[req.os];
  if (!image) throw bad('Unknown operating system');
  const status = (await engineStatus())[req.engine];
  if (!status.ok) throw bad(status.reason);
  if (get('SELECT 1 FROM vps WHERE name = ?', req.name)) throw conflict(`A VPS named ${req.name} already exists`);
  await validateSize(req, image);
  return accessKeys(req, owner);
}

async function validateSize(req, image, existing = false) {
  if (req.vcpus > os.cpus().length) throw bad(`This server has ${os.cpus().length} CPU threads`);
  const totalMb = Math.floor(os.totalmem() / 2 ** 20);
  if (req.memoryMb > totalMb - 512) throw bad(`At most ${totalMb - 512} MB of memory can be assigned on this server`);
  const minMemory = image.minMemory[req.engine] || 128;
  if (req.memoryMb < minMemory) throw bad(`${image.label} needs at least ${minMemory} MB of memory with this engine`);
  const minDisk = image.minDisk[req.engine];
  if (req.diskGb < minDisk) throw bad(`${image.label} needs at least ${minDisk} GB of disk with this engine`);
  if (!existing && req.diskGb > await freeDiskGb(req.engine === 'qemu' ? config.vmDir : '/var/lib')) throw bad('There is not enough free disk space for this size');
  if (image.needsV3Cpu && !(await cpuSupportsV3())) throw bad(`${image.label} needs a processor with AVX2 (x86-64-v3)`);
}

function accessKeys(req, owner) {
  if (req.password) checkPassword(req.password);
  const sshKeys = req.keyIds.map((id) => {
    const key = get('SELECT public_key, user_id FROM ssh_keys WHERE id = ?', id);
    if (!key || (owner && key.user_id !== owner)) throw notFound('SSH key');
    return key.public_key;
  });
  if (!req.password && !sshKeys.length) throw bad('Set a root password or choose an SSH key');
  return sshKeys;
}

async function provision(id, access) {
  const vps = getVps(id);
  const engine = engines[vps.engine];
  const progress = (text) => update('vps', id, { progress: text });
  try {
    await syncNetwork();
    const result = await engine.create(vps, access, progress);
    await syncNetwork(); // the engine may have created its network just now
    update('vps', id, { status: 'ready', progress: null, disk_enforced: result.disk_enforced });
    log(`${vps.name}: VPS created (${vps.engine}, ${OS[vps.os].label})`);
    poll();
  } catch (err) {
    log(`${vps.name}: creating the VPS failed: ${err.message}`, 'error');
    await engine.destroy(vps).catch((e) => log(`${vps.name}: cleanup failed: ${e.message}`, 'error'));
    update('vps', id, { status: 'error', progress: null, error: err.message });
  }
}

/** Customers may only open public ports in their own range. */
function checkPort(req, hostPort) {
  const [low, high] = config.customerPorts;
  if (!isAdmin(req) && hostPort && (hostPort < low || hostPort > high)) throw bad(`Choose a public port between ${low} and ${high}`);
}

export function registerVps(app) {
  app.get('/api/engines', async (req) => ({
    engines: Object.fromEntries(Object.entries(await engineStatus()).map(([id, e]) => [id,
      isAdmin(req) || customerEngines().includes(id) ? e : { ok: false, reason: 'Not available for your account' }])),
    publicIp: config.publicIp,
    portRange: isAdmin(req) ? null : config.customerPorts,
    os: Object.entries(OS).map(([id, o]) => ({ id, label: o.label, minDisk: o.minDisk, minMemory: o.minMemory })),
    limits: { vcpus: os.cpus().length, memoryMb: Math.floor(os.totalmem() / 2 ** 20) - 512 },
  }));

  app.get('/api/vps', async (req) => mine(req, all('SELECT * FROM vps ORDER BY id DESC')).map(present));

  app.get('/api/vps/:id', { schema: { params: S.id } }, async (req) => {
    const vps = getVps(req.params.id);
    return {
      ...present(vps),
      publicIp: config.publicIp,
      history: history.get(vps.id) || [],
      snapshots: all('SELECT id, name, created FROM snapshots WHERE vps_id = ? ORDER BY id DESC', vps.id),
    };
  });

  app.post('/api/vps', {
    schema: { body: body(['name', 'engine', 'os', 'vcpus', 'memoryMb', 'diskGb'], {
      name: S.vpsName,
      engine: { enum: ['docker', 'lxc', 'qemu'] },
      os: { type: 'string' },
      vcpus: { type: 'integer', minimum: 1, maximum: 256 },
      memoryMb: { type: 'integer', minimum: 128 },
      diskGb: { type: 'integer', minimum: 1, maximum: 65536 },
      password: { type: 'string', maxLength: 128, default: '' },
      keyIds: { type: 'array', items: { type: 'integer' }, maxItems: 20, default: [] },
      ports: { type: 'array', maxItems: 20, default: [], items: body(['guestPort'], { guestPort: S.port, hostPort: { type: 'integer', minimum: 0, maximum: 65535, default: 0 } }) },
    }) },
  }, async (req, reply) => {
    const id = await exclusive('vps-create', 'Creating a VPS', async () => {
      const owner = ownerId(req);
      for (const p of req.body.ports) checkPort(req, p.hostPort);
      const sshKeys = await validateNew(req.body, owner);
      const { name, engine, os: osId, vcpus, memoryMb, diskGb, password, ports } = req.body;
      assertQuota(owner, { vps: 1, vcpus, memoryMb, diskGb });
      const vpsId = insert('vps', {
        user_id: owner, name, engine, os: osId, vcpus, memory_mb: memoryMb, disk_gb: diskGb, ...allocateAddress(engine),
        key_only: password ? 0 : 1, progress: 'Starting', created: Date.now(),
      });
      try {
        await addForward(vpsId, { proto: 'tcp', guestPort: 22, note: 'SSH' });
        for (const p of ports) await addForward(vpsId, { proto: 'tcp', guestPort: p.guestPort, hostPort: p.hostPort, range: config.customerPorts });
      } catch (err) {
        exec('DELETE FROM vps WHERE id = ?', vpsId);
        throw err;
      }
      provision(vpsId, { password, sshKeys });
      return vpsId;
    });
    reply.code(202);
    return present(getVps(id));
  });

  app.delete('/api/vps/:id', { schema: { params: S.id } }, async (req) => {
    const vps = getVps(req.params.id);
    if (vps.status === 'provisioning') throw conflict('Wait until the VPS has finished creating');
    return exclusive(lockKey(vps), 'Deleting', async () => {
      update('vps', vps.id, { status: 'deleting' });
      try {
        await engines[vps.engine].destroy(vps);
      } catch (err) {
        update('vps', vps.id, { status: 'error', error: `Deleting failed: ${err.message}` });
        throw err;
      }
      exec('DELETE FROM vps WHERE id = ?', vps.id);
      for (const map of [live, previous, history]) map.delete(vps.id);
      await syncNetwork();
      log(`${vps.name}: VPS deleted`);
      return { ok: true };
    });
  });

  app.patch('/api/vps/:id', {
    schema: { params: S.id, body: body(['vcpus', 'memoryMb'], { vcpus: { type: 'integer', minimum: 1, maximum: 256 }, memoryMb: { type: 'integer', minimum: 128 } }) },
  }, async (req) => {
    const before = getReadyVps(req.params.id);
    const { vcpus, memoryMb } = req.body;
    await validateSize({ engine: before.engine, vcpus, memoryMb, diskGb: before.disk_gb }, OS[before.os], true);
    await withVps(before.id, 'Resize', async (vps, engine) => {
      assertQuota(vps.user_id, { vcpus: vcpus - vps.vcpus, memoryMb: memoryMb - vps.memory_mb });
      const next = { ...vps, vcpus, memory_mb: memoryMb };
      update('vps', vps.id, { vcpus, memory_mb: memoryMb });
      try {
        await engine.resize(next);
      } catch (err) {
        update('vps', vps.id, { vcpus: vps.vcpus, memory_mb: vps.memory_mb });
        throw err;
      }
    });
    return present(getVps(before.id));
  });

  app.post('/api/vps/:id/password', {
    schema: { params: S.id, body: body(['password'], { password: { type: 'string', maxLength: 128 } }) },
  }, async (req) => {
    checkPassword(req.body.password);
    await withVps(req.params.id, 'Password change', async (vps, engine) => {
      if (!engine.setPassword) throw bad('Virtual machines manage their own password. Open the terminal and run passwd.');
      if (['stopped', 'exited', 'missing'].includes(live.get(vps.id)?.state)) throw conflict('Start the VPS first');
      await engine.setPassword(vps, req.body.password);
      update('vps', vps.id, { key_only: 0 });
    });
    return { ok: true };
  });

  app.post('/api/vps/:id/reinstall', {
    schema: { params: S.id, body: body(['os'], {
      os: { type: 'string' }, password: { type: 'string', maxLength: 128, default: '' },
      keyIds: { type: 'array', items: { type: 'integer' }, maxItems: 20, default: [] },
    }) },
  }, async (req, reply) => {
    const vps = getVps(req.params.id);
    if (!['ready', 'error'].includes(vps.status)) throw conflict('This VPS is busy right now');
    const image = OS[req.body.os];
    if (!image) throw bad('Unknown operating system');
    if (vps.memory_mb < (image.minMemory[vps.engine] || 128) || vps.disk_gb < image.minDisk[vps.engine]) throw bad(`This VPS is too small for ${image.label}`);
    if (image.needsV3Cpu && !(await cpuSupportsV3())) throw bad(`${image.label} needs a processor with AVX2 (x86-64-v3)`);
    const sshKeys = accessKeys(req.body, ownerId(req));
    await exclusive(lockKey(vps), 'Reinstall', async () => {
      update('vps', vps.id, { status: 'provisioning', progress: 'Removing the old system', error: null });
      try {
        await engines[vps.engine].destroy(vps);
      } catch (err) {
        update('vps', vps.id, { status: 'error', progress: null, error: `Reinstalling failed: ${err.message}` });
        throw err;
      }
      exec('DELETE FROM snapshots WHERE vps_id = ?', vps.id);
      update('vps', vps.id, { os: req.body.os, key_only: req.body.password ? 0 : 1 });
      for (const map of [live, previous, history]) map.delete(vps.id);
      log(`${vps.name}: reinstalling with ${image.label}`, 'warning');
    });
    provision(vps.id, { password: req.body.password, sshKeys });
    reply.code(202);
    return { ok: true };
  });

  const labels = { start: 'Start', stop: 'Stop', reboot: 'Reboot' };
  app.post('/api/vps/:id/:action(start|stop|reboot)', {
    schema: { params: { type: 'object', properties: { ...S.id.properties, action: { type: 'string' } } } },
  }, async (req) => {
    const { id, action } = req.params;
    await withVps(id, labels[action], (vps, engine) => engine[action](vps));
    return { ok: true };
  });

  app.post('/api/vps/:id/forwards', {
    schema: { params: S.id, body: body(['proto', 'guestPort'], {
      proto: { enum: ['tcp', 'udp'] }, hostPort: { type: 'integer', minimum: 0, maximum: 65535, default: 0 }, guestPort: S.port, note: { type: 'string', maxLength: 60 },
    }) },
  }, async (req) => {
    const vps = getReadyVps(req.params.id);
    checkPort(req, req.body.hostPort);
    if (!isAdmin(req) && get('SELECT COUNT(*) AS n FROM forwards WHERE vps_id = ?', vps.id).n >= 20) throw new HttpError(403, 'A VPS can have up to 20 forwarded ports');
    const hostPort = await addForward(vps.id, { ...req.body, range: config.customerPorts });
    await syncNetwork();
    log(`${vps.name}: port ${hostPort}/${req.body.proto} forwarded to ${req.body.guestPort}`);
    return { ok: true };
  });
  app.delete('/api/vps/:id/forwards/:forwardId', {
    schema: { params: { type: 'object', properties: { ...S.id.properties, forwardId: { type: 'integer' } } } },
  }, async (req) => {
    await removeForward(getVps(req.params.id).id, req.params.forwardId);
    return { ok: true };
  });

  app.post('/api/vps/:id/snapshots', {
    schema: { params: S.id, body: body(['name'], { name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,39}$' } }) },
  }, async (req) => withVps(req.params.id, 'Snapshot', async (vps, engine) => {
    const { name } = req.body;
    if (get('SELECT 1 FROM snapshots WHERE vps_id = ? AND name = ?', vps.id, name)) throw conflict('A snapshot with this name exists');
    await engine.snapshot(vps, name);
    insert('snapshots', { vps_id: vps.id, name, created: Date.now() });
    return { ok: true };
  }));

  const snapshotParams = { type: 'object', properties: { ...S.id.properties, snapshotId: { type: 'integer' } } };
  const getSnapshot = (vps, id) => {
    const row = get('SELECT * FROM snapshots WHERE id = ? AND vps_id = ?', id, vps.id);
    if (!row) throw notFound('Snapshot');
    return row;
  };
  app.post('/api/vps/:id/snapshots/:snapshotId/restore', { schema: { params: snapshotParams } },
    async (req) => withVps(req.params.id, 'Snapshot restore', async (vps, engine) => {
      await engine.restoreSnapshot(vps, getSnapshot(vps, req.params.snapshotId).name);
      return { ok: true };
    }));
  app.delete('/api/vps/:id/snapshots/:snapshotId', { schema: { params: snapshotParams } },
    async (req) => withVps(req.params.id, 'Snapshot removal', async (vps, engine) => {
      const snapshot = getSnapshot(vps, req.params.snapshotId);
      await engine.deleteSnapshot(vps, snapshot.name);
      exec('DELETE FROM snapshots WHERE id = ?', snapshot.id);
      return { ok: true };
    }));
}
