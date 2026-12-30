import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { OS } from '../images.js';
import { run, tryRun } from '../lib/exec.js';
import { sleep } from '../lib/util.js';

// LXC containers are managed through Incus, the community successor of LXD.
const incus = (args, opts) => run('incus', args, opts);
export const instance = (vps) => `hd-${vps.name}`;

export async function available() {
  const out = await tryRun('incus', ['query', '/1.0'], { timeout: 30_000 });
  if (!out) return { ok: false, reason: 'Incus (LXC) is not running' };
  return { ok: true, version: JSON.parse(out).environment.server_version };
}

/** A local image named hostdeck-<os> wins, which makes offline and customised installs possible. */
async function findImage(osId) {
  const local = `hostdeck-${osId}`;
  if (await tryRun('incus', ['image', 'info', local])) return local;
  for (const alias of OS[osId].incus) {
    if (await tryRun('incus', ['image', 'info', `images:${alias}`], { timeout: 30_000 })) return `images:${alias}`;
  }
  throw new Error(`The public LXC image server has no ${OS[osId].label} image right now`);
}

async function waitForNetwork(vps) {
  for (const end = Date.now() + 300_000; Date.now() < end;) {
    const state = JSON.parse(await incus(['query', `/1.0/instances/${instance(vps)}/state`]));
    const addresses = state.network?.eth0?.addresses || [];
    if (addresses.some((a) => a.family === 'inet' && a.address === vps.ip)) return;
    await sleep(1000);
  }
  throw new Error('The container did not get its network address');
}

export async function create(vps, { password, sshKeys }, progress) {
  const name = instance(vps);
  progress('Finding the image');
  const image = await findImage(vps.os);
  progress(`Downloading and unpacking ${OS[vps.os].label}`);
  await incus(['init', image, name, '--no-profiles', '-s', config.incusPool,
    '-c', `limits.cpu=${vps.vcpus}`, '-c', `limits.memory=${vps.memory_mb}MiB`,
    '-c', 'limits.processes=4096', '-c', 'boot.autostart=true'], { timeout: 900_000 });
  const pool = JSON.parse(await incus(['query', `/1.0/storage-pools/${config.incusPool}`]));
  const quota = pool.driver !== 'dir';
  await incus(['config', 'device', 'set', name, 'root', `size=${vps.disk_gb}GiB`]);
  await incus(['config', 'device', 'add', name, 'eth0', 'nic', 'nictype=bridged',
    `parent=${config.bridge}`, 'name=eth0', `hwaddr=${vps.mac}`,
    'security.port_isolation=true']);
  progress('Booting the container');
  await incus(['start', name], { timeout: 120_000 });
  await waitForNetwork(vps);
  progress('Installing the SSH server');
  await incus(['exec', name, '--', 'sh', '-s', password ? 'yes' : 'prohibit-password'],
    { input: await readFile(path.join(config.appDir, 'images/configure-ssh.sh')), timeout: 600_000 });
  // Incus names the guest after the instance, which carries the "hd-" prefix.
  await incus(['exec', name, '--', 'sh', '-c',
    'echo "$1" > /etc/hostname; hostname "$1"; grep -qw "$1" /etc/hosts || echo "127.0.1.1 $1" >> /etc/hosts', 'sh', vps.name]);
  if (password) await incus(['exec', name, '--', 'chpasswd'], { input: `root:${password}\n` });
  if (sshKeys.length) {
    await incus(['exec', name, '--', 'sh', '-c', 'umask 077; cat > /root/.ssh/authorized_keys'],
      { input: `${sshKeys.join('\n')}\n` });
  }
  return { disk_enforced: quota ? 1 : 0 };
}

export const start = (vps) => incus(['start', instance(vps)], { timeout: 120_000 });
/** Ask politely first; a guest that ignores the request for 30 seconds is powered off. */
export async function stop(vps) {
  if (await tryRun('incus', ['stop', instance(vps), '--timeout', '30'], { timeout: 60_000 }) === null) {
    await incus(['stop', instance(vps), '--force'], { timeout: 60_000 });
  }
}
export async function reboot(vps) {
  await stop(vps);
  await start(vps);
}

export const resize = (vps) => incus(['config', 'set', instance(vps), `limits.cpu=${vps.vcpus}`, `limits.memory=${vps.memory_mb}MiB`]);
export async function setPassword(vps, password) {
  await incus(['exec', instance(vps), '--', 'chpasswd'], { input: `root:${password}\n` });
  await incus(['exec', instance(vps), '--', 'sh', '-s', 'yes'], { input: await readFile(path.join(config.appDir, 'images/configure-ssh.sh')), timeout: 600_000 });
}

export async function destroy(vps) {
  const name = instance(vps);
  if (!(await tryRun('incus', ['query', `/1.0/instances/${name}`]))) return;
  await incus(['delete', name, '--force'], { timeout: 120_000 });
}

export const snapshot = (vps, name) => incus(['snapshot', 'create', instance(vps), name], { timeout: 600_000 });
export const restoreSnapshot = (vps, name) => incus(['snapshot', 'restore', instance(vps), name], { timeout: 600_000 });
export const deleteSnapshot = (vps, name) => incus(['snapshot', 'delete', instance(vps), name], { timeout: 300_000 });

export const backupExtension = 'lxc.tar.gz';
export const backup = (vps, file) =>
  incus(['export', instance(vps), file, '--instance-only'], { timeout: 3600_000 });

export async function restoreBackup(vps, file) {
  const name = instance(vps);
  const fresh = `${name}-new`;
  await tryRun('incus', ['delete', fresh, '--force']);
  await incus(['import', file, fresh, '-s', config.incusPool], { timeout: 3600_000 });
  await incus(['delete', name, '--force'], { timeout: 120_000 });
  await incus(['rename', fresh, name]);
  await start(vps);
}
export const restoreDropsSnapshots = true;

export const consoleCommand = (vps) => ({
  file: 'incus',
  args: ['exec', instance(vps), '--force-interactive', '--env', 'TERM=xterm-256color', '--env', 'HOME=/root', '--cwd', '/root',
    '--', 'sh', '-c', 'command -v bash >/dev/null && exec bash -l || exec sh -l'],
});

export async function stats(list) {
  const instances = JSON.parse(await incus(['query', '/1.0/instances?recursion=2'], { timeout: 20_000 }));
  const byName = new Map(instances.map((i) => [i.name, i]));
  return new Map(list.map((vps) => {
    const state = byName.get(instance(vps))?.state;
    if (!state) return [vps.id, { state: 'missing' }];
    const running = state.status === 'Running';
    const counters = state.network?.eth0?.counters;
    return [vps.id, {
      state: running ? 'running' : 'stopped',
      cpuNs: state.cpu?.usage || 0,
      memory: state.memory?.usage || 0,
      disk: state.disk?.root?.usage || 0,
      rx: counters?.bytes_received || 0,
      tx: counters?.bytes_sent || 0,
    }];
  }));
}
