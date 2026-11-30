// All balance numbers live here.
export const COLS = 7;
export const ROWS = 6;
export const HALF_ROWS = 3;

// special: null | 'jump' | 'splash' | 'heal'
// For the healer, `damage` is the amount healed.
export const UNITS = {
  knight: { name: 'Knight', letter: 'K', cost: 3, hp: 120, damage: 12, range: 1, special: null },
  archer: { name: 'Archer', letter: 'A', cost: 2, hp: 50, damage: 14, range: 4, special: null },
  assassin: { name: 'Assassin', letter: 'S', cost: 3, hp: 60, damage: 22, range: 1, special: 'jump' },
  mage: { name: 'Mage', letter: 'M', cost: 4, hp: 55, damage: 16, range: 3, special: 'splash' },
  healer: { name: 'Healer', letter: 'H', cost: 3, hp: 60, damage: 12, range: 3, special: 'heal' },
};

export function isUnitType(type) {
  return typeof type === 'string' && Object.hasOwn(UNITS, type);
}

// Player 1 owns rows 3-5, player 2 rows 0-2 (canonical coordinates).
export function ownsCell(player, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || x >= COLS) return false;
  if (player === 1) return y >= ROWS - HALF_ROWS && y < ROWS;
  if (player === 2) return y >= 0 && y < HALF_ROWS;
  return false;
}
