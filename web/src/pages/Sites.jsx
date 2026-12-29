import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Folder, Globe, Lock, LockOpen, Plus, ScrollText, Settings, Trash2, X } from 'lucide-react';
import { Badge, Button, Card, Confirm, Empty, Field, FormModal, IconButton, Loading, Logs, Modal, Notice, Page, State, Table, Toggle, useAction, useToast } from '../components/ui.jsx';
import { api, del, post, useApi } from '../lib/api.js';

const TYPES = {
  static: ['Static files', 'HTML, CSS and JavaScript'], php: ['PHP', 'WordPress, Laravel and other PHP code'], node: ['Node.js', 'Runs your own Node.js server'],
  proxy: ['Proxy', 'Sends visitors to an app or a VPS'], redirect: ['Redirect', 'Sends visitors to another address'],
};

function SiteForm({ site, phpVersions, publicIp, onClose, onSaved }) {
  const [form, setForm] = useState({
    domain: site?.domain || '', type: site?.type || 'static', ssl: site?.ssl || 'auto', www: site?.www ?? true, target: site?.target || '',
    phpVersion: site?.php_version || phpVersions[0] || '', startCommand: site?.start_command || 'npm start', redirects: site?.redirects || [],
  });
  const set = (change) => setForm((f) => ({ ...f, ...change }));
  const editRedirect = (i, change) => set({ redirects: form.redirects.map((r, n) => (n === i ? { ...r, ...change } : r)) });
  const submit = async () => {
    const { domain, ...rest } = form;
    onSaved(site ? await api(`/sites/${site.id}`, { method: 'PATCH', body: rest }) : await post('/sites', form), !site);
  };
  return (
    <FormModal wide title={site ? site.domain : 'Add a website'} submitLabel={site ? 'Save changes' : 'Add website'} submit={submit} onClose={onClose}>
      {!site && <Field label="Domain" hint={publicIp ? `Create a DNS A record that points to ${publicIp}. The certificate is issued as soon as it does.` : 'Point the domain’s DNS to this server.'}>
        <input className="field" value={form.domain} onChange={(e) => set({ domain: e.target.value.trim().toLowerCase() })} placeholder="example.com" required autoComplete="off" /></Field>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" hint={TYPES[form.type][1]}><select className="field" value={form.type} onChange={(e) => set({ type: e.target.value })}>{Object.entries(TYPES).map(([id, [label]]) => <option key={id} value={id} disabled={id === 'php' && !phpVersions.length}>{label}</option>)}</select></Field>
        <Field label="HTTPS" hint={{ auto: 'Free certificate, renewed automatically.', internal: 'Browsers show a warning. For testing or behind a proxy.', off: 'Visitors are not protected.' }[form.ssl]}>
          <select className="field" value={form.ssl} onChange={(e) => set({ ssl: e.target.value })}><option value="auto">Automatic (Let’s Encrypt)</option><option value="internal">Self-signed</option><option value="off">Off</option></select></Field>
        {form.type === 'php' && <Field label="PHP version"><select className="field" value={form.phpVersion} onChange={(e) => set({ phpVersion: e.target.value })}>{phpVersions.map((v) => <option key={v}>{v}</option>)}</select></Field>}
        {form.type === 'node' && <Field label="Start command" hint="Your app must listen on the PORT variable."><input className="field font-mono" value={form.startCommand} onChange={(e) => set({ startCommand: e.target.value })} required /></Field>}
        {form.type === 'proxy' && <Field label="Send visitors to" hint="Address and port of an app or VPS."><input className="field" value={form.target} onChange={(e) => set({ target: e.target.value })} placeholder="10.77.0.10:3000" required /></Field>}
        {form.type === 'redirect' && <Field label="Redirect to"><input className="field" type="url" value={form.target} onChange={(e) => set({ target: e.target.value })} placeholder="https://example.org" required /></Field>}
      </div>
      <div className="flex items-center justify-between gap-4"><div><div className="font-medium">Redirect www</div><p className="text-[13px] text-muted">Sends www.{form.domain || 'example.com'} to the main domain. Needs its own DNS record.</p></div><Toggle label="Redirect www" checked={form.www} onChange={(www) => set({ www })} /></div>
      {form.type !== 'redirect' && (
        <div>
          <div className="mb-2 text-sm font-medium">Page redirects</div>
          <div className="space-y-2">
            {form.redirects.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input className="field" aria-label="From path" placeholder="/old-page" value={r.from} onChange={(e) => editRedirect(i, { from: e.target.value })} required />
                <input className="field" aria-label="To" placeholder="/new-page" value={r.to} onChange={(e) => editRedirect(i, { to: e.target.value })} required />
                <select className="field sm:w-44" aria-label="Kind" value={r.code} onChange={(e) => editRedirect(i, { code: Number(e.target.value) })}><option value={301}>Permanent</option><option value={302}>Temporary</option></select>
                <IconButton icon={X} label="Remove redirect" onClick={() => set({ redirects: form.redirects.filter((_, n) => n !== i) })} />
              </div>
            ))}
          </div>
          <Button small variant="secondary" icon={Plus} className="mt-2" onClick={() => set({ redirects: [...form.redirects, { from: '', to: '', code: 301 }] })}>Add redirect</Button>
        </div>
      )}
    </FormModal>
  );
}

