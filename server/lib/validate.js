import { bad } from './errors.js';

// JSON-schema fragments shared by the route definitions.
export const S = {
  id: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
  vpsName: { type: 'string', pattern: '^[a-z](?:[a-z0-9-]{0,28}[a-z0-9])$' },
  label: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$' },
  port: { type: 'integer', minimum: 1, maximum: 65535 },
  domain: { type: 'string', maxLength: 253, pattern: '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$' },
};
export const body = (required, properties) => ({
  type: 'object', required, properties, additionalProperties: false,
});

export function checkPassword(password) {
  if (password.length < 10) throw bad('Use a root password of at least 10 characters');
  if (!/^[\x21-\x7e]{10,128}$/.test(password)) throw bad('The password may only contain letters, digits and symbols, without spaces');
}
