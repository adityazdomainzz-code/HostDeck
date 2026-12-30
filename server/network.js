import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { all, get, insert, exec as sql, log } from './db.js';
import { config } from './config.js';
import { run, tryRun } from './lib/exec.js';
import { bad, conflict } from './lib/errors.js';
import { createQueue, freePort, portInUse } from './lib/util.js';

const queue = createQueue();
const { bridge, dockerBridge } = config;
const lan = `${config.subnet}.0/24`;
const dockerLan = `${config.dockerSubnet}.0/24`;

/** First unused address in the engine's private network, plus a MAC derived from it. */
export function allocateAddress(engine) {
  const prefix = engine === 'docker' ? config.dockerSubnet : config.subnet;
  const used = new Set(all('SELECT ip FROM vps').map((r) => r.ip));
  for (let host = 10; host < 250; host++) {
    const ip = `${prefix}.${host}`;
    if (used.has(ip)) continue;
    const mac = '52:54:00:' + ip.split('.').slice(1).map((o) => Number(o).toString(16).padStart(2, '0')).join(':');
    return { ip, mac };
  }
  throw conflict('The private network has no free addresses left');
}

const reserved = () => new Set([22, 80, 443, config.port, ...['SELECT port FROM apps', 'SELECT port FROM minecraft', 'SELECT port FROM sites WHERE port IS NOT NULL']
  .flatMap((sql) => all(sql).map((r) => r.port))]);
const usedPorts = () => new Set(all('SELECT host_port FROM forwards').map((r) => r.host_port));

export async function addForward(vpsId, { proto, hostPort, guestPort, note = '', range = config.sshPorts }) {
  if (hostPort) {
    if (reserved().has(hostPort)) throw bad(`Port ${hostPort} is used by the server itself`);
    if (get('SELECT 1 FROM forwards WHERE proto = ? AND host_port = ?', proto, hostPort)) {
      throw conflict(`Port ${hostPort}/${proto} is already forwarded`);
    }
    if (proto === 'tcp' && await portInUse(hostPort)) throw conflict(`Port ${hostPort} is in use on the server`);
  } else {
    hostPort = await freePort(range, usedPorts());
  }
  insert('forwards', { vps_id: vpsId, proto, host_port: hostPort, guest_port: guestPort, note });
  return hostPort;
}

/** Guests reach the internet, but not other private networks: app databases, the provider's LAN or its metadata service. */
const keepPrivate = (br) => [
  ...['udp', 'tcp'].map((proto) => `-A HOSTDECK-FWD -i ${br} -p ${proto} --dport 53 -j ACCEPT`),
  ...['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16'].map((net) => `-A HOSTDECK-FWD -i ${br} -d ${net} -j DROP`),
];

/** iptables-restore input. Only our own chains are listed, so other rules stay untouched. */
export function buildRules(forwards) {
  const dnat = forwards.map((f) =>
    `-A HOSTDECK-DNAT -p ${f.proto} --dport ${f.host_port} -j DNAT --to-destination ${f.ip}:${f.guest_port}`);
  const forward = [bridge, dockerBridge].flatMap((br) => [
    `-A HOSTDECK-FWD -i ${br} -m conntrack --ctstate ESTABLISHED,RELATED,DNAT -j ACCEPT`,
    ...keepPrivate(br),
    `-A HOSTDECK-FWD -i ${br} -j ACCEPT`,
    `-A HOSTDECK-FWD -o ${br} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`,
    `-A HOSTDECK-FWD -o ${br} -m conntrack --ctstate DNAT -j ACCEPT`,
  ]);
  return [
    '*nat',
    ':HOSTDECK-DNAT - [0:0]',
    ':HOSTDECK-SNAT - [0:0]',
    ...dnat,
    `-A HOSTDECK-SNAT -s ${lan} ! -d ${lan} -j MASQUERADE`,
    // Lets a guest reach another guest through the server's public address.
    `-A HOSTDECK-SNAT -s ${lan} -d ${lan} -m conntrack --ctstate DNAT -j MASQUERADE`,
    `-A HOSTDECK-SNAT -s ${dockerLan} -d ${dockerLan} -m conntrack --ctstate DNAT -j MASQUERADE`,
    'COMMIT',
    '*filter',
    ':HOSTDECK-FWD - [0:0]',
    ':HOSTDECK-IN - [0:0]',
    ...forward,
    `-A HOSTDECK-FWD -i ${config.serviceBridge} -m conntrack --ctstate ESTABLISHED,RELATED,DNAT -j RETURN`,
    ...keepPrivate(config.serviceBridge),
    `-A HOSTDECK-IN -i ${bridge} -p udp -m multiport --dports 53,67 -j ACCEPT`,
    `-A HOSTDECK-IN -i ${bridge} -p tcp --dport 53 -j ACCEPT`,
    'COMMIT',
    '',
  ].join('\n');
}

