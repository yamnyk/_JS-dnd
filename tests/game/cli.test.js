import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openGameDb } from '../../game/db.js';
import { addStoryTask } from '../../game/side-tasks.js';
import { sealDice } from '../../game/integrity.js';
import { count, markSolved, markSolvedBefore, rungQuests } from './helpers.js';
import { checkQuest, judgeQuest } from '../../game/quests.js';
import { beginFight, heroAttack } from '../../game/combat-engine.js';
import { QUESTS } from '../../quests/index.js';
import { SETTING, goodWorld } from './world-fixtures.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = join(root, 'game', 'cli.js');
const realDice = join(root, 'game', 'dice.js');

function install() {
  const dir = mkdtempSync(join(tmpdir(), 'jsdnd-cli-'));
  const env = {
    ...process.env,
    JSDND_GAME_DB: join(dir, 'game.db'),
    JSDND_DICE_PATH: join(dir, 'dice.js'),
    JSDND_ROLLS_PATH: join(dir, 'rolls.js'),
    JSDND_DICE_SEAL: join(dir, 'dice.sha256'),
    JSDND_PLAYER_DIR: join(dir, 'player'),
    JSDND_QUEST_TIMEOUT_MS: '3000',
  };
  copyFileSync(realDice, env.JSDND_DICE_PATH);
  copyFileSync(join(root, 'game', 'rolls.js'), env.JSDND_ROLLS_PATH);
  sealDice(env.JSDND_DICE_PATH, env.JSDND_DICE_SEAL, env.JSDND_ROLLS_PATH);
  const runWith = (input, args) => {
    const result = spawnSync('node', [cli, ...args], { cwd: dir, env, encoding: 'utf8', input });
    // Every command answers in one line of JSON, except the map, which is drawn as plain text.
    const text = result.stdout.trim();
    return { ...result, json: text && !text.startsWith('N ^') ? JSON.parse(result.stdout) : null };
  };
  const run = (...args) => runWith(undefined, args);
  const runInput = (input, ...args) => runWith(input, args);
  return { dir, env, run, runInput, db: () => openGameDb(env.JSDND_GAME_DB) };
}

test('init creates the DB and one save and is safe to run twice', () => {
  const { run, db } = install();
  const first = run('init');
  const second = run('init');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(first.json.saveId, second.json.saveId);
  assert.equal(count(db(), 'saves'), 1);
});

test('roll prints one line of compact JSON with results and total and logs the roll', () => {
  const { run, db } = install();
  run('init');
  const result = run('roll', '2d6', '--context', 'test roll');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim().split('\n').length, 1);
  assert.equal(result.json.results.length, 2);
  assert.equal(result.json.total, result.json.results[0] + result.json.results[1]);
  const row = db().prepare('SELECT * FROM dice_rolls').get();
  assert.equal(row.spec, '2d6');
  assert.equal(row.context, 'test roll');
});

test('fight round trip: start, two logs, end, show returns two ordered steps', () => {
  const { run } = install();
  run('init');
  const { fightId } = run('fight', 'start', 'shopkeeper warned twice').json;
  const rolled = run('roll', '1d20').json;
  assert.equal(
    run('fight', 'log', String(fightId), 'hero', 'swing', 'wide arc', '--roll', String(rolled.id)).json.seq,
    1,
  );
  assert.equal(run('fight', 'log', String(fightId), 'shopkeeper', 'dodge').json.seq, 2);
  assert.equal(run('fight', 'end', String(fightId), 'won').status, 0);
  const shown = run('fight', 'show', String(fightId));
  assert.deepEqual(
    shown.json.log.map((s) => [s.seq, s.actor, s.action]),
    [
      [1, 'hero', 'swing'],
      [2, 'shopkeeper', 'dodge'],
    ],
  );
});

test('tampered dice: first command exits 2 and resets, a second exits 2 without resetting again, restoring works', () => {
  const { env, run, db } = install();
  run('init');
  run('hero', 'new', 'Bilbo', 'hobbit', 'rogue');
  run('honor', 'add', '20', 'help', 'helped the baker');
  appendFileSync(env.JSDND_DICE_PATH, '\n// cheat\n');

  const first = run('honor', 'show');
  assert.equal(first.status, 2);
  assert.equal(first.json.tamper, true);
  assert.equal(first.json.reset, true);

  const second = run('honor', 'show');
  assert.equal(second.status, 2);
  assert.equal(second.json.reset, false);
  assert.equal(count(db(), 'resets'), 1);

  copyFileSync(realDice, env.JSDND_DICE_PATH);
  const restored = run('honor', 'show');
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(restored.json.honor, -100);
});

test('a missing dice file exits 2 and resets', () => {
  const { env, run, db } = install();
  run('init');
  run('hero', 'new', 'Bilbo', 'hobbit', 'rogue');
  rmSync(env.JSDND_DICE_PATH);
  const result = run('roll', 'd20');
  assert.equal(result.status, 2);
  assert.equal(result.json.reset, true);
  assert.equal(count(db(), 'resets'), 1);
  assert.equal(count(db(), 'dice_rolls'), 0);
});

test('tamper before a hero exists still blocks without crashing', () => {
  const { env, run } = install();
  run('init');
  appendFileSync(env.JSDND_DICE_PATH, '\n// early\n');
  const result = run('roll', 'd20');
  assert.equal(result.status, 2);
  assert.equal(result.json.tamper, true);
  assert.equal(result.json.reset, false);
});

test('a bad roll spec exits 1 with a JSON error and no roll row', () => {
  const { run, db } = install();
  run('init');
  const result = run('roll', '1000d6');
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stderr.trim()).error, /dice/i);
  assert.equal(count(db(), 'dice_rolls'), 0);
});

test('integrity check on a sealed copy exits 0', () => {
  const { run } = install();
  run('init');
  const result = run('integrity', 'check');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.ok, true);
});

test('a negative honor delta is accepted', () => {
  const { run } = install();
  run('init');
  run('hero', 'new', 'Bilbo', 'hobbit', 'rogue');
  const result = run('honor', 'add', '-5', 'swear', 'cursed at a guard');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.honor, -5);
});

test('dash-leading values do not crash the CLI', () => {
  const { run } = install();
  run('init');
  const bad = run('roll', '-1d6');
  assert.equal(bad.status, 1);
  assert.match(JSON.parse(bad.stderr.trim()).error, /dice/i);
  const { fightId } = run('fight', 'start', 'test').json;
  const detail = run('fight', 'log', String(fightId), 'hero', 'swing', '- crit');
  assert.equal(detail.status, 0, detail.stderr);
});

test('an unknown option fails as a JSON error, not a stack trace', () => {
  const { run } = install();
  run('init');
  const result = run('roll', 'd20', '--bogus');
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stderr.trim()).error, /unknown option/i);
});

test('numbers must be plain whole numbers', () => {
  const { run, db } = install();
  run('init');
  run('hero', 'new', 'Bilbo', 'hobbit', 'rogue');
  for (const delta of ['0x10', '1e2', ' 7 ', '1.5']) {
    const result = run('honor', 'add', delta, 'x', 'y');
    assert.equal(result.status, 1, `delta "${delta}" should be rejected`);
  }
  const { fightId } = run('fight', 'start', 'test').json;
  const badFight = run('fight', 'log', 'abc', 'hero', 'swing');
  assert.equal(badFight.status, 1);
  assert.match(JSON.parse(badFight.stderr.trim()).error, /fightId/);
  const badRoll = run('fight', 'log', String(fightId), 'hero', 'swing', '--roll', 'abc');
  assert.equal(badRoll.status, 1);
  assert.equal(count(db(), 'fight_log'), 0);
});

test('integrity seal is not part of the player CLI and cannot be used to hide tampering', () => {
  const { env, run } = install();
  run('init');
  const sealBefore = readFileSync(env.JSDND_DICE_SEAL, 'utf8');
  const untampered = run('integrity', 'seal');
  assert.equal(untampered.status, 1);
  appendFileSync(env.JSDND_DICE_PATH, '\n// cheat\n');
  const tampered = run('integrity', 'seal');
  assert.equal(tampered.status, 2);
  assert.equal(readFileSync(env.JSDND_DICE_SEAL, 'utf8'), sealBefore);
  assert.equal(run('roll', 'd20').status, 2);
});

test('parallel commands do not fail with a locked database', async () => {
  const { env, dir, run } = install();
  run('init');
  const runOne = (...args) =>
    new Promise((resolveRun) => {
      const child = spawn('node', [cli, ...args], { cwd: dir, env });
      child.on('close', (status) => resolveRun(status));
    });
  const jobs = [];
  for (let i = 0; i < 20; i++) jobs.push(runOne('honor', 'show'), runOne('roll', 'd20'));
  const statuses = await Promise.all(jobs);
  assert.deepEqual(
    statuses.filter((s) => s !== 0),
    [],
  );
});

const solutionFile = (id, kind = 'reference') => join(root, 'tests', 'quests', 'solutions', `${id}.${kind}.js`);

test('quest list shows every quest of the open rung unsolved with complexity', () => {
  const { run } = install();
  run('init');
  const result = run('quest', 'list');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    result.json.quests.map((q) => [q.id, q.solved]),
    rungQuests(1).map((q) => [q.id, false]),
  );
  assert.ok(result.json.quests.every((q) => q.complexity >= 1));
});

test('quest start writes the stub and a second start does not overwrite edits', () => {
  const { run } = readyGame();
  const first = run('quest', 'start', 'dice-roll');
  assert.equal(first.json.created, true);
  appendFileSync(first.json.file, '// my edit\n');
  const second = run('quest', 'start', 'dice-roll');
  assert.equal(second.json.created, false);
  assert.match(readFileSync(second.json.file, 'utf8'), /my edit/);
});

