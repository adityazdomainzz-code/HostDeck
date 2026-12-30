import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ExternalLink, Folder, Plus, RotateCw, Trash2, X } from 'lucide-react';
import { BarChart } from '../components/BarChart.jsx';
import { Badge, Button, Card, Confirm, CopyButton, Empty, Field, IconButton, Loading, Logs, Notice, Page, Rows, Setting, Table, Toggle, useAction } from '../components/ui.jsx';
import { del, patch, post, useApi } from '../lib/api.js';
import { bytes, dateTime } from '../lib/format.js';
import { useResource } from '../lib/session.js';
import { BackupList } from './Backups.jsx';
import { Files } from './Files.jsx';
import { SiteFields, SslBadge, TYPES, WwwSetting, siteUrl } from './Sites.jsx';

/** Form state for part of a website, with a save button that only wakes up after a change. */
function useSiteForm(site, reload, initial) {
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, run] = useAction();
  const set = (change) => setForm((f) => ({ ...f, ...change }));
  const save = (toBody) => (e) => {
    e?.preventDefault();
    return run('save', async () => {
      await patch(`/sites/${site.id}`, toBody(form));
      setSaved(form);
      await reload();
    }, 'Changes saved');
  };
  const button = <Button type="submit" busy={busy === 'save'} disabled={JSON.stringify(form) === JSON.stringify(saved)}>Save changes</Button>;
  return { form, set, save, button };
}

