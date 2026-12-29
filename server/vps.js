import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { all, exec, get, insert, log, update } from './db.js';
import { config } from './config.js';
import { engines, engineStatus } from './engines/index.js';
import { OS, cpuSupportsV3 } from './images.js';
import { addForward, allocateAddress, removeForward, syncNetwork } from './network.js';
import { bad, conflict, notFound } from './lib/errors.js';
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

function present(vps) {
  return {
    ...vps,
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

async function validateNew(req) {
  const image = OS[req.os];
  if (!image) throw bad('Unknown operating system');
  const status = (await engineStatus())[req.engine];
  if (!status.ok) throw bad(status.reason);
  if (get('SELECT 1 FROM vps WHERE name = ?', req.name)) throw conflict(`A VPS named ${req.name} already exists`);
  if (req.vcpus > os.cpus().length) throw bad(`This server has ${os.cpus().length} CPU threads`);
  const totalMb = Math.floor(os.totalmem() / 2 ** 20);
  if (req.memoryMb > totalMb - 512) throw bad(`At most ${totalMb - 512} MB of memory can be assigned on this server`);
  const minMemory = image.minMemory[req.engine] || 128;
  if (req.memoryMb < minMemory) throw bad(`${image.label} needs at least ${minMemory} MB of memory with this engine`);
  const minDisk = image.minDisk[req.engine];
  if (req.diskGb < minDisk) throw bad(`${image.label} needs at least ${minDisk} GB of disk with this engine`);
  if (req.diskGb > await freeDiskGb(req.engine === 'qemu' ? config.vmDir : '/var/lib')) throw bad('There is not enough free disk space for this size');
  if (image.needsV3Cpu && !(await cpuSupportsV3())) throw bad(`${image.label} needs a processor with AVX2 (x86-64-v3)`);
  if (req.password) checkPassword(req.password);
  const sshKeys = req.keyIds.map((id) => {
    const key = get('SELECT public_key FROM ssh_keys WHERE id = ?', id);
    if (!key) throw notFound('SSH key');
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

export function registerVps(app) {
  app.get('/api/engines', async () => ({
    engines: await engineStatus(),
    os: Object.entries(OS).map(([id, o]) => ({ id, label: o.label, minDisk: o.minDisk, minMemory: o.minMemory })),
    limits: { vcpus: os.cpus().length, memoryMb: Math.floor(os.totalmem() / 2 ** 20) - 512 },
  }));

  app.get('/api/vps', async () => all('SELECT * FROM vps ORDER BY id DESC').map(present));

  app.get('/api/vps/:id', { schema: { params: S.id } }, async (req) => {
    const vps = getVps(req.params.id);
    return {
      ...present(vps),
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
      ports: { type: 'array', maxItems: 20, default: [], items: body(['guestPort', 'hostPort'], { guestPort: S.port, hostPort: S.port }) },
    }) },
  }, async (req, reply) => {
    const id = await exclusive('vps-create', 'Creating a VPS', async () => {
      const sshKeys = await validateNew(req.body);
      const { name, engine, os: osId, vcpus, memoryMb, diskGb, password, ports } = req.body;
      const vpsId = insert('vps', {
        name, engine, os: osId, vcpus, memory_mb: memoryMb, disk_gb: diskGb, ...allocateAddress(engine),
        key_only: password ? 0 : 1, progress: 'Starting', created: Date.now(),
      });
      try {
        await addForward(vpsId, { proto: 'tcp', guestPort: 22, note: 'SSH' });
        for (const p of ports) await addForward(vpsId, { proto: 'tcp', guestPort: p.guestPort, hostPort: p.hostPort });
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

  const labels = { start: 'Start', stop: 'Stop', reboot: 'Reboot' };
  app.post('/api/vps/:id/:action(start|stop|reboot)', {
    schema: { params: { type: 'object', properties: { ...S.id.properties, action: { type: 'string' } } } },
  }, async (req) => {
    const { id, action } = req.params;
    await withVps(id, labels[action], (vps, engine) => engine[action](vps));
    return { ok: true };
  });

  app.post('/api/vps/:id/forwards', {
    schema: { params: S.id, body: body(['proto', 'hostPort', 'guestPort'], {
      proto: { enum: ['tcp', 'udp'] }, hostPort: S.port, guestPort: S.port, note: { type: 'string', maxLength: 60 },
    }) },
  }, async (req) => {
    const vps = getReadyVps(req.params.id);
    await addForward(vps.id, req.body);
    await syncNetwork();
    log(`${vps.name}: port ${req.body.hostPort}/${req.body.proto} forwarded to ${req.body.guestPort}`);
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
