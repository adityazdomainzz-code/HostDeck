import { useState } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { Button, Card, Confirm, CopyButton, Empty, Field, FormModal, IconButton, Loading, Modal, Notice, Page, Table, Toggle, useAction } from '../components/ui.jsx';
import { api, del, post, useApi } from '../lib/api.js';
import { useIsAdmin } from '../lib/session.js';

export function SshKeys() {
  const admin = useIsAdmin();
  const { data, error, reload } = useApi('/ssh-keys');
  const [dialog, setDialog] = useState(null);
  const [form, setForm] = useState({ name: '', publicKey: '' });
  const [busy, run] = useAction();
  const close = () => setDialog(null);
  const open = (type) => { setForm({ name: '', publicKey: '' }); setDialog({ type }); };
  const name = <Field label="Name"><input className="field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,39}" placeholder="laptop" required /></Field>;
  const buttons = <div className="flex flex-wrap gap-2"><Button variant="secondary" icon={KeyRound} onClick={() => open('generate')}>Generate key</Button><Button icon={Plus} onClick={() => open('add')}>Add key</Button></div>;
  if (!data) return <Page title="SSH keys"><Loading error={error} /></Page>;
  return (
    <Page title="SSH keys" intro="Sign in to your servers without a password." actions={buttons}><Card flush>
      {data.length === 0 ? <Empty icon={KeyRound} title="The vault is empty">Store public keys here and choose them when you create a VPS.</Empty> : (
        <Table head={['Name', 'Fingerprint', ...(admin ? ['Root access to this server'] : []), '']}>
          {data.map((k) => (
            <tr key={k.id}>
              <td className="td font-medium">{k.name}</td><td className="td font-mono text-[13px] break-all text-muted">{k.fingerprint}</td>
              {admin && <td className="td"><Toggle label={`Root access for ${k.name}`} checked={k.on_host} disabled={!!busy} onChange={(onHost) => run(k.id, async () => { await api(`/ssh-keys/${k.id}`, { method: 'PATCH', body: { onHost } }); await reload(); }, onHost ? `${k.name} can now sign in to this server as root` : `${k.name} can no longer sign in to this server`)} /></td>}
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
    </Card></Page>
  );
}
