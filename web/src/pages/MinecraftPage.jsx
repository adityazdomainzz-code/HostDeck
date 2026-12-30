import { useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Blocks, CornerDownLeft, Plus, Trash2, Upload, X } from 'lucide-react';
import { UsageCharts } from '../components/AreaChart.jsx';
import { Console } from '../components/Console.jsx';
import { Button, Card, Confirm, CopyButton, Empty, Field, IconButton, Loading, Meter, Notice, Page, Rows, Setting, Table, Toggle, Working, useAction, useToast } from '../components/ui.jsx';
import { api, del, patch, post, put, useApi } from '../lib/api.js';
import { bytes, dateTime, duration, megabytes } from '../lib/format.js';
import { useResource } from '../lib/session.js';
import { BackupList } from './Backups.jsx';
import { Files } from './Files.jsx';
import { GameButtons, SOFTWARE, gameAddress } from './MinecraftList.jsx';

const online = (s) => s.live.state === 'running';

function Overview({ server }) {
  const address = gameAddress(server);
  const { players, startedAt } = server.live;
  return (
    <div className="stagger space-y-5">
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Join the server" className="lg:col-span-2">
          <div className="flex items-center gap-1 rounded-xl bg-canvas py-2 pr-2 pl-5"><code className="min-w-0 flex-1 text-xl font-semibold break-all">{address}</code><CopyButton text={address} label="Copy address" /></div>
          <p className="mt-3 text-sm text-muted">In Minecraft Java Edition {server.version}, open Multiplayer, choose Add Server and paste this address.{server.properties['white-list'] === 'true' && ' The whitelist is on, so add players first.'}</p>
        </Card>
        <Card title="Players online">
          <div className="text-4xl font-bold tabular-nums">{players ? players.online : 0}<span className="text-lg font-medium text-muted"> of {players?.max ?? server.properties['max-players'] ?? 20}</span></div>
          <p className="mt-2 text-sm text-muted">{players?.sample?.length ? players.sample.join(', ') : 'Nobody is playing right now.'}</p>
        </Card>
      </div>
      {online(server) && <UsageCharts data={server.history} memoryTotal={server.memory_mb * 2 ** 20} format={bytes} />}
      <Card title="Details">
        <div className="grid gap-x-12 gap-y-5 lg:grid-cols-2">
          <Rows rows={[['Software', `${SOFTWARE[server.type][0]} ${server.version}`], ['Java', server.java], ['Size', `${server.vcpus} vCPU, ${megabytes(server.memory_mb)} memory`], startedAt && online(server) && ['Running for', duration((Date.now() - startedAt) / 1000)], ['Created', dateTime(server.created)]]} />
          <Meter label="Storage" value={server.live.disk || 0} max={server.disk_gb * 2 ** 30} text={`${bytes(server.live.disk || 0)} of ${server.disk_gb} GB`} />
        </div>
      </Card>
    </div>
  );
}

function ConsolePage({ server }) {
  const [line, setLine] = useState('');
  const past = useRef([]);
  const at = useRef(0);
  const [busy, run] = useAction();
  const send = (e) => {
    e.preventDefault();
    if (!line.trim()) return;
    past.current = [...past.current, line].slice(-50);
    at.current = past.current.length;
    run('command', async () => { await post(`/minecraft/${server.id}/command`, { command: line.trim() }); setLine(''); });
  };
  const recall = (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    at.current = Math.max(0, Math.min(past.current.length, at.current + step));
    setLine(past.current[at.current] || '');
  };
  return (
    <Console title="Server console" path={`/ws/minecraft?id=${server.id}`} readOnly>
      <form onSubmit={send} className="flex items-center gap-2 border-t border-white/12 p-2 pl-5">
        <span className="font-mono text-white/70" aria-hidden>&gt;</span>
        <input aria-label="Command" value={line} onChange={(e) => setLine(e.target.value)} onKeyDown={recall} disabled={!online(server)} maxLength={500} autoComplete="off" spellCheck={false} autoFocus
          placeholder={online(server) ? 'Type a command, for example: say Hello' : 'The server has to be running for commands'} className="min-w-0 flex-1 bg-transparent py-2 font-mono text-sm outline-none placeholder:text-white/55" />
        <Button type="submit" small icon={CornerDownLeft} busy={busy === 'command'} disabled={!online(server) || !line.trim()}>Send</Button>
      </form>
    </Console>
  );
}

