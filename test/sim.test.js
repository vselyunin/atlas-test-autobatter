import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, MAX_TICKS } from '../shared/sim.js';
import { UNITS, isUnitType, ownsCell } from '../shared/units.js';

const u = (type, x, y) => ({ type, x, y });

test('unit table has the spec costs', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(UNITS).map(([k, v]) => [k, v.cost])),
    { knight: 3, archer: 2, assassin: 3, mage: 4, healer: 3 },
  );
});

test('isUnitType rejects inherited keys', () => {
  assert.equal(isUnitType('knight'), true);
  assert.equal(isUnitType('constructor'), false);
  assert.equal(isUnitType('__proto__'), false);
  assert.equal(isUnitType(undefined), false);
});

test('ownsCell: halves and bad coordinates', () => {
  assert.equal(ownsCell(1, 0, 3), true);
  assert.equal(ownsCell(1, 6, 5), true);
  assert.equal(ownsCell(1, 0, 2), false);
  assert.equal(ownsCell(2, 0, 2), true);
  assert.equal(ownsCell(2, 0, 3), false);
  for (const bad of [1.5, '2', -1, 99, null, NaN]) {
    assert.equal(ownsCell(1, bad, 4), false);
    assert.equal(ownsCell(1, 2, bad), false);
  }
});

test('deterministic', () => {
  const boards = {
    1: [u('knight', 2, 3), u('archer', 1, 5), u('mage', 4, 4), u('healer', 3, 5), u('assassin', 6, 5)],
    2: [u('knight', 3, 2), u('archer', 5, 0), u('mage', 2, 1), u('healer', 3, 0), u('assassin', 0, 0)],
  };
  assert.deepEqual(simulate(boards, 3), simulate(boards, 3));
});

test('both empty is a draw', () => {
  const r = simulate({ 1: [], 2: [] }, 1);
  assert.equal(r.winner, null);
  assert.equal(r.ticks, 0);
});

test('one side empty loses immediately', () => {
  const r = simulate({ 1: [], 2: [u('archer', 0, 0)] }, 1);
  assert.equal(r.winner, 2);
  assert.equal(r.ticks, 0);
  assert.deepEqual(r.survivors, { 1: 0, 2: 1 });
});

test('knight beats adjacent archer', () => {
  const r = simulate({ 1: [u('knight', 3, 3)], 2: [u('archer', 3, 2)] }, 1);
  assert.equal(r.winner, 1);
  assert.deepEqual(r.survivors, { 1: 1, 2: 0 });
  assert.equal(r.events.at(-1).type, 'death');
});

test('id order alternates by round', () => {
  const boards = { 1: [u('knight', 3, 3)], 2: [u('knight', 3, 2)] };
  assert.equal(simulate(boards, 1).units[0].player, 1);
  assert.equal(simulate(boards, 2).units[0].player, 2);
});

test('starting units carry id, hp and maxHp', () => {
  const r = simulate({ 1: [u('knight', 3, 3)], 2: [u('archer', 3, 0)] }, 1);
  assert.deepEqual(r.units, [
    { id: 1, player: 1, type: 'knight', x: 3, y: 3, hp: 120, maxHp: 120 },
    { id: 2, player: 2, type: 'archer', x: 3, y: 0, hp: 50, maxHp: 50 },
  ]);
});

test('assassin jumps next to the furthest enemy', () => {
  const r = simulate({ 1: [u('assassin', 0, 5)], 2: [u('archer', 0, 2), u('archer', 6, 0)] }, 1);
  assert.deepEqual(r.events[0], { tick: 0, type: 'jump', id: 1, x: 6, y: 1 });
});

test('assassin stays when no neighbour of the furthest enemy is free', () => {
  const r = simulate({
    1: [u('assassin', 0, 5)],
    2: [u('knight', 5, 0), u('knight', 6, 0), u('knight', 5, 1), u('knight', 6, 1)],
  }, 1);
  assert.equal(r.events.some((e) => e.type === 'jump'), false);
});

test('mage splashes enemies adjacent to its target', () => {
  const r = simulate({ 1: [u('mage', 3, 3)], 2: [u('knight', 3, 2), u('knight', 4, 2)] }, 1);
  const first = r.events.find((e) => e.type === 'attack' && e.id === 1);
  assert.equal(first.target, 2);
  assert.deepEqual(first.hits, [{ id: 2, hp: 104 }, { id: 3, hp: 104 }]);
});

test('healer heals the most-damaged other ally and never attacks', () => {
  const r = simulate({ 1: [u('knight', 3, 3), u('healer', 3, 5)], 2: [u('knight', 3, 2)] }, 1);
  const heal = r.events.find((e) => e.type === 'heal');
  assert.deepEqual(heal, { tick: 20, type: 'heal', id: 2, target: 1, hp: 120 });
  assert.equal(r.events.some((e) => e.type === 'attack' && e.id === 2), false);
});

test('healer-only armies time out as a draw', () => {
  const r = simulate({ 1: [u('healer', 3, 5)], 2: [u('healer', 3, 0)] }, 1);
  assert.equal(r.winner, null);
  assert.equal(r.ticks, MAX_TICKS);
});

test('timeout goes to the side with more total hp', () => {
  const r = simulate({ 1: [u('healer', 3, 5), u('healer', 4, 5)], 2: [u('healer', 3, 0)] }, 1);
  assert.equal(r.winner, 1);
  assert.equal(r.ticks, MAX_TICKS);
  assert.deepEqual(r.survivors, { 1: 2, 2: 1 });
});

test('units walk toward out-of-range enemies and the fight resolves', () => {
  const r = simulate({ 1: [u('knight', 0, 5)], 2: [u('knight', 6, 0)] }, 1);
  assert.ok(r.events.some((e) => e.type === 'move'));
  assert.notEqual(r.winner, null);
  assert.ok(r.ticks < MAX_TICKS);
});

test('units never share a cell and stay on the board', () => {
  const boards = {
    1: [u('knight', 2, 3), u('knight', 3, 3), u('archer', 1, 5), u('mage', 4, 4), u('healer', 3, 5), u('assassin', 6, 5)],
    2: [u('knight', 3, 2), u('knight', 4, 2), u('archer', 5, 0), u('mage', 2, 1), u('healer', 3, 0), u('assassin', 0, 0)],
  };
  for (const round of [1, 2]) {
    const r = simulate(boards, round);
    const pos = new Map(r.units.map((x) => [x.id, { x: x.x, y: x.y }]));
    for (const e of r.events) {
      if (e.type === 'death') pos.delete(e.id);
      if (e.type === 'move' || e.type === 'jump') {
        assert.ok(e.x >= 0 && e.x < 7 && e.y >= 0 && e.y < 6, 'on board');
        pos.set(e.id, { x: e.x, y: e.y });
        const cells = [...pos.values()].map((p) => `${p.x},${p.y}`);
        assert.equal(new Set(cells).size, cells.length, `shared cell at tick ${e.tick}`);
      }
    }
    assert.equal(pos.size, r.survivors[1] + r.survivors[2]);
  }
});
