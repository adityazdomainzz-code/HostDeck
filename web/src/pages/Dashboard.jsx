import { Link } from 'react-router-dom';
import { ArrowRight, Database, Gamepad2, Globe, LayoutGrid, Server } from 'lucide-react';
import { Card, Meter, Notice, Page, State } from '../components/ui.jsx';
import { useApi } from '../lib/api.js';
import { megabytes } from '../lib/format.js';
import { useSession } from '../lib/session.js';

const CREATE = [
  ['/websites', Globe, 'Website', 'A domain with files, PHP or Node.js'], ['/minecraft', Gamepad2, 'Minecraft server', 'Your own world with plugins'], ['/vps', Server, 'VPS', 'A Linux server with root access'],
  ['/apps', LayoutGrid, 'App', 'WordPress, Ghost or Nextcloud'], ['/databases', Database, 'Database', 'MySQL for your websites'],
];

/** The start page of a customer: only their own things and what their plan still allows. */
export function Dashboard() {
  const { user } = useSession();
  const { data: me } = useApi('/me', 20_000);
  const { data: site } = useApi('/public');
  const { data: vps } = useApi('/vps', 5000);
  const { data: games } = useApi('/minecraft', 5000);
  const { data: sites } = useApi('/sites', 20_000);
  const { plan, usage } = me || user;
  const mine = [
    ...(vps || []).map((v) => ({ key: `v${v.id}`, to: `/vps/${v.id}/overview`, icon: Server, name: v.name, text: v.osLabel, state: v.live.state })),
    ...(games || []).map((g) => ({ key: `g${g.id}`, to: `/minecraft/${g.id}/overview`, icon: Gamepad2, name: g.name, text: g.live.players ? `${g.live.players.online} of ${g.live.players.max} players` : `Minecraft ${g.version}`, state: g.live.state })),
    ...(sites?.sites || []).map((s) => ({ key: `s${s.id}`, to: `/websites/${s.id}/overview`, icon: Globe, name: s.domain, text: 'Website', state: s.running === false ? 'error' : 'running' })),
  ];
  return (
    <Page title={`Hello, ${user.username}`} intro={plan ? undefined : 'Your account is ready. A plan is all that is missing.'}>
      {!plan && (
        <Notice tone="warn" className="mb-6"><b>Your account has no plan yet.</b> {site?.supportLink ? <>Tell us which plan you want, and we switch it on: <a href={site.supportLink} className="font-medium underline" target="_blank" rel="noreferrer">contact us</a>.</> : 'We switch it on for you. After that you can create servers and websites here.'} <Link to="/#plans" className="font-medium underline">Compare plans</Link></Notice>
      )}
      <div className="stagger grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {CREATE.map(([to, Icon, title, text]) => (
          <Link key={to} to={to} className="card lift group p-5">
            <Icon size={24} className="text-brand transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-125" aria-hidden />
            <span className="mt-4 flex items-center gap-1.5 font-semibold">{title}<ArrowRight size={15} className="opacity-0 transition group-hover:translate-x-1 group-hover:opacity-100" aria-hidden /></span>
            <span className="mt-0.5 block text-sm text-muted">{text}</span>
          </Link>
        ))}
      </div>
      <div className="mt-6 grid items-start gap-5 lg:grid-cols-3">
        <Card flush title="Your services" className="lg:col-span-2">
          {mine.length === 0 ? <p className="px-5 pb-6 text-muted">Everything you create shows up here.</p> : (
            <ul>{mine.map(({ key, to, icon: Icon, name, text, state }) => (
              <li key={key} className="border-t border-line"><Link to={to} className="flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-canvas"><Icon size={20} className="shrink-0 text-brand" aria-hidden /><span className="min-w-0 flex-1"><b className="block truncate font-semibold">{name}</b><span className="block truncate text-sm text-muted">{text}</span></span><State value={state} /></Link></li>
            ))}</ul>
          )}
        </Card>
        <Card title={plan ? `${plan.name} plan` : 'Your plan'}>
          {!plan ? <p className="text-muted">What you use of your plan is shown here.</p> : (
            <div className="space-y-4">
              {[
                ['Processor cores', usage.vcpus, plan.vcpus], ['Memory', usage.memoryMb, plan.memory_mb, megabytes], ['Storage', usage.diskGb, plan.disk_gb, (n) => `${n} GB`],
                ['VPS', usage.vps, plan.max_vps], ['Websites', usage.sites, plan.max_sites], ['Minecraft servers', usage.minecraft, plan.max_minecraft], ['Apps', usage.apps, plan.max_apps], ['Databases', usage.databases, plan.max_databases], ['Backups', usage.backups, plan.max_backups],
              ].map(([label, used, max, format = String]) => <Meter key={label} label={label} value={used} max={max} calm text={`${format(used)} of ${format(max)}`} />)}
            </div>
          )}
        </Card>
      </div>
    </Page>
  );
}
