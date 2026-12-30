import { useState } from 'react';
import { Ban, KeyRound, LockOpen, Trash2, Users } from 'lucide-react';
import { Badge, Button, Card, Confirm, Empty, IconButton, Loading, Modal, Notice, Page, Secret, Table, useAction } from '../components/ui.jsx';
import { del, patch, post, useApi } from '../lib/api.js';
import { dateTime, megabytes } from '../lib/format.js';

const PARTS = [['vps', 'VPS', 'VPS'], ['sites', 'website', 'websites'], ['minecraft', 'Minecraft server', 'Minecraft servers'], ['apps', 'app', 'apps'], ['databases', 'database', 'databases']];
const summary = (u) => PARTS.filter(([k]) => u[k]).map(([k, one, many]) => `${u[k]} ${u[k] === 1 ? one : many}`).join(', ') || 'Nothing yet';

export function Customers() {
  const { data, error, reload } = useApi('/users', 15_000);
  const { data: plans } = useApi('/plans');
  const [dialog, setDialog] = useState(null);
  const [busy, run] = useAction();
  const close = () => setDialog(null);
  const waiting = data?.filter((u) => !u.plan_id && !u.blocked).length;
  return (
    <Page title="Customers" intro="People who created an account. They see only their own servers and websites.">
      {waiting > 0 && <Notice className="mb-5">{waiting === 1 ? '1 customer is' : `${waiting} customers are`} waiting for a plan. Choose one in the list to switch the account on.</Notice>}
      {!data || !plans ? <Loading error={error} /> : (
        <Card flush>
          {data.length === 0 ? <Empty icon={Users} title="No customers yet">Accounts created on your homepage are listed here.</Empty> : (
            <Table head={['Customer', 'Plan', 'Uses', 'Since', '']}>
              {data.map((u) => (
                <tr key={u.id}>
                  <td className="td"><span className="flex items-center gap-2 font-medium">{u.username}{u.blocked && <Badge tone="bad">Blocked</Badge>}</span><span className="text-[13px] text-muted">{u.email}</span></td>
                  <td className="td"><select className="field min-w-36" aria-label={`Plan of ${u.username}`} value={u.plan_id || 0} disabled={busy === u.id} onChange={(e) => { const planId = Number(e.target.value); run(u.id, async () => { await patch(`/users/${u.id}`, { planId }); await reload(); }, planId ? `${u.username} now has the ${plans.find((p) => p.id === planId).name} plan` : `${u.username} has no plan now`); }}><option value={0}>No plan</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></td>
                  <td className="td text-sm">{summary(u.usage)}{u.usage.memoryMb > 0 && <span className="block text-muted">{megabytes(u.usage.memoryMb)} memory</span>}</td>
                  <td className="td whitespace-nowrap text-muted">{dateTime(u.created)}</td>
                  <td className="td"><div className="flex justify-end">
                    <IconButton icon={KeyRound} label={`New password for ${u.username}`} onClick={() => setDialog({ type: 'password', u })} />
                    <IconButton icon={u.blocked ? LockOpen : Ban} label={`${u.blocked ? 'Unblock' : 'Block'} ${u.username}`} onClick={() => (u.blocked ? run(u.id, async () => { await patch(`/users/${u.id}`, { blocked: false }); await reload(); }, `${u.username} can sign in again`) : setDialog({ type: 'block', u }))} />
                    <IconButton icon={Trash2} label={`Delete ${u.username}`} onClick={() => setDialog({ type: 'delete', u })} />
                  </div></td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
      {dialog?.type === 'password' && <Confirm danger={false} title={`New password for ${dialog.u.username}?`} label="Create new password" onClose={() => setDialog((d) => (d?.type === 'password' ? null : d))} action={async () => { const { password } = await post(`/users/${dialog.u.id}/password`); setDialog({ type: 'secret', u: dialog.u, password }); }}>The old password stops working and the customer is signed out everywhere.</Confirm>}
      {dialog?.type === 'secret' && <Modal title={`New password for ${dialog.u.username}`} onClose={close} footer={<Button onClick={close}>Done</Button>}><Notice tone="warn">Send it to the customer now. It is not shown again.</Notice><Secret label="Password" value={dialog.password} /></Modal>}
      {dialog?.type === 'block' && <Confirm title={`Block ${dialog.u.username}?`} label="Block customer" onClose={close} action={async () => { await patch(`/users/${dialog.u.id}`, { blocked: true }); await reload(); }}>The customer is signed out and cannot sign in. Their servers and websites keep running until you stop them.</Confirm>}
      {dialog?.type === 'delete' && <Confirm title={`Delete ${dialog.u.username}?`} label="Delete customer" confirmText={dialog.u.username} onClose={close} action={async () => { await del(`/users/${dialog.u.id}`); await reload(); }}>The account is deleted for good. Delete the customer’s servers, websites and backups first.</Confirm>}
    </Page>
  );
}