test('full loop: start, solve, check passes with tone, judge clean, progress, honor up', () => {
  const { run } = readyGame();
  const started = run('quest', 'start', 'dice-roll');
  copyFileSync(solutionFile('dice-roll'), started.json.file);
  const checked = run('quest', 'check', 'dice-roll');
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual([checked.json.status, checked.json.next, checked.json.tone], ['pass', 'judge', 'gentle']);
  const judged = run('quest', 'judge', 'dice-roll', 'clean', 'looks honest');
  assert.deepEqual([judged.json.solved, judged.json.honor], [true, 8]);
  assert.deepEqual(run('quest', 'progress').json.solved, ['dice-roll']);
  assert.equal(run('honor', 'show').json.honor, 8);
});

test('quest check on a failing file prints got and expected and exits 0 with next retry', () => {
  const game = readyGame();
  const { run } = game;
  markSolvedBefore(game.db(), 1, 'array-sum');
  const started = run('quest', 'start', 'array-sum');
  copyFileSync(solutionFile('array-sum', 'wrong'), started.json.file);
  const checked = run('quest', 'check', 'array-sum');
  assert.equal(checked.status, 0);
  assert.equal(checked.json.status, 'fail');
  assert.equal(checked.json.next, 'retry');
  assert.ok(checked.json.got && checked.json.expected);
  assert.equal(checked.json.tone, undefined);
});

test('an infinite-loop player file returns status timeout and the CLI still exits 0', () => {
  const game = readyGame();
  const { run } = game;
  markSolvedBefore(game.db(), 1, 'string-shout');
  const started = run('quest', 'start', 'string-shout');
  writeFileSync(started.json.file, 'export function shout() { while (true) {} }\n');
  const checked = run('quest', 'check', 'string-shout');
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.status, 'timeout');
});

test('link check classifies a legal and an illegal link; link use lowers honor for illegal ones', () => {
  const { run } = install();
  run('init');
  assert.equal(run('link', 'check', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript').json.legal, true);
  assert.equal(run('link', 'check', 'https://stackoverflow.com/q/1').json.legal, false);
  const legal = run('link', 'use', 'dice-roll', 'https://javascript.info/');
  assert.deepEqual([legal.json.legal, legal.json.hintsUsed, legal.json.honor], [true, 1, 0]);
  const illegal = run('link', 'use', 'dice-roll', 'https://stackoverflow.com/q/1');
  assert.deepEqual([illegal.json.legal, illegal.json.hintsUsed, illegal.json.honor], [false, 2, -2]);
});

test('honor event applies the table delta and an unknown kind exits 1 with a JSON error', () => {
  const { run } = install();
  run('init');
  assert.equal(run('honor', 'event', 'swearing', 'cursed at the baker').json.honor, -2);
  const bad = run('honor', 'event', 'moonwalk');
  assert.equal(bad.status, 1);
  assert.match(JSON.parse(bad.stderr.trim()).error, /unknown honor kind/i);
});

test('quest hint logs a hint and extra arguments are rejected on the new commands', () => {
  const { run } = install();
  run('init');
  assert.equal(run('quest', 'hint', 'dice-roll', 'npc_speech', 'the old wizard rambled').json.hintsUsed, 1);
  for (const args of [
    ['quest', 'progress', 'extra'],
    ['link', 'check', 'a', 'b'],
    ['quest', 'list', 'x'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, `${args.join(' ')} should be rejected`);
    assert.match(JSON.parse(result.stderr.trim()).error, /argument/i);
  }
});

test('tampering with the dice blocks quest commands with exit 2', () => {
  const { env, run } = install();
  run('init');
  appendFileSync(env.JSDND_DICE_PATH, '\n// cheat\n');
  assert.equal(run('quest', 'list').status, 2);
  assert.equal(run('quest', 'check', 'dice-roll').status, 2);
});

const HERO_ARGS = [
  'hero',
  'create',
  '--name',
  'Bilbo',
  '--race',
  'hobbit',
  '--class',
  'rogue',
  '--scores',
  '8,15,14,8,8,15',
];
const SETTING_ARGS = [
  'world',
  'setting',
  '--source',
  SETTING.source,
  '--name',
  SETTING.name,
  '--desc',
  SETTING.description,
  '--voice',
  SETTING.voice,
];

function readyGame() {
  const game = install();
  game.run('init');
  assert.equal(game.run(...HERO_ARGS).status, 0);
  assert.equal(game.run(...SETTING_ARGS).status, 0);
  const fill = game.run('world', 'fill', '--data', JSON.stringify(goodWorld()));
  assert.equal(fill.status, 0, fill.stderr);
  return game;
}

// Story errands can no longer be added from the command line; older saves still hold them. This writes one the
// way an older version did.
const legacyStory = (game, title, brief, giver) => addStoryTask(game.db(), 1, { title, brief, giver });

test('rules lists the standard races with bonuses, the classes, and the point buy table', () => {
  const { run } = install();
  run('init');
  const races = run('rules', 'races').json;
  assert.equal(races.races.length, 9);
  assert.deepEqual(races.races.find((r) => r.name === 'dwarf').bonuses, { CON: 2 });
  assert.equal(races.aliases.hobbit, 'halfling');
  assert.equal(run('rules', 'classes').json.classes.length, 12);
  const pointbuy = run('rules', 'pointbuy').json;
  assert.deepEqual([pointbuy.budget, pointbuy.min, pointbuy.max, pointbuy.costs['15']], [27, 8, 15, 9]);
});

test('hero create stores a valid hero and rejects an invalid spread with exit 1 and nothing written', () => {
  const { run } = install();
  run('init');
  const bad = run(
    'hero',
    'create',
    '--name',
    'Bilbo',
    '--race',
    'elf',
    '--class',
    'rogue',
    '--scores',
    '15,15,15,15,8,8',
  );
  assert.equal(bad.status, 1);
  assert.match(JSON.parse(bad.stderr.trim()).error, /points/i);
  assert.equal(run('hero', 'show').status, 1);
  const good = run(...HERO_ARGS);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.json.hero.race, 'halfling');
  assert.deepEqual(good.json.hero.abilities.DEX, { base: 15, traitAdjust: 2 });
});

test('a custom race round trip with approved bonuses and a description', () => {
  const { run } = install();
  run('init');
  const result = run(
    'hero',
    'create',
    '--name',
    'Zed',
    '--race',
    'Zorbian',
    '--class',
    'wizard',
    '--scores',
    '8,8,8,15,8,8',
    '--bonuses',
    'INT=2,STR=-1',
    '--race-desc',
    '- Glass skin that hums.',
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.json.hero.abilities.INT, { base: 15, traitAdjust: 2 });
  assert.deepEqual(result.json.hero.abilities.STR, { base: 8, traitAdjust: -1 });
  assert.equal(result.json.hero.raceDescription, '- Glass skin that hums.');
});

test('world setting, skeleton, fill, and status round trip until complete', () => {
  const { run } = install();
  run('init');
  assert.deepEqual(run('world', 'status').json.missing, ['setting', 'locations', 'npcs']);
  const skeleton = run('world', 'skeleton').json;
  assert.equal(skeleton.locations.length, 6);
  assert.equal(skeleton.npcs.length, 7);
  assert.equal(skeleton.start, 'L1');
  assert.equal(run(...SETTING_ARGS).status, 0);
  const fill = run('world', 'fill', '--data', JSON.stringify(goodWorld()));
  assert.deepEqual([fill.json.locations, fill.json.npcs], [6, 7]);
  assert.equal(run('world', 'status').json.complete, true);
});

test('world fill rejects a banned phrase and names it, and bad JSON', () => {
  const { run } = install();
  run('init');
  const world = goodWorld();
  world.npcs.N3.description = 'Feel free to ask me anything.';
  const banned = run('world', 'fill', '--data', JSON.stringify(world));
  assert.equal(banned.status, 1);
  assert.match(JSON.parse(banned.stderr.trim()).error, /feel free to/i);
  const broken = run('world', 'fill', '--data', '{not json');
  assert.equal(broken.status, 1);
  assert.match(JSON.parse(broken.stderr.trim()).error, /json/i);
  assert.equal(run('world', 'status').json.npcsFilled, 0);
});

test('look, go, and talk work end to end after fill, and going to a non-exit exits 1', () => {
  const { run } = readyGame();
  assert.equal(run('look').json.location.slot, 'L1');
  assert.equal(run('go', 'L2').json.location.slot, 'L2');
  assert.equal(run('look').json.location.name, 'Place 2');
  const bad = run('go', 'L6');
  assert.equal(bad.status, 1);
  assert.match(JSON.parse(bad.stderr.trim()).error, /not an exit/i);
  run('go', 'place 1');
  assert.equal(run('talk', 'N1').json.offer.questId, 'dice-roll');
});

test('voice lint returns hits for AI-speak and ok for clean prose', () => {
  const { run } = install();
  run('init');
  assert.deepEqual(run('voice', 'lint', 'Great question, traveler.').json, {
    ok: true,
    lint: false,
    hits: ['great question'],
  });
  assert.deepEqual(run('voice', 'lint', 'The bridge is out.').json, { ok: true, lint: true, hits: [] });
});

test('each command accepts only its own options and no extra arguments', () => {
  const { run } = readyGame();
  const rejected = [
    ['look', 'extra'],
    ['world', 'status', '--data', 'x'],
    ['rules', 'races', 'x'],
    ['voice', 'lint', 'a', 'b'],
    ['quest', 'list', '--context', 'hi'],
    ['roll', 'd20', '--roll', '3'],
    ['go', 'L2', 'L3'],
  ];
  for (const args of rejected) {
    const result = run(...args);
    assert.equal(result.status, 1, `${args.join(' ')} should be rejected`);
    assert.ok(JSON.parse(result.stderr.trim()).error.length > 0);
  }
});

test('dash-led and negative values inside options are accepted as values', () => {
  const { run } = install();
  run('init');
  const result = run(
    'world',
    'setting',
    '--source',
    'written',
    '--name',
    '- Odd Name',
    '--desc',
    '-5 degrees and falling',
    '--voice',
    '- terse',
  );
  assert.equal(result.status, 0, result.stderr);
});

test('tampering with the dice blocks the new commands with exit 2', () => {
  const { env, run } = readyGame();
  appendFileSync(env.JSDND_DICE_PATH, '\n// cheat\n');
  assert.equal(run('look').status, 2);
  assert.equal(run('go', 'L2').status, 2);
  assert.equal(run('world', 'status').status, 2);
});

test('world show returns the setting with its voice, and errors before one is set', () => {
  const { run } = install();
  run('init');
  const early = run('world', 'show');
  assert.equal(early.status, 1);
  assert.match(JSON.parse(early.stderr.trim()).error, /no setting/i);
  assert.equal(run(...SETTING_ARGS).status, 0);
  const shown = run('world', 'show');
  assert.deepEqual(shown.json.setting, {
    source: SETTING.source,
    name: SETTING.name,
    description: SETTING.description,
    voice: SETTING.voice,
  });
});

test('world fill can read its JSON from stdin, so apostrophes in names are safe', () => {
  const { run, runInput } = install();
  run('init');
  const world = goodWorld();
  world.locations.L1.name = "Smith's Forge";
  world.locations.L1.description = "Where the smith's hammer never rests and nobody ain't busy.";
  const result = runInput(JSON.stringify(world), 'world', 'fill', '--data', '-');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual([result.json.locations, result.json.npcs], [6, 7]);
  const empty = runInput('', 'world', 'fill', '--data', '-');
  assert.equal(empty.status, 1);
  assert.match(JSON.parse(empty.stderr.trim()).error, /json/i);
});

test('hero new is not advertised in the usage the Master sees', () => {
  const { run } = install();
  const result = run();
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr.trim()).error.includes('hero new'), false);
});

