#!/usr/bin/env node
import { randomPassword } from '../server/lib/util.js';

const command = process.argv[2];
if (command === 'reset-password') {
  const { setAdminPassword } = await import('../server/auth.js');
  const password = randomPassword(20);
  await setAdminPassword(password);
  console.log(password);
  process.exit(0);
}
console.log('Usage: hostdeck reset-password\n\nCreates a new password for the "admin" user, signs out every session and prints the password.');
process.exit(command ? 1 : 0);