const LISTS = [
  ['whitelist', 'Whitelist', 'These players may join while the whitelist is on.', (n) => `whitelist add ${n}`, (n) => `whitelist remove ${n}`],
  ['ops', 'Operators', 'They can use every command in the game.', (n) => `op ${n}`, (n) => `deop ${n}`],
  ['banned', 'Banned players', 'They cannot join any more.', (n) => `ban ${n}`, (n) => `pardon ${n}`],
];
function Players({ server, reload }) {
  const [names, setNames] = useState({});
  const [busy, run] = useAction();
  const on = online(server);
  const send = (key, command, message) => run(key, async () => {
    await post(`/minecraft/${server.id}/command`, { command });
    await new Promise((done) => { setTimeout(done, 1200); }); // the game needs a moment to look the player up and save the list
    await reload();
  }, message);
  return (
    <div className="space-y-5">
      {!on && <Notice tone="warn">Start the server to change these lists.</Notice>}
      <div className="stagger grid items-start gap-5 lg:grid-cols-3">
        {LISTS.map(([id, title, text, add, remove]) => (
          <Card key={id} title={title}>
            <p className="mb-4 text-sm text-muted">{text}</p>
            <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); send(id, add(names[id]), `Sent. ${names[id]} appears in the list if the player exists.`); setNames({ ...names, [id]: '' }); }}>
              <input className="field" aria-label={`Player for ${title}`} placeholder="Player name" value={names[id] || ''} onChange={(e) => setNames({ ...names, [id]: e.target.value })} pattern="\.?[A-Za-z0-9_]{2,16}" required disabled={!on} />
              <Button type="submit" icon={Plus} busy={busy === id} disabled={!on}>Add</Button>
            </form>
            <ul className="space-y-1">
              {server.players[id]?.map((n) => <li key={n} className="flex items-center justify-between rounded-lg bg-canvas py-0.5 pr-0.5 pl-3 font-medium">{n}<IconButton icon={X} label={`Remove ${n} from ${title}`} disabled={!on || !!busy} onClick={() => send(`${id}-${n}`, remove(n), `${n} was removed`)} /></li>)}
              {!server.players[id]?.length && <li className="text-sm text-muted">Nobody yet.</li>}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}

const SWITCHES = [
  ['white-list', 'Whitelist', 'Only players on the whitelist can join.', false], ['pvp', 'Players can fight each other', 'Turns player versus player on.', true], ['hardcore', 'Hardcore', 'Players who die can only watch.', false],
  ['online-mode', 'Check accounts with Mojang', 'Turn it off only behind a proxy, because then anyone can use any name.', true], ['allow-flight', 'Allow flying', 'Needed by some plugins and mods in survival mode.', false],
  ['enable-command-block', 'Command blocks', 'Lets operators automate the world.', false],
];
function World({ server, reload }) {
  const p = server.properties;
  const [form, setForm] = useState(() => ({
    motd: p.motd ?? '', 'max-players': p['max-players'] ?? 20, gamemode: p.gamemode ?? 'survival', difficulty: p.difficulty ?? 'normal', 'view-distance': p['view-distance'] ?? 10, 'simulation-distance': p['simulation-distance'] ?? 10,
    'spawn-protection': p['spawn-protection'] ?? 16, ...Object.fromEntries(SWITCHES.map(([key, , , usual]) => [key, p[key] === undefined ? usual : p[key] === 'true'])),
  }));
  const [saved, setSaved] = useState(form);
  const [busy, run] = useAction();
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const number = (key, label, min, max, hint) => <Field label={label} hint={hint}><input className="field" type="number" min={min} max={max} value={form[key]} onChange={set(key)} required /></Field>;
  const save = (restart) => run(restart ? 'restart' : 'save', async () => {
    const changes = Object.fromEntries(Object.entries(form).filter(([k, v]) => v !== saved[k]).map(([k, v]) => [k, ['max-players', 'view-distance', 'simulation-distance', 'spawn-protection'].includes(k) ? Number(v) : v]));
    await put(`/minecraft/${server.id}/properties`, changes);
    setSaved(form);
    if (restart) await post(`/minecraft/${server.id}/restart`);
    await reload();
  }, restart ? 'Saved. The server is restarting' : 'Saved. The changes apply after the next restart');
  const same = JSON.stringify(form) === JSON.stringify(saved);
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(online(server)); }} className="space-y-5">
      <Card title="World and players">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="sm:col-span-2 lg:col-span-3"><Field label="Text in the server list"><input className="field" value={form.motd} onChange={set('motd')} maxLength={120} /></Field></div>
          {number('max-players', 'Most players', 1, 1000)}
          <Field label="Game mode"><select className="field" value={form.gamemode} onChange={set('gamemode')}>{['survival', 'creative', 'adventure', 'spectator'].map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select></Field>
          <Field label="Difficulty"><select className="field" value={form.difficulty} onChange={set('difficulty')}>{['peaceful', 'easy', 'normal', 'hard'].map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select></Field>
          {number('view-distance', 'View distance', 3, 32, 'Chunks. Less makes the server faster.')}
          {number('simulation-distance', 'Simulation distance', 3, 32, 'Chunks where things move and grow.')}
          {number('spawn-protection', 'Protected area at spawn', 0, 1000, 'Blocks that only operators can change.')}
        </div>
      </Card>
      <Card title="Rules">{SWITCHES.map(([key, title, text]) => <Setting key={key} title={title} text={text}><Toggle label={title} checked={form[key]} onChange={(v) => setForm({ ...form, [key]: v })} /></Setting>)}</Card>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={same || !!busy} busy={busy === 'restart'}>{online(server) ? 'Save and restart' : 'Save'}</Button>
        {online(server) && <Button variant="secondary" disabled={same || !!busy} busy={busy === 'save'} onClick={() => save(false)}>Save for later</Button>}
      </div>
    </form>
  );
}

