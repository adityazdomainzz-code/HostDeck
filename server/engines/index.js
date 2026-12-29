import * as docker from './docker.js';
import * as lxc from './lxc.js';
import * as qemu from './qemu.js';

export const engines = { docker, lxc, qemu };

let cache = { at: 0, value: null };
export async function engineStatus() {
  if (Date.now() - cache.at > 15_000) {
    const entries = await Promise.all(Object.entries(engines).map(async ([id, e]) => [id, await e.available()]));
    cache = { at: Date.now(), value: Object.fromEntries(entries) };
  }
  return cache.value;
}
