import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SKELETON } from '../../world/skeleton.js';
import { mapData } from '../../game/map-data.js';
import { renderMap } from '../../game/map.js';
import { enterDetour, leaveDetour, revealDetour } from '../../game/detours.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld, go } from '../../game/world.js';
import { freshDb } from './helpers.js';
import { SETTING, goodWorld } from './world-fixtures.js';

function ready() {
  const db = freshDb();
  const saveId = createSave(db, {});
  createHeroFromChoices(db, saveId, {
    name: 'Bilbo',
    race: 'hobbit',
    heroClass: 'rogue',
    scores: [8, 15, 14, 8, 8, 15],
  });
  setSetting(db, saveId, SETTING);
  fillWorld(db, saveId, goodWorld());
  return { db, saveId };
}

test('there is no map until there is a hero and a finished world', () => {
  const db = freshDb();
  const saveId = createSave(db, {});
  assert.equal(mapData(db, saveId), null);
  createHeroFromChoices(db, saveId, {
    name: 'Bilbo',
    race: 'hobbit',
    heroClass: 'rogue',
    scores: [8, 15, 14, 8, 8, 15],
  });
  assert.equal(mapData(db, saveId), null);
});

test('the whole land is the six fixed places at their cells with every road once, and marks the hero', () => {
  const { db, saveId } = ready();
  const { world, hero } = mapData(db, saveId);
  assert.equal(world.cells.length, SKELETON.locations.length);
  for (const place of SKELETON.locations) {
    const cell = world.cells.find((c) => c.id === place.slot);
    assert.deepEqual([cell.x, cell.y], place.cell);
    assert.equal(cell.hero, place.slot === 'L1');
  }
  const exits = SKELETON.locations.reduce((sum, l) => sum + l.exits.length, 0);
  assert.equal(world.roads.length, exits / 2);
  assert.ok(world.roads.every((road) => road.dir));
  assert.deepEqual(hero, { slot: 'L1', detourId: null, chain: ['L1'] });
});

test('the local frame lists the places inside with their directions, visited or only revealed', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Main Square', description: 'Busy.', dir: 'n' });
  leaveDetour(db, saveId);
  revealDetour(db, saveId, { name: 'Castle Entrance', description: 'Gate.', dir: 'se' });
  const [frame] = mapData(db, saveId).frames;
  assert.equal(frame.kind, 'place');
  assert.equal(frame.name, 'Place 1');
  assert.deepEqual(
    frame.children.map((c) => [c.name, c.dir, c.x, c.y, c.visited]),
    [
      ['Main Square', 'n', 0, -1, true],
      ['Castle Entrance', 'se', 1, 1, false],
    ],
  );
  assert.deepEqual(
    frame.roads.map((r) => [r.name, r.dir]),
    [
      ['Place 2', 'ne'],
      ['Place 3', 'w'],
      ['Place 4', 's'],
    ],
  );
});

test('in nested detours the frames run from the deepest place out to the map place, and the hero is in each', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Main Square', description: 'Busy.', dir: 'n' });
  enterDetour(db, saveId, { name: 'Treehouse', description: 'High.', dir: 'e' });
  const data = mapData(db, saveId);
  assert.deepEqual(
    data.frames.map((f) => [f.kind, f.name]),
    [
      ['detour', 'Treehouse'],
      ['detour', 'Main Square'],
      ['place', 'Place 1'],
    ],
  );
  assert.equal(data.frames[0].out, 'Main Square');
  assert.equal(data.frames[1].out, 'Place 1');
  assert.equal(data.frames[1].children[0].hero, true);
  assert.equal(data.frames[2].children[0].hero, true);
  assert.equal(data.world.cells.find((c) => c.id === 'L1').hero, true);
  assert.equal(data.hero.chain.length, 3);
});

test('an older place without a direction is listed as lost, not drawn', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Old Mill', description: 'Loud.', dir: 'w' });
  leaveDetour(db, saveId);
  db.prepare("UPDATE detours SET dir = NULL WHERE name = 'Old Mill'").run();
  const [frame] = mapData(db, saveId).frames;
  assert.deepEqual(frame.children, []);
  assert.deepEqual(frame.lost, ['Old Mill']);
});

test('the data agrees with the text map: the same places, in the same order, with the same marks', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Main Square', description: 'Busy.', dir: 'n' });
  leaveDetour(db, saveId);
  revealDetour(db, saveId, { name: 'Castle Entrance', description: 'Gate.', dir: 'se' });
  go(db, saveId, 'ne');
  const text = renderMap(db, saveId, { world: true });
  const data = mapData(db, saveId);
  for (const cell of data.world.cells) {
    const mark = cell.hero ? '* ' : '';
    assert.ok(text.includes(`│ ${mark}${cell.name}`), `${cell.name} (${mark || 'no mark'}) is in the text map`);
  }
  const local = renderMap(db, saveId);
  for (const child of data.frames[0].children) {
    const mark = `${child.hero ? '* ' : ''}${child.name}${child.visited ? '' : ' ?'}`;
    assert.ok(local.includes(`│ ${mark}`), `${mark} is in the local text map`);
  }
});

test('the map data module never imports what runs player code or the sealed dice', () => {
  const source = readFileSync(join(process.cwd(), 'game', 'map-data.js'), 'utf8');
  for (const forbidden of ['dice.js', 'rolls.js', 'side-quests', 'quest-runner', 'child-check', 'moves.js'])
    assert.ok(!source.includes(forbidden), forbidden);
});
