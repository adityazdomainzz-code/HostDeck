import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, Check, Cloud, Code, Gamepad2, Globe, Menu, Newspaper, PenTool, Server, X } from 'lucide-react';
import { Logo } from '../components/Shell.jsx';
import { IconButton, Loading, Notice, cx } from '../components/ui.jsx';
import { useApi } from '../lib/api.js';
import { megabytes } from '../lib/format.js';
import { useSession } from '../lib/session.js';
import consoleShot from '../shots/minecraft.webp';
import terminalShot from '../shots/terminal.webp';
import filesShot from '../shots/website.webp';

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const cores = (p) => many(p.vcpus, 'processor core');
const memory = (p) => `${megabytes(p.memory_mb)} memory`;
const storage = (p) => `${p.disk_gb} GB storage`;
const backups = (p) => many(p.max_backups, 'backup');
/** What a plan means for each service: the headline and the lines below it. */
const SERVICES = [
  ['vps', Server, 'VPS', 'A Linux server of your own with root access, snapshots and a terminal in the browser.', (p) => many(p.max_vps, 'VPS', 'VPS'), (p) => [cores(p), memory(p), storage(p), 'Ubuntu, Debian, Alpine or CentOS', backups(p)]],
  ['website', Globe, 'Website', 'Your domain with free HTTPS, a file manager, PHP and MySQL.', (p) => many(p.max_sites, 'website'), (p) => [storage(p), many(p.max_databases, 'MySQL database'), 'Free HTTPS certificate', 'Visitor statistics', backups(p)]],
  ['minecraft', Gamepad2, 'Minecraft', 'Paper or Vanilla in the version you like, with a live console and plugins.', (p) => many(p.max_minecraft, 'game server'), (p) => [memory(p), cores(p), storage(p), 'Plugins and full file access', backups(p)]],
  ['wordpress', PenTool, 'WordPress', 'Installed with one click, with its own database.', (p) => many(p.max_apps, 'WordPress site'), (p) => [memory(p), 'Own MySQL database', 'Free HTTPS certificate', backups(p)]],
  ['node', Code, 'Node.js', 'Upload your app, set the start command, and it runs behind HTTPS.', (p) => many(p.max_sites, 'Node.js app'), (p) => [storage(p), 'Logs and restart in the panel', 'npm install with one click', many(p.max_databases, 'MySQL database'), backups(p)]],
  ['nextcloud', Cloud, 'Nextcloud', 'Your own cloud for files, photos and calendars.', (p) => many(p.max_apps, 'Nextcloud', 'Nextclouds'), (p) => [memory(p), 'Works with the Nextcloud apps', 'Free HTTPS certificate', backups(p)]],
  ['ghost', Newspaper, 'Ghost', 'A fast blog with newsletters and members.', (p) => many(p.max_apps, 'Ghost blog'), (p) => [memory(p), 'Own MySQL database', 'Free HTTPS certificate', backups(p)]],
];

const SHOTS = [
  [terminalShot, 'A terminal that is already signed in', 'Open your VPS and type. No SSH client, no key file, no password. When you prefer your own tools, SSH is there as well.', 'Terminal page of a VPS'],
  [consoleShot, 'Run your Minecraft world from one page', 'Watch the console live, send commands, manage the whitelist, drop in plugins and roll back to a backup when a creeper wins.', 'Console page of a Minecraft server'],
  [filesShot, 'Edit your website in the browser', 'Upload a zip, unpack it, change a file and save. PHP, Node.js and MySQL are ready when you need them, and HTTPS sets itself up.', 'File manager of a website'],
];

