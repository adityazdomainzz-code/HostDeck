import { useEffect, useState } from 'react';
import { PasswordForm } from '../components/PasswordForm.jsx';
import { Button, Card, Field, Loading, Notice, Page, Setting, Toggle, useAction } from '../components/ui.jsx';
import { patch, useApi } from '../lib/api.js';

const ENGINES = [['lxc', 'LXC', 'A full Linux system in its own user space.'], ['qemu', 'QEMU/KVM', 'Real virtual machines. Needs hardware virtualization.'], ['docker', 'Docker', 'Shares the kernel, and root inside is close to root on this server.']];

export function Settings() {
  const { data, error, reload } = useApi('/settings');
  const [form, setForm] = useState(null);
  const [busy, run] = useAction();
  useEffect(() => { if (data) setForm((f) => f || data); }, [data]);
  if (!form) return <Page title="Panel settings"><Loading error={error} /></Page>;
  const set = (change) => setForm({ ...form, ...change });
  const save = (key, ...fields) => (e) => {
    e.preventDefault();
    run(key, async () => { await patch('/settings', Object.fromEntries(fields.map((f) => [f, form[f]]))); await reload(); }, 'Settings saved');
  };
  return (
    <Page title="Panel settings" intro="What customers may do, and how the panel can be reached.">
      <div className="stagger grid items-start gap-5 lg:grid-cols-2">
        <Card title="Customers">
          <form className="space-y-5" onSubmit={save('customers', 'signup', 'supportLink', 'customerEngines')}>
            <Setting title="Visitors can create an account" text="New accounts start without a plan and can create nothing until you give them one."><Toggle label="Visitors can create an account" checked={form.signup} onChange={(signup) => set({ signup })} /></Setting>
            <Field label="Contact link" hint="Shown to customers who need a plan or help. A web address or mailto:you@example.com."><input className="field" value={form.supportLink} onChange={(e) => set({ supportLink: e.target.value.trim() })} pattern="(https://|mailto:).+" placeholder="https://discord.gg/…" /></Field>
            <fieldset><legend className="mb-2 text-sm font-medium">VPS types for customers</legend>
              <div className="space-y-2.5">{ENGINES.map(([id, name, text]) => <label key={id} className="flex items-start gap-2.5"><input type="checkbox" className="mt-1 size-4 accent-brand" checked={form.customerEngines.includes(id)} onChange={(e) => set({ customerEngines: e.target.checked ? [...form.customerEngines, id] : form.customerEngines.filter((x) => x !== id) })} /><span><b className="font-medium">{name}</b><span className="block text-[13px] text-muted">{text}</span></span></label>)}</div>
            </fieldset>
            {form.customerEngines.includes('docker') && <Notice tone="warn">Give Docker VPS only to people you trust. A customer who breaks out of the container controls the whole server.</Notice>}
            <Button type="submit" busy={busy === 'customers'}>Save</Button>
          </form>
        </Card>
        <div className="space-y-5">
          <Card title="Panel address">
            <form className="space-y-4" onSubmit={save('address', 'panelDomain', 'acmeEmail')}>
              <Field label="Domain for this panel" hint="Opens the homepage and the panel with a trusted certificate. Point the domain to this server first. The current address keeps working."><input className="field" value={form.panelDomain} onChange={(e) => set({ panelDomain: e.target.value.trim().toLowerCase() })} placeholder="panel.example.com" /></Field>
              <Field label="Email for certificates" hint="Let’s Encrypt can use it to reach you about problems."><input className="field" type="email" value={form.acmeEmail} onChange={(e) => set({ acmeEmail: e.target.value.trim() })} /></Field>
              <Button type="submit" busy={busy === 'address'}>Save</Button>
            </form>
          </Card>
          <Card title="Administrator password"><PasswordForm /></Card>
        </div>
      </div>
    </Page>
  );
}
