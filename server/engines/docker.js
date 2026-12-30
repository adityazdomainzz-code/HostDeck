import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { config } from '../config.js';
import { run, tryRun } from '../lib/exec.js';
import { OS } from '../images.js';

const docker = (args, opts) => run('docker', args, opts);
export const instance = (vps) => `hd-${vps.name}`;
const snapshotTag = (vps, name) => `hostdeck/snapshot-${vps.id}:${name}`;

const BASES = {
  'ubuntu-24.04': 'ubuntu:24.04',
  'debian-12': 'debian:12',
  alpine: 'alpine:3.23',
  'centos-stream-10': 'quay.io/centos/centos:stream10',
};

export function api(url) {
  return new Promise((resolve, reject) => {
    http.get({ socketPath: '/var/run/docker.sock', path: url, timeout: 8000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) reject(new Error(`Docker answered ${res.statusCode}`));
        else resolve(JSON.parse(body));
      });
    }).on('error', reject).on('timeout', function onTimeout() { this.destroy(new Error('Docker did not answer')); });
  });
}

export async function available() {
  const version = await tryRun('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 30_000 });
  return version ? { ok: true, version: version.trim() } : { ok: false, reason: 'Docker is not running' };
}

async function ensureNetwork() {
  if (await tryRun('docker', ['network', 'inspect', config.dockerNetwork])) return;
  const major = parseInt(await docker(['version', '--format', '{{.Server.Version}}']), 10);
  const args = [
    'network', 'create', '--driver', 'bridge', '--subnet', `${config.dockerSubnet}.0/24`,
    '--gateway', `${config.dockerSubnet}.1`, '-o', `com.docker.network.bridge.name=${config.dockerBridge}`,
  ];
  // Newer Docker drops traffic to ports it did not publish itself; HostDeck forwards ports with its own rules.
  if (major >= 27) args.push('-o', 'com.docker.network.bridge.gateway_mode_ipv4=nat-unprotected');
  await docker([...args, config.dockerNetwork]);
}

async function ensureImage(vps, progress) {
  const tag = `hostdeck/vps-${vps.os}:1`;
  if (await tryRun('docker', ['image', 'inspect', tag])) return tag;
  progress(`Building the ${OS[vps.os].label} image (first time only)`);
  const dir = path.join(config.appDir, 'images');
  await docker(['build', '--pull', '-t', tag, '--build-arg', `BASE=${BASES[vps.os]}`,
    '-f', path.join(dir, `Dockerfile.${OS[vps.os].family}`), dir], { timeout: 900_000 });
  return tag;
}

/** Docker can only cap disk space on some storage drivers, so report whether the limit really applies. */
async function runContainer(vps, image) {
  const args = [
    'run', '-d', '--init', '--name', instance(vps), '--hostname', vps.name,
    '--network', config.dockerNetwork, '--ip', vps.ip, '--restart', 'unless-stopped',
    '--cpus', String(vps.vcpus), '--memory', `${vps.memory_mb}m`, '--memory-swap', `${vps.memory_mb}m`,
    '--pids-limit', '2048', '--label', `hostdeck.vps=${vps.id}`,
  ];
  try {
    await docker([...args, '--storage-opt', `size=${vps.disk_gb}G`, image], { timeout: 180_000 });
  } catch (err) {
    if (!/storage-opt|quota|storage driver/i.test(err.message)) throw err;
    await tryRun('docker', ['rm', '-f', instance(vps)]);
    await docker([...args, image], { timeout: 180_000 });
  }
  const df = await tryRun('docker', ['exec', instance(vps), 'df', '-Pk', '/']);
  const totalKb = Number(df?.trim().split('\n').at(-1).split(/\s+/)[1]);
  return { disk_enforced: totalKb && totalKb <= vps.disk_gb * 1.05 * 1024 * 1024 ? 1 : 0 };
}

export async function create(vps, { password, sshKeys }, progress) {
  const image = await ensureImage(vps, progress);
  await ensureNetwork();
  progress('Starting the container');
  const result = await runContainer(vps, image);
  const name = instance(vps);
  progress('Setting up SSH access');
  if (password) await docker(['exec', '-i', name, 'chpasswd'], { input: `root:${password}\n` });
  await docker(['exec', '-i', name, 'sh', '-s', password ? 'yes' : 'prohibit-password'],
    { input: await readFile(path.join(config.appDir, 'images/configure-ssh.sh')) });
  if (sshKeys.length) {
    await docker(['exec', '-i', name, 'sh', '-c', 'umask 077; cat > /root/.ssh/authorized_keys'],
      { input: `${sshKeys.join('\n')}\n` });
  }
  return result;
}

export const start = (vps) => docker(['start', instance(vps)]);
export const stop = (vps) => docker(['stop', '-t', '15', instance(vps)]);
export const reboot = (vps) => docker(['restart', '-t', '15', instance(vps)]);

export const resize = (vps) => docker(['update', '--cpus', String(vps.vcpus), '--memory', `${vps.memory_mb}m`, '--memory-swap', `${vps.memory_mb}m`, instance(vps)]);
export async function setPassword(vps, password) {
  await docker(['exec', '-i', instance(vps), 'chpasswd'], { input: `root:${password}\n` });
  await docker(['exec', '-i', instance(vps), 'sh', '-s', 'yes'], { input: await readFile(path.join(config.appDir, 'images/configure-ssh.sh')) });
}

export async function destroy(vps) {
  await tryRun('docker', ['rm', '-f', '-v', instance(vps)]);
  if (await tryRun('docker', ['container', 'inspect', instance(vps)])) throw new Error('Docker could not remove the container');
  for (const repository of [`hostdeck/snapshot-${vps.id}`, `hostdeck/backup-${vps.id}`]) {
    const tags = await tryRun('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}', repository]);
    for (const tag of (tags || '').split('\n').filter(Boolean)) await tryRun('docker', ['rmi', '-f', tag]);
  }
}

