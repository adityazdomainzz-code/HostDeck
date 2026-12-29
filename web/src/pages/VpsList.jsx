import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Play, Plus, RotateCw, Server, Square, SquareTerminal } from 'lucide-react';
import { Button, Card, Empty, IconButton, Loading, Meter, Notice, Page, State, cx, useAction, useToast } from '../components/ui.jsx';
import { WebConsole } from '../components/WebConsole.jsx';
import { post, useApi } from '../lib/api.js';
import { bytes, megabytes, percent } from '../lib/format.js';
import { CreateVps, ENGINE_INFO } from './CreateVps.jsx';

export function PowerButtons({ vps, reload, labels }) {
  const [busy, run] = useAction();
  const running = vps.live.state === 'running';
  const blocked = vps.status !== 'ready' || !!busy || !!vps.operation;
  const act = (action, done) => run(action, async () => {
    await post(`/vps/${vps.id}/${action}`);
    await reload();
  }, `${vps.name} ${done}`);
  const items = running
    ? [['reboot', RotateCw, 'Reboot', 'was rebooted'], ['stop', Square, 'Stop', 'was stopped']]
    : [['start', Play, 'Start', 'was started']];
  return items.map(([action, icon, label, done]) => (labels
    ? <Button key={action} variant="secondary" icon={icon} busy={busy === action} disabled={blocked} onClick={() => act(action, done)}>{label}</Button>
    : <IconButton key={action} icon={busy === action ? RotateCw : icon} label={`${label} ${vps.name}`} className={cx(busy === action && '[&_svg]:animate-spin')} disabled={blocked} onClick={() => act(action, done)} />));
}

function VpsCard({ vps, reload, onConsole }) {
  const { icon: Icon, name } = ENGINE_INFO[vps.engine];
  const { live } = vps;
  const memory = vps.memory_mb * 2 ** 20;
  const disk = vps.disk_gb * 2 ** 30;
  return (
    <article className="card flex flex-col p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand"><Icon size={20} aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold"><Link to={`/vps/${vps.id}`} className="hover:text-brand">{vps.name}</Link></h2>
          <p className="text-sm text-muted">{name}<br />{vps.osLabel}</p>
        </div>
        <State value={live.state} />
      </div>
      <div className="my-5 flex-1">
        {vps.status === 'provisioning' && <Notice>{vps.progress || 'Preparing'}…</Notice>}
        {vps.status === 'error' && <Notice tone="bad">{vps.error}</Notice>}
        {vps.status === 'ready' && (
          <div className="space-y-3">
            <Meter label={`CPU, ${vps.vcpus} vCPU`} value={live.cpu || 0} max={100} text={live.state === 'running' ? percent(live.cpu) : 'Off'} />
            <Meter label="Memory" value={live.memory || 0} max={memory} text={live.state === 'running' ? `${bytes(live.memory)} of ${megabytes(vps.memory_mb)}` : megabytes(vps.memory_mb)} />
            <Meter label="Disk" value={live.disk || 0} max={disk} text={live.disk ? `${bytes(live.disk)} of ${vps.disk_gb} GB` : `${vps.disk_gb} GB`} />
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 border-t border-line pt-3">
        <Link to={`/vps/${vps.id}`} className="mr-auto rounded-lg py-1.5 font-medium text-brand hover:text-brand-dark">Manage</Link>
        {vps.status === 'ready' && <>
          <IconButton icon={SquareTerminal} label={`Open console of ${vps.name}`} disabled={live.state !== 'running'} onClick={() => onConsole(vps)} />
          <PowerButtons vps={vps} reload={reload} />
        </>}
      </div>
    </article>
  );
}

export function VpsList() {
  const { data, error, reload } = useApi('/vps', 3000);
  const { data: info, error: infoError } = useApi('/engines');
  const [creating, setCreating] = useState(false);
  const [consoleFor, setConsoleFor] = useState(null);
  const toast = useToast();
  const create = <Button icon={Plus} disabled={!info} onClick={() => setCreating(true)}>Create VPS</Button>;
  return (
    <Page title="VPS Instances" intro="Containers and virtual machines running on this server." actions={create}>
      {infoError && <Notice tone="bad" className="mb-5">{infoError.message}</Notice>}
      {!data ? <Loading error={error} /> : data.length === 0
        ? <Card flush><Empty icon={Server} title="No VPS yet" action={create}>Pick an engine and an operating system, and your first VPS is ready within minutes.</Empty></Card>
        : <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">{data.map((v) => <VpsCard key={v.id} vps={v} reload={reload} onConsole={setConsoleFor} />)}</div>}
      {creating && <CreateVps info={info} onClose={() => setCreating(false)} onCreated={(vps) => {
        setCreating(false);
        toast(`${vps.name} is being created`);
        reload();
      }} />}
      {consoleFor && <WebConsole vps={consoleFor} onClose={() => setConsoleFor(null)} />}
    </Page>
  );
}