function Plugins({ server }) {
  const base = `/space/minecraft/${server.id}`;
  const { data, error, reload } = useApi(`${base}?path=/plugins`, 0);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(null);
  const picker = useRef(null);
  const toast = useToast();
  const jars = data?.entries.filter((f) => f.regular && f.name.endsWith('.jar')) || [];
  const upload = async (files) => {
    setUploading(true);
    for (const file of files) {
      try {
        if (!file.name.endsWith('.jar')) throw new Error('Plugins are .jar files');
        await api(`${base}/upload?path=${encodeURIComponent(`/plugins/${file.name}`)}&overwrite=true`, { method: 'PUT', raw: file });
        toast(`${file.name} is installed. Restart the server to load it.`);
      } catch (err) {
        toast(`${file.name}: ${err.message}`, 'bad');
      }
    }
    setUploading(false);
    reload();
  };
  return (
    <Card flush title="Plugins" actions={<><Button small icon={Upload} busy={uploading} onClick={() => picker.current.click()}>Upload plugin</Button><input ref={picker} type="file" accept=".jar" multiple hidden onChange={(e) => { upload([...e.target.files]).finally(() => { e.target.value = ''; }); }} /></>}>
      <p className="px-5 pb-3 text-sm text-muted">Download plugins for Paper {server.version} from <a href="https://hangar.papermc.io" target="_blank" rel="noreferrer" className="font-medium text-brand">Hangar</a> or <a href="https://modrinth.com/plugins" target="_blank" rel="noreferrer" className="font-medium text-brand">Modrinth</a> and upload the .jar file here. A plugin has full access to this Minecraft server, so use only ones you trust.</p>
      {!data ? <div className="px-5 pb-5">{error?.status === 404 ? <Notice>The plugin folder appears after the first start.</Notice> : <Loading error={error} />}</div> : jars.length === 0 ? <Empty icon={Blocks} title="No plugins yet">Uploaded plugins are listed here.</Empty> : (
        <Table head={['Plugin', 'Size', 'Added', '']}>
          {jars.map((f) => <tr key={f.name}><td className="td font-medium break-all">{f.name}</td><td className="td whitespace-nowrap text-muted tabular-nums">{bytes(f.size)}</td><td className="td whitespace-nowrap text-muted">{dateTime(f.modified)}</td><td className="td"><IconButton icon={Trash2} className="ml-auto" label={`Delete ${f.name}`} onClick={() => setRemoving(f.name)} /></td></tr>)}
        </Table>
      )}
      {removing && <Confirm title={`Delete ${removing}?`} label="Delete plugin" onClose={() => setRemoving(null)} action={async () => { await del(`${base}?path=${encodeURIComponent(`/plugins/${removing}`)}`); await reload(); }}>Its settings folder stays. The change applies after a restart.</Confirm>}
    </Card>
  );
}

