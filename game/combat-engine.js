import { inTransaction } from './db.js';
import { getHero } from './hero.js';
import { worldStatus } from './world-status.js';
import { startFight, logFightStep, endFight } from './fights.js';
import { openFight, stateOf, getFightState } from './fight-state.js';
import { applyHonorRule } from './honor-rules.js';
import { abilityMod, heroStats, ENEMY_TIERS, attackRoll, damageRoll, initiativeRoll } from './combat.js';
import { getQuest } from '../quests/index.js';
import { SKELETON } from '../world/skeleton.js';
import { knockOut, requireAwake } from './knockouts.js';
import { getProgress } from './quests.js';
import { BOSS_SLOT, endingStatus, bossBlocker } from './ending.js';
import { QUESTS } from '../quests/index.js';
import { syncHp, setHp, fullHeal } from './vitals.js';
import { grantItem } from './inventory.js';
import { needMapMessage } from './detours.js';
import { effectiveLanguage } from './i18n.js';
import { checkName, findByName } from './improv.js';

// Re-exported so the fight engine stays the one place callers import fights from.
export { openFight, getFightState };

const WARNINGS_BEFORE_FIGHT = 2;
const now = () => new Date().toISOString();

export function warnNpc(db, saveId, npcSlot, reason = null) {
  const slot = String(npcSlot ?? '')
    .trim()
    .toUpperCase();
  if (!SKELETON.npcs.some((n) => n.slot === slot)) throw new Error(`Unknown NPC "${npcSlot}".`);
  requireAwake(db, saveId, slot);
  return inTransaction(db, () => {
    db.prepare(
      `INSERT INTO npc_warnings (save_id, npc_slot, count, last_reason, updated_at) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT (save_id, npc_slot) DO UPDATE SET count = count + 1, last_reason = excluded.last_reason, updated_at = excluded.updated_at`,
    ).run(saveId, slot, reason, now());
    const { count } = db.prepare('SELECT count FROM npc_warnings WHERE save_id = ? AND npc_slot = ?').get(saveId, slot);
    return { warnings: count, mayFight: count > WARNINGS_BEFORE_FIGHT };
  });
}

// Only the enemy's answer to the hero's turn. Returns true when the hero is knocked out.
function enemyTurn(db, saveId, fight, hero, rng, modifiers) {
  const tier = ENEMY_TIERS[fight.enemy_tier];
  const { ac } = heroStats(hero, modifiers);
  const attack = attackRoll(db, saveId, tier.attack, ac, rng, `${fight.enemy_name} attack`);
  const detail = `${fight.enemy_name} misses (${attack.total} vs AC ${ac})`;
  let heroHp = fight.hero_hp;
  logFightStep(db, fight.id, { actor: 'enemy', action: 'attack', rollId: attack.rollId, detail });
  if (attack.hit) {
    const dmg = damageRoll(db, saveId, tier.die, 0, attack.crit, rng, `${fight.enemy_name} damage`);
    heroHp = Math.max(0, heroHp - dmg.damage);
    logFightStep(db, fight.id, {
      actor: 'enemy',
      action: 'damage',
      rollId: dmg.rollId,
      detail: `${fight.enemy_name} hits for ${dmg.damage}${attack.crit ? ' (critical)' : ''}, hero at ${heroHp}`,
    });
  }
  db.prepare('UPDATE fights SET hero_hp = ? WHERE id = ?').run(heroHp, fight.id);
  // The hero's health outlives the fight, so every hit is written to the hero too.
  setHp(db, saveId, heroHp);
  return heroHp === 0;
}

// A fight is over, however it ended: the NPC's warnings start from zero. An improvised enemy has no slot
// and no warnings.
const clearWarnings = (db, fight) => {
  if (fight.npc_slot === null) return;
  db.prepare('DELETE FROM npc_warnings WHERE save_id = ? AND npc_slot = ?').run(fight.save_id, fight.npc_slot);
};

// The name of an enemy the Master made up. It follows the same safety rules as every invented name, and it
// can never be a real person of the story: the real seven have their own rules (warnings, knockouts, the boss).
function improvisedEnemyName(db, saveId, name) {
  const clean = checkName(name, effectiveLanguage(db, saveId), 'Enemy name');
  if (findByName(db.prepare('SELECT name FROM world_npcs WHERE save_id = ?').all(saveId), clean)) {
    throw new Error(`"${clean}" is a real person of the story. Fight them with --npc, or pick another name.`);
  }
  return clean;
}

function finishLoss(db, fight) {
  endFight(db, fight.id, 'lost');
  clearWarnings(db, fight);
  db.prepare('UPDATE heroes SET location_slot = ?, detour_id = NULL WHERE save_id = ?').run(
    SKELETON.start,
    fight.save_id,
  );
  // Waking at the start comes with full health.
  fullHeal(db, fight.save_id);
}

