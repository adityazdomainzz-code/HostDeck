import os from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { get } from './db.js';
import { config } from './config.js';

const HISTORY = 360; // 30 minutes at one sample per 5 seconds
const history = [];
let previous = null;
let current = null;

const read = (file) => readFile(file, 'utf8');

export function parseCpu(text) {
  const fields = text.split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
  return { idle: fields[3] + fields[4], total: fields.reduce((a, b) => a + b, 0) };
}
export function parseMemory(text) {
  const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1] || 0) * 1024;
  return { total: kb('MemTotal'), used: kb('MemTotal') - kb('MemAvailable'), swapTotal: kb('SwapTotal'), swapUsed: kb('SwapTotal') - kb('SwapFree') };
}
/** Sums physical and cloud network cards; bridges and guest interfaces would count traffic twice. */
export function parseNetwork(text) {
  let rx = 0;
  let tx = 0;
  for (const line of text.split('\n').slice(2)) {
    const [name, data] = line.split(':').map((s) => s.trim());
    if (!data || !/^(en|eth|wl|ww|bond)/.test(name) || /[.@]/.test(name)) continue;
    const f = data.split(/\s+/).map(Number);
    rx += f[0];
    tx += f[8];
  }
  return { rx, tx };
}

async function sample() {
  const [stat, mem, net, fs] = await Promise.all([
    read('/proc/stat'), read('/proc/meminfo'), read('/proc/net/dev'), statfs('/'),
  ]);
  const at = Date.now();
  const cpu = parseCpu(stat);
  const memory = parseMemory(mem);
  const { rx, tx } = parseNetwork(net);
  const seconds = previous ? (at - previous.at) / 1000 : 0;
  const busy = previous && cpu.total > previous.cpu.total
    ? 100 * (1 - (cpu.idle - previous.cpu.idle) / (cpu.total - previous.cpu.total)) : 0;
  current = {
    at,
    cpu: Math.round(Math.max(0, busy) * 10) / 10,
    memory,
    disk: { total: fs.blocks * fs.bsize, used: (fs.blocks - fs.bfree) * fs.bsize },
    rx: seconds ? Math.max(0, Math.round((rx - previous.rx) / seconds)) : 0,
    tx: seconds ? Math.max(0, Math.round((tx - previous.tx) / seconds)) : 0,
  };
  if (previous) {
    history.push({ at, cpu: current.cpu, memory: memory.used, rx: current.rx, tx: current.tx });
    if (history.length > HISTORY) history.shift();
  }
  previous = { at, cpu, rx, tx };
}

export function startTelemetry() {
  const tick = () => sample().catch((err) => console.error('telemetry:', err.message));
  tick();
  setInterval(tick, 5000).unref();
}

const count = (table) => get(`SELECT COUNT(*) AS n FROM ${table}`).n;

export function registerTelemetry(app) {
  app.get('/api/host', async () => ({
    ...current,
    history,
    hostname: os.hostname(),
    publicIp: config.publicIp,
    uptime: os.uptime(),
    load: os.loadavg(),
    cores: os.cpus().length,
    cpuModel: os.cpus()[0]?.model,
    kernel: os.release(),
    version: config.version,
    counts: { vps: count('vps'), sites: count('sites'), apps: count('apps'), databases: count('databases'), minecraft: count('minecraft'), users: get("SELECT COUNT(*) AS n FROM users WHERE role = 'customer'").n },
  }));
}
