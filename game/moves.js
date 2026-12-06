import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inTransaction } from './db.js';
import { openFight, heroAttack, loseHeroTurn } from './combat-engine.js';
import { runMoveTests, validateMoveProblem } from './move-runner.js';
import { defaultPlayerDir } from './quests.js';
import { effectiveLanguage, t } from './i18n.js';
import { ATTEMPTS, checkTier } from './gates.js';
import { markJsOffered } from './js-practice.js';

const now = () => new Date().toISOString();
const comment = (text) =>
  text
    .split('\n')
    .map((line) => `// ${line}`.trimEnd())
    .join('\n');

function requireHero(db, saveId) {
  if (!db.prepare('SELECT 1 FROM heroes WHERE save_id = ?').get(saveId))
    throw new Error('No hero yet. Create one first.');
}

function requireNoOpenMove(db, saveId) {
  if (db.prepare("SELECT 1 FROM fight_moves WHERE save_id = ? AND status = 'open'").get(saveId)) {
    throw new Error('There is already an open move. Check it or drop it first.');
  }
}

// The Master proposes a problem for a spectacular move (in a fight) or a gated action (out of combat: sneak,
// climb, charm). Nothing is stored unless the problem's own reference solution passes its own tests. The tests
// stay in the DB, hidden from the player. The tier sets the attempts (game/gates.js).
export function proposeMove(db, saveId, problem, { playerDir = defaultPlayerDir(), timeoutMs } = {}) {
  // Cheap checks first, so a pointless proposal never runs the reference solution.
  requireHero(db, saveId);
  requireNoOpenMove(db, saveId);
  const tier = checkTier(problem?.tier);
  const check = validateMoveProblem(problem, timeoutMs ? { timeoutMs } : undefined);
  if (!check.ok) throw new Error(check.errors.join(' '));

  // The row and the stub are one unit: if the file cannot be written the row is rolled back, and
  // a file the player already has under that name is kept as move-<id>.old.js, never overwritten.
  return inTransaction(db, () => {
    requireNoOpenMove(db, saveId);
    const fight = openFight(db, saveId) ?? null;
    const kind = fight ? 'combat' : 'action';
    const attempts = ATTEMPTS[tier];
    const moveId = Number(
      db
        .prepare(
          `INSERT INTO fight_moves (save_id, fight_id, kind, created_at, title, brief, difficulty, tier, attempts_max, tests, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
        )
        .run(
          saveId,
          fight?.id ?? null,
          kind,
          now(),
          problem.title.trim(),
          problem.brief.trim(),
          problem.difficulty,
          tier,
          attempts,
          JSON.stringify(problem.tests),
        ).lastInsertRowid,
    );
    markJsOffered(db, saveId);
    mkdirSync(playerDir, { recursive: true });
    const lang = effectiveLanguage(db, saveId);
    const file = join(playerDir, `move-${moveId}.js`);
    const temp = `${file}.tmp`;
    writeFileSync(
      temp,
      `${comment(t(lang, 'move.stub.title', { title: problem.title.trim() }))}\n${comment(problem.brief.trim())}\n${comment(t(lang, 'move.stub.attempts', { attempts }))}\n${comment(t(lang, 'move.stub.export'))}\nexport function solve() {\n  ${comment(t(lang, 'move.stub.code'))}\n}\n`,
    );
    if (existsSync(file)) renameSync(file, join(playerDir, `move-${moveId}.old.js`));
    renameSync(temp, file);
    return { moveId, kind, tier, attempts, file, title: problem.title.trim(), brief: problem.brief.trim() };
  });
}

function readOpenMove(db, saveId, moveId) {
  const move = db.prepare('SELECT * FROM fight_moves WHERE id = ? AND save_id = ?').get(moveId, saveId);
  if (!move) throw new Error(`No move ${moveId} found.`);
  if (move.status !== 'open') throw new Error(`Move ${moveId} was already checked (${move.status}).`);
  if (move.kind === 'combat') {
    const fight = openFight(db, saveId);
    if (!fight || fight.id !== move.fight_id) throw new Error(`Move ${moveId} belongs to a fight that is over.`);
  }
  return move;
}

// Ends a move that ran out of attempts or was given up: in a fight the hero loses that one turn, out of combat
// the action simply fails and the Master tells the consequence.
function failOut(db, saveId, move, { rng, modifiers }) {
  db.prepare("UPDATE fight_moves SET status = 'failed' WHERE id = ?").run(move.id);
  return move.kind === 'combat' ? loseHeroTurn(db, saveId, { rng, modifiers }) : null;
}

// Runs the player's solve() against the hidden tests and uses one attempt. A pass in a fight is a sure hit with
// double damage; out of combat the action succeeds (the Master narrates it or calls move roll). A failed check
// with attempts left keeps the move open and says only how many tests passed. The last failed attempt fails it.
export function checkMove(db, saveId, moveId, { playerDir = defaultPlayerDir(), timeoutMs, rng, modifiers } = {}) {
  // The player's code can run for seconds, so it runs outside the lock. The move is read again
  // under the lock before anything is applied, so two checks at once cannot both count.
  const tests = JSON.parse(readOpenMove(db, saveId, moveId).tests);
  const lang = effectiveLanguage(db, saveId);
  const check = runMoveTests(join(playerDir, `move-${moveId}.js`), tests, {
    ...(timeoutMs ? { timeoutMs } : {}),
    lang,
    count: true,
  });
  const won = check.status === 'pass';
  return inTransaction(db, () => {
    const move = readOpenMove(db, saveId, moveId);
    const used = move.attempts_used + 1;
    db.prepare('UPDATE fight_moves SET attempts_used = ? WHERE id = ?').run(used, moveId);
    const attemptsLeft = move.attempts_max - used;
    const base = { kind: move.kind, tier: move.tier, check, attemptsLeft };
    if (won) {
      db.prepare("UPDATE fight_moves SET status = 'won' WHERE id = ?").run(moveId);
      const fight =
        move.kind === 'combat' ? heroAttack(db, saveId, { sureHit: true, doubleDamage: true, rng, modifiers }) : null;
      return { moveStatus: 'won', ...base, ...(fight ? { fight } : {}) };
    }
    if (attemptsLeft > 0) return { moveStatus: 'open', ...base };
    const fight = failOut(db, saveId, move, { rng, modifiers });
    return { moveStatus: 'failed', ...base, ...(fight ? { fight } : {}) };
  });
}

// The player gives up: the same as running out of attempts.
export function dropMove(db, saveId, moveId, { rng, modifiers } = {}) {
  return inTransaction(db, () => {
    const move = readOpenMove(db, saveId, moveId);
    const fight = failOut(db, saveId, move, { rng, modifiers });
    return { moveStatus: 'failed', kind: move.kind, ...(fight ? { fight } : {}) };
  });
}
