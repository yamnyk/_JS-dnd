import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const skillDir = join(root, '.claude', 'skills', 'play');
const part = (name) => readFileSync(join(skillDir, name), 'utf8');
const skill = part('SKILL.md');
const onboardingFile = part('onboarding.md');
const combatFile = part('combat.md');
const play = [skill, onboardingFile, combatFile, part('stamina.md'), part('vitals.md'), part('ending.md')].join('\n');
const claudeMd = readFileSync(join(root, 'CLAUDE.md'), 'utf8');

test('the play skill has a header, only runs when the player types /play, and loads the state up front', () => {
  assert.match(skill, /^---\nname: play\ndescription: .+\n/);
  assert.match(skill, /\ndisable-model-invocation: true\n/);
  assert.match(skill, /\nallowed-tools: Bash\(node game\/cli\.js \*\)\n/);
  assert.ok(skill.includes('!`node game/cli.js resume`'));
});

test('the play skill points to every reference file it splits out', () => {
  for (const name of ['onboarding.md', 'combat.md', 'stamina.md', 'vitals.md', 'ending.md']) {
    assert.ok(skill.includes(`.claude/skills/play/${name}`), `SKILL.md never points to ${name}`);
  }
});

test('play.md walks onboarding in order and ends by looking around', () => {
  const onboarding = onboardingFile;
  const steps = [
    'node game/cli.js rules races',
    'node game/cli.js rules classes',
    'node game/cli.js rules pointbuy',
    'node game/cli.js hero create',
    'node game/cli.js world setting',
    'node game/cli.js world skeleton',
    'node game/cli.js world fill',
    'node game/cli.js look',
  ];
  let last = -1;
  for (const step of steps) {
    const at = onboarding.indexOf(step);
    assert.ok(at > last, `"${step}" is missing or out of order in Onboarding`);
    last = at;
  }
});

test('play.md keeps all state in scripts and says so', () => {
  assert.match(play, /never keep game state in files/i);
  assert.doesNotMatch(play, /(write|save|store) (it |the state |notes )?(to|in) (a |the )?(file|\.json|\.md)/i);
});

test('every "node game/cli.js <command>" in play.md exists in the CLI usage', () => {
  const probe = spawnSync('node', [join(root, 'game', 'cli.js')], { encoding: 'utf8' });
  const usage = JSON.parse(probe.stderr.trim()).error;
  const needsSub = new Set([
    'hero',
    'rules',
    'world',
    'quest',
    'link',
    'honor',
    'fight',
    'integrity',
    'voice',
    'npc',
    'move',
  ]);
  const seen = new Set();
  for (const match of play.matchAll(/node game\/cli\.js ([a-z]+)(?: ([a-z]+))?/g)) {
    const [, command, sub] = match;
    const phrase = needsSub.has(command) ? `${command} ${sub}` : command;
    seen.add(phrase);
    if (command === 'ending') continue; // hidden on purpose, see the Ending test below
    assert.ok(usage.includes(phrase), `play.md uses "${phrase}" but the CLI usage does not list it`);
  }
  for (const required of [
    'resume',
    'look',
    'go',
    'talk',
    'roll',
    'quest check',
    'quest judge',
    'honor event',
    'link use',
    'voice lint',
  ]) {
    assert.ok(seen.has(required), `play.md never mentions "${required}"`);
  }
});

test('play.md covers tone, choice prompts, the dice rule, and the exit code for tampering', () => {
  assert.match(play, /gentle/);
  assert.match(play, /roast/);
  assert.match(play, /choice prompt/i);
  assert.match(play, /2 to 4 options/);
  assert.match(play, /exits? (with )?code 2/i);
  assert.match(play, /game\/dice\.js/);
});

test('play.md has no em-dash or en-dash', () => {
  assert.equal(play.includes(String.fromCharCode(0x2014)) || play.includes(String.fromCharCode(0x2013)), false);
});

test('CLAUDE.md points playing to /play and developing to the rest', () => {
  assert.match(claudeMd, /\/play/);
  assert.match(claudeMd, /Dungeon Master/);
});

