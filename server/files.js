import { constants, createReadStream, createWriteStream } from 'node:fs';
import { chmod, chown, lstat, mkdir, open, readdir, readlink, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { log } from './db.js';
import { config } from './config.js';
import { run } from './lib/exec.js';
import { HttpError, bad, conflict, notFound } from './lib/errors.js';
import { body } from './lib/validate.js';

const MAX_EDIT = 2 << 20;
const VIRTUAL = ['/proc', '/sys', '/dev', '/run'];
const inside = (file, dir) => file === dir || file.startsWith(`${dir}/`);

function clean(input) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.includes('\0')) throw bad('Enter a full path starting with /');
  return path.resolve(input);
}
const missing = (err) => {
  if (err.code === 'ENOENT') throw notFound('File or folder');
  throw err;
};

/**
 * The panel runs as root while website users control their own folders. A changed file must therefore
 * never be reached through a link somebody planted there: the parent has to be a real folder.
 */
async function writable(input) {
  const file = clean(input);
  const parent = path.dirname(file);
  if (file === '/' || parent === '/') throw new HttpError(403, 'Top-level system folders cannot be changed here');
  if (VIRTUAL.some((dir) => inside(file, dir))) throw new HttpError(403, 'This is a virtual system folder');
  if (inside(file, config.dataDir) || inside(file, '/etc/hostdeck')) throw new HttpError(403, "The panel's own data cannot be changed here");
  if (await realpath(parent).catch(missing) !== parent) throw bad('This folder is reached through a link. Open the real folder instead.');
  return file;
}
/** New files get the owner of the folder they are created in, so websites can use uploads right away. */
async function inheritOwner(file, mode) {
  const parent = await stat(path.dirname(file));
  await chown(file, parent.uid, parent.gid);
  await chmod(file, mode);
}
const pathQuery = { type: 'object', required: ['path'], properties: { path: { type: 'string', maxLength: 4096 } } };
const P = { type: 'string', maxLength: 4096 };

