// Match state machine. No sockets here: clients are plain `send(message)` callbacks.
import { randomUUID } from 'node:crypto';
import { UNITS, isUnitType, ownsCell } from '../shared/units.js';
import { simulate, TICK_MS } from '../shared/sim.js';

export const START_HEALTH = 20;
export const PREPARE_MS = 30000;
export const GRACE_MS = 60000;
export const RESULT_PAUSE_MS = 3000;
export const goldForRound = (n) => Math.min(4 + n, 10);

const other = (player) => (player === 1 ? 2 : 1);
const copyBoard = (board) => board.map(({ type, x, y }) => ({ type, x, y }));

export class Match {
  constructor(code, { onEnd } = {}) {
    this.code = code;
    this.onEnd = onEnd ?? (() => {});
    this.phase = 'waiting'; // waiting -> prepare -> fight -> (prepare | over)
    this.round = 0;
    this.players = new Map();
    this.deadline = 0;
    this.phaseTimer = null;
    this.fightMsg = null;
    this.ended = false;
  }

  playerForToken(token) {
    if (typeof token !== 'string') return null;
    for (const [id, p] of this.players) if (p.token === token) return id;
    return null;
  }

  join(token, send) {
    let id = this.playerForToken(token);
    if (id === null) {
      if (this.phase !== 'waiting' || this.players.size >= 2) return { error: 'full' };
      id = this.players.size + 1;
      this.players.set(id, {
        token: randomUUID(), send: null, connected: false, graceTimer: null,
        health: START_HEALTH, gold: 0, board: [], lastBoard: [], ready: false,
      });
    }
    const p = this.players.get(id);
    clearTimeout(p.graceTimer);
    p.graceTimer = null;
    p.send = send;
    p.connected = true;
    this.#send(id, { type: 'joined', player: id, token: p.token });

    if (this.phase === 'waiting') {
      if (this.players.size === 2) this.#startPrepare();
      else this.#send(id, { type: 'waiting' });
    } else {
      this.#sendState(id);
      if (this.phase === 'fight') this.#send(id, this.fightMsg);
      this.#sendState(other(id));
    }
    return { player: id, token: p.token };
  }

  disconnect(id) {
    const p = this.players.get(id);
    if (!p || !p.connected || this.ended) return;
    p.connected = false;
    p.send = null;
    this.#send(other(id), { type: 'opponentDisconnected', graceMs: GRACE_MS });
    p.graceTimer = setTimeout(() => this.#graceExpired(id), GRACE_MS);
  }

  handle(id, msg) {
    const p = this.players.get(id);
    if (!p) return;
    const fail = (message) => this.#send(id, { type: 'error', message });
    if (msg === null || typeof msg !== 'object' || typeof msg.type !== 'string') return fail('Malformed message');
    if (this.phase !== 'prepare') return fail('You can only do that while preparing');
    if (p.ready) return fail('You are already ready');
    const at = (x, y) => p.board.find((u) => u.x === x && u.y === y);

    switch (msg.type) {
      case 'buy': {
        if (!isUnitType(msg.unit)) return fail('Unknown unit');
        if (!ownsCell(id, msg.x, msg.y)) return fail('You can only place on your own half');
        if (at(msg.x, msg.y)) return fail('That cell is occupied');
        const cost = UNITS[msg.unit].cost;
        if (p.gold < cost) return fail('Not enough gold');
        p.gold -= cost;
        p.board.push({ type: msg.unit, x: msg.x, y: msg.y });
        break;
      }
      case 'move': {
        if (!ownsCell(id, msg.fromX, msg.fromY)) return fail('No minion there');
        const unit = at(msg.fromX, msg.fromY);
        if (!unit) return fail('No minion there');
        if (!ownsCell(id, msg.x, msg.y)) return fail('You can only place on your own half');
        if (at(msg.x, msg.y)) return fail('That cell is occupied');
        unit.x = msg.x;
        unit.y = msg.y;
        break;
      }
      case 'sell': {
        if (!ownsCell(id, msg.x, msg.y)) return fail('No minion there');
        const unit = at(msg.x, msg.y);
        if (!unit) return fail('No minion there');
        p.board.splice(p.board.indexOf(unit), 1);
        p.gold += UNITS[unit.type].cost;
        break;
      }
      case 'ready': {
        p.ready = true;
        this.#sendState(id);
        if (this.players.get(other(id)).ready) this.#startFight();
        else this.#sendState(other(id));
        return;
      }
      default:
        return fail('Unknown action');
    }
    this.#sendState(id);
  }

  // Stop without telling anyone (server shutdown).
  destroy() {
    this.ended = true;
    this.phase = 'over';
    clearTimeout(this.phaseTimer);
    for (const p of this.players.values()) clearTimeout(p.graceTimer);
  }

  #send(id, msg) {
    const p = this.players.get(id);
    if (!p || !p.send) return;
    try {
      p.send(msg);
    } catch {
      // A broken connection must never break the match; the transport reports the disconnect.
    }
  }

