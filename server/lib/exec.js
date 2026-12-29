import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';

export class CommandError extends Error {
  constructor(cmd, code, stderr) {
    const detail = stderr.trim().split('\n').slice(-4).join(' ').slice(0, 600);
    super(`${cmd} failed: ${detail || `exit code ${code}`}`);
    this.code = code;
    this.stderr = stderr;
    this.statusCode = 500;
    this.expose = true;
  }
}

/**
 * Run a program without a shell, so arguments can never be interpreted as commands.
 * Secrets go through `input` (stdin) because arguments are visible in the process list.
 */
export function run(cmd, args = [], { input, timeout = 60_000, env, cwd, maxOutput = 16 << 20 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, LC_ALL: 'C.UTF-8', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    let size = 0;
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, timeout);

    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxOutput) out.push(chunk);
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-16384); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new CommandError(cmd, -1, err.code === 'ENOENT' ? `${cmd} is not installed` : err.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString('utf8');
      if (timedOut) reject(new CommandError(cmd, code, `timed out after ${Math.round(timeout / 1000)}s`));
      else if (code !== 0) reject(new CommandError(cmd, code, stderr || stdout));
      else resolve(stdout);
    });
    child.stdin.on('error', () => {}); // the program may exit before reading its input
    child.stdin.end(input ?? '');
  });
}

/** Like run(), but resolves to null when the command fails. */
export const tryRun = (cmd, args, opts) => run(cmd, args, opts).catch(() => null);

export async function hasCommand(name) {
  const dirs = (process.env.PATH || '').split(':').concat('/usr/sbin', '/sbin');
  for (const dir of dirs) {
    try {
      await access(path.join(dir, name), constants.X_OK);
      return true;
    } catch { /* keep looking */ }
  }
  return false;
}
