import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect as connect_ } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startServer } from '../../web/server.js';
import { openGameDb } from '../../game/db.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld } from '../../game/world.js';
import { SETTING, goodWorld } from '../game/world-fixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const STUB = join(here, 'stub-claude.mjs');

async function launch(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jsdnd-web-'));
  const dbPath = join(dir, 'data', 'game.db');
  const server = await startServer({ command: process.execPath, args: [STUB], dbPath, ...extra });
  return { server, dbPath };
}

// A plain HTTP request that can set its own Host header and cookie.
function get(port, path, { host = `127.0.0.1:${port}`, cookie } = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', fail);
    req.end();
  });
}

// A websocket with an inbox, so a test can wait for a message by what it says.
function connect(server, { origin, token = server.token, cookie } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
    headers: {
      origin: origin ?? `http://127.0.0.1:${server.port}`,
      cookie: cookie ?? `jsdnd=${token}`,
    },
  });
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    inbox.push(message);
    for (const waiter of [...waiters]) waiter();
  });
  const closed = new Promise((done) => ws.on('close', (code) => done(code)));
  const opened = new Promise((done, fail) => {
    ws.on('open', () => done());
    ws.on('unexpected-response', (_req, res) => fail(Object.assign(new Error('refused'), { status: res.statusCode })));
    ws.on('error', fail);
  });
  const waitFor = (test, ms = 8000) =>
    new Promise((done, fail) => {
      const timer = setTimeout(
        () => fail(new Error(`timed out waiting; saw ${JSON.stringify(inbox).slice(0, 400)}`)),
        ms,
      );
      const check = () => {
        const hit = inbox.find(test);
        if (!hit) return;
        clearTimeout(timer);
        waiters.splice(waiters.indexOf(check), 1);
        done(hit);
      };
      waiters.push(check);
      check();
    });
  const text = () =>
    inbox
      .filter((m) => m.type === 'screen' || m.type === 'data')
      .map((m) => m.data)
      .join('');
  const waitText = (needle) => waitFor(() => text().includes(needle));
  return { ws, inbox, opened, closed, waitFor, waitText, text, send: (message) => ws.send(JSON.stringify(message)) };
}

test('without the token, with a wrong one, or with a wrong Host the server refuses', async () => {
  const { server } = await launch();
  try {
    assert.equal((await get(server.port, '/')).status, 403);
    assert.equal((await get(server.port, '/?t=nope')).status, 403);
    assert.equal((await get(server.port, `/?t=${server.token}`, { host: 'evil.example' })).status, 403);
    const cookie = `jsdnd=${server.token}`;
    assert.equal((await get(server.port, '/', { cookie, host: 'evil.example' })).status, 403);
  } finally {
    server.close();
  }
});

test('the right token sets a cookie and moves to a clean address, and then the page is served', async () => {
  const { server } = await launch();
  try {
    const first = await get(server.port, `/?t=${server.token}`);
    assert.equal(first.status, 302);
    assert.equal(first.headers.location, '/');
    assert.match(first.headers['set-cookie'][0] ?? first.headers['set-cookie'], /jsdnd=.+HttpOnly.+SameSite=Strict/);
    const page = await get(server.port, '/', { cookie: `jsdnd=${server.token}` });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /text\/html/);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  } finally {
    server.close();
  }
});

test('files outside the page folders cannot be read', async () => {
  const { server } = await launch();
  try {
    const cookie = `jsdnd=${server.token}`;
    for (const path of [
      '/..%2f..%2fpackage.json',
      '/../../package.json',
      '/vendor/..%2f..%2fpackage.json',
      '/%2e%2e/package.json',
    ])
      assert.equal((await get(server.port, path, { cookie })).status, 404, path);
  } finally {
    server.close();
  }
});

test('the websocket refuses a wrong token, a wrong Origin, and a missing cookie', async () => {
  const { server } = await launch();
  try {
    await assert.rejects(connect(server, { token: 'nope' }).opened, { status: 403 });
    await assert.rejects(connect(server, { origin: 'http://evil.example' }).opened, { status: 403 });
    await assert.rejects(connect(server, { cookie: '' }).opened, { status: 403 });
  } finally {
    server.close();
  }
});

test('bytes go both ways, the program sees the web flag, and a resize reaches its terminal', async () => {
  const { server } = await launch();
  try {
    const page = connect(server);
    await page.opened;
    await page.waitText('READY');
    page.send({ type: 'data', data: 'hello\r' });
    await page.waitText('GOT:hello');
    page.send({ type: 'data', data: 'env\r' });
    await page.waitText('ENV 1');
    page.send({ type: 'resize', cols: 120, rows: 40 });
    page.send({ type: 'data', data: 'size\r' });
    await page.waitText('SIZE 120x40');
    page.ws.close();
  } finally {
    server.close();
  }
});