export function beginFight(
  db,
  saveId,
  { npcSlot, improv, tier, aggressor, questId = null, rng, modifiers, quests = QUESTS } = {},
) {
  if (!Object.hasOwn(ENEMY_TIERS, tier))
    throw new Error(`Unknown tier "${tier}". Use one of: ${Object.keys(ENEMY_TIERS).join(', ')}.`);
  if (aggressor !== 'hero' && aggressor !== 'npc')
    throw new Error(`Aggressor must be "hero" or "npc", got "${aggressor}".`);
  if (questId !== null && !getQuest(questId)) throw new Error(`Unknown quest "${questId}".`);
  if (improv && npcSlot !== undefined)
    throw new Error('Fight either a real person (--npc) or an improvised enemy (--improv), not both.');
  if (improv && questId !== null) throw new Error('An improvised fight cannot host a quest.');

  // Everything below reads state, so it all happens under the write lock: a second begin that
  // waited for the first sees the fight the first one made and is refused.
  return inTransaction(db, () => {
    const hero = getHero(db, saveId);
    if (!hero) throw new Error('No hero yet. Create one first.');
    const status = worldStatus(db, saveId);
    if (!status.complete) throw new Error(`The world is not ready yet (missing: ${status.missing.join(', ')}).`);
    // The enemy is either a real person (a slot, with all the rules that come with it) or one the Master made up.
    let slot = null;
    let npc;
    if (improv) {
      npc = { name: improvisedEnemyName(db, saveId, improv.name) };
      if (openFight(db, saveId)) throw new Error('A fight is already in progress.');
    } else {
      if (hero.detourId !== null) throw new Error(needMapMessage('the real people cannot be fought'));
      slot = String(npcSlot ?? '')
        .trim()
        .toUpperCase();
      const spot = SKELETON.npcs.find((n) => n.slot === slot);
      if (!spot || spot.location !== hero.locationSlot) throw new Error(`${npcSlot} is not here.`);
      if (openFight(db, saveId)) throw new Error('A fight is already in progress.');
      if (slot === BOSS_SLOT) {
        const blocker = bossBlocker(db, saveId, quests);
        if (blocker) throw new Error(blocker);
        if (tier !== 'tough') throw new Error('The final boss is always tough.');
      }
      requireAwake(db, saveId, slot);

      if (questId !== null && getProgress(db, saveId).solved.includes(questId)) {
        throw new Error(`Quest "${questId}" is already solved, so it cannot host a fight.`);
      }

      if (aggressor === 'npc' && !questId) {
        const row = db.prepare('SELECT count FROM npc_warnings WHERE save_id = ? AND npc_slot = ?').get(saveId, slot);
        const given = row?.count ?? 0;
        if (given <= WARNINGS_BEFORE_FIGHT) {
          throw new Error(
            `${slot} has only given ${given} warning(s). They need ${WARNINGS_BEFORE_FIGHT + 1} before starting a fight.`,
          );
        }
      }
      npc = db.prepare('SELECT name FROM world_npcs WHERE save_id = ? AND slot = ?').get(saveId, slot);
    }
    const enemy = ENEMY_TIERS[tier];
    // The fight starts from the health the hero has now, after any regeneration.
    const { hp: startHp, maxHp } = syncHp(db, saveId);
    const fightId = startFight(db, saveId, {
      triggerReason: `${aggressor === 'hero' ? 'hero attacked' : 'provoked'} ${npc.name}`,
    });
    db.prepare(
      `UPDATE fights SET aggressor = ?, npc_slot = ?, quest_id = ?, enemy_name = ?, enemy_tier = ?, enemy_hp = ?,
         enemy_hp_max = ?, enemy_ac = ?, hero_hp = ?, hero_hp_max = ? WHERE id = ?`,
    ).run(aggressor, slot, questId, npc.name, tier, enemy.hp, enemy.hp, enemy.ac, startHp, maxHp, fightId);

    const dexMod = abilityMod(hero.abilities.DEX.base + hero.abilities.DEX.traitAdjust);
    const heroInit = initiativeRoll(db, saveId, dexMod, rng, 'hero initiative');
    const enemyInit = initiativeRoll(db, saveId, 0, rng, `${npc.name} initiative`);
    const heroGoesFirst = heroInit.total >= enemyInit.total;
    logFightStep(db, fightId, {
      actor: 'system',
      action: 'initiative',
      rollId: heroInit.rollId,
      detail: `hero ${heroInit.total} vs ${npc.name} ${enemyInit.total}, ${heroGoesFirst ? 'hero' : npc.name} first`,
    });

    if (!heroGoesFirst) {
      const fight = db.prepare('SELECT * FROM fights WHERE id = ?').get(fightId);
      if (enemyTurn(db, saveId, fight, hero, rng, modifiers)) finishLoss(db, fight);
    }
    return stateOf(db, fightId);
  });
}