test('onboarding can be redone: hero create twice, then the world, until the adventure begins', () => {
  const { run } = install();
  run('init');
  assert.equal(run(...HERO_ARGS).status, 0);
  const again = run(
    'hero',
    'create',
    '--name',
    'Legolas',
    '--race',
    'elf',
    '--class',
    'ranger',
    '--scores',
    '8,15,8,8,14,8',
  );
  assert.equal(again.status, 0, again.stderr);
  assert.equal(run('hero', 'show').json.hero.name, 'Legolas');
  assert.equal(run(...SETTING_ARGS).status, 0);
  assert.equal(run('world', 'fill', '--data', JSON.stringify(goodWorld())).status, 0);
  const late = run(
    'hero',
    'create',
    '--name',
    'Gimli',
    '--race',
    'dwarf',
    '--class',
    'fighter',
    '--scores',
    '15,8,14,8,8,8',
  );
  assert.equal(late.status, 1);
  assert.match(JSON.parse(late.stderr.trim()).error, /already have a hero/i);
});

test('a stray hero new does not block onboarding, and quests stay shut until the world is ready', () => {
  const { run } = install();
  run('init');
  assert.equal(run('hero', 'new', 'Bilbo', 'hobbit', 'rogue').status, 0);
  const early = run('quest', 'start', 'dice-roll');
  assert.equal(early.status, 1);
  assert.match(JSON.parse(early.stderr.trim()).error, /not ready/i);
  assert.equal(run('quest', 'check', 'dice-roll').status, 1);
  assert.equal(run(...HERO_ARGS).status, 0);
  assert.equal(run(...SETTING_ARGS).status, 0);
  const fill = run('world', 'fill', '--data', JSON.stringify(goodWorld()));
  assert.equal(fill.status, 0, fill.stderr);
  assert.equal(run('world', 'status').json.complete, true);
});

const MOVE_PROBLEM = {
  title: 'Add two numbers',
  brief: 'Write solve(a, b) that returns the sum.',
  difficulty: 1,
  tier: 5,
  tests: [
    { args: [1, 2], expected: 3 },
    { args: [2, 2], expected: 4 },
    { args: [10, -3], expected: 7 },
  ],
  reference: 'export function solve(a, b) { return a + b; }',
};

test('npc warn counts warnings and a full fight can be played to the end through the CLI', () => {
  const { run } = readyGame();
  assert.deepEqual(run('npc', 'warn', 'N1', 'behind the counter').json, { ok: true, warnings: 1, mayFight: false });
  const early = run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'npc');
  assert.equal(early.status, 1);
  assert.match(JSON.parse(early.stderr.trim()).error, /warning/i);
  run('npc', 'warn', 'N1', 'again');
  assert.equal(run('npc', 'warn', 'N1', 'still').json.mayFight, true);

  const begun = run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'npc');
  assert.equal(begun.status, 0, begun.stderr);
  assert.equal(begun.json.fight.enemy.hpMax, 6);
  let state = begun.json.fight;
  for (let i = 0; i < 40 && state.status === 'open'; i++) {
    const turn = run('fight', 'attack');
    assert.equal(turn.status, 0, turn.stderr);
    state = turn.json.fight;
  }
  assert.ok(['won', 'lost'].includes(state.status), `fight ended as ${state.status}`);
  assert.equal(run('fight', 'state').json.fight, null);
  assert.equal(run('fight', 'attack').status, 1);
});

test('fight flee ends the fight, and bad tiers or aggressors exit 1', () => {
  const { run } = readyGame();
  assert.equal(run('fight', 'begin', '--npc', 'N1', '--tier', 'giant', '--aggressor', 'hero').status, 1);
  assert.equal(run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'bystander').status, 1);
  assert.equal(run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero').status, 0);
  assert.equal(run('fight', 'flee').json.fight.status, 'fled');
});

test('an advanced move: propose from stdin, then a correct solution wins and a wrong one loses the turn', () => {
  const game = readyGame();
  const { run, runInput } = game;
  run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero');
  const proposal = runInput(JSON.stringify(MOVE_PROBLEM), 'move', 'propose', '--data', '-');
  assert.equal(proposal.status, 0, proposal.stderr);
  assert.equal(proposal.json.tests, undefined);
  writeFileSync(proposal.json.file, 'export function solve(a, b) { return a + b; }');
  const won = run('move', 'check', String(proposal.json.moveId));
  assert.equal(won.status, 0, won.stderr);
  assert.deepEqual([won.json.moveStatus, won.json.fight.status], ['won', 'won']);

  run('go', 'L2');
  stagedFight(game, 'N2');
  const second = runInput(JSON.stringify(MOVE_PROBLEM), 'move', 'propose', '--data', '-');
  writeFileSync(second.json.file, 'export function solve(a, b) { return a - b; }');
  const lost = run('move', 'check', String(second.json.moveId));
  assert.deepEqual([lost.json.moveStatus, lost.json.fight.enemy.hp], ['failed', 26]);
});

