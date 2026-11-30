# Online Autobattler — Design

Date: 2026-11-29

## Intent

A small, original, web-based strategy autobattler for two people playing
against each other online. Each player buys minions and places them on
their half of a shared field; the minions then fight on their own. The fun
is in the picking and placement decisions, not reflexes.

Decided by the owner: web tech; strategy autobattler; two human players
online, each in their own browser; players put minions on a field and the
minions fight each other. Everything else below is the designer's call
unless marked otherwise, and was shown to the owner as a proposal
("fine").

## Goals

- Two people can play a full match from two browsers via a shared link.
- Placement is hidden from the opponent until the fight starts.
- Both players watch the identical fight.
- Runs with `npm install && npm start`; no build step, no accounts.

## Non-goals

- Matchmaking with strangers, accounts, rankings, persistence.
- A computer opponent.
- Deployment/hosting setup (it must merely be deployable as one Node process).
- Sound, art assets, mobile-specific layout. Minions are drawn as coloured
  tokens with a letter and a health bar.
- Minion upgrades/merging, items, synergies, shop randomness.
- Rematch flow (after a match, players go back to the home page).

## Anti-goals

- A player being able to see or infer the opponent's current placement
  before the fight (e.g. it must never be sent to their browser).
- The two players seeing different fight outcomes.
- Copying a specific existing game's names, characters, or look.

## Approaches

1. **Authoritative Node server + WebSocket (chosen).** One Node process
   serves static files and holds matches in memory. It keeps both boards,
   validates every action, runs the fight, and sends both clients the same
   event timeline. Hidden information stays hidden and outcomes can't
   diverge. Cost: needs to be hosted somewhere both players can reach.
2. **Peer-to-peer WebRTC.** No game server, but hidden placement requires
   trusting the other browser, connections fail on some networks, and a
   third-party signalling service is still needed.
3. **Hosted realtime backend (Firebase etc.).** No server to run, but needs
   external accounts/keys and puts fight logic in tamperable clients.

Chosen: 1, by the designer (owner left the how open). It is the only one
that satisfies both anti-goals simply.

## Technology (designer's calls)

- Node 20+, plain JavaScript ES modules, no build step, no framework.
- One runtime dependency: `ws`. HTTP static serving via Node's `http`.
- Tests with the built-in `node:test`.
- Client: plain HTML/CSS/JS; the field is a DOM/CSS grid (not canvas).

Suggested layout:

```
package.json
server/index.js      http + ws wiring
server/match.js      match state machine (phases, gold, health, validation)
shared/units.js      unit stats table (all balance numbers in one place)
shared/sim.js        pure, deterministic fight simulation
public/index.html, public/client.js, public/style.css
test/sim.test.js, test/match.test.js
```

`shared/` is pure (no I/O, no timers, no `Math.random`) so it is testable
on its own. `match.js` takes a clock/timer and a send function as inputs
so it can be tested without sockets.

## Game rules

### Field

7 columns × 6 rows. Each player owns the 3 rows nearest them (21 cells).
The server stores canonical coordinates (player 1 owns rows 3–5, player 2
rows 0–2); the client for player 2 flips the view so everyone sees their
own half at the bottom.

### Match flow

- Both players start with 20 health and 0 gold.
- Round *n* (starting at 1) grants each player `min(4 + n, 10)` gold.
  Unspent gold carries over.
- **Prepare phase, 30 s, simultaneous.** A player may: buy a minion onto
  an empty cell of their half; move one of their minions to an empty cell
  of their half; sell a minion for its full cost; press Ready. The phase
  ends when both are ready or the timer runs out. Ready can't be undone.
- **Fight phase.** Server runs the simulation and sends both players the
  starting boards and the event timeline. Clients animate it. The server
  waits for the timeline's duration plus 3 s before the next round.
- **Result.** Winner of the fight is the side with minions left. Loser
  loses `2 + (number of surviving enemy minions)` health. Draw: nobody
  loses health.
- Armies persist: after a fight all minions return to where they were
  placed, at full health.
- Match ends when a player's health is ≤ 0; the other player wins.

