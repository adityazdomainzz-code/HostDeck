import { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, RotateCw } from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { Button, IconButton, cx } from './ui.jsx';

/**
 * Terminal connected to the server over a WebSocket. With `readOnly` it only shows output,
 * and `children` can add an input line of their own below it.
 */
export function Console({ title, path, readOnly, children }) {
  const holder = useRef(null);
  const frame = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Connecting');
  const [full, setFull] = useState(false);

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: !readOnly, disableStdin: !!readOnly, convertEol: !!readOnly, fontSize: 14, scrollback: 5000,
      fontFamily: 'ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace',
      theme: { background: '#1d1e30', foreground: '#f4f5ff', cursor: readOnly ? '#1d1e30' : '#a98bff', selectionBackground: '#673de699' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(holder.current);
    fit.fit();
    const ws = new WebSocket(`wss://${window.location.host}${path}${readOnly ? '' : `&cols=${term.cols}&rows=${term.rows}`}`);
    ws.binaryType = 'arraybuffer';
    const send = (msg) => { if (!readOnly && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
    ws.onopen = () => {
      setStatus('Connected');
      if (!readOnly) term.focus();
    };
    ws.onmessage = (e) => term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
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
  }, [path, attempt, readOnly]);

  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === frame.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  return (
    <section ref={frame} aria-label={title} className={cx('flex flex-col overflow-hidden bg-ink text-white', full ? 'h-dvh' : 'h-[min(46rem,calc(100dvh-13rem))] min-h-80 rounded-2xl')}>
      <div className="flex min-h-12 items-center gap-3 border-b border-white/12 pr-2 pl-5">
        <span className={cx('size-2 shrink-0 rounded-full', { Connected: 'bg-[#43e0b0]', Connecting: 'bg-[#ffc46b]', Disconnected: 'bg-[#ff7b98]' }[status])} aria-hidden />
        <h2 className="truncate font-semibold">{title}</h2>
        <span className="flex-1 text-sm text-white/70" role="status">{status}</span>
        {status === 'Disconnected' && <Button small icon={RotateCw} onClick={() => { setStatus('Connecting'); setAttempt((a) => a + 1); }}>Reconnect</Button>}
        <IconButton icon={full ? Minimize : Maximize} label={full ? 'Leave full screen' : 'Full screen'} className="text-white/80 hover:bg-white/10 hover:text-white"
          onClick={() => (full ? document.exitFullscreen() : frame.current.requestFullscreen().catch(() => {}))} />
      </div>
      <div ref={holder} className="min-h-0 flex-1" />
      {children}
    </section>
  );
}
