import { SKELETON } from '../world/skeleton.js';
import { DIRECTIONS, DIRECTION_KEYS, roadDirection } from './compass.js';
import { getHero } from './hero.js';
import { worldStatus } from './world-status.js';
import { effectiveLanguage, t } from './i18n.js';

// The map as plain text: a grid of boxed places with roads between them, north up, and a compass list under it.
// The default view is the place the hero stands in with the places inside it; `up` goes out level by level, and
// `world` shows the six map places from their fixed cells. Only places that exist are drawn: the spine, the places
// the hero has been to, and the ones the Master revealed (marked as not visited yet). Reads only, and imports
// nothing that runs player code or depends on the sealed dice files.
const MAX_LABEL = 18;
const GAP_X = 3;

function requireReady(db, saveId) {
  const hero = getHero(db, saveId);
  if (!hero) throw new Error('No hero yet. Create one first.');
  const status = worldStatus(db, saveId);
  if (!status.complete) throw new Error(`The world is not ready yet (missing: ${status.missing.join(', ')}).`);
  return hero;
}

const clip = (text) => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}.` : text);

// Draws boxes at grid cells and roads between them. cells: [{ x, y, label }], roads: [[cellA, cellB]] one step apart.
function drawGrid(cells, roads) {
  const width = Math.max(6, ...cells.map((c) => c.label.length));
  const xs = cells.map((c) => c.x);
  const ys = cells.map((c) => c.y);
  const [minX, minY] = [Math.min(...xs), Math.min(...ys)];
  const cols = Math.max(...xs) - minX + 1;
  const rows = Math.max(...ys) - minY + 1;
  const boxW = width + 4;
  const canvas = Array.from({ length: rows * 4 - 1 }, () => Array(cols * (boxW + GAP_X) - GAP_X).fill(' '));
  const left = (x) => (x - minX) * (boxW + GAP_X);
  const top = (y) => (y - minY) * 4;
  const put = (x, y, text) => [...text].forEach((ch, i) => (canvas[y][x + i] = ch));

  for (const c of cells) {
    const [l, tp] = [left(c.x), top(c.y)];
    put(l, tp, `┌${'─'.repeat(boxW - 2)}┐`);
    put(l, tp + 1, `│ ${c.label.padEnd(width)} │`);
    put(l, tp + 2, `└${'─'.repeat(boxW - 2)}┘`);
  }
  for (const [a, b] of roads) {
    const [first, second] = a.y < b.y || (a.y === b.y && a.x < b.x) ? [a, b] : [b, a];
    if (first.y === second.y) {
      put(left(first.x) + boxW, top(first.y) + 1, '─'.repeat(GAP_X));
    } else if (first.x === second.x) {
      put(left(first.x) + Math.floor(boxW / 2), top(first.y) + 3, '│');
    } else {
      // A diagonal road crosses the corner between four cells; two roads through one corner make an X.
      const cx = left(Math.min(first.x, second.x)) + boxW + 1;
      const cy = top(first.y) + 3;
      const mark = second.x > first.x ? '\\' : '/';
      canvas[cy][cx] = canvas[cy][cx] !== ' ' && canvas[cy][cx] !== mark ? 'X' : mark;
    }
  }
  return canvas.map((line) => line.join('').trimEnd()).join('\n');
}

export function renderMap(db, saveId, { up = 0, world = false } = {}) {
  const hero = requireReady(db, saveId);
  const lang = effectiveLanguage(db, saveId);
  const placeName = (slot) =>
    db.prepare('SELECT name FROM world_locations WHERE save_id = ? AND slot = ?').get(saveId, slot).name;
  const detours = db.prepare('SELECT * FROM detours WHERE save_id = ? ORDER BY id').all(saveId);
  const byId = new Map(detours.map((d) => [d.id, d]));

  // The chain from the hero's place out to the map place: [deepest detour, ..., top detour, slot].
  const chain = [];
  for (let id = hero.detourId; id !== null && id !== undefined; id = byId.get(id)?.parent_id ?? null) {
    chain.push({ detour: byId.get(id) });
  }
  chain.push({ slot: hero.locationSlot });
  const holdsHero = (node) => chain.some((c) => (node.slot ? c.slot === node.slot : c.detour?.id === node.detour?.id));
  const dirWord = (dir) => t(lang, `map.dir.${dir}`);
  const label = (name, node, visited = true) => `${holdsHero(node) ? '* ' : ''}${clip(name)}${visited ? '' : ' ?'}`;
  const lines = [t(lang, 'map.north')];

  if (world || up >= chain.length) {
    const cells = SKELETON.locations.map((l) => ({
      x: l.cell[0],
      y: l.cell[1],
      slot: l.slot,
      label: label(placeName(l.slot), { slot: l.slot }),
    }));
    const roads = [];
    for (const l of SKELETON.locations) {
      for (const exit of l.exits) {
        if (l.slot < exit) roads.push([cells.find((c) => c.slot === l.slot), cells.find((c) => c.slot === exit)]);
      }
    }
    lines.push(drawGrid(cells, roads), '', t(lang, 'map.title.world'));
    const here = SKELETON.locations.find((l) => l.slot === hero.locationSlot);
    lines.push(t(lang, 'map.here', { name: placeName(here.slot) }));
    lines.push(
      t(lang, 'map.roads', {
        list: here.exits.map((e) => `${dirWord(roadDirection(here.slot, e))}: ${placeName(e)}`).join(', '),
      }),
    );
  } else {
    const frame = chain[up];
    const center = frame.slot
      ? { name: placeName(frame.slot), node: { slot: frame.slot } }
      : { name: frame.detour.name, node: { detour: frame.detour } };
    const children = frame.slot
      ? detours.filter((d) => d.base_slot === frame.slot && d.parent_id === null)
      : detours.filter((d) => d.parent_id === frame.detour.id);
    const placed = children
      .filter((d) => d.dir)
      .sort((a, b) => DIRECTION_KEYS.indexOf(a.dir) - DIRECTION_KEYS.indexOf(b.dir));
    const middle = { x: 0, y: 0, label: label(center.name, center.node) };
    const cells = [
      middle,
      ...placed.map((d) => ({
        x: DIRECTIONS[d.dir][0],
        y: DIRECTIONS[d.dir][1],
        label: label(d.name, { detour: d }, d.visited_at !== null),
      })),
    ];
    lines.push(
      drawGrid(
        cells,
        cells.slice(1).map((c) => [middle, c]),
      ),
      '',
      t(lang, 'map.title.place', { name: center.name }),
    );
    for (const d of placed) {
      lines.push(`  ${dirWord(d.dir)}: ${d.name}${d.visited_at === null ? ` (${t(lang, 'map.notVisited')})` : ''}`);
    }
    const lost = children.filter((d) => !d.dir);
    if (lost.length) lines.push(t(lang, 'map.noDir', { list: lost.map((d) => d.name).join(', ') }));
    if (frame.slot) {
      const here = SKELETON.locations.find((l) => l.slot === frame.slot);
      lines.push(
        t(lang, 'map.roads', {
          list: here.exits.map((e) => `${dirWord(roadDirection(here.slot, e))}: ${placeName(e)}`).join(', '),
        }),
      );
    } else {
      const parent =
        frame.detour.parent_id === null ? placeName(frame.detour.base_slot) : byId.get(frame.detour.parent_id).name;
      lines.push(t(lang, 'map.out', { name: parent }));
    }
  }
  lines.push(t(lang, 'map.legend'));
  return lines.join('\n');
}
