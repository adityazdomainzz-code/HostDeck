import { readFileSync } from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { registerApps, startApps } from './apps.js';
import { registerAuth } from './auth.js';
import { registerBackups, startBackups } from './backups.js';
import { registerDatabases } from './databases.js';
import { registerFiles } from './files.js';
import { registerMinecraft, startMinecraft } from './minecraft.js';
import { startNetworkGuard } from './network.js';
import { registerSecurity } from './security.js';
import { registerSettings } from './settings.js';
import { registerSites } from './sites.js';
import { registerSpaces } from './space.js';
import { registerTelemetry, startTelemetry } from './telemetry.js';
import { registerTerminal } from './terminal.js';
import { registerUsers } from './users.js';
import { registerVps, startVpsMonitor } from './vps.js';

const app = Fastify({
  https: { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) },
  trustProxy: '127.0.0.1', // only the local web server may pass on a visitor's address
  requestTimeout: 0, // uploads and restores can take a long time
  bodyLimit: 1 << 20,
});

app.addHook('onSend', async (req, reply) => {
  reply.headers({
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
});

app.setErrorHandler((err, req, reply) => {
  const status = err.statusCode || 500;
  if (err.validation) {
    const field = err.validation[0].instancePath.split('/').filter(Boolean).join(' ') || err.validation[0].params?.missingProperty || 'input';
    return reply.code(400).send({ error: `Please check the field "${field}": it ${err.validation[0].message}` });
  }
  if (status >= 500) console.error(`${req.method} ${req.url.split('?')[0]}:`, err);
  const visible = status < 500 || err.expose;
  return reply.code(status).send({ error: visible ? err.message : 'Something went wrong on the server. See: journalctl -u hostdeck' });
});

registerAuth(app);
for (const register of [registerTelemetry, registerUsers, registerVps, registerMinecraft, registerSites, registerSpaces, registerApps, registerDatabases, registerFiles, registerSecurity, registerBackups, registerSettings]) {
  register(app);
}

await app.register(fastifyStatic, { root: path.join(config.appDir, 'dist') });
app.setNotFoundHandler((req, reply) => {
  if (/^\/(api|assets)\//.test(req.url) || req.method !== 'GET') return reply.code(404).send({ error: 'Not found' });
  return reply.sendFile('index.html'); // the browser app handles its own routes
});

registerTerminal(app.server);
startTelemetry();
startNetworkGuard();
startVpsMonitor();
startApps();
startMinecraft();
startBackups();

await app.listen({ port: config.port, host: config.host });
console.log(`HostDeck ${config.version} is listening on port ${config.port}`);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    setTimeout(() => process.exit(0), 3000).unref();
    app.close().then(() => process.exit(0));
  });
}
