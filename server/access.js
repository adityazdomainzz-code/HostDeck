import { get } from './db.js';
import { HttpError } from './lib/errors.js';

/**
 * Everything a customer may call. A route that is missing here is for administrators only,
 * so a new route can never become public to customers by accident.
 */
const CUSTOMER_ROUTES = new Set([
  'GET /api/me', 'POST /api/logout', 'POST /api/password', 'GET /api/engines',
  'GET /api/ssh-keys', 'POST /api/ssh-keys', 'POST /api/ssh-keys/generate', 'DELETE /api/ssh-keys/:id',

  'GET /api/vps', 'POST /api/vps', 'GET /api/vps/:id', 'DELETE /api/vps/:id', 'PATCH /api/vps/:id',
  'POST /api/vps/:id/:action(start|stop|reboot)', 'POST /api/vps/:id/password', 'POST /api/vps/:id/reinstall',
  'POST /api/vps/:id/forwards', 'DELETE /api/vps/:id/forwards/:forwardId',
  'POST /api/vps/:id/snapshots', 'POST /api/vps/:id/snapshots/:snapshotId/restore', 'DELETE /api/vps/:id/snapshots/:snapshotId',

  'GET /api/sites', 'POST /api/sites', 'GET /api/sites/:id', 'PATCH /api/sites/:id', 'DELETE /api/sites/:id',
  'GET /api/sites/:id/dns', 'GET /api/sites/:id/logs', 'GET /api/sites/:id/visits',
  'POST /api/sites/:id/restart', 'POST /api/sites/:id/npm-install',

  'GET /api/minecraft', 'POST /api/minecraft', 'GET /api/minecraft/versions', 'GET /api/minecraft/:id',
  'PATCH /api/minecraft/:id', 'DELETE /api/minecraft/:id', 'POST /api/minecraft/:id/:action(start|stop|restart)',
  'POST /api/minecraft/:id/command', 'PUT /api/minecraft/:id/properties',

  'GET /api/apps', 'POST /api/apps', 'POST /api/apps/:id/:action(start|stop|restart)', 'GET /api/apps/:id/logs', 'DELETE /api/apps/:id',
  'GET /api/databases', 'POST /api/databases', 'POST /api/databases/:id/password', 'DELETE /api/databases/:id',
  'GET /api/backups', 'POST /api/backups', 'POST /api/backups/:id/restore', 'GET /api/backups/:id/download', 'DELETE /api/backups/:id',

  'GET /api/space/:kind(sites|minecraft)/:id', 'GET /api/space/:kind(sites|minecraft)/:id/content',
  'PUT /api/space/:kind(sites|minecraft)/:id/content', 'GET /api/space/:kind(sites|minecraft)/:id/download',
  'PUT /api/space/:kind(sites|minecraft)/:id/upload', 'POST /api/space/:kind(sites|minecraft)/:id/:action(folder|rename|permissions|extract)',
  'DELETE /api/space/:kind(sites|minecraft)/:id',
]);
const TABLES = { vps: 'vps', sites: 'sites', minecraft: 'minecraft', apps: 'apps', databases: 'databases', backups: 'backups', 'ssh-keys': 'ssh_keys' };

export const isAdmin = (req) => req.session.role === 'admin';
/** The owner stored with new rows: nothing for the administrator, the account id for a customer. */
export const ownerId = (req) => (isAdmin(req) ? null : req.session.user_id);
/** Rows a request may list: customers see their own, administrators see everything. */
export const mine = (req, rows) => (isAdmin(req) ? rows : rows.filter((r) => r.user_id === req.session.user_id));

export function owns(session, table, id) {
  if (session.role === 'admin') return true;
  const row = /^\d{1,15}$/.test(String(id)) && get(`SELECT user_id FROM ${TABLES[table]} WHERE id = ?`, Number(id));
  return !!row && row.user_id === session.user_id;
}

/** Runs before every signed-in request. */
export function authorize(req) {
  if (isAdmin(req)) return;
  const route = req.routeOptions.url || '';
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  if (!CUSTOMER_ROUTES.has(`${method} ${route}`)) throw new HttpError(403, 'Only the administrator can do this');
  if (!('id' in req.params)) return;
  const table = req.params.kind || route.split('/')[2];
  // "Not found" instead of "forbidden", so nobody can probe which ids exist.
  if (!TABLES[table] || !owns(req.session, table, req.params.id)) throw new HttpError(404, 'Not found');
}
