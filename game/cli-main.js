// The command line the Master and the player scripts use. game/cli.js is the front door: it checks
// the sealed files first and only then loads this file, so a deleted or broken dice.js or rolls.js
// can never crash the game before the check has had its say.
import { openGameDb } from './db.js';
import { createSave, createHero, getHero } from './hero.js';
import { addHonorEvent, getHonor } from './honor.js';
import { rollAndLog } from './rolls.js';
import { startFight, logFightStep, endFight, getFightLog, assertLegacyFight } from './fights.js';
import { applyHonorRule } from './honor-rules.js';
import { classifyLink } from './links.js';
import {
  startQuest,
  checkQuest,
  judgeQuest,
  logHint,
  getProgress,
  declineStyle,
  defaultPlayerDir,
  revokeSolve,
} from './quests.js';
import { checkStyle } from './style-check.js';
import { join } from 'node:path';
import { QUESTS } from '../quests/index.js';
import { questText } from '../quests/text/index.js';
import { createHeroFromChoices } from './hero.js';
import {
  ABILITIES,
  ALIASES,
  POINT_BUY_BUDGET,
  POINT_BUY_COSTS,
  STANDARD_CLASSES,
  STANDARD_RACES,
  aliasesFor,
  displayName,
} from './rules.js';
import { readFileSync } from 'node:fs';
import { setSetting, fillWorld, worldStatus, getSetting, look, go, talk } from './world.js';
import { lintVoice } from './voice.js';
import { warnNpc, beginFight, heroAttack, fleeFight, getFightState } from './combat-engine.js';
import { proposeMove, checkMove, dropMove } from './moves.js';
import { rollForMove } from './boosted-roll.js';
import { SKELETON } from '../world/skeleton.js';
import { touchWindow, currentStamina } from './stamina.js';
import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_NAMES,
  getLanguage,
  setLanguage,
  effectiveLanguage,
  packFor,
  t,
} from './i18n.js';
import { buildEnding } from './ending.js';
import { readVitals, restHero } from './vitals.js';
import { enterDetour, leaveDetour, currentDetour, listDetours, revealDetour } from './detours.js';
import { renderMap } from './map.js';
import { inventNpc, listNpcs, npcsHere } from './improv-npcs.js';
import { grantGold, grantRewardItem, listRewards } from './rewards.js';
import { listTasks, finishTask, dropTask } from './side-tasks.js';
import { proposeSideQuest, checkSideQuest } from './side-quests.js';
import { listItems, countItems, nameItem } from './inventory.js';
import { resumeState } from './resume.js';

const USAGE = `Commands:
  init | resume
  rules races | rules classes | rules pointbuy
  hero create --name <n> --race <r> --class <c> --scores <6 numbers like 15,14,13,12,10,8>
              [--bonuses STR=2,DEX=1] [--race-desc "<t>"] [--class-desc "<t>"]
  hero show
  world setting --source <offered|customized|written> --name <n> --desc <d> --voice <v>
  world skeleton | world status | world show
  world fill --data '<json>'   (or --data - to read the JSON from stdin, safe for apostrophes)
  look | go <exit> | talk <npcSlot> | voice lint "<text>"
  detour enter "<name>" ["<description>" --dir <n|ne|e|se|s|sw|w|nw>] | detour leave | detour show | detour list
  map | map up [<levels>] | map world | map reveal "<name>" "<description>" --dir <direction>
  roll <spec> [--context "<text>"]
  honor add <delta> <kind> "<reason>" | honor event <kind> ["<note>"] | honor show
  fight start "<reason>" | fight log <fightId> <actor> <action> ["<detail>"] [--roll <rollId>]
  fight end <fightId> <won|lost|fled|abandoned> | fight show <fightId>
  npc warn <slot> ["<reason>"]
  npc invent "<name>" "<description>" "<voice>" | npc list
  reward gold <n> "<reason>" [--task <id>] | reward item "<name>" "<reason>" [--task <id>] | reward list
  side propose --data -   (problem JSON on stdin, with tier 1-5) | side check <id>
  side list [all] | side done <id> | side drop <id>   (done only closes a story task from an older save)
  fight begin (--npc <slot> | --improv "<name>") --tier <weak|normal|tough> --aggressor <hero|npc> [--quest <id>]
  fight attack | fight flee | fight state
  move propose --data -   (problem JSON on stdin, with tier 1-5; works in a fight or out of combat)
  move check <moveId> | move drop <moveId> | move roll <moveId> <advantage|bonus>
  quest list [all] | quest start <id> | quest check <id> | quest progress
  quest judge <id> <clean|cheated> ["<note>"]
  quest style <id> | quest style-decline <id>
  quest revoke <id> ["<note>"]
  quest hint <id> <npc_speech|legal_doc|illegal_doc|master_leak> ["<note>"]
  link check <url> | link use <questId> <url>
  stamina show
  rest | item list | item name <id> "<name>"
  lang show | lang set <en|uk>
  integrity check`;