function Settings({ server, reload }) {
  const { data: info } = useApi('/minecraft/versions');
  const [form, setForm] = useState({ vcpus: server.vcpus, memoryMb: server.memory_mb, version: server.version });
  const [asking, setAsking] = useState(false);
  const toast = useToast();
  const list = info?.[server.type] || [server.version];
  const changed = Number(form.vcpus) !== server.vcpus || Number(form.memoryMb) !== server.memory_mb || form.version !== server.version;
  const newVersion = form.version !== server.version;
  return (
    <Card>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); setAsking(true); }}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Minecraft version"><select className="field" value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })}>{(list.includes(server.version) ? list : [server.version, ...list]).map((v) => <option key={v}>{v}</option>)}</select></Field>
          <Field label="vCPU cores"><input className="field" type="number" min="1" max={info?.limits.vcpus} value={form.vcpus} onChange={(e) => setForm({ ...form, vcpus: e.target.value })} required /></Field>
          <Field label="Memory (MB)"><input className="field" type="number" min="1024" max={info?.limits.memoryMb} value={form.memoryMb} onChange={(e) => setForm({ ...form, memoryMb: e.target.value })} required /></Field>
        </div>
        <Button type="submit" disabled={!changed}>Save and restart</Button>
      </form>
      {asking && <Confirm danger={newVersion} title={newVersion ? `Change to Minecraft ${form.version}?` : 'Restart with the new size?'} label="Save and restart" onClose={() => setAsking(false)} action={async () => { await patch(`/minecraft/${server.id}`, { vcpus: Number(form.vcpus), memoryMb: Number(form.memoryMb), version: form.version }); await reload(); toast('Saved'); }}>{newVersion ? 'Minecraft converts the world to a newer version, and it cannot go back. Going to an older version can damage the world. Create a backup first.' : 'Players are disconnected for a moment.'}</Confirm>}
    </Card>
  );
}

function Delete({ server }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  return (
    <Card>
      <h2 className="text-lg font-semibold">Delete this server</h2>
      <p className="mt-1 mb-5 max-w-xl text-muted">The world, all settings and all files are deleted for good. Backups are kept.</p>
      <Button variant="danger" icon={Trash2} disabled={server.status === 'provisioning'} onClick={() => setOpen(true)}>Delete server</Button>
      {open && <Confirm title={`Delete ${server.name}?`} label="Delete server" confirmText={server.name} onClose={() => setOpen(false)} action={async () => { await del(`/minecraft/${server.id}`); navigate('/minecraft'); }}>This cannot be undone.</Confirm>}
    </Card>
  );
}

const SECTIONS = {
  overview: ['Overview', Overview], console: ['Console', ConsolePage], players: ['Players', Players], world: ['Game settings', World], plugins: ['Plugins', Plugins],
  backups: ['Backups', ({ server }) => <BackupList only={{ kind: 'minecraft', id: server.id }} />], settings: ['Size and version', Settings], delete: ['Delete', Delete],
};
export function MinecraftPage() {
  const { section } = useParams();
  const { data: server, reload } = useResource();
  const ready = server.status === 'ready';
  if (section === 'files' && ready) return <Files key={server.id} base={`/space/minecraft/${server.id}`} root={server.name} intro="Worlds, plugins and settings. Stop the server before you replace a world." />;
  if (!SECTIONS[section]) return <Navigate to={`/minecraft/${server.id}/overview`} replace />;
  const [title, Section] = SECTIONS[section];
  return (
    <Page key={section} title={section === 'overview' ? server.name : title} actions={ready && ['overview', 'console', 'plugins'].includes(section) && <GameButtons server={server} reload={reload} labels />}>
      {server.operation && <div className="mb-5"><Working>{server.operation} is running</Working></div>}
      {server.status === 'provisioning' && <Working>{server.progress || 'Preparing'}</Working>}
      {(server.status === 'error' || server.error) && <Notice tone="bad" className="mb-5">{server.error}</Notice>}
      {(ready || section === 'delete') && <Section server={server} reload={reload} />}
    </Page>
  );
}