// While an advanced move is open the fight waits: the player uses their attempts, and the move itself ends the
// turn (a sure hit on a pass, a lost turn when the attempts run out or the move is dropped).
function assertNoOpenMove(db, fight) {
  const move = db.prepare("SELECT id FROM fight_moves WHERE fight_id = ? AND status = 'open'").get(fight.id);
  if (move) {
    throw new Error(
      `Move ${move.id} is still open, so the fight waits. Run: node game/cli.js move check ${move.id}, or give it up with: node game/cli.js move drop ${move.id}.`,
    );
  }
}

export function heroAttack(
  db,
  saveId,
  { rng, sureHit = false, doubleDamage = false, modifiers, quests = QUESTS } = {},
) {
  return inTransaction(db, () => {
    const fight = openFight(db, saveId);
    if (!fight) throw new Error('No fight in progress.');
    assertNoOpenMove(db, fight);
    const hero = getHero(db, saveId);
    const stats = heroStats(hero, modifiers);
    let enemyHp = fight.enemy_hp;
    const attack = attackRoll(db, saveId, stats.attackBonus, fight.enemy_ac, rng, 'hero attack');
    const hit = sureHit || attack.hit;
    logFightStep(db, fight.id, {
      actor: 'hero',
      action: 'attack',
      rollId: attack.rollId,
      detail: hit
        ? `hit (${attack.total} vs AC ${fight.enemy_ac})${sureHit ? ', sure hit' : ''}`
        : `miss (${attack.total} vs AC ${fight.enemy_ac})`,
    });
    if (hit) {
      const dmg = damageRoll(db, saveId, 8, stats.damageMod, attack.crit, rng, 'hero damage');
      const damage = doubleDamage ? dmg.damage * 2 : dmg.damage;
      enemyHp = Math.max(0, enemyHp - damage);
      logFightStep(db, fight.id, {
        actor: 'hero',
        action: 'damage',
        rollId: dmg.rollId,
        detail: `hero deals ${damage}${doubleDamage ? ' (double)' : ''}${attack.crit ? ' (critical)' : ''}, ${fight.enemy_name} at ${enemyHp}`,
      });
    }
    db.prepare('UPDATE fights SET enemy_hp = ? WHERE id = ?').run(enemyHp, fight.id);

    if (enemyHp === 0) {
      endFight(db, fight.id, 'won');
      setHp(db, saveId, fight.hero_hp);
      // Only a real person drops the fight item and is knocked out. What an improvised enemy leaves behind
      // is the Master's call, through the reward commands.
      if (fight.npc_slot !== null) {
        grantItem(db, saveId, { source: 'fight', fightId: fight.id });
        knockOut(db, saveId, fight.npc_slot);
      }
      clearWarnings(db, fight);
      const kind = fight.aggressor === 'npc' ? 'kill_self_defense' : 'kill_unprovoked';
      const honor = applyHonorRule(db, saveId, kind, `defeated ${fight.enemy_name}`);
      const extras = { honor };
      if (fight.npc_slot === BOSS_SLOT && endingStatus(db, saveId, { quests }).unlocked) extras.endingUnlocked = true;
      return stateOf(db, fight.id, extras);
    }

    return enemyResponds(db, saveId, fight.id, hero, rng, modifiers);
  });
}

// The enemy's answer after the hero's turn: either the hero is knocked out, or a new round starts.
function enemyResponds(db, saveId, fightId, hero, rng, modifiers) {
  const current = db.prepare('SELECT * FROM fights WHERE id = ?').get(fightId);
  if (enemyTurn(db, saveId, current, hero, rng, modifiers)) {
    finishLoss(db, current);
  } else {
    db.prepare('UPDATE fights SET round = round + 1 WHERE id = ?').run(fightId);
  }
  return stateOf(db, fightId);
}

// A failed advanced move: the hero does nothing this turn, the enemy still acts.
export function loseHeroTurn(db, saveId, { rng, modifiers } = {}) {
  return inTransaction(db, () => {
    const fight = openFight(db, saveId);
    if (!fight) throw new Error('No fight in progress.');
    const hero = getHero(db, saveId);
    logFightStep(db, fight.id, { actor: 'hero', action: 'move', detail: 'the move fails and the turn is lost' });
    return enemyResponds(db, saveId, fight.id, hero, rng, modifiers);
  });
}

export function fleeFight(db, saveId) {
  return inTransaction(db, () => {
    const fight = openFight(db, saveId);
    if (!fight) throw new Error('No fight in progress.');
    assertNoOpenMove(db, fight);
    logFightStep(db, fight.id, { actor: 'hero', action: 'flee', detail: 'the hero runs' });
    endFight(db, fight.id, 'fled');
    setHp(db, saveId, fight.hero_hp);
    clearWarnings(db, fight);
    return stateOf(db, fight.id);
  });
}