test('nonsense sizes and messages are ignored', async () => {
  const { server } = await launch();
  try {
    const page = connect(server);
    await page.opened;
    await page.waitText('READY');
    page.send({ type: 'resize', cols: -1, rows: 1e9 });
    page.send({ type: 'resize', cols: 'a', rows: {} });
    page.ws.send('not json');
    page.send({ type: 'data', data: 5 });
    page.send({ type: 'data', data: 'size\r' });
    await page.waitText('SIZE 100x30');
    page.ws.close();
  } finally {
    server.close();
  }
});

test('closing the page leaves the program running, and a new page gets the whole screen back', async () => {
  const { server } = await launch();
  try {
    const first = connect(server);
    await first.opened;
    await first.waitText('READY');
    first.send({ type: 'data', data: 'before\r' });
    await first.waitText('GOT:before');
    first.ws.close();
    await first.closed;
    const second = connect(server);
    await second.opened;
    const screen = await second.waitFor((m) => m.type === 'screen');
    assert.match(screen.data, /READY/);
    assert.match(screen.data, /GOT:before/);
    second.send({ type: 'data', data: 'after\r' });
    await second.waitText('GOT:after');
    second.ws.close();
  } finally {
    server.close();
  }
});

test('a newer page replaces the older one, which is told so', async () => {
  const { server } = await launch();
  try {
    const first = connect(server);
    await first.opened;
    await first.waitText('READY');
    const second = connect(server);
    await second.opened;
    assert.equal(await first.closed, 4000);
    await second.waitFor((m) => m.type === 'screen');
    second.ws.close();
  } finally {
    server.close();
  }
});

test('the history is longer than the screen: lines that scrolled away come back too', async () => {
  const { server } = await launch({ rows: 10 });
  try {
    const first = connect(server);
    await first.opened;
    await first.waitText('READY');
    for (let n = 1; n <= 40; n++) first.send({ type: 'data', data: `line${n}\r` });
    await first.waitText('GOT:line40');
    first.ws.close();
    await first.closed;
    const second = connect(server);
    await second.opened;
    const screen = await second.waitFor((m) => m.type === 'screen');
    assert.match(screen.data, /GOT:line1\b/);
    assert.match(screen.data, /GOT:line40/);
    second.ws.close();
  } finally {
    server.close();
  }
});

test('when the program ends the page is told the exit code and the server ends with it', async () => {
  const { server } = await launch();
  const page = connect(server);
  await page.opened;
  await page.waitText('READY');
  page.send({ type: 'data', data: 'quit\r' });
  const exit = await page.waitFor((m) => m.type === 'exit');
  assert.equal(exit.code, 3);
  assert.equal(await server.done, 3);
});

test('a change in the save is pushed to the page as a new snapshot', async () => {
  const { server, dbPath } = await launch();
  try {
    const page = connect(server);
    await page.opened;
    const first = await page.waitFor((m) => m.type === 'state');
    assert.equal(first.state.stage, 'no-save');
    const db = openGameDb(dbPath);
    const saveId = createSave(db, {});
    const nobody = await page.waitFor((m) => m.type === 'state' && m.state.stage === 'no-hero');
    assert.ok(nobody.state.strings['web.hero']);
    createHeroFromChoices(db, saveId, {
      name: 'Bilbo',
      race: 'hobbit',
      heroClass: 'rogue',
      scores: [8, 15, 14, 8, 8, 15],
    });
    setSetting(db, saveId, SETTING);
    fillWorld(db, saveId, goodWorld());
    const play = await page.waitFor((m) => m.type === 'state' && m.state.stage === 'play');
    assert.equal(play.state.hero.name, 'Bilbo');
    assert.equal(play.state.map.world.cells.length, 6);
    db.close();
    page.ws.close();
  } finally {
    server.close();
  }
});

test('the server listens on the loopback address only', async (t) => {
  const outside = Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry && entry.family === 'IPv4' && !entry.internal);
  if (!outside) return t.skip('this machine has no non-loopback IPv4 address to try');
  const { server } = await launch();
  try {
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=[\w-]{20,}$/);
    await assert.rejects(
      new Promise((done, fail) => {
        const socket = connect_(server.port, outside.address);
        socket.on('connect', () => {
          socket.destroy();
          done();
        });
        socket.on('error', fail);
      }),
      { code: 'ECONNREFUSED' },
    );
  } finally {
    server.close();
  }
});
