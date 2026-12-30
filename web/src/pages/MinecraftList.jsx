import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Gamepad2, Play, Plus, RotateCw, Square } from 'lucide-react';
import { Button, Card, CopyButton, Empty, Field, FormModal, IconButton, Loading, Meter, Notice, Page, State, cx, useAction, useToast } from '../components/ui.jsx';
import { post, useApi } from '../lib/api.js';
import { bytes, megabytes, percent } from '../lib/format.js';
import { useIsAdmin } from '../lib/session.js';

export const SOFTWARE = { paper: ['Paper', 'Fast and supports plugins. The best choice for most servers.'], vanilla: ['Vanilla', 'The original server from Mojang, without plugins.'] };
/** Players can leave out the port when it is the default one. */
export const gameAddress = (s) => `${s.publicIp || 'SERVER-IP'}${s.port === 25565 ? '' : `:${s.port}`}`;

export function GameButtons({ server, reload, labels }) {
  const [busy, run] = useAction();
  const on = ['running', 'starting', 'restarting'].includes(server.live.state);
  const act = (action, done) => run(action, async () => { await post(`/minecraft/${server.id}/${action}`); await reload(); }, `${server.name} ${done}`);
  return (on ? [['restart', RotateCw, 'Restart', 'is restarting'], ['stop', Square, 'Stop', 'was stopped']] : [['start', Play, 'Start', 'is starting']]).map(([action, icon, label, done]) => (labels
    ? <Button key={action} variant={action === 'start' ? 'primary' : 'secondary'} icon={icon} busy={busy === action} disabled={server.status !== 'ready' || !!busy || !!server.operation} onClick={() => act(action, done)}>{label}</Button>
    : <IconButton key={action} icon={busy === action ? RotateCw : icon} label={`${label} ${server.name}`} className={cx(busy === action && '[&_svg]:animate-spin')} disabled={server.status !== 'ready' || !!busy || !!server.operation} onClick={() => act(action, done)} />));
}

const SIZES = [['Small', 1, 2048, 10, 'up to about 10 players'], ['Medium', 2, 4096, 20, 'about 20 players or some plugins'], ['Large', 4, 8192, 40, 'bigger groups and many plugins']];

