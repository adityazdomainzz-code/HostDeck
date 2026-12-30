import { getSetting, log, setSetting } from './db.js';
import { conflict } from './lib/errors.js';
import { exclusive } from './lib/util.js';
import { S, body } from './lib/validate.js';
import { all } from './db.js';
import { applyCaddy } from './webserver.js';

const DEFAULTS = {
  acmeEmail: '', panelDomain: '', notifyWebhooks: false,
  signup: true, customerEngines: ['lxc', 'qemu'], brand: 'HostDeck', supportLink: '',
};

export function registerSettings(app) {
  const read = () => Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, getSetting(k, v)]));
  app.get('/api/settings', async () => read());

  app.patch('/api/settings', {
    schema: { body: body([], {
      acmeEmail: { anyOf: [{ const: '' }, { type: 'string', maxLength: 200, pattern: '^[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+$' }] },
      panelDomain: { anyOf: [{ const: '' }, S.domain] },
      notifyWebhooks: { type: 'boolean' },
      signup: { type: 'boolean' },
      customerEngines: { type: 'array', uniqueItems: true, maxItems: 3, items: { enum: ['docker', 'lxc', 'qemu'] } },
      brand: { type: 'string', pattern: '^[^<>\\x00-\\x1f]{1,40}$' },
      supportLink: { anyOf: [{ const: '' }, { type: 'string', maxLength: 300, pattern: '^(https://[^\\s"<>]+|mailto:[^\\s"<>]+)$' }] },
    }) },
  }, async (req) => exclusive('sites', 'Changing settings', async () => {
    const before = read();
    const { panelDomain } = req.body;
    if (panelDomain && all('SELECT domain FROM sites').some((s) => s.domain === panelDomain)) {
      throw conflict('This domain is already used by a website');
    }
    for (const [key, value] of Object.entries(req.body)) setSetting(key, value);
    if ('acmeEmail' in req.body || 'panelDomain' in req.body) {
      try {
        await applyCaddy();
      } catch (err) {
        for (const [key, value] of Object.entries(before)) setSetting(key, value);
        throw err;
      }
      log('Panel settings changed');
    }
    return read();
  }));
}
