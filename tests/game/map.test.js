import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SKELETON } from '../../world/skeleton.js';
import { DIRECTIONS, opposite, parseDirection, roadDirection } from '../../game/compass.js';
import { renderMap } from '../../game/map.js';
import { enterDetour, leaveDetour, revealDetour } from '../../game/detours.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld, go, look } from '../../game/world.js';
import { setLanguage } from '../../game/i18n.js';
import { freshDb } from './helpers.js';
import { SETTING, goodWorld } from './world-fixtures.js';

function ready({ language } = {}) {
  const db = freshDb();
  const saveId = createSave(db, {});
  createHeroFromChoices(db, saveId, {
    name: 'Bilbo',
    race: 'hobbit',
    heroClass: 'rogue',
    scores: [8, 15, 14, 8, 8, 15],
  });
  if (language) setLanguage(db, saveId, language);
  setSetting(db, saveId, SETTING);
  fillWorld(db, saveId, goodWorld());
  return { db, saveId };
}

test('the spine layout is fixed: every road is one compass step both ways, no shared cells or directions', () => {
  const cells = new Set();
  for (const place of SKELETON.locations) {
    assert.ok(Array.isArray(place.cell) && place.cell.length === 2, place.slot);
    cells.add(place.cell.join(','));
    const dirs = place.exits.map((exit) => roadDirection(place.slot, exit));
    assert.ok(dirs.every(Boolean), `${place.slot} has a road that is not one step`);
    assert.equal(new Set(dirs).size, dirs.length, `${place.slot} uses a direction twice`);
    for (const exit of place.exits)
      assert.equal(roadDirection(exit, place.slot), opposite(roadDirection(place.slot, exit)));
  }
  assert.equal(cells.size, SKELETON.locations.length);
  assert.equal(Object.keys(DIRECTIONS).length, 8);
  assert.deepEqual(['n', 'North', 'north-east', 'NW', 'south west', 'up'].map(parseDirection), [
    'n',
    'n',
    'ne',
    'nw',
    'sw',
    null,
  ]);
});

test('go takes a compass direction, and look gives every exit its direction', () => {
  const { db, saveId } = ready();
  assert.deepEqual(
    look(db, saveId).exits.map((e) => e.dir),
    ['ne', 'w', 's'],
  );
  assert.equal(go(db, saveId, 'northeast').location.slot, 'L2');
  assert.equal(go(db, saveId, 's').location.slot, 'L5');
  assert.throws(() => go(db, saveId, 'east'), /not an exit/);
});

test('the default map is the place the hero stands in, with the places inside it in their directions', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Main Square', description: 'Busy.', dir: 'n' });
  leaveDetour(db, saveId);
  revealDetour(db, saveId, { name: 'Castle Entrance', description: 'Gate.', dir: 'se' });
  const map = renderMap(db, saveId);
  const lines = map.split('\n');
  assert.equal(lines[0], 'N ^');
  assert.match(map, /│ \* Place 1 +│/);
  assert.match(map, /│ Main Square +│/);
  assert.match(map, /│ Castle Entrance \? +│/);
  // North is above the hero's box, south-east below and to the right.
  const row = (text) => lines.findIndex((l) => l.includes(text));
  assert.ok(row('Main Square') < row('* Place 1') && row('* Place 1') < row('Castle Entrance'));
  assert.ok(lines[row('Castle Entrance')].indexOf('Castle') > lines[row('* Place 1')].indexOf('Place 1'));
  assert.match(map, /\n {2}north: Main Square\n {2}southeast: Castle Entrance \(not visited yet\)\n/);
  assert.match(map, /Roads: northeast: Place 2, west: Place 3, south: Place 4\./);
  assert.match(map, /map up/);
});

test('map up zooms out one level at a time, and past the map place it shows the whole land', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Main Square', description: 'Busy.', dir: 'n' });
  enterDetour(db, saveId, { name: 'Treehouse', description: 'High.', dir: 'e' });
  const here = renderMap(db, saveId);
  assert.match(here, /Map of Treehouse\./);
  assert.match(here, /The way out leads to Main Square\./);
  const one = renderMap(db, saveId, { up: 1 });
  assert.match(one, /Map of Main Square\./);
  assert.match(one, /│ \* Main Square +│/);
  assert.match(one, /│ \* Treehouse +│/);
  const two = renderMap(db, saveId, { up: 2 });
  assert.match(two, /│ \* Main Square +│/);
  assert.match(two, /│ \* Place 1 +│/);
  const world = renderMap(db, saveId, { up: 9 });
  assert.equal(world, renderMap(db, saveId, { world: true }));
  for (let n = 1; n <= 6; n++) assert.match(world, new RegExp(`Place ${n}`));
  assert.doesNotMatch(world, /Treehouse/);
  assert.match(world, /│───│ \* Place 1 +│/);
});

test('places nobody has visited or revealed are not drawn, and an older place without a direction is listed', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Old Mill', description: 'Loud.', dir: 'w' });
  leaveDetour(db, saveId);
  db.prepare("UPDATE detours SET dir = NULL WHERE name = 'Old Mill'").run();
  const map = renderMap(db, saveId);
  assert.doesNotMatch(map, /│ Old Mill/);
  assert.match(map, /direction not known yet: Old Mill\./);
  const other = ready();
  assert.doesNotMatch(renderMap(other.db, other.saveId), /Old Mill/);
});

test('the map speaks the language of the save and keeps place names as they are', () => {
  const { db, saveId } = ready({ language: 'uk' });
  enterDetour(db, saveId, { name: 'Площа', description: 'Гамірна.', dir: 'n' });
  leaveDetour(db, saveId);
  const map = renderMap(db, saveId);
  assert.equal(map.split('\n')[0], 'Пн ^');
  assert.match(map, /│ Площа +│/);
  assert.match(map, /північ: Площа/);
  assert.match(map, /Дороги:/);
  assert.doesNotMatch(map, /Roads|north:|not visited/);
});

test('the map module never imports what runs player code or the sealed dice', () => {
  const source = readFileSync(join(process.cwd(), 'game', 'map.js'), 'utf8');
  assert.equal(/from '\.\/(side-quests|move-runner|child-check|dice|rolls|moves)\.js'/.test(source), false);
});