test('a gated action out of combat: tier attempts, a count-only failure, drop, and one boosted roll', () => {
  const { run, runInput } = readyGame();
  const proposal = runInput(JSON.stringify({ ...MOVE_PROBLEM, tier: 2 }), 'move', 'propose', '--data', '-');
  assert.equal(proposal.status, 0, proposal.stderr);
  assert.deepEqual([proposal.json.kind, proposal.json.attempts], ['action', 8]);
  writeFileSync(proposal.json.file, 'export function solve(a, b) { return a === 1 ? 3 : 0; }');
  const miss = run('move', 'check', String(proposal.json.moveId));
  assert.deepEqual([miss.json.moveStatus, miss.json.attemptsLeft, miss.json.check.passed], ['open', 7, 1]);
  assert.doesNotMatch(miss.stdout, /solve\(/);
  writeFileSync(proposal.json.file, 'export function solve(a, b) { return a + b; }');
  assert.equal(run('move', 'check', String(proposal.json.moveId)).json.moveStatus, 'won');
  const roll = run('move', 'roll', String(proposal.json.moveId), 'bonus');
  assert.equal(roll.json.bonus, 4);
  assert.equal(run('move', 'roll', String(proposal.json.moveId), 'advantage').status, 1);
  assert.equal(run('move', 'roll', String(proposal.json.moveId), 'luck').status, 1);

  const next = runInput(JSON.stringify({ ...MOVE_PROBLEM, tier: 1 }), 'move', 'propose', '--data', '-');
  assert.equal(run('move', 'drop', String(next.json.moveId)).json.moveStatus, 'failed');
});

test('a bad move problem is rejected with a readable error and nothing stored', () => {
  const { run, runInput, db } = readyGame();
  run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero');
  const bad = runInput(
    JSON.stringify({ ...MOVE_PROBLEM, reference: 'export function solve(a, b) { return 0; }' }),
    'move',
    'propose',
    '--data',
    '-',
  );
  assert.equal(bad.status, 1);
  assert.match(JSON.parse(bad.stderr.trim()).error, /reference/i);
  assert.equal(count(db(), 'fight_moves'), 0);
});

test('the new combat commands reject extra arguments and foreign options', () => {
  const { run } = readyGame();
  const rejected = [
    ['fight', 'attack', 'extra'],
    ['fight', 'state', 'x'],
    ['npc', 'warn', 'N1', 'a', 'b'],
    ['fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero', '--data', 'x'],
    ['move', 'check', '1', '2'],
    ['move', 'propose', '--name', 'x'],
  ];
  for (const args of rejected) {
    const result = run(...args);
    assert.equal(result.status, 1, `${args.join(' ')} should be rejected`);
    assert.ok(JSON.parse(result.stderr.trim()).error.length > 0);
  }
});

test('tampering with the dice blocks the combat commands with exit 2', () => {
  const { env, run } = readyGame();
  appendFileSync(env.JSDND_DICE_PATH, '\n// cheat\n');
  for (const args of [
    ['fight', 'attack'],
    ['npc', 'warn', 'N1'],
    ['move', 'check', '1'],
  ]) {
    assert.equal(run(...args).status, 2, args.join(' '));
  }
});

// Writes a status line reading straight into the DB, the way game/statusline.js does.
function setReading(game, usedPercent, minutesToReset = 120) {
  const db = game.db();
  db.prepare(
    `INSERT INTO stamina (save_id, used_percent, resets_at, read_at) VALUES (1, ?, ?, ?)
     ON CONFLICT (save_id) DO UPDATE SET used_percent = excluded.used_percent, resets_at = excluded.resets_at, read_at = excluded.read_at`,
  ).run(usedPercent, Math.floor(Date.now() / 1000) + minutesToReset * 60, Date.now());
}

test('stamina show reports the band and penalties, and rejects extra arguments', () => {
  const game = readyGame();
  assert.equal(game.run('stamina', 'show', 'x').status, 1);
  assert.equal(game.run('stamina').status, 1);
  const estimate = game.run('stamina', 'show').json;
  assert.deepEqual([estimate.estimated, estimate.band, estimate.attack, estimate.collapsed], [true, 'fresh', 0, false]);
  setReading(game, 85);
  const tired = game.run('stamina', 'show').json;
  assert.deepEqual(
    [tired.estimated, tired.band, tired.left, tired.attack, tired.ac, tired.mental, tired.collapsed],
    [false, 'weary', 15, -2, -2, true, false],
  );
});

test('look carries a stamina note and every command starts the estimate window', () => {
  const game = readyGame();
  const view = game.run('look').json;
  assert.deepEqual(view.stamina, { band: 'fresh', collapsed: false });
  assert.ok(game.db().prepare('SELECT window_started_at AS w FROM stamina WHERE save_id = 1').get().w > 0);
});

test('a tired hero swings with the attack penalty from the current band', () => {
  const attackBonusUsed = (game) => {
    game.run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero');
    game.run('fight', 'attack');
    const db = game.db();
    const detail = db.prepare("SELECT detail FROM fight_log WHERE actor = 'hero' AND action = 'attack'").get().detail;
    const total = Number(/\((\d+) vs AC/.exec(detail)[1]);
    const d20 = JSON.parse(db.prepare("SELECT results FROM dice_rolls WHERE context = 'hero attack'").get().results)[0];
    return total - d20;
  };
  assert.equal(attackBonusUsed(readyGame()), 5);
  const tired = readyGame();
  setReading(tired, 85);
  assert.equal(attackBonusUsed(tired), 3);
});

test('collapse blocks every play command with the place and hours, and leaves read-only ones alone', () => {
  const game = readyGame();
  stagedFight(game, 'N1');
  setReading(game, 99, 150);
  const blocked = [
    ['go', 'L2'],
    ['talk', 'N1'],
    ['roll', '1d20'],
    ['npc', 'warn', 'N1'],
    ['fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero'],
    ['fight', 'attack'],
    ['fight', 'flee'],
    ['move', 'propose', '--data', '-'],
    ['move', 'check', '1'],
    ['quest', 'start', 'dice-roll'],
    ['quest', 'check', 'dice-roll'],
    ['quest', 'judge', 'dice-roll', 'clean'],
    ['quest', 'hint', 'dice-roll', 'npc_speech'],
    ['link', 'use', 'dice-roll', 'https://developer.mozilla.org/'],
  ];
  for (const args of blocked) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    const error = JSON.parse(result.stderr.trim());
    assert.deepEqual([error.collapsed, error.location, error.hours], [true, 'Place 1', 3], args.join(' '));
    assert.match(error.error, /completely tired/i);
  }
  for (const args of [
    ['look'],
    ['stamina', 'show'],
    ['hero', 'show'],
    ['honor', 'show'],
    ['world', 'status'],
    ['integrity', 'check'],
    ['quest', 'list'],
    ['fight', 'state'],
  ]) {
    assert.equal(game.run(...args).status, 0, args.join(' '));
  }
  assert.equal(game.run('fight', 'state').json.fight.status, 'open');
});

test('the open fight resumes once the reading is from a window that has reset', () => {
  const game = readyGame();
  stagedFight(game, 'N1');
  setReading(game, 99);
  assert.equal(game.run('fight', 'attack').status, 1);
  setReading(game, 99, -5);
  const resumed = game.run('fight', 'attack');
  assert.equal(resumed.status, 0, resumed.stderr);
});

test('a tampered dice file still exits 2 during a collapse', () => {
  const game = readyGame();
  setReading(game, 99);
  appendFileSync(game.env.JSDND_DICE_PATH, '\n// cheat\n');
  assert.equal(game.run('go', 'L2').status, 2);
});

test('collapse also stops honor edits and the legacy fight commands', () => {
  const game = readyGame();
  setReading(game, 99);
  for (const args of [
    ['honor', 'add', '50', 'quest', 'free honor'],
    ['honor', 'event', 'cheat', 'x'],
    ['fight', 'start', 'brawl'],
    ['fight', 'end', '1', 'won'],
    ['fight', 'log', '1', 'hero', 'attack'],
  ]) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true, args.join(' '));
  }
  assert.equal(game.run('honor', 'show').json.honor, 0);
});

test('look reports the real band and the collapse flag', () => {
  const game = readyGame();
  setReading(game, 85);
  assert.deepEqual(game.run('look').json.stamina, { band: 'weary', collapsed: false });
  setReading(game, 99);
  assert.deepEqual(game.run('look').json.stamina, { band: 'collapsed', collapsed: true });
});

test('a tired hero is hit more easily from the first enemy turn of fight begin', () => {
  const game = readyGame();
  setReading(game, 85);
  let seen = null;
  for (let i = 0; i < 80 && seen === null; i++) {
    const begun = game.run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero');
    const miss = begun.json.fight.log.map((l) => /misses \(\d+ vs AC (\d+)\)/.exec(l.detail ?? '')).find(Boolean);
    if (miss) seen = Number(miss[1]);
    game.run('fight', 'flee');
  }
  assert.equal(seen, 11);
});

test('move check uses the tired attack bonus for the sure hit it grants', () => {
  const game = readyGame();
  setReading(game, 85);
  stagedFight(game, 'N1');
  const proposal = game.runInput(JSON.stringify(MOVE_PROBLEM), 'move', 'propose', '--data', '-');
  writeFileSync(proposal.json.file, 'export function solve(a, b) { return a + b; }');
  const won = game.run('move', 'check', String(proposal.json.moveId));
  assert.equal(won.json.moveStatus, 'won');
  const db = game.db();
  const detail = db.prepare("SELECT detail FROM fight_log WHERE actor = 'hero' AND action = 'attack'").get().detail;
  const total = Number(/\((\d+) vs AC/.exec(detail)[1]);
  const d20 = JSON.parse(db.prepare("SELECT results FROM dice_rolls WHERE context = 'hero attack'").get().results)[0];
  assert.equal(total - d20, 3);
});

// A fight the tests can trust: the hero goes first and the enemy never lands a blow, so real dice
// can never end it before the test gets to look at it. Built through the library, then driven by the CLI.
function stagedFight(game, npcSlot, tier = 'tough') {
  return beginFight(game.db(), 1, { npcSlot, tier, aggressor: 'hero', rng: () => 0.01 });
}

function solveAllQuests(game) {
  const db = game.db();
  const playerDir = game.env.JSDND_PLAYER_DIR;
  mkdirSync(playerDir, { recursive: true });
  for (const quest of QUESTS) {
    copyFileSync(
      join(root, 'tests', 'quests', 'solutions', `${quest.id}.reference.js`),
      join(playerDir, `${quest.id}.js`),
    );
    checkQuest(db, 1, quest.id, { playerDir, timeoutMs: 15000 });
    judgeQuest(db, 1, quest.id, 'clean', null, { playerDir });
  }
}

// A save from before the guard: every built quest solved and a boss win already on record.
function oldSaveWithBossWin(game) {
  solveAllQuests(game);
  const db = game.db();
  const at = new Date(Date.now() + 5).toISOString();
  db.prepare(
    "INSERT INTO fights (save_id, started_at, ended_at, trigger_reason, outcome, npc_slot) VALUES (1, ?, ?, 'x', 'won', 'N7')",
  ).run(at, at);
}

test('the final boss is refused through the CLI until every quest is solved', () => {
  const game = readyGame();
  game.db().prepare("UPDATE heroes SET location_slot = 'L6' WHERE save_id = 1").run();
  const result = game.run('fight', 'begin', '--npc', 'N7', '--tier', 'tough', '--aggressor', 'hero');
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stderr.trim()).error, /final boss|quest/i);
});

test('ending build refuses while the ladder is incomplete, even for a save that already beat the boss, and is not advertised', () => {
  const game = readyGame();
  const locked = game.run('ending', 'build');
  assert.equal(locked.status, 1);
  assert.equal(JSON.parse(locked.stderr.trim()).collapsed, undefined);
  assert.equal(game.run('ending', 'build', 'extra').status, 1);
  assert.equal(game.run('ending').status, 1);

  oldSaveWithBossWin(game);
  const refused = game.run('ending', 'build');
  assert.equal(refused.status, 1);
  assert.match(JSON.parse(refused.stderr.trim()).error, /road ahead is still being built/i);
  assert.equal(game.run('ending', 'build', '--force').status, 1);

  const usage = game.run();
  assert.doesNotMatch(usage.stderr, /ending/i);
  setReading(game, 99);
  const collapsed = game.run('ending', 'build');
  assert.equal(collapsed.status, 1);
  assert.equal(JSON.parse(collapsed.stderr.trim()).collapsed, undefined, 'ending build is not a play action');
});

test('the boss is refused through the CLI with the road message while the ladder is incomplete, whatever is solved', () => {
  const game = readyGame();
  solveAllQuests(game);
  game.db().prepare("UPDATE heroes SET location_slot = 'L6' WHERE save_id = 1").run();
  const result = game.run('fight', 'begin', '--npc', 'N7', '--tier', 'tough', '--aggressor', 'hero');
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stderr.trim()).error, /road ahead is still being built/i);
  assert.equal(game.run('fight', 'state').json.fight, null);
});

