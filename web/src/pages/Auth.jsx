import { useEffect, useId, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { Button, Notice, cx } from '../components/ui.jsx';
import { post, useApi } from '../lib/api.js';
import { useSession } from '../lib/session.js';

const startPage = (user) => (user.role === 'admin' ? '/admin' : '/dashboard');

/** Input with a label that moves out of the way, on the frosted card. */
function Input({ label, hint, type = 'text', ...props }) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  const secret = type === 'password';
  return (
    <div>
      <div className="relative">
        <input id={id} aria-describedby={hint && `${id}-hint`} {...props} type={secret && visible ? 'text' : type} placeholder=" "
          className={cx('peer h-14 w-full rounded-xl border border-white/30 bg-night/45 px-4 pt-5 text-white outline-none transition focus:border-white focus:bg-night/70', secret && 'pr-12')} />
        <label htmlFor={id} className="pointer-events-none absolute top-1.5 left-4 text-xs text-white/80 transition-all peer-placeholder-shown:top-4 peer-placeholder-shown:text-[15px] peer-focus:top-1.5 peer-focus:text-xs">{label}</label>
        {secret && <button type="button" className="absolute top-2.5 right-2 grid size-9 place-items-center rounded-lg text-white/80 hover:text-white" aria-label={visible ? 'Hide password' : 'Show password'} aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button>}
      </div>
      {hint && <p id={`${id}-hint`} className="mt-1.5 text-[13px] text-white/75">{hint}</p>}
    </div>
  );
}

function AuthPage({ title, submitLabel, submit, children, footer }) {
  const { user, setUser } = useSession();
  const location = useLocation();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = `${title} · HostDeck`; }, [title]);
  if (user) return <Navigate to={location.state?.from || startPage(user)} replace />;
  const run = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setUser(await submit());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-[radial-gradient(circle_at_center,rgb(15_8_38/.72),rgb(15_8_38/.15)_60%)] px-4 py-10">
      <Link to="/" className="page-in mb-8 flex flex-col items-center gap-3 text-3xl font-bold"><img src="/favicon.svg" alt="" className="size-20 drop-shadow-[0_12px_40px_rgb(103_61_230/.9)]" />HostDeck</Link>
      <form onSubmit={run} key={title} className="page-in w-full max-w-[25rem] space-y-4 rounded-3xl border border-white/20 bg-[#1d1240]/65 p-7 shadow-[0_30px_90px_-20px_rgb(0_0_0/.8)] backdrop-blur-2xl">
        <h1 className="pb-1 text-center text-xl font-semibold">{title}</h1>
        {children}
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" busy={busy} className="group h-12 w-full rounded-xl!">{submitLabel}<ArrowRight size={17} className="transition-transform group-hover:translate-x-1" aria-hidden /></Button>
      </form>
      <div className="page-in mt-6 text-center text-white/90 [text-shadow:0_1px_12px_#0f0826]">{footer}</div>
    </main>
  );
}
const link = 'font-semibold text-white underline underline-offset-4';

export function Login() {
  const [form, setForm] = useState({ username: '', password: '' });
  const { data: site } = useApi('/public');
  return (
    <AuthPage title="Sign in" submitLabel="Sign in" submit={() => post('/login', form)} footer={<>
      {site?.signup && <p>New here? <Link to="/signup" className={link}>Create an account</Link></p>}
      <p className="mt-2 text-sm text-white/80">Forgot your password? {site?.supportLink ? <a href={site.supportLink} target="_blank" rel="noreferrer" className={link}>Contact us</a> : 'Ask the operator of this server for a new one.'}</p>
    </>}>
      <Input label="Username" name="username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="username" autoCapitalize="none" autoFocus required />
      <Input label="Password" name="password" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required />
    </AuthPage>
  );
}

export function Signup() {
  const [form, setForm] = useState({ username: '', email: '', password: '' });
  const { data: site } = useApi('/public');
  const set = (key) => (e) => setForm({ ...form, [key]: key === 'password' ? e.target.value : e.target.value.trim().toLowerCase() });
  if (site && !site.signup) return <Navigate to="/login" replace />;
  return (
    <AuthPage title="Create your account" submitLabel="Create account" submit={() => post('/signup', form)} footer={<p>Already have an account? <Link to="/login" className={link}>Sign in</Link></p>}>
      <Input label="Username" name="username" hint="3 to 20 lowercase letters and digits, starting with a letter." value={form.username} onChange={set('username')} pattern="[a-z][a-z0-9]{2,19}" autoComplete="username" autoCapitalize="none" autoFocus required />
      <Input label="Email" name="email" type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
      <Input label="Password" name="password" type="password" hint="At least 10 characters." value={form.password} onChange={set('password')} minLength={10} autoComplete="new-password" required />
    </AuthPage>
  );
}
