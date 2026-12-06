import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proposeMove, checkMove, dropMove } from '../../game/moves.js';
import { beginFight, heroAttack, fleeFight } from '../../game/combat-engine.js';
import { rollForMove } from '../../game/boosted-roll.js';
import { ATTEMPTS } from '../../game/gates.js';
import { createSave, createHeroFromChoices } from '../../game/hero.js';
import { setSetting, fillWorld } from '../../game/world.js';
import { setLanguage } from '../../game/i18n.js';
import { freshDb, count } from './helpers.js';
import { SETTING, goodWorld } from './world-fixtures.js';

const script = (...pairs) => {
  let i = 0;
  return () => {
    const [value, sides] = pairs[i++];
    return (value - 0.5) / sides;
  };
};

const TESTS = [
  { args: [1, 2], expected: 3 },
  { args: [2, 2], expected: 4 },
  { args: [10, -3], expected: 7 },
];
const problem = (overrides = {}) => ({
  title: 'Add two numbers',
  brief: 'Write solve(a, b) that returns the sum.\nIt must work for negatives.',
  difficulty: 1,
  tier: 5,
  tests: TESTS,
  reference: 'export function solve(a, b) { return a + b; }',
  ...overrides,
});

function inFight() {
  const db = freshDb();
  const saveId = createSave(db, {});
  createHeroFromChoices(db, saveId, {
    name: 'Bilbo',
    race: 'hobbit',
    heroClass: 'fighter',
    scores: [8, 15, 14, 8, 8, 15],
  });
  setSetting(db, saveId, SETTING);
  fillWorld(db, saveId, goodWorld());
  const playerDir = mkdtempSync(join(tmpdir(), 'jsdnd-moves-'));
  const start = () =>
    beginFight(db, saveId, { npcSlot: 'N1', tier: 'normal', aggressor: 'hero', rng: script([15, 20], [10, 20]) });
  return { db, saveId, playerDir, start };
}

test('proposing needs a valid problem and tier, and no other open move, and writes nothing otherwise', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  for (const tier of [undefined, 0, 6, 2.5, '3']) {
    assert.throws(() => proposeMove(db, saveId, problem({ tier }), { playerDir }), /tier/);
  }
  assert.throws(() => proposeMove(db, saveId, problem({ tests: TESTS.slice(0, 1) }), { playerDir }), /3 to 12/);
  assert.throws(
    () => proposeMove(db, saveId, problem({ reference: 'export function solve() { return 0; }' }), { playerDir }),
    /reference/i,
  );
  assert.equal(count(db, 'fight_moves'), 0);
  assert.equal(existsSync(join(playerDir, 'move-1.js')), false);
  proposeMove(db, saveId, problem(), { playerDir });
  assert.throws(() => proposeMove(db, saveId, problem(), { playerDir }), /open move/i);
});

test('a good proposal stores the hidden tests, writes a stub, and returns only the brief', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  const proposal = proposeMove(db, saveId, problem(), { playerDir });
  assert.deepEqual(Object.keys(proposal).sort(), ['attempts', 'brief', 'file', 'kind', 'moveId', 'tier', 'title']);
  assert.deepEqual([proposal.kind, proposal.tier, proposal.attempts], ['combat', 5, 1]);
  assert.match(readFileSync(proposal.file, 'utf8'), /export function solve/);
  const row = db.prepare('SELECT * FROM fight_moves WHERE id = ?').get(proposal.moveId);
  assert.deepEqual([row.status, row.difficulty], ['open', 1]);
  assert.deepEqual(JSON.parse(row.tests), TESTS);
  assert.equal(db.prepare('SELECT id FROM fights').get().id, row.fight_id);
});

test('a correct solution wins the move: a sure hit with double damage', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  const { moveId, file } = proposeMove(db, saveId, problem(), { playerDir });
  writeFileSync(file, 'export function solve(a, b) { return a + b; }');
  const result = checkMove(db, saveId, moveId, { playerDir, rng: script([1, 20], [3, 8], [2, 20]) });
  assert.equal(result.moveStatus, 'won');
  assert.equal(result.check.status, 'pass');
  assert.equal(result.fight.enemy.hp, 14 - (3 + 3) * 2);
});

test('a wrong, looping, throwing, or missing solution loses the turn but the enemy still answers', () => {
  const codes = [
    'export function solve(a, b) { return a - b; }',
    'export function solve() { while (true) {} }',
    "export function solve() { throw new Error('nope'); }",
    null,
  ];
  for (const code of codes) {
    const { db, saveId, playerDir, start } = inFight();
    start();
    const { moveId, file } = proposeMove(db, saveId, problem(), { playerDir });
    if (code === null) rmSync(file);
    else writeFileSync(file, code);
    const result = checkMove(db, saveId, moveId, { playerDir, timeoutMs: 500, rng: script([15, 20], [4, 6]) });
    assert.equal(result.moveStatus, 'failed', code ?? 'missing file');
    assert.equal(result.fight.enemy.hp, 14);
    assert.equal(result.fight.hero.hp, 8);
  }
});

