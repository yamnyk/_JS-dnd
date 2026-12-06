// How long ago the Master last offered a JS task (an advanced move, a gated action, or a JS errand), counted in
// the player's prompts. The play hook counts prompts, the propose commands mark an offer, and the [game] line
// shows the gap so the Master sees drift away from code on every prompt. Imports nothing that runs player code
// or depends on the sealed dice files, so the hook and the resume state can use it.
export const JS_OVERDUE_AFTER = 8;

export function countPrompt(db, saveId) {
  db.prepare('UPDATE heroes SET prompt_count = prompt_count + 1 WHERE save_id = ?').run(saveId);
}

export function markJsOffered(db, saveId) {
  db.prepare('UPDATE heroes SET last_js_prompt = prompt_count WHERE save_id = ?').run(saveId);
}

// { since, overdue }, or null on a database from before the counters.
export function jsPractice(db, saveId) {
  try {
    const row = db.prepare('SELECT prompt_count, last_js_prompt FROM heroes WHERE save_id = ?').get(saveId);
    if (!row) return null;
    const since = row.prompt_count - row.last_js_prompt;
    return { since, overdue: since >= JS_OVERDUE_AFTER };
  } catch {
    return null;
  }
}
