import { all, get } from './db.js';
import { APP_MEMORY } from './catalog.js';
import { HttpError } from './lib/errors.js';

const LIMITS = {
  vps: ['max_vps', 'VPS'], sites: ['max_sites', 'websites'], minecraft: ['max_minecraft', 'Minecraft servers'], apps: ['max_apps', 'apps'],
  databases: ['max_databases', 'databases'], backups: ['max_backups', 'backups'],
  vcpus: ['vcpus', 'CPU cores'], memoryMb: ['memory_mb', 'MB of memory'], diskGb: ['disk_gb', 'GB of storage'],
};

export const planOf = (userId) => get('SELECT p.* FROM users u JOIN plans p ON p.id = u.plan_id WHERE u.id = ?', userId) || null;

export function usage(userId) {
  const count = (table) => get(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, userId).n;
  const sizes = all(`SELECT vcpus, memory_mb, disk_gb FROM vps WHERE user_id = ?
    UNION ALL SELECT vcpus, memory_mb, disk_gb FROM minecraft WHERE user_id = ?`, userId, userId);
  const sum = (key) => sizes.reduce((total, row) => total + row[key], 0);
  const appMemory = all('SELECT type FROM apps WHERE user_id = ?', userId).reduce((total, a) => total + APP_MEMORY[a.type], 0);
  return {
    vps: count('vps'), sites: count('sites'), minecraft: count('minecraft'), apps: count('apps'),
    databases: count('databases'),
    backups: get('SELECT COUNT(*) AS n FROM backups WHERE user_id = ? AND scheduled = 0', userId).n, // daily copies are extra
    vcpus: sum('vcpus'), memoryMb: sum('memory_mb') + appMemory, diskGb: sum('disk_gb'),
  };
}

/** Call this right before inserting the row, without awaiting in between, so two requests cannot both pass. */
export function assertQuota(userId, wanted) {
  if (!userId) return; // the administrator has no limits
  const plan = planOf(userId);
  if (!plan) throw new HttpError(403, 'Your account has no plan yet. Ask us to activate one, then try again.');
  const used = usage(userId);
  for (const [key, amount] of Object.entries(wanted)) {
    const [column, label] = LIMITS[key];
    if (amount > 0 && used[key] + amount > plan[column]) {
      throw new HttpError(403, `Your ${plan.name} plan includes ${plan[column]} ${label}, and ${used[key]} are in use. This needs ${amount} more.`);
    }
  }
}
