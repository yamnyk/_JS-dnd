import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOX,
  band,
  clip,
  fill,
  layoutFrame,
  layoutGrid,
  layoutWorld,
  percent,
  signed,
} from '../../web/public/model.js';
import { mapData } from '../../game/map-data.js';
import { enterDetour, leaveDetour, revealDetour } from '../../game/detours.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld } from '../../game/world.js';
import { freshDb } from '../game/helpers.js';
import { SETTING, goodWorld } from '../game/world-fixtures.js';

test('fill puts values in {placeholders} and leaves unknown ones alone', () => {
  assert.equal(fill('Level {level} of {max}', { level: 3 }), 'Level 3 of {max}');
  assert.equal(fill(undefined), '');
  assert.equal(fill('{a}{a}', { a: 0 }), '00');
});

test('bars are whole percents from 0 to 100, with the status line colour cut', () => {
  assert.equal(percent(5, 10), 50);
  assert.equal(percent(-3, 10), 0);
  assert.equal(percent(30, 10), 100);
  assert.equal(percent(1, 0), 0);
  assert.deepEqual([100, 60, 59, 40, 39, 0].map(band), ['good', 'good', 'warn', 'warn', 'bad', 'bad']);
  assert.deepEqual([3, 0, -2].map(signed), ['+3', '+0', '-2']);
});

test('long names are shortened like the text map', () => {
  assert.equal(clip('Short'), 'Short');
  assert.equal(clip('A'.repeat(30)), `${'A'.repeat(17)}.`);
  assert.equal(clip('A'.repeat(18)), 'A'.repeat(18));
});

test('the grid puts north up, west left, and joins boxes by their centres', () => {
  const grid = layoutGrid(
    [
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 0, y: -1 },
      { id: 'c', x: 1, y: 0 },
    ],
    [
      { from: 'a', to: 'b' },
      { from: 'a', to: 'c' },
      { from: 'a', to: 'missing' },
    ],
  );
  const at = (id) => grid.boxes.find((b) => b.id === id);
  assert.ok(at('b').py < at('a').py, 'north is above');
  assert.ok(at('c').px > at('a').px, 'east is to the right');
  assert.equal(at('b').px, at('a').px);
  assert.equal(grid.lines.length, 2, 'a road to nowhere is dropped');
  assert.equal(grid.width, BOX.pad * 2 + 2 * BOX.w + BOX.gapX);
  assert.equal(grid.height, BOX.pad * 2 + 2 * BOX.h + BOX.gapY);
  assert.deepEqual(layoutGrid([], []), { width: 0, height: 0, boxes: [], lines: [] });
});

test('the map of a real save lays out: the whole land has six boxes and every road, a frame has its places', () => {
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
  enterDetour(db, saveId, { name: 'Main Square', description: 'Busy.', dir: 'n' });
  leaveDetour(db, saveId);
  revealDetour(db, saveId, { name: 'Castle Entrance', description: 'Gate.', dir: 'se' });
  const data = mapData(db, saveId);
  const world = layoutWorld(data.world);
  assert.equal(world.boxes.length, 6);
  assert.equal(world.lines.length, data.world.roads.length);
  assert.equal(world.boxes.filter((b) => b.hero).length, 1);
  const frame = layoutFrame(data.frames[0], data.hero.chain);
  assert.deepEqual(
    frame.boxes.map((b) => [b.name, b.hero, b.visited]),
    [
      ['Place 1', true, true],
      ['Main Square', false, true],
      ['Castle Entrance', false, false],
    ],
  );
  const [centre, north, southeast] = frame.boxes;
  assert.ok(north.py < centre.py && southeast.py > centre.py && southeast.px > centre.px);
});
