import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../../game/schema.js';
import { openGameDb } from '../../game/db.js';
import './helpers.js';

// A database as it was at migration 16, with an open fight move and a JS errand, migrated to the current schema.
test('migration 17 keeps old moves one-shot and old JS errands retryable, and adds the prompt counters', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jsdnd-m17-')), 'game.db');
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON');
  raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 16)) {
    raw.exec(m.sql);
    raw.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, 'then');
  }
  raw.prepare("INSERT INTO saves (name, created_at) VALUES ('Save 1', 'then')").run();
  raw
    .prepare(
      "INSERT INTO fights (save_id, started_at, trigger_reason, enemy_name, enemy_hp, enemy_hp_max) VALUES (1, 'then', 'r', 'Wolf', 5, 5)",
    )
    .run();
  raw
    .prepare(
      "INSERT INTO fight_moves (fight_id, created_at, title, brief, difficulty, tests, status) VALUES (1, 't', 'Old', 'b', 2, '[]', 'open')",
    )
    .run();
  raw
    .prepare(
      "INSERT INTO side_tasks (save_id, kind, title, brief, difficulty, tests, status, created_at) VALUES (1, 'js', 'J', 'b', 1, '[]', 'open', 't'), (1, 'story', 'S', 'b', NULL, NULL, 'open', 't')",
    )
    .run();
  raw.close();

  const db = openGameDb(path);
  const move = db.prepare('SELECT * FROM fight_moves').get();
  assert.deepEqual(
    [move.save_id, move.fight_id, move.kind, move.tier, move.attempts_max, move.attempts_used, move.status],
    [1, 1, 'combat', 5, 1, 0, 'open'],
  );
  const tasks = db.prepare('SELECT kind, tier, attempts_max, attempts_used FROM side_tasks ORDER BY id').all();
  assert.deepEqual(
    tasks.map((t) => ({ ...t })),
    [
      { kind: 'js', tier: 1, attempts_max: 1000000, attempts_used: 0 },
      { kind: 'story', tier: null, attempts_max: null, attempts_used: 0 },
    ],
  );
  const cols = db
    .prepare('PRAGMA table_info(heroes)')
    .all()
    .map((c) => c.name);
  assert.ok(cols.includes('prompt_count') && cols.includes('last_js_prompt'));
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});