// Play actions that stop while the hero is collapsed from tiredness. Read-only commands keep working.
const BLOCKED_WHEN_COLLAPSED = new Set([
  'go',
  'talk',
  'roll',
  'detour enter',
  'detour leave',
  'map reveal',
  'npc invent',
  'reward gold',
  'reward item',
  'side done',
  'side drop',
  'side propose',
  'side check',
  'honor add',
  'honor event',
  'fight start',
  'fight log',
  'fight end',
  'npc warn',
  'fight begin',
  'fight attack',
  'fight flee',
  'move propose',
  'move check',
  'move drop',
  'move roll',
  'quest start',
  'quest check',
  'quest judge',
  'quest hint',
  'quest style',
  'quest style-decline',
  'quest revoke',
  'link use',
  'rest',
  'item name',
]);

// One line of compact JSON per answer keeps token use low for the Master.
const out = (value) => console.log(JSON.stringify(value));

// See game/cli.js: `resume` reports every failure on stdout and exits 0.
const RESUMING = process.argv[2] === 'resume';

function fail(message, code = 1) {
  const text = JSON.stringify({ ok: false, error: message });
  if (RESUMING) {
    console.log(text);
    process.exit(0);
  }
  console.error(text);
  process.exit(code);
}

// Our own tiny parser: values like -5 or "- crit" are plain values, not options.
const VALUE_OPTIONS = new Set([
  '--dir',
  '--context',
  '--roll',
  '--name',
  '--race',
  '--class',
  '--scores',
  '--bonuses',
  '--race-desc',
  '--class-desc',
  '--source',
  '--desc',
  '--voice',
  '--data',
  '--npc',
  '--tier',
  '--aggressor',
  '--quest',
  '--improv',
  '--task',
]);

// Which options each command accepts. Anything else is rejected, never silently ignored.
const ALLOWED_FLAGS = {
  roll: ['context'],
  'fight log': ['roll'],
  'hero create': ['name', 'race', 'class', 'scores', 'bonuses', 'race-desc', 'class-desc'],
  'world setting': ['source', 'name', 'desc', 'voice'],
  'world fill': ['data'],
  'fight begin': ['npc', 'improv', 'tier', 'aggressor', 'quest'],
  'side propose': ['data'],
  'reward gold': ['task'],
  'reward item': ['task'],
  'move propose': ['data'],
  'detour enter': ['dir'],
  'map reveal': ['dir'],
};

function parseCli(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_OPTIONS.has(arg)) {
      if (i + 1 >= argv.length) throw new Error(`Option ${arg} needs a value.`);
      flags[arg.slice(2)] = argv[++i];
    } else if (arg.startsWith('--') && arg.length > 2) {
      throw new Error(`Unknown option ${arg}.`);
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function toInt(value, name) {
  if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`${name} must be a whole number, got "${value}".`);
  }
  return Number(value);
}

// New commands reject extra arguments instead of silently dropping them.
function arity(args, min, max, usage) {
  if (args.length < min || args.length > max) {
    throw new Error(`Wrong number of arguments. Expected: ${usage}`);
  }
}