/** Swap the container for one built from `image`; the old one is kept until the new one runs. */
async function replaceWith(vps, image) {
  const name = instance(vps);
  const old = `${name}-old`;
  await tryRun('docker', ['stop', '-t', '10', name]);
  await docker(['rename', name, old]);
  await docker(['network', 'disconnect', config.dockerNetwork, old]);
  try {
    await runContainer(vps, image);
  } catch (err) {
    await tryRun('docker', ['rm', '-f', name]);
    await docker(['rename', old, name]);
    await docker(['network', 'connect', '--ip', vps.ip, config.dockerNetwork, name]);
    await docker(['start', name]);
    throw err;
  }
  await docker(['rm', '-f', '-v', old]);
}

export const snapshot = (vps, name) => docker(['commit', instance(vps), snapshotTag(vps, name)], { timeout: 900_000 });
export const restoreSnapshot = (vps, name) => replaceWith(vps, snapshotTag(vps, name));
export const deleteSnapshot = (vps, name) => docker(['rmi', '-f', snapshotTag(vps, name)]);

export const backupExtension = 'docker.tar.gz';
export async function backup(vps, file) {
  const tag = `hostdeck/backup-${vps.id}:latest`;
  await docker(['commit', instance(vps), tag], { timeout: 900_000 });
  try {
    await run('bash', ['-o', 'pipefail', '-c', 'docker save "$1" | gzip > "$2"', 'bash', tag, file], { timeout: 3600_000 });
  } finally {
    await tryRun('docker', ['rmi', '-f', tag]);
  }
}
export async function restoreBackup(vps, file) {
  await docker(['load', '-i', file], { timeout: 3600_000 });
  await replaceWith(vps, `hostdeck/backup-${vps.id}:latest`);
}

export const consoleCommand = (vps) => ({
  file: 'docker',
  args: ['exec', '-it', '-e', 'TERM=xterm-256color', instance(vps), 'sh', '-c', 'cd; command -v bash >/dev/null && exec bash -l || exec sh -l'],
});

const diskCache = new Map();
async function diskUsage(name) {
  const cached = diskCache.get(name);
  if (cached && Date.now() - cached.at < 60_000) return cached.bytes;
  const bytes = (await api(`/containers/${name}/json?size=1`)).SizeRw ?? 0;
  diskCache.set(name, { at: Date.now(), bytes });
  return bytes;
}

/** State and raw counters for the given VPSes, keyed by id. */
export async function stats(list) {
  const filters = encodeURIComponent(JSON.stringify({ label: ['hostdeck.vps'] }));
  const containers = await api(`/containers/json?all=1&filters=${filters}`);
  const states = new Map(containers.map((c) => [c.Names[0].slice(1), c.State]));
  const entries = await Promise.all(list.map(async (vps) => {
    const name = instance(vps);
    const state = states.get(name);
    if (state !== 'running') return [vps.id, { state: state ? 'stopped' : 'missing' }];
    const [s, disk] = await Promise.all([api(`/containers/${name}/stats?stream=false&one-shot=true`), diskUsage(name)]);
    const nets = Object.values(s.networks || {});
    return [vps.id, {
      state: 'running',
      cpuNs: s.cpu_stats.cpu_usage.total_usage,
      memory: Math.max(0, (s.memory_stats.usage || 0) - (s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.total_inactive_file ?? 0)),
      disk,
      rx: nets.reduce((a, n) => a + n.rx_bytes, 0),
      tx: nets.reduce((a, n) => a + n.tx_bytes, 0),
    }];
  }));
  return new Map(entries);
}
