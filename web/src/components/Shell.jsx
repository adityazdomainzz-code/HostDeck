import { Suspense, useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity, Archive, ArrowLeft, Blocks, CircleUser, Cog, Database, FileCode, Folder, Gamepad2, Gauge, Globe, KeyRound, LayoutDashboard, LayoutGrid, Layers,
  LogOut, Menu, Network, ScrollText, Server, Shield, SquareTerminal, Trash2, Users, Webhook, X, Camera, ChartNoAxesColumn, ArrowRightLeft,
} from 'lucide-react';
import { post, useApi } from '../lib/api.js';
import { ResourceContext, useSession } from '../lib/session.js';
import { Badge, IconButton, Loading, State, cx } from './ui.jsx';

const HOSTING = [
  ['/vps', Server, 'VPS'], ['/websites', Globe, 'Websites'], ['/minecraft', Gamepad2, 'Minecraft'], ['/apps', LayoutGrid, 'App store'], ['/databases', Database, 'Databases'],
];
const CUSTOMER = [
  [null, [['/dashboard', LayoutDashboard, 'Dashboard'], ...HOSTING]],
  ['Your account', [['/backups', Archive, 'Backups'], ['/ssh-keys', KeyRound, 'SSH keys'], ['/account', CircleUser, 'Account']]],
];
const ADMIN = [
  [null, [['/admin', Gauge, 'Server overview'], ...HOSTING]],
  ['Customers', [['/admin/customers', Users, 'Customers'], ['/admin/plans', Layers, 'Plans']]],
  ['Server', [
    ['/admin/files', Folder, 'File manager'], ['/admin/firewall', Shield, 'Firewall'], ['/backups', Archive, 'Backups'], ['/ssh-keys', KeyRound, 'SSH keys'],
    ['/admin/settings', Cog, 'Panel settings'], ['/admin/webhooks', Webhook, 'Webhooks', 'Soon'],
  ]],
];
const VPS = [
  ['overview', Activity, 'Overview'], ['terminal', SquareTerminal, 'Terminal'], ['ports', Network, 'Ports'], ['snapshots', Camera, 'Snapshots'], ['backups', Archive, 'Backups'],
  ['settings', Cog, 'Size and access'], ['delete', Trash2, 'Delete'],
];
const MINECRAFT = [
  ['overview', Activity, 'Overview'], ['console', SquareTerminal, 'Console'], ['players', Users, 'Players'], ['world', Gamepad2, 'Game settings'], ['plugins', Blocks, 'Plugins'], ['files', Folder, 'Files'],
  ['backups', Archive, 'Backups'], ['settings', Cog, 'Size and version'], ['delete', Trash2, 'Delete'],
];
/** A website only shows the pages that make sense for its type. */
function siteMenu(site) {
  const files = ['static', 'php', 'node'].includes(site?.type);
  return [
    ['overview', Activity, 'Overview'], ['visits', ChartNoAxesColumn, 'Visits'], files && ['files', Folder, 'Files'], ['settings', Cog, 'Type and HTTPS'],
    ['redirects', ArrowRightLeft, 'Redirects'], site?.type === 'php' && ['php', FileCode, 'PHP'], ['security', Shield, 'Protection'],
    (site?.type === 'node' || site?.container) && ['logs', ScrollText, site.type === 'node' ? 'App and logs' : 'Logs'], files && ['backups', Archive, 'Backups'], ['delete', Trash2, 'Delete'],
  ].filter(Boolean);
}
const RESOURCES = {
  vps: { api: '/vps', back: 'All VPS', icon: Server, menu: () => VPS, name: (d) => d.name, state: (d) => d.live.state, every: 4000 },
  websites: { api: '/sites', back: 'All websites', icon: Globe, menu: siteMenu, name: (d) => d.domain, state: (d) => (d.running === null ? 'ready' : d.running ? 'running' : 'stopped'), every: 10_000 },
  minecraft: { api: '/minecraft', back: 'All Minecraft servers', icon: Gamepad2, menu: (d) => MINECRAFT.filter(([id]) => id !== 'plugins' || d?.type === 'paper'), name: (d) => d.name, state: (d) => d.live.state, every: 4000 },
};

export const Logo = ({ light }) => (
  <span className={cx('flex items-center gap-2.5 text-lg font-bold', light ? 'text-white' : 'text-ink')}><img src="/favicon.svg" alt="" className="size-8" />HostDeck</span>
);

