import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, START_HEALTH, PREPARE_MS, GRACE_MS, RESULT_PAUSE_MS, goldForRound } from '../server/match.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ctx = { ended: 0, a: [], b: [] };
  ctx.m = new Match('ABCDEF', { onEnd: () => ctx.ended++ });
  ctx.sendA = (x) => ctx.a.push(structuredClone(x));
  ctx.sendB = (x) => ctx.b.push(structuredClone(x));
  ctx.j1 = ctx.m.join(undefined, ctx.sendA);
  ctx.j2 = ctx.m.join(undefined, ctx.sendB);
  ctx.tick = (ms) => t.mock.timers.tick(ms);
  return ctx;
}
const last = (list, type) => list.filter((x) => x.type === type).at(-1);
const count = (list, type) => list.filter((x) => x.type === type).length;
const buy = (unit, x, y) => ({ type: 'buy', unit, x, y });
const bothReady = (c) => { c.m.handle(1, { type: 'ready' }); c.m.handle(2, { type: 'ready' }); };

test('constants match the spec', () => {
  assert.deepEqual([START_HEALTH, PREPARE_MS, GRACE_MS, RESULT_PAUSE_MS], [20, 30000, 60000, 3000]);
  assert.deepEqual([1, 2, 5, 6, 7, 20].map(goldForRound), [5, 6, 9, 10, 10, 10]);
});

test('first player waits, second starts round 1', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const a = [];
  const b = [];
  const m = new Match('ABCDEF', { onEnd() {} });
  const j1 = m.join(undefined, (x) => a.push(x));
  assert.equal(j1.player, 1);
  assert.equal(typeof j1.token, 'string');
  assert.deepEqual(a.map((x) => x.type), ['joined', 'waiting']);
  assert.deepEqual(a[0], { type: 'joined', player: 1, token: j1.token });
  const j2 = m.join(undefined, (x) => b.push(x));
  assert.equal(j2.player, 2);
  assert.notEqual(j2.token, j1.token);
  for (const list of [a, b]) {
    const s = last(list, 'state');
    assert.equal(s.phase, 'prepare');
    assert.equal(s.round, 1);
    assert.equal(s.timeLeftMs, 30000);
    assert.deepEqual(s.you, { health: 20, gold: 5, board: [], ready: false });
    assert.deepEqual(s.opponent, { health: 20, ready: false, lastBoard: [], connected: true });
  }
});

test('third join and wrong-token join are refused', (t) => {
  const c = setup(t);
  assert.deepEqual(c.m.join(undefined, () => {}), { error: 'full' });
  assert.deepEqual(c.m.join('not-a-real-token', () => {}), { error: 'full' });
  assert.equal(c.m.playerForToken(c.j2.token), 2);
  assert.equal(c.m.playerForToken('nope'), null);
  assert.equal(c.m.playerForToken(undefined), null);
});

test('buy places a unit and spends gold', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 2, 3));
  const s = last(c.a, 'state');
  assert.equal(s.you.gold, 2);
  assert.deepEqual(s.you.board, [{ type: 'knight', x: 2, y: 3 }]);
});

test('invalid buys are rejected without changing state', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 2, 3));
  const bad = [
    buy('mage', 0, 3), // not enough gold (2 left)
    buy('archer', 2, 3), // occupied
    buy('archer', 2, 2), // opponent half
    buy('constructor', 0, 3),
    buy('__proto__', 0, 3),
    buy('archer', 1.5, 3),
    buy('archer', '2', 3),
    buy('archer', -1, 3),
    buy('archer', 99, 3),
    buy('archer', 0, null),
  ];
  for (const msg of bad) {
    const errors = count(c.a, 'error');
    c.m.handle(1, msg);
    assert.equal(count(c.a, 'error'), errors + 1, JSON.stringify(msg));
  }
  c.m.handle(1, { type: 'sell', x: 6, y: 5 }); // nothing there
  assert.equal(last(c.a, 'error').type, 'error');
  assert.equal(typeof last(c.a, 'error').message, 'string');
  c.m.handle(1, buy('archer', 6, 5));
  const s = last(c.a, 'state');
  assert.equal(s.you.gold, 0);
  assert.equal(s.you.board.length, 2);
});

test('malformed messages get an error and do not throw', (t) => {
  const c = setup(t);
  for (const msg of [null, undefined, 'x', 42, [], {}, { type: 'buy' }, { type: 'dance' }, { type: 7 }, { type: 'move' }, { type: 'sell' }]) {
    const errors = count(c.a, 'error');
    assert.doesNotThrow(() => c.m.handle(1, msg));
    assert.equal(count(c.a, 'error'), errors + 1, JSON.stringify(msg));
  }
  assert.deepEqual(last(c.a, 'state').you, { health: 20, gold: 5, board: [], ready: false });
  assert.doesNotThrow(() => c.m.handle(3, { type: 'ready' }));
  assert.doesNotThrow(() => c.m.handle('__proto__', { type: 'ready' }));
});

