import { useState } from 'react';
import { Database, KeyRound, Plus, Trash2 } from 'lucide-react';
import { Button, Card, Confirm, Empty, Field, FormModal, IconButton, Loading, Modal, Notice, Page, Secret, Table } from '../components/ui.jsx';
import { del, post, useApi } from '../lib/api.js';
import { bytes } from '../lib/format.js';
import { useIsAdmin } from '../lib/session.js';

const LABELS = { host: 'Host', port: 'Port', database: 'Database', username: 'Username', password: 'Password', path: 'File' };

export function Databases() {
  const admin = useIsAdmin();
  const { data, error, reload } = useApi('/databases', 20000);
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState({ engine: 'mysql', name: '' });
  const close = () => setDialog(null);
  const add = <Button icon={Plus} disabled={!data} onClick={() => { setForm({ engine: 'mysql', name: '' }); setDialog({ type: 'create' }); }}>Create database</Button>;
  const engine = (id) => data.engines.find((e) => e.id === id);
  return (
    <Page title="Databases" intro={`${admin ? 'MySQL, PostgreSQL and SQLite' : 'MySQL'} databases for your websites. They accept connections from this server only.`} actions={add}>
      {data?.engines.filter((e) => !e.ok).map((e) => <Notice key={e.id} tone="warn" className="mb-4">{e.label} is not running.</Notice>)}
      {!data ? <Loading error={error} /> : (
        <Card flush>
          {data.databases.length === 0 ? <Empty icon={Database} title="No databases yet" action={add}>Create one and you get a user and a strong password with it.</Empty> : (
            <Table head={['Name', 'Type', 'Size', '']}>
              {data.databases.map((d) => (
                <tr key={d.id}>
                  <td className="td font-medium">{d.name}{d.path && <div className="text-[13px] font-normal text-muted">{d.path}</div>}{admin && d.owner && <div className="text-[13px] font-normal text-muted">Customer: {d.owner}</div>}</td><td className="td">{engine(d.engine).label}</td><td className="td tabular-nums">{bytes(d.size)}</td>
                  <td className="td"><div className="flex justify-end">
                    {d.engine !== 'sqlite' && <IconButton icon={KeyRound} label={`New password for ${d.name}`} onClick={() => setDialog({ type: 'password', d })} />}
                    <IconButton icon={Trash2} label={`Delete ${d.name}`} onClick={() => setDialog({ type: 'delete', d })} />
                  </div></td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
      {dialog?.type === 'create' && (
        <FormModal title="Create a database" submitLabel="Create database" onClose={close} submit={async () => { const { connection } = await post('/databases', form); await reload(); setDialog({ type: 'secrets', connection }); }}>
          <Field label="Type"><select className="field" value={form.engine} onChange={(e) => setForm({ ...form, engine: e.target.value })}>{data.engines.map((e) => <option key={e.id} value={e.id} disabled={!e.ok}>{e.label}</option>)}</select></Field>
          <Field label="Name" hint="Lowercase letters, digits and underscores. The user gets the same name."><input className="field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} pattern="[a-z][a-z0-9_]{0,30}" required autoComplete="off" /></Field>
        </FormModal>
      )}
      {dialog?.type === 'secrets' && (
        <Modal title="Connection details" onClose={close} footer={<Button onClick={close}>Done</Button>}>
          {dialog.connection.password && <Notice tone="warn">Save the password now. It is not shown again.</Notice>}
          <div>{Object.entries(dialog.connection).map(([k, v]) => <Secret key={k} label={LABELS[k]} value={v} />)}</div>
        </Modal>
      )}
      {dialog?.type === 'password' && (
        <FormModal title={`New password for ${dialog.d.name}?`} submitLabel="Create new password" onClose={close} submit={async () => { const { connection } = await post(`/databases/${dialog.d.id}/password`); setDialog({ type: 'secrets', connection }); }}>
          <p>Apps that use the current password lose their connection until you update them.</p>
        </FormModal>
      )}
      {dialog?.type === 'delete' && <Confirm title={`Delete ${dialog.d.name}?`} label="Delete database" confirmText={dialog.d.name} onClose={close} action={async () => { await del(`/databases/${dialog.d.id}`); await reload(); }}>All data in it is deleted for good. Backups are kept.</Confirm>}
    </Page>
  );
}
