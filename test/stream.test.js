import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openEventStream } from '../server/stream.js';

// Behaves like http.ServerResponse where it matters: writing after end throws.
function fakeRes() {
  return {
    out: [], head: null, listeners: {}, writableEnded: false, destroyed: false,
    writeHead(status, headers) { this.head = { status, headers }; },
    write(s) { if (this.writableEnded) throw new Error('ERR_STREAM_WRITE_AFTER_END'); this.out.push(s); },
    end() { this.writableEnded = true; },
    on(type, fn) { this.listeners[type] = fn; },
  };
}

test('sends JSON messages as SSE data frames', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const res = fakeRes();
  const stream = openEventStream(res, 20000);
  assert.equal(res.head.status, 200);
  assert.equal(res.head.headers['content-type'], 'text/event-stream');
  stream.send({ type: 'waiting' });
  assert.deepEqual(res.out, ['data: {"type":"waiting"}\n\n']);
  t.mock.timers.tick(20000);
  assert.equal(res.out.at(-1), ': ping\n\n');
});

test('send and keepalive after end are no-ops instead of throwing', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const res = fakeRes();
  const stream = openEventStream(res, 20000);
  stream.end();
  stream.end();
  assert.doesNotThrow(() => stream.send({ type: 'waiting' }));
  assert.doesNotThrow(() => t.mock.timers.tick(60000));
  assert.deepEqual(res.out, []);
});

test('a destroyed response is never written to and socket errors are swallowed', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const res = fakeRes();
  const stream = openEventStream(res, 20000);
  assert.equal(typeof res.listeners.error, 'function');
  assert.doesNotThrow(() => res.listeners.error(new Error('EPIPE')));
  res.destroyed = true;
  stream.send({ type: 'waiting' });
  t.mock.timers.tick(20000);
  assert.deepEqual(res.out, []);
});