const JUMPS = [
  ['nat', 'PREROUTING', ['-m', 'addrtype', '--dst-type', 'LOCAL', '-j', 'HOSTDECK-DNAT']],
  ['nat', 'OUTPUT', ['!', '-d', '127.0.0.0/8', '-m', 'addrtype', '--dst-type', 'LOCAL', '-j', 'HOSTDECK-DNAT']],
  ['nat', 'POSTROUTING', ['-j', 'HOSTDECK-SNAT']],
  ['filter', 'FORWARD', ['-j', 'HOSTDECK-FWD']],
  ['filter', 'INPUT', ['-j', 'HOSTDECK-IN']],
];

/** Docker and UFW also insert rules at the top, so ours are moved back to first place if needed. */
async function ensureJump(table, chain, rule) {
  const listing = await run('iptables', ['-w', '10', '-t', table, '-S', chain]);
  const rules = listing.split('\n').filter((l) => l.startsWith('-A'));
  const target = rule.at(-1);
  if (rules[0]?.endsWith(`-j ${target}`)) return;
  await run('iptables', ['-w', '10', '-t', table, '-I', chain, '1', ...rule]);
  for (let i = rules.filter((l) => l.endsWith(`-j ${target}`)).length; i > 0; i--) {
    // The first match is the rule just inserted; delete the older copies below it by position.
    const now = (await run('iptables', ['-w', '10', '-t', table, '-S', chain])).split('\n').filter((l) => l.startsWith('-A'));
    const position = now.findLastIndex((l) => l.endsWith(`-j ${target}`)) + 1;
    if (position > 1) await run('iptables', ['-w', '10', '-t', table, '-D', chain, String(position)]);
  }
}

async function syncDhcp() {
  await mkdir(config.dhcpHostsDir, { recursive: true });
  const guests = all("SELECT name, ip, mac FROM vps WHERE engine <> 'docker'");
  const wanted = new Map(guests.map((g) => [g.name, `${g.mac},${g.ip},${g.name},infinite\n`]));
  let removed = false;
  for (const file of await readdir(config.dhcpHostsDir)) {
    if (!wanted.has(file)) {
      await rm(path.join(config.dhcpHostsDir, file));
      removed = true;
    }
  }
  for (const [name, line] of wanted) {
    const file = path.join(config.dhcpHostsDir, name);
    if (await readFile(file, 'utf8').catch(() => '') !== line) await writeFile(file, line, { mode: 0o644 });
  }
  // dnsmasq picks up new files by itself but only forgets deleted ones after a restart.
  if (removed) await tryRun('systemctl', ['restart', 'hostdeck-dhcp.service']);
}

export const syncNetwork = () => queue(async () => {
  const forwards = all('SELECT f.*, v.ip FROM forwards f JOIN vps v ON v.id = f.vps_id ORDER BY f.id');
  await syncDhcp();
  await run('iptables-restore', ['-w', '10', '--noflush'], { input: buildRules(forwards) });
  for (const jump of JUMPS) await ensureJump(...jump);
});

export async function removeForward(vpsId, id) {
  sql('DELETE FROM forwards WHERE id = ? AND vps_id = ?', id, vpsId);
  await syncNetwork();
}

/** Keeps the rules in place when Docker or UFW reload the firewall. */
export function startNetworkGuard() {
  let lastError = '';
  const tick = () => syncNetwork().then(() => { lastError = ''; }, (err) => {
    if (err.message !== lastError) log(`VPS network: ${err.message}`, 'error');
    lastError = err.message;
  });
  tick();
  setInterval(tick, 60_000).unref();
}
