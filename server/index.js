// HTTP server: static files, match creation, an SSE event stream per player, and POSTed actions.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Match, GRACE_MS } from './match.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_BODY = 4096;
const MAX_MATCHES = 1000;
const KEEPALIVE_MS = 20000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// Static files come from an allow-list built at startup, so a request path is
// only ever a map key and never touches the filesystem.
function buildStaticMap() {
  const files = new Map();
  for (const [dir, prefix] of [['public', '/'], ['shared', '/shared/']]) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const type = TYPES[path.extname(name)];
      if (type) files.set(prefix + name, { file: path.join(ROOT, dir, name), type });
    }
  }
  return files;
}

function newCode(taken) {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
    if (!taken.has(code)) return code;
  }
}

export function createServer() {
  const staticFiles = buildStaticMap();
  const matches = new Map(); // code -> { match, streams: Map<player, res>, idleTimer }

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const empty = (res, status) => { res.writeHead(status); res.end(); };

  const sendFile = (res, entry) => {
    fs.readFile(entry.file, (err, data) => {
      if (err) return empty(res, 404);
      res.writeHead(200, { 'content-type': entry.type, 'cache-control': 'no-cache' });
      res.end(data);
    });
  };

  const removeMatch = (code) => {
    const entry = matches.get(code);
    if (!entry) return;
    matches.delete(code);
    clearTimeout(entry.idleTimer);
    for (const res of entry.streams.values()) res.end();
    entry.streams.clear();
  };

  const createMatch = (res) => {
    if (matches.size >= MAX_MATCHES) return json(res, 503, { error: 'Server is full, try again later' });
    const code = newCode(matches);
    const entry = { match: null, streams: new Map(), idleTimer: null };
    entry.match = new Match(code, { onEnd: () => removeMatch(code) });
    // Nobody ever opened the link: forget the match.
    entry.idleTimer = setTimeout(() => {
      if (entry.match.players.size === 0) removeMatch(code);
    }, GRACE_MS);
    entry.idleTimer.unref();
    matches.set(code, entry);
    json(res, 201, { code });
  };

  const openStream = (req, res, code, token) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    });
    const write = (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
    const fatal = (message) => { write({ type: 'error', message, fatal: true }); res.end(); };

    const entry = matches.get(code);
    if (!entry) return fatal('Match not found');
    const player = entry.match.playerForToken(token);
    const previous = player === null ? null : entry.streams.get(player);
    // Register this stream before joining so the old one's close is not treated as a disconnect.
    if (previous) entry.streams.set(player, res);
    const joined = entry.match.join(token ?? undefined, write);
    if (joined.error) return fatal('Match is full');
    entry.streams.set(joined.player, res);
    if (previous) previous.end();

    const keepalive = setInterval(() => res.write(': ping\n\n'), KEEPALIVE_MS);
    keepalive.unref();
    res.on('close', () => {
      clearInterval(keepalive);
      if (entry.streams.get(joined.player) !== res) return;
      entry.streams.delete(joined.player);
      entry.match.disconnect(joined.player);
    });
  };

  const postAction = (req, res, code) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
      else if (size > MAX_BODY * 64) req.destroy();
    });
    req.on('error', () => {});
    req.on('end', () => {
      if (size > MAX_BODY) return empty(res, 413);
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return empty(res, 400);
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return empty(res, 400);
      const entry = matches.get(code);
      if (!entry) return empty(res, 404);
      const player = entry.match.playerForToken(body.token);
      if (player === null) return empty(res, 403);
      entry.match.handle(player, body.action);
      empty(res, 204);
    });
  };

  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    const q = url.indexOf('?');
    const pathname = q < 0 ? url : url.slice(0, q);
    const { method } = req;
    let m;

    if (method === 'POST' && pathname === '/api/match') return createMatch(res);
    if (method === 'GET' && (m = /^\/api\/match\/([A-Za-z0-9]{6})\/events$/.exec(pathname))) {
      const token = new URLSearchParams(q < 0 ? '' : url.slice(q + 1)).get('token');
      return openStream(req, res, m[1].toUpperCase(), token);
    }
    if (method === 'POST' && (m = /^\/api\/match\/([A-Za-z0-9]{6})\/action$/.exec(pathname))) {
      return postAction(req, res, m[1].toUpperCase());
    }
    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/' || /^\/m\/[A-Za-z0-9]{1,12}$/.test(pathname)) return sendFile(res, staticFiles.get('/index.html'));
      const entry = staticFiles.get(pathname);
      if (entry) return sendFile(res, entry);
    }
    req.resume();
    empty(res, 404);
  });

  // Stop every match and stream (used by tests and on process exit).
  server.shutdown = () => {
    for (const [code, entry] of [...matches]) {
      entry.match.destroy();
      removeMatch(code);
    }
    server.closeAllConnections();
  };
  server.matchCount = () => matches.size;
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const server = createServer();
  server.listen(port, () => console.log(`Autobattler running at http://localhost:${port}`));
}
