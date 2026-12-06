import { SKELETON } from '../world/skeleton.js';

// The eight compass directions, as [dx, dy] steps on a grid with north up. Roads between the six map places come
// from their fixed cells in world/skeleton.js; an invented place stores its direction inside its parent's frame.
export const DIRECTIONS = Object.freeze({
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
  nw: [-1, -1],
});
export const DIRECTION_KEYS = Object.keys(DIRECTIONS);

const WORDS = {
  north: 'n',
  northeast: 'ne',
  east: 'e',
  southeast: 'se',
  south: 's',
  southwest: 'sw',
  west: 'w',
  northwest: 'nw',
};

// "n", "North", "north-east", "north east" -> "n" / "ne"; anything else -> null.
export function parseDirection(text) {
  const key = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  if (DIRECTIONS[key]) return key;
  return WORDS[key] ?? null;
}

export const opposite = (dir) => {
  const [dx, dy] = DIRECTIONS[dir];
  return DIRECTION_KEYS.find((k) => DIRECTIONS[k][0] === -dx && DIRECTIONS[k][1] === -dy);
};

const cellOf = (slot) => SKELETON.locations.find((l) => l.slot === slot).cell;

// The direction of the road from one map place to a neighbour, from their cells; null if they are not one step apart.
export function roadDirection(fromSlot, toSlot) {
  const [ax, ay] = cellOf(fromSlot);
  const [bx, by] = cellOf(toSlot);
  return DIRECTION_KEYS.find((k) => DIRECTIONS[k][0] === bx - ax && DIRECTIONS[k][1] === by - ay) ?? null;
}
