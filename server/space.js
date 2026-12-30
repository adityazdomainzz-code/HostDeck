import { spawn } from 'node:child_process';
import path from 'node:path';
import { get } from './db.js';
import { config } from './config.js';
import { planOf } from './quota.js';
import { folderSize, userIds } from './services.js';
import { run } from './lib/exec.js';
import { HttpError, bad, notFound } from './lib/errors.js';
import { body } from './lib/validate.js';
import { getSite } from './sites.js';
import { siteRoot, siteUser } from './webserver.js';
import { all } from './db.js';

/** Folder and Linux user behind a website or Minecraft server. */
export async function spaceOf(kind, id) {
  if (kind === 'minecraft') {
    const server = get('SELECT * FROM minecraft WHERE id = ?', id);
    if (!server) throw notFound('Minecraft server');
    return { root: path.join(config.minecraftDir, String(server.id), 'data'), ...(await userIds(`hdmc${server.id}`)), limit: server.disk_gb * 2 ** 30 };
  }
  const site = getSite(id);
  if (!['static', 'php', 'node'].includes(site.type)) throw bad('This website has no files of its own');
  const ids = await userIds(siteUser(site));
  // The web server reads the administrator's own sites through its group; customer sites are private to their container.
  if (!site.user_id) ids.gid = Number(await run('id', ['-g', 'caddy']));
  return { root: siteRoot(site), ...ids, limit: site.user_id ? (planOf(site.user_id)?.disk_gb || 0) * 2 ** 30 : Infinity, owner: site.user_id };
}

function worker(space, op, input = {}) {
  const child = spawn(process.execPath, [path.join(config.appDir, 'server/fileworker.js'), JSON.stringify({ op, root: space.root, ...input })],
    { uid: space.uid, gid: space.gid, cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  child.stdin.on('error', () => {});
  const failure = () => {
    try {
      const { status, message } = JSON.parse(stderr);
      return new HttpError(status, message);
    } catch {
      return new Error(`file worker: ${stderr}`);
    }
  };
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(failure())));
  });
  done.catch(() => {});
  return { child, done };
}
/** Runs one file operation as the space's own user. `data` is a string, buffer or stream for its input. */
export async function fileOp(space, op, input, data) {
  const { child, done } = worker(space, op, input);
  if (data?.pipe) {
    data.pipe(child.stdin);
    data.on('error', () => child.kill());
    data.on('aborted', () => child.kill());
  } else child.stdin.end(data ?? '');
  const out = [];
  child.stdout.on('data', (d) => out.push(d));
  await done;
  return JSON.parse(Buffer.concat(out).toString() || 'null');
}

async function used(space) {
  if (!space.owner) return folderSize(space.root);
  const sizes = await Promise.all(all("SELECT * FROM sites WHERE user_id = ? AND type IN ('static','php','node')", space.owner).map((s) => folderSize(siteRoot(s))));
  return sizes.reduce((a, b) => a + b, 0);
}
async function assertRoom(space, extra) {
  if (space.limit !== Infinity && await used(space) + extra > space.limit) throw new HttpError(507, 'This would exceed your storage limit');
}

const P = { type: 'string', maxLength: 4096 };
const query = { type: 'object', required: ['path'], properties: { path: P } };
const params = { type: 'object', properties: { id: { type: 'integer', minimum: 1 }, kind: { type: 'string' }, action: { type: 'string' } } };

export function registerSpaces(app) {
  const base = '/api/space/:kind(sites|minecraft)/:id';
  const space = (req) => spaceOf(req.params.kind, req.params.id);

  app.get(base, { schema: { params, querystring: query } }, async (req) => fileOp(await space(req), 'list', req.query));
  app.get(`${base}/content`, { schema: { params, querystring: query } }, async (req) => fileOp(await space(req), 'read', req.query));
  app.put(`${base}/content`, {
    bodyLimit: 4 << 20,
    schema: { params, body: body(['path', 'content'], { path: P, content: { type: 'string' }, modified: { type: 'number' }, create: { type: 'boolean' } }) },
  }, async (req) => {
    const target = await space(req);
    const { content, ...input } = req.body;
    await assertRoom(target, content.length);
    return fileOp(target, 'write', input, content);
  });
  app.put(`${base}/upload`, {
    bodyLimit: 10 * 2 ** 30,
    schema: { params, querystring: { ...query, properties: { path: P, overwrite: { type: 'boolean', default: false } } } },
  }, async (req) => {
    const target = await space(req);
    const size = Number(req.headers['content-length']);
    if (!Number.isFinite(size)) throw new HttpError(411, 'The upload size is unknown');
    await assertRoom(target, size);
    return fileOp(target, 'upload', req.query, req.body);
  });
  app.get(`${base}/download`, { schema: { params, querystring: query } }, async (req, reply) => {
    const { child, done } = worker(await space(req), 'download', req.query);
    child.stdin.end();
    // The first line describes the file, everything after it is the file itself.
    const header = await new Promise((resolve, reject) => {
      let head = Buffer.alloc(0);
      const read = (chunk) => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf(10);
        if (end < 0) return;
        child.stdout.off('data', read);
        child.stdout.pause();
        if (end + 1 < head.length) child.stdout.unshift(head.subarray(end + 1));
        resolve(JSON.parse(head.subarray(0, end)));
      };
      child.stdout.on('data', read);
      done.catch(reject);
    });
    reply.raw.on('close', () => child.kill());
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(header.name)}`);
    reply.header('Content-Length', header.size);
    reply.type('application/octet-stream');
    return reply.send(child.stdout);
  });
  app.post(`${base}/:action(folder|rename|permissions|extract)`, {
    schema: { params, body: body([], { path: P, from: P, to: P, mode: { type: 'string', pattern: '^[0-7]{3}$' } }) },
  }, async (req) => {
    const target = await space(req);
    const { action } = req.params;
    const needed = { rename: ['from', 'to'], permissions: ['path', 'mode'] }[action] || ['path'];
    if (needed.some((key) => req.body[key] === undefined)) throw bad('Some details are missing');
    if (action === 'extract') await assertRoom(target, 0);
    return fileOp(target, action, req.body);
  });
  app.delete(base, { schema: { params, querystring: query } }, async (req) => fileOp(await space(req), 'remove', req.query));
}