export function registerFiles(app) {
  app.addContentTypeParser('application/octet-stream', (req, payload, done) => done(null, payload));

  app.get('/api/files', { schema: { querystring: pathQuery } }, async (req) => {
    const dir = await realpath(clean(req.query.path)).catch(missing);
    if (!(await stat(dir)).isDirectory()) throw bad('This is not a folder');
    const names = await readdir(dir);
    const entries = await Promise.all(names.slice(0, 5000).map(async (name) => {
      const file = path.join(dir, name);
      const info = await lstat(file).catch(() => null);
      if (!info) return null;
      const link = info.isSymbolicLink() ? await readlink(file).catch(() => '') : null;
      const target = link === null ? info : await stat(file).catch(() => info);
      return {
        name, link, directory: target.isDirectory(), size: info.size, modified: info.mtimeMs,
        mode: (info.mode & 0o7777).toString(8).padStart(3, '0'), regular: target.isFile(),
      };
    }));
    return {
      path: dir,
      truncated: names.length > 5000,
      entries: entries.filter(Boolean).sort((a, b) => b.directory - a.directory || a.name.localeCompare(b.name)),
    };
  });

  app.get('/api/files/content', { schema: { querystring: pathQuery } }, async (req) => {
    const file = await realpath(clean(req.query.path)).catch(missing);
    const info = await stat(file);
    if (!info.isFile()) throw bad('Only regular files can be opened');
    if (info.size > MAX_EDIT) throw bad('This file is larger than 2 MB. Download it instead.');
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const data = await handle.readFile();
      if (data.subarray(0, 8000).includes(0)) throw bad('This is not a text file. Download it instead.');
      return { path: file, content: data.toString('utf8'), modified: info.mtimeMs };
    } finally {
      await handle.close();
    }
  });

  app.put('/api/files/content', {
    bodyLimit: 4 << 20,
    schema: { body: body(['path', 'content'], { path: P, content: { type: 'string' }, modified: { type: 'number' }, create: { type: 'boolean' } }) },
  }, async (req) => {
    const file = await writable(req.body.path);
    const before = await lstat(file).catch(() => null);
    if (before && !before.isFile()) throw bad('Only regular files can be edited');
    if (req.body.create && before) throw conflict('A file with this name already exists');
    if (before && req.body.modified && Math.abs(before.mtimeMs - req.body.modified) > 1) {
      throw conflict('The file was changed by someone else since you opened it. Open it again before saving.');
    }
    const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o640);
    try {
      await handle.writeFile(req.body.content);
    } finally {
      await handle.close();
    }
    if (!before) await inheritOwner(file, 0o640);
    log(`File saved: ${file}`);
    return { modified: (await stat(file)).mtimeMs };
  });

  app.get('/api/files/download', { schema: { querystring: pathQuery } }, async (req, reply) => {
    const file = await realpath(clean(req.query.path)).catch(missing);
    const info = await stat(file);
    if (!info.isFile()) throw bad('Only files can be downloaded');
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
    reply.header('Content-Length', info.size);
    reply.type('application/octet-stream');
    return reply.send(createReadStream(file));
  });

  app.put('/api/files/upload', {
    bodyLimit: 10 * 2 ** 30,
    schema: { querystring: { ...pathQuery, properties: { ...pathQuery.properties, overwrite: { type: 'boolean', default: false } } } },
  }, async (req) => {
    const file = await writable(req.query.path);
    const existing = await lstat(file).catch(() => null);
    if (existing && !(req.query.overwrite && existing.isFile())) throw conflict(`${path.basename(file)} already exists`);
    const part = path.join(path.dirname(file), `.upload-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      await pipeline(req.body, createWriteStream(part, { flags: 'wx', mode: 0o600 }));
      await inheritOwner(part, 0o640);
      await rename(part, file);
    } finally {
      await rm(part, { force: true });
    }
    log(`File uploaded: ${file}`);
    return { ok: true };
  });

  app.post('/api/files/folder', { schema: { body: body(['path'], { path: P }) } }, async (req) => {
    const dir = await writable(req.body.path);
    await mkdir(dir).catch((err) => { throw err.code === 'EEXIST' ? conflict('This name is already taken') : err; });
    await inheritOwner(dir, 0o750);
    return { ok: true };
  });

  app.post('/api/files/rename', { schema: { body: body(['from', 'to'], { from: P, to: P }) } }, async (req) => {
    const [from, to] = [await writable(req.body.from), await writable(req.body.to)];
    await lstat(from).catch(missing);
    if (await lstat(to).catch(() => null)) throw conflict('This name is already taken');
    await rename(from, to);
    log(`Renamed ${from} to ${to}`);
    return { ok: true };
  });

  app.post('/api/files/permissions', {
    schema: { body: body(['path', 'mode'], { path: P, mode: { type: 'string', pattern: '^[0-7]{3,4}$' } }) },
  }, async (req) => {
    const file = await writable(req.body.path);
    if ((await lstat(file).catch(missing)).isSymbolicLink()) throw bad('Links have no permissions of their own');
    await chmod(file, parseInt(req.body.mode, 8));
    return { ok: true };
  });

  app.post('/api/files/extract', { schema: { body: body(['path'], { path: P }) } }, async (req) => {
    const file = await writable(req.body.path);
    if (!(await lstat(file).catch(missing)).isFile()) throw bad('This is not an archive file');
    const dir = path.dirname(file);
    const { uid, gid } = await stat(dir);
    // Unpack with the rights of the folder's owner, so an archive cannot place files elsewhere on the server.
    const as = ['--reuid', String(uid), '--regid', String(gid), '--clear-groups'];
    if (/\.zip$/i.test(file)) await run('setpriv', [...as, 'unzip', '-q', '-o', file, '-d', dir], { timeout: 600_000 });
    else if (/\.(tar|tar\.(gz|xz|bz2|zst)|tgz)$/i.test(file)) {
      await run('setpriv', [...as, 'tar', '--no-same-owner', '--no-same-permissions', '-xf', file, '-C', dir], { timeout: 600_000 });
    } else throw bad('Only .zip and .tar archives can be unpacked');
    log(`Archive unpacked: ${file}`);
    return { ok: true };
  });

  app.delete('/api/files', { schema: { querystring: pathQuery } }, async (req) => {
    const file = await writable(req.query.path);
    await lstat(file).catch(missing);
    // Whole system directories are one level deep; only files and folders below them may be removed.
    if (path.dirname(path.dirname(file)) === '/' && !inside(file, config.webRoot) && !['/home', '/srv', '/opt', '/tmp', '/root', '/mnt', '/media'].includes(path.dirname(file))) {
      throw new HttpError(403, 'This is part of the operating system. Use SSH if you really need to delete it.');
    }
    if (file === config.webRoot || file === config.appDir) throw new HttpError(403, 'HostDeck needs this folder');
    await rm(file, { recursive: true });
    log(`Deleted ${file}`, 'warning');
    return { ok: true };
  });
}
