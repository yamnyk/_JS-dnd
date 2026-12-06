// Ordered migrations for the game DB. Add new versions at the end, never edit an applied one.
export const MIGRATIONS = [
  {
    version: 1,
    sql: `
CREATE TABLE saves (
  id INTEGER PRIMARY KEY,
  name TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE heroes (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL UNIQUE REFERENCES saves (id),
  name TEXT NOT NULL,
  race TEXT NOT NULL,
  hero_class TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  created_at TEXT NOT NULL
);
CREATE TABLE hero_abilities (
  hero_id INTEGER NOT NULL REFERENCES heroes (id),
  ability TEXT NOT NULL CHECK (ability IN ('STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA')),
  base INTEGER NOT NULL DEFAULT 8,
  trait_adjust INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hero_id, ability)
);
CREATE TABLE honor_events (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  created_at TEXT NOT NULL,
  delta INTEGER NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  honor_after INTEGER NOT NULL CHECK (honor_after BETWEEN -100 AND 100)
);
CREATE TABLE dice_rolls (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  created_at TEXT NOT NULL,
  spec TEXT NOT NULL,
  results TEXT NOT NULL,
  total INTEGER NOT NULL,
  context TEXT
);
CREATE TABLE fights (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  trigger_reason TEXT NOT NULL,
  outcome TEXT CHECK (outcome IN ('won', 'lost', 'fled', 'abandoned'))
);
CREATE TABLE fight_log (
  id INTEGER PRIMARY KEY,
  fight_id INTEGER NOT NULL REFERENCES fights (id),
  seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  roll_id INTEGER REFERENCES dice_rolls (id),
  detail TEXT,
  UNIQUE (fight_id, seq)
);
CREATE TABLE resets (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  fingerprint_expected TEXT NOT NULL,
  fingerprint_found TEXT NOT NULL,
  UNIQUE (save_id, fingerprint_found)
);
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE quest_attempts (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  quest_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pass', 'fail', 'error', 'timeout')),
  expected TEXT NOT NULL,
  got TEXT NOT NULL,
  message TEXT NOT NULL,
  complexity INTEGER NOT NULL
);
CREATE TABLE quest_judgments (
  id INTEGER PRIMARY KEY,
  attempt_id INTEGER NOT NULL UNIQUE REFERENCES quest_attempts (id),
  created_at TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('clean', 'cheated')),
  note TEXT
);
CREATE TABLE quest_solves (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  quest_id TEXT NOT NULL,
  attempt_id INTEGER NOT NULL REFERENCES quest_attempts (id),
  solved_at TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  hints_used INTEGER NOT NULL,
  complexity INTEGER NOT NULL,
  UNIQUE (save_id, quest_id, epoch)
);
CREATE TABLE quest_hints (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  quest_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('npc_speech', 'legal_doc', 'illegal_doc', 'master_leak')),
  note TEXT
);
`,
  },
  {
    // Fingerprint of the player file as it was when step 1 ran, so step 2 can refuse to
    // judge code that changed (or rewrote itself) after the check.
    version: 3,
    sql: `
ALTER TABLE quest_attempts ADD COLUMN file_sha256 TEXT;
`,
  },
  {
    // Hero creation details and where the hero stands in the world (every hero starts at L1).
    version: 4,
    sql: `
ALTER TABLE heroes ADD COLUMN race_description TEXT;
ALTER TABLE heroes ADD COLUMN class_description TEXT;
ALTER TABLE heroes ADD COLUMN location_slot TEXT NOT NULL DEFAULT 'L1';
`,
  },
  {
    // The Master's content for the fixed skeleton: setting, location names, and NPCs.
    version: 5,
    sql: `
CREATE TABLE world_settings (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL UNIQUE REFERENCES saves (id),
  created_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('offered', 'customized', 'written')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  voice TEXT NOT NULL
);
CREATE TABLE world_locations (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  slot TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  UNIQUE (save_id, slot),
  UNIQUE (save_id, name)
);
CREATE TABLE world_npcs (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  slot TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  voice TEXT NOT NULL,
  UNIQUE (save_id, slot),
  UNIQUE (save_id, name)
);
`,
  },
  {
    // Combat: fight state lives on the fights row (one enemy per fight), plus NPC warnings.
    version: 6,
    sql: `
ALTER TABLE fights ADD COLUMN aggressor TEXT CHECK (aggressor IN ('hero', 'npc'));
ALTER TABLE fights ADD COLUMN npc_slot TEXT;
ALTER TABLE fights ADD COLUMN quest_id TEXT;
ALTER TABLE fights ADD COLUMN enemy_name TEXT;
ALTER TABLE fights ADD COLUMN enemy_tier TEXT;
ALTER TABLE fights ADD COLUMN enemy_hp INTEGER;
ALTER TABLE fights ADD COLUMN enemy_hp_max INTEGER;
ALTER TABLE fights ADD COLUMN enemy_ac INTEGER;
ALTER TABLE fights ADD COLUMN hero_hp INTEGER;
ALTER TABLE fights ADD COLUMN hero_hp_max INTEGER;
ALTER TABLE fights ADD COLUMN round INTEGER NOT NULL DEFAULT 1;
CREATE TABLE npc_warnings (
  save_id INTEGER NOT NULL REFERENCES saves (id),
  npc_slot TEXT NOT NULL,
  count INTEGER NOT NULL,
  last_reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (save_id, npc_slot)
);
`,
  },
  {
    // Advanced combat moves: a Master-written JS problem whose tests stay hidden from the player.
    version: 7,
    sql: `
CREATE TABLE fight_moves (
  id INTEGER PRIMARY KEY,
  fight_id INTEGER NOT NULL REFERENCES fights (id),
  created_at TEXT NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  difficulty INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  tests TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'won', 'failed'))
);
`,
  },
  {
    // A won fight knocks the NPC out until the hero's next quest solve (solve count at that moment).
    version: 8,
    sql: `
CREATE TABLE npc_knockouts (
  save_id INTEGER NOT NULL REFERENCES saves (id),
  npc_slot TEXT NOT NULL,
  solves_at_knockout INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (save_id, npc_slot)
);
`,
  },
  {
    // The latest real usage reading from the status line, plus the start of the fallback estimate window.
    version: 9,
    sql: `
CREATE TABLE stamina (
  save_id INTEGER PRIMARY KEY REFERENCES saves (id),
  used_percent REAL,
  resets_at INTEGER,
  read_at INTEGER,
  window_started_at INTEGER
);
`,
  },
  {
    // A player who passes a quest but keeps code that fails the style check takes a small honor hit, once per solve.
    version: 10,
    sql: `
CREATE TABLE style_declines (
  save_id INTEGER NOT NULL REFERENCES saves (id),
  quest_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (save_id, quest_id, epoch)
);
`,
  },
  {
    // A solve the Master later found was cheated is revoked, not deleted: the row stays as history.
    version: 11,
    sql: `
ALTER TABLE quest_solves ADD COLUMN revoked_at TEXT;
`,
  },
  {
    // The language the player chose for this save. Null means not chosen yet, and behaves as English.
    version: 12,
    sql: `
ALTER TABLE saves ADD COLUMN language TEXT CHECK (language IN ('en', 'uk'));
`,
  },
  {
    // Persistent hero vitals and a small inventory. hp is null until the hero is first hurt, which
    // means full health. hp_updated_at is the start of the slow regeneration clock. An item row is
    // revoked, not deleted, when the solve that gave it is revoked.
    version: 13,
    sql: `
ALTER TABLE heroes ADD COLUMN hp INTEGER;
ALTER TABLE heroes ADD COLUMN gold INTEGER NOT NULL DEFAULT 0;
ALTER TABLE heroes ADD COLUMN hp_updated_at TEXT;
CREATE TABLE inventory_items (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  name TEXT,
  source TEXT NOT NULL CHECK (source IN ('quest', 'fight')),
  quest_id TEXT,
  fight_id INTEGER REFERENCES fights (id),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
`,
  },
  {
    // Claude Code sessions where the player typed /play. Only these get the game state from the hooks.
    version: 14,
    sql: `
CREATE TABLE play_sessions (
  session_id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL
);
`,
  },
  {
    // When the play hook last asked the remote for new commits in this session, so it asks once per session.
    version: 15,
    sql: `
ALTER TABLE play_sessions ADD COLUMN update_checked_at TEXT;
`,
  },
  {
    // Invented content. The hero keeps a real map place and gets a detour_id while off the map. Detours,
    // invented people, side tasks, and a ledger of rewards the Master granted. inventory_items is rebuilt
    // because SQLite cannot widen a CHECK: the same rows, one more allowed source ('reward').
    version: 16,
    sql: `
ALTER TABLE heroes ADD COLUMN detour_id INTEGER;
CREATE TABLE detours (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  parent_id INTEGER REFERENCES detours (id),
  base_slot TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX detours_name ON detours (save_id, lower(name));
CREATE TABLE improv_npcs (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  base_slot TEXT NOT NULL,
  detour_id INTEGER REFERENCES detours (id),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  voice TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX improv_npcs_name ON improv_npcs (save_id, lower(name));
CREATE TABLE side_tasks (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  detour_id INTEGER REFERENCES detours (id),
  npc_id INTEGER REFERENCES improv_npcs (id),
  kind TEXT NOT NULL CHECK (kind IN ('story', 'js')),
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  difficulty INTEGER,
  tests TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'done', 'failed', 'dropped')),
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE TABLE rewards (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  kind TEXT NOT NULL CHECK (kind IN ('gold', 'item')),
  amount INTEGER,
  item_name TEXT,
  reason TEXT NOT NULL,
  side_task_id INTEGER REFERENCES side_tasks (id),
  created_at TEXT NOT NULL
);
CREATE TABLE inventory_items_new (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  name TEXT,
  source TEXT NOT NULL CHECK (source IN ('quest', 'fight', 'reward')),
  quest_id TEXT,
  fight_id INTEGER REFERENCES fights (id),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
INSERT INTO inventory_items_new (id, save_id, name, source, quest_id, fight_id, created_at, revoked_at)
  SELECT id, save_id, name, source, quest_id, fight_id, created_at, revoked_at FROM inventory_items;
DROP TABLE inventory_items;
ALTER TABLE inventory_items_new RENAME TO inventory_items;
`,
  },
  {
    // JS gates. A move no longer needs a fight: kind 'action' is a gated action out of combat (sneak, climb,
    // charm), so fight_moves is rebuilt with a nullable fight_id and its own save_id. Every move and JS errand
    // has a tier (1 easiest to 5 hardest) and a number of attempts (game/gates.js). Rows from before keep their
    // one-shot behaviour: tier 5, one attempt. The hero counts the player's prompts so the [game] line can say
    // how long ago the last JS task was offered.
    version: 17,
    sql: `
CREATE TABLE fight_moves_new (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  fight_id INTEGER REFERENCES fights (id),
  kind TEXT NOT NULL CHECK (kind IN ('combat', 'action')),
  created_at TEXT NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  difficulty INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  tier INTEGER NOT NULL CHECK (tier BETWEEN 1 AND 5),
  attempts_max INTEGER NOT NULL,
  attempts_used INTEGER NOT NULL DEFAULT 0,
  tests TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'won', 'failed')),
  rolled_at TEXT
);
INSERT INTO fight_moves_new (id, save_id, fight_id, kind, created_at, title, brief, difficulty, tier, attempts_max, attempts_used, tests, status)
  SELECT m.id, f.save_id, m.fight_id, 'combat', m.created_at, m.title, m.brief, m.difficulty, 5, 1, 0, m.tests, m.status
  FROM fight_moves m JOIN fights f ON f.id = m.fight_id;
DROP TABLE fight_moves;
ALTER TABLE fight_moves_new RENAME TO fight_moves;
ALTER TABLE side_tasks ADD COLUMN tier INTEGER;
ALTER TABLE side_tasks ADD COLUMN attempts_max INTEGER;
ALTER TABLE side_tasks ADD COLUMN attempts_used INTEGER NOT NULL DEFAULT 0;
UPDATE side_tasks SET tier = 1, attempts_max = 1000000 WHERE kind = 'js';
ALTER TABLE heroes ADD COLUMN prompt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE heroes ADD COLUMN last_js_prompt INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    // The map. An invented place gets a compass direction inside its parent's frame, and a visited mark: a place
    // the Master revealed (an NPC named it) is on the map before the hero has been there. Places made before
    // this count as visited. travel_log is the graph of the roads the hero took, node ids 'L1' or 'D<detour id>'.
    version: 18,
    sql: `
ALTER TABLE detours ADD COLUMN dir TEXT CHECK (dir IN ('n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'));
ALTER TABLE detours ADD COLUMN visited_at TEXT;
UPDATE detours SET visited_at = created_at;
CREATE TABLE travel_log (
  id INTEGER PRIMARY KEY,
  save_id INTEGER NOT NULL REFERENCES saves (id),
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  at TEXT NOT NULL
);
`,
  },
];
