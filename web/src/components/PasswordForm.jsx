import { useState } from 'react';
import { post } from '../lib/api.js';
import { useSession } from '../lib/session.js';
import { Button, Field, useAction } from './ui.jsx';

export function PasswordForm() {
  const { user } = useSession();
  const least = user.role === 'admin' ? 12 : 10;
  const [form, setForm] = useState({ current: '', next: '' });
  const [busy, run] = useAction();
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run('password', async () => { await post('/password', form); setForm({ current: '', next: '' }); }, 'Password changed. Other sessions were signed out.'); }}>
      <input type="text" name="username" autoComplete="username" value={user.username} readOnly hidden />
      <Field label="Current password"><input className="field" type="password" autoComplete="current-password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} required /></Field>
      <Field label="New password" hint={`At least ${least} characters.`}><input className="field" type="password" autoComplete="new-password" minLength={least} value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} required /></Field>
      <Button type="submit" busy={busy === 'password'}>Change password</Button>
    </form>
  );
}