function Overview({ site }) {
  const { data: dns } = useApi(`/sites/${site.id}/dns`, 30000);
  const { data: visits } = useApi(`/sites/${site.id}/visits`, 30000);
  const { data: list } = useApi('/sites');
  return (
    <div className="stagger space-y-5">
      {dns && !dns.ok && (
        <Notice tone="warn"><b>{dns.addresses.length ? 'The domain points to another server.' : 'The domain has no DNS record yet.'}</b> Create an A record for {site.domain} with the value {list?.publicIp || 'of this server'} at your domain provider.{dns.addresses.length > 0 && ` Right now it points to ${dns.addresses.join(', ')}. With Cloudflare’s orange cloud that is normal.`}</Notice>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card title="Details">
          <Rows rows={[
            ['Address', <a key="a" href={siteUrl(site)} target="_blank" rel="noreferrer" className="font-medium text-brand">{siteUrl(site)}</a>], ['Type', `${TYPES[site.type][0]} ${site.php_version}`], site.target && ['Sends visitors to', site.target],
            ['HTTPS', <SslBadge key="s" site={site} />], site.certificate && ['Certificate valid until', new Date(site.certificate.expires).toLocaleDateString()], ['Added', dateTime(site.created)],
          ]} />
        </Card>
        <Card title="Last 24 hours" actions={<Link to={`/websites/${site.id}/visits`} className="text-sm font-medium text-brand">All visits</Link>}>
          {!visits ? <Loading /> : <div className="grid grid-cols-2 gap-x-4 gap-y-5">{[['Visitors', visits.visitors], ['Requests', visits.requests], ['Data sent', bytes(visits.bytes)], ['Server errors', visits.errors]].map(([k, v]) => <div key={k}><div className="text-2xl font-bold tabular-nums">{v.toLocaleString()}</div><div className="text-sm text-muted">{k}</div></div>)}</div>}
        </Card>
      </div>
      {site.root && (
        <Card title="Files">
          <div className="flex flex-wrap items-center gap-3">
            {!site.container && <div className="flex min-w-0 items-center gap-1 rounded-xl bg-canvas py-1 pr-1 pl-4"><code className="text-sm break-all">{site.root}</code><CopyButton text={site.root} label="Copy path" /></div>}
            <Link to={`/websites/${site.id}/files`} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand px-4 font-medium text-white hover:bg-brand-dark"><Folder size={16} aria-hidden />Open files</Link>
            <p className="text-sm text-muted">Upload your website here. Visitors see index.html or index.php first.</p>
          </div>
        </Card>
      )}
    </div>
  );
}

function Visits({ site }) {
  const { data, error } = useApi(`/sites/${site.id}/visits`, 10_000);
  if (!data) return <Loading error={error} />;
  return (
    <div className="stagger space-y-5">
      <Card title="Requests per hour"><BarChart data={data.hours} value="visits" label="requests" /></Card>
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <Card title="Most visited pages">
          {data.pages.length === 0 ? <p className="text-muted">Nothing in the last 24 hours.</p> : <Rows rows={data.pages.map((p) => [<span key="p" className="break-all text-ink">{p.page}</span>, <b key="n" className="tabular-nums">{p.count.toLocaleString()}</b>])} />}
        </Card>
        <Card flush title="Latest requests" className="lg:col-span-2">
          {data.recent.length === 0 ? <Empty icon={ExternalLink} title="No visits yet">Open your website once and it shows up here.</Empty> : (
            <Table head={['Time', 'Page', 'Status', 'Visitor']}>
              {data.recent.slice(0, 25).map((r, i) => <tr key={`${r.at}-${i}`}><td className="td whitespace-nowrap text-muted">{new Date(r.at).toLocaleTimeString()}</td><td className="td max-w-72 truncate" title={r.path}>{r.method === 'GET' ? '' : `${r.method} `}{r.path}</td><td className="td"><Badge tone={r.status >= 500 ? 'bad' : r.status >= 400 ? 'warn' : 'good'}>{r.status}</Badge></td><td className="td font-mono text-[13px] text-muted">{r.ip}</td></tr>)}
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}

function General({ site, reload }) {
  const { data } = useApi('/sites');
  const { form, set, save, button } = useSiteForm(site, reload, { domain: site.domain, type: site.type, ssl: site.ssl, www: site.www, target: site.target, phpVersion: site.php_version, startCommand: site.start_command || 'npm start' });
  if (!data) return <Loading />;
  return (
    <Card>
      <form className="space-y-6" onSubmit={save(({ domain, phpVersion, ...f }) => ({ ...f, ...(phpVersion && { phpVersion }) }))}>
        <SiteFields form={form} set={set} phpVersions={data.phpVersions} />
        <WwwSetting form={form} set={set} />
        {button}
      </form>
    </Card>
  );
}

function Redirects({ site, reload }) {
  const { form, set, save, button } = useSiteForm(site, reload, { redirects: site.redirects });
  const edit = (i, change) => set({ redirects: form.redirects.map((r, n) => (n === i ? { ...r, ...change } : r)) });
  if (site.type === 'redirect') return <Notice>This website already sends every visitor to {site.target}.</Notice>;
  return (
    <Card>
      <form className="space-y-5" onSubmit={save((f) => f)}>
        <p className="text-muted">Send visitors from an old address to a new one, on this website or somewhere else.</p>
        {form.redirects.length > 0 && <div className="space-y-2">
          {form.redirects.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <input className="field" aria-label="From path" placeholder="/old-page" value={r.from} onChange={(e) => edit(i, { from: e.target.value })} required />
              <input className="field" aria-label="To" placeholder="/new-page" value={r.to} onChange={(e) => edit(i, { to: e.target.value })} required />
              <select className="field sm:w-44" aria-label="Kind" value={r.code} onChange={(e) => edit(i, { code: Number(e.target.value) })}><option value={301}>Permanent</option><option value={302}>Temporary</option></select>
              <IconButton icon={X} label="Remove redirect" onClick={() => set({ redirects: form.redirects.filter((_, n) => n !== i) })} />
            </div>
          ))}
        </div>}
        <div className="flex flex-wrap gap-2"><Button variant="secondary" icon={Plus} onClick={() => set({ redirects: [...form.redirects, { from: '', to: '', code: 301 }] })}>Add redirect</Button>{button}</div>
      </form>
    </Card>
  );
}

function Php({ site, reload }) {
  const { data } = useApi('/sites');
  const o = site.options;
  const { form, set, save, button } = useSiteForm(site, reload, { phpVersion: site.php_version, phpMemory: o.phpMemory || 256, uploadMb: o.uploadMb || 128, phpErrors: !!o.phpErrors });
  if (!data) return <Loading />;
  return (
    <Card>
      <form className="space-y-5" onSubmit={save(({ phpVersion, ...options }) => ({ options, ...(phpVersion && { phpVersion }) }))}>
        <div className="grid gap-4 sm:grid-cols-3">
          {!site.container && <Field label="PHP version"><select className="field" value={form.phpVersion} onChange={(e) => set({ phpVersion: e.target.value })}>{data.phpVersions.map((v) => <option key={v}>{v}</option>)}</select></Field>}
          <Field label="Memory for each request"><select className="field" value={form.phpMemory} onChange={(e) => set({ phpMemory: Number(e.target.value) })}>{[128, 256, 512, 1024].map((n) => <option key={n} value={n}>{n} MB</option>)}</select></Field>
          <Field label="Largest upload"><select className="field" value={form.uploadMb} onChange={(e) => set({ uploadMb: Number(e.target.value) })}>{[16, 64, 128, 256, 512].map((n) => <option key={n} value={n}>{n} MB</option>)}</select></Field>
        </div>
        <Setting title="Show PHP errors on the page" text="Helps while you build. Turn it off when visitors come, because errors can reveal internals."><Toggle label="Show PHP errors" checked={form.phpErrors} onChange={(phpErrors) => set({ phpErrors })} /></Setting>
        {button}
      </form>
    </Card>
  );
}

function Protection({ site, reload }) {
  const o = site.options;
  const { form, set, save, button } = useSiteForm(site, reload, {
    maintenance: !!o.maintenance, hsts: !!o.hsts, spa: !!o.spa, locked: o.hasPassword, passwordUser: o.passwordUser || '', password: '', blockedIps: (o.blockedIps || []).join('\n'),
  });
  return (
    <Card>
      <form className="space-y-6" onSubmit={save(({ locked, passwordUser, password, blockedIps, ...f }) => ({
        options: { ...f, blockedIps: blockedIps.split(/[\s,]+/).filter(Boolean), passwordUser: locked ? passwordUser : '', ...(locked && password && { password }) },
      }))}>
        <div>
          <Setting title="Maintenance page" text="Visitors see “We will be right back” instead of the website."><Toggle label="Maintenance page" checked={form.maintenance} onChange={(maintenance) => set({ maintenance })} /></Setting>
          <Setting title="Password for the whole website" text="The browser asks every visitor for a username and password."><Toggle label="Password for the website" checked={form.locked} onChange={(locked) => set({ locked })} /></Setting>
          {form.locked && <div className="grid gap-4 pb-4 sm:grid-cols-2">
            <Field label="Username"><input className="field" value={form.passwordUser} onChange={(e) => set({ passwordUser: e.target.value })} pattern="[A-Za-z0-9_.\-]{1,40}" required autoComplete="off" /></Field>
            <Field label="Password" hint={o.hasPassword ? 'Leave empty to keep the current one.' : 'At least 6 characters.'}><input className="field" type="password" value={form.password} onChange={(e) => set({ password: e.target.value })} minLength={6} maxLength={72} required={!o.hasPassword} autoComplete="new-password" /></Field>
          </div>}
          <Setting title="Always use HTTPS (HSTS)" text="Browsers remember for a year to open this domain only with HTTPS."><Toggle label="HSTS" checked={form.hsts} onChange={(hsts) => set({ hsts })} disabled={site.ssl === 'off' && !form.hsts} /></Setting>
          {site.type === 'static' && <Setting title="Single-page app" text="Unknown addresses open index.html, as React, Vue and similar apps need it."><Toggle label="Single-page app" checked={form.spa} onChange={(spa) => set({ spa })} /></Setting>}
        </div>
        <Field label="Blocked IP addresses" hint="One address or network per line, for example 203.0.113.7 or 203.0.113.0/24."><textarea className="field font-mono text-sm" rows={4} value={form.blockedIps} onChange={(e) => set({ blockedIps: e.target.value })} /></Field>
        {button}
      </form>
    </Card>
  );
}

function AppLogs({ site }) {
  const { data, reload } = useApi(`/sites/${site.id}/logs`, 4000);
  const [busy, run] = useAction();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={RotateCw} busy={busy === 'restart'} onClick={() => run('restart', async () => { await post(`/sites/${site.id}/restart`); await reload(); }, 'Restarted')}>Restart</Button>
        {site.type === 'node' && <Button variant="secondary" busy={busy === 'npm'} onClick={() => run('npm', async () => { await post(`/sites/${site.id}/npm-install`); await reload(); }, 'Packages installed, app restarted')}>Run npm install</Button>}
      </div>
      <Logs>{data?.logs}</Logs>
    </div>
  );
}

function Delete({ site }) {
  const [open, setOpen] = useState(false);
  const [withFiles, setWithFiles] = useState(false);
  const navigate = useNavigate();
  const files = site.container || withFiles; // files of customer websites always go with the website
  return (
    <Card>
      <h2 className="text-lg font-semibold">Delete this website</h2>
      <p className="mt-1 mb-4 max-w-xl text-muted">Visitors can no longer reach {site.domain}. Backups and databases are kept.{site.container && ' All of its files are deleted for good.'}</p>
      {site.app_id && <Notice className="mb-4">The app behind this domain keeps running.</Notice>}
      {site.root && !site.container && <label className="mb-5 flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />Also delete all of its files</label>}
      <Button variant="danger" icon={Trash2} onClick={() => setOpen(true)}>Delete website</Button>
      {open && <Confirm title={`Delete ${site.domain}?`} label="Delete website" confirmText={files ? site.domain : undefined} onClose={() => setOpen(false)} action={async () => { await del(`/sites/${site.id}?files=${files}`); navigate('/websites'); }}>{files ? 'The website and all of its files are deleted for good.' : 'The files stay on the server.'}</Confirm>}
    </Card>
  );
}

const SECTIONS = {
  overview: ['Overview', Overview], visits: ['Visits', Visits], settings: ['Type and HTTPS', General], redirects: ['Redirects', Redirects], php: ['PHP', Php],
  security: ['Protection', Protection], logs: ['Logs', AppLogs], backups: ['Backups', ({ site }) => <BackupList only={{ kind: 'site', id: site.id }} />], delete: ['Delete', Delete],
};
export function SitePage() {
  const { section } = useParams();
  const { data: site, reload } = useResource();
  if (section === 'files' && site.root) return <Files key={site.id} base={`/space/sites/${site.id}`} root={site.domain} intro={site.type === 'node' ? 'The code of your app. Restart the app after changes.' : 'Everything in this folder is public. Put index.html or index.php at the top.'} />;
  if (!SECTIONS[section]) return <Navigate to={`/websites/${site.id}/overview`} replace />;
  const [title, Section] = SECTIONS[section];
  return (
    <Page key={section} title={section === 'overview' ? site.domain : title} actions={section === 'overview' && <a href={siteUrl(site)} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand px-4 font-medium text-white hover:bg-brand-dark"><ExternalLink size={16} aria-hidden />Open website</a>}>
      <Section site={site} reload={reload} />
    </Page>
  );
}
