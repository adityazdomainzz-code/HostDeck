import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
const file = path.join(config.dataDir, 'hostdeck.db');
export const db = new DatabaseSync(file);
chmodSync(file, 0o600);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS vps (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
    engine TEXT NOT NULL CHECK (engine IN ('docker','lxc','qemu')), os TEXT NOT NULL,
    vcpus INTEGER NOT NULL, memory_mb INTEGER NOT NULL, disk_gb INTEGER NOT NULL,
    ip TEXT NOT NULL UNIQUE, mac TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'provisioning', progress TEXT, error TEXT,
    disk_enforced INTEGER NOT NULL DEFAULT 1, key_only INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS forwards (
    id INTEGER PRIMARY KEY, vps_id INTEGER NOT NULL REFERENCES vps(id) ON DELETE CASCADE,
    proto TEXT NOT NULL CHECK (proto IN ('tcp','udp')), host_port INTEGER NOT NULL,
    guest_port INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', UNIQUE (proto, host_port)
  );
  CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY, vps_id INTEGER NOT NULL REFERENCES vps(id) ON DELETE CASCADE,
    name TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE (vps_id, name)
  );

  CREATE TABLE IF NOT EXISTS apps (
    id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
    port INTEGER NOT NULL UNIQUE, public INTEGER NOT NULL, url TEXT NOT NULL,
    credentials TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'installing',
    error TEXT, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sites (
    id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
    ssl TEXT NOT NULL DEFAULT 'auto', www INTEGER NOT NULL DEFAULT 1,
    target TEXT NOT NULL DEFAULT '', php_version TEXT NOT NULL DEFAULT '',
    start_command TEXT NOT NULL DEFAULT '', port INTEGER UNIQUE,
    redirects TEXT NOT NULL DEFAULT '[]',
    app_id INTEGER REFERENCES apps(id) ON DELETE SET NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS databases (
    id INTEGER PRIMARY KEY, engine TEXT NOT NULL, name TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, UNIQUE (engine, name)
  );
  CREATE TABLE IF NOT EXISTS ssh_keys (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL UNIQUE,
    fingerprint TEXT NOT NULL, on_host INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS backups (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref_id INTEGER NOT NULL,
    label TEXT NOT NULL, file TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running', error TEXT,
    scheduled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL
  );
`);

// Version 2 adds customer accounts. Rows without an owner belong to the administrator.
const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
function addColumn(table, name, definition) {
  if (columns(table).includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  return true;
}
db.exec(`
  CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, price TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0,
    max_vps INTEGER NOT NULL, max_sites INTEGER NOT NULL, max_minecraft INTEGER NOT NULL, max_apps INTEGER NOT NULL,
    max_databases INTEGER NOT NULL, max_backups INTEGER NOT NULL,
    vcpus INTEGER NOT NULL, memory_mb INTEGER NOT NULL, disk_gb INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS minecraft (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id), name TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL, version TEXT NOT NULL, java INTEGER NOT NULL, vcpus INTEGER NOT NULL, memory_mb INTEGER NOT NULL,
    disk_gb INTEGER NOT NULL, port INTEGER NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'provisioning',
    progress TEXT, error TEXT, created INTEGER NOT NULL
  );
`);
// Every account that existed before version 2 was an administrator.
if (addColumn('users', 'role', "TEXT NOT NULL DEFAULT 'customer'")) db.exec("UPDATE users SET role = 'admin'");
addColumn('users', 'email', "TEXT NOT NULL DEFAULT ''");
addColumn('users', 'plan_id', 'INTEGER REFERENCES plans(id)');
addColumn('users', 'blocked', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'created', 'INTEGER NOT NULL DEFAULT 0');
for (const table of ['vps', 'sites', 'apps', 'databases', 'ssh_keys', 'backups']) addColumn(table, 'user_id', 'INTEGER REFERENCES users(id)');
addColumn('sites', 'options', "TEXT NOT NULL DEFAULT '{}'");
if (!db.prepare('SELECT 1 FROM plans').get()) {
  const add = db.prepare(`INSERT INTO plans (position, name, max_vps, max_sites, max_minecraft, max_apps, max_databases, max_backups, vcpus, memory_mb, disk_gb)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  add.run(1, 'Titanium', 1, 1, 1, 1, 1, 2, 1, 2048, 20);
  add.run(2, 'Platinum', 2, 3, 1, 2, 3, 4, 2, 4096, 40);
  add.run(3, 'Vibranium', 3, 10, 2, 4, 10, 8, 4, 8192, 80);
  add.run(4, 'Adamantium', 5, 25, 4, 8, 25, 15, 6, 16384, 160);
}

const cache = new Map();
const prepare = (sql) => {
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
  return cache.get(sql);
};
export const all = (sql, ...params) => prepare(sql).all(...params);
export const get = (sql, ...params) => prepare(sql).get(...params);
export const exec = (sql, ...params) => prepare(sql).run(...params);

/** Insert an object as a row and return its id. Column names come from code, never from requests. */
export function insert(table, row) {
  const cols = Object.keys(row);
  const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  return Number(exec(sql, ...Object.values(row)).lastInsertRowid);
}
export function update(table, id, row) {
  const sets = Object.keys(row).map((c) => `${c} = ?`).join(', ');
  exec(`UPDATE ${table} SET ${sets} WHERE id = ?`, ...Object.values(row), id);
}

export const getSetting = (key, fallback = null) => {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? JSON.parse(row.value) : fallback;
};
export const setSetting = (key, value) =>
  exec('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value));

export function log(message, level = 'info') {
  exec('INSERT INTO activity (at, level, message) VALUES (?, ?, ?)', Date.now(), level, message);
  exec('DELETE FROM activity WHERE id <= (SELECT MAX(id) - 1000 FROM activity)');
  console.log(`[${level}] ${message}`);
}