function Nav() {
  const { user } = useSession();
  const { data: site } = useApi('/public');
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setSolid(window.scrollY > 40);
    check();
    window.addEventListener('scroll', check, { passive: true });
    return () => window.removeEventListener('scroll', check);
  }, []);
  const links = <>
    <a href="#plans" onClick={() => setOpen(false)} className="font-medium text-white/90 hover:text-white">Services and plans</a>
    <a href="#panel" onClick={() => setOpen(false)} className="font-medium text-white/90 hover:text-white">The panel</a>
    <a href="#start" onClick={() => setOpen(false)} className="font-medium text-white/90 hover:text-white">How to start</a>
  </>;
  const account = user
    ? <Link to={user.role === 'admin' ? '/admin' : '/dashboard'} className="cta px-5">Open dashboard</Link>
    : <><Link to="/login" className="font-medium text-white hover:underline">Sign in</Link>{site?.signup !== false && <Link to="/signup" className="cta px-5">Create account</Link>}</>;
  return (
    <header className={cx('fixed inset-x-0 top-0 z-30 transition-colors duration-300', solid || open ? 'bg-night/85 backdrop-blur-xl' : '')}>
      <div className="mx-auto flex h-18 max-w-7xl items-center gap-8 px-5 sm:px-8">
        <Link to="/" aria-label="HostDeck homepage"><Logo light /></Link>
        <nav className="hidden flex-1 gap-7 md:flex" aria-label="Homepage">{links}</nav>
        <div className="hidden items-center gap-6 md:flex">{account}</div>
        <IconButton icon={open ? X : Menu} label={open ? 'Close menu' : 'Open menu'} className="ml-auto text-white hover:bg-white/10 hover:text-white md:hidden" onClick={() => setOpen(!open)} />
      </div>
      {open && <div className="menu-in flex flex-col items-start gap-5 px-5 pt-2 pb-7 md:hidden">{links}{account}</div>}
    </header>
  );
}

function PlanPicker({ site, error }) {
  const [active, setActive] = useState('vps');
  const { user } = useSession();
  const [id, , , text, headline, lines] = SERVICES.find(([key]) => key === active);
  return (
    <>
      <div role="tablist" aria-label="Services" className="flex gap-2 overflow-x-auto pb-2">
        {SERVICES.map(([key, Icon, label]) => (
          <button key={key} type="button" role="tab" aria-selected={key === active} aria-controls="plan-cards" onClick={() => setActive(key)}
            className={cx('flex shrink-0 items-center gap-2 rounded-full border px-5 py-2.5 font-medium transition', key === active ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink hover:border-brand hover:text-brand')}><Icon size={18} aria-hidden />{label}</button>
        ))}
      </div>
      <p className="mt-5 mb-8 text-lg text-muted">{text}</p>
      {!site ? <Loading error={error} /> : site.plans.length === 0 ? <Notice>There are no plans yet.</Notice> : (
        <div id="plan-cards" role="tabpanel" key={id} className="stagger grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {site.plans.map((p, i) => (
            <article key={p.id} className="lift flex flex-col overflow-hidden rounded-3xl border border-line bg-white">
              <div className={cx('metal px-6 py-5', `metal-${i % 4}`)}><h3 className="text-xl font-bold">{p.name}</h3></div>
              <div className="flex flex-1 flex-col p-6">
                <div className="text-3xl font-bold tracking-tight">{headline(p)}</div>
                {p.price && <div className="mt-1 text-lg text-brand-dark">{p.price}</div>}
                <ul className="mt-5 mb-7 flex-1 space-y-2.5">{lines(p).map((l) => <li key={l} className="flex gap-2.5"><Check size={18} className="mt-0.5 shrink-0 text-good" aria-hidden />{l}</li>)}</ul>
                <Link to={user ? '/dashboard' : site.signup ? '/signup' : '/login'} className="inline-flex min-h-11 items-center justify-center rounded-xl border border-brand font-semibold text-brand transition hover:bg-brand hover:text-white">{user ? 'Open dashboard' : `Start with ${p.name}`}</Link>
              </div>
            </article>
          ))}
        </div>
      )}
      <p className="mt-6 text-sm text-muted">One plan covers all services. Cores, memory and storage are shared between everything you run.</p>
    </>
  );
}

