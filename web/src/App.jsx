import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Loading } from './components/ui.jsx';
import { Shell } from './components/Shell.jsx';
import { api } from './lib/api.js';
import { SessionContext, useSession } from './lib/session.js';
import { Login, Signup } from './pages/Auth.jsx';
import { Home } from './pages/Home.jsx';

const page = (load, name) => lazy(() => load().then((m) => ({ default: m[name] })));
const Scene = lazy(() => import('./components/Scene.jsx'));
const Account = page(() => import('./pages/Account.jsx'), 'Account');
const Apps = page(() => import('./pages/Apps.jsx'), 'Apps');
const Backups = page(() => import('./pages/Backups.jsx'), 'Backups');
const Customers = page(() => import('./pages/Customers.jsx'), 'Customers');
const Dashboard = page(() => import('./pages/Dashboard.jsx'), 'Dashboard');
const Databases = page(() => import('./pages/Databases.jsx'), 'Databases');
const Files = page(() => import('./pages/Files.jsx'), 'ServerFiles');
const Firewall = page(() => import('./pages/Firewall.jsx'), 'Firewall');
const MinecraftList = page(() => import('./pages/MinecraftList.jsx'), 'MinecraftList');
const MinecraftPage = page(() => import('./pages/MinecraftPage.jsx'), 'MinecraftPage');
const Overview = page(() => import('./pages/Overview.jsx'), 'Overview');
const Plans = page(() => import('./pages/Plans.jsx'), 'Plans');
const Settings = page(() => import('./pages/Settings.jsx'), 'Settings');
const SitePage = page(() => import('./pages/SitePage.jsx'), 'SitePage');
const Sites = page(() => import('./pages/Sites.jsx'), 'Sites');
const SshKeys = page(() => import('./pages/SshKeys.jsx'), 'SshKeys');
const VpsList = page(() => import('./pages/VpsList.jsx'), 'VpsList');
const VpsPage = page(() => import('./pages/VpsPage.jsx'), 'VpsPage');
const Webhooks = page(() => import('./pages/Webhooks.jsx'), 'Webhooks');

/** Homepage, sign-in and sign-up share one moving scene, so the camera flies between them. */
function Public() {
  const { pathname } = useLocation();
  const view = { '/login': 'login', '/signup': 'signup' }[pathname] || 'home';
  return (
    <div className="min-h-dvh bg-night text-white">
      <Suspense fallback={null}><Scene view={view} /></Suspense>
      <div className="relative"><Outlet /></div>
    </div>
  );
}
function Private({ role }) {
  const { user } = useSession();
  const location = useLocation();
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  if (role && user.role !== role) return <Navigate to={user.role === 'admin' ? '/admin' : '/dashboard'} replace />;
  return <Outlet />;
}

export function App() {
  const [user, setUser] = useState(undefined); // undefined: still checking, null: signed out
  useEffect(() => {
    api('/me').then(setUser, () => setUser(null));
    const signedOut = () => setUser(null);
    window.addEventListener('hostdeck:signed-out', signedOut);
    return () => window.removeEventListener('hostdeck:signed-out', signedOut);
  }, []);
  const session = useMemo(() => ({ user, setUser, refresh: () => api('/me').then(setUser, () => {}) }), [user]);
  if (user === undefined) return <Loading />;
  return (
    <SessionContext value={session}>
      <Routes>
        <Route element={<Public />}>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
        </Route>
        <Route element={<Private />}>
          <Route element={<Shell />}>
            <Route path="/vps" element={<VpsList />} />
            <Route path="/vps/:id" element={<Navigate to="overview" replace />} />
            <Route path="/vps/:id/:section" element={<VpsPage />} />
            <Route path="/websites" element={<Sites />} />
            <Route path="/websites/:id" element={<Navigate to="overview" replace />} />
            <Route path="/websites/:id/:section" element={<SitePage />} />
            <Route path="/minecraft" element={<MinecraftList />} />
            <Route path="/minecraft/:id" element={<Navigate to="overview" replace />} />
            <Route path="/minecraft/:id/:section" element={<MinecraftPage />} />
            <Route path="/apps" element={<Apps />} />
            <Route path="/databases" element={<Databases />} />
            <Route path="/backups" element={<Backups />} />
            <Route path="/ssh-keys" element={<SshKeys />} />
            <Route element={<Private role="customer" />}>
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/account" element={<Account />} />
            </Route>
            <Route element={<Private role="admin" />}>
              <Route path="/admin" element={<Overview />} />
              <Route path="/admin/customers" element={<Customers />} />
              <Route path="/admin/plans" element={<Plans />} />
              <Route path="/admin/files" element={<Files />} />
              <Route path="/admin/firewall" element={<Firewall />} />
              <Route path="/admin/settings" element={<Settings />} />
              <Route path="/admin/webhooks" element={<Webhooks />} />
            </Route>
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionContext>
  );
}
