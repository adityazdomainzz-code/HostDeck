import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Camera, Plus, RotateCw, SquareTerminal, Trash2 } from 'lucide-react';
import { UsageCharts } from '../components/AreaChart.jsx';
import { Console } from '../components/Console.jsx';
import { Button, Card, Confirm, CopyButton, Empty, Field, FormModal, IconButton, Meter, Notice, Page, Rows, Table, Working, useAction } from '../components/ui.jsx';
import { del, patch, post, useApi } from '../lib/api.js';
import { bytes, dateTime, megabytes, randomPassword } from '../lib/format.js';
import { useResource } from '../lib/session.js';
import { BackupList } from './Backups.jsx';
import { ENGINE_INFO, RootAccess } from './CreateVps.jsx';
import { PowerButtons } from './VpsList.jsx';

function Overview({ vps }) {
  const ssh = vps.forwards.find((f) => f.guest_port === 22);
  const command = ssh && `ssh -p ${ssh.host_port} root@${vps.publicIp || 'SERVER-IP'}`;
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
          <Rows rows={rows} />
          {vps.live.disk > 0 && <div className="mt-5"><Meter label="Disk used" value={vps.live.disk} max={vps.disk_gb * 2 ** 30} text={`${bytes(vps.live.disk)} of ${vps.disk_gb} GB`} /></div>}
        </Card>
        {command && (
          <Card title="Connect with SSH">
            <div className="flex items-center gap-1 rounded-xl bg-canvas py-1 pr-1 pl-4"><code className="min-w-0 flex-1 text-sm break-all">{command}</code><CopyButton text={command} label="Copy command" /></div>
            <p className="mt-3 text-sm text-muted">{vps.engine === 'qemu' ? 'Virtual machines need a minute or two after the first start before SSH answers. The terminal in this panel works right away.' : <>You can also use the <Link to={`/vps/${vps.id}/terminal`} className="font-medium text-brand">terminal in this panel</Link>, without a password.</>}</p>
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
  const { data: info } = useApi('/engines');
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
            <Field label="Public port" hint={info?.portRange ? `${info.portRange[0]} to ${info.portRange[1]}, or empty for a free one.` : 'Leave empty for a free one.'}><input className="field" type="number" min={info?.portRange?.[0] ?? 1} max={info?.portRange?.[1] ?? 65535} value={form.hostPort} onChange={set('hostPort')} /></Field>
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

function TerminalPage({ vps, reload }) {
  // The state is unknown for a moment after every operation. That must not close an open terminal.
  if (['stopped', 'exited', 'missing', 'error'].includes(vps.live.state)) {
    return <Card flush><Empty icon={SquareTerminal} title="The VPS is switched off" action={<PowerButtons vps={vps} reload={reload} labels />}>Start it to use the terminal.</Empty></Card>;
  }
  return (
    <>
      <Console title={`root@${vps.name}`} path={`/ws/terminal?vps=${vps.id}`} />
      <p className="mt-3 text-sm text-muted">{vps.engine === 'qemu' ? 'This is the screen of the virtual machine, so it asks for the username root and your password. Press Enter if it stays empty.' : 'You are signed in as root. No password is needed here.'}</p>
    </>
  );
}

function Settings({ vps, reload }) {
  const [size, setSize] = useState({ vcpus: vps.vcpus, memoryMb: vps.memory_mb });
  const [password, setPassword] = useState('');
  const [reinstalling, setReinstalling] = useState(false);
  const [busy, run] = useAction();
  const { data: info } = useApi('/engines');
  const changed = Number(size.vcpus) !== vps.vcpus || Number(size.memoryMb) !== vps.memory_mb;
  return (
    <div className="stagger grid items-start gap-5 lg:grid-cols-2">
      <Card title="Size">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run('size', async () => { await patch(`/vps/${vps.id}`, { vcpus: Number(size.vcpus), memoryMb: Number(size.memoryMb) }); await reload(); }, 'New size saved'); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="vCPU cores"><input className="field" type="number" min="1" max={info?.limits.vcpus} value={size.vcpus} onChange={(e) => setSize({ ...size, vcpus: e.target.value })} required /></Field>
            <Field label="Memory (MB)"><input className="field" type="number" min="128" max={info?.limits.memoryMb} value={size.memoryMb} onChange={(e) => setSize({ ...size, memoryMb: e.target.value })} required /></Field>
          </div>
          <p className="text-sm text-muted">{vps.engine === 'qemu' ? 'A running virtual machine uses the new size after you stop and start it.' : 'The new size applies right away, without a restart.'} The disk size stays as it is.</p>
          <Button type="submit" disabled={!changed || !!vps.operation} busy={busy === 'size'}>Save size</Button>
        </form>
      </Card>
      <Card title="Root password">
        {vps.engine === 'qemu' ? <p className="text-muted">A virtual machine manages its own password. Open the terminal, sign in and run <code>passwd</code>.</p> : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run('password', async () => { await post(`/vps/${vps.id}/password`, { password }); await reload(); }, 'The root password was changed'); }}>
            <div className="flex items-end gap-1">
              <div className="flex-1"><Field label="New password"><input className="field font-mono" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} maxLength={128} required autoComplete="off" /></Field></div>
              <IconButton icon={RotateCw} label="Create a strong password" onClick={() => setPassword(randomPassword())} />{password && <CopyButton text={password} label="Copy password" />}
            </div>
            <p className="text-sm text-muted">Save it before you continue. The panel does not store it.</p>
            <Button type="submit" busy={busy === 'password'} disabled={vps.live.state !== 'running'}>Change password</Button>
          </form>
        )}
      </Card>
      <Card title="Reinstall" className="lg:col-span-2">
        <p className="mb-4 max-w-2xl text-muted">Start again with a fresh operating system. The address, the ports and the size stay the same. Everything on the disk and all snapshots are deleted.</p>
        <Button variant="secondary" icon={RotateCw} disabled={!info || !!vps.operation} onClick={() => setReinstalling(true)}>Reinstall</Button>
      </Card>
      {reinstalling && <Reinstall vps={vps} info={info} reload={reload} onClose={() => setReinstalling(false)} />}
    </div>
  );
}