test('a move can be checked only once and only inside its fight', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  const { moveId, file } = proposeMove(db, saveId, problem(), { playerDir });
  writeFileSync(file, 'export function solve(a, b) { return a + b; }');
  checkMove(db, saveId, moveId, { playerDir, rng: script([1, 20], [3, 8], [2, 20]) });
  assert.throws(() => checkMove(db, saveId, moveId, { playerDir }), /already|not open/i);
  assert.throws(() => checkMove(db, saveId, 999, { playerDir }), /no move|not found/i);
});

test('checkMove passes tiredness modifiers to the enemy answer', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  const { moveId, file } = proposeMove(db, saveId, problem(), { playerDir });
  writeFileSync(file, 'export function solve(a, b) { return a - b; }');
  const result = checkMove(db, saveId, moveId, { playerDir, rng: script([7, 20], [3, 6]), modifiers: { ac: -3 } });
  assert.equal(result.fight.hero.hp, 9);
});

test('a proposal whose stub cannot be written leaves no move row behind', () => {
  const { db, saveId, start } = inFight();
  start();
  const base = mkdtempSync(join(tmpdir(), 'jsdnd-moves-ro-'));
  const readOnly = join(base, 'locked');
  mkdirSync(readOnly);
  chmodSync(readOnly, 0o500);
  try {
    assert.throws(() => proposeMove(db, saveId, problem(), { playerDir: readOnly }));
  } finally {
    chmodSync(readOnly, 0o700);
  }
  assert.equal(count(db, 'fight_moves'), 0);
  const asFile = join(base, 'a-file');
  writeFileSync(asFile, 'x');
  assert.throws(() => proposeMove(db, saveId, problem(), { playerDir: asFile }));
  assert.equal(count(db, 'fight_moves'), 0);
});

test('a file the player already has for the move is kept as .old.js, not overwritten', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  writeFileSync(join(playerDir, 'move-1.js'), '// my own work\n');
  const move = proposeMove(db, saveId, problem(), { playerDir });
  assert.equal(move.moveId, 1);
  assert.equal(readFileSync(join(playerDir, 'move-1.old.js'), 'utf8'), '// my own work\n');
  assert.match(readFileSync(move.file, 'utf8'), /export function solve/);
  assert.equal(existsSync(`${move.file}.tmp`), false);
});