test('move and sell', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 2, 3));
  c.m.handle(1, buy('archer', 0, 5));
  c.m.handle(1, { type: 'move', fromX: 2, fromY: 3, x: 4, y: 4 });
  assert.deepEqual(last(c.a, 'state').you.board.find((u) => u.type === 'knight'), { type: 'knight', x: 4, y: 4 });
  for (const msg of [
    { type: 'move', fromX: 4, fromY: 4, x: 0, y: 5 }, // occupied
    { type: 'move', fromX: 4, fromY: 4, x: 4, y: 2 }, // opponent half
    { type: 'move', fromX: 1, fromY: 3, x: 1, y: 4 }, // no unit there
  ]) {
    const errors = count(c.a, 'error');
    c.m.handle(1, msg);
    assert.equal(count(c.a, 'error'), errors + 1, JSON.stringify(msg));
  }
  c.m.handle(1, { type: 'sell', x: 4, y: 4 });
  const s = last(c.a, 'state');
  assert.equal(s.you.gold, 3);
  assert.deepEqual(s.you.board, [{ type: 'archer', x: 0, y: 5 }]);
});

test('ready locks actions, tells the opponent, and both ready starts the fight', (t) => {
  const c = setup(t);
  c.m.handle(1, { type: 'ready' });
  assert.equal(last(c.a, 'state').you.ready, true);
  assert.equal(last(c.b, 'state').opponent.ready, true);
  c.m.handle(1, buy('knight', 2, 3));
  assert.equal(last(c.a, 'error').type, 'error');
  assert.deepEqual(last(c.a, 'state').you.board, []);
  assert.equal(count(c.a, 'fight'), 0);
  c.m.handle(2, { type: 'ready' });
  assert.equal(count(c.a, 'fight'), 1);
  assert.equal(count(c.b, 'fight'), 1);
  assert.deepEqual(last(c.a, 'fight'), last(c.b, 'fight'));
  c.m.handle(2, buy('knight', 2, 0));
  assert.equal(last(c.b, 'error').type, 'error');
});

test('prepare timer starts the fight after 30 s', (t) => {
  const c = setup(t);
  c.tick(PREPARE_MS - 1);
  assert.equal(count(c.a, 'fight'), 0);
  c.tick(1);
  assert.equal(count(c.a, 'fight'), 1);
});

test('opponent never receives the current prepare board', (t) => {
  const c = setup(t);
  c.m.handle(2, buy('mage', 6, 0));
  c.m.handle(2, { type: 'move', fromX: 6, fromY: 0, x: 5, y: 1 });
  c.m.handle(1, { type: 'ready' });
  assert.equal(JSON.stringify(c.a).includes('mage'), false);
  c.m.handle(2, { type: 'ready' });
  c.tick(RESULT_PAUSE_MS + last(c.a, 'fight').durationMs);
  const from = c.a.length;
  c.m.handle(2, buy('archer', 0, 0));
  c.m.handle(1, { type: 'ready' });
  const round2 = JSON.stringify(c.a.slice(from - 1));
  assert.equal(round2.includes('archer'), false);
  assert.deepEqual(last(c.a, 'state').opponent.lastBoard, [{ type: 'mage', x: 5, y: 1 }]);
});

test('loser takes 2 + survivors; armies and gold carry to the next round', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('archer', 2, 3));
  c.m.handle(1, buy('archer', 3, 3));
  bothReady(c);
  const f = last(c.b, 'fight');
  assert.equal(f.round, 1);
  assert.equal(f.winner, 1);
  assert.equal(f.damage, 4);
  assert.deepEqual(f.health, { 1: 20, 2: 16 });
  assert.equal(f.durationMs, 0);
  assert.equal(f.units.length, 2);
  assert.ok(Array.isArray(f.events));
  c.tick(RESULT_PAUSE_MS - 1);
  assert.equal(last(c.a, 'state').round, 1);
  c.tick(1);
  const s = last(c.a, 'state');
  assert.equal(s.phase, 'prepare');
  assert.equal(s.round, 2);
  assert.equal(s.timeLeftMs, 30000);
  assert.deepEqual(s.you, { health: 20, gold: 1 + 6, board: [{ type: 'archer', x: 2, y: 3 }, { type: 'archer', x: 3, y: 3 }], ready: false });
  assert.equal(s.opponent.health, 16);
  const sb = last(c.b, 'state');
  assert.equal(sb.you.gold, 5 + 6);
  assert.deepEqual(sb.opponent.lastBoard, s.you.board);
});