test('play.md recalls the setting on resume and skips steps that are already done', () => {
  assert.match(skill, /recall the world from `setting`/);
  assert.match(skill, /skip any step that is already done/i);
  assert.match(onboardingFile, /skip any step that is already done/i);
  assert.match(onboardingFile, /replaces the hero/i);
});

test('play.md sends the world on stdin as a heredoc so apostrophes are safe', () => {
  assert.match(play, /node game\/cli\.js world fill --data - <<'EOF'/);
  assert.match(play, /apostrophe/i);
});

test('the README try section does not tell a reader to touch the real save', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /hero new/);
  assert.match(readme, /throwaway/i);
  assert.match(readme, /JSDND_GAME_DB/);
});

test('play.md teaches warnings, tiers, the fight loop, and advanced moves', () => {
  assert.match(play, /## Combat/);
  for (const command of [
    'node game/cli.js npc warn',
    'node game/cli.js fight begin',
    'node game/cli.js fight attack',
    'node game/cli.js fight flee',
    'node game/cli.js fight state',
    'node game/cli.js move check',
  ]) {
    assert.ok(play.includes(command), `play.md never mentions "${command}"`);
  }
  assert.match(play, /weak\|normal\|tough/);
  assert.doesNotMatch(play, /not built yet/i);
});

test('play.md has a subagent write the move problem so the tests and answer stay off the Master screen', () => {
  const combat = combatFile;
  assert.match(combat, /subagent_type: "move-smith"/);
  assert.match(combat, /never (write|send|show|type)[^.]*(tests|reference)/i);
});

test('move-smith runs on sonnet with only Bash, writes a valid problem, and never reports the answer', () => {
  const smith = readFileSync(join(root, '.claude', 'agents', 'move-smith.md'), 'utf8');
  assert.match(smith, /^---\nname: move-smith\ndescription: .+\n/);
  assert.match(smith, /\nmodel: sonnet\n/);
  assert.match(smith, /\ntools: Bash\n/);
  assert.match(smith, /\nomitClaudeMd: true\n/);
  assert.ok(smith.includes("node game/cli.js move propose --data - <<'EOF'"));
  assert.match(smith, /3 to 12/);
  assert.match(smith, /difficulty/);
  assert.match(smith, /export function solve/);
  assert.match(smith, /never the tests/i);
  assert.equal(smith.includes(String.fromCharCode(0x2014)) || smith.includes(String.fromCharCode(0x2013)), false);
});

test('play.md makes the Master judge a passed move file and log cheating', () => {
  const combat = combatFile;
  assert.match(combat, /player\/move-<moveId>\.js/);
  assert.ok(combat.includes('node game/cli.js honor event cheat'));
});

test('play.md says a beaten NPC is knocked out and warnings reset when a fight ends', () => {
  const combat = combatFile;
  assert.match(combat, /knocked out/i);
  assert.match(combat, /solves another quest/i);
  assert.match(combat, /warnings (are cleared|reset|start over)/i);
  assert.doesNotMatch(combat, /winning a fight is a kill/i);
});

test('play.md teaches stamina: show, tiredness narration, and the collapse line', () => {
  assert.match(play, /## Stamina/);
  const stamina = play.slice(play.indexOf('## Stamina'));
  assert.ok(stamina.includes('node game/cli.js stamina show'));
  assert.match(stamina, /60%/);
  assert.match(stamina, /mental/);
  assert.match(stamina, /collapsed/i);
  assert.match(stamina, /location/i);
  assert.match(stamina, /hours/i);
  assert.match(stamina, /never (tell|mention)[^.]*(number|percent)/i);
});

test('the README marks the stamina rows as built but not live-checked', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const bar = readme.split('\n').find((l) => l.includes('Stamina bar from the real 5hr limit'));
  assert.match(bar, /In progress/);
  assert.match(bar, /live/i);
  const penalties = readme.split('\n').find((l) => l.includes('Tiredness penalties'));
  assert.match(penalties, /Done/);
});

test('play.md says the world has seven NPCs including the final boss', () => {
  assert.match(play, /7 NPC slots/);
  assert.match(play, /all seven NPCs/);
  assert.match(play, /final boss/i);
});

test('play.md has an Ending section for the boss and the hidden page, and the README keeps the command hidden', () => {
  assert.match(play, /## Ending/);
  const ending = play.slice(play.indexOf('## Ending'));
  assert.ok(ending.includes('node game/cli.js ending build'));
  assert.match(ending, /endingUnlocked/);
  assert.match(ending, /final boss/i);
  assert.match(ending, /every quest/i);
  assert.match(ending, /never[^.]*(before|earlier)/i);
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /ending build/);
  assert.match(
    readme.split('\n').find((l) => l.includes('Hidden ending stats page')),
    /Done/,
  );
});

test('play.md hands over the style directions and runs the warn, fix, or decline flow', () => {
  const quests = play.slice(play.indexOf('## Quests'), play.indexOf('## Combat'));
  assert.match(quests, /style\.general/);
  assert.match(quests, /style\.specific/);
  assert.match(quests, /style\.ok/);
  assert.match(quests, /style\.ran/);
  assert.ok(quests.includes('node game/cli.js quest style-decline'));
  assert.match(quests, /choice prompt/i);
  assert.match(quests, /fix/i);
  assert.match(quests, /a little honor/i);
});

test('play.md says quests open rung by rung and where the file path comes from', () => {
  const quests = play.slice(play.indexOf('## Quests'), play.indexOf('## Combat'));
  assert.match(quests, /open rung by rung/i);
  assert.match(quests, /not open yet/i);
  assert.match(quests, /`file`/);
});

test('play.md tells the Master how to take back a solve it later finds was cheated', () => {
  const quests = play.slice(play.indexOf('## Quests'), play.indexOf('## Combat'));
  assert.ok(quests.includes('node game/cli.js quest revoke'));
  assert.match(quests, /after a solve/i);
});

test('every --flag play.md mentions next to a command is a real option in the CLI usage', () => {
  const probe = spawnSync('node', [join(root, 'game', 'cli.js')], { encoding: 'utf8' });
  const usage = JSON.parse(probe.stderr.trim()).error;
  const flags = new Set();
  for (const line of play.split('\n')) {
    if (!line.includes('node game/cli.js')) continue;
    for (const match of line.matchAll(/--[a-z][a-z-]*/g)) flags.add(match[0]);
  }
  assert.ok(flags.size >= 8, `only ${flags.size} flags found`);
  for (const flag of flags) assert.ok(usage.includes(flag), `play.md uses ${flag} but the usage does not list it`);
});

test('play.md says a revoke also takes back the bonus the solve paid', () => {
  const quests = play.slice(play.indexOf('## Quests'), play.indexOf('## Combat'));
  assert.match(quests, /takes back the bonus/i);
});

test('the skill settles the language at the start, before onboarding, and asks only when none is chosen', () => {
  const start = skill.slice(skill.indexOf('## Start'), skill.indexOf('## Playing'));
  assert.match(start, /language.{0,20}null/i);
  assert.ok(start.includes('node game/cli.js lang set'));
  assert.ok(start.indexOf('lang set') < start.indexOf('onboarding.md'));
});

test('play.md has a Language section with the rules the Master must follow', () => {
  assert.match(play, /## Language/);
  const language = play.slice(
    play.indexOf('## Language'),
    play.indexOf('## Ground rules') > play.indexOf('## Language') ? play.indexOf('## Ground rules') : undefined,
  );
  assert.match(language, /pack/i);
  assert.match(language, /only that language/i);
  assert.match(language, /never mix/i);
  assert.match(language, /code, file names, and commands stay (in )?English/i);
  assert.match(language, /quote[^.]*exactly|exactly as/i);
  assert.match(language, /script errors/i);
  assert.match(language, /stored (world )?text/i);
  assert.match(language, /first (use|time)[^.]*quest/i);
});

test('play.md tells the Master to show races and classes by display name and pass the typed words on', () => {
  const onboarding = onboardingFile;
  assert.match(onboarding, /`display`/);
  assert.match(onboarding, /both languages/i);
  assert.match(onboarding, /raceDisplay/);
});

test('play.md tells the Master how health, gold, rest, and items work, with real commands', () => {
  const start = play.indexOf('## Health, gold, and items');
  const end = play.indexOf('## Ending');
  assert.ok(start >= 0 && end > start, 'the Health, gold, and items section is missing or misplaced');
  const section = play.slice(start, end);
  for (const command of [
    'node game/cli.js rest',
    'node game/cli.js item list',
    'node game/cli.js item name',
    'node game/cli.js hero show',
  ]) {
    assert.ok(section.includes(command), `${command} is not explained`);
  }
  assert.match(section, /never (invent|change)/i);
  assert.match(section, /name it once/i);
  assert.match(section, /voice of the setting/);
});

test('every game command named in play.md exists in the CLI usage text', () => {
  const usage = readFileSync(join(root, 'game', 'cli-main.js'), 'utf8');
  for (const command of ['rest', 'item list', 'item name']) assert.ok(usage.includes(command), command);
});

// ---- world-smith: an Opus subagent that writes the whole world, so the player session can stay on Sonnet
const agentFile = (name) => readFileSync(join(root, '.claude', 'agents', name), 'utf8');
const commandsIn = (text) =>
  [...text.matchAll(/node game\/cli\.js ([a-z]+)(?: ([a-z-]+))?/g)].map((m) => [m[1], m[2]].filter(Boolean).join(' '));

test('world-smith runs on Opus with only Bash and without CLAUDE.md, and says what it is for', () => {
  const smith = agentFile('world-smith.md');
  assert.match(smith, /^---\nname: world-smith\ndescription: .+\nmodel: opus\ntools: Bash\nomitClaudeMd: true\n---\n/);
  assert.match(smith, /six places/);
  assert.match(smith, /seven characters/);
});

test('world-smith runs only the five read and write commands it needs, and submits on stdin', () => {
  const smith = agentFile('world-smith.md');
  assert.deepEqual([...new Set(commandsIn(smith))].sort(), [
    'hero show',
    'lang show',
    'world fill',
    'world show',
    'world skeleton',
  ]);
  assert.ok(smith.includes('node game/cli.js world fill --data - <<'));
  assert.doesNotMatch(smith, /node game\/cli\.js world setting/);
});

test('world-smith obeys the language pack, retries at most three times, and reports only the names', () => {
  const smith = agentFile('world-smith.md');
  assert.match(smith, /save language/i);
  assert.match(smith, /banned phrase/i);
  assert.match(smith, /at most three times/i);
  assert.match(smith, /never change the setting/i);
  assert.match(smith, /`L1: \.\.\.`, `N1: \.\.\.`/);
  assert.match(smith, /Plain text only/);
});

test('onboarding hands the world to world-smith, keeps writing it yourself as the fallback, then checks it', () => {
  const step = onboardingFile.slice(onboardingFile.indexOf('7. World'), onboardingFile.indexOf('8. Open the story'));
  assert.ok(step.includes('subagent_type: "world-smith"'));
  assert.match(step, /the call failed/i);
  const delegate = step.indexOf('world-smith');
  const fallback = step.indexOf('node game/cli.js world skeleton');
  assert.ok(delegate >= 0 && fallback > delegate, 'the fallback must come after the delegation');
  assert.ok(step.includes('node game/cli.js world fill --data - <<'));
  assert.ok(step.includes('node game/cli.js world status'));
});

test('the skill chains log calls with a semicolon, never with &&, and reads both lines of output', () => {
  assert.doesNotMatch(play, /&&/);
  assert.match(skill, /separated by `;`/);
  assert.match(skill, /Read both lines/);
});

test('move-smith keeps skipping CLAUDE.md', () => {
  assert.match(agentFile('move-smith.md'), /^omitClaudeMd: true$/m);
});

test('CLAUDE.md names the skill, both agents, the hook, and how the game commands get approved', () => {
  for (const word of ['world-smith', 'move-smith', 'game/play-hook.js', '--allowedTools', 'play-hook-tamper']) {
    assert.ok(claudeMd.includes(word), `CLAUDE.md never mentions ${word}`);
  }
});

test('a world-smith that gives up leaves the Master writing the world itself, never calling it twice', () => {
  const step = onboardingFile.slice(onboardingFile.indexOf('7. World'), onboardingFile.indexOf('8. Open the story'));
  assert.match(step, /world status/);
  assert.match(step, /not complete/i);
  assert.match(step, /do not call (the )?world-smith again/i);
  const notComplete = step.search(/not complete/i);
  const fallback = step.indexOf('node game/cli.js world skeleton');
  assert.ok(notComplete >= 0 && fallback > notComplete, 'the fallback must follow the not-complete check');
});

test('the brief explains how quests open, what talk returns, and what to say when the road ends', () => {
  assert.match(skill, /rung by rung/i);
  assert.match(skill, /any open quest/i);
  assert.match(skill, /easy and medium/i);
  assert.match(skill, /`open` list/);
  assert.match(skill, /up to 4/i);
  assert.match(skill, /road ahead is still being built/i);
  assert.match(skill, /never invent a ladder quest/i);
  assert.doesNotMatch(skill, /never improvise a task/i);
  assert.match(skill, /`quest list all`/);
});

test('the [game] line is described with health, gold, and the quest part, and the quest part is explained', () => {
  assert.match(skill, /health, gold/i);
  assert.match(skill, /rung \d|rung N|`rung /i);
  assert.match(skill, /road ahead still being built/);
});

test('the ending brief names the final exam and says the boss waits for the whole road', () => {
  const ending = part('ending.md');
  assert.match(ending, /final exam/i);
  assert.match(ending, /N7/);
  assert.match(ending, /road/i);
  assert.match(ending, /never offer/i);
});

test('CLAUDE.md names the update check, where it lives, and the switch that turns it off', () => {
  for (const word of ['game/update-check.js', 'JSDND_SKIP_UPDATE_CHECK', 'git pull']) {
    assert.ok(claudeMd.includes(word), `CLAUDE.md never mentions ${word}`);
  }
});

test('the brief tells the Master the map is the spine, not a limit, and how to save an invented place', () => {
  const start = skill.indexOf('## Beyond the map');
  const end = skill.indexOf('## Read when it comes up');
  assert.ok(start >= 0 && end > start, 'the Beyond the map section is missing or misplaced');
  const section = skill.slice(start, end);
  assert.match(section, /spine of the story, not its limit/i);
  assert.match(section, /say yes/i);
  assert.match(section, /save every invention/i);
  assert.ok(section.includes('node game/cli.js detour enter'));
  assert.ok(section.includes('node game/cli.js detour leave'));
  assert.ok(section.includes('node game/cli.js detour show'));
  assert.match(section, /go <exit>/);
  assert.match(section, /counts as a ladder quest/i);
  assert.match(section, /spaceship/i);
});

test('the ground rule no longer says the scripts are the whole world', () => {
  assert.doesNotMatch(skill, /Everything is stored and read through scripts/);
  assert.match(skill, /game state that the scripts own/i);
  assert.match(skill, /Beyond the map/);
});

test('a detour command named in the brief exists in the usage text', () => {
  const usage = readFileSync(join(root, 'game', 'cli-main.js'), 'utf8');
  for (const command of ['detour enter', 'detour leave', 'detour show']) assert.ok(usage.includes(command), command);
});

test('CLAUDE.md names the detour rules: where they live, and that invented content never touches the ladder', () => {
  for (const word of ['game/detours.js', 'game/improv.js', 'detour_id']) {
    assert.ok(claudeMd.includes(word), `CLAUDE.md never mentions ${word}`);
  }
});

test('the brief tells the Master to save every person it invents, and talk to them by name', () => {
  const section = skill.slice(skill.indexOf('## Beyond the map'), skill.indexOf('## Read when it comes up'));
  assert.ok(section.includes('node game/cli.js npc invent'));
  assert.ok(section.includes('node game/cli.js talk'));
  assert.match(section, /strangers/);
  assert.match(section, /npc list/);
  assert.doesNotMatch(section, /people you invent and errands you hand out inside a place are narration only/);
  assert.match(section, /errand/i);
});

test('every command the Beyond the map section names exists in the CLI usage text', () => {
  const usage = readFileSync(join(root, 'game', 'cli-main.js'), 'utf8');
  for (const command of ['npc invent', 'npc list', 'detour enter']) assert.ok(usage.includes(command), command);
});

test('the brief tells the Master how to hand out rewards for invented things, and that they are logged', () => {
  const section = skill.slice(skill.indexOf('## Beyond the map'), skill.indexOf('## Read when it comes up'));
  assert.ok(section.includes('node game/cli.js reward gold'));
  assert.ok(section.includes('node game/cli.js reward item'));
  assert.match(section, /reward list/);
  assert.match(section, /logged/i);
  assert.match(section, /honor event/);
  const usage = readFileSync(join(root, 'game', 'cli-main.js'), 'utf8');
  assert.ok(usage.includes('reward gold') && usage.includes('reward item'));
});

test('the brief teaches improvised fights: the command, the rules that differ, and that the Master rewards a win', () => {
  assert.ok(combatFile.includes('node game/cli.js fight begin --improv'));
  assert.match(combatFile, /improvised/i);
  assert.match(combatFile, /nobody is knocked out/i);
  assert.match(combatFile, /reward/);
  assert.match(combatFile, /detour/);
  const beyond = skill.slice(skill.indexOf('## Beyond the map'), skill.indexOf('## Read when it comes up'));
  assert.ok(beyond.includes('fight begin --improv'));
});

test('the brief makes every errand a JS side quest with a tier, drops story errands, and keeps errands out of the ladder', () => {
  const beyond = skill.slice(skill.indexOf('## Beyond the map'), skill.indexOf('## Read when it comes up'));
  assert.equal(beyond.includes('side add story'), false);
  assert.match(beyond, /always a JS side quest/);
  assert.match(beyond, /tier/);
  assert.match(beyond, /side drop/);
  assert.match(beyond, /side list/);
  assert.match(beyond, /JS overdue/);
  assert.match(beyond, /never opens a rung/);
  assert.match(beyond, /pays gold by its difficulty by itself/);
});

test('side-smith runs on sonnet with only Bash, submits through side propose, and never reports the answer', () => {
  const smith = agentFile('side-smith.md');
  assert.match(smith, /^---\nname: side-smith\ndescription: .+\n/);
  assert.match(smith, /\nmodel: sonnet\n/);
  assert.match(smith, /\ntools: Bash\n/);
  assert.match(smith, /^omitClaudeMd: true$/m);
  assert.ok(smith.includes("node game/cli.js side propose --data - <<'EOF'"));
  assert.match(smith, /3 to 12/);
  assert.match(smith, /difficulty/);
  assert.match(smith, /tier/);
  assert.match(smith, /giver/);
  assert.match(smith, /60 characters/);
  assert.match(smith, /400 characters/);
  assert.match(smith, /export function solve/);
  assert.match(smith, /never the tests/i);
  assert.equal(smith.includes(String.fromCharCode(0x2014)) || smith.includes(String.fromCharCode(0x2013)), false);
});

test('the brief has the Master hand JS side quests to side-smith, check them, judge the file, and pay through rewards', () => {
  const beyond = skill.slice(skill.indexOf('## Beyond the map'), skill.indexOf('## Read when it comes up'));
  assert.match(beyond, /subagent_type: "side-smith"/);
  assert.ok(beyond.includes('node game/cli.js side check'));
  assert.match(beyond, /player\/side-<id>\.js/);
  assert.ok(beyond.includes('node game/cli.js honor event cheat'));
  assert.match(beyond, /never (write|send|show|type)[^.]*(tests|reference)/i);
  assert.match(beyond, /--task/);
  const usage = readFileSync(join(root, 'game', 'cli-main.js'), 'utf8');
  for (const command of ['side propose', 'side check']) assert.ok(usage.includes(command), command);
});

test('CLAUDE.md names side-smith and the side quest rules', () => {
  for (const word of ['side-smith', 'game/side-quests.js', 'game/side-tasks.js']) {
    assert.ok(claudeMd.includes(word), `CLAUDE.md never mentions ${word}`);
  }
});

test('both READMEs tell the player about invented people, errands, coding side quests, fights, and logged rewards', () => {
  const en = readFileSync(join(root, 'README.md'), 'utf8');
  const uk = readFileSync(join(root, 'README.uk.md'), 'utf8');
  for (const word of ['errands', 'hidden tests', 'reward', 'log', 'never opens'])
    assert.match(en, new RegExp(word, 'i'), word);
  for (const word of ['послуг', 'прихован', 'нагород', 'журнал', 'ніколи не відкриває'])
    assert.match(uk, new RegExp(word, 'i'), word);
  assert.equal(/[\u2013\u2014]/.test(en + uk), false);
});
