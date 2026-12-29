import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Database, Folder, Globe, LayoutDashboard, LayoutGrid, LogOut, Menu, Server, Shield, Webhook, X } from 'lucide-react';
import { api, post } from './lib/api.js';
import { Badge, IconButton, Loading, cx } from './components/ui.jsx';
import { Apps } from './pages/Apps.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { Databases } from './pages/Databases.jsx';
import { Files } from './pages/Files.jsx';
import { Login } from './pages/Login.jsx';
import { Security } from './pages/Security.jsx';
import { Sites } from './pages/Sites.jsx';
import { VpsDetail } from './pages/VpsDetail.jsx';
import { VpsList } from './pages/VpsList.jsx';
import { Webhooks } from './pages/Webhooks.jsx';

const NAV = [
  ['/', LayoutDashboard, 'Dashboard'],
  ['/vps', Server, 'VPS Instances', 'Docker, LXC, QEMU'],
  ['/websites', Globe, 'Websites'],
  ['/apps', LayoutGrid, '1-Click App Store'],
  ['/databases', Database, 'Databases'],
  ['/files', Folder, 'File Manager'],
  ['/security', Shield, 'Security & Backups'],
  ['/webhooks', Webhook, 'Webhooks', null, 'Soon'],
];

export const Logo = () => (
  <span className="flex items-center gap-2.5 text-lg font-bold"><img src="/favicon.svg" alt="" className="size-8" />HostDeck</span>
);

export function App() {
  const [user, setUser] = useState(undefined); // undefined: still checking, null: signed out
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => {
    api('/me').then(setUser, () => setUser(null));
    const signedOut = () => setUser(null);
    window.addEventListener('hostdeck:signed-out', signedOut);
    return () => window.removeEventListener('hostdeck:signed-out', signedOut);
  }, []);
  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
  }, [pathname]);

  if (user === undefined) return <Loading />;
  if (!user) return <Login onLogin={setUser} />;

  return (
    <div className="min-h-dvh lg:pl-64">
      <div className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-white px-4 py-2 lg:hidden">
        <Logo /><IconButton icon={Menu} label="Open menu" onClick={() => setOpen(true)} />
      </div>
      {open && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-ink/40 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={cx('fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-white transition-transform lg:visible lg:translate-x-0', open ? 'translate-x-0' : 'invisible -translate-x-full')}>
        <div className="flex h-16 items-center justify-between px-5"><Logo /><IconButton icon={X} label="Close menu" className="lg:hidden" onClick={() => setOpen(false)} /></div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2" aria-label="Main">
          {NAV.map(([to, Icon, label, sub, tag]) => (
            <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-2.5 font-medium transition-colors',
              isActive ? 'bg-brand-soft text-brand-dark' : 'text-ink hover:bg-canvas')}>
              <Icon size={19} className="shrink-0" aria-hidden />
              <span className="flex-1 leading-tight">{label}{sub && <span className="block text-xs font-normal opacity-75">{sub}</span>}</span>
              {tag && <Badge tone="brand">{tag}</Badge>}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center justify-between border-t border-line px-5 py-3">
          <span className="text-sm">Signed in as <b>{user.username}</b></span>
          <IconButton icon={LogOut} label="Sign out" onClick={() => post('/logout').finally(() => setUser(null))} />
        </div>
      </aside>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/vps" element={<VpsList />} />
          <Route path="/vps/:id" element={<VpsDetail />} />
          <Route path="/websites" element={<Sites />} />
          <Route path="/apps" element={<Apps />} />
          <Route path="/databases" element={<Databases />} />
          <Route path="/files" element={<Files />} />
          <Route path="/security" element={<Security />} />
          <Route path="/webhooks" element={<Webhooks />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
