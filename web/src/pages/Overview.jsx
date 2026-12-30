import { Link } from 'react-router-dom';
import { Database, Gamepad2, Globe, LayoutGrid, Server, Users } from 'lucide-react';
import { UsageCharts } from '../components/AreaChart.jsx';
import { Badge, Card, Loading, Meter, Page, cx } from '../components/ui.jsx';
import { useApi } from '../lib/api.js';
import { bytes, dateTime, duration, percent } from '../lib/format.js';

const COUNTS = [['users', '/admin/customers', Users, 'Customers'], ['vps', '/vps', Server, 'VPS'], ['sites', '/websites', Globe, 'Websites'], ['minecraft', '/minecraft', Gamepad2, 'Minecraft'], ['apps', '/apps', LayoutGrid, 'Apps'], ['databases', '/databases', Database, 'Databases']];
const ENGINES = { docker: 'Docker', lxc: 'LXC (Incus)', qemu: 'QEMU/KVM' };

export function Overview() {
  const { data: host, error } = useApi('/host', 5000);
  const { data: activity } = useApi('/activity', 15000);
  const { data: engineInfo } = useApi('/engines');
  if (!host) return <Page title="Server overview"><Loading error={error} /></Page>;
  return (
    <Page title="Server overview" intro={`${host.hostname}${host.publicIp ? `, ${host.publicIp}` : ''}. Up for ${duration(host.uptime)}.`}>
      <div className="stagger mb-5 grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-3 xl:grid-cols-6">
        {COUNTS.map(([key, to, Icon, label]) => (
          <Link key={key} to={to} className="card lift flex items-center gap-3 p-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand"><Icon size={20} aria-hidden /></span>
            <span><span className="block text-2xl leading-tight font-bold">{host.counts[key]}</span><span className="text-sm text-muted">{label}</span></span>
          </Link>
        ))}
      </div>
      <UsageCharts data={host.history} memoryTotal={host.memory.total} format={bytes} />
      <div className="mt-5 grid items-start gap-5 lg:grid-cols-3">
        <Card title="Server">
          <div className="space-y-4">
            <Meter label="Memory" value={host.memory.used} max={host.memory.total} text={`${bytes(host.memory.used)} of ${bytes(host.memory.total)}`} />
            <Meter label="Disk" value={host.disk.used} max={host.disk.total} text={`${bytes(host.disk.used)} of ${bytes(host.disk.total)}`} />
            {host.memory.swapTotal > 0 && <Meter label="Swap" value={host.memory.swapUsed} max={host.memory.swapTotal} text={percent((host.memory.swapUsed / host.memory.swapTotal) * 100)} />}
          </div>
          <dl className="mt-5 space-y-2 border-t border-line pt-4 text-sm">
            {[['Processor', `${host.cores} threads, ${host.cpuModel}`], ['Load average', host.load.map((l) => l.toFixed(2)).join(', ')], ['Kernel', host.kernel], ['HostDeck', host.version]].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4"><dt className="shrink-0 text-muted">{k}</dt><dd className="text-right break-words">{v}</dd></div>
            ))}
          </dl>
        </Card>
        <Card title="Virtualization engines">
          <ul className="space-y-4">
            {engineInfo && Object.entries(engineInfo.engines).map(([id, e]) => (
              <li key={id}>
                <div className="flex items-center justify-between"><span className="font-medium">{ENGINES[id]}</span><Badge tone={e.ok ? (e.emulated ? 'warn' : 'good') : 'bad'}>{e.ok ? (e.emulated ? 'Slow emulation' : 'Ready') : 'Unavailable'}</Badge></div>
                <p className="text-sm text-muted">{e.ok ? `Version ${e.version.replace('libvirt ', '')}` : e.reason}</p>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Recent activity">
          <ul className="max-h-80 space-y-3 overflow-y-auto text-sm">
            {activity?.map((a) => (
              <li key={a.id}>
                <span className={cx('break-words', a.level === 'error' && 'text-bad', a.level === 'warning' && 'text-warn')}>{a.message}</span>
                <span className="block text-[13px] text-muted">{dateTime(a.at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </Page>
  );
}
