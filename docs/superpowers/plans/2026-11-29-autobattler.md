# Online Autobattler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A two-player online autobattler playable from two browsers via a shared link.

**Architecture:** One Node process serves static files and a WebSocket endpoint. It holds matches in memory, validates every action, runs a pure deterministic fight simulation and sends both clients the same event timeline. The client renders only from server messages.

**Tech Stack:** Node 20+, plain JavaScript ES modules, `ws`, `node:test`, HTML/CSS DOM grid.

**Spec:** `docs/superpowers/specs/2026-11-29-autobattler-design.md`

## Global Constraints

- No build step, no framework; `ws` is the only runtime dependency.
- `shared/` is pure: no I/O, timers, or `Math.random`.
- `server/match.js` has no socket or `http` imports; timers are the global `setTimeout` (tests use `mock.timers`).
- All balance numbers live in `shared/units.js`.
- The opponent's current prepare-phase board must never appear in a message to a player.
- Field 7×6; player 1 owns rows 3–5, player 2 rows 0–2 (canonical coordinates).
- Port 3000, overridable with `PORT`.

## Review Focus

1. Malformed client messages (invalid JSON, non-object, missing fields) → `error` reply, server keeps running.
2. Non-integer / out-of-range / string coordinates → rejected, state unchanged.
3. Unit type that is an inherited object key (`constructor`, `__proto__`) → rejected as unknown unit.
4. Static file requests with path traversal (`/../server/index.js`, encoded) → 404, never served.
5. Reconnect with a wrong or missing token to a full match → "Match is full", no seat takeover.

> **Amended during execution:** `ws` could not be installed (registry blocked). Transport is SSE + POST with no dependencies; see the spec's "Amendment" section. Task 3's WebSocket route becomes `GET /api/match/<code>/events` and `POST /api/match/<code>/action`; `Match` gains `playerForToken(token)` and `destroy()`. Static files are served from an allow-list built from `public/` and `shared/` at startup.

---

### Task 1: Units table and fight simulation

**Files:** Create `package.json`, `.gitignore`, `shared/units.js`, `shared/sim.js`, `test/sim.test.js`

**Interfaces — produces:**
- `shared/units.js`: `COLS = 7`, `ROWS = 6`, `HALF_ROWS = 3`, `UNITS` (keys `knight|archer|assassin|mage|healer`, each `{ name, letter, cost, hp, damage, range, special }` with the spec's values; `special` is `null | 'jump' | 'splash' | 'heal'`), `isUnitType(t): boolean` (own keys only), `ownsCell(player, x, y): boolean` (integers in range and in that player's half).
- `shared/sim.js`: `simulate(boards, round) → { units, events, winner, survivors, ticks }`.
  - `boards`: `{ 1: [{type,x,y}], 2: [{type,x,y}] }`, canonical coordinates.
  - `units`: starting list `[{ id, player, type, x, y, hp, maxHp }]`. Ids from 1; odd rounds number player 1's units first, even rounds player 2's; within a player sorted by `y` then `x`.
  - `events`: `{tick,type:'jump',id,x,y}`, `{tick,type:'move',id,x,y}`, `{tick,type:'attack',id,target,hits:[{id,hp}]}`, `{tick,type:'heal',id,target,hp}`, `{tick,type:'death',id}`.
  - `winner`: `1 | 2 | null`; `survivors`: `{1: n, 2: n}`; `ticks`: tick at which it ended.
  - Constants exported: `ACT_EVERY = 10`, `MOVE_EVERY = 5`, `MAX_TICKS = 600`, `TICK_MS = 100`.
  - Rules exactly per spec sections "Fight simulation" and "Edge cases". Neighbour order for moves and jumps: `[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]` (dx,dy). Jumps happen at tick 0 in id order. Ticks run 1..600; on a tick divisible by 10 a unit attacks/heals if it has a target in range; otherwise on a tick divisible by 5 it moves.

