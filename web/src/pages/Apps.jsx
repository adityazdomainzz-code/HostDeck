import { useState } from 'react';
import { Cloud, Code, ExternalLink, KeyRound, Newspaper, PenTool, Play, ScrollText, Square, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Confirm, Field, FormModal, IconButton, Loading, Logs, Modal, Notice, Page, Secret, State, Table, useAction, useToast } from '../components/ui.jsx';
import { del, post, useApi } from '../lib/api.js';
import { megabytes } from '../lib/format.js';
import { useIsAdmin } from '../lib/session.js';

const ICONS = { wordpress: PenTool, ghost: Newspaper, nextcloud: Cloud, nodejs: Code };

function Install({ app, onClose, onDone }) {
  const admin = useIsAdmin();
  const [form, setForm] = useState({ slug: app.id, domain: '', repo: '', startCommand: '' });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  return (
    <FormModal title={`Install ${app.name}`} submitLabel="Install" onClose={onClose} submit={async () => { await post('/apps', { type: app.id, ...form, domain: form.domain.trim().toLowerCase() }); onDone(); }}>
      <Field label="Name" hint="Lowercase letters, digits and dashes."><input className="field" value={form.slug} onChange={set('slug')} pattern="[a-z]([a-z0-9\-]{0,28}[a-z0-9])" required /></Field>
      <Field label="Domain" hint="Point its DNS to this server first. HTTPS is set up automatically."><input className="field" value={form.domain} onChange={set('domain')} placeholder="blog.example.com" required={!admin} /></Field>
      {admin && !form.domain && <Notice tone="warn">Without a domain the app opens on a public port of this server, without HTTPS. Use this only for testing.</Notice>}
      {app.options.repo && <Field label="Git repository" hint="A public https:// address. Leave empty for a sample app."><input className="field" value={form.repo} onChange={set('repo')} placeholder="https://github.com/you/your-app" /></Field>}
      {app.options.startCommand && <Field label="Start command" hint="Your app must listen on the PORT variable."><input className="field font-mono" value={form.startCommand} onChange={set('startCommand')} placeholder="npm start" /></Field>}
    </FormModal>
  );
}
function AppLogs({ app, onClose }) {
  const { data, error } = useApi(`/apps/${app.id}/logs`, 5000);
  return <Modal wide title={`Logs of ${app.slug}`} onClose={onClose}>{error ? <Notice tone="bad">{error.message}</Notice> : <Logs>{data?.logs}</Logs>}</Modal>;
}

export function Apps() {
  const { data, error, reload } = useApi('/apps', 4000);
  const [dialog, setDialog] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();
  const admin = useIsAdmin();
  const close = () => setDialog(null);
  if (!data) return <Page title="App store"><Loading error={error} /></Page>;
  return (
    <Page title="App store" intro="Ready-made apps, each with its own database and private storage.">
      <div className="stagger grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {data.catalog.map((a) => {
          const Icon = ICONS[a.id];
          return (
            <article key={a.id} className="card lift flex flex-col p-5">
              <span className="mb-4 grid size-11 place-items-center rounded-xl bg-brand-soft text-brand"><Icon size={20} aria-hidden /></span>
              <div className="flex items-center gap-2"><h2 className="font-semibold">{a.name}</h2><Badge>{a.category}</Badge></div>
              <p className="mt-1 mb-4 flex-1 text-sm text-muted">{a.description} Needs about {megabytes(a.memoryMb)} of memory.</p>
              <Button onClick={() => setDialog({ type: 'install', a })}>Install</Button>
            </article>
          );
        })}
      </div>
      {data.installed.length > 0 && (
        <Card flush title="Installed apps" className="mt-6">
          <Table head={['Name', 'App', 'Status', '']}>
            {data.installed.map((a) => (
              <tr key={a.id}>
                <td className="td"><span className="font-medium">{a.slug}</span>{a.status === 'ready' && <a href={a.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-[13px] text-brand">{a.url}<ExternalLink size={12} aria-hidden /></a>}{a.error && <p className="max-w-md text-[13px] break-words text-bad">{a.error}</p>}</td>
                <td className="td">{a.name}{admin && a.owner && <div className="text-[13px] text-muted">Customer: {a.owner}</div>}</td><td className="td"><State value={a.state} /></td>
                <td className="td"><div className="flex justify-end">
                  {a.status === 'ready' && <>
                    {a.state === 'running'
                      ? <IconButton icon={Square} label={`Stop ${a.slug}`} disabled={!!busy} onClick={() => run(a.id, async () => { await post(`/apps/${a.id}/stop`); await reload(); }, `${a.slug} was stopped`)} />
                      : <IconButton icon={Play} label={`Start ${a.slug}`} disabled={!!busy} onClick={() => run(a.id, async () => { await post(`/apps/${a.id}/start`); await reload(); }, `${a.slug} was started`)} />}
                    <IconButton icon={KeyRound} label={`Passwords of ${a.slug}`} onClick={() => setDialog({ type: 'secrets', a })} />
                    <IconButton icon={ScrollText} label={`Logs of ${a.slug}`} onClick={() => setDialog({ type: 'logs', a })} />
                  </>}
                  <IconButton icon={Trash2} label={`Delete ${a.slug}`} disabled={a.status === 'installing'} onClick={() => setDialog({ type: 'delete', a })} />
                </div></td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      {dialog?.type === 'install' && <Install app={dialog.a} onClose={close} onDone={() => { close(); toast('Installation started. This can take a few minutes.'); reload(); }} />}
      {dialog?.type === 'logs' && <AppLogs app={dialog.a} onClose={close} />}
      {dialog?.type === 'secrets' && <Modal title={dialog.a.slug} onClose={close}><div><Secret label="Address" value={dialog.a.url} />{Object.entries(dialog.a.credentials).map(([k, v]) => <Secret key={k} label={k} value={v} />)}</div></Modal>}
      {dialog?.type === 'delete' && <Confirm title={`Delete ${dialog.a.slug}?`} label="Delete app" confirmText={dialog.a.slug} onClose={close} action={async () => { await del(`/apps/${dialog.a.id}`); await reload(); }}>The app, its database and all of its files are deleted for good. Backups are kept.</Confirm>}
    </Page>
  );
}
