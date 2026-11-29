import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server/index.js';

let server;
let base;
let port;
const streams = [];

before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  for (const s of streams) s.close();
  server.shutdown();
  await new Promise((r) => server.close(r));
});

async function createMatch() {
  const res = await fetch(`${base}/api/match`, { method: 'POST' });
  assert.equal(res.status, 201);
  return (await res.json()).code;
}

// Minimal SSE reader on top of fetch.
async function open(code, token) {
  const ac = new AbortController();
  const q = token ? `?token=${encodeURIComponent(token)}` : '';
  const res = await fetch(`${base}/api/match/${code}/events${q}`, { signal: ac.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const msgs = [];
  let waiters = [];
  let ended = false;
  const wake = () => { const w = waiters; waiters = []; w.forEach((f) => f()); };
  (async () => {
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of block.split('\n')) if (line.startsWith('data: ')) msgs.push(JSON.parse(line.slice(6)));
          wake();
        }
      }
    } catch { /* aborted */ }
    ended = true;
    wake();
  })();
  const stream = {
    msgs,
    close: () => ac.abort(),
    async waitFor(pred, ms = 2000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const hit = msgs.find(pred);
        if (hit) return hit;
        if (ended) throw new Error(`stream ended; got ${JSON.stringify(msgs)}`);
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timeout; got ${JSON.stringify(msgs)}`);
        await new Promise((r) => { waiters.push(r); setTimeout(r, left); });
      }
    },
    async waitEnd(ms = 2000) {
      const deadline = Date.now() + ms;
      while (!ended && Date.now() < deadline) await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
      return ended;
    },
  };
  streams.push(stream);
  return stream;
}

const act = (code, body, raw) => fetch(`${base}/api/match/${code}/action`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: raw ?? JSON.stringify(body),
});

// fetch() normalises "..", so traversal attempts need a raw request.
const rawGet = (path) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
  req.end();
});

test('serves the page at / and at match links', async () => {
  for (const path of ['/', '/m/ABCDEF']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.match(await res.text(), /<script type="module" src="\/client\.js">/);
  }
});

test('serves shared and public assets with the right types', async () => {
  const units = await fetch(`${base}/shared/units.js`);
  assert.equal(units.status, 200);
  assert.match(units.headers.get('content-type'), /javascript/);
  assert.match(await units.text(), /export const UNITS/);
  const css = await fetch(`${base}/style.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  const js = await fetch(`${base}/client.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
});

test('path traversal and unknown paths are 404', async () => {
  for (const path of [
    '/../server/index.js', '/%2e%2e/package.json', '/shared/../server/match.js',
    '/shared/%2e%2e%2fpackage.json', '/..%2fpackage.json', '/server/index.js', '/package.json', '/nope', '/m/', '/m/a/b',
  ]) {
    const res = await rawGet(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.body.includes('createServer'), false, path);
  }
});

test('POST /api/match creates a 6-character code', async () => {
  const code = await createMatch();
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  assert.notEqual(await createMatch(), code);
  assert.equal((await fetch(`${base}/api/match`)).status, 404);
});

test('two players join and both receive the first state; a third is refused', async () => {
  const code = await createMatch();
  const a = await open(code);
  const ja = await a.waitFor((m) => m.type === 'joined');
  assert.equal(ja.player, 1);
  await a.waitFor((m) => m.type === 'waiting');
  const b = await open(code);
  assert.equal((await b.waitFor((m) => m.type === 'joined')).player, 2);
  for (const s of [a, b]) {
    const st = await s.waitFor((m) => m.type === 'state');
    assert.equal(st.round, 1);
    assert.equal(st.you.gold, 5);
  }
  const c = await open(code);
  assert.deepEqual(await c.waitFor((m) => m.type === 'error'), { type: 'error', message: 'Match is full', fatal: true });
  assert.equal(await c.waitEnd(), true);
  const d = await open(code, 'wrong-token');
  assert.equal((await d.waitFor((m) => m.type === 'error')).message, 'Match is full');
});

test('unknown match code is reported and the stream ends', async () => {
  const s = await open('ZZZZZZ');
  assert.deepEqual(await s.waitFor((m) => m.type === 'error'), { type: 'error', message: 'Match not found', fatal: true });
  assert.equal(await s.waitEnd(), true);
});

test('actions are applied for the token holder and rejected otherwise', async () => {
  const code = await createMatch();
  const a = await open(code);
  const { token } = await a.waitFor((m) => m.type === 'joined');
  const b = await open(code);
  const tb = (await b.waitFor((m) => m.type === 'joined')).token;
  await a.waitFor((m) => m.type === 'state');

  const ok = await act(code, { token, action: { type: 'buy', unit: 'knight', x: 3, y: 3 } });
  assert.equal(ok.status, 204);
  const st = await a.waitFor((m) => m.type === 'state' && m.you.board.length === 1);
  assert.deepEqual(st.you.board, [{ type: 'knight', x: 3, y: 3 }]);

  assert.equal((await act(code, { token: 'nope', action: { type: 'ready' } })).status, 403);
  assert.equal((await act(code, { action: { type: 'ready' } })).status, 403);
  assert.equal((await act('ZZZZZZ', { token, action: { type: 'ready' } })).status, 404);
  assert.equal((await act(code, null, 'not json')).status, 400);
  assert.equal((await act(code, null, '"just a string"')).status, 400);
  assert.equal((await act(code, null, 'null')).status, 400);
  assert.equal((await act(code, null, JSON.stringify({ token, action: 'x'.repeat(5000) }))).status, 413);

  // A rule violation is a 204 plus an error on the stream, and the server keeps working.
  assert.equal((await act(code, { token, action: { type: 'buy', unit: 'constructor', x: 0, y: 3 } })).status, 204);
  assert.equal((await a.waitFor((m) => m.type === 'error')).message, 'Unknown unit');
  assert.equal((await act(code, { token, action: null })).status, 204);

  // Both ready -> both get the same fight.
  await act(code, { token, action: { type: 'ready' } });
  await act(code, { token: tb, action: { type: 'ready' } });
  const fa = await a.waitFor((m) => m.type === 'fight');
  const fb = await b.waitFor((m) => m.type === 'fight');
  assert.deepEqual(fa, fb);
  assert.equal(fa.winner, 1);
  assert.equal(JSON.stringify(b.msgs.filter((m) => m.type === 'state')).includes('knight'), false);
});

test('closing the stream tells the opponent; reconnecting with the token resumes', async () => {
  const code = await createMatch();
  const a = await open(code);
  const { token } = await a.waitFor((m) => m.type === 'joined');
  const b = await open(code);
  await b.waitFor((m) => m.type === 'state');
  a.close();
  assert.deepEqual(await b.waitFor((m) => m.type === 'opponentDisconnected'), { type: 'opponentDisconnected', graceMs: 60000 });
  const a2 = await open(code, token);
  assert.equal((await a2.waitFor((m) => m.type === 'joined')).player, 1);
  await a2.waitFor((m) => m.type === 'state');
  await b.waitFor((m) => m.type === 'state' && m.opponent.connected === true && b.msgs.indexOf(m) > b.msgs.findIndex((x) => x.type === 'opponentDisconnected'));
});

test('a second tab with the same token takes over without a disconnect', async () => {
  const code = await createMatch();
  const a = await open(code);
  const { token } = await a.waitFor((m) => m.type === 'joined');
  const b = await open(code);
  await b.waitFor((m) => m.type === 'state');
  const a2 = await open(code, token);
  await a2.waitFor((m) => m.type === 'state');
  assert.equal(await a.waitEnd(), true);
  await act(code, { token, action: { type: 'buy', unit: 'archer', x: 0, y: 5 } });
  await a2.waitFor((m) => m.type === 'state' && m.you.board.length === 1);
  assert.equal(b.msgs.some((m) => m.type === 'opponentDisconnected'), false);
});
