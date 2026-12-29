import { useEffect, useRef, useState } from 'react';
import { RotateCw, X } from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { Button, IconButton } from './ui.jsx';

/** Full terminal in a dialog, connected to the server over a WebSocket. */
export function WebConsole({ vps, onClose }) {
  const dialog = useRef(null);
  const holder = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Connecting');

  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true, fontSize: 14, scrollback: 5000,
      fontFamily: 'ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace',
      theme: { background: '#1d1e30', foreground: '#f4f5ff', cursor: '#a98bff', selectionBackground: '#673de699' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(holder.current);
    fit.fit();
    const url = `wss://${window.location.host}/ws/terminal?vps=${vps.id}&cols=${term.cols}&rows=${term.rows}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const send = (msg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
    ws.onopen = () => {
      setStatus('Connected');
      term.focus();
    };
    ws.onmessage = (e) => term.write(new Uint8Array(e.data));
    ws.onclose = () => setStatus('Disconnected');
    term.onData((data) => send({ type: 'input', data }));
    term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(holder.current);
    return () => {
      observer.disconnect();
      ws.onclose = null;
      ws.close();
      term.dispose();
    };
  }, [vps.id, attempt]);

  return (
    // Escape belongs to the programs in the terminal, so it does not close this dialog.
    <dialog ref={dialog} aria-label={`Console of ${vps.name}`} onCancel={(e) => e.preventDefault()} onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault(); }}
      className="m-auto h-[88dvh] w-[calc(100%-2rem)] max-w-5xl overflow-hidden rounded-2xl bg-ink backdrop:bg-ink/50">
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 bg-white py-2 pr-2 pl-5">
          <h2 className="font-semibold">{vps.name}</h2>
          <span className="flex-1 text-sm text-muted" role="status">{status}</span>
          {status === 'Disconnected' && <Button small variant="secondary" icon={RotateCw} onClick={() => { setStatus('Connecting'); setAttempt((a) => a + 1); }}>Reconnect</Button>}
          <IconButton icon={X} label="Close console" onClick={onClose} />
        </div>
        <div ref={holder} className="min-h-0 flex-1" />
      </div>
    </dialog>
  );
}