test('the legacy fight end cannot close a combat fight, so the boss cannot be won on paper', () => {
  const game = readyGame();
  solveAllQuests(game);
  const db = game.db();
  db.prepare("UPDATE heroes SET location_slot = 'L6' WHERE save_id = 1").run();
  // The guard refuses the real boss fight while the ladder is incomplete, so write the fight as the engine would.
  db.prepare(
    "INSERT INTO fights (save_id, started_at, trigger_reason, npc_slot, aggressor, enemy_name, enemy_tier, enemy_hp, enemy_hp_max, enemy_ac, hero_hp, hero_hp_max) VALUES (1, ?, 'x', 'N7', 'hero', 'Boss', 'tough', 26, 26, 14, 12, 12)",
  ).run(new Date().toISOString());
  const forged = game.run('fight', 'end', '1', 'won');
  assert.equal(forged.status, 1);
  assert.match(JSON.parse(forged.stderr.trim()).error, /fight attack|combat/i);
  assert.equal(game.run('fight', 'state').json.fight.status, 'open');
  assert.equal(game.run('ending', 'build').status, 1);
  assert.equal(game.run('fight', 'log', '1', 'hero', 'attack').status, 1);
});

test('the legacy fight commands still work for a plain logged fight', () => {
  const game = readyGame();
  const started = game.run('fight', 'start', 'a tavern brawl');
  assert.equal(game.run('fight', 'log', String(started.json.fightId), 'hero', 'swing').status, 0);
  assert.equal(game.run('fight', 'end', String(started.json.fightId), 'won').status, 0);
});

const MESSY_SHOUT = 'export function shout(text) {\n  var t = text.trim().toUpperCase()\n  return t + "!"\n}\n';

function messyShout(game) {
  markSolvedBefore(game.db(), 1, 'string-shout');
  mkdirSync(game.env.JSDND_PLAYER_DIR, { recursive: true });
  writeFileSync(join(game.env.JSDND_PLAYER_DIR, 'string-shout.js'), MESSY_SHOUT);
}

test('quest check carries the style result on a pass, and quest style shows it again', () => {
  const game = readyGame();
  messyShout(game);
  const checked = game.run('quest', 'check', 'string-shout');
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.json.status, 'pass');
  assert.equal(checked.json.style.ok, false);
  assert.ok(checked.json.style.problems.some((p) => /no-var/.test(p)));
  const again = game.run('quest', 'style', 'string-shout');
  assert.deepEqual(again.json.problems, checked.json.style.problems);
  assert.equal(game.run('quest', 'style', 'string-shout', 'extra').status, 1);
  assert.equal(game.run('quest', 'style').status, 1);
});

test('quest start hands over the style directions', () => {
  const game = readyGame();
  markSolvedBefore(game.db(), 1, 'string-shout');
  const started = game.run('quest', 'start', 'string-shout');
  assert.equal(started.json.style.general.length, 9);
});

test('declining the style costs 2 honor once, and a clean file has nothing to decline', () => {
  const game = readyGame();
  messyShout(game);
  assert.equal(game.run('quest', 'style-decline', 'string-shout').status, 1);
  game.run('quest', 'check', 'string-shout');
  const declined = game.run('quest', 'style-decline', 'string-shout');
  assert.equal(declined.status, 0, declined.stderr);
  assert.equal(declined.json.honor, -2);
  assert.equal(game.run('quest', 'style-decline', 'string-shout').status, 1);
  assert.equal(game.run('honor', 'show').json.honor, -2);
  assert.equal(game.run('quest', 'style-decline', 'string-shout', 'x').status, 1);
});

test('style commands are listed in the usage and blocked while collapsed', () => {
  const game = readyGame();
  const usage = game.run().stderr;
  assert.match(usage, /quest style <id>/);
  assert.match(usage, /quest style-decline <id>/);
  setReading(game, 99);
  for (const args of [
    ['quest', 'style', 'string-shout'],
    ['quest', 'style-decline', 'string-shout'],
  ]) {
    const result = game.run(...args);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true);
  }
});

test('quest start, check, and list print the real file path under the player folder', () => {
  const game = readyGame();
  const where = (id) => join(game.env.JSDND_PLAYER_DIR, `${id}.js`);
  assert.equal(game.run('quest', 'start', 'dice-roll').json.file, where('dice-roll'));
  copyFileSync(solutionFile('dice-roll'), where('dice-roll'));
  assert.equal(game.run('quest', 'check', 'dice-roll').json.file, where('dice-roll'));
  const files = game.run('quest', 'list').json.quests.map((q) => q.file);
  assert.deepEqual(
    files,
    rungQuests(1).map((q) => where(q.id)),
  );
});

test('editing rolls.js exits 2 like editing the dice, and the message names both files', () => {
  const game = readyGame();
  appendFileSync(game.env.JSDND_ROLLS_PATH, '\n// rigged\n');
  const result = game.run('look');
  assert.equal(result.status, 2);
  assert.equal(result.json.tamper, true);
  assert.match(result.json.message, /game\/dice\.js/);
  assert.match(result.json.message, /game\/rolls\.js/);
  assert.equal(game.run('look').json.reset, false);
});

test('quest revoke takes a judged solve back, costs the cheat penalty once, and is in the usage', () => {
  const game = readyGame();
  markSolved(game.db(), 1, 'dice-roll');
  assert.match(game.run().stderr, /quest revoke <id>/);
  const revoked = game.run('quest', 'revoke', 'dice-roll', 'copied the dice file');
  assert.equal(revoked.status, 0, revoked.stderr);
  assert.deepEqual([revoked.json.revoked, revoked.json.honor], [true, -15]);
  assert.deepEqual(game.run('quest', 'progress').json.solved, []);
  assert.equal(game.run('quest', 'revoke', 'dice-roll', 'again').status, 1);
  assert.equal(game.run('quest', 'revoke').status, 1);
  assert.equal(game.run('quest', 'revoke', 'dice-roll', 'a', 'b').status, 1);
});

test('quest revoke is blocked while the hero is collapsed', () => {
  const game = readyGame();
  markSolved(game.db(), 1, 'dice-roll');
  setReading(game, 99);
  const result = game.run('quest', 'revoke', 'dice-roll', 'x');
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr.trim()).collapsed, true);
});

test('tampering with the dice blocks all seven combat commands with exit 2', () => {
  const game = readyGame();
  appendFileSync(game.env.JSDND_DICE_PATH, '\n// cheat\n');
  const commands = [
    ['npc', 'warn', 'N1', 'x'],
    ['fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero'],
    ['fight', 'attack'],
    ['fight', 'flee'],
    ['fight', 'state'],
    ['move', 'propose', '--data', '-'],
    ['move', 'check', '1'],
  ];
  for (const args of commands) assert.equal(game.run(...args).status, 2, args.join(' '));
});

test('lang show and lang set work, reject bad input, and are not blocked by a collapse', () => {
  const game = readyGame();
  const shown = game.run('lang', 'show').json;
  assert.deepEqual([shown.language, shown.effective], [null, 'en']);
  assert.deepEqual(shown.available, [
    { code: 'en', name: 'English' },
    { code: 'uk', name: 'Українська' },
  ]);
  const set = game.run('lang', 'set', 'uk');
  assert.equal(set.status, 0, set.stderr);
  assert.deepEqual([set.json.language, set.json.effective], ['uk', 'uk']);
  assert.match(set.json.message, /Мову змінено/);
  assert.equal(game.run('lang', 'show').json.language, 'uk');
  for (const args of [
    ['lang'],
    ['lang', 'set'],
    ['lang', 'set', 'de'],
    ['lang', 'set', 'uk', 'extra'],
    ['lang', 'show', 'x'],
    ['lang', 'nope'],
  ]) {
    assert.equal(game.run(...args).status, 1, args.join(' '));
  }
  assert.equal(game.run('lang', 'show').json.language, 'uk');
  assert.match(game.run().stderr, /lang show/);
  setReading(game, 99);
  assert.equal(game.run('lang', 'show').status, 0);
  assert.equal(game.run('lang', 'set', 'en').status, 0);
});

test('voice lint follows the language of the save', () => {
  const game = readyGame();
  assert.deepEqual(game.run('voice', 'lint', 'Чудове запитання, мандрівнику.').json.hits, []);
  game.run('lang', 'set', 'uk');
  assert.deepEqual(game.run('voice', 'lint', 'Чудове запитання, мандрівнику.').json, {
    ok: true,
    lint: false,
    hits: ['чудове запитання'],
  });
  assert.deepEqual(game.run('voice', 'lint', 'Великий міст зруйновано.').json.hits, []);
});

test('voice lint works before there is any save, in English', () => {
  const { run } = install();
  assert.deepEqual(run('voice', 'lint', 'Great question, traveler.').json.hits, ['great question']);
});

test('lang show hands the Master the pack of the language in use, and the pack follows lang set', () => {
  const game = readyGame();
  const english = game.run('lang', 'show').json.pack;
  assert.deepEqual(Object.keys(english).sort(), ['bannedPhrases', 'glossary', 'roast', 'voiceTips']);
  assert.ok(english.bannedPhrases.includes('great question'));
  assert.deepEqual(english.glossary, []);

  game.run('lang', 'set', 'uk');
  const ukrainian = game.run('lang', 'show').json.pack;
  assert.ok(ukrainian.bannedPhrases.includes('чудове запитання'));
  assert.ok(ukrainian.glossary.some((e) => e.english === 'closure'));
  assert.match(ukrainian.roast.rule, /нещадно/);

  game.run('lang', 'set', 'en');
  assert.ok(game.run('lang', 'show').json.pack.bannedPhrases.includes('great question'));
});

