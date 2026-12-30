import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Field, FormModal, IconButton, Loading, Page, Table, Toggle, useAction } from '../components/ui.jsx';
import { post, useApi } from '../lib/api.js';

export function Firewall() {
  const { data, error, reload } = useApi('/firewall');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ action: 'allow', port: '', proto: 'tcp', from: '', comment: '' });
  const [busy, run] = useAction();
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value.trimStart() }));
  if (!data) return <Page title="Firewall"><Loading error={error} /></Page>;
  return (
    <Page title="Firewall" intro="Decide which ports of this server can be reached from the internet.">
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
    </Page>
  );
}
