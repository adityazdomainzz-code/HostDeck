import { useState } from 'react';
import { Logo } from '../App.jsx';
import { Button, Field, Notice } from '../components/ui.jsx';
import { post } from '../lib/api.js';

export function Login({ onLogin }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogin(await post('/login', { username, password }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-5 p-8">
        <Logo />
        <h1 className="text-xl font-semibold">Sign in to your server</h1>
        <Field label="Username"><input className="field" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required /></Field>
        <Field label="Password"><input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus required /></Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" busy={busy} className="w-full">Sign in</Button>
        <p className="text-[13px] text-muted">Lost the password? Run <code>sudo hostdeck reset-password</code> on the server.</p>
      </form>
    </main>
  );
}