function Reinstall({ vps, info, reload, onClose }) {
  const [os, setOs] = useState(vps.os);
  const [access, setAccess] = useState({ password: randomPassword(), keyIds: [] });
  const [typed, setTyped] = useState('');
  return (
    <FormModal title={`Reinstall ${vps.name}`} submitLabel="Delete everything and reinstall" danger onClose={onClose} submit={async () => {
      if (typed !== vps.name) throw new Error(`Type ${vps.name} to confirm`);
      await post(`/vps/${vps.id}/reinstall`, { os, ...access });
      await reload();
      onClose();
    }}>
      <Field label="Operating system"><select className="field" value={os} onChange={(e) => setOs(e.target.value)}>{info.os.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></Field>
      <RootAccess value={access} onChange={setAccess} />
      <Field label={<>All data on this VPS will be lost. Type <b>{vps.name}</b> to confirm</>}><input className="field" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
    </FormModal>
  );
}

function Delete({ vps }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  return (
    <Card>
      <h2 className="text-lg font-semibold">Delete this VPS</h2>
      <p className="mt-1 mb-5 max-w-xl text-muted">The VPS, its disk, its ports and its snapshots are deleted for good. Backups are kept.</p>
      <Button variant="danger" icon={Trash2} disabled={vps.status === 'provisioning'} onClick={() => setOpen(true)}>Delete VPS</Button>
      {open && <Confirm title={`Delete ${vps.name}?`} label="Delete VPS" confirmText={vps.name} onClose={() => setOpen(false)} action={async () => { await del(`/vps/${vps.id}`); navigate('/vps'); }}>This cannot be undone.</Confirm>}
    </Card>
  );
}

const SECTIONS = {
  overview: ['Overview', Overview], terminal: ['Terminal', TerminalPage], ports: ['Ports', Ports], snapshots: ['Snapshots', Snapshots],
  backups: ['Backups', ({ vps }) => <BackupList only={{ kind: 'vps', id: vps.id }} />], settings: ['Size and access', Settings], delete: ['Delete', Delete],
};
export function VpsPage() {
  const { section } = useParams();
  const { data: vps, reload } = useResource();
  if (!SECTIONS[section]) return <Navigate to={`/vps/${vps.id}/overview`} replace />;
  const [title, Section] = SECTIONS[section];
  const ready = vps.status === 'ready';
  return (
    <Page key={section} title={section === 'overview' ? vps.name : title} intro={section === 'overview' ? `${ENGINE_INFO[vps.engine].name} with ${vps.osLabel}` : undefined} actions={ready && ['overview', 'terminal'].includes(section) && <>
      {section === 'overview' && vps.live.state === 'running' && <Link to={`/vps/${vps.id}/terminal`} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-dark"><SquareTerminal size={16} aria-hidden />Open terminal</Link>}
      <PowerButtons vps={vps} reload={reload} labels />
    </>}>
      {vps.operation && <div className="mb-5"><Working>{vps.operation} is running</Working></div>}
      {vps.status === 'provisioning' && <Working>{vps.progress || 'Preparing'}</Working>}
      {vps.status === 'error' && <Notice tone="bad" className="mb-5">{vps.error}</Notice>}
      {(ready || section === 'delete') && <Section vps={vps} reload={reload} />}
    </Page>
  );
}