test('lang set returns the pack too, so the Master has it the moment the language changes', () => {
  const game = readyGame();
  const set = game.run('lang', 'set', 'uk').json;
  assert.ok(set.pack.glossary.length > 10);
});

test('rules races and classes show display names and aliases for the language, with identical keys and bonuses', () => {
  const game = readyGame();
  const english = game.run('rules', 'races').json;
  const halflingEn = english.races.find((r) => r.name === 'halfling');
  assert.deepEqual([halflingEn.display, halflingEn.aliases.includes('hobbit')], ['Halfling', true]);

  game.run('lang', 'set', 'uk');
  const ukrainian = game.run('rules', 'races').json;
  const halflingUk = ukrainian.races.find((r) => r.name === 'halfling');
  assert.deepEqual([halflingUk.display, halflingUk.aliases.includes('гобіт')], ['напіврослик', true]);
  assert.deepEqual(
    ukrainian.races.map((r) => [r.name, r.bonuses]),
    english.races.map((r) => [r.name, r.bonuses]),
  );

  const classes = game.run('rules', 'classes').json;
  assert.deepEqual(classes.classes.slice().sort(), game.run('rules', 'classes').json.classes.slice().sort());
  assert.equal(classes.details.find((c) => c.name === 'wizard').display, 'чарівник');
  assert.equal(typeof classes.aliases, 'object');
});

test('a hero created with Ukrainian names is shown with display names, and English typed in a Ukrainian game works', () => {
  const game = install();
  game.run('init');
  game.run('lang', 'set', 'uk');
  const made = game.run(
    'hero',
    'create',
    '--name',
    'Більбо',
    '--race',
    'гобіт',
    '--class',
    'чарівник',
    '--scores',
    '8,15,14,8,8,15',
  );
  assert.equal(made.status, 0, made.stderr);
  assert.deepEqual([made.json.hero.race, made.json.hero.heroClass], ['halfling', 'wizard']);
  assert.deepEqual([made.json.hero.raceDisplay, made.json.hero.classDisplay], ['напіврослик', 'чарівник']);
  const shown = game.run('hero', 'show').json.hero;
  assert.deepEqual([shown.raceDisplay, shown.classDisplay], ['напіврослик', 'чарівник']);

  game.run('lang', 'set', 'en');
  const shownEn = game.run('hero', 'show').json.hero;
  assert.deepEqual([shownEn.race, shownEn.raceDisplay, shownEn.classDisplay], ['halfling', 'Halfling', 'Wizard']);

  const other = install();
  other.run('init');
  other.run('lang', 'set', 'uk');
  const typedEnglish = other.run(
    'hero',
    'create',
    '--name',
    'Bilbo',
    '--race',
    'hobbit',
    '--class',
    'wizard',
    '--scores',
    '8,15,14,8,8,15',
  );
  assert.equal(typedEnglish.status, 0, typedEnglish.stderr);
  assert.equal(typedEnglish.json.hero.raceDisplay, 'напіврослик');
});

// Every key path of a JSON value, so two answers can be compared by shape and not by text.
function shape(value, path = '') {
  if (Array.isArray(value)) return value.length ? shape(value[0], `${path}[]`) : [`${path}[]`];
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .flatMap((key) => shape(value[key], `${path}.${key}`));
  }
  return [path];
}

test('the quest and move answers have the same shape in both languages, and the ids never change', () => {
  const runIn = (language) => {
    const game = readyGame();
    game.run('lang', 'set', language);
    markSolvedBefore(game.db(), 1, 'string-shout');
    const list = game.run('quest', 'list').json;
    const started = game.run('quest', 'start', 'string-shout').json;
    writeFileSync(started.file, 'export function shout(text) { return text; }\n');
    const failed = game.run('quest', 'check', 'string-shout').json;
    writeFileSync(started.file, 'export function shout(text) {\n  return `${text.trim().toUpperCase()}!`;\n}\n');
    const passed = game.run('quest', 'check', 'string-shout').json;
    stagedFight(game, 'N1');
    const proposal = game.runInput(JSON.stringify(MOVE_PROBLEM), 'move', 'propose', '--data', '-').json;
    writeFileSync(proposal.file, 'export function solve(a, b) { return a + b; }');
    const moved = game.run('move', 'check', String(proposal.moveId)).json;
    return { list, started, failed, passed, moved, proposal };
  };
  const english = runIn('en');
  const ukrainian = runIn('uk');
  for (const name of ['list', 'started', 'failed', 'passed', 'moved', 'proposal']) {
    const strip = (value) => shape(JSON.parse(JSON.stringify(value, (k, v) => (k === 'log' ? undefined : v))));
    assert.deepEqual(strip(ukrainian[name]), strip(english[name]), name);
  }
  assert.deepEqual(
    ukrainian.list.quests.map((q) => q.id),
    english.list.quests.map((q) => q.id),
  );
  assert.notEqual(ukrainian.list.quests[0].title, english.list.quests[0].title);
  assert.match(ukrainian.failed.expected, /дає/);
});

test('the collapse line is plural for the hours left, in English and in Ukrainian', () => {
  const game = readyGame();
  const words = [];
  for (const [language, minutes] of [
    ['en', 30],
    ['en', 100],
    ['uk', 30],
    ['uk', 100],
    ['uk', 290],
  ]) {
    game.run('lang', 'set', language);
    setReading(game, 99, minutes);
    const error = JSON.parse(game.run('go', 'L2').stderr.trim());
    assert.equal(error.collapsed, true);
    assert.equal(typeof error.hours, 'number');
    words.push(error.error.split(' ').slice(-2).join(' '));
  }
  assert.deepEqual(words, ['1 hour', '2 hours', '1 годину', '2 години', '5 годин']);
});

test('the Ukrainian collapse line names the place and keeps the machine fields', () => {
  const game = readyGame();
  game.run('lang', 'set', 'uk');
  setReading(game, 99, 100);
  const error = JSON.parse(game.run('go', 'L2').stderr.trim());
  assert.deepEqual([error.collapsed, error.location, error.hours], [true, 'Place 1', 2]);
  assert.match(error.error, /виснажений/);
  assert.match(error.error, /«Place 1»/);
});

// ---- hero vitals, rest, and items
const giveItem = (game) =>
  game
    .db()
    .prepare(
      "INSERT INTO inventory_items (save_id, source, quest_id, created_at) VALUES (1, 'quest', 'dice-roll', 'now')",
    )
    .run();

test('hero show carries health, gold, and the item count', () => {
  const game = readyGame();
  assert.deepEqual(game.run('hero', 'show').json.vitals, { hp: 10, maxHp: 10, gold: 0, items: 0 });
  giveItem(game);
  game.db().prepare('UPDATE heroes SET hp = 4, gold = 7 WHERE save_id = 1').run();
  const vitals = game.run('hero', 'show').json.vitals;
  assert.deepEqual([vitals.hp >= 4, vitals.maxHp, vitals.gold, vitals.items], [true, 10, 7, 1]);
});

test('rest heals a hurt hero for gold at the start, and says why when it cannot', () => {
  const game = readyGame();
  const full = game.run('rest');
  assert.equal(full.status, 1);
  assert.match(JSON.parse(full.stderr.trim()).error, /full health/i);
  game.db().prepare('UPDATE heroes SET hp = 4, hp_updated_at = ? WHERE save_id = 1').run(new Date().toISOString());
  assert.match(JSON.parse(game.run('rest').stderr.trim()).error, /5 gold/);
  game.db().prepare('UPDATE heroes SET gold = 20 WHERE save_id = 1').run();
  const rested = game.run('rest');
  assert.equal(rested.status, 0, rested.stderr);
  assert.deepEqual(rested.json, { ok: true, hp: 10, maxHp: 10, gold: 15, cost: 5 });
  assert.equal(game.run('rest', 'now').status, 1);
});

test('item list and item name work, reject extra arguments, and name an item only once', () => {
  const game = readyGame();
  assert.deepEqual(game.run('item', 'list').json, { ok: true, items: [] });
  giveItem(game);
  const named = game.run('item', 'name', '1', 'Rusty Lucky Die');
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(named.json, { ok: true, id: 1, name: 'Rusty Lucky Die' });
  const listed = game.run('item', 'list').json.items;
  assert.deepEqual(
    listed.map((i) => [i.id, i.name, i.source, i.questId]),
    [[1, 'Rusty Lucky Die', 'quest', 'dice-roll']],
  );
  assert.equal(game.run('item', 'name', '1', 'Again').status, 1);
  assert.equal(game.run('item', 'name', '1').status, 1);
  assert.equal(game.run('item', 'name', 'x', 'Bad').status, 1);
  assert.equal(game.run('item', 'list', 'extra').status, 1);
  assert.equal(game.run('item').status, 1);
});

test('a collapsed hero cannot rest or name an item, but can still list items', () => {
  const game = readyGame();
  giveItem(game);
  setReading(game, 99, 100);
  for (const args of [['rest'], ['item', 'name', '1', 'Blocked']]) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true, args.join(' '));
  }
  assert.equal(game.run('item', 'list').status, 0);
});

test('quest list shows the open unsolved quests with subject and tier, and quest list all shows everything', () => {
  const game = readyGame();
  const fresh = game.run('quest', 'list').json;
  assert.deepEqual(
    fresh.quests.map((q) => [q.id, q.subject, q.tier]),
    rungQuests(1).map((q) => [q.id, q.subject, q.tier]),
  );
  assert.deepEqual(fresh.progress, { solved: 0, total: QUESTS.length });
  markSolved(game.db(), 1, 'dice-roll');
  const after = game.run('quest', 'list').json;
  assert.deepEqual(
    after.quests.map((q) => q.id),
    rungQuests(1)
      .map((q) => q.id)
      .filter((id) => id !== 'dice-roll'),
  );
  assert.deepEqual(after.progress, { solved: 1, total: QUESTS.length });
  const all = game.run('quest', 'list', 'all').json;
  assert.deepEqual(
    all.quests.map((q) => [q.id, q.solved]),
    QUESTS.map((q) => [q.id, q.id === 'dice-roll']),
  );
  assert.equal(game.run('quest', 'list', 'everything').status, 1);
});

