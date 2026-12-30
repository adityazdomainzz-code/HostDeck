import { useState } from 'react';
import { Archive, Download, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Confirm, Empty, Field, FormModal, IconButton, Loading, Page, State, Table, Toggle, useAction, useToast } from '../components/ui.jsx';
import { api, del, post, useApi } from '../lib/api.js';
import { bytes, dateTime } from '../lib/format.js';

const KINDS = { vps: 'VPS', site: 'Website', app: 'App', database: 'Database', minecraft: 'Minecraft' };
/** Backups of everything, or with `only` just those of one VPS, website or Minecraft server. */
export function BackupList({ only }) {
  const { data, error, reload } = useApi('/backups', 4000);
  const [dialog, setDialog] = useState(null);
  const [target, setTarget] = useState('');
  const [schedule, setSchedule] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();
  const close = () => setDialog(null);
  if (!data) return <Loading error={error} />;
  const plan = schedule || data.schedule;
  const rows = only ? data.backups.filter((b) => b.kind === only.kind && b.ref_id === only.id) : data.backups;
  const exists = (b) => data.targets.some((t) => t.kind === b.kind && t.id === b.ref_id);
  const create = <Button small icon={Plus} busy={busy === 'create'} disabled={!data.targets.length} onClick={() => { if (only) return run('create', async () => { await post('/backups', only); await reload(); }, 'Backup started'); setTarget(`${data.targets[0].kind}:${data.targets[0].id}`); return setDialog({ type: 'create' }); }}>Create backup</Button>;
  return (
    <div className="space-y-5">
      {!only && plan && <Card title="Daily backups" actions={<Toggle label="Daily backups" checked={plan.enabled} onChange={(enabled) => setSchedule({ ...plan, enabled })} />}>
        <p className="mb-4 text-sm text-muted">Backs up every VPS, website, Minecraft server, app and database. Apps pause while they are copied. Files are kept on this server in {data.directory}, so download important ones.</p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Start at (server time)"><select className="field" value={plan.hour} onChange={(e) => setSchedule({ ...plan, hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select></Field>
          <Field label="Copies to keep"><input className="field" type="number" min="1" max="90" value={plan.keep} onChange={(e) => setSchedule({ ...plan, keep: Number(e.target.value) })} /></Field>
          <Button disabled={!schedule} busy={busy === 'schedule'} onClick={() => run('schedule', async () => { await api('/backups/schedule', { method: 'PUT', body: schedule }); await reload(); setSchedule(null); }, 'Schedule saved')}>Save schedule</Button>
        </div>
      </Card>}
      <Card flush title="Backups" actions={create}>
        {rows.length === 0 ? <Empty icon={Archive} title="No backups yet">{only ? 'A backup is a full copy that you can restore or download.' : 'Create a VPS, website, app or database first, then back it up here.'}</Empty> : (
          <Table head={['Name', 'Created', 'Size', 'Status', '']}>
            {rows.map((b) => (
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

export const Backups = () => (
  <Page title="Backups" intro="Full copies that you can restore here or download."><BackupList /></Page>
);
