import crypto from 'node:crypto';
import net from 'node:net';
import { conflict } from './errors.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
/** Random password of unambiguous letters and digits, safe in SQL, env files and URLs. */
export const randomPassword = (length = 20) =>
  Array.from({ length }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');

/** A port is taken when this process cannot bind it. */
function portInUse(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(true));
    server.listen({ port, host: '0.0.0.0' }, () => server.close(() => resolve(false)));
  });
}

export async function freePort([from, to], taken) {
  for (let port = from; port <= to; port++) {
    if (!taken.has(port) && !(await portInUse(port))) return port;
  }
  throw conflict(`No free port left between ${from} and ${to}`);
}
export { portInUse };

/** Runs at most one operation per key; a second caller gets a clear 409 instead of a race. */
const busy = new Map();
export async function exclusive(key, label, fn) {
  if (busy.has(key)) throw conflict(`Another operation is still running: ${busy.get(key)}`);
  busy.set(key, label);
  try {
    return await fn();
  } finally {
    busy.delete(key);
  }
}
export const currentOperation = (key) => busy.get(key) || null;

/** Serialises async work, for config files that several requests may rewrite. */
export function createQueue() {
  let tail = Promise.resolve();
  return (fn) => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => {});
    return next;
  };
}