// --data '<json>' or --data - (read the JSON from stdin, safe for apostrophes).
function readJsonFlag(value) {
  if (value === undefined || value === '') throw new Error('Missing --data.');
  try {
    return JSON.parse(value === '-' ? readFileSync(0, 'utf8') : value);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('--data must be valid JSON.');
    throw error;
  }
}

// "15,14,13,12,10,8" -> [15, 14, 13, 12, 10, 8]
function parseScores(text) {
  if (text === undefined) throw new Error('Missing --scores. Give six numbers in order STR,DEX,CON,INT,WIS,CHA.');
  return String(text)
    .split(',')
    .map((part) => toInt(part.trim(), 'score'));
}

// "STR=2,DEX=-1" -> { STR: 2, DEX: -1 }
function parseBonuses(text) {
  if (text === undefined) return undefined;
  const bonuses = {};
  for (const part of String(text).split(',')) {
    const pieces = part.split('=');
    if (pieces.length !== 2) throw new Error(`Bonuses look like STR=2,DEX=-1, got "${part}".`);
    bonuses[pieces[0].trim().toUpperCase()] = toInt(pieces[1].trim(), `${pieces[0].trim()} bonus`);
  }
  return bonuses;
}

function main() {
  const { flags, positionals } = parseCli(process.argv.slice(2));
  const [command, sub, ...rest] = positionals;
  if (!command) fail(USAGE);

  const flagKey = `${command} ${sub}`;
  const allowed = ALLOWED_FLAGS[flagKey] ?? ALLOWED_FLAGS[command] ?? [];
  for (const flag of Object.keys(flags)) {
    if (!allowed.includes(flag))
      throw new Error(`Option --${flag} does not belong to "${command}${sub ? ` ${sub}` : ''}".`);
  }

  const db = openGameDb();
  const firstSave = () => db.prepare('SELECT id FROM saves ORDER BY id LIMIT 1').get();
  const currentSaveId = () => {
    const save = firstSave();
    if (!save) fail('No save yet. Run: node game/cli.js init');
    return save.id;
  };
  // Stamina: every command keeps the fallback estimate window alive, and a collapsed hero cannot act.
  const save = firstSave();
  if (save) touchWindow(db, save.id);
  const stamina = save ? currentStamina(db, save.id) : null;
  const tiredness = stamina ? { attack: stamina.attack, ac: stamina.ac } : undefined;
  const actionKey = ['go', 'talk', 'roll', 'rest'].includes(command) ? command : flagKey;
  if (stamina?.collapsed && BLOCKED_WHEN_COLLAPSED.has(actionKey)) {
    const spot = db
      .prepare(
        'SELECT wl.name FROM world_locations wl JOIN heroes h ON h.save_id = wl.save_id AND h.location_slot = wl.slot WHERE h.save_id = ?',
      )
      .get(save.id);
    const location = spot?.name ?? 'the spot where they stood';
    console.error(
      JSON.stringify({
        ok: false,
        collapsed: true,
        location,
        hours: stamina.hours,
        error: t(effectiveLanguage(db, save.id), 'stamina.collapse', { location, count: stamina.hours }),
      }),
    );
    process.exit(1);
  }
  // Before any save exists everything is English.
  const currentLang = () => {
    const first = firstSave();
    return first ? effectiveLanguage(db, first.id) : DEFAULT_LANGUAGE;
  };
  const withDisplay = (hero) =>
    hero && {
      ...hero,
      raceDisplay: displayName('race', hero.race, currentLang()),
      classDisplay: displayName('class', hero.heroClass, currentLang()),
    };
  const need = (value, name) => {
    if (value === undefined || value === '') fail(`Missing ${name}.\n${USAGE}`);
    return value;
  };

  switch (command) {
    case 'init': {
      const saveId = firstSave()?.id ?? createSave(db, { name: 'Save 1' });
      out({ ok: true, saveId });
      break;
    }
    case 'resume': {
      arity(positionals.slice(1), 0, 0, 'resume');
      const saveId = firstSave()?.id ?? createSave(db, { name: 'Save 1' });
      out({ ok: true, saveId, ...resumeState(db, saveId) });
      break;
    }
    case 'hero': {
      if (sub === 'new') {
        const [name, race, heroClass] = rest;
        const heroId = createHero(db, currentSaveId(), {
          name: need(name, 'name'),
          race: need(race, 'race'),
          heroClass: need(heroClass, 'class'),
        });
        out({ ok: true, heroId });
      } else if (sub === 'show') {
        const hero = getHero(db, currentSaveId());
        if (!hero)
          fail(
            'No hero yet. Run: node game/cli.js hero create --name <n> --race <r> --class <c> --scores <six numbers>',
          );
        const saveId = currentSaveId();
        out({
          ok: true,
          hero: withDisplay(hero),
          vitals: { ...readVitals(db, saveId), items: countItems(db, saveId) },
        });
      } else if (sub === 'create') {
        arity(rest, 0, 0, 'hero create --name <n> --race <r> --class <c> --scores <six numbers>');
        const saveId = currentSaveId();
        const heroId = createHeroFromChoices(db, saveId, {
          name: flags.name,
          race: flags.race,
          heroClass: flags.class,
          scores: parseScores(flags.scores),
          bonuses: parseBonuses(flags.bonuses),
          raceDescription: flags['race-desc'],
          classDescription: flags['class-desc'],
        });
        out({ ok: true, heroId, hero: withDisplay(getHero(db, saveId)) });
      } else fail(USAGE);
      break;
    }
    case 'roll': {
      const rolled = rollAndLog(db, currentSaveId(), need(sub, 'dice spec'), flags.context ?? null);
      out({ ok: true, id: rolled.id, spec: rolled.spec, results: rolled.results, total: rolled.total });
      break;
    }
    case 'honor': {
      if (sub === 'add') {
        const [delta, kind, reason] = rest;
        const honor = addHonorEvent(db, currentSaveId(), {
          delta: toInt(need(delta, 'delta'), 'delta'),
          kind: need(kind, 'kind'),
          reason: need(reason, 'reason'),
        });
        out({ ok: true, honor });
      } else if (sub === 'event') {
        arity(rest, 1, 2, 'honor event <kind> ["<note>"]');
        out({ ok: true, honor: applyHonorRule(db, currentSaveId(), rest[0], rest[1]) });
      } else if (sub === 'show') {
        out({ ok: true, honor: getHonor(db, currentSaveId()) });
      } else fail(USAGE);
      break;
    }
    case 'quest': {
      const timeoutMs = process.env.JSDND_QUEST_TIMEOUT_MS ? Number(process.env.JSDND_QUEST_TIMEOUT_MS) : undefined;
      if (sub === 'list') {
        arity(rest, 0, 1, 'quest list [all]');
        if (rest.length && rest[0] !== 'all') throw new Error('Wrong argument. Expected: quest list [all]');
        const { solved, open } = getProgress(db, currentSaveId());
        // By default only what the hero can take now: open and unsolved. "all" lists every quest.
        const shown = rest.length ? QUESTS : QUESTS.filter((q) => open.includes(q.id));
        out({
          ok: true,
          quests: shown.map((q) => ({
            id: q.id,
            title: questText(q.id, currentLang()).title,
            subject: q.subject,
            tier: q.tier,
            rung: q.rung,
            complexity: q.complexity,
            file: join(defaultPlayerDir(), `${q.id}.js`),
            solved: solved.includes(q.id),
          })),
          progress: { solved: solved.length, total: QUESTS.length },
        });
      } else if (sub === 'start') {
        arity(rest, 1, 1, 'quest start <id>');
        const saveId = currentSaveId();
        out({ ok: true, ...startQuest(rest[0], { db, saveId }) });
      } else if (sub === 'check') {
        arity(rest, 1, 1, 'quest check <id>');
        out({ ok: true, ...checkQuest(db, currentSaveId(), rest[0], { timeoutMs, style: true }) });
      } else if (sub === 'style') {
        arity(rest, 1, 1, 'quest style <id>');
        const quest = QUESTS.find((q) => q.id === rest[0]);
        if (!quest) throw new Error(`Unknown quest "${rest[0]}".`);
        out({
          ok: true,
          questId: quest.id,
          ...checkStyle(join(defaultPlayerDir(), `${quest.id}.js`), { lang: currentLang() }),
        });
      } else if (sub === 'style-decline') {
        arity(rest, 1, 1, 'quest style-decline <id>');
        out({ ok: true, ...declineStyle(db, currentSaveId(), rest[0]) });
      } else if (sub === 'revoke') {
        arity(rest, 1, 2, 'quest revoke <id> ["<note>"]');
        out({ ok: true, ...revokeSolve(db, currentSaveId(), rest[0], rest[1]) });
      } else if (sub === 'judge') {
        arity(rest, 2, 3, 'quest judge <id> <clean|cheated> ["<note>"]');
        out({ ok: true, ...judgeQuest(db, currentSaveId(), rest[0], rest[1], rest[2]) });
      } else if (sub === 'hint') {
        arity(rest, 2, 3, 'quest hint <id> <kind> ["<note>"]');
        out({ ok: true, ...logHint(db, currentSaveId(), rest[0], rest[1], rest[2]) });
      } else if (sub === 'progress') {
        arity(rest, 0, 0, 'quest progress');
        out({ ok: true, ...getProgress(db, currentSaveId()) });
      } else fail(USAGE);
      break;
    }
    case 'link': {
      if (sub === 'check') {
        arity(rest, 1, 1, 'link check <url>');
        out({ ok: true, ...classifyLink(rest[0]) });
      } else if (sub === 'use') {
        arity(rest, 2, 2, 'link use <questId> <url>');
        const link = classifyLink(rest[1]);
        const saveId = currentSaveId();
        const { hintsUsed } = logHint(db, saveId, rest[0], link.legal ? 'legal_doc' : 'illegal_doc', rest[1]);
        out({ ok: true, ...link, hintsUsed, honor: getHonor(db, saveId) });
      } else fail(USAGE);
      break;
    }
    case 'fight': {
      if (sub === 'start') {
        out({ ok: true, fightId: startFight(db, currentSaveId(), { triggerReason: need(rest[0], 'reason') }) });
      } else if (sub === 'log') {
        const [fightId, actor, action, detail] = rest;
        assertLegacyFight(db, toInt(need(fightId, 'fightId'), 'fightId'));
        const seq = logFightStep(db, toInt(need(fightId, 'fightId'), 'fightId'), {
          actor: need(actor, 'actor'),
          action: need(action, 'action'),
          rollId: flags.roll === undefined ? null : toInt(flags.roll, 'roll'),
          detail: detail ?? null,
        });
        out({ ok: true, seq });
      } else if (sub === 'end') {
        const endId = toInt(need(rest[0], 'fightId'), 'fightId');
        assertLegacyFight(db, endId);
        endFight(db, endId, need(rest[1], 'outcome'));
        out({ ok: true });
      } else if (sub === 'show') {
        out({ ok: true, log: getFightLog(db, toInt(need(rest[0], 'fightId'), 'fightId')) });
      } else if (sub === 'begin') {
        arity(
          rest,
          0,
          0,
          'fight begin (--npc <slot> | --improv "<name>") --tier <weak|normal|tough> --aggressor <hero|npc> [--quest <id>]',
        );
        if ((flags.npc === undefined) === (flags.improv === undefined))
          fail('Give exactly one of --npc <slot> and --improv "<name>".');
        out({
          ok: true,
          fight: beginFight(db, currentSaveId(), {
            ...(flags.improv === undefined ? { npcSlot: flags.npc } : { improv: { name: flags.improv } }),
            tier: need(flags.tier, '--tier'),
            aggressor: need(flags.aggressor, '--aggressor'),
            questId: flags.quest ?? null,
            modifiers: tiredness,
          }),
        });
      } else if (sub === 'attack') {
        arity(rest, 0, 0, 'fight attack');
        out({ ok: true, fight: heroAttack(db, currentSaveId(), { modifiers: tiredness }) });
      } else if (sub === 'flee') {
        arity(rest, 0, 0, 'fight flee');
        out({ ok: true, fight: fleeFight(db, currentSaveId()) });
      } else if (sub === 'state') {
        arity(rest, 0, 0, 'fight state');
        out({ ok: true, fight: getFightState(db, currentSaveId()) });
      } else fail(USAGE);
      break;
    }
    case 'side': {
      if (sub === 'list') {
        arity(rest, 0, 1, 'side list [all]');
        if (rest[0] !== undefined && rest[0] !== 'all') fail('side list [all]');
        out({ ok: true, tasks: listTasks(db, currentSaveId(), { all: rest[0] === 'all' }) });
      } else if (sub === 'propose') {
        arity(rest, 0, 0, 'side propose --data - (JSON on stdin)');
        out({ ok: true, ...proposeSideQuest(db, currentSaveId(), readJsonFlag(flags.data)) });
      } else if (sub === 'check') {
        arity(rest, 1, 1, 'side check <id>');
        const timeoutMs = process.env.JSDND_QUEST_TIMEOUT_MS ? Number(process.env.JSDND_QUEST_TIMEOUT_MS) : undefined;
        out({ ok: true, ...checkSideQuest(db, currentSaveId(), toInt(rest[0], 'id'), { timeoutMs }) });
      } else if (sub === 'done' || sub === 'drop') {
        arity(rest, 1, 1, `side ${sub} <id>`);
        const act = sub === 'done' ? finishTask : dropTask;
        out({ ok: true, ...act(db, currentSaveId(), toInt(rest[0], 'id')) });
      } else fail(USAGE);
      break;
    }
    case 'reward': {
      const task = flags.task === undefined ? undefined : toInt(flags.task, 'task');
      if (sub === 'gold') {
        arity(rest, 2, 2, 'reward gold <n> "<reason>" [--task <id>]');
        out({
          ok: true,
          ...grantGold(db, currentSaveId(), { amount: toInt(rest[0], 'amount'), reason: rest[1], taskId: task }),
        });
      } else if (sub === 'item') {
        arity(rest, 2, 2, 'reward item "<name>" "<reason>" [--task <id>]');
        out({ ok: true, ...grantRewardItem(db, currentSaveId(), { name: rest[0], reason: rest[1], taskId: task }) });
      } else if (sub === 'list') {
        arity(rest, 0, 0, 'reward list');
        out({ ok: true, rewards: listRewards(db, currentSaveId()) });
      } else fail(USAGE);
      break;
    }
    case 'npc': {
      if (sub === 'invent') {
        arity(rest, 3, 3, 'npc invent "<name>" "<description>" "<voice>"');
        out({ ok: true, ...inventNpc(db, currentSaveId(), { name: rest[0], description: rest[1], voice: rest[2] }) });
      } else if (sub === 'list') {
        arity(rest, 0, 0, 'npc list');
        out({ ok: true, npcs: listNpcs(db, currentSaveId()) });
      } else if (sub === 'warn') {
        arity(rest, 1, 2, 'npc warn <slot> ["<reason>"]');
        out({ ok: true, ...warnNpc(db, currentSaveId(), rest[0], rest[1]) });
      } else fail(USAGE);
      break;
    }
    case 'move': {
      if (sub === 'propose') {
        arity(rest, 0, 0, 'move propose --data - (JSON on stdin)');
        out({ ok: true, ...proposeMove(db, currentSaveId(), readJsonFlag(flags.data)) });
      } else if (sub === 'check') {
        arity(rest, 1, 1, 'move check <moveId>');
        const timeoutMs = process.env.JSDND_QUEST_TIMEOUT_MS ? Number(process.env.JSDND_QUEST_TIMEOUT_MS) : undefined;
        out({
          ok: true,
          ...checkMove(db, currentSaveId(), toInt(rest[0], 'moveId'), { timeoutMs, modifiers: tiredness }),
        });
      } else if (sub === 'drop') {
        arity(rest, 1, 1, 'move drop <moveId>');
        out({ ok: true, ...dropMove(db, currentSaveId(), toInt(rest[0], 'moveId'), { modifiers: tiredness }) });
      } else if (sub === 'roll') {
        arity(rest, 2, 2, 'move roll <moveId> <advantage|bonus>');
        out({ ok: true, ...rollForMove(db, currentSaveId(), toInt(rest[0], 'moveId'), { mode: rest[1] }) });
      } else fail(USAGE);
      break;
    }
    // Not in USAGE on purpose: the Master reveals this at the end of the campaign.
    case 'ending': {
      if (sub !== 'build') fail(USAGE);
      arity(rest, 0, 0, 'ending build');
      out({ ok: true, ...buildEnding(db, currentSaveId()) });
      break;
    }
    case 'lang': {
      if (sub === 'show') {
        arity(rest, 0, 0, 'lang show');
        const saveId = currentSaveId();
        out({
          ok: true,
          language: getLanguage(db, saveId),
          effective: effectiveLanguage(db, saveId),
          available: LANGUAGES.map((code) => ({ code, name: LANGUAGE_NAMES[code] })),
          pack: packFor(effectiveLanguage(db, saveId)),
        });
      } else if (sub === 'set') {
        arity(rest, 1, 1, 'lang set <en|uk>');
        setLanguage(db, currentSaveId(), rest[0]);
        out({
          ok: true,
          language: rest[0],
          effective: rest[0],
          message: t(rest[0], 'language.changed', { name: LANGUAGE_NAMES[rest[0]] }),
          pack: packFor(rest[0]),
        });
      } else fail(USAGE);
      break;
    }
    case 'rest': {
      arity(
        [sub, ...rest].filter((part) => part !== undefined),
        0,
        0,
        'rest',
      );
      out({ ok: true, ...restHero(db, currentSaveId()) });
      break;
    }
    case 'item': {
      if (sub === 'list') {
        arity(rest, 0, 0, 'item list');
        out({ ok: true, items: listItems(db, currentSaveId()) });
      } else if (sub === 'name') {
        arity(rest, 2, 2, 'item name <id> "<name>"');
        out({ ok: true, ...nameItem(db, currentSaveId(), toInt(rest[0], 'id'), rest[1]) });
      } else fail(USAGE);
      break;
    }
    case 'stamina': {
      if (sub !== 'show') fail(USAGE);
      arity(rest, 0, 0, 'stamina show');
      if (!stamina) fail('No save yet. Run: node game/cli.js init');
      out({
        ok: true,
        usedPercent: Math.round(stamina.usedPercent * 10) / 10,
        left: Math.round(100 - stamina.usedPercent),
        band: stamina.band,
        attack: stamina.attack,
        ac: stamina.ac,
        mental: stamina.mental,
        collapsed: stamina.collapsed,
        estimated: stamina.estimated,
        hours: stamina.hours,
      });
      break;
    }
    case 'rules': {
      arity(rest, 0, 0, 'rules races | rules classes | rules pointbuy');
      if (sub === 'races') {
        out({
          ok: true,
          races: Object.entries(STANDARD_RACES).map(([name, bonuses]) => ({
            name,
            bonuses,
            display: displayName('race', name, currentLang()),
            aliases: aliasesFor('race', name, currentLang()),
          })),
          aliases: ALIASES,
        });
      } else if (sub === 'classes') {
        out({
          ok: true,
          classes: STANDARD_CLASSES,
          details: STANDARD_CLASSES.map((name) => ({
            name,
            display: displayName('class', name, currentLang()),
            aliases: aliasesFor('class', name, currentLang()),
          })),
          aliases: ALIASES,
        });
      } else if (sub === 'pointbuy') {
        out({ ok: true, budget: POINT_BUY_BUDGET, min: 8, max: 15, costs: POINT_BUY_COSTS, abilities: ABILITIES });
      } else fail(USAGE);
      break;
    }
    case 'world': {
      arity(rest, 0, 0, 'world setting | world skeleton | world fill | world status');
      if (sub === 'setting') {
        setSetting(db, currentSaveId(), {
          source: flags.source,
          name: flags.name,
          description: flags.desc,
          voice: flags.voice,
        });
        out({ ok: true });
      } else if (sub === 'skeleton') {
        out({ ok: true, ...SKELETON });
      } else if (sub === 'fill') {
        out({ ok: true, ...fillWorld(db, currentSaveId(), readJsonFlag(flags.data)) });
      } else if (sub === 'status') {
        out({ ok: true, ...worldStatus(db, currentSaveId()) });
      } else if (sub === 'show') {
        const setting = getSetting(db, currentSaveId());
        if (!setting)
          fail('No setting yet. Run: node game/cli.js world setting --source ... --name ... --desc ... --voice ...');
        out({ ok: true, setting });
      } else fail(USAGE);
      break;
    }
    case 'look': {
      arity(positionals.slice(1), 0, 0, 'look');
      out({ ok: true, ...look(db, currentSaveId()), stamina: { band: stamina.band, collapsed: stamina.collapsed } });
      break;
    }
    case 'go': {
      arity(positionals.slice(1), 1, 1, 'go <exit>');
      out({ ok: true, ...go(db, currentSaveId(), sub) });
      break;
    }
    case 'talk': {
      arity(positionals.slice(1), 1, 1, 'talk <npcSlot>');
      out({ ok: true, ...talk(db, currentSaveId(), sub) });
      break;
    }
    case 'detour': {
      if (sub === 'enter') {
        arity(rest, 1, 2, 'detour enter "<name>" ["<description>" --dir <direction>]');
        out({ ok: true, ...enterDetour(db, currentSaveId(), { name: rest[0], description: rest[1], dir: flags.dir }) });
      } else if (sub === 'leave') {
        arity(rest, 0, 0, 'detour leave');
        out({ ok: true, ...leaveDetour(db, currentSaveId()) });
      } else if (sub === 'show') {
        arity(rest, 0, 0, 'detour show');
        out({ ok: true, detour: currentDetour(db, currentSaveId()), people: npcsHere(db, currentSaveId()) });
      } else if (sub === 'list') {
        arity(rest, 0, 0, 'detour list');
        out({ ok: true, detours: listDetours(db, currentSaveId()) });
      } else fail(USAGE);
      break;
    }
    // The map is drawn as plain text, not JSON: the player reads it, often by running it themselves.
    case 'map': {
      if (sub === 'reveal') {
        arity(rest, 2, 2, 'map reveal "<name>" "<description>" --dir <direction>');
        out({
          ok: true,
          ...revealDetour(db, currentSaveId(), { name: rest[0], description: rest[1], dir: flags.dir }),
        });
      } else if (sub === undefined) {
        console.log(renderMap(db, currentSaveId()));
      } else if (sub === 'up') {
        arity(rest, 0, 1, 'map up [<levels>]');
        const levels = rest[0] === undefined ? 1 : toInt(rest[0], 'levels');
        if (levels < 1) fail('levels must be 1 or more.');
        console.log(renderMap(db, currentSaveId(), { up: levels }));
      } else if (sub === 'world') {
        arity(rest, 0, 0, 'map world');
        console.log(renderMap(db, currentSaveId(), { world: true }));
      } else fail(USAGE);
      break;
    }
    case 'voice': {
      if (sub !== 'lint') fail(USAGE);
      arity(rest, 1, 1, 'voice lint "<text>"');
      const { ok: clean, hits } = lintVoice(rest[0], currentLang());
      out({ ok: true, lint: clean, hits });
      break;
    }
    case 'integrity': {
      if (sub === 'check') out({ ok: true });
      else fail(USAGE);
      break;
    }
    default:
      fail(USAGE);
  }
}

try {
  main();
} catch (error) {
  fail(error.message);
}