  #sendState(id) {
    const p = this.players.get(id);
    const o = this.players.get(other(id));
    this.#send(id, {
      type: 'state',
      phase: this.phase,
      round: this.round,
      timeLeftMs: this.phase === 'prepare' ? Math.max(0, this.deadline - Date.now()) : 0,
      you: { health: p.health, gold: p.gold, board: copyBoard(p.board), ready: p.ready },
      // Only what the opponent has already revealed: never their current board.
      opponent: { health: o.health, ready: o.ready, lastBoard: copyBoard(o.lastBoard), connected: o.connected },
    });
  }

  #startPrepare() {
    this.phase = 'prepare';
    this.round += 1;
    this.fightMsg = null;
    for (const p of this.players.values()) {
      p.gold += goldForRound(this.round);
      p.ready = false;
    }
    this.deadline = Date.now() + PREPARE_MS;
    this.phaseTimer = setTimeout(() => this.#startFight(), PREPARE_MS);
    this.#sendState(1);
    this.#sendState(2);
  }

  #startFight() {
    clearTimeout(this.phaseTimer);
    this.phase = 'fight';
    const p1 = this.players.get(1);
    const p2 = this.players.get(2);
    const result = simulate({ 1: p1.board, 2: p2.board }, this.round);
    const damage = result.winner ? 2 + result.survivors[result.winner] : 0;
    if (result.winner) this.players.get(other(result.winner)).health -= damage;
    p1.lastBoard = copyBoard(p1.board);
    p2.lastBoard = copyBoard(p2.board);
    const durationMs = result.ticks * TICK_MS;
    this.fightMsg = {
      type: 'fight',
      round: this.round,
      units: result.units,
      events: result.events,
      winner: result.winner,
      damage,
      durationMs,
      health: { 1: p1.health, 2: p2.health },
    };
    this.#send(1, this.fightMsg);
    this.#send(2, this.fightMsg);
    this.phaseTimer = setTimeout(() => this.#afterFight(), durationMs + RESULT_PAUSE_MS);
  }

  #afterFight() {
    const loser = [1, 2].find((id) => this.players.get(id).health <= 0);
    if (loser) this.#finish(other(loser), 'health');
    else this.#startPrepare();
  }

  #graceExpired(id) {
    const opponent = this.players.get(other(id));
    if (this.phase === 'waiting' || !opponent || !opponent.connected) this.#finish(null, null);
    else this.#finish(other(id), 'forfeit');
  }

  #finish(winner, reason) {
    if (this.ended) return;
    this.ended = true;
    this.phase = 'over';
    clearTimeout(this.phaseTimer);
    for (const p of this.players.values()) clearTimeout(p.graceTimer);
    if (winner) {
      this.#send(1, { type: 'gameOver', winner, reason });
      this.#send(2, { type: 'gameOver', winner, reason });
    }
    this.onEnd();
  }
}
