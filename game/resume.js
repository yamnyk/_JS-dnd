import { getHero } from './hero.js';
import { getHonor } from './honor.js';
import { worldStatus, getSetting, look } from './world.js';
import { getProgress } from './quests.js';
import { QUESTS } from '../quests/index.js';
import { ladderStatus } from '../quests/curriculum.js';
import { getFightState, openMove } from './fight-state.js';
import { jsPractice } from './js-practice.js';
import { currentStamina } from './stamina.js';
import { readVitals } from './vitals.js';
import { countItems } from './inventory.js';
import { openTasksSummary } from './side-tasks.js';
import { displayName } from './rules.js';
import { effectiveLanguage, getLanguage, packFor } from './i18n.js';

// Counts, the rung to play, and the ids open now. The long lists of every solved and unsolved id are left out:
// this is paid again after every compaction.
function questsPart(progress) {
  const rungOf = (id) => QUESTS.find((q) => q.id === id).rung;
  return {
    solved: progress.solved.length,
    total: progress.total,
    rung: progress.open.length ? Math.min(...progress.open.map(rungOf)) : null,
    open: progress.open,
    rungs: progress.rungs,
    ladderComplete: ladderStatus().complete,
  };
}

// Everything the Master needs to pick a game back up, in one read. It never writes, and it uses only
// modules that do not depend on the sealed dice files, so the play hook can run when they are broken.
// The `resume` command, the line after a compaction, and the per-prompt line all come from here.
export function resumeState(db, saveId) {
  const lang = effectiveLanguage(db, saveId);
  const found = getHero(db, saveId);
  const hero = found
    ? {
        ...found,
        raceDisplay: displayName('race', found.race, lang),
        classDisplay: displayName('class', found.heroClass, lang),
      }
    : null;
  const world = worldStatus(db, saveId);
  const { band, collapsed, mental, hours } = currentStamina(db, saveId);
  return {
    hero,
    world,
    setting: getSetting(db, saveId),
    here: hero && world.complete ? look(db, saveId) : null,
    quests: questsPart(getProgress(db, saveId)),
    tasks: openTasksSummary(db, saveId),
    fight: getFightState(db, saveId),
    // The open advanced move or gated action, with the attempts left, and how long ago a JS task was offered.
    move: openMove(db, saveId),
    js: jsPractice(db, saveId),
    honor: getHonor(db, saveId),
    stamina: { band, collapsed, mental, ...(collapsed ? { hours } : {}) },
    vitals: found ? { ...readVitals(db, saveId), items: countItems(db, saveId) } : null,
    language: getLanguage(db, saveId),
    pack: packFor(lang),
  };
}

// One short line per player prompt, so the Master does not spend a tool call to recheck the basics.
// Null until the hero and the world exist.
export function stateLine(db, saveId) {
  const { hero, here, quests, tasks, fight, move, js, honor, stamina, vitals } = resumeState(db, saveId);
  if (!hero || !here) return null;
  // The labels are English in every language: the Master reads this line, the player never does.
  const parts = [
    here.detour
      ? `at ${here.detour.name} (detour near ${here.location.slot})`
      : `at ${here.location.name} (${here.location.slot})`,
    `HP ${vitals.hp}/${vitals.maxHp}`,
    `${vitals.gold} gold`,
    // The rung to play, or why there is nothing to play: the road is unfinished, or everything is solved.
    `quests ${quests.solved}/${quests.total}, ${
      quests.rung !== null
        ? `rung ${quests.rung}`
        : quests.ladderComplete
          ? 'all solved'
          : 'road ahead still being built'
    }`,
    ...(tasks.open ? [`${tasks.open} open errands`] : []),
    fight
      ? `fight: hero ${fight.hero.hp}/${fight.hero.hpMax} HP vs ${fight.enemy.name} ${fight.enemy.hp}/${fight.enemy.hpMax} HP`
      : 'no fight',
    ...(move
      ? [
          `${move.kind === 'combat' ? 'move' : 'gated action'} ${move.moveId} open, tier ${move.tier}, ${move.attemptsLeft} tries left`,
        ]
      : []),
    ...(js ? [`JS last offered ${js.since} prompts ago${js.overdue ? ': JS overdue, offer a JS task' : ''}`] : []),
    `stamina ${stamina.collapsed ? `collapsed for ${stamina.hours}h` : stamina.band}`,
    `honor ${honor}`,
  ];
  return `[game] ${parts.join(' | ')}`;
}
