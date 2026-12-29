import { useState } from 'react';
import { Box, Boxes, Cpu, Plus, RotateCw, X } from 'lucide-react';
import { Badge, Button, CopyButton, Field, FormModal, IconButton, Notice, cx } from '../components/ui.jsx';
import { post, useApi } from '../lib/api.js';
import { megabytes, randomPassword } from '../lib/format.js';

export const ENGINE_INFO = {
  docker: { name: 'Docker VPS', icon: Box, text: 'Lightweight container with SSH. Starts in seconds, best for single apps.' },
  lxc: { name: 'LXC VPS', icon: Boxes, text: 'Full operating system with systemd that shares the server’s kernel.' },
  qemu: { name: 'QEMU/KVM VPS', icon: Cpu, text: 'Real virtual machine with its own kernel and the strongest isolation.' },
};
const SIZES = [['Small', 1, 1024, 10], ['Medium', 2, 2048, 25], ['Large', 4, 4096, 50]];

function Choice({ checked, disabled, name, onChange, children }) {
  return (
    <label className={cx('relative block cursor-pointer rounded-xl border p-4 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-brand',
      checked ? 'border-brand bg-brand-soft/40 ring-1 ring-brand' : 'border-line hover:border-brand', disabled && 'cursor-not-allowed opacity-60')}>
      <input type="radio" name={name} className="sr-only" checked={checked} disabled={disabled} onChange={onChange} />
      {children}
    </label>
  );
}

export function CreateVps({ info, onClose, onCreated }) {
  const { data: keys } = useApi('/ssh-keys');
  const firstReady = Object.keys(ENGINE_INFO).find((id) => info.engines[id].ok) || 'docker';
  const fits = SIZES.filter(([, cpu, mem]) => cpu <= info.limits.vcpus && mem <= info.limits.memoryMb);
  const [, cpu0, mem0, disk0] = fits[0] || ['', 1, 512, 10];
  const [form, setForm] = useState({ name: '', engine: firstReady, os: 'ubuntu-24.04', vcpus: cpu0, memoryMb: mem0, diskGb: disk0 });
  const [usePassword, setUsePassword] = useState(true);
  const [password, setPassword] = useState(() => randomPassword());
  const [keyIds, setKeyIds] = useState([]);
  const [ports, setPorts] = useState([]);
  const set = (change) => setForm((f) => ({ ...f, ...change }));
  const editPort = (i, change) => setPorts((list) => list.map((p, n) => (n === i ? { ...p, ...change } : p)));
  const status = info.engines[form.engine];

  const submit = async () => {
    const vps = await post('/vps', {
      ...form, vcpus: Number(form.vcpus), memoryMb: Number(form.memoryMb), diskGb: Number(form.diskGb),
      password: usePassword ? password : '', keyIds,
      ports: ports.map((p) => ({ guestPort: Number(p.guestPort), hostPort: Number(p.hostPort) })),
    });
    onCreated(vps);
  };

  return (
    <FormModal title="Create a VPS" wide submit={submit} submitLabel="Create VPS" onClose={onClose}>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Virtualization engine</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {Object.entries(ENGINE_INFO).map(([id, { name, icon: Icon, text }]) => (
            <Choice key={id} name="engine" checked={form.engine === id} disabled={!info.engines[id].ok} onChange={() => set({ engine: id })}>
              <Icon size={22} className="mb-2 text-brand" aria-hidden />
              <span className="block font-semibold">{name}</span>
              <span className="block text-[13px] text-muted">{info.engines[id].ok ? text : info.engines[id].reason}</span>
            </Choice>
          ))}
        </div>
        {status.emulated && <Notice tone="warn" className="mt-3">This server has no hardware virtualization, so virtual machines run in slow emulation.</Notice>}
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-medium">Operating system</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {info.os.map((o) => (
            <Choice key={o.id} name="os" checked={form.os === o.id} onChange={() => set({ os: o.id, diskGb: Math.max(form.diskGb, o.minDisk[form.engine]) })}><span className="font-medium">{o.label}</span></Choice>
          ))}
        </div>
      </fieldset>

      <Field label="Name" hint="Lowercase letters, digits and dashes. Also used as the hostname.">
        <input className="field" value={form.name} onChange={(e) => set({ name: e.target.value.toLowerCase() })} placeholder="web-1" pattern="[a-z]([a-z0-9\-]{0,28}[a-z0-9])" required autoComplete="off" />
      </Field>

      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm"><span className="mr-1 font-medium">Size</span>
          {fits.map(([label, vcpus, memoryMb, diskGb]) => (
            <Button key={label} small variant="secondary" onClick={() => set({ vcpus, memoryMb, diskGb })}>{label}: {vcpus} vCPU, {megabytes(memoryMb)}, {diskGb} GB</Button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="vCPU cores"><input className="field" type="number" min="1" max={info.limits.vcpus} value={form.vcpus} onChange={(e) => set({ vcpus: e.target.value })} required /></Field>
          <Field label="Memory (MB)"><input className="field" type="number" min="128" max={info.limits.memoryMb} value={form.memoryMb} onChange={(e) => set({ memoryMb: e.target.value })} required /></Field>
          <Field label="Disk (GB)"><input className="field" type="number" min="1" value={form.diskGb} onChange={(e) => set({ diskGb: e.target.value })} required /></Field>
        </div>
        {form.engine === 'docker' && <p className="mt-2 text-[13px] text-muted">Docker enforces the disk size only on some storage setups. The VPS page shows whether it applies.</p>}
      </div>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-medium">Root access</legend>
        <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand" checked={usePassword} onChange={(e) => setUsePassword(e.target.checked)} />Sign in with a password</label>
        {usePassword && (
          <div>
            <div className="flex items-center gap-1">
              <input className="field font-mono" aria-label="Root password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} maxLength={128} required autoComplete="off" />
              <CopyButton text={password} label="Copy password" /><IconButton icon={RotateCw} label="New password" onClick={() => setPassword(randomPassword())} />
            </div>
            <p className="mt-1.5 text-[13px] text-muted">Save it now. The panel does not store it.</p>
          </div>
        )}
        {keys?.map((k) => (
          <label key={k.id} className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-brand" checked={keyIds.includes(k.id)} onChange={(e) => setKeyIds((ids) => (e.target.checked ? [...ids, k.id] : ids.filter((i) => i !== k.id)))} />
            SSH key <Badge>{k.name}</Badge>
          </label>
        ))}
        {keys?.length === 0 && <p className="text-[13px] text-muted">Add SSH keys under Security & Backups to use them here.</p>}
      </fieldset>

      <fieldset>
        <legend className="mb-1 text-sm font-medium">Ports</legend>
        <p className="mb-3 text-[13px] text-muted">The VPS gets a private address and a public port for SSH automatically. Add more ports now or later.</p>
        <div className="space-y-2">
          {ports.map((p, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label="Public port"><input className="field" type="number" min="1" max="65535" value={p.hostPort} onChange={(e) => editPort(i, { hostPort: e.target.value })} required /></Field>
              <Field label="Port in the VPS"><input className="field" type="number" min="1" max="65535" value={p.guestPort} onChange={(e) => editPort(i, { guestPort: e.target.value })} required /></Field>
              <IconButton icon={X} label="Remove port" onClick={() => setPorts((list) => list.filter((_, n) => n !== i))} />
            </div>
          ))}
        </div>
        <Button small variant="secondary" icon={Plus} className="mt-2" onClick={() => setPorts((l) => [...l, { hostPort: '', guestPort: '' }])}>Add port</Button>
      </fieldset>
    </FormModal>
  );
}
