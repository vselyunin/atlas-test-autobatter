# Minion Clash

A small two-player online autobattler. Each player buys minions, places them
on their half of a shared field, and the minions fight on their own.

## Run

Needs Node 20 or newer. There are no dependencies to install.

```
npm start
```

Open http://localhost:3000, click **Create match**, and send the link to the
other player. The match starts when they open it. Set `PORT` to use another
port.

To play with someone outside your network, the server has to be reachable by
both of you: deploy it to any host that runs a Node process, or expose your
local port through a tunnel. Matches live in memory, so run a single
instance; restarting the server ends all matches.

## How to play

- Each round you get gold (5 in round 1, one more each round, up to 10) and
  30 seconds to prepare. Unspent gold carries over.
- Click a minion in the shop, then a highlighted cell on your half to place
  it. Click one of your minions to move it or sell it for its full cost.
- Your opponent cannot see your changes until the fight. Their half shows
  the army they used in the previous fight.
- Press **Ready** to lock in. The fight starts when both players are ready
  or the timer runs out.
- The loser of a round loses 2 health plus 1 per surviving enemy minion.
  Both players start at 20 health; the first to reach 0 loses.
- Armies carry over between rounds at full health.

| Minion | Cost | HP | Damage | Range | Special |
|---|---|---|---|---|---|
| Knight | 3 | 120 | 12 | 1 | |
| Archer | 2 | 50 | 14 | 4 | |
| Assassin | 3 | 60 | 22 | 1 | Jumps next to the furthest enemy when the fight starts |
| Mage | 4 | 55 | 16 | 3 | Also hits enemies next to its target |
| Healer | 3 | 60 | heals 12 | 3 | Heals the most hurt ally instead of attacking |

If a player disconnects they have 60 seconds to reopen the link in the same
browser tab session, otherwise the other player wins.

## Code

- `shared/units.js`: minion stats (all balance numbers).
- `shared/sim.js`: the deterministic fight simulation.
- `server/match.js`: match rules: rounds, gold, health, validation, reconnects.
- `server/index.js`: HTTP server. Events go to the browser over Server-Sent
  Events; actions come back as POST requests.
- `public/`: the browser client.

## Test

```
npm test
```