export function Home() {
  const { data: site, error } = useApi('/public');
  const { user } = useSession();
  const { hash } = useLocation();
  useEffect(() => { document.title = 'HostDeck: VPS, website and Minecraft hosting'; }, []);
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  const start = user ? '/dashboard' : site?.signup === false ? '/login' : '/signup';
  const startLabel = user ? 'Open dashboard' : site?.signup === false ? 'Sign in' : 'Create account';
  return (
    <>
      <Nav />
      <main>
        <section className="bg-[linear-gradient(90deg,rgb(15_8_38/.72),transparent_62%)]"><div className="mx-auto flex min-h-dvh max-w-7xl flex-col justify-end px-5 pt-28 pb-14 sm:px-8 md:justify-center md:pb-10">
          <div className="stagger max-w-2xl [text-shadow:0_2px_30px_rgb(15_8_38/.8)]">
            <h1 className="text-[clamp(2.7rem,6.4vw,5.4rem)] leading-[1.02] font-extrabold tracking-[-0.035em]">Your servers, sites and worlds.</h1>
            <p className="mt-6 max-w-lg text-lg text-white/90 sm:text-xl">Run a VPS, publish a website or open a Minecraft server, all from one dashboard.</p>
            <div className="mt-9 flex flex-wrap items-center gap-4 [text-shadow:none]">
              <Link to={start} className="cta group h-14 px-8 text-lg">{startLabel}<ArrowRight size={20} className="transition-transform group-hover:translate-x-1" aria-hidden /></Link>
              <a href="#plans" className="inline-flex h-14 items-center rounded-2xl border border-white/35 bg-night/40 px-7 text-lg font-semibold backdrop-blur transition hover:border-white hover:bg-white/10">Compare plans</a>
            </div>
          </div>
        </div></section>

        <div className="bg-canvas text-ink">
          <section id="plans" className="mx-auto max-w-7xl scroll-mt-16 px-5 py-20 sm:px-8 sm:py-28">
            <h2 className="mb-8 max-w-2xl text-4xl leading-tight font-bold tracking-tight sm:text-5xl">What do you want to host?</h2>
            <PlanPicker site={site} error={error} />
          </section>

          <section id="panel" className="scroll-mt-16 overflow-hidden bg-white py-20 sm:py-28">
            <div className="mx-auto max-w-7xl space-y-24 px-5 sm:px-8 sm:space-y-36">
              {SHOTS.map(([src, title, text, alt], i) => (
                <div key={title} className="grid items-center gap-10 lg:grid-cols-12">
                  <div className={cx('lg:col-span-4', i % 2 && 'lg:order-2 lg:col-start-9')}><h2 className="text-3xl leading-tight font-bold tracking-tight sm:text-4xl">{title}</h2><p className="mt-4 text-lg text-muted">{text}</p></div>
                  <div className={cx('lg:col-span-8', i % 2 && 'lg:order-1')}><img src={src} alt={alt} width="1800" height="1125" loading="lazy" className="tilt-up w-full rounded-2xl border border-line shadow-[0_50px_100px_-40px_rgb(80_37_209/.5)]" /></div>
                </div>
              ))}
            </div>
          </section>

          <section id="start" className="mx-auto max-w-7xl scroll-mt-16 px-5 py-20 sm:px-8 sm:py-28">
            <h2 className="mb-12 text-4xl font-bold tracking-tight sm:text-5xl">Three steps to your first server</h2>
            <ol className="grid gap-10 md:grid-cols-3 md:gap-8">
              {[['Create an account', 'A username, an email address and a password. Nothing else.'], ['Get your plan', 'We switch on the plan you want. Your dashboard then shows what you can use.'], ['Create and manage', 'Pick what you want to run. The panel sets it up and shows you the address.']].map(([title, text], i) => (
                <li key={title} className="scroll-up border-t-2 border-ink pt-5"><span className="text-5xl font-extrabold tracking-tight text-brand tabular-nums" aria-hidden>{i + 1}</span><h3 className="mt-3 text-xl font-bold">{title}</h3><p className="mt-1.5 text-muted">{text}</p></li>
              ))}
            </ol>
          </section>
        </div>

        <section className="mx-auto flex min-h-[80dvh] max-w-7xl flex-col items-start justify-center px-5 py-24 sm:px-8">
          <h2 className="scroll-up max-w-3xl text-[clamp(2.4rem,5.5vw,4.6rem)] leading-[1.04] font-extrabold tracking-[-0.03em] [text-shadow:0_2px_30px_rgb(15_8_38/.9)]">There is a rack with your name on it.</h2>
          <Link to={start} className="cta group mt-9 h-14 px-8 text-lg">{startLabel}<ArrowRight size={20} className="transition-transform group-hover:translate-x-1" aria-hidden /></Link>
        </section>
      </main>
      <footer className="bg-night/85 backdrop-blur-xl"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-7 text-sm text-white/80 sm:px-8"><Logo light /><div className="flex gap-6">{site?.supportLink && <a href={site.supportLink} target="_blank" rel="noreferrer" className="hover:text-white">Contact</a>}<Link to="/login" className="hover:text-white">Sign in</Link></div></div></footer>
    </>
  );
}
