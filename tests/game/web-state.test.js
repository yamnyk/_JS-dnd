import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webState, webStrings } from '../../game/web-state.js';
import { enterDetour } from '../../game/detours.js';
import { inventNpc } from '../../game/improv-npcs.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld } from '../../game/world.js';
import { setLanguage } from '../../game/i18n.js';
import { knockOut } from '../../game/knockouts.js';
import { startFight } from '../../game/fights.js';
import { freshDb } from './helpers.js';
import { SETTING, goodWorld } from './world-fixtures.js';
import en from '../../game/locales/en.js';
import uk from '../../game/locales/uk.js';

const HERO = { name: 'Bilbo', race: 'hobbit', heroClass: 'rogue', scores: [8, 15, 14, 8, 8, 15] };

function ready({ language } = {}) {
  const db = freshDb();
  const saveId = createSave(db, {});
  createHeroFromChoices(db, saveId, HERO);
  if (language) setLanguage(db, saveId, language);
  setSetting(db, saveId, SETTING);
  fillWorld(db, saveId, goodWorld());
  return { db, saveId };
}

test('an empty database, a save without a hero, and a hero without a world each say so', () => {
  const db = freshDb();
  assert.equal(webState(db).stage, 'no-save');
  const saveId = createSave(db, {});
  assert.equal(webState(db).stage, 'no-hero');
  createHeroFromChoices(db, saveId, HERO);
  const state = webState(db);
  assert.equal(state.stage, 'no-world');
  assert.equal(state.hero.name, 'Bilbo');
  assert.equal(state.map, undefined);
});

test('a ready save gives the hero, stamina, place, map, people, and tasks', () => {
  const { db, saveId } = ready();
  const state = webState(db);
  assert.equal(state.stage, 'play');
  assert.equal(state.hero.name, 'Bilbo');
  assert.equal(state.hero.hp, state.hero.maxHp);
  assert.deepEqual(
    state.hero.abilities.map((a) => a.key),
    ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'],
  );
  assert.equal(state.hero.heroClass, 'Rogue');
  assert.equal(state.location.name, 'Place 1');
  assert.equal(state.location.detour, false);
  assert.ok(state.map.world.cells.length === 6);
  assert.equal(state.fight, null);
  assert.deepEqual(state.tasks, []);
  assert.ok(state.stamina.left >= 0 && state.stamina.left <= 100);
  assert.equal(state.people.length, 1, 'the mentor at the start');
  assert.ok(state.people.every((p) => p.name && p.description));
});

test('off the map the real people are out of reach and the invented ones show', () => {
  const { db, saveId } = ready();
  enterDetour(db, saveId, { name: 'Old Mill', description: 'Loud.', dir: 'w' });
  inventNpc(db, saveId, { name: 'Miller Tam', description: 'Dusty and kind.', voice: 'Slow and warm.' });
  const state = webState(db);
  assert.equal(state.location.name, 'Old Mill');
  assert.equal(state.location.detour, true);
  assert.deepEqual(
    state.people.map((p) => p.name),
    ['Miller Tam'],
  );
});

test('a knocked out person is marked, and the final boss is never listed', () => {
  const { db, saveId } = ready();
  knockOut(db, saveId, 'N1');
  const [mentor] = webState(db).people;
  assert.equal(mentor.knockedOut, true);
  db.prepare("UPDATE heroes SET location_slot = 'L6' WHERE save_id = ?").run(saveId);
  const names = webState(db).people.map((p) => p.name);
  assert.equal(names.length, 1, 'the captain only, not the boss');
});

test('an open fight shows the enemy with its health and armor', () => {
  const { db, saveId } = ready();
  const fightId = startFight(db, saveId, { triggerReason: 'test' });
  db.prepare(
    "UPDATE fights SET enemy_name = 'Wolf', enemy_tier = 'minion', enemy_hp = 7, enemy_hp_max = 9, enemy_ac = 12, hero_hp = 8, hero_hp_max = 8, round = 2 WHERE id = ?",
  ).run(fightId);
  const { fight } = webState(db);
  assert.equal(fight.round, 2);
  assert.deepEqual(fight.enemy, { name: 'Wolf', tier: 'minion', hp: 7, hpMax: 9, ac: 12 });
});

test('the page words follow the save language and every web string exists in both languages', () => {
  const { db } = ready({ language: 'uk' });
  const state = webState(db);
  assert.equal(state.language, 'uk');
  assert.equal(state.strings['web.hero'], uk['web.hero']);
  assert.equal(state.hero.heroClass, 'плут');
  const keys = Object.keys(en).filter((k) => k.startsWith('web.'));
  assert.ok(keys.length > 30);
  assert.deepEqual(Object.keys(webStrings('uk')).sort(), keys.sort());
  assert.notEqual(webStrings('uk')['web.hero'], webStrings('en')['web.hero']);
});

test('reading a snapshot writes nothing', () => {
  const { db } = ready();
  const before = db.prepare('PRAGMA data_version').get().data_version;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const counts = () => tables.map(({ name }) => db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n);
  const rows = counts();
  webState(db);
  webState(db);
  assert.deepEqual(counts(), rows);
  assert.equal(db.prepare('PRAGMA data_version').get().data_version, before);
});
