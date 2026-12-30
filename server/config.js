import path from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const num = (key, fallback) => {
  const n = Number(env[key]);
  return env[key] && Number.isFinite(n) ? n : fallback;
};

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = env.HOSTDECK_DATA || '/var/lib/hostdeck';
const net = env.HOSTDECK_NET || '10.77'; // first two octets of the private VPS networks

export const config = {
  appDir,
  dataDir,
  version: '2.0.0',
  port: num('HOSTDECK_PORT', 8443),
  host: env.HOSTDECK_HOST || '0.0.0.0',
  tlsCert: env.HOSTDECK_TLS_CERT || '/etc/hostdeck/tls/cert.pem',
  tlsKey: env.HOSTDECK_TLS_KEY || '/etc/hostdeck/tls/key.pem',
  publicIp: env.HOSTDECK_PUBLIC_IP || '',

  // Private networks: LXC and QEMU guests share one bridge, Docker VPSes get their own.
  bridge: env.HOSTDECK_BRIDGE || 'br0',
  subnet: `${net}.0`,
  dockerNetwork: 'hostdeck',
  dockerBridge: 'hdbr-docker',
  dockerSubnet: `${net}.1`,
  dhcpHostsDir: env.HOSTDECK_DHCP_DIR || '/var/lib/hostdeck-net/dhcp-hosts',

  // Customer websites and Minecraft servers run in containers on a network of their own.
  serviceNetwork: 'hostdeck-services',
  serviceBridge: 'hdbr-svc',

  // Host port ranges handed out automatically.
  sshPorts: [22000, 22999],
  appPorts: [20000, 20999],
  nodePorts: [21000, 21999],
  minecraftPorts: [25565, 25999],
  customerPorts: [30000, 39999],

  incusPool: env.HOSTDECK_INCUS_POOL || 'hostdeck',
  vmDir: env.HOSTDECK_VM_DIR || '/var/lib/libvirt/images/hostdeck',
  allowEmulation: env.HOSTDECK_ALLOW_EMULATION === '1',

  webRoot: env.HOSTDECK_WEB_ROOT || '/srv/www',
  minecraftDir: env.HOSTDECK_MINECRAFT_DIR || '/srv/minecraft',
  sqliteDir: env.HOSTDECK_SQLITE_DIR || '/srv/sqlite',
  caddyDir: '/etc/caddy/hostdeck',
  caddyfile: '/etc/caddy/Caddyfile',
  siteScripts: '/etc/hostdeck/sites',
  appsDir: path.join(dataDir, 'apps'),
  backupsDir: path.join(dataDir, 'backups'),
  sessionHours: 12,
};
