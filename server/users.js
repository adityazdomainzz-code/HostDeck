import { hashPassword } from './auth.js';
import { all, exec, get, getSetting, insert, log, update } from './db.js';
import { usage } from './quota.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { randomPassword } from './lib/util.js';
import { S, body } from './lib/validate.js';

function customer(id) {
  const user = get("SELECT * FROM users WHERE id = ? AND role = 'customer'", id);
  if (!user) throw notFound('Customer');
  return user;
}
const present = ({ password, ...user }) => ({ ...user, blocked: !!user.blocked, usage: usage(user.id) });
const amount = { type: 'integer', minimum: 0, maximum: 1_000_000 };
const planFields = {
  name: { type: 'string', pattern: '^[^<>\\x00-\\x1f]{1,40}$' }, price: { type: 'string', maxLength: 40 },
  max_vps: amount, max_sites: amount, max_minecraft: amount, max_apps: amount, max_databases: amount, max_backups: amount,
  vcpus: amount, memory_mb: { ...amount, maximum: 100_000_000 }, disk_gb: amount,
};
const plans = () => all('SELECT * FROM plans ORDER BY position, id');

export function registerUsers(app) {
  // What visitors see on the homepage before they sign in.
  app.get('/api/public', { config: { public: true } }, async () => ({
    brand: getSetting('brand', 'HostDeck'), signup: getSetting('signup', true), supportLink: getSetting('supportLink', ''),
    plans: plans().map(({ position, ...p }) => p),
  }));

  app.get('/api/plans', async () => plans().map((p) => ({ ...p, customers: get('SELECT COUNT(*) AS n FROM users WHERE plan_id = ?', p.id).n })));
  app.post('/api/plans', { schema: { body: body(Object.keys(planFields), planFields) } }, async (req) => {
    if (get('SELECT 1 FROM plans WHERE name = ?', req.body.name)) throw conflict('A plan with this name exists');
    const position = (get('SELECT MAX(position) AS n FROM plans').n || 0) + 1;
    return { id: insert('plans', { ...req.body, position }) };
  });
  app.patch('/api/plans/:id', { schema: { params: S.id, body: body([], planFields) } }, async (req) => {
    if (!get('SELECT 1 FROM plans WHERE id = ?', req.params.id)) throw notFound('Plan');
    if (req.body.name && get('SELECT 1 FROM plans WHERE name = ? AND id <> ?', req.body.name, req.params.id)) throw conflict('A plan with this name exists');
    if (Object.keys(req.body).length) update('plans', req.params.id, req.body);
    return { ok: true };
  });
  app.delete('/api/plans/:id', { schema: { params: S.id } }, async (req) => {
    if (get('SELECT 1 FROM users WHERE plan_id = ?', req.params.id)) throw conflict('Customers still use this plan. Move them to another plan first.');
    exec('DELETE FROM plans WHERE id = ?', req.params.id);
    return { ok: true };
  });

  app.get('/api/users', async () => all("SELECT * FROM users WHERE role = 'customer' ORDER BY id DESC").map(present));
  app.patch('/api/users/:id', {
    schema: { params: S.id, body: body([], { planId: { type: 'integer', minimum: 0 }, blocked: { type: 'boolean' } }) },
  }, async (req) => {
    const user = customer(req.params.id);
    const { planId, blocked } = req.body;
    if (planId && !get('SELECT 1 FROM plans WHERE id = ?', planId)) throw notFound('Plan');
    if (planId !== undefined) update('users', user.id, { plan_id: planId || null });
    if (blocked !== undefined) {
      update('users', user.id, { blocked: blocked ? 1 : 0 });
      if (blocked) exec('DELETE FROM sessions WHERE user_id = ?', user.id);
    }
    log(`Customer ${user.username}: ${blocked === undefined ? 'plan changed' : blocked ? 'blocked' : 'unblocked'}`);
    return present(customer(user.id));
  });
  app.post('/api/users/:id/password', { schema: { params: S.id } }, async (req) => {
    const user = customer(req.params.id);
    const password = randomPassword(16);
    update('users', user.id, { password: await hashPassword(password) });
    exec('DELETE FROM sessions WHERE user_id = ?', user.id);
    log(`Customer ${user.username}: password reset`);
    return { password };
  });
  app.delete('/api/users/:id', { schema: { params: S.id } }, async (req) => {
    const user = customer(req.params.id);
    const used = usage(user.id);
    if (['vps', 'sites', 'minecraft', 'apps', 'databases'].some((k) => used[k])) throw bad('Delete this customer’s servers, websites, apps and databases first');
    if (get('SELECT 1 FROM backups WHERE user_id = ?', user.id)) throw bad('Delete this customer’s backups first');
    exec('DELETE FROM ssh_keys WHERE user_id = ?', user.id);
    exec('DELETE FROM users WHERE id = ?', user.id);
    log(`Customer ${user.username} deleted`, 'warning');
    return { ok: true };
  });
}
