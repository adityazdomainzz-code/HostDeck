import pty from 'node-pty';
import { WebSocketServer } from 'ws';
import { sameOrigin, sessionFrom, sessionValid } from './auth.js';
import { log } from './db.js';
import { engines } from './engines/index.js';
import { getReadyVps } from './vps.js';

const MAX_TERMINALS = 20;
const size = (n, max) => Math.min(max, Math.max(2, Math.trunc(Number(n)) || 80));

/**
 * Web terminal. Browser -> server: {"type":"input","data":…} or {"type":"resize","cols":…,"rows":…}.
 * Server -> browser: raw terminal output as binary frames.
 */
export function registerTerminal(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

  server.on('upgrade', (req, socket, head) => {
    const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url, 'https://panel');
    if (url.pathname !== '/ws/terminal') return refuse('404 Not Found');
    // Browsers do not apply CORS to WebSockets, so the origin has to be checked here.
    if (!sameOrigin(req)) return refuse('403 Forbidden');
    const session = sessionFrom(req);
    if (!session) return refuse('401 Unauthorized');
    if (wss.clients.size >= MAX_TERMINALS) return refuse('503 Service Unavailable');
    let vps;
    try {
      vps = getReadyVps(Number(url.searchParams.get('vps')));
    } catch {
      return refuse('404 Not Found');
    }
    wss.handleUpgrade(req, socket, head, (ws) => open(ws, vps, session, url.searchParams));
  });
}

function open(ws, vps, session, params) {
  const { file, args, hint } = engines[vps.engine].consoleCommand(vps);
  if (hint) ws.send(Buffer.from(`\x1b[2m${hint}\x1b[0m\r\n`));
  const { PATH, HOME, LANG } = process.env;
  let term;
  try {
    term = pty.spawn(file, args, {
      name: 'xterm-256color', cols: size(params.get('cols'), 500), rows: size(params.get('rows'), 300),
      env: { PATH, HOME: HOME || '/root', LANG: LANG || 'C.UTF-8', TERM: 'xterm-256color' }, encoding: null,
    });
  } catch (err) {
    ws.close(1011, err.message.slice(0, 100));
    return;
  }
  log(`${vps.name}: console opened by ${session.username}`);

  let ended = false;
  let alive = true;
  term.onData((data) => {
    ws.send(data);
    if (ws.bufferedAmount > 4 << 20) {
      // The browser cannot keep up; hold the program back until the buffer drains.
      term.pause();
      const wait = setInterval(() => {
        if (!ended && ws.readyState === ws.OPEN && ws.bufferedAmount > 1 << 20) return;
        clearInterval(wait);
        if (!ended) term.resume();
      }, 50);
    }
  });
  term.onExit(() => {
    ended = true;
    ws.close(1000, 'Session ended');
  });

  ws.on('pong', () => { alive = true; });
  ws.on('message', (raw) => {
    if (ended) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'input' && typeof msg.data === 'string') term.write(msg.data);
    else if (msg.type === 'resize') term.resize(size(msg.cols, 500), size(msg.rows, 300));
  });
  const heartbeat = setInterval(() => {
    if (!alive || !sessionValid(session.token)) return ws.terminate();
    alive = false;
    ws.ping();
  }, 30_000);
  ws.on('error', () => ws.terminate());
  ws.on('close', () => {
    clearInterval(heartbeat);
    if (ended) return;
    // `docker exec` leaves its shell running when it is killed, so ask the shell to exit first.
    if (vps.engine !== 'qemu') term.write('\x03\x04\x04');
    setTimeout(() => { if (!ended) term.kill('SIGKILL'); }, 700);
  });
}
