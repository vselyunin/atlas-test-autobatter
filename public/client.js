import { UNITS, COLS, ROWS, ownsCell } from '/shared/units.js';

const app = document.getElementById('app');
const TICK_MS = 100;
const LEAD_IN_MS = 600; // lets players see the starting line-up before anything moves
const RECONNECT_MS = 2000;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c);
  return node;
}

const SPECIAL_TEXT = {
  jump: 'Jumps to the enemy back line',
  splash: 'Also hits enemies next to its target',
  heal: 'Heals the most hurt ally',
};
const describe = (def) => `${def.hp} HP · ${def.special === 'heal' ? 'heals' : 'hits'} ${def.damage} · range ${def.range}`;

// ---------- Home ----------

function showHome(message) {
  const button = el('button', { class: 'primary', onclick: createMatch }, 'Create match');
  async function createMatch() {
    button.disabled = true;
    try {
      const res = await fetch('/api/match', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Could not create a match');
      location.href = `/m/${body.code}`;
    } catch (err) {
      button.disabled = false;
      toast(err.message || 'Could not create a match');
    }
  }
  app.replaceChildren(
    el('h1', {}, 'Minion Clash'),
    el('p', {}, 'A two-player autobattler. Buy minions, place them on your half of the field, and watch them fight.'),
    message && el('div', { class: 'notice' }, message),
    el('div', { class: 'card' },
      button,
      el('p', {}, 'You get a link to send to a friend. The match starts when they open it.'),
    ),
    el('div', { class: 'card' },
      el('b', {}, 'How it works'),
      el('ul', { class: 'rules' },
        el('li', {}, 'Each round you get gold and 30 seconds to buy, place and rearrange minions.'),
        el('li', {}, 'Your opponent cannot see your changes until the fight starts.'),
        el('li', {}, 'The round loser loses 2 health plus 1 per surviving enemy minion.'),
        el('li', {}, 'Both players start at 20 health. First to 0 loses.'),
      ),
      el('ul', { class: 'rules' },
        Object.values(UNITS).map((d) => el('li', {}, `${d.name} (${d.cost} gold): ${describe(d)}${d.special ? `. ${SPECIAL_TEXT[d.special]}.` : ''}`)),
      ),
    ),
  );
}

let toastTimer = null;
function toast(text) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  document.body.append(el('div', { class: 'toast', role: 'alert' }, text));
  toastTimer = setTimeout(() => document.querySelector('.toast')?.remove(), 2500);
}

// ---------- Match ----------

