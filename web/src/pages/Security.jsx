import { useEffect, useState } from 'react';
import { Archive, Download, KeyRound, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Confirm, CopyButton, Empty, Field, FormModal, IconButton, Loading, Modal, Notice, Page, State, Table, Tabs, Toggle, useAction, useToast } from '../components/ui.jsx';
import { api, del, post, useApi } from '../lib/api.js';
import { bytes, dateTime } from '../lib/format.js';

function Firewall() {
  const { data, error, reload } = useApi('/firewall');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ action: 'allow', port: '', proto: 'tcp', from: '', comment: '' });
  const [busy, run] = useAction();
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value.trimStart() }));
  if (!data) return <Loading error={error} />;
  return (
    <div className="space-y-5">
      <Card><div className="flex items-center justify-between gap-4"><div><h2 className="font-semibold">Firewall is {data.active ? 'on' : 'off'}</h2><p className="text-sm text-muted">{data.active ? 'Only the ports listed below can be reached.' : 'Every open port of this server can be reached from the internet.'}</p></div>
        <Toggle label="Firewall" checked={data.active} disabled={busy === 'toggle'} onChange={(active) => run('toggle', async () => { await post('/firewall/toggle', { active }); await reload(); }, `Firewall is ${active ? 'on' : 'off'}`)} /></div></Card>
      <Card flush title="Rules" actions={<Button small icon={Plus} onClick={() => setAdding(true)}>Add rule</Button>}>
        <p className="px-5 pb-3 text-sm text-muted">Ports forwarded to a VPS and apps without a domain are managed on their own pages and are not limited by these rules.</p>
        <Table head={['Port', 'Protocol', 'Action', 'Source', 'Note', '']}>
          {data.rules.map((r) => (
            <tr key={r.spec}>
              <td className="td font-medium">{r.port || r.spec}</td><td className="td uppercase">{r.proto}</td><td className="td"><Badge tone={r.action === 'allow' ? 'good' : r.action === 'limit' ? 'warn' : 'bad'}>{{ allow: 'Allow', limit: 'Rate limit' }[r.action] || 'Block'}</Badge></td>
              <td className="td">{r.from === 'any' ? 'Anywhere' : r.from}</td><td className="td text-muted">{r.comment}</td>
              <td className="td"><IconButton icon={Trash2} className="ml-auto" label={`Delete rule ${r.spec}`} disabled={!!busy} onClick={() => run(r.spec, async () => { await post('/firewall/delete', { spec: r.spec }); await reload(); }, 'Rule deleted')} /></td>
            </tr>
          ))}
        </Table>
      </Card>
      {adding && (
        <FormModal title="Add firewall rule" submitLabel="Add rule" onClose={() => setAdding(false)} submit={async () => { await post('/firewall/rules', form); await reload(); setAdding(false); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Action"><select className="field" value={form.action} onChange={set('action')}><option value="allow">Allow</option><option value="limit">Rate limit</option><option value="deny">Block</option></select></Field>
            <Field label="Protocol"><select className="field" value={form.proto} onChange={set('proto')}><option value="tcp">TCP</option><option value="udp">UDP</option><option value="any">Both</option></select></Field>
          </div>
          <Field label="Port" hint="One port, or a range such as 3000:3010."><input className="field" value={form.port} onChange={set('port')} pattern="\d{1,5}(:\d{1,5})?" required /></Field>
          <Field label="Source" hint="An IP address or network. Leave empty for everyone."><input className="field" value={form.from} onChange={set('from')} placeholder="203.0.113.7" /></Field>
          <Field label="Note"><input className="field" value={form.comment} onChange={set('comment')} maxLength={60} /></Field>
        </FormModal>
      )}
    </div>
  );
}

function Keys() {
  const { data, error, reload } = useApi('/ssh-keys');
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState({ name: '', publicKey: '' });
  const [busy, run] = useAction();
  const close = () => setDialog(null);
  const open = (type) => { setForm({ name: '', publicKey: '' }); setDialog({ type }); };
  const name = <Field label="Name"><input className="field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,39}" placeholder="laptop" required /></Field>;
  const buttons = <div className="flex flex-wrap gap-2"><Button small variant="secondary" icon={KeyRound} onClick={() => open('generate')}>Generate key</Button><Button small icon={Plus} onClick={() => open('add')}>Add key</Button></div>;
  if (!data) return <Loading error={error} />;
  return (
    <Card flush title="SSH keys" actions={buttons}>
      {data.length === 0 ? <Empty icon={KeyRound} title="The vault is empty">Store public keys here and choose them when you create a VPS.</Empty> : (
        <Table head={['Name', 'Fingerprint', 'Root access to this server', '']}>
          {data.map((k) => (
            <tr key={k.id}>
              <td className="td font-medium">{k.name}</td><td className="td font-mono text-[13px] break-all text-muted">{k.fingerprint}</td>
              <td className="td"><Toggle label={`Root access for ${k.name}`} checked={k.on_host} disabled={!!busy} onChange={(onHost) => run(k.id, async () => { await api(`/ssh-keys/${k.id}`, { method: 'PATCH', body: { onHost } }); await reload(); }, onHost ? `${k.name} can now sign in to this server as root` : `${k.name} can no longer sign in to this server`)} /></td>
              <td className="td"><div className="flex justify-end"><CopyButton text={k.public_key} label={`Copy public key ${k.name}`} /><IconButton icon={Trash2} label={`Delete ${k.name}`} onClick={() => setDialog({ type: 'delete', k })} /></div></td>
            </tr>
          ))}
        </Table>
      )}
      {dialog?.type === 'add' && <FormModal title="Add SSH key" submitLabel="Add key" onClose={close} submit={async () => { await post('/ssh-keys', form); await reload(); close(); }}>{name}<Field label="Public key" hint="Usually found in ~/.ssh/id_ed25519.pub on your computer."><textarea className="field font-mono text-sm" rows={4} value={form.publicKey} onChange={(e) => setForm({ ...form, publicKey: e.target.value })} placeholder="ssh-ed25519 AAAA…" required /></Field></FormModal>}
      {dialog?.type === 'generate' && <FormModal title="Generate SSH key" submitLabel="Generate key" onClose={close} submit={async () => { const key = await post('/ssh-keys/generate', { name: form.name }); await reload(); setDialog({ type: 'private', key }); }}>{name}<p className="text-sm text-muted">You get the private key once. The server keeps only the public key.</p></FormModal>}
      {dialog?.type === 'private' && (
        <Modal title={`Private key ${dialog.key.name}`} onClose={close} footer={<><a className="inline-flex min-h-10 items-center rounded-lg border border-line px-4 font-medium" download={dialog.key.name} href={`data:application/octet-stream,${encodeURIComponent(dialog.key.privateKey)}`}>Download</a><Button onClick={close}>I saved the key</Button></>}>
          <Notice tone="warn">Save this key now. It is not stored on the server and cannot be shown again.</Notice>
          <div className="relative"><pre className="overflow-x-auto rounded-xl bg-canvas p-4 text-[13px]">{dialog.key.privateKey}</pre><div className="absolute top-1 right-1"><CopyButton text={dialog.key.privateKey} label="Copy private key" /></div></div>
        </Modal>
      )}
      {dialog?.type === 'delete' && <Confirm title={`Delete ${dialog.k.name}?`} label="Delete key" onClose={close} action={async () => { await del(`/ssh-keys/${dialog.k.id}`); await reload(); }}>{dialog.k.on_host ? 'This key also loses access to this server. ' : ''}VPS instances that already use the key keep it.</Confirm>}
    </Card>
  );
}

const KINDS = { vps: 'VPS', site: 'Website', app: 'App', database: 'Database' };
function Backups() {
  const { data, error, reload } = useApi('/backups', 4000);
  const [dialog, setDialog] = useState(null);
  const [target, setTarget] = useState('');
  const [schedule, setSchedule] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();
  const close = () => setDialog(null);
  if (!data) return <Loading error={error} />;
  const plan = schedule || data.schedule;
  const exists = (b) => data.targets.some((t) => t.kind === b.kind && t.id === b.ref_id);
  const create = <Button small icon={Plus} disabled={!data.targets.length} onClick={() => { setTarget(`${data.targets[0].kind}:${data.targets[0].id}`); setDialog({ type: 'create' }); }}>Create backup</Button>;
  return (
    <div className="space-y-5">
      <Card title="Daily backups" actions={<Toggle label="Daily backups" checked={plan.enabled} onChange={(enabled) => setSchedule({ ...plan, enabled })} />}>
        <p className="mb-4 text-sm text-muted">Backs up every VPS, website, app and database. Apps pause while they are copied. Files are kept on this server in {data.directory}, so download important ones.</p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Start at (server time)"><select className="field" value={plan.hour} onChange={(e) => setSchedule({ ...plan, hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select></Field>
          <Field label="Copies to keep"><input className="field" type="number" min="1" max="90" value={plan.keep} onChange={(e) => setSchedule({ ...plan, keep: Number(e.target.value) })} /></Field>
          <Button disabled={!schedule} busy={busy === 'schedule'} onClick={() => run('schedule', async () => { await api('/backups/schedule', { method: 'PUT', body: schedule }); await reload(); setSchedule(null); }, 'Schedule saved')}>Save schedule</Button>
        </div>
      </Card>
      <Card flush title="Backups" actions={create}>
        {data.backups.length === 0 ? <Empty icon={Archive} title="No backups yet">Create a VPS, website, app or database first, then back it up here.</Empty> : (
          <Table head={['Name', 'Created', 'Size', 'Status', '']}>
            {data.backups.map((b) => (
              <tr key={b.id}>
                <td className="td"><span className="font-medium">{b.label}</span><div className="text-[13px] text-muted">{KINDS[b.kind]}{b.scheduled && ', daily'}</div>{b.error && <p className="max-w-md text-[13px] text-bad">{b.error}</p>}</td>
                <td className="td whitespace-nowrap text-muted">{dateTime(b.created)}</td><td className="td whitespace-nowrap tabular-nums">{b.size ? bytes(b.size) : ''}</td>
                <td className="td">{['running', 'restoring'].includes(b.status) ? <Badge tone="brand">{b.status === 'running' ? 'In progress' : 'Restoring'}</Badge> : <State value={b.status} />}</td>
                <td className="td"><div className="flex items-center justify-end">
                  {b.status === 'ready' && <><Button small variant="secondary" className="mr-1" disabled={!exists(b)} title={exists(b) ? undefined : 'The original no longer exists. You can still download the backup.'} onClick={() => setDialog({ type: 'restore', b })}>Restore</Button>
                    <a href={`/api/backups/${b.id}/download`} download aria-label={`Download backup of ${b.label}`} title="Download" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-ink"><Download size={17} /></a></>}
                  <IconButton icon={Trash2} label={`Delete backup of ${b.label}`} disabled={b.status !== 'ready' && b.status !== 'error'} onClick={() => setDialog({ type: 'delete', b })} />
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {dialog?.type === 'create' && <FormModal title="Create backup" submitLabel="Create backup" onClose={close} submit={async () => { const [kind, id] = target.split(':'); await post('/backups', { kind, id: Number(id) }); await reload(); close(); toast('Backup started'); }}>
        <Field label="What to back up"><select className="field" value={target} onChange={(e) => setTarget(e.target.value)}>{data.targets.map((t) => <option key={`${t.kind}:${t.id}`} value={`${t.kind}:${t.id}`}>{KINDS[t.kind]}: {t.label}</option>)}</select></Field></FormModal>}
      {dialog?.type === 'restore' && <Confirm title={`Restore ${dialog.b.label}?`} label="Restore backup" confirmText={dialog.b.label} onClose={close} action={async () => { await post(`/backups/${dialog.b.id}/restore`); await reload(); toast(`Restoring ${dialog.b.label}. The list shows when it is done.`); }}>Its current data is replaced with the copy from {dateTime(dialog.b.created)}.{dialog.b.kind === 'vps' && ' Snapshots of an LXC or QEMU VPS are removed.'}</Confirm>}
      {dialog?.type === 'delete' && <Confirm title="Delete this backup?" label="Delete backup" onClose={close} action={async () => { await del(`/backups/${dialog.b.id}`); await reload(); }}>The copy of {dialog.b.label} from {dateTime(dialog.b.created)} is deleted for good.</Confirm>}
    </div>
  );
}

function PanelSettings() {
  const { data, error, reload } = useApi('/settings');
  const [form, setForm] = useState(null);
  const [password, setPassword] = useState({ current: '', next: '' });
  const [busy, run] = useAction();
  useEffect(() => { if (data) setForm({ acmeEmail: data.acmeEmail, panelDomain: data.panelDomain }); }, [data]);
  if (!form) return <Loading error={error} />;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card title="Panel address">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run('settings', async () => { await api('/settings', { method: 'PATCH', body: form }); await reload(); }, 'Settings saved'); }}>
          <Field label="Domain for this panel" hint="Opens the panel with a trusted certificate. Point the domain to this server first. The current address keeps working."><input className="field" value={form.panelDomain} onChange={(e) => setForm({ ...form, panelDomain: e.target.value.trim().toLowerCase() })} placeholder="panel.example.com" /></Field>
          <Field label="Email for certificates" hint="Let’s Encrypt can use it to reach you about problems."><input className="field" type="email" value={form.acmeEmail} onChange={(e) => setForm({ ...form, acmeEmail: e.target.value.trim() })} /></Field>
          <Button type="submit" busy={busy === 'settings'}>Save</Button>
        </form>
      </Card>
      <Card title="Panel password">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run('password', async () => { await post('/password', password); setPassword({ current: '', next: '' }); }, 'Password changed. Other sessions were signed out.'); }}>
          <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
          <Field label="Current password"><input className="field" type="password" autoComplete="current-password" value={password.current} onChange={(e) => setPassword({ ...password, current: e.target.value })} required /></Field>
          <Field label="New password" hint="At least 12 characters."><input className="field" type="password" autoComplete="new-password" minLength={12} value={password.next} onChange={(e) => setPassword({ ...password, next: e.target.value })} required /></Field>
          <Button type="submit" busy={busy === 'password'}>Change password</Button>
        </form>
      </Card>
    </div>
  );
}

const TABS = { firewall: ['Firewall', Firewall], keys: ['SSH keys', Keys], backups: ['Backups', Backups], settings: ['Panel settings', PanelSettings] };
export function Security() {
  const [tab, setTab] = useState('firewall');
  const Tab = TABS[tab][1];
  return (
    <Page title="Security & Backups" intro="Control who can reach this server and keep copies of your data.">
      <Tabs tabs={Object.entries(TABS).map(([id, [label]]) => [id, label])} value={tab} onChange={setTab} />
      <Tab />
    </Page>
  );
}
