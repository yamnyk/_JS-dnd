// The page: the real terminal on the left, the panels on the right, one websocket to the local server.
import { Terminal } from '/vendor/xterm.mjs';
import { FitAddon } from '/vendor/addon-fit.mjs';
import { renderNotice, renderOverlay, renderSide } from './panels.js';

const FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const REPLACED = 4000;

const side = document.getElementById('side');
const overlay = document.getElementById('overlay');
const notice = document.getElementById('notice');
const holder = document.getElementById('terminal');

const ui = {
  zoom: 0,
  overlay: false,
  state: null,
  change(patch) {
    Object.assign(ui, patch);
    draw();
  },
};

function draw() {
  if (!ui.state) return;
  renderSide(side, ui.state, ui);
  renderOverlay(overlay, ui.state, ui);
}

const term = new Terminal({
  cursorBlink: true,
  fontSize: 14,
  fontFamily: FONT,
  scrollback: 10000,
  theme: { background: '#0f1115', foreground: '#e6e6e6' },
});
const fit = new FitAddon();
term.loadAddon(fit);
term.open(holder);

const socket = new WebSocket(`ws://${location.host}/ws`);
const send = (message) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};

// The terminal takes the size of its box; the program in the server's terminal is told the new size.
function fitAndTell() {
  fit.fit();
  send({ type: 'resize', cols: term.cols, rows: term.rows });
}

const words = (key) => ui.state?.strings?.[key] ?? '';

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.type === 'screen') {
    // The whole screen and history come back after a reload.
    term.reset();
    term.resize(message.cols, message.rows);
    term.write(message.data, fitAndTell);
  } else if (message.type === 'data') {
    term.write(message.data);
  } else if (message.type === 'state') {
    ui.state = message.state;
    document.documentElement.lang = message.state.language;
    draw();
  } else if (message.type === 'exit') {
    renderNotice(notice, words('web.conn.closed'));
  }
});

socket.addEventListener('close', (event) => {
  renderNotice(notice, words(event.code === REPLACED ? 'web.conn.replaced' : 'web.conn.closed'));
});

term.onData((data) => send({ type: 'data', data }));
new ResizeObserver(() => fitAndTell()).observe(holder);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && ui.overlay) ui.change({ overlay: false });
});
overlay.addEventListener('click', (event) => {
  if (event.target === overlay) ui.change({ overlay: false });
});
term.focus();
