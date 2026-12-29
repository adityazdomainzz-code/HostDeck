import { Bell, KeyRound, Route, ScrollText } from 'lucide-react';
import { Badge, Card, Notice, Page, Toggle, useAction } from '../components/ui.jsx';
import { api, useApi } from '../lib/api.js';

const PLANNED = [
  [ScrollText, 'Payload inspector', 'See every webhook as it arrives, with headers, body and signature check. Send it again with one click while you debug.'],
  [Route, 'Event routing', 'Forward events to a VPS, a website or an app. Filter by content, and retry when the receiver is down.'],
  [KeyRound, 'API gateway', 'Give scripts their own keys to manage this server, with limits on what each key may do and how often.'],
];
const SAMPLE = `POST /hooks/deploy
X-Signature: sha256=9f2c…

{
  "event": "push",
  "branch": "main",
  "repository": "shop"
}`;

export function Webhooks() {
  const { data, reload } = useApi('/settings');
  const [busy, run] = useAction();
  const on = !!data?.notifyWebhooks;
  return (
    <Page title="Webhooks & API Hub" actions={<Badge tone="brand">Coming soon</Badge>} intro="Connect your server to the tools you already use. None of this works yet; here is what is planned.">
      <Card className="mb-5">
        <div className="grid items-center gap-8 lg:grid-cols-2">
          <div>
            <h2 className="text-xl font-bold">Receive an event, check it, send it on</h2>
            <p className="mt-2 text-muted">A push to your repository could deploy a website. A payment could start a VPS. The hub will receive these events, show you what is in them and pass them to the right place.</p>
            <div className="mt-6 flex items-center gap-3"><Toggle label="Notify me" checked={on} disabled={!data || !!busy} onChange={(notifyWebhooks) => run('notify', async () => { await api('/settings', { method: 'PATCH', body: { notifyWebhooks } }); await reload(); })} /><span className="font-medium">Notify me when it is ready</span></div>
            {on && <Notice tone="good" className="mt-4"><Bell size={14} className="mr-1 inline" aria-hidden />Saved. After an update that adds the hub, this page will tell you.</Notice>}
          </div>
          <figure className="overflow-hidden rounded-xl bg-ink text-white"><figcaption className="flex justify-between border-b border-white/15 px-4 py-2.5 text-[13px]"><span>Example event</span><span className="opacity-75">Preview</span></figcaption><pre className="overflow-x-auto p-4 text-[13px] leading-relaxed">{SAMPLE}</pre></figure>
        </div>
      </Card>
      <div className="grid gap-5 md:grid-cols-3">
        {PLANNED.map(([Icon, title, text]) => <Card key={title}><Icon size={22} className="mb-3 text-brand" aria-hidden /><h2 className="font-semibold">{title}</h2><p className="mt-1 text-sm text-muted">{text}</p></Card>)}
      </div>
    </Page>
  );
}
