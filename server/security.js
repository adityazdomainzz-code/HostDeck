import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mine, ownerId } from './access.js';
import { all, exec, get, insert, log, update } from './db.js';
import { config } from './config.js';
import { run } from './lib/exec.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { createQueue } from './lib/util.js';
import { S, body } from './lib/validate.js';

/* ---------- UFW firewall ---------- */

const ufw = (args) => run('ufw', args, { timeout: 30_000 });

/** Reads `ufw show added`, which lists the rules as commands and also works while the firewall is off. */
export function parseRules(text) {
  return text.split('\n').filter((l) => l.startsWith('ufw ')).map((line) => {
    const comment = /\scomment '(.*)'$/.exec(line)?.[1] || '';
    const spec = line.slice(4).replace(/\scomment '.*'$/, '');
    const simple = /^(allow|deny|limit|reject) (\d+(?::\d+)?)(?:\/(tcp|udp))?$/.exec(spec);
    const from = /^(allow|deny|limit|reject) from (\S+) to any port (\d+(?::\d+)?)(?: proto (tcp|udp))?$/.exec(spec);
    const [, action, source, port, proto] = from || (simple ? [null, simple[1], 'any', simple[2], simple[3]] : []);
    return { spec, comment, action: action || spec.split(' ')[0], port: port || null, proto: proto || 'any', from: source || 'any' };
  });
}
const listRules = async () => parseRules(await ufw(['show', 'added']));

async function sshPorts() {
  const text = await run('sshd', ['-T']).catch(() => '');
  const ports = [...text.matchAll(/^port (\d+)$/gm)].map((m) => Number(m[1]));
  return ports.length ? ports : [22];
}

/** True when a TCP port stays reachable from everywhere under these rules. */
export const isOpen = (rules, port) => rules.some((r) => {
  if (!['allow', 'limit'].includes(r.action) || r.from !== 'any' || r.proto === 'udp') return false;
  if (r.spec === 'allow OpenSSH') return port === 22;
  const [from, to = from] = (r.port || '').split(':').map(Number);
  return port >= from && port <= to;
});

function registerFirewall(app) {
  app.get('/api/firewall', async () => {
    const status = await ufw(['status']);
    return { active: /^Status: active/m.test(status), rules: await listRules(), panelPort: config.port, sshPorts: await sshPorts() };
  });

  app.post('/api/firewall/toggle', { schema: { body: body(['active'], { active: { type: 'boolean' } }) } }, async (req) => {
    if (req.body.active) {
      const rules = await listRules();
      for (const port of [config.port, ...await sshPorts()]) {
        if (!isOpen(rules, port)) throw bad(`Allow port ${port} first, or you will lock yourself out`);
      }
    }
    await ufw(req.body.active ? ['--force', 'enable'] : ['disable']);
    log(`Firewall turned ${req.body.active ? 'on' : 'off'}`, req.body.active ? 'info' : 'warning');
    return { ok: true };
  });

  app.post('/api/firewall/rules', {
    schema: { body: body(['action', 'port', 'proto'], {
      action: { enum: ['allow', 'deny', 'limit'] },
      port: { type: 'string', pattern: '^\\d{1,5}(:\\d{1,5})?$' },
      proto: { enum: ['tcp', 'udp', 'any'] },
      from: { type: 'string', maxLength: 50, default: '' },
      comment: { type: 'string', pattern: '^[\\w .,()/-]{0,60}$', default: '' },
    }) },
  }, async (req) => {
    const { action, port, from, comment } = req.body;
    const [low, high = low] = port.split(':').map(Number);
    if (low < 1 || high > 65535 || high < low) throw bad('Ports go from 1 to 65535');
    const proto = req.body.proto === 'any' ? null : req.body.proto;
    if (port.includes(':') && !proto) throw bad('Choose TCP or UDP for a port range');
    if (from && !/^[\da-fA-F.:]+(\/\d{1,3})?$/.test(from)) throw bad('Enter the source as an IP address or network');
    if (action === 'deny' && !from && proto !== 'udp' && [config.port, ...await sshPorts()].some((p) => p >= low && p <= high)) {
      throw bad('This rule would block the panel or SSH');
    }
    const args = from
      ? [action, 'from', from, 'to', 'any', 'port', port, ...(proto ? ['proto', proto] : [])]
      : [action, proto ? `${port}/${proto}` : port];
    await ufw([...args, ...(comment ? ['comment', comment] : [])]);
    log(`Firewall: ${args.join(' ')}`);
    return { ok: true };
  });

  app.post('/api/firewall/delete', { schema: { body: body(['spec'], { spec: { type: 'string', maxLength: 200 } }) } }, async (req) => {
    const rules = await listRules();
    const rule = rules.find((r) => r.spec === req.body.spec); // only rules UFW itself reported can be deleted
    if (!rule) throw notFound('Firewall rule');
    const rest = rules.filter((r) => r !== rule);
    for (const port of [config.port, ...await sshPorts()]) {
      if (isOpen(rules, port) && !isOpen(rest, port)) throw bad(`This rule keeps port ${port} open for ${port === config.port ? 'the panel' : 'SSH'}. Add another rule for it first.`);
    }
    await ufw(['--force', 'delete', ...rule.spec.split(' ')]);
    log(`Firewall: deleted ${rule.spec}`);
    return { ok: true };
  });
}