function showMatch(code) {
  const tokenKey = `token:${code}`;
  let me = null;
  let token = sessionStorage.getItem(tokenKey);
  let state = null; // last `state` message
  let selection = null; // { kind: 'shop', unit } | { kind: 'unit', x, y }
  let source = null;
  let finished = false; // fatal error or game over: stop reconnecting
  let online = false;
  let opponentGone = false;
  let deadline = 0;
  let fightTimers = [];
  let playing = null; // the fight message being played
  let shownHealth = null; // health to display while a fight plays
  let banner = null; // { title, sub, home }
  const fightUnits = new Map(); // id -> { el, bar, x, y, hp, maxHp, type }

  // The view is flipped for player 2 so everyone sees their own half at the bottom.
  const flipX = (x) => (me === 2 ? COLS - 1 - x : x);
  const flipY = (y) => (me === 2 ? ROWS - 1 - y : y);

  const boardWrap = el('div', { class: 'board-wrap' });
  const grid = el('div', { class: 'board' });
  const unitLayer = el('div', { class: 'units' });
  const bannerSlot = el('div');
  boardWrap.append(grid, unitLayer, bannerSlot);
  const topBar = el('div', { class: 'bar' });
  const bottomBar = el('div', { class: 'bar' });
  const notices = el('div');
  const shop = el('div', { class: 'shop' });
  const actions = el('div', { class: 'actions' });

  function connect() {
    if (finished) return;
    const q = token ? `?token=${encodeURIComponent(token)}` : '';
    source = new EventSource(`/api/match/${code}/events${q}`);
    source.onopen = () => { online = true; renderChrome(); };
    source.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      onMessage(msg);
    };
    source.onerror = () => {
      // Reconnect by hand: the token has to be in the URL, which EventSource's own retry would not add.
      source.close();
      online = false;
      if (finished) return;
      renderChrome();
      setTimeout(connect, RECONNECT_MS);
    };
  }

  function stop() {
    finished = true;
    source?.close();
  }

  async function send(action) {
    try {
      const res = await fetch(`/api/match/${code}/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, action }),
      });
      if (!res.ok) toast('The server did not accept that. Try again.');
    } catch {
      toast('Connection problem. Try again.');
    }
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'joined':
        me = msg.player;
        token = msg.token;
        sessionStorage.setItem(tokenKey, token);
        break;
      case 'waiting':
        showWaiting();
        break;
      case 'state':
        onState(msg);
        break;
      case 'fight':
        playFight(msg);
        break;
      case 'opponentDisconnected':
        opponentGone = true;
        renderChrome();
        break;
      case 'gameOver':
        stop();
        cancelFight();
        banner = {
          title: msg.winner === me ? 'You win the match!' : 'You lose the match',
          sub: msg.reason === 'forfeit' ? 'Your opponent left.' : null,
          home: true,
        };
        renderChrome();
        break;
      case 'error':
        if (msg.fatal) {
          stop();
          showProblem(msg.message);
        } else {
          toast(msg.message);
        }
        break;
    }
  }

  function showWaiting() {
    const link = `${location.origin}/m/${code}`;
    const input = el('input', { readonly: true, value: link, 'aria-label': 'Match link' });
    const copy = el('button', { onclick: async () => {
      try {
        await navigator.clipboard.writeText(link);
      } catch {
        input.select();
        document.execCommand('copy');
      }
      copy.textContent = 'Copied';
    } }, 'Copy');
    app.replaceChildren(
      el('h1', {}, 'Waiting for opponent'),
      el('p', {}, 'Send this link to a friend. The match starts as soon as they open it.'),
      el('div', { class: 'share' }, input, copy),
    );
  }

  function showProblem(message) {
    app.replaceChildren(
      el('h1', {}, message),
      el('p', {}, message === 'Match is full'
        ? 'Two players are already in this match.'
        : 'This match does not exist or has already ended.'),
      el('p', {}, el('a', { href: '/' }, 'Back to home')),
    );
  }

  function mountBoard() {
    if (boardWrap.isConnected) return;
    grid.replaceChildren();
    for (let vy = 0; vy < ROWS; vy++) {
      for (let vx = 0; vx < COLS; vx++) {
        const x = flipX(vx);
        const y = flipY(vy);
        const mine = ownsCell(me, x, y);
        const cell = el('div', { class: `cell ${mine ? 'mine' : 'theirs'}` });
        cell.dataset.x = x;
        cell.dataset.y = y;
        if (mine) cell.addEventListener('click', () => onCellClick(x, y));
        grid.append(cell);
      }
    }
    app.replaceChildren(topBar, boardWrap, bottomBar, notices, shop, actions);
  }

  function onState(msg) {
    state = msg;
    opponentGone = !msg.opponent.connected;
    mountBoard();
    if (msg.phase === 'prepare') {
      cancelFight();
      banner = null;
      shownHealth = null;
      deadline = performance.now() + msg.timeLeftMs;
      if (selection?.kind === 'unit' && !unitAt(selection.x, selection.y)) selection = null;
      if (msg.you.ready) selection = null;
      renderPrepareBoard();
    }
    renderChrome();
  }

  const unitAt = (x, y) => state.you.board.find((u) => u.x === x && u.y === y);
  const canEdit = () => state && state.phase === 'prepare' && !state.you.ready && !finished;

  function place(node, x, y) {
    node.style.left = `${(flipX(x) * 100) / COLS}%`;
    node.style.top = `${(flipY(y) * 100) / ROWS}%`;
  }

  function makeUnit(type, owner, x, y) {
    const bar = el('i');
    const node = el('div', { class: `unit ${owner === me ? 'p-mine' : 'p-theirs'}`, title: UNITS[type].name },
      el('div', { class: 'token' }, UNITS[type].letter),
      el('div', { class: 'hp' }, bar),
    );
    bar.style.width = '100%';
    place(node, x, y);
    return { node, bar };
  }

  function renderPrepareBoard() {
    unitLayer.replaceChildren();
    const opponent = me === 1 ? 2 : 1;
    for (const u of state.opponent.lastBoard) {
      const { node } = makeUnit(u.type, opponent, u.x, u.y);
      node.classList.add('dim');
      unitLayer.append(node);
    }
    for (const u of state.you.board) {
      const { node } = makeUnit(u.type, me, u.x, u.y);
      if (canEdit()) {
        node.classList.add('clickable');
        node.addEventListener('click', () => onUnitClick(u.x, u.y));
      }
      if (selection?.kind === 'unit' && selection.x === u.x && selection.y === u.y) node.classList.add('selected');
      unitLayer.append(node);
    }
    const targeting = canEdit() && selection !== null;
    for (const cell of grid.children) {
      const free = !unitAt(Number(cell.dataset.x), Number(cell.dataset.y));
      cell.classList.toggle('target', targeting && cell.classList.contains('mine') && free);
    }
  }

  function onCellClick(x, y) {
    if (!canEdit() || !selection || unitAt(x, y)) return;
    if (selection.kind === 'shop') {
      send({ type: 'buy', unit: selection.unit, x, y });
    } else {
      send({ type: 'move', fromX: selection.x, fromY: selection.y, x, y });
      selection = null;
    }
  }

  function onUnitClick(x, y) {
    if (!canEdit()) return;
    const same = selection?.kind === 'unit' && selection.x === x && selection.y === y;
    selection = same ? null : { kind: 'unit', x, y };
    renderPrepareBoard();
    renderChrome();
  }

  function renderChrome() {
    if (!state) return;
    const health = shownHealth ?? { [me]: state.you.health, [me === 1 ? 2 : 1]: state.opponent.health };
    const opp = me === 1 ? 2 : 1;
    const preparing = state.phase === 'prepare' && !playing;

    topBar.replaceChildren(
      el('span', { class: 'who' }, 'Opponent ', el('span', { class: 'heart' }, '♥'), ` ${Math.max(0, health[opp])}`,
        preparing && state.opponent.ready && el('span', { class: 'tag' }, '✓ ready')),
      el('span', { class: 'status', id: 'status' }, statusText()),
    );
    bottomBar.replaceChildren(
      el('span', { class: 'who' }, 'You ', el('span', { class: 'heart' }, '♥'), ` ${Math.max(0, health[me])}`,
        preparing && state.you.ready && el('span', { class: 'tag' }, '✓ ready')),
      el('span', { class: 'gold' }, `Gold ${state.you.gold}`),
    );

    notices.replaceChildren(
      !online && !finished && el('div', { class: 'notice' }, 'Connection lost. Reconnecting…'),
      opponentGone && !finished && el('div', { class: 'notice' }, 'Your opponent disconnected. They have 60 seconds to come back.'),
    );

    bannerSlot.replaceChildren(
      banner && el('div', { class: 'banner', role: 'status' },
        banner.title,
        banner.sub && el('small', {}, banner.sub),
        banner.home && el('div', {}, el('a', { href: '/' }, 'Back to home')),
      ),
    );

    const editable = canEdit();
    shop.replaceChildren(Object.entries(UNITS).map(([type, def]) => {
      const selected = selection?.kind === 'shop' && selection.unit === type;
      return el('button', {
        class: selected ? 'selected' : '',
        disabled: !editable || state.you.gold < def.cost,
        title: `${def.name}: ${describe(def)}${def.special ? `. ${SPECIAL_TEXT[def.special]}.` : ''}`,
        'aria-pressed': String(selected),
        onclick: () => {
          selection = selected ? null : { kind: 'shop', unit: type };
          renderPrepareBoard();
          renderChrome();
        },
      },
      el('b', {}, el('span', {}, def.name), el('span', { class: 'gold' }, String(def.cost))),
      el('small', {}, describe(def)),
      def.special && el('small', {}, SPECIAL_TEXT[def.special]));
    }));
    // A selected shop unit that became unaffordable is no longer selectable.
    if (selection?.kind === 'shop' && state.you.gold < UNITS[selection.unit].cost) {
      selection = null;
      if (preparing) renderPrepareBoard();
      for (const b of shop.children) b.classList.remove('selected');
    }

    const selectedUnit = selection?.kind === 'unit' ? unitAt(selection.x, selection.y) : null;
    let hint = '';
    if (!preparing) hint = 'Fight in progress…';
    else if (state.you.ready) hint = 'Waiting for your opponent…';
    else if (selection?.kind === 'shop') hint = `Click a highlighted cell to place a ${UNITS[selection.unit].name}.`;
    else if (selectedUnit) hint = 'Click a highlighted cell to move it, or sell it.';
    else hint = 'Pick a minion from the shop, or click one of yours to move or sell it.';
    actions.replaceChildren(
      el('span', { class: 'hint' }, finished ? '' : hint),
      selectedUnit && editable && el('button', { onclick: () => {
        send({ type: 'sell', x: selectedUnit.x, y: selectedUnit.y });
        selection = null;
      } }, `Sell ${UNITS[selectedUnit.type].name} (+${UNITS[selectedUnit.type].cost})`),
      el('button', { class: 'primary', disabled: !editable, onclick: () => send({ type: 'ready' }) }, 'Ready'),
    );
  }

  function statusText() {
    if (finished) return `Round ${state.round} · Match over`;
    if (state.phase === 'prepare' && !playing) {
      const left = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      return `Round ${state.round} · Prepare 0:${String(left).padStart(2, '0')}`;
    }
    return `Round ${state.round} · Fight`;
  }
  setInterval(() => {
    const status = document.getElementById('status');
    if (status && state) status.textContent = statusText();
  }, 250);

  // ---------- Fight playback ----------

  function cancelFight() {
    for (const t of fightTimers) clearTimeout(t);
    fightTimers = [];
    fightUnits.clear();
    playing = null;
  }

  function later(ms, fn) {
    fightTimers.push(setTimeout(fn, ms));
  }

  function flash(unit, cls, ms = 160) {
    unit.node.classList.add(cls);
    later(ms, () => unit.node.classList.remove(cls));
  }

  function shot(from, to, heal) {
    const dot = el('div', { class: heal ? 'shot heal' : 'shot' });
    const centre = (x, y) => [`${((flipX(x) + 0.5) * 100) / COLS}%`, `${((flipY(y) + 0.5) * 100) / ROWS}%`];
    [dot.style.left, dot.style.top] = centre(from.x, from.y);
    unitLayer.append(dot);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      [dot.style.left, dot.style.top] = centre(to.x, to.y);
    }));
    later(220, () => dot.remove());
  }

  function setHp(unit, hp) {
    unit.hp = hp;
    unit.bar.style.width = `${Math.max(0, (hp / unit.maxHp) * 100)}%`;
  }

  function playFight(msg) {
    if (!state || !me) return;
    mountBoard();
    cancelFight();
    playing = msg;
    selection = null;
    banner = null;
    const before = { [me]: state.you.health, [me === 1 ? 2 : 1]: state.opponent.health };
    // On a mid-fight reconnect the state already has the post-fight health; show that.
    shownHealth = state.phase === 'fight' ? msg.health : before;
    state = { ...state, phase: 'fight', round: msg.round };

    unitLayer.replaceChildren();
    for (const cell of grid.children) cell.classList.remove('target');
    for (const u of msg.units) {
      const { node, bar } = makeUnit(u.type, u.player, u.x, u.y);
      unitLayer.append(node);
      fightUnits.set(u.id, { node, bar, x: u.x, y: u.y, hp: u.hp, maxHp: u.maxHp, type: u.type });
    }

    for (const ev of msg.events) {
      later(LEAD_IN_MS + ev.tick * TICK_MS, () => {
        const unit = fightUnits.get(ev.id);
        if (!unit) return;
        if (ev.type === 'move' || ev.type === 'jump') {
          unit.x = ev.x;
          unit.y = ev.y;
          place(unit.node, ev.x, ev.y);
        } else if (ev.type === 'attack') {
          flash(unit, 'attack');
          const target = fightUnits.get(ev.target);
          if (target && UNITS[unit.type].range > 1) shot(unit, target, false);
          for (const hit of ev.hits) {
            const victim = fightUnits.get(hit.id);
            if (!victim) continue;
            setHp(victim, hit.hp);
            flash(victim, 'hit');
          }
        } else if (ev.type === 'heal') {
          const target = fightUnits.get(ev.target);
          if (!target) return;
          shot(unit, target, true);
          setHp(target, ev.hp);
          flash(target, 'healed', 300);
        } else if (ev.type === 'death') {
          unit.node.classList.add('dead');
          later(320, () => unit.node.remove());
        }
      });
    }

    later(LEAD_IN_MS + msg.durationMs, () => {
      shownHealth = msg.health;
      if (msg.winner === null) banner = { title: 'Draw', sub: 'Nobody loses health.' };
      else if (msg.winner === me) banner = { title: 'You won the round!', sub: `Opponent loses ${msg.damage} health.` };
      else banner = { title: 'You lost the round', sub: `You lose ${msg.damage} health.` };
      renderChrome();
    });
    renderChrome();
  }

  app.replaceChildren(el('p', {}, 'Connecting…'));
  connect();
}

// ---------- Routing ----------

const match = /^\/m\/([A-Za-z0-9]{6})$/.exec(location.pathname);
if (match) showMatch(match[1].toUpperCase());
else if (location.pathname === '/') showHome();
else showHome('That match link is not valid.');