test('a draw costs nobody health', (t) => {
  const c = setup(t);
  bothReady(c);
  const f = last(c.a, 'fight');
  assert.equal(f.winner, null);
  assert.equal(f.damage, 0);
  assert.deepEqual(f.health, { 1: 20, 2: 20 });
});

test('fight duration follows the simulation length', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 3, 3));
  c.m.handle(2, buy('archer', 3, 2));
  bothReady(c);
  const f = last(c.a, 'fight');
  assert.ok(f.durationMs > 0);
  assert.equal(f.durationMs, f.events.at(-1).tick * 100);
  c.tick(f.durationMs + RESULT_PAUSE_MS - 1);
  assert.equal(last(c.a, 'state').round, 1);
  c.tick(1);
  assert.equal(last(c.a, 'state').round, 2);
});

test('match ends when health reaches zero', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 3, 3));
  for (let i = 0; i < 10 && count(c.a, 'gameOver') === 0; i++) {
    bothReady(c);
    c.tick(RESULT_PAUSE_MS);
  }
  assert.deepEqual(last(c.a, 'gameOver'), { type: 'gameOver', winner: 1, reason: 'health' });
  assert.deepEqual(last(c.b, 'gameOver'), { type: 'gameOver', winner: 1, reason: 'health' });
  assert.ok(last(c.a, 'fight').health[2] <= 0);
  assert.equal(count(c.a, 'gameOver'), 1);
  assert.equal(c.ended, 1);
  c.tick(10 * 60 * 1000);
  assert.equal(c.ended, 1);
  assert.equal(count(c.a, 'gameOver'), 1);
});

test('disconnect then reconnect within the grace period continues the match', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 3, 3));
  c.m.disconnect(1);
  assert.deepEqual(last(c.b, 'opponentDisconnected'), { type: 'opponentDisconnected', graceMs: 60000 });
  c.tick(10000);
  const a2 = [];
  const again = c.m.join(c.j1.token, (x) => a2.push(structuredClone(x)));
  assert.deepEqual(again, { player: 1, token: c.j1.token });
  assert.equal(a2[0].type, 'joined');
  const s = last(a2, 'state');
  assert.equal(s.timeLeftMs, 20000);
  assert.deepEqual(s.you.board, [{ type: 'knight', x: 3, y: 3 }]);
  assert.equal(last(c.b, 'state').opponent.connected, true);
  c.tick(GRACE_MS * 2);
  assert.equal(count(c.b, 'gameOver'), 0);
  assert.equal(c.ended, 0);
});

test('no reconnect within 60 s forfeits the match', (t) => {
  const c = setup(t);
  c.m.disconnect(2);
  c.tick(GRACE_MS - 1);
  assert.equal(count(c.a, 'gameOver'), 0);
  c.tick(1);
  assert.deepEqual(last(c.a, 'gameOver'), { type: 'gameOver', winner: 1, reason: 'forfeit' });
  assert.equal(c.ended, 1);
  c.tick(GRACE_MS * 3);
  assert.equal(count(c.a, 'fight'), 1); // the 30 s prepare timer fired once before the forfeit
  assert.equal(count(c.a, 'gameOver'), 1);
});

test('player 1 leaving before anyone joins deletes the match after the grace period', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let ended = 0;
  const m = new Match('ABCDEF', { onEnd: () => ended++ });
  m.join(undefined, () => {});
  m.disconnect(1);
  t.mock.timers.tick(GRACE_MS);
  assert.equal(ended, 1);
});

test('both players gone deletes the match without a winner', (t) => {
  const c = setup(t);
  c.m.disconnect(1);
  c.m.disconnect(2);
  const before = c.a.length + c.b.length;
  c.tick(GRACE_MS);
  assert.equal(c.ended, 1);
  assert.equal(c.a.length + c.b.length, before);
});

test('reconnect during a fight replays the fight message', (t) => {
  const c = setup(t);
  c.m.handle(1, buy('knight', 3, 3));
  c.m.handle(2, buy('archer', 3, 2));
  bothReady(c);
  c.m.disconnect(1);
  const a2 = [];
  c.m.join(c.j1.token, (x) => a2.push(structuredClone(x)));
  assert.deepEqual(a2.map((x) => x.type), ['joined', 'state', 'fight']);
  assert.equal(a2[1].phase, 'fight');
  assert.deepEqual(a2[2], last(c.b, 'fight'));
});

test('a throwing send does not break the match', (t) => {
  const c = setup(t);
  c.m.join(c.j1.token, () => { throw new Error('socket gone'); });
  assert.doesNotThrow(() => bothReady(c));
  assert.equal(count(c.b, 'fight'), 1);
});

test('destroy cancels every timer silently', (t) => {
  const c = setup(t);
  c.m.disconnect(2);
  const before = c.a.length;
  c.m.destroy();
  c.tick(10 * 60 * 1000);
  assert.equal(c.a.length, before);
  assert.equal(c.ended, 0);
});
