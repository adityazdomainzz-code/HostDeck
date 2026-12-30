import { constants, createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readlink, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

/*
 * Runs as a separate process under the Linux user of one website or Minecraft server. Whatever a customer
 * plants in the folder, this process never has more rights than the customer's own code already has.
 */
const { op, root, ...input } = JSON.parse(process.argv[2]);
const MAX_EDIT = 2 << 20;
process.umask(0o027);

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const inside = (file) => file === root || file.startsWith(`${root}/`);
const full = (relative) => {
  if (typeof relative !== 'string' || !relative.startsWith('/') || relative.includes('\0')) throw new Problem(400, 'Enter a path starting with /');
  return path.join(root, path.resolve('/', relative));
};
const shown = (file) => file.slice(root.length) || '/';
async function existing(relative) {
  const file = await realpath(full(relative));
  if (!inside(file)) throw new Problem(403, 'This link leads outside the folder');
  return file;
}
async function target(relative) {
  const file = full(relative);
  if (file === root) throw new Problem(400, 'The main folder itself cannot be changed');
  const parent = await realpath(path.dirname(file));
  if (!inside(parent)) throw new Problem(403, 'This link leads outside the folder');
  return path.join(parent, path.basename(file));
}
const absent = (file) => lstat(file).then(() => { throw new Problem(409, `${path.basename(file)} already exists`); }, (err) => { if (err.code !== 'ENOENT') throw err; });

const operations = {
  async list({ path: relative }) {
    const dir = await existing(relative);
    const names = await readdir(dir);
    const entries = await Promise.all(names.slice(0, 5000).map(async (name) => {
      const file = path.join(dir, name);
      const info = await lstat(file).catch(() => null);
      if (!info) return null;
      const link = info.isSymbolicLink() ? await readlink(file).catch(() => '') : null;
      const real = link === null ? info : await stat(file).catch(() => info);
      return { name, link, directory: real.isDirectory(), regular: real.isFile(), size: info.size, modified: info.mtimeMs, mode: (info.mode & 0o7777).toString(8).padStart(3, '0') };
    }));
    return { path: shown(dir), truncated: names.length > 5000, entries: entries.filter(Boolean).sort((a, b) => b.directory - a.directory || a.name.localeCompare(b.name)) };
  },
  async read({ path: relative }) {
    const file = await existing(relative);
    const info = await stat(file);
    if (!info.isFile()) throw new Problem(400, 'Only regular files can be opened');
    if (info.size > MAX_EDIT) throw new Problem(400, 'This file is larger than 2 MB. Download it instead.');
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const data = await handle.readFile();
    await handle.close();
    if (data.subarray(0, 8000).includes(0)) throw new Problem(400, 'This is not a text file. Download it instead.');
    return { path: shown(file), content: data.toString('utf8'), modified: info.mtimeMs };
  },
  async write({ path: relative, modified, create }) {
    const file = await target(relative);
    const before = await lstat(file).catch(() => null);
    if (before && !before.isFile()) throw new Problem(400, 'Only regular files can be edited');
    if (create && before) throw new Problem(409, 'A file with this name already exists');
    if (before && modified && Math.abs(before.mtimeMs - modified) > 1) throw new Problem(409, 'The file changed since you opened it. Open it again before saving.');
    await pipeline(process.stdin, createWriteStream(file, { flags: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, mode: 0o640 }));
    return { modified: (await stat(file)).mtimeMs };
  },
  async download({ path: relative }) {
    const file = await existing(relative);
    const info = await stat(file);
    if (!info.isFile()) throw new Problem(400, 'Only files can be downloaded');
    process.stdout.write(`${JSON.stringify({ size: info.size, name: path.basename(file) })}\n`);
    await pipeline(createReadStream(file, { end: Math.max(0, info.size - 1) }), process.stdout);
  },
  async upload({ path: relative, overwrite }) {
    const file = await target(relative);
    const before = await lstat(file).catch(() => null);
    if (before && !(overwrite && before.isFile())) throw new Problem(409, `${path.basename(file)} already exists`);
    const part = path.join(path.dirname(file), `.upload-${process.pid}-${Date.now()}`);
    try {
      await pipeline(process.stdin, createWriteStream(part, { flags: 'wx', mode: 0o640 }));
      await rename(part, file);
    } finally {
      await rm(part, { force: true });
    }
    return { ok: true };
  },
  async folder({ path: relative }) {
    const dir = await target(relative);
    await absent(dir);
    await mkdir(dir, { mode: 0o750 });
    return { ok: true };
  },
  async rename({ from, to }) {
    const [a, b] = [await target(from), await target(to)];
    await lstat(a);
    await absent(b);
    await rename(a, b);
    return { ok: true };
  },
  async permissions({ path: relative, mode }) {
    const file = await target(relative);
    if ((await lstat(file)).isSymbolicLink()) throw new Problem(400, 'Links have no permissions of their own');
    await chmod(file, parseInt(mode, 8) & 0o777);
    return { ok: true };
  },
  async extract({ path: relative }) {
    const file = await target(relative);
    if (!(await lstat(file)).isFile()) throw new Problem(400, 'This is not an archive file');
    const dir = path.dirname(file);
    let command;
    if (/\.zip$/i.test(file)) command = ['unzip', ['-q', '-o', file, '-d', dir]];
    else if (/\.(tar|tar\.(gz|xz|bz2|zst)|tgz)$/i.test(file)) command = ['tar', ['--no-same-owner', '--no-same-permissions', '-xf', file, '-C', dir]];
    else throw new Problem(400, 'Only .zip and .tar archives can be unpacked');
    await new Promise((resolve, reject) => {
      const child = spawn(...command, { stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Problem(400, 'The archive could not be unpacked. It may be damaged.'))));
    });
    return { ok: true };
  },
  async remove({ path: relative }) {
    const file = await target(relative);
    await lstat(file);
    await rm(file, { recursive: true });
    return { ok: true };
  },
};

const KNOWN = { ENOENT: [404, 'File or folder not found'], EACCES: [403, 'You have no permission for this'], EPERM: [403, 'You have no permission for this'],
  ENOTDIR: [400, 'This is not a folder'], ELOOP: [400, 'This is a link'], ENOSPC: [507, 'The disk is full'], EEXIST: [409, 'This name is already taken'], EISDIR: [400, 'This is a folder'] };
try {
  const result = await operations[op](input);
  if (result) process.stdout.write(JSON.stringify(result));
} catch (err) {
  const [status, message] = err.status ? [err.status, err.message] : KNOWN[err.code] || [500, 'The file operation failed'];
  process.stderr.write(JSON.stringify({ status, message }));
  process.exitCode = 3;
}