function SslBadge({ site }) {
  if (site.ssl === 'off') return <Badge tone="warn"><LockOpen size={12} aria-hidden />Off</Badge>;
  if (site.ssl === 'internal') return <Badge><Lock size={12} aria-hidden />Self-signed</Badge>;
  if (!site.certificate) return <DnsHint site={site} />;
  return <Badge tone="good"><Lock size={12} aria-hidden />Until {new Date(site.certificate.expires).toLocaleDateString()}</Badge>;
}
function DnsHint({ site }) {
  const { data } = useApi(`/sites/${site.id}/dns`, 30000);
  if (!data) return <Badge>Checking</Badge>;
  return <Badge tone="warn">{data.ok ? 'Certificate pending' : data.addresses.length ? 'DNS points elsewhere' : 'DNS record missing'}</Badge>;
}

function NodeTools({ site, onClose }) {
  const { data, reload } = useApi(`/sites/${site.id}/logs`, 4000);
  const [busy, run] = useAction();
  return (
    <Modal wide title={`${site.domain} app`} onClose={onClose}>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" busy={busy === 'restart'} onClick={() => run('restart', async () => { await post(`/sites/${site.id}/restart`); await reload(); }, 'App restarted')}>Restart app</Button>
        <Button variant="secondary" busy={busy === 'npm'} onClick={() => run('npm', async () => { await post(`/sites/${site.id}/npm-install`); await reload(); }, 'Packages installed, app restarted')}>Run npm install</Button>
      </div>
      <Logs>{data?.logs}</Logs>
    </Modal>
  );
}

export function Sites() {
  const { data, error, reload } = useApi('/sites', 15000);
  const [dialog, setDialog] = useState(null);
  const [withFiles, setWithFiles] = useState(false);
  const toast = useToast();
  const close = () => setDialog(null);
  const add = <Button icon={Plus} disabled={!data} onClick={() => setDialog({ type: 'form' })}>Add website</Button>;
  return (
    <Page title="Websites" intro="Domains hosted on this server, with automatic HTTPS." actions={add}>
      {!data ? <Loading error={error} /> : (
        <Card flush>
          {data.sites.length === 0 ? <Empty icon={Globe} title="No websites yet" action={add}>Add a domain to host files, PHP or Node.js, or to publish an app that runs in a VPS.</Empty> : (
            <Table head={['Domain', 'Type', 'HTTPS', '']}>
              {data.sites.map((s) => (
                <tr key={s.id}>
                  <td className="td"><a className="inline-flex items-center gap-1.5 font-medium hover:text-brand" href={`${s.ssl === 'off' ? 'http' : 'https'}://${s.domain}`} target="_blank" rel="noreferrer">{s.domain}<ExternalLink size={14} aria-hidden /></a>{s.target && <div className="text-[13px] text-muted">to {s.target}</div>}</td>
                  <td className="td"><span className="flex flex-wrap items-center gap-2">{TYPES[s.type][0]} {s.php_version}{s.type === 'node' && <State value={s.running ? 'running' : 'error'} />}</span></td>
                  <td className="td"><SslBadge site={s} /></td>
                  <td className="td"><div className="flex justify-end">
                    {s.type === 'node' && <IconButton icon={ScrollText} label={`App and logs of ${s.domain}`} onClick={() => setDialog({ type: 'node', s })} />}
                    {s.root && <Link to={`/files?path=${encodeURIComponent(s.root)}`} aria-label={`Files of ${s.domain}`} title="Files" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-ink"><Folder size={17} /></Link>}
                    <IconButton icon={Settings} label={`Settings of ${s.domain}`} onClick={() => setDialog({ type: 'form', s })} />
                    <IconButton icon={Trash2} label={`Delete ${s.domain}`} onClick={() => { setWithFiles(false); setDialog({ type: 'delete', s }); }} />
                  </div></td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
      {dialog?.type === 'form' && <SiteForm site={dialog.s} phpVersions={data.phpVersions} publicIp={data.publicIp} onClose={close} onSaved={(s, isNew) => { close(); toast(isNew ? `${s.domain} was added` : 'Changes saved'); reload(); }} />}
      {dialog?.type === 'node' && <NodeTools site={dialog.s} onClose={close} />}
      {dialog?.type === 'delete' && (
        <Confirm title={`Delete ${dialog.s.domain}?`} label="Delete website" onClose={close} confirmText={withFiles ? dialog.s.domain : undefined} action={async () => { await del(`/sites/${dialog.s.id}?files=${withFiles}`); await reload(); }}>
          <p>Visitors can no longer reach this domain.</p>
          {dialog.s.app_id && <Notice className="mt-3">The app behind this domain keeps running.</Notice>}
          {dialog.s.root && <label className="mt-3 flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />Also delete all of its files</label>}
        </Confirm>
      )}
    </Page>
  );
}
