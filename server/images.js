import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { log } from './db.js';

/**
 * Every operating system the wizard offers, for all three engines.
 * `incus` lists image names in order of preference, because the public server retires old releases.
 */
export const OS = {
  'ubuntu-24.04': {
    label: 'Ubuntu 24.04 LTS', family: 'debian', minDisk: { qemu: 4, lxc: 2, docker: 1 }, minMemory: { qemu: 512 },
    incus: ['ubuntu/24.04'],
    qemu: async () => ({
      url: 'https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img',
      sums: 'https://cloud-images.ubuntu.com/noble/current/SHA256SUMS', algorithm: 'sha256',
    }),
  },
  'debian-12': {
    label: 'Debian 12', family: 'debian', minDisk: { qemu: 3, lxc: 2, docker: 1 }, minMemory: { qemu: 512 },
    incus: ['debian/12'],
    qemu: async () => ({
      url: 'https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2',
      sums: 'https://cloud.debian.org/images/cloud/bookworm/latest/SHA512SUMS', algorithm: 'sha512',
    }),
  },
  alpine: {
    label: 'Alpine Linux', family: 'alpine', minDisk: { qemu: 1, lxc: 1, docker: 1 }, minMemory: { qemu: 256 },
    incus: ['alpine/3.24', 'alpine/3.23', 'alpine/3.22', 'alpine/edge'],
    qemu: async () => {
      // Alpine has no "latest" file name, so read the directory and take the newest point release.
      const dir = 'https://dl-cdn.alpinelinux.org/alpine/v3.23/releases/cloud/';
      const names = findAlpineImages(await fetchText(dir));
      if (!names.length) throw new Error('No Alpine cloud image found on the Alpine download server');
      return { url: dir + names[0], sums: `${dir}${names[0]}.sha512`, algorithm: 'sha512' };
    },
  },
  'centos-stream-10': {
    label: 'CentOS Stream 10', family: 'rhel', minDisk: { qemu: 10, lxc: 3, docker: 1 }, minMemory: { qemu: 1024 },
    incus: ['centos/10-Stream', 'centos/10-Stream/cloud'],
    needsV3Cpu: true, // CentOS Stream 10 is compiled for x86-64-v3 (AVX2) processors
    qemu: async () => {
      // The "latest" file on the CentOS server is unreliable, so take the newest dated image.
      const dir = 'https://cloud.centos.org/centos/10-stream/x86_64/images/';
      const names = findCentosImages(await fetchText(dir));
      if (!names.length) throw new Error('No CentOS Stream 10 image found on the CentOS download server');
      return { url: dir + names[0], sums: `${dir}${names[0]}.SHA256SUM`, algorithm: 'sha256' };
    },
  },
};

export function findAlpineImages(html) {
  const names = new Set(html.match(/(?:nocloud|generic)_alpine-3\.23\.\d+-x86_64-bios-cloudinit-r\d+\.qcow2/g));
  const rank = (n) => [...n.matchAll(/3\.23\.(\d+)|-r(\d+)\./g)].map((m) => Number(m[1] ?? m[2]));
  return [...names].sort((a, b) => {
    const [pa, ra] = rank(a);
    const [pb, rb] = rank(b);
    return pb - pa || rb - ra || (a.startsWith('nocloud') ? -1 : 1);
  });
}

export const findCentosImages = (html) =>
  [...new Set(html.match(/CentOS-Stream-GenericCloud-x86_64-10-\d{8}\.\d+\.x86_64\.qcow2(?=")/g))].sort().reverse();

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

/** Handles "hash  file", "hash *file", "ALGO (file) = hash" and a bare hash. */
export function parseChecksum(text, file, algorithm) {
  const hex = algorithm === 'sha512' ? 128 : 64;
  const wanted = new RegExp(`\\b[0-9a-f]{${hex}}\\b`, 'i');
  const lines = text.split('\n').filter((l) => wanted.test(l) && !l.startsWith('#'));
  const named = lines.find((l) => l.split(/[\s*()]+/).includes(file));
  const line = named || (lines.length === 1 ? lines[0] : null);
  return line ? wanted.exec(line)[0].toLowerCase() : null;
}

const MAX_AGE = 30 * 86_400_000;
const downloads = new Map();

/** Path of the cloud image for a VM, downloaded and verified on first use and refreshed monthly. */
export function cloudImage(osId, progress) {
  if (!downloads.has(osId)) {
    downloads.set(osId, fetchImage(osId, progress).finally(() => downloads.delete(osId)));
  }
  return downloads.get(osId);
}

async function fetchImage(osId, progress) {
  const dir = path.join(config.vmDir, 'base');
  const file = path.join(dir, `${osId}.qcow2`);
  await mkdir(dir, { recursive: true });
  const existing = await stat(file).catch(() => null);
  if (existing && Date.now() - existing.mtimeMs < MAX_AGE) return file;
  try {
    await download(osId, file, progress);
  } catch (err) {
    if (!existing) throw new Error(`Could not download ${OS[osId].label}: ${err.cause?.message || err.message}`);
    log(`Using the older ${OS[osId].label} image because the update failed: ${err.message}`, 'warning');
  }
  return file;
}

async function download(osId, file, progress) {
  progress('Finding the image');
  const { url, sums, algorithm } = await OS[osId].qemu();
  const expected = parseChecksum(await fetchText(sums), path.basename(url), algorithm);
  if (!expected) throw new Error('the publisher has no checksum for this image');

  const res = await fetch(url);
  if (!res.ok) throw new Error(`download answered ${res.status}`);
  const total = Number(res.headers.get('content-length'));
  const hash = createHash(algorithm);
  let done = 0;
  let shown = -1;
  const meter = new Transform({
    transform(chunk, _enc, next) {
      hash.update(chunk);
      done += chunk.length;
      const percent = total ? Math.floor((done / total) * 100) : 0;
      if (percent !== shown) progress(`Downloading ${OS[osId].label}: ${(shown = percent)}%`);
      next(null, chunk);
    },
  });
  const part = `${file}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(part));
    if (total && done !== total) throw new Error('the download was cut off');
    if (hash.digest('hex') !== expected) throw new Error('checksum mismatch, image discarded');
    await rename(part, file);
  } finally {
    await rm(part, { force: true });
  }
}

export async function cpuSupportsV3() {
  const flags = await readFile('/proc/cpuinfo', 'utf8').catch(() => '');
  return ['avx2', 'bmi2', 'fma'].every((f) => new RegExp(`\\b${f}\\b`).test(flags));
}
