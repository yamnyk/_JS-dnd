import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inTransaction } from './db.js';
import { runMoveTests, validateMoveProblem } from './move-runner.js';
import { defaultPlayerDir } from './quests.js';
import { effectiveLanguage, t } from './i18n.js';
import { LIMITS, checkText } from './improv.js';
import { requireReady, resolveGiver, assertTaskRoom, rawTask, shapeTask } from './side-tasks.js';
import { ATTEMPTS, checkTier } from './gates.js';
import { markJsOffered } from './js-practice.js';
import { grantGold } from './rewards.js';
import { GOLD_PER_COMPLEXITY } from './vitals.js';

// JS side quests: a small problem the Master has written (through the side-smith subagent) for an errand,
// checked by the same hidden-test runner the advanced moves use. Every errand is one of these. Its tier sets the
// attempts (game/gates.js). A pass closes the side quest and pays gold by difficulty through the rewards ledger,
// and the Master may add more. It is not a ladder quest, so it never opens a rung. This module runs the player's code, so the resume state and the play hook never import it.
const now = () => new Date().toISOString();
const comment = (text) =>
  text
    .split('\n')
    .map((line) => `// ${line}`.trimEnd())
    .join('\n');

// Everything that can be refused without running the reference solution. It reads only, so it runs again
// under the write lock before anything is stored.
function precheck(db, saveId, problem) {
  const hero = requireReady(db, saveId);
  const lang = effectiveLanguage(db, saveId);
  return {
    hero,
    lang,
    title: checkText('Title', problem.title, LIMITS.title, lang),
    brief: checkText('Brief', problem.brief, LIMITS.brief, lang),
    npcId: resolveGiver(db, saveId, problem.giver),
    tier: checkTier(problem.tier),
  };
}

// The Master proposes a problem for an errand. Nothing is stored unless the problem's own reference
// solution passes its own tests. The tests stay in the DB, hidden from the player.
export function proposeSideQuest(db, saveId, problem, { playerDir = defaultPlayerDir(), timeoutMs } = {}) {
  if (problem === null || typeof problem !== 'object' || Array.isArray(problem)) {
    throw new Error(validateMoveProblem(problem).errors.join(' '));
  }
  // Cheap checks first, so a pointless proposal never runs the reference solution.
  precheck(db, saveId, problem);
  assertTaskRoom(db, saveId);
  const check = validateMoveProblem(problem, timeoutMs ? { timeoutMs } : undefined);
  if (!check.ok) throw new Error(check.errors.join(' '));

  // The row and the stub are one unit: if the file cannot be written the row is rolled back, and
  // a file the player already has under that name is kept as side-<id>.old.js, never overwritten.
  return inTransaction(db, () => {
    const { hero, lang, title, brief, npcId, tier } = precheck(db, saveId, problem);
    const attempts = ATTEMPTS[tier];
    assertTaskRoom(db, saveId);
    const taskId = Number(
      db
        .prepare(
          `INSERT INTO side_tasks (save_id, detour_id, npc_id, kind, title, brief, difficulty, tier, attempts_max, tests, status, created_at)
           VALUES (?, ?, ?, 'js', ?, ?, ?, ?, ?, ?, 'open', ?)`,
        )
        .run(
          saveId,
          hero.detourId,
          npcId,
          title,
          brief,
          problem.difficulty,
          tier,
          attempts,
          JSON.stringify(problem.tests),
          now(),
        ).lastInsertRowid,
    );
    markJsOffered(db, saveId);
    mkdirSync(playerDir, { recursive: true });
    const file = join(playerDir, `side-${taskId}.js`);
    const temp = `${file}.tmp`;
    writeFileSync(
      temp,
      `${comment(t(lang, 'side.stub.title', { title }))}\n${comment(brief)}\n${comment(t(lang, 'move.stub.attempts', { attempts }))}\n${comment(t(lang, 'move.stub.export'))}\nexport function solve() {\n  ${comment(t(lang, 'move.stub.code'))}\n}\n`,
    );
    if (existsSync(file)) renameSync(file, join(playerDir, `side-${taskId}.old.js`));
    renameSync(temp, file);
    return { taskId, tier, attempts, file, title, brief };
  });
}

// Runs the player's solve() against the hidden tests and uses one attempt. A pass closes the side quest as done
// and pays difficulty x GOLD_PER_COMPLEXITY gold, logged in the rewards ledger. A failed check with attempts left
// keeps it open and says only how many tests passed; the last failed attempt fails the errand.
export function checkSideQuest(db, saveId, taskId, { playerDir = defaultPlayerDir(), timeoutMs } = {}) {
  const readTask = () => {
    const row = rawTask(db, saveId, taskId);
    if (!row) throw new Error(`No side task ${taskId} in this save.`);
    if (row.kind !== 'js') {
      throw new Error(
        `Side task ${taskId} is a story task, so it has no code to check. Close it with: node game/cli.js side done ${taskId}.`,
      );
    }
    if (row.status !== 'open') throw new Error(`Side task ${taskId} is not open (it is ${row.status}).`);
    return row;
  };

  // The player's code can run for seconds, so it runs outside the lock. The task is read again under the
  // lock before anything is applied, so two checks at once cannot both count.
  const tests = JSON.parse(readTask().tests);
  const check = runMoveTests(join(playerDir, `side-${taskId}.js`), tests, {
    ...(timeoutMs ? { timeoutMs } : {}),
    lang: effectiveLanguage(db, saveId),
    count: true,
  });
  return inTransaction(db, () => {
    const row = readTask();
    const used = row.attempts_used + 1;
    const attemptsLeft = row.attempts_max - used;
    db.prepare('UPDATE side_tasks SET attempts_used = ? WHERE id = ?').run(used, taskId);
    const result = (taskStatus, extra = {}) => ({
      taskStatus,
      check,
      attemptsLeft,
      ...extra,
      task: shapeTask(rawTask(db, saveId, taskId)),
    });
    if (check.status === 'pass') {
      db.prepare("UPDATE side_tasks SET status = 'done', closed_at = ? WHERE id = ?").run(now(), taskId);
      const paid = grantGold(db, saveId, {
        amount: row.difficulty * GOLD_PER_COMPLEXITY,
        reason: `Paid for passing JS side quest ${taskId}`,
        taskId,
      });
      return result('done', { paid: paid.reward.amount, gold: paid.gold });
    }
    if (attemptsLeft > 0) return result('open');
    db.prepare("UPDATE side_tasks SET status = 'failed', closed_at = ? WHERE id = ?").run(now(), taskId);
    return result('failed');
  });
}