- [ ] **Step 1:** `package.json` (`"type":"module"`, scripts `start: node server/index.js`, `test: node --test`), `.gitignore` (`node_modules`), `npm install ws`.
- [ ] **Step 2:** Write failing tests in `test/sim.test.js`:
  - `deterministic`: same input twice → `deepStrictEqual` outputs.
  - `both empty is a draw`: winner `null`; `one side empty loses`: winner is the other, `ticks === 0`.
  - `knight beats archer adjacent`: knight at (3,3) vs archer at (3,2) → winner 1.
  - `id order alternates`: round 1 → `units[0].player === 1`; round 2 → `units[0].player === 2`.
  - `assassin jumps next to furthest enemy`: P1 assassin (0,5); P2 archers at (0,2) and (6,0) → first event is `jump` with id of the assassin to (6,1)… (first free neighbour of (6,0) in neighbour order that is on the board).
  - `assassin stays when no free neighbour`: no `jump` event when all neighbours of the furthest enemy are occupied.
  - `mage splashes adjacent enemies`: first `attack` by a mage with two adjacent enemies in range has `hits.length === 2`.
  - `healer heals most-damaged other ally and never attacks`: a `heal` event exists; no `attack` event with the healer's id.
  - `healer-only armies time out as a draw`: healer vs healer → `winner === null`, `ticks === 600`.
  - `timeout goes to higher total hp`: knight+healer vs healer → the knight side wins at or before 600.
  - `units never share a cell`: replay events of a 5v5 fight, assert no two living units share a cell after any event.
- [ ] **Step 3:** Run `npm test` → fails (module missing).
- [ ] **Step 4:** Implement `shared/units.js` and `shared/sim.js`.
- [ ] **Step 5:** `npm test` passes. Commit.

### Task 2: Match state machine

**Files:** Create `server/match.js`, `test/match.test.js`

**Interfaces**
- Consumes: Task 1 exports.
- Produces: `class Match`:
  - `new Match(code, { onEnd })` — `onEnd()` is called once when the match should be deleted.
  - `join(token, send) → { player, token } | { error: 'full' }` — seats a new player (token ignored/absent) or re-seats a player whose token matches; `send(msgObject)` delivers to that client. Starts round 1 when the second player is seated. Replies `joined`, then `waiting` or `state` (and `fight` again if reconnecting mid-fight).
  - `handle(player, msg)` — `msg` is any parsed JSON value; types `buy|move|sell|ready`.
  - `disconnect(player)`.
  - Exported constants: `START_HEALTH = 20`, `PREPARE_MS = 30000`, `GRACE_MS = 60000`, `RESULT_PAUSE_MS = 3000`, `goldForRound(n) = Math.min(4 + n, 10)`.
  - Messages exactly as in the spec's "Messages" section. `state.you.board` and `opponent.lastBoard` are arrays of `{type,x,y}`; `fight` is `{ type:'fight', round, units, events, winner, damage, durationMs, health: {1:n,2:n} }`; `gameOver` is `{ type:'gameOver', winner, reason: 'health' | 'forfeit' }`.
  - Phases: `waiting → prepare → fight → (prepare | over)`. Health is updated when the fight is computed; next round or `gameOver` is sent after `ticks*100 + 3000` ms.