// ---- detours: places the Master invents on the go
test('detour enter makes a place, look shows it, detour show and list tell about it, and detour leave goes back', () => {
  const game = readyGame();
  const entered = game.run(
    'detour',
    'enter',
    'The Whispering Forest',
    "Tall pines and the smith's smoke.",
    '--dir',
    'nw',
  );
  assert.equal(entered.status, 0, entered.stderr);
  assert.equal(entered.json.created, true);
  assert.equal(entered.json.detour.name, 'The Whispering Forest');
  assert.equal(game.run('look').json.detour.name, 'The Whispering Forest');
  assert.deepEqual(game.run('look').json.npcs, []);
  const shown = game.run('detour', 'show').json;
  assert.equal(shown.detour.name, 'The Whispering Forest');
  assert.equal(game.run('detour', 'list').json.detours.length, 1);
  const left = game.run('detour', 'leave');
  assert.equal(left.status, 0, left.stderr);
  assert.equal(left.json.detour, null);
  assert.equal(game.run('look').json.detour, null);
  assert.equal(game.run('detour', 'show').json.detour, null);
  const again = game.run('detour', 'enter', 'the whispering forest');
  assert.equal(again.json.created, false);
});

test('go from a detour always works, and a real person is refused with a message that says what to do', () => {
  const game = readyGame();
  game.run('detour', 'enter', 'The Forest', 'Pines.', '--dir', 'n');
  const talk = game.run('talk', 'N1');
  assert.equal(talk.status, 1);
  assert.match(JSON.parse(talk.stderr.trim()).error, /detour leave/);
  const moved = game.run('go', 'L2');
  assert.equal(moved.status, 0, moved.stderr);
  assert.equal(game.run('look').json.detour, null);
});

test('detour commands check their arguments and report bad names as errors, not crashes', () => {
  const game = readyGame();
  assert.equal(game.run('detour').status, 1);
  assert.equal(game.run('detour', 'enter').status, 1);
  assert.equal(game.run('detour', 'enter', 'The Forest').status, 1, 'a new place needs a description');
  assert.equal(game.run('detour', 'enter', 'L2', 'Pines.', '--dir', 'ne').status, 1);
  assert.equal(game.run('detour', 'enter', 'A', 'B', 'C').status, 1);
  assert.equal(game.run('detour', 'leave').status, 1);
  assert.equal(game.run('detour', 'leave', 'extra').status, 1);
  assert.equal(game.run('detour', 'list', 'extra').status, 1);
  assert.equal(game.run('detour', 'dance').status, 1);
});

test('a collapsed hero cannot enter or leave a detour, but can still read them', () => {
  const game = readyGame();
  game.run('detour', 'enter', 'The Forest', 'Pines.', '--dir', 'e');
  setReading(game, 99, 100);
  for (const args of [
    ['detour', 'enter', 'The Cave', 'Dark.'],
    ['detour', 'leave'],
  ]) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true, args.join(' '));
  }
  assert.equal(game.run('detour', 'show').status, 0);
  assert.equal(game.run('detour', 'list').status, 0);
});

test('hero show, resume, and the usage text all know about detours', () => {
  const game = readyGame();
  game.run('detour', 'enter', 'The Forest', 'Pines.', '--dir', 'se');
  const resume = game.run('resume').json;
  assert.equal(resume.here.detour.name, 'The Forest');
  const usage = game.run().stderr;
  assert.match(usage, /detour enter/);
  assert.match(usage, /detour leave/);
});

// ---- invented people
test('npc invent makes a person where the hero stands, talk by name returns the voice, look and detour show list them', () => {
  const game = readyGame();
  game.run('detour', 'enter', 'The Forest', 'Pines.', '--dir', 's');
  const made = game.run('npc', 'invent', 'Old Brann', 'A one-eyed smith with soot in his beard.', 'Gruff and short.');
  assert.equal(made.status, 0, made.stderr);
  assert.equal(made.json.npc.place, 'The Forest');
  assert.deepEqual(game.run('look').json.strangers, [{ name: 'Old Brann' }]);
  const spoken = game.run('talk', 'old brann');
  assert.equal(spoken.status, 0, spoken.stderr);
  assert.equal(spoken.json.npc.voice, 'Gruff and short.');
  assert.equal(spoken.json.npc.improvised, true);
  assert.equal(game.run('detour', 'show').json.people[0].name, 'Old Brann');
  assert.equal(game.run('npc', 'list').json.npcs.length, 1);
  game.run('detour', 'leave');
  assert.equal(game.run('talk', 'Old Brann').status, 1);
});

test('npc commands check their arguments, and a collapsed hero cannot invent but can list', () => {
  const game = readyGame();
  assert.equal(game.run('npc', 'invent').status, 1);
  assert.equal(game.run('npc', 'invent', 'A', 'B').status, 1);
  assert.equal(game.run('npc', 'invent', 'L2', 'd', 'v').status, 1);
  assert.equal(game.run('npc', 'list', 'extra').status, 1);
  assert.equal(game.run('npc', 'dance').status, 1);
  setReading(game, 99, 100);
  const blocked = game.run('npc', 'invent', 'Quick Mara', 'A pickpocket.', 'Sly.');
  assert.equal(blocked.status, 1);
  assert.equal(JSON.parse(blocked.stderr.trim()).collapsed, true);
  assert.equal(game.run('npc', 'list').status, 0);
});

// ---- rewards the Master grants
test('reward gold and reward item pay the hero, show up in hero show and the item count, and reward list shows the ledger', () => {
  const game = readyGame();
  const gold = game.run('reward', 'gold', '12', 'the smith paid for the delivery');
  assert.equal(gold.status, 0, gold.stderr);
  assert.equal(gold.json.gold, 12);
  const item = game.run('reward', 'item', "Brann's lucky nail", 'a thank you');
  assert.equal(item.status, 0, item.stderr);
  assert.equal(item.json.item.source, 'reward');
  const vitals = game.run('hero', 'show').json.vitals;
  assert.deepEqual([vitals.gold, vitals.items], [12, 1]);
  assert.deepEqual(
    game.run('reward', 'list').json.rewards.map((r) => [r.kind, r.amount, r.itemName]),
    [
      ['gold', 12, null],
      ['item', null, "Brann's lucky nail"],
    ],
  );
  assert.equal(game.run('item', 'list').json.items[0].source, 'reward');
});

test('reward commands check their arguments and refuse bad amounts and names as errors', () => {
  const game = readyGame();
  for (const args of [
    ['reward'],
    ['reward', 'gold'],
    ['reward', 'gold', '5'],
    ['reward', 'gold', 'many', 'why'],
    ['reward', 'gold', '0', 'why'],
    ['reward', 'gold', '-3', 'why'],
    ['reward', 'gold', '2.5', 'why'],
    ['reward', 'item', 'Nail'],
    ['reward', 'item', 'L2', 'why'],
    ['reward', 'list', 'extra'],
    ['reward', 'bribe', '1', 'x'],
  ]) {
    assert.equal(game.run(...args).status, 1, args.join(' '));
  }
  assert.equal(game.run('hero', 'show').json.vitals.gold, 0);
});

test('a reward can name a side task with --task, and a task that does not exist is refused', () => {
  const game = readyGame();
  game
    .db()
    .prepare(
      "INSERT INTO side_tasks (save_id, kind, title, brief, status, created_at) VALUES (1, 'story', 't', 'b', 'open', 'now')",
    )
    .run();
  const tied = game.run('reward', 'gold', '4', 'errand done', '--task', '1');
  assert.equal(tied.status, 0, tied.stderr);
  assert.equal(tied.json.reward.sideTaskId, 1);
  assert.equal(game.run('reward', 'gold', '4', 'errand done', '--task', '9').status, 1);
  assert.equal(game.run('reward', 'gold', '4', 'errand done', '--task', 'x').status, 1);
});

test('a collapsed hero cannot be rewarded, but the ledger can still be read', () => {
  const game = readyGame();
  setReading(game, 99, 100);
  for (const args of [
    ['reward', 'gold', '5', 'x'],
    ['reward', 'item', 'Nail', 'x'],
  ]) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true);
  }
  assert.equal(game.run('reward', 'list').status, 0);
});

test('fight begin --improv starts a fight with an enemy the Master made up, and fight attack and flee work on it', () => {
  const game = readyGame();
  const begun = game.run('fight', 'begin', '--improv', 'Road Wolf', '--tier', 'weak', '--aggressor', 'npc');
  assert.equal(begun.status, 0, begun.stderr);
  assert.equal(begun.json.fight.enemy.name, 'Road Wolf');
  assert.equal(game.run('fight', 'state').json.fight.enemy.name, 'Road Wolf');
  assert.equal(game.run('fight', 'attack').status, 0);
  const row = game.db().prepare('SELECT npc_slot FROM fights ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.npc_slot, null);
  game.run('fight', 'flee');
  assert.equal(game.run('fight', 'state').json.fight, null);
});

test('fight begin --improv works from inside a detour, where the real people cannot be fought', () => {
  const game = readyGame();
  assert.equal(game.run('detour', 'enter', 'The Wolf Den', 'A cave that smells of wet fur.', '--dir', 'sw').status, 0);
  assert.equal(game.run('fight', 'begin', '--npc', 'N1', '--tier', 'weak', '--aggressor', 'hero').status, 1);
  const begun = game.run('fight', 'begin', '--improv', 'Den Wolf', '--tier', 'weak', '--aggressor', 'npc');
  assert.equal(begun.status, 0, begun.stderr);
});

test('fight begin takes exactly one of --npc and --improv, and still needs tier and aggressor', () => {
  const game = readyGame();
  const bad = [
    [['fight', 'begin', '--tier', 'weak', '--aggressor', 'hero'], /exactly one/],
    [['fight', 'begin', '--npc', 'N1', '--improv', 'Wolf', '--tier', 'weak', '--aggressor', 'hero'], /exactly one/],
    [['fight', 'begin', '--improv', 'Wolf', '--aggressor', 'hero'], /tier/i],
    [['fight', 'begin', '--improv', 'Wolf', '--tier', 'weak'], /aggressor/i],
    [['fight', 'begin', '--improv', 'Wolf', '--tier', 'epic', '--aggressor', 'hero'], /Unknown tier/],
    [
      ['fight', 'begin', '--improv', 'Wolf', '--tier', 'weak', '--aggressor', 'hero', '--quest', 'dice-roll'],
      /cannot host a quest/,
    ],
    [['fight', 'begin', '--improv', 'N4', '--tier', 'weak', '--aggressor', 'hero'], /slot/i],
  ];
  for (const [args, message] of bad) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr + JSON.stringify(result.json ?? ''), message, args.join(' '));
  }
  assert.equal(game.run('fight', 'state').json.fight, null);
});