test('the move stub is written in the language of the save, with the code part unchanged', () => {
  const english = inFight();
  english.start();
  const en = readFileSync(
    proposeMove(english.db, english.saveId, problem(), { playerDir: english.playerDir }).file,
    'utf8',
  );
  assert.match(en, /^\/\/ Move: Add two numbers\n/);
  assert.match(en, /\/\/ Attempts: 1\./);
  assert.match(en, /\/\/ Export a function named solve\./);
  assert.match(en, /\/\/ your code here/);

  const ukrainian = inFight();
  setLanguage(ukrainian.db, ukrainian.saveId, 'uk');
  ukrainian.start();
  const uk = readFileSync(
    proposeMove(ukrainian.db, ukrainian.saveId, problem(), { playerDir: ukrainian.playerDir }).file,
    'utf8',
  );
  assert.match(uk, /^\/\/ Прийом: Add two numbers\n/);
  assert.match(uk, /\/\/ Експортуй функцію з назвою `solve`\./);
  assert.match(uk, /\/\/ твій код тут/);
  assert.doesNotMatch(uk, /Move:|Attempts|Export a function|your code here/);
  assert.match(uk, /export function solve\(\) \{/);
});

const GOOD = 'export function solve(a, b) { return a + b; }';
const HALF = 'export function solve(a, b) { return a === 1 ? 3 : 0; }';

test('every tier gets its attempts: a failed check with attempts left keeps the move open and shows only a count', () => {
  for (const tier of [1, 2, 3, 4, 5]) {
    const { db, saveId, playerDir } = inFight();
    const { moveId, file, attempts } = proposeMove(db, saveId, problem({ tier }), { playerDir });
    assert.equal(attempts, ATTEMPTS[tier]);
    writeFileSync(file, HALF);
    for (let used = 1; used < attempts; used++) {
      const result = checkMove(db, saveId, moveId, { playerDir });
      assert.equal(result.moveStatus, 'open');
      assert.equal(result.attemptsLeft, attempts - used);
      assert.deepEqual([result.check.passed, result.check.total], [1, 3]);
      assert.equal(`${result.check.expected}${result.check.got}`, '');
      assert.doesNotMatch(JSON.stringify(result.check), /solve\(|10|-3/);
    }
    const last = checkMove(db, saveId, moveId, { playerDir });
    assert.equal(last.moveStatus, 'failed', `tier ${tier}`);
    assert.equal(last.attemptsLeft, 0);
    assert.throws(() => checkMove(db, saveId, moveId, { playerDir }), /already/);
  }
});

test('a thrown error in a hidden test is shown, never the test input', () => {
  const { db, saveId, playerDir } = inFight();
  const { moveId, file } = proposeMove(db, saveId, problem({ tier: 1 }), { playerDir });
  writeFileSync(file, "export function solve(a) { if (a === 10) throw new Error('boom'); return 3; }");
  const result = checkMove(db, saveId, moveId, { playerDir });
  assert.equal(result.check.status, 'error');
  assert.match(result.check.message, /boom/);
  assert.equal(result.check.passed, 1);
});

test('out of combat a move is a gated action: a pass wins it, and nothing in a fight changes', () => {
  const { db, saveId, playerDir } = inFight();
  const proposal = proposeMove(db, saveId, problem({ tier: 2 }), { playerDir });
  assert.deepEqual([proposal.kind, proposal.attempts], ['action', 8]);
  const row = db.prepare('SELECT * FROM fight_moves WHERE id = ?').get(proposal.moveId);
  assert.deepEqual([row.fight_id, row.save_id], [null, saveId]);
  writeFileSync(proposal.file, GOOD);
  const result = checkMove(db, saveId, proposal.moveId, { playerDir });
  assert.equal(result.moveStatus, 'won');
  assert.equal(result.fight, undefined);
  assert.equal(count(db, 'fights'), 0);
});

test('in a fight the whole move is one turn: failed attempts with tries left give the enemy nothing', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  const { moveId, file } = proposeMove(db, saveId, problem({ tier: 4 }), { playerDir });
  writeFileSync(file, HALF);
  const logLength = () => db.prepare('SELECT COUNT(*) AS n FROM fight_log').get().n;
  const before = logLength();
  checkMove(db, saveId, moveId, { playerDir });
  checkMove(db, saveId, moveId, { playerDir });
  assert.equal(logLength(), before);
  assert.throws(() => heroAttack(db, saveId), /still open/);
  assert.throws(() => fleeFight(db, saveId), /still open/);
  const last = checkMove(db, saveId, moveId, { playerDir, rng: script([15, 20], [4, 6]) });
  assert.equal(last.moveStatus, 'failed');
  assert.equal(last.fight.hero.hp, 8);
});

test('dropping a move fails it: a lost turn in a fight, a plain failure out of combat', () => {
  const fight = inFight();
  fight.start();
  const combat = proposeMove(fight.db, fight.saveId, problem({ tier: 1 }), { playerDir: fight.playerDir });
  const dropped = dropMove(fight.db, fight.saveId, combat.moveId, { rng: script([15, 20], [4, 6]) });
  assert.equal(dropped.moveStatus, 'failed');
  assert.equal(dropped.fight.hero.hp, 8);

  const calm = inFight();
  const action = proposeMove(calm.db, calm.saveId, problem({ tier: 1 }), { playerDir: calm.playerDir });
  assert.deepEqual(dropMove(calm.db, calm.saveId, action.moveId), { moveStatus: 'failed', kind: 'action' });
  assert.throws(() => dropMove(calm.db, calm.saveId, action.moveId), /already/);
});

test('a passed gated action earns one roll: advantage keeps the higher d20, a bonus adds 2 per tier', () => {
  const { db, saveId, playerDir } = inFight();
  const first = proposeMove(db, saveId, problem({ tier: 3 }), { playerDir });
  assert.throws(() => rollForMove(db, saveId, first.moveId, { mode: 'advantage' }), /not passed/);
  writeFileSync(first.file, GOOD);
  checkMove(db, saveId, first.moveId, { playerDir });
  assert.throws(() => rollForMove(db, saveId, first.moveId, { mode: 'luck' }), /advantage/);
  const adv = rollForMove(db, saveId, first.moveId, { mode: 'advantage', rng: script([4, 20], [17, 20]) });
  assert.deepEqual([adv.results, adv.total], [[4, 17], 17]);
  assert.throws(() => rollForMove(db, saveId, first.moveId, { mode: 'bonus' }), /already/);

  const second = proposeMove(db, saveId, problem({ tier: 3 }), { playerDir });
  writeFileSync(second.file, GOOD);
  checkMove(db, saveId, second.moveId, { playerDir });
  const bonus = rollForMove(db, saveId, second.moveId, { mode: 'bonus', rng: script([10, 20]) });
  assert.deepEqual([bonus.bonus, bonus.total], [6, 16]);
  assert.equal(count(db, 'dice_rolls'), 2);
});

test('a fight move earns no roll: its pass already landed the hit', () => {
  const { db, saveId, playerDir, start } = inFight();
  start();
  const { moveId, file } = proposeMove(db, saveId, problem(), { playerDir });
  writeFileSync(file, GOOD);
  checkMove(db, saveId, moveId, { playerDir, rng: script([1, 20], [3, 8], [2, 20]) });
  assert.throws(() => rollForMove(db, saveId, moveId, { mode: 'bonus' }), /fight move/);
});
