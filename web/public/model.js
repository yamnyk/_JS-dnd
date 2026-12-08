// The pure part of the page: text filling, bars, and the layout of the map. No DOM here, so Node can test it
// (tests/web/model.test.js). The words never live in this file: they come from the save's language in the snapshot.

// "Level {level}" and { level: 3 } give "Level 3". An unknown {name} is left as it is.
export const fill = (text, params = {}) =>
  String(text ?? '').replace(/\{(\w+)\}/g, (whole, key) => (key in params ? String(params[key]) : whole));

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// How full a bar is, as a whole percent from 0 to 100.
export const percent = (value, max) => (max > 0 ? Math.round(clamp(value / max, 0, 1) * 100) : 0);

// The colour band of a bar that shows health or stamina left. The cut is the status line's own.
export const band = (left) => (left >= 60 ? 'good' : left >= 40 ? 'warn' : 'bad');

export const signed = (number) => (number >= 0 ? `+${number}` : `${number}`);

// The same shortening as the text map (game/map.js).
export const MAX_LABEL = 18;
export const clip = (text, max = MAX_LABEL) => (text.length > max ? `${text.slice(0, max - 1)}.` : text);

export const BOX = { w: 124, h: 34, gapX: 30, gapY: 24, pad: 10 };

// Puts boxes on a grid. nodes: [{ id, x, y, ... }] with x and y as cells (north up, y grows south), edges:
// [{ from, to }] by id. Returns pixel boxes, the lines between box centres, and the size of the drawing.
export function layoutGrid(nodes, edges, box = BOX) {
  if (nodes.length === 0) return { width: 0, height: 0, boxes: [], lines: [] };
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const cols = Math.max(...nodes.map((n) => n.x)) - minX + 1;
  const rows = Math.max(...nodes.map((n) => n.y)) - minY + 1;
  const boxes = nodes.map((n) => ({
    ...n,
    px: box.pad + (n.x - minX) * (box.w + box.gapX),
    py: box.pad + (n.y - minY) * (box.h + box.gapY),
    w: box.w,
    h: box.h,
  }));
  const centre = (id) => {
    const b = boxes.find((candidate) => candidate.id === id);
    return b ? [b.px + b.w / 2, b.py + b.h / 2] : null;
  };
  const lines = edges
    .map((edge) => ({ a: centre(edge.from), b: centre(edge.to) }))
    .filter((line) => line.a && line.b)
    .map((line) => ({ x1: line.a[0], y1: line.a[1], x2: line.b[0], y2: line.b[1] }));
  return {
    width: box.pad * 2 + cols * box.w + (cols - 1) * box.gapX,
    height: box.pad * 2 + rows * box.h + (rows - 1) * box.gapY,
    boxes,
    lines,
  };
}

// One frame of the map data (game/map-data.js): the place in the middle and the places inside it around it.
export function layoutFrame(frame, heroChain = []) {
  const centre = { id: frame.id, name: frame.name, x: 0, y: 0, hero: heroChain.includes(frame.id), visited: true };
  const around = frame.children.map((child) => ({
    id: child.id,
    name: child.name,
    x: child.x,
    y: child.y,
    hero: child.hero,
    visited: child.visited,
  }));
  return layoutGrid(
    [centre, ...around],
    around.map((child) => ({ from: centre.id, to: child.id })),
  );
}

// The whole land: the six fixed places at their cells with every road.
export function layoutWorld(world) {
  const nodes = world.cells.map((cell) => ({ ...cell, visited: true }));
  return layoutGrid(nodes, world.roads);
}
