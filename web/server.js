// The local server of web mode. play.sh starts it as: node web/server.js -- claude "/play" ...
// It runs the given command (the real Claude Code) in a pseudo-terminal on this machine, shows that terminal
// in the browser, and pushes a snapshot of the save (game/web-state.js) next to it. Nothing here touches
// credentials, and nothing here imports the sealed dice files.
//
// Safety: a websocket into a terminal is a shell on this machine, so the server listens on 127.0.0.1 only, on a
// random port; the page, the assets and the websocket all need a random token that is created at launch; and the
// Host and Origin headers must be this server's own, which stops other pages and DNS rebinding.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import { defaultGameDbPath, openGameDb } from '../game/db.js';
import { webState, webStrings } from '../game/web-state.js';
import { fixSpawnHelpers } from './check.js';
import { linkBlock, styler } from './banner.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;

export const SCROLLBACK = 10000;
const COOKIE = 'jsdnd';
const POLL_MS = 300;
const TICK_MS = 5000;
const MAX_MESSAGE = 1024 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const sameToken = (given, token) => {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

const cookieValue = (header) => {
  for (const part of String(header ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return null;
};

const clampInt = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);

// Pushes a new snapshot whenever the save changes: another connection's commit moves PRAGMA data_version, and a
// slow tick covers the values that change with time (health, stamina). A failed read keeps the last snapshot.
function startStateFeed({ dbPath, onState }) {
  let db = null;
  let lastVersion = null;
  let lastJson = null;
  let current = null;
  const open = () => {
    if (db || !existsSync(dbPath)) return;
    try {
      db = openGameDb(dbPath, { busyTimeoutMs: 300, runMigrations: false });
    } catch {
      db = null;
    }
  };
  const compute = () => {
    open();
    let state;
    try {
      state = db ? webState(db) : { stage: 'no-save', language: 'en', strings: webStrings('en') };
    } catch {
      return;
    }
    const json = JSON.stringify(state);
    if (json === lastJson) return;
    lastJson = json;
    current = state;
    onState(state);
  };
  const poll = () => {
    open();
    if (!db) return;
    try {
      const version = db.prepare('PRAGMA data_version').get().data_version;
      if (version !== lastVersion) {
        lastVersion = version;
        compute();
      }
    } catch {
      // A busy database is read again on the next poll.
    }
  };
  compute();
  const pollTimer = setInterval(poll, POLL_MS);
  const tickTimer = setInterval(compute, TICK_MS);
  return {
    current: () => current,
    stop() {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      try {
        db?.close();
      } catch {
        // Already closed.
      }
    },
  };
}

// Starts the server and the program in its terminal. Resolves once it is listening.
// options: { command, args, cwd, env, dbPath, publicDir, vendorDir, cols, rows, scrollback }
export async function startServer(options) {
  const {
    command,
    args = [],
    cwd = REPO,
    env = {},
    dbPath = defaultGameDbPath(),
    publicDir = join(REPO, 'web', 'public'),
    vendorDir = join(REPO, 'web', 'vendor'),
    cols = 100,
    rows = 30,
    scrollback = SCROLLBACK,
  } = options;

  fixSpawnHelpers(REPO);
  const pty = require('node-pty');
  const token = randomBytes(24).toString('base64url');

  const screen = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  const serializer = new SerializeAddon();
  screen.loadAddon(serializer);

  const child = pty.spawn(command, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...env, JSDND_WEB: '1' },
  });

  let client = null; // { ws, queue: [] | null }
  const send = (target, message) => {
    if (target.ws.readyState === 1) target.ws.send(JSON.stringify(message));
  };

  const feed = startStateFeed({
    dbPath,
    onState: (state) => {
      if (client && !client.queue) send(client, { type: 'state', state });
    },
  });

  child.onData((data) => {
    screen.write(data);
    if (!client) return;
    if (client.queue) client.queue.push(data);
    else send(client, { type: 'data', data });
  });

  let exitCode = null;
  let origins = [];
  let finished;
  const done = new Promise((resolveDone) => (finished = resolveDone));

  const hostOk = (host) => origins.some((origin) => origin.endsWith(`//${host}`));
  const originOk = (origin) => origins.includes(origin);

  const httpServer = createServer((req, res) => {
    const deny = (status, text) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(text);
    };
    if (!hostOk(req.headers.host)) return deny(403, 'Wrong host.');
    const url = new URL(req.url, origins[0]);
    const fromUrl = url.searchParams.get('t');
    if (fromUrl !== null) {
      if (!sameToken(fromUrl, token)) return deny(403, 'Wrong token.');
      // The cookie carries the token from here on, so the address bar and history stay clean.
      res.writeHead(302, {
        location: url.pathname,
        'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,
        'cache-control': 'no-store',
      });
      return res.end();
    }
    if (!sameToken(cookieValue(req.headers.cookie), token)) return deny(403, 'Open the address that play.sh printed.');
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405, 'Not allowed.');

    let root = publicDir;
    let rel = decodeURIComponent(url.pathname);
    if (rel.startsWith('/vendor/')) {
      root = vendorDir;
      rel = rel.slice('/vendor'.length);
    }
    if (rel === '/') rel = '/index.html';
    const file = normalize(join(root, rel));
    if (file !== root && !file.startsWith(root + sep)) return deny(404, 'Not found.');
    if (!existsSync(file) || !statSync(file).isFile()) return deny(404, 'Not found.');
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${origins
        .map((o) => o.replace('http', 'ws'))
        .join(' ')}; frame-ancestors 'none'`,
    });
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  httpServer.on('upgrade', (req, socket, head) => {
    const refuse = () => {
      socket.write('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      socket.destroy();
    };
    const url = new URL(req.url, origins[0]);
    const given = cookieValue(req.headers.cookie) ?? url.searchParams.get('t');
    if (!hostOk(req.headers.host) || !originOk(req.headers.origin) || !sameToken(given, token)) return refuse();
    sockets.handleUpgrade(req, socket, head, (ws) => attach(ws));
  });

  function attach(ws) {
    // One active connection: a newer one replaces the older, so a reload is never refused.
    if (client) {
      client.ws.close(4000, 'replaced');
      client.ws.removeAllListeners('message');
    }
    const mine = { ws, queue: [] };
    client = mine;
    // Everything written to the screen so far is in the serialized text; whatever arrives after this empty
    // write is queued and sent after it, so nothing is lost or doubled.
    screen.write('', () => {
      if (client !== mine) return;
      send(mine, { type: 'screen', data: serializer.serialize(), cols: screen.cols, rows: screen.rows });
      const state = feed.current();
      if (state) send(mine, { type: 'state', state });
      for (const data of mine.queue) send(mine, { type: 'data', data });
      mine.queue = null;
      if (exitCode !== null) send(mine, { type: 'exit', code: exitCode });
    });
    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message?.type === 'data' && typeof message.data === 'string' && exitCode === null) {
        child.write(message.data);
      } else if (message?.type === 'resize') {
        const c = clampInt(message.cols, 20, 500);
        const r = clampInt(message.rows, 5, 200);
        if (c === null || r === null || exitCode !== null) return;
        child.resize(c, r);
        screen.resize(c, r);
      }
    });
    ws.on('close', () => {
      if (client === mine) client = null;
    });
  }

  await new Promise((ready, fail) => {
    httpServer.once('error', fail);
    httpServer.listen(0, '127.0.0.1', ready);
  });
  const { port } = httpServer.address();
  origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];

  const stop = (code = 0) => {
    feed.stop();
    try {
      child.kill();
    } catch {
      // Already gone.
    }
    for (const ws of sockets.clients) ws.close(1001, 'closing');
    httpServer.close();
    httpServer.closeAllConnections?.();
    screen.dispose();
    finished(code);
  };

  child.onExit(({ exitCode: code }) => {
    exitCode = code ?? 0;
    if (client && !client.queue) send(client, { type: 'exit', code: exitCode });
    // A moment for the last bytes and the exit message to reach the page, then the server ends with the program.
    setTimeout(() => stop(exitCode), 300);
  });

  return { port, token, url: `${origins[0]}/?t=${token}`, close: () => stop(0), done };
}

async function main() {
  const split = process.argv.indexOf('--');
  const command = split >= 0 ? process.argv[split + 1] : null;
  if (!command) {
    console.error('Usage: node web/server.js -- <command> [arguments]');
    process.exit(2);
  }
  const tty = Boolean(process.stdout.isTTY);
  const noColor = Boolean(process.env.NO_COLOR);
  const style = styler({ tty, noColor });
  const server = await startServer({ command, args: process.argv.slice(split + 2) });
  console.log(style.ok(`The local server is listening on 127.0.0.1:${server.port} (this computer only)`));
  console.log(style.ok(`${command} is running in a terminal of its own`));
  console.log(
    linkBlock(server.url, {
      tty,
      noColor,
      label: 'Open the game in your browser',
      stop: 'Stop the game with Ctrl+C in this window.',
    }),
  );
  const quit = () => {
    server.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, quit);
  process.on('exit', () => server.close());
  const code = await server.done;
  console.log('The game has ended.');
  process.exit(code);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
