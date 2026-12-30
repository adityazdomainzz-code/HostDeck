import { mine, ownerId } from './access.js';
import { assertQuota } from './quota.js';
import { chmod, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { all, exec, get, insert, log } from './db.js';
import { config } from './config.js';
import { run, tryRun } from './lib/exec.js';
import { bad, conflict, notFound } from './lib/errors.js';
import { randomPassword } from './lib/util.js';
import { S, body } from './lib/validate.js';

// Names match [a-z][a-z0-9_]* and passwords are generated from letters and digits, so quoting is safe.
const mysql = (sql) => run('mariadb', ['--batch', '--skip-column-names'], { input: sql });
const psql = (sql) => run('runuser', ['-u', 'postgres', '--', 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql, cwd: '/' });
export const sqliteFile = (name) => path.join(config.sqliteDir, `${name}.db`);

const drivers = {
  mysql: {
    label: 'MySQL (MariaDB)', port: 3306,
    available: () => tryRun('mariadb-admin', ['ping'], { timeout: 5000 }),
    exists: async (name) => !!(await mysql(`SELECT 1 FROM information_schema.schemata WHERE schema_name='${name}'
      UNION SELECT 1 FROM mysql.global_priv WHERE user='${name}';`)).trim(),
    create: (name, password) => mysql(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4;
      CREATE USER '${name}'@'localhost' IDENTIFIED BY '${password}';
      GRANT ALL PRIVILEGES ON \`${name}\`.* TO '${name}'@'localhost';`),
    drop: (name) => mysql(`DROP DATABASE IF EXISTS \`${name}\`; DROP USER IF EXISTS '${name}'@'localhost';`),
    password: (name, password) => mysql(`ALTER USER '${name}'@'localhost' IDENTIFIED BY '${password}';`),
    sizes: async () => toSizes(await mysql('SELECT table_schema, SUM(data_length + index_length) FROM information_schema.tables GROUP BY table_schema;'), '\t'),
  },
  postgres: {
    label: 'PostgreSQL', port: 5432,
    available: () => tryRun('runuser', ['-u', 'postgres', '--', 'pg_isready', '-q'], { timeout: 5000, cwd: '/' }),
    exists: async (name) => !!(await psql(`SELECT 1 FROM pg_database WHERE datname='${name}' UNION SELECT 1 FROM pg_roles WHERE rolname='${name}';`)).trim(),
    create: async (name, password) => {
      await psql(`CREATE ROLE "${name}" LOGIN PASSWORD '${password}';`);
      await psql(`CREATE DATABASE "${name}" OWNER "${name}";`);
      await psql(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC;`);
    },
    drop: async (name) => {
      await psql(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE);`);
      await psql(`DROP ROLE IF EXISTS "${name}";`);
    },
    password: (name, password) => psql(`ALTER ROLE "${name}" PASSWORD '${password}';`),
    sizes: async () => toSizes(await psql('SELECT datname, pg_database_size(datname) FROM pg_database;'), '|'),
  },
  sqlite: {
    label: 'SQLite', port: null,
    available: async () => true,
    exists: (name) => stat(sqliteFile(name)).then(() => true, () => false),
    create: async (name) => {
      await mkdir(config.sqliteDir, { recursive: true });
      await chmod(config.sqliteDir, 0o2770);
      await run('chgrp', ['caddy', config.sqliteDir]);
      await run('sqlite3', [sqliteFile(name), 'PRAGMA journal_mode=WAL; VACUUM;']);
      // Websites run with group caddy, which is what lets their code open the file.
      await run('chgrp', ['caddy', sqliteFile(name)]);
      await chmod(sqliteFile(name), 0o660);
    },
    drop: async (name) => {
      for (const suffix of ['', '-wal', '-shm']) await rm(sqliteFile(name) + suffix, { force: true });
    },
    sizes: async () => new Map(await Promise.all(all("SELECT name FROM databases WHERE engine = 'sqlite'").map(async ({ name }) =>
      [name, (await stat(sqliteFile(name)).catch(() => null))?.size || 0]))),
  },
};

const toSizes = (text, separator) => new Map(text.split('\n').filter(Boolean).map((l) => {
  const [name, size] = l.split(separator);
  return [name, Number(size) || 0];
}));

export function getDatabase(id) {
  const row = get('SELECT * FROM databases WHERE id = ?', id);
  if (!row) throw notFound('Database');
  return row;
}

function connection(row, password) {
  const { port } = drivers[row.engine];
  if (!port) return { path: sqliteFile(row.name) };
  return { host: 'localhost', port, database: row.name, username: row.username, password };
}

export function registerDatabases(app) {
  app.get('/api/databases', async (req) => {
    const engines = await Promise.all(Object.entries(drivers).map(async ([id, d]) => {
      const ok = (await d.available()) !== null;
      return { id, label: d.label, port: d.port, ok, sizes: ok ? await d.sizes().catch(() => new Map()) : new Map() };
    }));
    const byId = new Map(engines.map((e) => [e.id, e]));
    return {
      engines: engines.filter((e) => !ownerId(req) || e.id === 'mysql').map(({ sizes, ...e }) => e),
      databases: mine(req, all('SELECT * FROM databases ORDER BY engine, name')).map((d) => ({
        ...d, owner: d.user_id ? get('SELECT username FROM users WHERE id = ?', d.user_id)?.username : null, size: byId.get(d.engine).sizes.get(d.name) || 0, path: d.engine === 'sqlite' ? sqliteFile(d.name) : null,
      })),
    };
  });

  app.post('/api/databases', {
    schema: { body: body(['engine', 'name'], {
      engine: { enum: Object.keys(drivers) }, name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,30}$' },
    }) },
  }, async (req) => {
    const { engine, name } = req.body;
    const owner = ownerId(req);
    if (owner && engine !== 'mysql') throw bad('Only MySQL databases are available for your account');
    assertQuota(owner, { databases: 1 });
    const driver = drivers[engine];
    if ((await driver.available()) === null) throw bad(`${driver.label} is not running on this server`);
    if (await driver.exists(name)) throw conflict(`"${name}" is already used by another database or user`);
    const password = randomPassword(24);
    try {
      await driver.create(name, password);
    } catch (err) {
      await driver.drop(name).catch(() => {});
      throw err;
    }
    try {
      assertQuota(owner, { databases: 1 }); // checked again, because creating took a moment
    } catch (err) {
      await driver.drop(name).catch(() => {});
      throw err;
    }
    const row = { user_id: owner, engine, name, username: driver.port ? name : '', created: Date.now() };
    const id = insert('databases', row);
    log(`Database ${name} created (${driver.label})`);
    return { id, connection: connection(row, password) };
  });

  app.post('/api/databases/:id/password', { schema: { params: S.id } }, async (req) => {
    const row = getDatabase(req.params.id);
    if (row.engine === 'sqlite') throw bad('SQLite databases have no password');
    const password = randomPassword(24);
    await drivers[row.engine].password(row.name, password);
    log(`Database ${row.name}: password changed`);
    return { connection: connection(row, password) };
  });

  app.delete('/api/databases/:id', { schema: { params: S.id } }, async (req) => {
    const row = getDatabase(req.params.id);
    await drivers[row.engine].drop(row.name);
    exec('DELETE FROM databases WHERE id = ?', row.id);
    log(`Database ${row.name} deleted`);
    return { ok: true };
  });
}