- [ ] **Step 1:** Write failing tests (use `mock.timers.enable({ apis: ['setTimeout'] })`; a helper seats two players collecting messages into arrays):
  - first join gets `joined{player:1}` + `waiting`; second gets `player:2`; both then get `state` with `phase:'prepare'`, `round:1`, `gold:5`, `health:20`.
  - third join → `{ error: 'full' }`; join with wrong token → `{ error: 'full' }` (Review Focus 5).
  - buy knight at own cell → gold 2, board has it; buy with not enough gold / on occupied cell / on opponent half / unknown type `'constructor'` (Review Focus 3) / coordinates `1.5`, `'2'`, `-1`, `99` (Review Focus 2) → `error`, state unchanged.
  - `handle(1, null)`, `handle(1, 'x')`, `handle(1, {})`, `handle(1, {type:'buy'})` → `error`, no throw (Review Focus 1).
  - move to empty own cell works; move onto occupied cell or opponent half → `error`.
  - sell refunds full cost.
  - action after ready → `error`; both ready → both receive `fight` immediately.
  - timer: advancing 30000 ms without ready → `fight`.
  - no message sent to player 1 during prepare contains player 2's bought unit (serialise all of player 1's messages before the fight; assert player 2's distinctive cell `"x":6,"y":0` with `mage` is absent) .
  - damage: P1 two knights vs P2 nothing → P2 health `20 - (2+2) = 16`; next round `state` has `round:2`, gold = leftover + 6, boards persisted, `opponent.lastBoard` equals the opponent's previous board.
  - draw (both empty) → no health change.
  - game over: set up repeated losses until health ≤ 0 → both get `gameOver{winner, reason:'health'}`, `onEnd` called once.
  - disconnect → opponent gets `opponentDisconnected{graceMs:60000}`; reconnect with token within 60 s → gets `state`, match continues; no reconnect after 60 s → `gameOver{reason:'forfeit'}`, `onEnd` called.
  - player 1 disconnects before player 2 joins → `onEnd` after 60 s.
  - reconnect during fight → receives `state` and the `fight` message.
- [ ] **Step 2:** `npm test` fails. **Step 3:** Implement. **Step 4:** passes. Commit.

### Task 3: HTTP + WebSocket server

**Files:** Create `server/index.js`, `test/server.test.js`

**Interfaces**
- Consumes: `Match`.
- Produces: `createServer() → http.Server` (exported; listens only when the file is run directly). Routes: `GET /` and `GET /m/<code>` → `public/index.html`; `GET /shared/*` and other paths → files from `shared/` and `public/` with correct content types; `POST /api/match` → `201 {code}` (6 chars from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`); `GET /api/match/<code>` → `200 {exists:true}` or `404`. WebSocket at `/ws`: first message must be `join {code, token?}`; unknown code → `error{message:'Match not found'}`; full → `error{message:'Match is full'}`; then messages go to `match.handle`. Invalid JSON → `error`. `maxPayload` 4096.

- [ ] **Step 1:** Failing tests (listen on port 0): `/` serves HTML; `/shared/units.js` served as JavaScript; `/../server/index.js` and `/%2e%2e/package.json` → 404 (Review Focus 4, use raw `http.request` so the path isn't normalised); `POST /api/match` returns a 6-char code; two `ws` clients join and both receive `state`; a third gets "Match is full"; unknown code gets "Match not found"; sending `not json` gets `error` and the socket stays usable.
- [ ] **Step 2:** fails. **Step 3:** Implement. **Step 4:** passes. Commit.

### Task 4: Browser client

**Files:** Create `public/index.html`, `public/client.js`, `public/style.css`

- Consumes: the HTTP routes, WebSocket messages, `/shared/units.js`.
- Home view (`/`): title, one-paragraph how-to, "Create match" button → `POST /api/match` → navigate to `/m/<code>`.
- Match view (`/m/<code>`): connects to `/ws`, sends `join` with token from `sessionStorage['token:<code>']`; views for waiting (link + Copy button), not found, full, playing, game over (with link home). Auto-reconnects every 2 s when the socket drops.
- Board: 7×6 CSS grid, view flipped for player 2 (`viewY = 5 - y`, `viewX = 6 - x`). Tokens: coloured circle with unit letter and health bar; own colour blue, opponent red.
- Interaction and fight playback exactly per the spec's "Screen" section. Playback schedules events at `tick * 100` ms. Prepare countdown ticks locally from `timeLeftMs`.

- [ ] **Step 1:** Implement the three files.
- [ ] **Step 2:** `npm start`, then drive a full match with two real browser pages (or, where no browser is available, two scripted WebSocket clients plus fetching every static asset) and confirm: join via link, hidden placement, identical fight, health loss, game over, reconnect. Commit.

### Task 5: README

- [ ] `README.md`: how to run, how to play, how to play with a friend over the internet (deploy or tunnel), how to test. Commit.
