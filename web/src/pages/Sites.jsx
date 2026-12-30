import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Code, ExternalLink, FileCode, Forward, Globe, Lock, LockOpen, Network, Plus } from 'lucide-react';
import { Badge, Button, Card, Empty, Field, FormModal, Loading, Page, State, Toggle, useToast } from '../components/ui.jsx';
import { post, useApi } from '../lib/api.js';
import { useIsAdmin } from '../lib/session.js';

export const TYPES = {
  static: ['Static files', 'HTML, CSS and JavaScript', Globe], php: ['PHP', 'Your own PHP code, with MySQL', FileCode], node: ['Node.js', 'Runs your own Node.js server', Code],
  proxy: ['Proxy', 'Sends visitors to an app or a VPS', Network], redirect: ['Redirect', 'Sends visitors to another address', Forward],
};
export const siteUrl = (s) => `${s.ssl === 'off' ? 'http' : 'https'}://${s.domain}`;

/** Type, target and HTTPS. Used for new websites and on the settings page of a website. */
export function SiteFields({ form, set, phpVersions }) {
  const admin = useIsAdmin();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Type" hint={TYPES[form.type][1]}><select className="field" value={form.type} onChange={(e) => set({ type: e.target.value })}>{Object.entries(TYPES).map(([id, [label]]) => <option key={id} value={id} disabled={id === 'php' && admin && !phpVersions.length}>{label}</option>)}</select></Field>
      <Field label="HTTPS" hint={{ auto: 'Free certificate, renewed automatically.', internal: 'Browsers show a warning. For testing or behind a proxy.', off: 'Visitors are not protected.' }[form.ssl]}>
        <select className="field" value={form.ssl} onChange={(e) => set({ ssl: e.target.value })}><option value="auto">Automatic (Let’s Encrypt)</option><option value="internal">Self-signed</option><option value="off">Off</option></select></Field>
      {form.type === 'node' && <Field label="Start command" hint="Your app must listen on the PORT variable."><input className="field font-mono" value={form.startCommand} onChange={(e) => set({ startCommand: e.target.value })} required /></Field>}
      {form.type === 'proxy' && <Field label="Send visitors to" hint={admin ? 'Address and port of an app or VPS.' : 'Private address and port of one of your VPS. You find it on the VPS overview.'}><input className="field" value={form.target} onChange={(e) => set({ target: e.target.value })} placeholder="10.77.0.10:3000" required /></Field>}
      {form.type === 'redirect' && <Field label="Redirect to"><input className="field" type="url" value={form.target} onChange={(e) => set({ target: e.target.value })} placeholder="https://example.org" required /></Field>}
    </div>
  );
}
export const WwwSetting = ({ form, set }) => (
  <div className="flex items-center justify-between gap-4"><div><div className="font-medium">Redirect www</div><p className="text-[13px] text-muted">Sends www.{form.domain || 'example.com'} to the main domain. Needs its own DNS record.</p></div><Toggle label="Redirect www" checked={form.www} onChange={(www) => set({ www })} /></div>
);

function CreateSite({ phpVersions, publicIp, onClose }) {
  const [form, setForm] = useState({ domain: '', type: 'static', ssl: 'auto', www: true, target: '', startCommand: 'npm start' });
  const set = (change) => setForm((f) => ({ ...f, ...change }));
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <FormModal wide title="Add a website" submitLabel="Add website" onClose={onClose} submit={async () => {
      const site = await post('/sites', form);
      toast(`${site.domain} was added`);
      navigate(`/websites/${site.id}/overview`);
    }}>
      <Field label="Domain" hint={publicIp ? `Create a DNS A record that points to ${publicIp}. The certificate is issued as soon as it does.` : 'Point the domain’s DNS to this server.'}>
        <input className="field" value={form.domain} onChange={(e) => set({ domain: e.target.value.trim().toLowerCase() })} placeholder="example.com" required autoComplete="off" /></Field>
      <SiteFields form={form} set={set} phpVersions={phpVersions} />
      <WwwSetting form={form} set={set} />
    </FormModal>
  );
}

export function SslBadge({ site }) {
  if (site.ssl === 'off') return <Badge tone="warn"><LockOpen size={12} aria-hidden />No HTTPS</Badge>;
  if (site.ssl === 'internal') return <Badge><Lock size={12} aria-hidden />Self-signed</Badge>;
  if (!site.certificate) return <DnsHint site={site} />;
  return <Badge tone="good"><Lock size={12} aria-hidden />HTTPS</Badge>;
}
function DnsHint({ site }) {
  const { data } = useApi(`/sites/${site.id}/dns`, 30000);
  if (!data) return <Badge>Checking</Badge>;
  return <Badge tone="warn">{data.ok ? 'Certificate pending' : data.addresses.length ? 'DNS points elsewhere' : 'DNS record missing'}</Badge>;
}

export function Sites() {
  const { data, error } = useApi('/sites', 15000);
  const [adding, setAdding] = useState(false);
  const admin = useIsAdmin();
  const add = <Button icon={Plus} disabled={!data} onClick={() => setAdding(true)}>Add website</Button>;
  return (
    <Page title="Websites" intro="Your domains, with files, PHP, Node.js and automatic HTTPS." actions={add}>
      {!data ? <Loading error={error} /> : data.sites.length === 0
        ? <Card flush><Empty icon={Globe} title="No websites yet" action={add}>Add a domain to host files, PHP or Node.js, or to publish an app that runs in a VPS.</Empty></Card>
        : (
          <div className="stagger grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {data.sites.map((s) => {
              const [label, , Icon] = TYPES[s.type];
              return (
                <article key={s.id} className="card lift flex flex-col p-5">
                  <div className="flex items-start gap-3">
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand"><Icon size={20} aria-hidden /></span>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-base font-semibold"><Link to={`/websites/${s.id}/overview`} className="hover:text-brand">{s.domain}</Link></h2>
                      <p className="truncate text-sm text-muted">{label} {s.php_version}{s.target && ` to ${s.target}`}{admin && s.owner && <><br />Customer: {s.owner}</>}</p>
                    </div>
                  </div>
                  <div className="my-4 flex flex-1 flex-wrap items-end gap-2"><SslBadge site={s} />{s.running !== null && <State value={s.running ? 'running' : 'error'} />}{s.options.maintenance && <Badge tone="warn">Maintenance</Badge>}</div>
                  <div className="flex items-center justify-between border-t border-line pt-3">
                    <Link to={`/websites/${s.id}/overview`} className="inline-flex items-center gap-1.5 py-1.5 font-medium text-brand hover:text-brand-dark">Manage<ArrowRight size={15} aria-hidden /></Link>
                    <a href={siteUrl(s)} target="_blank" rel="noreferrer" aria-label={`Open ${s.domain}`} title="Open website" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-ink"><ExternalLink size={17} /></a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      {adding && <CreateSite phpVersions={data.phpVersions} publicIp={data.publicIp} onClose={() => setAdding(false)} />}
    </Page>
  );
}
