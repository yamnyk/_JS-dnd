import { SKELETON } from '../world/skeleton.js';
import { DIRECTIONS, DIRECTION_KEYS, roadDirection } from './compass.js';
import { getHero } from './hero.js';
import { worldStatus } from './world-status.js';

// The map as data, for the web page to draw. It is the same picture game/map.js draws as text, from the same
// sources: the six fixed places and their roads from world/skeleton.js, the invented places from the detours table.
// Node ids are the ones travel_log uses: 'L1' for a map place, 'D<id>' for an invented one.
//
// frames[0] is the place the hero stands in with the places inside it (what `map` shows), frames[1] is one level
// out (`map up`), and so on to the map place. `world` is the whole land (`map world`). Reads only, and imports
// nothing that runs player code or depends on the sealed dice files. Null until there is a hero and a world.
export function mapData(db, saveId) {
  const hero = getHero(db, saveId);
  if (!hero || !worldStatus(db, saveId).complete) return null;

  const placeName = (slot) =>
    db.prepare('SELECT name FROM world_locations WHERE save_id = ? AND slot = ?').get(saveId, slot).name;
  const detours = db.prepare('SELECT * FROM detours WHERE save_id = ? ORDER BY id').all(saveId);
  const byId = new Map(detours.map((d) => [d.id, d]));

  // The chain from the hero's place out to the map place: deepest detour first, the map place last.
  const chain = [];
  for (let id = hero.detourId; id !== null && id !== undefined; id = byId.get(id)?.parent_id ?? null) {
    chain.push({ id: `D${id}`, detour: byId.get(id) });
  }
  chain.push({ id: hero.locationSlot, slot: hero.locationSlot });
  const holdsHero = (id) => chain.some((c) => c.id === id);

  const world = {
    cells: SKELETON.locations.map((l) => ({
      id: l.slot,
      name: placeName(l.slot),
      x: l.cell[0],
      y: l.cell[1],
      hero: holdsHero(l.slot),
    })),
    roads: SKELETON.locations.flatMap((l) =>
      l.exits
        .filter((exit) => l.slot < exit)
        .map((exit) => ({ from: l.slot, to: exit, dir: roadDirection(l.slot, exit) })),
    ),
  };

  const frames = chain.map((frame) => {
    const isPlace = Boolean(frame.slot);
    const children = isPlace
      ? detours.filter((d) => d.base_slot === frame.slot && d.parent_id === null)
      : detours.filter((d) => d.parent_id === frame.detour.id);
    const placed = children
      .filter((d) => d.dir)
      .sort((a, b) => DIRECTION_KEYS.indexOf(a.dir) - DIRECTION_KEYS.indexOf(b.dir));
    const out = {
      id: frame.id,
      kind: isPlace ? 'place' : 'detour',
      name: isPlace ? placeName(frame.slot) : frame.detour.name,
      children: placed.map((d) => ({
        id: `D${d.id}`,
        name: d.name,
        dir: d.dir,
        x: DIRECTIONS[d.dir][0],
        y: DIRECTIONS[d.dir][1],
        visited: d.visited_at !== null,
        hero: holdsHero(`D${d.id}`),
      })),
      lost: children.filter((d) => !d.dir).map((d) => d.name),
    };
    if (isPlace) {
      const here = SKELETON.locations.find((l) => l.slot === frame.slot);
      out.roads = here.exits.map((slot) => ({ id: slot, name: placeName(slot), dir: roadDirection(here.slot, slot) }));
    } else {
      const parentId = frame.detour.parent_id;
      out.out = parentId === null ? placeName(frame.detour.base_slot) : byId.get(parentId).name;
    }
    return out;
  });

  return { hero: { slot: hero.locationSlot, detourId: hero.detourId, chain: chain.map((c) => c.id) }, world, frames };
}
