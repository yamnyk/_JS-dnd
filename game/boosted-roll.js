import { inTransaction } from './db.js';
import { rollAndLog } from './rolls.js';
import { bonusFor } from './gates.js';

// After a passed gated action the Master may let the dice decide how well it went, with an edge: advantage
// (2d20, keep the higher) or a flat bonus of 2 per tier. Once per action. The sealed dice code is only called,
// never changed, and every roll is logged like any other.
export function rollForMove(db, saveId, moveId, { mode, rng } = {}) {
  if (mode !== 'advantage' && mode !== 'bonus') throw new Error('Say how the dice help: advantage or bonus.');
  return inTransaction(db, () => {
    const move = db.prepare('SELECT * FROM fight_moves WHERE id = ? AND save_id = ?').get(moveId, saveId);
    if (!move) throw new Error(`No move ${moveId} found.`);
    if (move.kind !== 'action') throw new Error(`Move ${moveId} was a fight move: its pass already landed the hit.`);
    if (move.status !== 'won') throw new Error(`Move ${moveId} was not passed, so it earns no roll.`);
    if (move.rolled_at) throw new Error(`Move ${moveId} already had its roll.`);
    db.prepare('UPDATE fight_moves SET rolled_at = ? WHERE id = ?').run(new Date().toISOString(), moveId);
    const context = `gated action ${moveId}: ${move.title}`;
    if (mode === 'advantage') {
      const rolled = rollAndLog(db, saveId, '2d20', `${context} (advantage)`, rng);
      return { mode, results: rolled.results, total: Math.max(...rolled.results), rollId: rolled.id };
    }
    const bonus = bonusFor(move.tier);
    const rolled = rollAndLog(db, saveId, '1d20', `${context} (bonus +${bonus})`, rng);
    return { mode, results: rolled.results, bonus, total: rolled.total + bonus, rollId: rolled.id };
  });
}
