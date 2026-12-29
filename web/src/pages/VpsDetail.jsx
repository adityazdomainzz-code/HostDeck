import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, ArrowLeft, Camera, Plus, SquareTerminal, Trash2 } from 'lucide-react';
import { UsageCharts } from '../components/AreaChart.jsx';
import { Button, Card, Confirm, CopyButton, Empty, Field, FormModal, IconButton, Loading, Meter, Notice, Page, State, Table, Tabs, useAction } from '../components/ui.jsx';
import { WebConsole } from '../components/WebConsole.jsx';
import { del, post, useApi } from '../lib/api.js';
import { bytes, dateTime, megabytes } from '../lib/format.js';
import { ENGINE_INFO } from './CreateVps.jsx';
import { PowerButtons } from './VpsList.jsx';

function Overview({ vps, publicIp }) {
  const ssh = vps.forwards.find((f) => f.guest_port === 22);
  const command = ssh && `ssh -p ${ssh.host_port} root@${publicIp || 'SERVER-IP'}`;
  const rows = [
    ['Engine', ENGINE_INFO[vps.engine].name], ['Operating system', vps.osLabel], ['Private address', vps.ip],
    ['Size', `${vps.vcpus} vCPU, ${megabytes(vps.memory_mb)} memory, ${vps.disk_gb} GB disk`],
    ['Root access', vps.key_only ? 'SSH key only' : 'Password or SSH key'], ['Created', dateTime(vps.created)],
  ];
  return (
    <div className="space-y-5">
      {!vps.disk_enforced && <Notice tone="warn">This server’s storage cannot limit the disk of this VPS, so it may use more than {vps.disk_gb} GB.</Notice>}
      {vps.live.state === 'running' && <UsageCharts data={vps.history} memoryTotal={vps.memory_mb * 2 ** 20} format={bytes} />}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card title="Details">
          <dl className="space-y-2.5 text-sm">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="text-right">{v}</dd></div>)}</dl>
          {vps.live.disk > 0 && <div className="mt-5"><Meter label="Disk used" value={vps.live.disk} max={vps.disk_gb * 2 ** 30} text={`${bytes(vps.live.disk)} of ${vps.disk_gb} GB`} /></div>}
        </Card>
        {command && (
          <Card title="Connect with SSH">
            <div className="flex items-center gap-1 rounded-xl bg-canvas py-1 pr-1 pl-4"><code className="min-w-0 flex-1 text-sm break-all">{command}</code><CopyButton text={command} label="Copy command" /></div>
            {vps.engine === 'qemu' && <p className="mt-3 text-sm text-muted">Virtual machines need a minute or two after the first start before SSH answers. The console works right away.</p>}
          </Card>
        )}
      </div>
    </div>
  );
}

function Ports({ vps, reload }) {
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ proto: 'tcp', hostPort: '', guestPort: '', note: '' });
  const [busy, run] = useAction();
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  return (
    <Card flush title="Forwarded ports" actions={<Button small icon={Plus} onClick={() => setAdding(true)}>Forward a port</Button>}>
      <p className="px-5 pb-3 text-sm text-muted">Traffic to a public port of the server goes to this VPS. Forwarded ports are open to the internet and do not need a firewall rule.</p>
      <Table head={['Public port', 'Port in the VPS', 'Protocol', 'Note', '']}>
        {vps.forwards.map((f) => (
          <tr key={f.id}>
            <td className="td font-medium">{f.host_port}</td><td className="td">{f.guest_port}</td><td className="td uppercase">{f.proto}</td><td className="td text-muted">{f.note}</td>
            <td className="td text-right"><IconButton icon={Trash2} label={`Stop forwarding port ${f.host_port}`} className="ml-auto" disabled={busy === f.id}
              onClick={() => run(f.id, async () => { await del(`/vps/${vps.id}/forwards/${f.id}`); await reload(); }, `Port ${f.host_port} is closed`)} /></td>
          </tr>
        ))}
      </Table>
      {adding && (
        <FormModal title="Forward a port" submitLabel="Forward port" onClose={() => setAdding(false)} submit={async () => {
          await post(`/vps/${vps.id}/forwards`, { ...form, hostPort: Number(form.hostPort), guestPort: Number(form.guestPort) });
          await reload();
          setAdding(false);
        }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Public port"><input className="field" type="number" min="1" max="65535" value={form.hostPort} onChange={set('hostPort')} required /></Field>
            <Field label="Port in the VPS"><input className="field" type="number" min="1" max="65535" value={form.guestPort} onChange={set('guestPort')} required /></Field>
          </div>
          <Field label="Protocol"><select className="field" value={form.proto} onChange={set('proto')}><option value="tcp">TCP</option><option value="udp">UDP</option></select></Field>
          <Field label="Note"><input className="field" value={form.note} onChange={set('note')} maxLength={60} placeholder="Optional" /></Field>
        </FormModal>
      )}
    </Card>
  );
}

