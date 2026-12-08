import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openGameDb } from '../../game/db.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld } from '../../game/world.js';
import { SETTING, goodWorld } from '../game/world-fixtures.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The page's snapshot must survive a deleted dice.js and rolls.js, like the play hook and the status line.
// It runs from a throwaway copy of the game with both files removed.
test('the web snapshot works with the sealed dice files deleted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jsdnd-web-tamper-'));
  for (const part of ['game', 'quests', 'world', 'package.json'])
    cpSync(join(root, part), join(dir, part), { recursive: true });
  const dbPath = join(dir, 'data', 'game.db');
  const db = openGameDb(dbPath);
  const saveId = createSave(db, { name: 'Save 1' });
  createHeroFromChoices(db, saveId, {
    name: 'Bilbo',
    race: 'hobbit',
    heroClass: 'rogue',
    scores: [8, 15, 14, 8, 8, 15],
  });
  setSetting(db, saveId, SETTING);
  fillWorld(db, saveId, goodWorld());
  db.close();
  rmSync(join(dir, 'game', 'dice.js'));
  rmSync(join(dir, 'game', 'rolls.js'));

  const script = join(dir, 'snapshot.mjs');
  writeFileSync(
    script,
    [
      "import { openGameDb } from './game/db.js';",
      "import { webState } from './game/web-state.js';",
      'const db = openGameDb(process.env.JSDND_GAME_DB, { runMigrations: false });',
      'const state = webState(db);',
      'console.log(JSON.stringify({ stage: state.stage, name: state.hero.name, cells: state.map.world.cells.length }));',
    ].join('\n'),
  );
  const result = spawnSync(process.execPath, [script], {
    cwd: dir,
    env: { ...process.env, JSDND_GAME_DB: dbPath },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { stage: 'play', name: 'Bilbo', cells: 6 });
});