/* ---------- SSH key vault ---------- */

const KEY = /^(ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+={0,2}(?: [\x20-\x7e]*)?$/;
const hostKeys = createQueue();
const BEGIN = '# BEGIN HostDeck keys';
const END = '# END HostDeck keys';

/** Rewrites only the marked block in root's authorized_keys and leaves other keys alone. */
export function replaceBlock(text, keys) {
  const kept = text.replace(new RegExp(`\\n?${BEGIN}[\\s\\S]*?${END}\\n?`), '\n').trim();
  const block = keys.length ? `${BEGIN}\n${keys.join('\n')}\n${END}` : '';
  return `${[kept, block].filter(Boolean).join('\n')}\n`;
}
const syncHostKeys = () => hostKeys(async () => {
  const file = path.join(os.homedir(), '.ssh', 'authorized_keys');
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const text = await readFile(file, 'utf8').catch(() => '');
  await writeFile(file, replaceBlock(text, all('SELECT public_key FROM ssh_keys WHERE on_host = 1').map((k) => k.public_key)), { mode: 0o600 });
  await chmod(file, 0o600);
});

async function addKey(name, publicKey, owner) {
  if (!KEY.test(publicKey)) throw bad('Paste a public key, starting with ssh-ed25519, ssh-rsa or ecdsa-…');
  const line = await run('ssh-keygen', ['-l', '-f', '-'], { input: `${publicKey}\n` }).catch(() => { throw bad('This is not a valid public key'); });
  if (owner && get('SELECT COUNT(*) AS n FROM ssh_keys WHERE user_id = ?', owner).n >= 20) throw conflict('You can store up to 20 keys');
  if (get('SELECT 1 FROM ssh_keys WHERE name = ?', name)) throw conflict('A key with this name exists');
  if (get('SELECT 1 FROM ssh_keys WHERE public_key = ?', publicKey)) throw conflict('This key is already in the vault');
  const id = insert('ssh_keys', { user_id: owner, name, public_key: publicKey, fingerprint: line.split(' ')[1], created: Date.now() });
  log(`SSH key added: ${name}`);
  return get('SELECT * FROM ssh_keys WHERE id = ?', id);
}
function getKey(id) {
  const key = get('SELECT * FROM ssh_keys WHERE id = ?', id);
  if (!key) throw notFound('SSH key');
  return key;
}

function registerKeys(app) {
  app.get('/api/ssh-keys', async (req) => mine(req, all('SELECT * FROM ssh_keys ORDER BY name')).map((k) => ({ ...k, on_host: !!k.on_host })));

  app.post('/api/ssh-keys', {
    schema: { body: body(['name', 'publicKey'], { name: S.label, publicKey: { type: 'string', maxLength: 8192 } }) },
  }, async (req) => addKey(req.body.name, req.body.publicKey.trim(), ownerId(req)));

  app.post('/api/ssh-keys/generate', { schema: { body: body(['name'], { name: S.label }) } }, async (req) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hostdeck-key-'));
    try {
      const file = path.join(dir, 'key');
      await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', req.body.name, '-f', file]);
      const key = await addKey(req.body.name, (await readFile(`${file}.pub`, 'utf8')).trim(), ownerId(req));
      // The private half goes to the browser once and is never stored on the server.
      return { ...key, privateKey: await readFile(file, 'utf8') };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  app.patch('/api/ssh-keys/:id', { schema: { params: S.id, body: body(['onHost'], { onHost: { type: 'boolean' } }) } }, async (req) => {
    const key = getKey(req.params.id);
    update('ssh_keys', key.id, { on_host: req.body.onHost ? 1 : 0 });
    await syncHostKeys();
    log(`SSH key ${key.name}: root access to this server ${req.body.onHost ? 'granted' : 'removed'}`, 'warning');
    return { ok: true };
  });

  app.delete('/api/ssh-keys/:id', { schema: { params: S.id } }, async (req) => {
    const key = getKey(req.params.id);
    exec('DELETE FROM ssh_keys WHERE id = ?', key.id);
    if (key.on_host) await syncHostKeys();
    log(`SSH key deleted: ${key.name}`);
    return { ok: true };
  });
}

export function registerSecurity(app) {
  registerFirewall(app);
  registerKeys(app);
}
