import { SKELETON } from '../world/skeleton.js';
import { currentDetour } from './detours.js';
import { getFightState, openMove } from './fight-state.js';
import { getHero } from './hero.js';
import { abilityMod, abilityTotal } from './hero-stats.js';
import { getHonor } from './honor.js';
import { effectiveLanguage, t } from './i18n.js';
import { npcsHere } from './improv-npcs.js';
import { listItems } from './inventory.js';
import { isKnockedOut } from './knockouts.js';
import en from './locales/en.js';
import uk from './locales/uk.js';
import { mapData } from './map-data.js';
import { ABILITIES, displayName } from './rules.js';
import { listTasks } from './side-tasks.js';
import { currentStamina } from './stamina.js';
import { readVitals } from './vitals.js';
import { worldStatus } from './world-status.js';

// What the web page shows next to the terminal: one JSON snapshot of the save, read from the game database.
// It only reads. It must never write, run player code, or import anything that depends on the sealed dice files
// (game/dice.js, game/rolls.js): tests/web/state.test.js pins that, like the play hook's tamper test.
//
// Words reach the page as the plain `web.*` strings of the save's language; the few that need a plural or a
// computed number are made here with the translator.
const CATALOGS = { en, uk };
const MAX_LIST = 50;

export function webStrings(lang) {
  const out = {};
  for (const [key, value] of Object.entries(en)) {
    if (!key.startsWith('web.') || typeof value !== 'string') continue;
    out[key] = CATALOGS[lang]?.[key] ?? value;
  }
  return out;
}

function resetText(resetsAt, nowMs, lang) {
  const minutes = Math.max(0, Math.round((resetsAt * 1000 - nowMs) / 60000));
  return t(lang, 'stamina.duration', {
    hours: Math.floor(minutes / 60),
    minutes: String(minutes % 60).padStart(2, '0'),
  });
}

function peopleHere(db, saveId, hero) {
  const people = [];
  // The real people are out of reach while the hero is off the map. The final boss is not listed: they are not
  // someone the hero has met.
  if (hero.detourId === null) {
    for (const spot of SKELETON.npcs.filter((n) => n.location === hero.locationSlot && n.role !== 'boss')) {
      const row = db
        .prepare('SELECT name, description FROM world_npcs WHERE save_id = ? AND slot = ?')
        .get(saveId, spot.slot);
      if (row)
        people.push({ name: row.name, description: row.description, knockedOut: isKnockedOut(db, saveId, spot.slot) });
    }
  }
  for (const npc of npcsHere(db, saveId))
    people.push({ name: npc.name, description: npc.description, knockedOut: false });
  return people.slice(0, MAX_LIST);
}

function placeText(db, saveId, hero) {
  const place = db
    .prepare('SELECT name, description FROM world_locations WHERE save_id = ? AND slot = ?')
    .get(saveId, hero.locationSlot);
  const detour = currentDetour(db, saveId);
  return {
    name: detour ? detour.name : place.name,
    description: detour ? detour.description : place.description,
    place: place.name,
    detour: Boolean(detour),
  };
}

export function webState(db, { nowMs = Date.now() } = {}) {
  const save = db.prepare('SELECT id FROM saves ORDER BY id LIMIT 1').get();
  if (!save) return { stage: 'no-save', language: 'en', strings: webStrings('en') };
  const lang = effectiveLanguage(db, save.id);
  const base = { language: lang, strings: webStrings(lang) };
  const hero = getHero(db, save.id);
  if (!hero) return { ...base, stage: 'no-hero' };

  const vitals = readVitals(db, save.id, nowMs);
  const stamina = currentStamina(db, save.id, nowMs);
  const items = listItems(db, save.id);
  const state = {
    ...base,
    stage: worldStatus(db, save.id).complete ? 'play' : 'no-world',
    hero: {
      name: hero.name,
      race: displayName('race', hero.race, lang),
      heroClass: displayName('class', hero.heroClass, lang),
      level: hero.level,
      hp: vitals.hp,
      maxHp: vitals.maxHp,
      gold: vitals.gold,
      honor: getHonor(db, save.id),
      abilities: ABILITIES.map((key) => {
        const total = abilityTotal(hero, key);
        return { key, total, mod: abilityMod(total) };
      }),
      items: items.slice(0, MAX_LIST).map((item) => item.name),
      itemsText: t(lang, 'hero.items', { count: items.length }),
    },
    stamina: {
      left: Math.round(100 - stamina.usedPercent),
      band: stamina.band,
      estimated: stamina.estimated,
      reset: resetText(stamina.resetsAt, nowMs, lang),
    },
  };
  if (state.stage !== 'play') return state;

  const fight = getFightState(db, save.id);
  const move = openMove(db, save.id);
  return {
    ...state,
    location: placeText(db, save.id, hero),
    map: mapData(db, save.id),
    fight: fight && {
      round: fight.round,
      status: fight.status,
      hero: fight.hero,
      enemy: fight.enemy,
    },
    move: move && {
      title: move.title,
      kind: move.kind,
      tier: move.tier,
      attemptsLeft: move.attemptsLeft,
      file: move.file,
    },
    people: peopleHere(db, save.id, hero),
    tasks: listTasks(db, save.id)
      .slice(0, MAX_LIST)
      .map(({ id, kind, title, brief, place, giver, tier, attemptsLeft, file }) => ({
        id,
        kind,
        title,
        brief,
        place,
        giver,
        ...(kind === 'js' ? { tier, attemptsLeft, file } : {}),
      })),
  };
}
