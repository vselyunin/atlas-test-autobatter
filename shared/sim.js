// Pure, deterministic fight simulation. No I/O, timers or randomness.
import { UNITS, COLS, ROWS } from './units.js';

export const ACT_EVERY = 10;
export const MOVE_EVERY = 5;
export const MAX_TICKS = 600;
export const TICK_MS = 100;

const NEIGHBOURS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

const dist = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const onBoard = (x, y) => x >= 0 && x < COLS && y >= 0 && y < ROWS;

function buildUnits(boards, round) {
  const order = round % 2 === 1 ? [1, 2] : [2, 1];
  const units = [];
  for (const player of order) {
    const sorted = [...(boards[player] ?? [])].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const { type, x, y } of sorted) {
      const hp = UNITS[type].hp;
      units.push({ id: units.length + 1, player, type, x, y, hp, maxHp: hp });
    }
  }
  return units;
}

export function simulate(boards, round) {
  const start = buildUnits(boards, round);
  const units = start.map((u) => ({ ...u }));
  const events = [];
  const alive = () => units.filter((u) => u.hp > 0);
  const count = (player) => units.filter((u) => u.hp > 0 && u.player === player).length;
  const occupied = (x, y) => units.some((u) => u.hp > 0 && u.x === x && u.y === y);

  // Lowest id wins ties because `units` is in id order and we only replace on strict improvement.
  const pick = (list, score) => {
    let best = null;
    let bestScore = Infinity;
    for (const item of list) {
      const s = score(item);
      if (s < bestScore) { best = item; bestScore = s; }
    }
    return best;
  };

  const hurt = (target, amount) => {
    target.hp = Math.max(0, target.hp - amount);
    return { id: target.id, hp: target.hp };
  };

  const stepToward = (tick, unit, goal) => {
    let best = null;
    let bestD = dist(unit, goal);
    let bestM = Infinity;
    for (const [dx, dy] of NEIGHBOURS) {
      const cell = { x: unit.x + dx, y: unit.y + dy };
      if (!onBoard(cell.x, cell.y) || occupied(cell.x, cell.y)) continue;
      const d = dist(cell, goal);
      const m = manhattan(cell, goal);
      if (d < bestD || (best && d === bestD && m < bestM)) { best = cell; bestD = d; bestM = m; }
    }
    if (!best) return;
    unit.x = best.x;
    unit.y = best.y;
    events.push({ tick, type: 'move', id: unit.id, x: unit.x, y: unit.y });
  };

  const finish = (ticks) => {
    const c1 = count(1);
    const c2 = count(2);
    let winner = null;
    if (c1 > 0 && c2 === 0) winner = 1;
    else if (c2 > 0 && c1 === 0) winner = 2;
    else if (c1 > 0 && c2 > 0) {
      const total = (p) => units.reduce((s, u) => s + (u.player === p ? u.hp : 0), 0);
      const h1 = total(1);
      const h2 = total(2);
      winner = h1 > h2 ? 1 : h2 > h1 ? 2 : null;
    }
    return { units: start, events, winner, survivors: { 1: c1, 2: c2 }, ticks };
  };

  if (count(1) === 0 || count(2) === 0) return finish(0);

  // Assassins jump at tick 0, in id order.
  for (const unit of units) {
    if (UNITS[unit.type].special !== 'jump') continue;
    const enemies = alive().filter((e) => e.player !== unit.player);
    const far = pick(enemies, (e) => -dist(unit, e));
    for (const [dx, dy] of NEIGHBOURS) {
      const x = far.x + dx;
      const y = far.y + dy;
      if (!onBoard(x, y) || occupied(x, y)) continue;
      unit.x = x;
      unit.y = y;
      events.push({ tick: 0, type: 'jump', id: unit.id, x, y });
      break;
    }
  }

  for (let tick = 1; tick <= MAX_TICKS; tick++) {
    const canAct = tick % ACT_EVERY === 0;
    const canMove = tick % MOVE_EVERY === 0;
    if (!canAct && !canMove) continue;

    for (const unit of units) {
      if (unit.hp <= 0) continue;
      const def = UNITS[unit.type];

      if (def.special === 'heal') {
        const wounded = alive().filter((a) => a.player === unit.player && a.id !== unit.id && a.hp < a.maxHp);
        const inRange = pick(wounded.filter((a) => dist(unit, a) <= def.range), (a) => a.hp - a.maxHp);
        if (inRange) {
          if (canAct) {
            inRange.hp = Math.min(inRange.maxHp, inRange.hp + def.damage);
            events.push({ tick, type: 'heal', id: unit.id, target: inRange.id, hp: inRange.hp });
          }
        } else if (canMove) {
          const goal = pick(wounded, (a) => a.hp - a.maxHp);
          if (goal) stepToward(tick, unit, goal);
        }
        continue;
      }

      const enemies = alive().filter((e) => e.player !== unit.player);
      const target = pick(enemies, (e) => dist(unit, e));
      if (!target) break;
      if (dist(unit, target) <= def.range) {
        if (!canAct) continue;
        const victims = [target];
        if (def.special === 'splash') {
          victims.push(...enemies.filter((e) => e.id !== target.id && dist(e, target) <= 1));
        }
        const hits = victims.map((v) => hurt(v, def.damage));
        events.push({ tick, type: 'attack', id: unit.id, target: target.id, hits });
        for (const v of victims) if (v.hp <= 0) events.push({ tick, type: 'death', id: v.id });
      } else if (canMove) {
        stepToward(tick, unit, target);
      }
    }

    if (count(1) === 0 || count(2) === 0) return finish(tick);
  }
  return finish(MAX_TICKS);
}
