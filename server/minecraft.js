import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { mine, ownerId } from './access.js';
import { all, exec, get, insert, log, update } from './db.js';
import { config } from './config.js';
import { assertQuota } from './quota.js';
import { ensureHome, folderSize, pullImage, removeHome, removeService, serviceStats, startService } from './services.js';
import { fileOp, spaceOf } from './space.js';
import { run, tryRun } from './lib/exec.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { currentOperation, exclusive, freePort, sleep } from './lib/util.js';
import { S, body } from './lib/validate.js';
import { rates } from './vps.js';

const container = (s) => `hdmc-${s.id}`;
const user = (s) => `hdmc${s.id}`;
const home = (s) => path.join(config.minecraftDir, String(s.id));
const dataDir = (s) => path.join(home(s), 'data');
const lockKey = (id) => `minecraft-${id}`;

export function getServer(id) {
  const server = get('SELECT * FROM minecraft WHERE id = ?', id);
  if (!server) throw notFound('Minecraft server');
  return server;
}

/* ---------- Official downloads ---------- */

const fetchJson = async (url) => {
  const res = await fetch(url, { headers: { 'User-Agent': `HostDeck/${config.version}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered with status ${res.status}`);
  return res.json();
};
let versionCache = { at: 0, value: null };
/** Released versions, newest first, for both kinds of server. */
export async function versions() {
  if (versionCache.value && Date.now() - versionCache.at < 3600_000) return versionCache.value;
  const [mojang, paper] = await Promise.all([
    fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'),
    fetchJson('https://fill.papermc.io/v3/projects/paper'),
  ]).catch((err) => { throw Object.assign(new Error(`The list of Minecraft versions could not be loaded: ${err.message}`), { statusCode: 502, expose: true }); });
  const releases = mojang.versions.filter((v) => v.type === 'release');
  // Servers can be downloaded from version 1.2.5 on; much older ones lack modern login support, so start at 1.8.
  const vanilla = releases.slice(0, releases.findIndex((v) => v.id === '1.8') + 1);
  const known = new Map(vanilla.map((v) => [v.id, v.url]));
  const value = {
    vanilla: vanilla.map((v) => v.id),
    paper: Object.values(paper.versions).flat().filter((v) => known.has(v)),
    urls: known,
  };
  versionCache = { at: Date.now(), value };
  return value;
}

async function resolveJar(type, version) {
  const { urls } = await versions();
  if (!urls.has(version)) throw bad('Unknown Minecraft version');
  const meta = await fetchJson(urls.get(version));
  const java = meta.javaVersion?.majorVersion || 8;
  if (type === 'vanilla') return { java, url: meta.downloads.server.url, algorithm: 'sha1', sum: meta.downloads.server.sha1 };
  const builds = await fetchJson(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(version)}/builds`);
  const build = builds.find((b) => b.channel === 'STABLE') || builds[0];
  const file = build?.downloads['server:default'];
  if (!file) throw bad(`Paper has no download for ${version}`);
  return { java, url: file.url, algorithm: 'sha256', sum: file.checksums.sha256 };
}
/** Java images exist for these versions; 1.17 asks for 16 and runs on 17. */
export const javaTag = (major) => [8, 11, 17, 21, 25].find((v) => v >= major) || major;

/** The jar lives outside the server's own folder, mounted read-only, so it is always the verified file. */
async function downloadJar(server, { url, algorithm, sum }) {
  const file = path.join(home(server), 'server.jar');
  const part = `${file}.part`;
  const hash = createHash(algorithm);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': `HostDeck/${config.version}` }, signal: AbortSignal.timeout(600_000) });
    if (!res.ok) throw new Error(`The Minecraft download answered with status ${res.status}`);
    const source = Readable.fromWeb(res.body);
    source.on('data', (d) => hash.update(d));
    await pipeline(source, createWriteStream(part, { mode: 0o644 }));
    if (hash.digest('hex') !== sum) throw new Error('The Minecraft download is damaged');
    await rename(part, file);
  } finally {
    await rm(part, { force: true });
  }
}

/* ---------- Settings (server.properties) ---------- */

const PROPERTIES = {
  motd: { type: 'string', maxLength: 120 },
  'max-players': { type: 'integer', minimum: 1, maximum: 1000 },
  gamemode: { enum: ['survival', 'creative', 'adventure', 'spectator'] },
  difficulty: { enum: ['peaceful', 'easy', 'normal', 'hard'] },
  hardcore: { type: 'boolean' }, pvp: { type: 'boolean' }, 'online-mode': { type: 'boolean' }, 'white-list': { type: 'boolean' },
  'allow-flight': { type: 'boolean' }, 'allow-nether': { type: 'boolean' }, 'enable-command-block': { type: 'boolean' }, 'spawn-monsters': { type: 'boolean' },
  'view-distance': { type: 'integer', minimum: 3, maximum: 32 }, 'simulation-distance': { type: 'integer', minimum: 3, maximum: 32 },
  'spawn-protection': { type: 'integer', minimum: 0, maximum: 1000 },
  'level-seed': { type: 'string', maxLength: 60 },
};
// Java reads this file as Latin-1 with escapes, so everything outside ASCII is written as \uXXXX.
const escapeValue = (value) => String(value).replace(/\\/g, '\\\\').replace(/[\r\n]/g, ' ').replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const unescapeValue = (value) => value.replace(/\\(?:u([0-9a-fA-F]{4})|(.))/g, (_, hex, char) => (hex ? String.fromCharCode(parseInt(hex, 16)) : char));
export function parseProperties(text) {
  return Object.fromEntries(text.split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), unescapeValue(l.slice(l.indexOf('=') + 1))]));
}
export function editProperties(text, changes) {
  const left = new Map(Object.entries(changes));
  const lines = text.split(/\r?\n/).filter(Boolean).map((line) => {
    const key = line.slice(0, line.indexOf('=')).trim();
    if (line.startsWith('#') || !left.has(key)) return line;
    const value = left.get(key);
    left.delete(key);
    return `${key}=${escapeValue(value)}`;
  });
  return `${[...lines, ...[...left].map(([k, v]) => `${k}=${escapeValue(v)}`)].join('\n')}\n`;
}
const readText = async (server, file) => (await fileOp(await spaceOf('minecraft', server.id), 'read', { path: file }).catch((err) => { if (err.statusCode === 404) return { content: '' }; throw err; })).content;
async function writeProperties(server, changes) {
  const text = editProperties(await readText(server, '/server.properties'), changes);
  await fileOp(await spaceOf('minecraft', server.id), 'write', { path: '/server.properties' }, text);
}
const readList = async (server, file) => {
  try { return JSON.parse(await readText(server, file) || '[]'); } catch { return []; }
};

/* ---------- Running ---------- */

/** Java needs memory besides its heap, so the heap gets three quarters of the server's size. */
export const heapSize = (memoryMb) => Math.max(512, Math.floor(memoryMb * (memoryMb < 2048 ? 0.65 : 0.75)));

async function launch(server) {
  const ids = await ensureHome(user(server), dataDir(server));
  const image = `eclipse-temurin:${server.java}-jre`;
  await pullImage(image);
  await writeProperties(server, { 'server-port': 25565, 'server-ip': '', 'enable-rcon': false, 'enable-query': false });
  const heap = heapSize(server.memory_mb);
  await startService({
    name: container(server), image, ids, memoryMb: server.memory_mb, cpus: server.vcpus, workdir: '/data', stdin: true, stopSeconds: 60,
    publish: [`0.0.0.0:${server.port}:25565/tcp`, `0.0.0.0:${server.port}:25565/udp`],
    mounts: [`type=bind,src=${dataDir(server)},dst=/data`, `type=bind,src=${path.join(home(server), 'server.jar')},dst=/server.jar,readonly`],
    env: { HOME: '/data', ...(process.env.HOSTDECK_JAVA_OPTS && { JAVA_TOOL_OPTIONS: process.env.HOSTDECK_JAVA_OPTS }) },
    command: ['java', `-Xms${Math.min(1024, heap)}M`, `-Xmx${heap}M`, '-XX:+UseG1GC', '-XX:MaxGCPauseMillis=100', '-Dlog4j2.formatMsgNoLookups=true', '-jar', '/server.jar', 'nogui'],
  });
}
const stop = async (server) => { await tryRun('docker', ['stop', '-t', '60', container(server)], { timeout: 90_000 }); };

/** Types one line into the server's console. */
export function command(server, line) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['attach', '--sig-proxy=false', '--detach-keys=ctrl-^', container(server)], { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-500); });
    child.on('error', reject);
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 700);
    child.on('exit', (code) => { clearTimeout(timer); if (code) reject(conflict('The Minecraft server is not running')); else resolve(); });
    child.stdin.on('error', () => {});
    child.stdin.write(`${line}\n`);
  });
}

/** Streams the console to the browser. Commands arrive over the normal API. */
export function followLogs(ws, id) {
  let child = null;
  let closed = false;
  let restartTimer;
  const follow = (lines) => {
    if (closed) return;
    child = spawn('docker', ['logs', '-f', '--tail', String(lines), container({ id })], { stdio: ['ignore', 'pipe', 'pipe'] });
    const send = (data) => { if (ws.readyState === ws.OPEN && ws.bufferedAmount < 8 << 20) ws.send(data.toString('utf8')); };
    child.stdout.on('data', send);
    child.stderr.on('data', send);
    child.on('error', () => {});
    // The stream ends when the server stops; keep looking so a restart shows up by itself.
    child.on('close', () => { restartTimer = setTimeout(async () => {
      while (!closed && (await serviceStats(container({ id })).catch(() => ({}))).state !== 'running') await sleep(2000);
      follow(50);
    }, 1000); });
  };
  follow(300);
  ws.on('close', () => {
    closed = true;
    clearTimeout(restartTimer);
    child?.kill();
  });
}

/* ---------- Live status ---------- */

const varint = (n) => { const out = []; do { out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0)); n >>>= 7; } while (n); return Buffer.from(out); };
const readVarint = (buffer, at) => {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= buffer.length) return null;
    value |= (buffer[at + i] & 0x7f) << (7 * i);
    if (!(buffer[at + i] & 0x80)) return [value, at + i + 1];
  }
  throw new Error('bad packet');
};
/** Asks a server for its player count the same way the Minecraft client's server list does. */
export function ping(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host, timeout: 3000 });
    let data = Buffer.alloc(0);
    const finish = (value) => { socket.destroy(); resolve(value); };
    socket.on('error', () => finish(null)).on('timeout', () => finish(null)).on('close', () => finish(null));
    socket.on('connect', () => {
      const address = Buffer.from('localhost');
      const handshake = Buffer.concat([varint(0), varint(47), varint(address.length), address, Buffer.from([port >> 8, port & 255]), varint(1)]);
      socket.write(Buffer.concat([varint(handshake.length), handshake, Buffer.from([1, 0])]));
    });
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (data.length > 1 << 20) return finish(null);
      try {
        const length = readVarint(data, 0);
        if (!length || data.length < length[1] + length[0]) return;
        const id = readVarint(data, length[1]);
        const size = readVarint(data, id[1]);
        const { players, version } = JSON.parse(data.subarray(size[1], size[1] + size[0]).toString('utf8'));
        finish({ online: Number(players?.online) || 0, max: Number(players?.max) || 0, version: String(version?.name || ''),
          sample: (players?.sample || []).map((p) => String(p.name)).slice(0, 50) });
      } catch { finish(null); }
    });
  });
}

const live = new Map();
const previous = new Map();
const history = new Map();
const sizes = new Map();
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    await Promise.all(all("SELECT * FROM minecraft WHERE status = 'ready'").map(async (server) => {
      const raw = await serviceStats(container(server)).catch(() => ({ state: 'unknown' }));
      if (raw.state !== 'running') {
        live.set(server.id, { state: raw.state === 'missing' ? 'stopped' : raw.state });
        previous.delete(server.id);
        return;
      }
      const sample = { at: Date.now(), ...raw };
      const answer = await ping(server.port);
      const point = { ...rates(sample, previous.get(server.id), server.vcpus), at: sample.at, memory: raw.memory, startedAt: raw.startedAt };
      previous.set(server.id, sample);
      live.set(server.id, { ...point, state: answer ? 'running' : 'starting', players: answer });
      history.set(server.id, [...(history.get(server.id) || []), { at: point.at, cpu: point.cpu, memory: point.memory, rx: point.rxRate, tx: point.txRate }].slice(-180));
    }));
  } finally {
    polling = false;
  }
}
/** Folders have no hard disk limit, so a server that outgrows its size is stopped with a clear reason. */
async function checkSizes() {
  for (const server of all("SELECT * FROM minecraft WHERE status = 'ready'")) {
    const size = await folderSize(dataDir(server));
    sizes.set(server.id, size);
    const full = size > server.disk_gb * 2 ** 30;
    if (full && live.get(server.id)?.state !== 'stopped') {
      await stop(server);
      log(`${server.name}: stopped, because it uses more than its ${server.disk_gb} GB`, 'warning');
    }
    update('minecraft', server.id, { error: full ? `This server uses more than its ${server.disk_gb} GB. Delete some files, then start it again.` : null });
  }
}
export function startMinecraft() {
  exec("UPDATE minecraft SET status = 'error', progress = NULL, error = 'The panel restarted while this server was being set up. Delete it and try again.' WHERE status = 'provisioning'");
  poll();
  checkSizes().catch(() => {});
  setInterval(poll, 5000).unref();
  setInterval(() => checkSizes().catch((err) => log(`Minecraft storage: ${err.message}`, 'error')), 300_000).unref();
}

/* ---------- Backups ---------- */

export async function backupServer(id, file) {
  const server = getServer(id);
  return exclusive(lockKey(id), 'Backup', async () => {
    const running = live.get(id)?.state === 'running';
    // Tell the game to write everything to disk and hold still while the files are copied.
    if (running) {
      await command(server, 'save-off');
      await command(server, 'save-all flush');
      await sleep(5000);
    }
    try {
      await run('tar', ['-czf', file, '--numeric-owner', '--warning=no-file-changed', '-C', home(server), 'data'], { timeout: 3600_000 })
        .catch((err) => { if (err.code !== 1) throw err; }); // 1: a log file grew while it was read
    } finally {
      if (running) await command(server, 'save-on').catch(() => {});
    }
  });
}
export async function restoreServer(id, file) {
  const server = getServer(id);
  return exclusive(lockKey(id), 'Backup restore', async () => {
    const wasRunning = ['running', 'starting'].includes(live.get(id)?.state);
    const tmp = path.join(home(server), 'restore');
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { mode: 0o700 });
    try {
      await run('tar', ['-xzpf', file, '--numeric-owner', '-C', tmp], { timeout: 3600_000 });
      await stop(server);
      await removeService(container(server));
      await rename(dataDir(server), path.join(tmp, 'previous')).catch((err) => { if (err.code !== 'ENOENT') throw err; });
      await rename(path.join(tmp, 'data'), dataDir(server));
    } finally {
      await run('rm', ['-rf', tmp], { timeout: 600_000 });
    }
    if (wasRunning) await launch(server);
  });
}

/* ---------- API ---------- */

const present = (server) => ({
  ...server,
  owner: server.user_id ? get('SELECT username FROM users WHERE id = ?', server.user_id)?.username : null,
  publicIp: config.publicIp,
  operation: currentOperation(lockKey(server.id)),
  live: { state: server.status === 'ready' ? 'unknown' : server.status, ...(server.status === 'ready' && live.get(server.id)), disk: sizes.get(server.id) || 0 },
});
const fields = { vcpus: { type: 'integer', minimum: 1, maximum: 64 }, memoryMb: { type: 'integer', minimum: 1024, maximum: 262144 } };
function checkSize({ vcpus, memoryMb }) {
  if (vcpus > os.cpus().length) throw bad(`This server has ${os.cpus().length} CPU threads`);
  const most = Math.floor(os.totalmem() / 2 ** 20) - 512;
  if (memoryMb > most) throw bad(`At most ${most} MB of memory can be assigned on this server`);
}

async function provision(id, properties) {
  const server = getServer(id);
  const progress = (text) => update('minecraft', id, { progress: text });
  try {
    progress('Downloading Minecraft');
    await ensureHome(user(server), dataDir(server));
    await downloadJar(server, await resolveJar(server.type, server.version));
    progress('Preparing Java');
    await pullImage(`eclipse-temurin:${server.java}-jre`);
    const space = await spaceOf('minecraft', id);
    await fileOp(space, 'write', { path: '/eula.txt' }, 'eula=true\n');
    await writeProperties(server, properties);
    progress('Starting the server');
    await launch(server);
    update('minecraft', id, { status: 'ready', progress: null });
    log(`${server.name}: Minecraft server created (${server.type} ${server.version})`);
    poll();
  } catch (err) {
    log(`${server.name}: creating the Minecraft server failed: ${err.message}`, 'error');
    await removeService(container(server));
    update('minecraft', id, { status: 'error', progress: null, error: err.message });
  }
}
const ready = (id) => {
  const server = getServer(id);
  if (server.status !== 'ready') throw conflict('This Minecraft server is not ready');
  return server;
};
const locked = (id, label, fn) => exclusive(lockKey(id), label, async () => {
  try {
    return await fn(ready(id));
  } finally {
    live.delete(id);
    poll();
  }
});

export function registerMinecraft(app) {
  app.get('/api/minecraft/versions', async () => {
    const { vanilla, paper } = await versions();
    return { vanilla, paper, limits: { vcpus: os.cpus().length, memoryMb: Math.floor(os.totalmem() / 2 ** 20) - 512 } };
  });
  app.get('/api/minecraft', async (req) => mine(req, all('SELECT * FROM minecraft ORDER BY id DESC')).map(present));
  app.get('/api/minecraft/:id', { schema: { params: S.id } }, async (req) => {
    const server = getServer(req.params.id);
    if (server.status !== 'ready') return { ...present(server), history: [], properties: {}, players: {} };
    const [properties, ops, whitelist, banned] = await Promise.all([
      readText(server, '/server.properties').then(parseProperties, () => ({})),
      ...['/ops.json', '/whitelist.json', '/banned-players.json'].map((f) => readList(server, f).then((list) => (Array.isArray(list) ? list.map((p) => String(p?.name || '')) : []), () => [])),
    ]);
    return { ...present(server), history: history.get(server.id) || [], properties, players: { ops, whitelist, banned } };
  });

  app.post('/api/minecraft', {
    schema: { body: body(['name', 'type', 'version', 'vcpus', 'memoryMb', 'diskGb', 'eula'], {
      name: S.vpsName, type: { enum: ['paper', 'vanilla'] }, version: { type: 'string', maxLength: 20 }, ...fields,
      diskGb: { type: 'integer', minimum: 2, maximum: 2000 }, eula: { const: true }, port: { type: 'integer', minimum: 0, maximum: 65535, default: 0 },
      properties: { ...body([], PROPERTIES), default: {} },
    }) },
  }, async (req, reply) => {
    const { name, type, version, vcpus, memoryMb, diskGb, properties } = req.body;
    const owner = ownerId(req);
    checkSize(req.body);
    const list = await versions();
    if (!list[type].includes(version)) throw bad('This version is not available');
    const { java } = await resolveJar(type, version);
    const id = await exclusive('minecraft-create', 'Creating a Minecraft server', async () => {
      const [low, high] = config.minecraftPorts;
      const taken = new Set([...all('SELECT port FROM minecraft').map((r) => r.port), ...all('SELECT host_port FROM forwards').map((r) => r.host_port)]);
      if (req.body.port && (req.body.port < low || req.body.port > high || taken.has(req.body.port))) throw bad(`Choose a free port between ${low} and ${high}, or leave it empty`);
      const port = req.body.port || await freePort(config.minecraftPorts, taken);
      if (get('SELECT 1 FROM minecraft WHERE name = ?', name)) throw conflict(`A Minecraft server named ${name} already exists`);
      assertQuota(owner, { minecraft: 1, vcpus, memoryMb, diskGb });
      return insert('minecraft', { user_id: owner, name, type, version, java: javaTag(java), vcpus, memory_mb: memoryMb, disk_gb: diskGb, port, progress: 'Starting', created: Date.now() });
    });
    provision(id, { motd: name, 'max-players': 20, ...properties });
    reply.code(202);
    return present(getServer(id));
  });

  app.post('/api/minecraft/:id/:action(start|stop|restart)', {
    schema: { params: { type: 'object', properties: { ...S.id.properties, action: { type: 'string' } } } },
  }, async (req) => {
    const { id, action } = req.params;
    await locked(id, { start: 'Start', stop: 'Stop', restart: 'Restart' }[action], async (server) => {
      if (action !== 'stop' && await folderSize(dataDir(server)) > server.disk_gb * 2 ** 30) throw conflict('This server is over its storage limit. Delete some files first.');
      if (action !== 'start') await stop(server);
      if (action !== 'stop') await launch(server);
      update('minecraft', id, { error: null });
      log(`${server.name}: ${action}`);
    });
    return { ok: true };
  });

  app.post('/api/minecraft/:id/command', {
    schema: { params: S.id, body: body(['command'], { command: { type: 'string', minLength: 1, maxLength: 500, pattern: '^[^\\x00-\\x1f\\x7f]+$' } }) },
  }, async (req) => {
    await command(ready(req.params.id), req.body.command.replace(/^\//, ''));
    return { ok: true };
  });

  app.put('/api/minecraft/:id/properties', { schema: { params: S.id, body: body([], PROPERTIES) } }, async (req) => {
    await writeProperties(ready(req.params.id), req.body);
    return { ok: true };
  });

  // Changes the size or the Minecraft version. Both need a restart, so it happens right away.
  app.patch('/api/minecraft/:id', {
    schema: { params: S.id, body: body([], { ...fields, version: { type: 'string', maxLength: 20 } }) },
  }, async (req) => {
    const { id } = req.params;
    await locked(id, 'Update', async (server) => {
      const next = { vcpus: req.body.vcpus ?? server.vcpus, memoryMb: req.body.memoryMb ?? server.memory_mb };
      checkSize(next);
      const version = req.body.version ?? server.version;
      const jar = version === server.version ? null : await resolveJar(server.type, version);
      if (jar && !(await versions())[server.type].includes(version)) throw bad('This version is not available');
      const running = (await serviceStats(container(server))).state === 'running';
      if (running) await stop(server);
      if (jar) await downloadJar(server, jar);
      assertQuota(server.user_id, { vcpus: next.vcpus - server.vcpus, memoryMb: next.memoryMb - server.memory_mb });
      update('minecraft', id, { vcpus: next.vcpus, memory_mb: next.memoryMb, version, ...(jar && { java: javaTag(jar.java) }) });
      await removeService(container(server));
      if (running) await launch(getServer(id));
      log(`${server.name}: settings changed`);
    });
    return present(getServer(id));
  });

  app.delete('/api/minecraft/:id', { schema: { params: S.id } }, async (req) => {
    const server = getServer(req.params.id);
    if (server.status === 'provisioning') throw conflict('Wait until the server is set up');
    return exclusive(lockKey(server.id), 'Deleting', async () => {
      await stop(server);
      await removeService(container(server));
      await removeHome(user(server), home(server));
      exec('DELETE FROM minecraft WHERE id = ?', server.id);
      for (const map of [live, previous, history, sizes]) map.delete(server.id);
      log(`${server.name}: Minecraft server deleted`);
      return { ok: true };
    });
  });
}
