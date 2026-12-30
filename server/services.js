import { chmod, chown, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { api } from './engines/docker.js';
import { run, tryRun } from './lib/exec.js';

/*
 * Containers for customer websites and Minecraft servers. Each one runs as its own Linux user without
 * any privileges, sees only its own folder, and cannot reach other private networks.
 */
const docker = (args, opts) => run('docker', args, opts);

/** Creates the Linux user and its folder. The parent folder belongs to root, so the user cannot swap it for a link. */
export async function ensureHome(user, dir) {
  if (!(await tryRun('id', ['-u', user]))) {
    await run('useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', dir, '--shell', '/usr/sbin/nologin', user]);
  }
  const ids = await userIds(user);
  const parent = path.dirname(dir);
  await mkdir(parent, { recursive: true });
  await chown(parent, 0, 0);
  await chmod(parent, 0o711);
  const isNew = await mkdir(dir).then(() => true, (err) => { if (err.code === 'EEXIST') return false; throw err; });
  if (isNew) {
    await chown(dir, ids.uid, ids.gid);
    await chmod(dir, 0o750);
  }
  return { ...ids, isNew };
}
export async function userIds(user) {
  const [uid, gid] = await Promise.all([run('id', ['-u', user]), run('id', ['-g', user])]);
  return { uid: Number(uid), gid: Number(gid) };
}
/** Ends everything that still runs as this user before its files and account go away. */
export async function removeHome(user, dir) {
  await tryRun('pkill', ['-KILL', '-u', user]);
  await run('rm', ['-rf', '--one-file-system', dir], { timeout: 600_000 });
  await tryRun('userdel', [user]);
}

async function ensureNetwork() {
  if (await tryRun('docker', ['network', 'inspect', config.serviceNetwork])) return;
  await docker(['network', 'create', '--driver', 'bridge', '-o', `com.docker.network.bridge.name=${config.serviceBridge}`,
    '-o', 'com.docker.network.bridge.enable_icc=false', config.serviceNetwork]);
}

export async function pullImage(image) {
  if (!(await tryRun('docker', ['image', 'inspect', image]))) await docker(['pull', '-q', image], { timeout: 1800_000 });
}

export async function startService({ name, image, ids, memoryMb, cpus, publish = [], mounts = [], env = {}, command = [], workdir, stdin, stopSeconds = 10 }) {
  await ensureNetwork();
  await tryRun('docker', ['rm', '-f', name]);
  const args = ['run', '-d', '--init', '--name', name, '--network', config.serviceNetwork, '--restart', 'unless-stopped',
    '--user', `${ids.uid}:${ids.gid}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512',
    '--cpus', String(cpus), '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`, '--stop-timeout', String(stopSeconds),
    '--tmpfs', '/tmp:mode=1777,size=256m', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2'];
  if (stdin) args.push('-i');
  if (workdir) args.push('-w', workdir);
  for (const p of publish) args.push('-p', p);
  for (const m of mounts) args.push('--mount', m);
  for (const [key, value] of Object.entries(env)) args.push('-e', `${key}=${value}`);
  await docker([...args, image, ...command], { timeout: 180_000 });
}
export const removeService = (name) => tryRun('docker', ['rm', '-f', name], { timeout: 120_000 });
export const serviceLogs = async (name, lines = 200) =>
  (await tryRun('sh', ['-c', 'docker logs --tail "$2" "$1" 2>&1', 'sh', name, String(lines)])) || '';

/** State and raw usage counters of one container. */
export async function serviceStats(name) {
  const info = await api(`/containers/${name}/json`).catch(() => null);
  if (!info) return { state: 'missing' };
  if (info.State.Restarting) return { state: 'restarting' };
  if (!info.State.Running) return { state: 'stopped', exitCode: info.State.ExitCode };
  const s = await api(`/containers/${name}/stats?stream=false&one-shot=true`);
  const nets = Object.values(s.networks || {});
  return {
    state: 'running', startedAt: Date.parse(info.State.StartedAt),
    cpuNs: s.cpu_stats.cpu_usage.total_usage,
    memory: Math.max(0, (s.memory_stats.usage || 0) - (s.memory_stats.stats?.inactive_file ?? 0)),
    rx: nets.reduce((a, n) => a + n.rx_bytes, 0), tx: nets.reduce((a, n) => a + n.tx_bytes, 0),
  };
}

export async function folderSize(dir) {
  const out = await tryRun('du', ['-sb', '--one-file-system', dir], { timeout: 120_000 });
  return Number(out?.split('\t')[0]) || 0;
}