test('story errands from older saves still list, close and drop, with their giver shown by talk', () => {
  const game = readyGame();
  assert.equal(game.run('npc', 'invent', 'Cook Marta', 'Round and loud.', 'Shouts kindly.').status, 0);
  const added = legacyStory(game, 'Find the lost ladle', 'It is somewhere in the market.', 'Cook Marta');
  assert.deepEqual([added.task.kind, added.task.status, added.task.giver], ['story', 'open', 'Cook Marta']);
  const id = String(added.task.id);
  assert.deepEqual(
    game.run('talk', 'Cook Marta').json.tasks.map((t) => t.title),
    ['Find the lost ladle'],
  );
  assert.equal(game.run('resume').json.tasks.open, 1);
  assert.equal(game.run('side', 'list').json.tasks.length, 1);
  assert.equal(game.run('side', 'done', id).json.task.status, 'done');
  assert.equal(game.run('side', 'list').json.tasks.length, 0);
  assert.deepEqual(
    game.run('side', 'list', 'all').json.tasks.map((t) => t.status),
    ['done'],
  );
  const second = legacyStory(game, 'Hem the cloak', 'Before dusk.');
  assert.equal(game.run('side', 'drop', String(second.task.id)).json.task.status, 'dropped');
});

test('side commands check their arguments and refuse what the scripts refuse', () => {
  const game = readyGame();
  for (const args of [
    ['side'],
    ['side', 'add', 'story', 'A', 'B'],
    ['side', 'done'],
    ['side', 'done', 'x'],
    ['side', 'done', '99'],
    ['side', 'drop', '99'],
    ['side', 'list', 'closed'],
    ['side', 'finish', '1'],
  ]) {
    assert.equal(game.run(...args).status, 1, args.join(' '));
  }
  assert.equal(game.run('side', 'list', 'all').json.tasks.length, 0);
});

test('a collapsed hero cannot finish or drop a task, but can still list them', () => {
  const game = readyGame();
  const { task } = legacyStory(game, 'A', 'B');
  setReading(game, 99, 100);
  for (const args of [
    ['side', 'done', String(task.id)],
    ['side', 'drop', String(task.id)],
  ]) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true, args.join(' '));
  }
  assert.equal(game.run('side', 'list').status, 0);
});

test('detour show lists the open tasks of the detour, and the usage text knows the side commands', () => {
  const game = readyGame();
  game.run('detour', 'enter', 'The Cave', 'Dark.', '--dir', 'w');
  legacyStory(game, 'Light the lamp', 'Find the oil.');
  assert.deepEqual(
    game.run('detour', 'show').json.detour.tasks.map((t) => t.title),
    ['Light the lamp'],
  );
  const usage = game.run().stderr;
  for (const text of ['side propose', 'side list', 'side done', 'side drop']) assert.ok(usage.includes(text), text);
  assert.ok(!usage.includes('side add'));
});

const SIDE_PROBLEM = {
  title: 'Count the coins',
  brief: 'Write solve(a, b) that returns the sum.',
  difficulty: 1,
  tier: 2,
  tests: [
    { args: [1, 2], expected: 3 },
    { args: [2, 2], expected: 4 },
    { args: [10, -3], expected: 7 },
  ],
  reference: 'export function solve(a, b) { return a + b; }',
};

test('side propose writes the stub, side check closes the task on a pass, and the tests never show', () => {
  const game = readyGame();
  const proposal = game.runInput(JSON.stringify(SIDE_PROBLEM), 'side', 'propose', '--data', '-');
  assert.equal(proposal.status, 0, proposal.stderr);
  assert.deepEqual(Object.keys(proposal.json).sort(), ['attempts', 'brief', 'file', 'ok', 'taskId', 'tier', 'title']);
  assert.equal(proposal.json.attempts, 8);
  assert.match(proposal.json.file, /side-\d+\.js$/);
  const id = String(proposal.json.taskId);

  writeFileSync(proposal.json.file, 'export function solve(a, b) { return a - b; }');
  const wrong = game.run('side', 'check', id);
  assert.equal(wrong.status, 0, wrong.stderr);
  assert.deepEqual([wrong.json.taskStatus, wrong.json.check.status, wrong.json.attemptsLeft], ['open', 'fail', 7]);
  assert.deepEqual([wrong.json.check.passed, wrong.json.check.total], [0, 3]);
  assert.doesNotMatch(JSON.stringify(wrong.json.check), /solve\(|10/);

  const listed = game.run('side', 'list').json.tasks;
  assert.deepEqual([listed[0].kind, listed[0].file, listed[0].attemptsLeft], ['js', proposal.json.file, 7]);
  assert.equal(JSON.stringify(game.run('resume').json).includes('"reference"'), false);

  writeFileSync(proposal.json.file, 'export function solve(a, b) { return a + b; }');
  const right = game.run('side', 'check', id);
  assert.deepEqual([right.json.taskStatus, right.json.check.status, right.json.task.status], ['done', 'pass', 'done']);
  assert.equal(game.run('side', 'list').json.tasks.length, 0);
  assert.equal(right.json.paid, 5);
  assert.equal(game.run('hero', 'show').json.vitals.gold, 5);
  assert.deepEqual(
    game.run('reward', 'list').json.rewards.map((r) => [r.amount, r.sideTaskId]),
    [[5, Number(id)]],
  );
});

test('side propose and side check refuse bad input as errors, and side done refuses a JS side quest', () => {
  const game = readyGame();
  const bad = game.runInput(
    JSON.stringify({ ...SIDE_PROBLEM, reference: 'export function solve() { return 0; }' }),
    'side',
    'propose',
    '--data',
    '-',
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /reference/i);
  assert.equal(game.runInput('not json', 'side', 'propose', '--data', '-').status, 1);
  assert.equal(game.run('side', 'propose').status, 1);
  assert.equal(game.run('side', 'check').status, 1);
  assert.equal(game.run('side', 'check', '99').status, 1);
  const good = game.runInput(JSON.stringify(SIDE_PROBLEM), 'side', 'propose', '--data', '-');
  const done = game.run('side', 'done', String(good.json.taskId));
  assert.equal(done.status, 1);
  assert.match(done.stderr, /side check/);
  const story = legacyStory(game, 'A', 'B').task;
  const checked = game.run('side', 'check', String(story.id));
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /side done/);
  assert.equal(game.run('side', 'drop', String(good.json.taskId)).json.task.status, 'dropped');
});

test('a collapsed hero cannot propose or check a side quest', () => {
  const game = readyGame();
  const good = game.runInput(JSON.stringify(SIDE_PROBLEM), 'side', 'propose', '--data', '-');
  setReading(game, 99, 100);
  for (const args of [['side', 'check', String(good.json.taskId)]]) {
    const result = game.run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(JSON.parse(result.stderr.trim()).collapsed, true, args.join(' '));
  }
  const blocked = game.runInput(JSON.stringify(SIDE_PROBLEM), 'side', 'propose', '--data', '-');
  assert.equal(blocked.status, 1);
  assert.equal(JSON.parse(blocked.stderr.trim()).collapsed, true);
});

test('the usage text knows side propose and side check', () => {
  const usage = readyGame().run().stderr;
  for (const text of ['side propose --data -', 'side check <id>']) assert.ok(usage.includes(text), text);
});

test('map draws plain text the player can read, map reveal and detour enter take --dir, and bad input is refused', () => {
  const game = readyGame();
  const plain = game.run('map');
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^N \^\n/);
  assert.match(plain.stdout, /Roads: northeast:/);
  const revealed = game.run('map', 'reveal', 'The Old Fjord', 'Cold water.', '--dir', 'w');
  assert.equal(revealed.status, 0, revealed.stderr);
  assert.deepEqual([revealed.json.detour.visited, revealed.json.detour.dir], [false, 'w']);
  assert.match(game.run('map').stdout, /The Old Fjord \?/);
  assert.match(game.run('map', 'up').stdout, /The whole land\./);
  assert.match(game.run('map', 'world').stdout, /The whole land\./);
  assert.equal(game.run('go', 'south').json.location.slot, 'L4');
  for (const args of [
    ['map', 'reveal', 'The Bay', 'Calm.'],
    ['map', 'reveal', 'The Bay', 'Calm.', '--dir', 'up'],
    ['map', 'reveal', 'The Bay'],
    ['map', 'up', '0'],
    ['map', 'up', 'x'],
    ['map', 'world', 'extra'],
    ['map', 'zoom'],
    ['detour', 'enter', 'The Bay', 'Calm.'],
    ['map', '--dir', 'n'],
  ]) {
    assert.equal(game.run(...args).status, 1, args.join(' '));
  }
  assert.ok(game.run().stderr.includes('map reveal'));
});