During prepare, the opponent's half shows their army as it was in the
previous fight, dimmed (it's already known information), and nothing in
round 1. The server sends no information about the opponent's current
prepare actions other than whether they are ready.

### Minions

Starting numbers; the builder may tune them, in `shared/units.js` only.

| Unit | Cost | HP | Damage | Range | Special |
|---|---|---|---|---|---|
| Knight | 3 | 120 | 12 | 1 | — |
| Archer | 2 | 50 | 14 | 4 | — |
| Assassin | 3 | 60 | 22 | 1 | At fight start, jumps to the free cell adjacent to the enemy furthest from it |
| Mage | 4 | 55 | 16 | 3 | Damage also hits enemies adjacent to the target |
| Healer | 3 | 60 | heals 12 | 3 | Heals the most-damaged ally in range instead of attacking; moves toward the most-damaged ally; idles if nobody is hurt |

### Fight simulation

- Discrete ticks; 1 tick = 100 ms of playback. Every unit acts once every
  10 ticks (attack/heal), and may move one cell every 5 ticks.
- Distance is Chebyshev (diagonals count as 1). One unit per cell.
- Each acting unit: target = nearest living enemy (ties broken by lowest
  unit id). If in range, attack; otherwise step one cell toward it,
  choosing a free neighbouring cell that reduces distance (ties broken by a
  fixed neighbour order); if none is free, wait.
- Units act in ascending id order; ids are assigned deterministically
  (player 1's units then player 2's, each by row then column). To keep this
  fair, which player's units get the lower ids alternates each round.
- Damage applies immediately; dead units are removed at once.
- Ends when one side has no units. Hard cap at 600 ticks: the side with
  more total remaining HP wins; exactly equal is a draw. If both sides are
  empty at the start it's a draw; one side empty loses immediately.
- Output: `{ winner: 1 | 2 | null, survivors, events }` where events are
  `{ tick, type: 'move' | 'attack' | 'heal' | 'death' | 'jump', ... }`.
- Fully deterministic: same boards + same round number → same output.

## Networking

### Joining

- `/` — home page with "Create match". Creating generates a 6-character
  match code and redirects to `/m/<code>`.
- Opening `/m/<code>`: first visitor is player 1 and sees "Waiting for
  opponent — share this link" with a copy button; second visitor is
  player 2 and the match starts. Further visitors see "Match is full".
  Unknown code: "Match not found" with a link home.
- On joining, the server issues a random player token; the client keeps it
  in `sessionStorage` and presents it when reconnecting.

### Messages (JSON over one WebSocket per client)

Client → server: `join {code, token?}`, `buy {unit, x, y}`,
`move {fromX, fromY, x, y}`, `sell {x, y}`, `ready`.

Server → client: `joined {player, token}`, `waiting`,
`state {phase, round, timeLeftMs, you: {health, gold, board, ready}, opponent: {health, ready, lastBoard}}`,
`fight {boards, events, winner, damage}`, `gameOver {winner}`,
`opponentDisconnected {graceMs}`, `error {message}`.

The server validates every action (phase, ownership, own half, empty cell,
enough gold, known unit type) and replies `error` without changing state
when invalid. It sends a fresh `state` to the acting player after each
accepted action; the client renders only from server state.

### Disconnects

- If a player disconnects mid-match, the match continues on its timers;
  the opponent is told. The player can reconnect with their token and
  receives the current state.
- If they haven't reconnected within 60 s, the opponent wins.
- Matches live in memory only; a finished or abandoned match is deleted.
  A server restart ends all matches.

## Screen

```
 Opponent ♥ 14   ✓ ready                Round 4 · Prepare 0:21
 ┌──┬──┬──┬──┬──┬──┬──┐
 │  │  │ k│ a│  │  │  │   opponent half (last known army, dimmed)
 │  │  │  │  │  │  │  │
 │  │  │  │  │  │  │  │
 ├──┼──┼──┼──┼──┼──┼──┤
 │  │ K│ K│  │ S│  │  │   your half
 │ A│  │ M│  │  │ A│  │
 │  │  │  │ H│  │  │  │
 └──┴──┴──┴──┴──┴──┴──┘
 You ♥ 17   Gold 6   [Knight 3] [Archer 2] [Assassin 3] [Mage 4] [Healer 3]   [Ready]
```

Interaction: click a shop button then an empty cell of your half to buy;
click one of your minions then an empty cell to move it; click a selected
minion's "Sell" button to sell. (Click-to-select rather than drag, so it
works the same with mouse and touch.) Hovering a shop button shows the
unit's stats. During the fight, minions move between cells, flash when
hit, show health bars, and disappear on death; a banner then shows the
round result and the health lost.

## Testing

- `sim`: determinism; each unit's special; timeout rule; empty-board
  cases; a known matchup with a known winner.
- `match`: gold per round and carry-over; action validation (wrong phase,
  wrong half, occupied cell, not enough gold); ready/timer phase ends;
  damage formula; game over; reconnect and 60 s forfeit; the opponent's
  current board never appears in any message sent to a player during
  prepare.
- A manual two-tab playthrough of a full match before calling it done.

## Edge cases (designer's calls after review)

- Assassin jump: lands on the first free cell adjacent to the furthest
  enemy, using the same fixed neighbour order as movement; stays put if
  none is free.
- Healer: "most-damaged" means largest absolute missing HP, other allies
  only (never itself), ties broken by lowest id.
- Ticks are global: every unit acts on ticks divisible by 10; a unit with
  no target in range moves on ticks divisible by 5.
- After pressing Ready a player's actions are rejected until next round.
- Player 1 disconnecting before player 2 joins: match deleted after the
  60 s grace period.
- Reconnect during a fight: the player gets the current state and the
  fight message again; the client may skip straight to the result.
- Both players disconnected past the grace period: match deleted.
- A match where every round is a draw never ends by itself; accepted.

## Amendment (during build): transport

The npm registry was unreachable from the build environment, so `ws`
could not be installed. The transport is therefore zero-dependency:

- Server → client: Server-Sent Events at
  `GET /api/match/<code>/events?token=<token?>`. Opening the stream is the
  `join`. Each event's data is one JSON message, same shapes as above.
  Failures to join arrive as `error {message, fatal: true}` and the stream
  ends.
- Client → server: `POST /api/match/<code>/action` with JSON
  `{token, action: {type: 'buy' | 'move' | 'sell' | 'ready', ...}}`.
  Rule violations still arrive as `error` on the event stream.
- A closed event stream is the disconnect signal.
- `state.opponent` also carries `connected`.

Everything else (authoritative server, hidden boards, rules) is unchanged,
and there are no runtime dependencies at all.

## Amendment (during build): movement tie-break

When several free neighbouring cells reduce the distance to the target
equally, the unit prefers the one with the smaller Manhattan distance
(so it walks straight rather than drifting diagonally), and only then
falls back to the fixed neighbour order. Still fully deterministic.

## Left to the builder

- Balance tuning of the unit table.
- Visual styling (colours, animation timing) within "coloured tokens with
  a letter and health bar".
- Exact file split, as long as `shared/` stays pure and `match.js` is
  testable without sockets.
- Port (default 3000, overridable with `PORT`).