function Item({ to, icon: Icon, label, tag, end, danger }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => cx('group flex items-center gap-3 rounded-lg px-3 py-2.5 font-medium transition-colors',
      isActive ? 'bg-brand-soft text-brand-dark' : danger ? 'text-muted hover:bg-bad-soft hover:text-bad' : 'text-ink hover:bg-canvas')}>
      <Icon size={19} className="shrink-0 transition-transform group-hover:scale-110" aria-hidden />
      <span className="flex-1 leading-tight">{label}</span>
      {tag && <Badge tone="brand">{tag}</Badge>}
    </NavLink>
  );
}

export function Shell() {
  const { user, setUser } = useSession();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [, area, id] = /^\/(vps|websites|minecraft)\/(\d+)/.exec(pathname) || [];
  const kind = area && RESOURCES[area];
  const resource = useApi(kind ? `${kind.api}/${id}` : null, kind?.every);
  const base = kind && `/${area}/${id}`;
  const value = useMemo(() => ({ ...resource, base }), [resource.data, resource.error, resource.reload, base]);

  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
  }, [pathname]);

  const { data } = resource;
  const home = user.role === 'admin' ? '/admin' : '/dashboard';
  return (
    <div className="min-h-dvh lg:pl-64">
      <div className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-white px-4 py-2 lg:hidden">
        <Link to={home} aria-label="HostDeck start page"><Logo /></Link><IconButton icon={Menu} label="Open menu" onClick={() => setOpen(true)} />
      </div>
      {open && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-ink/40 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={cx('fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-white transition-[translate,visibility] duration-300 lg:visible lg:translate-x-0', open ? 'translate-x-0' : 'invisible -translate-x-full')}>
        <div className="flex h-16 shrink-0 items-center justify-between px-5"><Link to={home} aria-label="HostDeck start page"><Logo /></Link><IconButton icon={X} label="Close menu" className="lg:hidden" onClick={() => setOpen(false)} /></div>
        {kind ? (
          <nav key={base} className="menu-in flex-1 space-y-1 overflow-y-auto px-3 py-2" aria-label={data ? kind.name(data) : 'Menu'}>
            <Link to={`/${area}`} className="mb-2 flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted hover:text-brand"><ArrowLeft size={16} aria-hidden />{kind.back}</Link>
            <div className="mb-3 rounded-xl bg-canvas p-3">
              <div className="flex items-center gap-2.5"><kind.icon size={18} className="shrink-0 text-brand" aria-hidden /><span className="min-w-0 truncate font-semibold" title={data ? kind.name(data) : undefined}>{data ? kind.name(data) : 'Loading'}</span></div>
              {data && <div className="mt-2"><State value={kind.state(data)} /></div>}
            </div>
            {kind.menu(data).map(([section, icon, label]) => <Item key={section} to={`${base}/${section}`} icon={icon} label={label} danger={section === 'delete'} />)}
          </nav>
        ) : (
          <nav key="main" className="menu-in flex-1 overflow-y-auto px-3 py-2" aria-label="Main">
            {(user.role === 'admin' ? ADMIN : CUSTOMER).map(([title, items]) => (
              <div key={title || 'main'} className="mb-5 space-y-1">
                {title && <h2 className="px-3 pb-1 text-[13px] font-medium text-muted">{title}</h2>}
                {items.map(([to, icon, label, tag]) => <Item key={to} to={to} icon={icon} label={label} tag={tag} end={to === '/admin'} />)}
              </div>
            ))}
          </nav>
        )}
        <div className="flex shrink-0 items-center gap-3 border-t border-line px-5 py-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand font-semibold text-white uppercase" aria-hidden>{user.username[0]}</span>
          <span className="min-w-0 flex-1 leading-tight"><b className="block truncate text-sm">{user.username}</b><span className="block truncate text-[13px] text-muted">{user.role === 'admin' ? 'Administrator' : user.plan?.name || 'No plan yet'}</span></span>
          <IconButton icon={LogOut} label="Sign out" onClick={() => post('/logout').finally(() => setUser(null))} />
        </div>
      </aside>
      <main>
        <ResourceContext value={kind ? value : null}>
          {kind && !data ? <div className="mx-auto max-w-6xl p-8"><Loading error={resource.error} /></div> : <Suspense fallback={<Loading />}><Outlet /></Suspense>}
        </ResourceContext>
      </main>
    </div>
  );
}