function CreateServer({ onClose }) {
  const { data: info, error } = useApi('/minecraft/versions');
  const [form, setForm] = useState({ name: '', type: 'paper', version: '', vcpus: 1, memoryMb: 2048, diskGb: 10, motd: '', maxPlayers: 20, gamemode: 'survival', difficulty: 'normal', seed: '', eula: false });
  const set = (change) => setForm((f) => ({ ...f, ...change }));
  const navigate = useNavigate();
  const toast = useToast();
  const list = info?.[form.type] || [];
  return (
    <FormModal wide title="Create a Minecraft server" submitLabel="Create server" onClose={onClose} submit={async () => {
      if (!form.eula) throw new Error('Accept the Minecraft EULA first');
      const server = await post('/minecraft', {
        name: form.name, type: form.type, version: form.version || list[0], vcpus: Number(form.vcpus), memoryMb: Number(form.memoryMb), diskGb: Number(form.diskGb), eula: true,
        properties: { motd: form.motd || form.name, 'max-players': Number(form.maxPlayers), gamemode: form.gamemode, difficulty: form.difficulty, ...(form.seed && { 'level-seed': form.seed }) },
      });
      toast(`${server.name} is being created`);
      navigate(`/minecraft/${server.id}/overview`);
    }}>
      {error && <Notice tone="bad">{error.message}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" hint="Lowercase letters, digits and dashes."><input className="field" value={form.name} onChange={(e) => set({ name: e.target.value.toLowerCase() })} placeholder="survival" pattern="[a-z]([a-z0-9\-]{0,28}[a-z0-9])" required autoComplete="off" /></Field>
        <Field label="Text in the server list"><input className="field" value={form.motd} onChange={(e) => set({ motd: e.target.value })} maxLength={120} placeholder="Welcome to our world" /></Field>
        <Field label="Software" hint={SOFTWARE[form.type][1]}><select className="field" value={form.type} onChange={(e) => set({ type: e.target.value, version: '' })}>{Object.entries(SOFTWARE).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}</select></Field>
        <Field label="Minecraft version"><select className="field" value={form.version || list[0] || ''} disabled={!info} onChange={(e) => set({ version: e.target.value })}>{info ? list.map((v, i) => <option key={v} value={v}>{v}{i === 0 && ' (newest)'}</option>) : <option>Loading</option>}</select></Field>
      </div>
      <div>
        <div className="mb-2 text-sm font-medium">Size</div>
        <div className="mb-3 grid gap-2 sm:grid-cols-3">
          {SIZES.filter(([, cpu, mem]) => !info || (cpu <= info.limits.vcpus && mem <= info.limits.memoryMb)).map(([label, vcpus, memoryMb, diskGb, hint]) => (
            <button key={label} type="button" aria-pressed={form.memoryMb === memoryMb && form.vcpus === vcpus} onClick={() => set({ vcpus, memoryMb, diskGb })}
              className={cx('rounded-xl border p-3 text-left transition-colors hover:border-brand', form.memoryMb === memoryMb && form.vcpus === vcpus ? 'border-brand bg-brand-soft/40 ring-1 ring-brand' : 'border-line')}><b>{label}</b><span className="block text-[13px] text-muted">{megabytes(memoryMb)}, {hint}</span></button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="vCPU cores"><input className="field" type="number" min="1" max={info?.limits.vcpus} value={form.vcpus} onChange={(e) => set({ vcpus: e.target.value })} required /></Field>
          <Field label="Memory (MB)"><input className="field" type="number" min="1024" max={info?.limits.memoryMb} value={form.memoryMb} onChange={(e) => set({ memoryMb: e.target.value })} required /></Field>
          <Field label="Storage (GB)"><input className="field" type="number" min="2" value={form.diskGb} onChange={(e) => set({ diskGb: e.target.value })} required /></Field>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Game mode"><select className="field" value={form.gamemode} onChange={(e) => set({ gamemode: e.target.value })}><option value="survival">Survival</option><option value="creative">Creative</option><option value="adventure">Adventure</option></select></Field>
        <Field label="Difficulty"><select className="field" value={form.difficulty} onChange={(e) => set({ difficulty: e.target.value })}><option value="peaceful">Peaceful</option><option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option></select></Field>
        <Field label="Most players"><input className="field" type="number" min="1" max="1000" value={form.maxPlayers} onChange={(e) => set({ maxPlayers: e.target.value })} required /></Field>
        <Field label="World seed"><input className="field" value={form.seed} onChange={(e) => set({ seed: e.target.value })} maxLength={60} placeholder="Random" /></Field>
      </div>
      <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-1 size-4 accent-brand" checked={form.eula} onChange={(e) => set({ eula: e.target.checked })} required /><span>I accept the <a className="font-medium text-brand underline" href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">Minecraft EULA</a> of Mojang.</span></label>
    </FormModal>
  );
}

export function MinecraftList() {
  const { data, error, reload } = useApi('/minecraft', 4000);
  const [creating, setCreating] = useState(false);
  const admin = useIsAdmin();
  const create = <Button icon={Plus} onClick={() => setCreating(true)}>Create server</Button>;
  return (
    <Page title="Minecraft" intro="Game servers for you and your friends, with a live console, plugins and files." actions={create}>
      {!data ? <Loading error={error} /> : data.length === 0
        ? <Card flush><Empty icon={Gamepad2} title="No Minecraft server yet" action={create}>Choose a version and a size. The world is ready to join after about a minute.</Empty></Card>
        : (
          <div className="stagger grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {data.map((s) => (
              <article key={s.id} className="card lift flex flex-col p-5">
                <div className="flex items-start gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-good-soft text-good"><Gamepad2 size={20} aria-hidden /></span>
                  <div className="min-w-0 flex-1"><h2 className="truncate text-base font-semibold"><Link to={`/minecraft/${s.id}/overview`} className="hover:text-brand">{s.name}</Link></h2><p className="text-sm text-muted">{SOFTWARE[s.type][0]} {s.version}{admin && s.owner && <><br />Customer: {s.owner}</>}</p></div>
                  <State value={s.live.state} />
                </div>
                <div className="my-5 flex-1 space-y-3">
                  {s.status === 'provisioning' && <Notice>{s.progress || 'Preparing'}…</Notice>}
                  {s.status === 'error' && <Notice tone="bad">{s.error}</Notice>}
                  {s.status === 'ready' && <>
                    <div className="flex items-center rounded-lg bg-canvas pl-3"><code className="min-w-0 flex-1 truncate text-sm">{gameAddress(s)}</code><CopyButton text={gameAddress(s)} label="Copy address" /></div>
                    <Meter label="Players" value={s.live.players?.online || 0} max={s.live.players?.max || 1} text={s.live.players ? `${s.live.players.online} of ${s.live.players.max}` : 'Offline'} />
                    <Meter label="Memory" value={s.live.memory || 0} max={s.memory_mb * 2 ** 20} text={s.live.memory ? `${bytes(s.live.memory)} of ${megabytes(s.memory_mb)}` : megabytes(s.memory_mb)} />
                    <Meter label="CPU" value={s.live.cpu || 0} max={100} text={s.live.cpu === undefined ? 'Off' : percent(s.live.cpu)} />
                  </>}
                </div>
                <div className="flex items-center gap-1 border-t border-line pt-3"><Link to={`/minecraft/${s.id}/overview`} className="mr-auto inline-flex items-center gap-1.5 py-1.5 font-medium text-brand hover:text-brand-dark">Manage<ArrowRight size={15} aria-hidden /></Link>{s.status === 'ready' && <GameButtons server={s} reload={reload} />}</div>
              </article>
            ))}
          </div>
        )}
      {creating && <CreateServer onClose={() => setCreating(false)} />}
    </Page>
  );
}