function Snapshots({ vps, reload }) {
  const [dialog, setDialog] = useState(null);
  const [name, setName] = useState('');
  const base = `/vps/${vps.id}/snapshots`;
  const close = () => setDialog(null);
  const memory = vps.engine === 'qemu' && vps.live.state === 'running';
  const openCreate = () => { setName(`snap-${new Date().toISOString().slice(0, 16).replace(/[^\d]/g, '')}`); setDialog({ type: 'create' }); };
  return (
    <Card flush title="Snapshots" actions={<Button small icon={Camera} onClick={openCreate}>Take snapshot</Button>}>
      {vps.snapshots.length === 0 ? <Empty icon={Camera} title="No snapshots">Take one before risky changes and go back to it if something breaks. For a copy you can download, create a backup.</Empty> : (
        <Table head={['Name', 'Taken', '']}>
          {vps.snapshots.map((s) => (
            <tr key={s.id}>
              <td className="td font-medium">{s.name}</td><td className="td text-muted">{dateTime(s.created)}</td>
              <td className="td"><div className="flex justify-end gap-1"><Button small variant="secondary" onClick={() => setDialog({ type: 'restore', s })}>Restore</Button><IconButton icon={Trash2} label={`Delete ${s.name}`} onClick={() => setDialog({ type: 'delete', s })} /></div></td>
            </tr>
          ))}
        </Table>
      )}
      {dialog?.type === 'create' && (
        <FormModal title="Take snapshot" submitLabel="Take snapshot" onClose={close} submit={async () => { await post(base, { name }); await reload(); close(); }}>
          <Field label="Name" hint="Lowercase letters, digits and dashes."><input className="field" value={name} onChange={(e) => setName(e.target.value)} pattern="[a-z0-9][a-z0-9\-]{0,39}" required /></Field>
          <p className="text-sm text-muted">{memory ? 'The memory is saved too, so the VPS pauses for a moment.' : 'The disk is saved as it is right now.'}</p>
        </FormModal>
      )}
      {dialog?.type === 'restore' && <Confirm title={`Restore ${dialog.s.name}?`} label="Restore snapshot" onClose={close} action={async () => { await post(`${base}/${dialog.s.id}/restore`); await reload(); }}>Everything that changed in {vps.name} since {dateTime(dialog.s.created)} will be lost.</Confirm>}
      {dialog?.type === 'delete' && <Confirm title={`Delete ${dialog.s.name}?`} label="Delete snapshot" onClose={close} action={async () => { await del(`${base}/${dialog.s.id}`); await reload(); }}>The VPS itself does not change.</Confirm>}
    </Card>
  );
}

export function VpsDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: vps, error, reload } = useApi(`/vps/${id}`, 5000);
  const { data: host } = useApi('/host');
  const [tab, setTab] = useState('overview');
  const [open, setOpen] = useState(null);
  const [busy, run] = useAction();
  const back = <Link to="/vps" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand"><ArrowLeft size={15} aria-hidden />All VPS instances</Link>;
  if (!vps) return <div className="mx-auto max-w-6xl px-4 py-8 sm:px-8">{back}<Loading error={error} /></div>;
  const ready = vps.status === 'ready';
  return (
    <>
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-8">{back}</div>
      <div className="-mt-6"><Page title={vps.name} actions={<>
        {ready && <Button icon={SquareTerminal} disabled={vps.live.state !== 'running'} onClick={() => setOpen('console')}>Console</Button>}
        {ready && <PowerButtons vps={vps} reload={reload} labels />}
        {ready && <Button variant="secondary" icon={Archive} busy={busy === 'backup'} disabled={!!vps.operation} onClick={() => run('backup', () => post('/backups', { kind: 'vps', id: vps.id }), 'Backup started. Find it under Security & Backups.')}>Back up</Button>}
        <Button variant="secondary" icon={Trash2} disabled={vps.status === 'provisioning'} onClick={() => setOpen('delete')}>Delete</Button>
      </>}>
        <div className="mb-5 flex flex-wrap items-center gap-3"><State value={vps.live.state} />{vps.operation && <span className="text-sm text-muted" role="status">{vps.operation} is running…</span>}</div>
        {vps.status === 'provisioning' && <Notice>{vps.progress || 'Preparing'}…</Notice>}
        {vps.status === 'error' && <Notice tone="bad">{vps.error}</Notice>}
        {ready && <>
          <Tabs tabs={[['overview', 'Overview'], ['ports', 'Ports'], ['snapshots', 'Snapshots']]} value={tab} onChange={setTab} />
          {tab === 'overview' && <Overview vps={vps} publicIp={host?.publicIp} />}
          {tab === 'ports' && <Ports vps={vps} reload={reload} />}
          {tab === 'snapshots' && <Snapshots vps={vps} reload={reload} />}
        </>}
      </Page></div>
      {open === 'console' && <WebConsole vps={vps} onClose={() => setOpen(null)} />}
      {open === 'delete' && <Confirm title={`Delete ${vps.name}?`} label="Delete VPS" confirmText={vps.name} onClose={() => setOpen(null)} action={async () => { await del(`/vps/${vps.id}`); navigate('/vps'); }}>The VPS, its disk and its snapshots are deleted for good. Backups are kept.</Confirm>}
    </>
  );
}
