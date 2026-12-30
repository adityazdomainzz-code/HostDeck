import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, Confirm, Field, FormModal, IconButton, Loading, Page, Rows, cx, useToast } from '../components/ui.jsx';
import { del, patch, post, useApi } from '../lib/api.js';
import { megabytes } from '../lib/format.js';

const NUMBERS = [['vcpus', 'Processor cores'], ['memory_mb', 'Memory (MB)'], ['disk_gb', 'Storage (GB)'], ['max_vps', 'VPS'], ['max_sites', 'Websites'], ['max_minecraft', 'Minecraft servers'], ['max_apps', 'Apps'], ['max_databases', 'Databases'], ['max_backups', 'Backups']];
const FRESH = { name: '', price: '', vcpus: 2, memory_mb: 4096, disk_gb: 40, max_vps: 1, max_sites: 3, max_minecraft: 1, max_apps: 1, max_databases: 3, max_backups: 3 };

function PlanForm({ plan, onClose, onSaved }) {
  const [form, setForm] = useState(() => (plan ? Object.fromEntries(Object.keys(FRESH).map((k) => [k, plan[k] ?? ''])) : FRESH));
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  return (
    <FormModal wide title={plan ? `Edit ${plan.name}` : 'Add a plan'} submitLabel={plan ? 'Save plan' : 'Add plan'} onClose={onClose} submit={async () => {
      const body = { ...form, ...Object.fromEntries(NUMBERS.map(([k]) => [k, Number(form[k])])) };
      await (plan ? patch(`/plans/${plan.id}`, body) : post('/plans', body));
      onSaved();
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name"><input className="field" value={form.name} onChange={set('name')} maxLength={40} required /></Field>
        <Field label="Price" hint="Shown on the homepage as you type it. Leave empty to show none."><input className="field" value={form.price} onChange={set('price')} maxLength={40} placeholder="₹199 a month" /></Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">{NUMBERS.map(([k, label]) => <Field key={k} label={label}><input className="field" type="number" min="0" value={form[k]} onChange={set(k)} required /></Field>)}</div>
      <p className="text-sm text-muted">Cores, memory and storage are the total for all of a customer’s VPS and Minecraft servers. Nothing that already runs is stopped when you make a plan smaller.</p>
    </FormModal>
  );
}

export function Plans() {
  const { data, error, reload } = useApi('/plans');
  const [dialog, setDialog] = useState(null);
  const toast = useToast();
  const close = () => setDialog(null);
  return (
    <Page title="Plans" intro="What each customer may use. The homepage shows these plans." actions={<Button icon={Plus} onClick={() => setDialog({ type: 'form' })}>Add plan</Button>}>
      {!data ? <Loading error={error} /> : (
        <div className="stagger grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {data.map((p, i) => (
            <article key={p.id} className="card lift flex flex-col overflow-hidden">
              <div className={cx('metal px-5 py-4', `metal-${i % 4}`)}><h2 className="text-lg font-bold">{p.name}</h2><p className="text-sm">{p.price || 'No price set'}</p></div>
              <div className="flex-1 p-5"><Rows rows={NUMBERS.map(([k, label]) => [label.replace(/ \(.*/, ''), k === 'memory_mb' ? megabytes(p[k]) : k === 'disk_gb' ? `${p[k]} GB` : p[k]])} /></div>
              <div className="flex items-center border-t border-line py-2 pr-2 pl-5"><span className="flex-1 text-sm text-muted">{p.customers === 1 ? '1 customer' : `${p.customers} customers`}</span><IconButton icon={Pencil} label={`Edit ${p.name}`} onClick={() => setDialog({ type: 'form', p })} /><IconButton icon={Trash2} label={`Delete ${p.name}`} onClick={() => setDialog({ type: 'delete', p })} /></div>
            </article>
          ))}
        </div>
      )}
      {dialog?.type === 'form' && <PlanForm plan={dialog.p} onClose={close} onSaved={() => { close(); toast('Plan saved'); reload(); }} />}
      {dialog?.type === 'delete' && <Confirm title={`Delete the ${dialog.p.name} plan?`} label="Delete plan" onClose={close} action={async () => { await del(`/plans/${dialog.p.id}`); await reload(); }}>It disappears from the homepage.</Confirm>}
    </Page>
  );
}
