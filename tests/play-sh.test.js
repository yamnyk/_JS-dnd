import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW = 'Bash(node game/cli.js *)';

// A stand-in `claude` that prints a version for --version and records its arguments, one per line.
function stubClaude(version) {
  const bin = mkdtempSync(join(tmpdir(), 'jsdnd-playsh-'));
  const argvFile = join(bin, 'argv.txt');
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nprintf '%s\\n' "$@" > "${argvFile}"\n`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  return { bin, argv: () => readFileSync(argvFile, 'utf8').trimEnd().split('\n') };
}

// The terminal path: every test below that looks at the arguments Claude Code gets runs with -t, because
// without it play.sh opens the web page (see the web tests at the end).
const play = (bin, ...args) =>
  spawnSync('/bin/bash', [join(root, 'play.sh'), '-t', ...args], {
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, JSDND_TTS_MARKER: join(bin, 'no-voice-marker') },
    encoding: 'utf8',
  });

test('play.sh starts claude with the prompt first, Sonnet, and the game commands pre-approved once', () => {
  const stub = stubClaude('2.1.311 (Claude Code)');
  const result = play(stub.bin);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(stub.argv(), ['/play', '--model', 'sonnet', '--allowedTools', ALLOW]);
});

test('extra arguments go after the options, and the allow flag still appears exactly once', () => {
  const stub = stubClaude('2.1.311 (Claude Code)');
  const result = play(stub.bin, '--continue');
  assert.equal(result.status, 0, result.stderr);
  const argv = stub.argv();
  assert.equal(argv[0], '/play');
  assert.equal(argv.at(-1), '--continue');
  assert.equal(argv.filter((arg) => arg === '--allowedTools').length, 1);
  assert.equal(argv.filter((arg) => arg === ALLOW).length, 1);
});

test('without claude installed play.sh stops with a clear message', () => {
  const empty = mkdtempSync(join(tmpdir(), 'jsdnd-playsh-none-'));
  const result = play(empty);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Claude Code is not installed/);
});

test('an older Claude Code gets one warning and the game still starts', () => {
  const stub = stubClaude('2.1.200 (Claude Code)');
  const result = play(stub.bin);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.trim().split('\n').length, 1);
  assert.match(result.stderr, /2\.1\.200/);
  assert.match(result.stderr, /2\.1\.271/);
  assert.equal(stub.argv()[0], '/play');
});

test('the version check compares numbers, not text, and is quiet at and above the minimum', () => {
  const warns = (version) => play(stubClaude(`${version} (Claude Code)`).bin).stderr !== '';
  for (const version of ['2.1.271', '2.1.272', '2.1.1000', '2.10.0', '2.100.0', '3.0.0', '10.0.0'])
    assert.equal(warns(version), false, version);
  for (const version of ['2.1.270', '2.1.9', '2.0.999', '1.99.99', '0.0.1'])
    assert.equal(warns(version), true, version);
});

test('a version that cannot be read is not a reason to warn or to stop', () => {
  for (const output of ['not a version', '', 'v?']) {
    const stub = stubClaude(output);
    const result = play(stub.bin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '', output);
    assert.equal(stub.argv()[0], '/play');
  }
});

test('play.sh is valid bash and executable', () => {
  assert.equal(spawnSync('/bin/bash', ['-n', join(root, 'play.sh')]).status, 0);
  assert.ok(statSync(join(root, 'play.sh')).mode & 0o111, 'play.sh must be executable');
});

test('the committed settings pre-approve nothing, and still wire both hooks and the status line', () => {
  const settings = JSON.parse(readFileSync(join(root, '.claude', 'settings.json'), 'utf8'));
  assert.equal(settings.permissions, undefined);
  assert.ok(!JSON.stringify(settings).includes('cli.js *'));
  const commands = (event) => settings.hooks[event].flatMap((entry) => entry.hooks.map((hook) => hook.command));
  assert.ok(commands('UserPromptSubmit').some((command) => command.includes('game/play-hook.js')));
  const compact = settings.hooks.SessionStart.find((entry) => entry.matcher === 'compact');
  assert.ok(compact.hooks.some((hook) => hook.command.includes('game/play-hook.js')));
  assert.ok(commands('SessionStart').some((command) => command.includes('dev/session-start.js')));
  assert.match(settings.statusLine.command, /game\/statusline\.js/);
});

test('the skill still grants the game commands for its own turn only', () => {
  const skill = readFileSync(join(root, '.claude', 'skills', 'play', 'SKILL.md'), 'utf8');
  assert.match(skill, /^allowed-tools: Bash\(node game\/cli\.js \*\)$/m);
  assert.match(skill, /^disable-model-invocation: true$/m);
});

test('play.sh calls 2.1.271 the oldest supported version, never the tested one', () => {
  const script = readFileSync(join(root, 'play.sh'), 'utf8');
  assert.match(script, /oldest/i);
  assert.doesNotMatch(script, /built and tested/i);
  const warning = play(stubClaude('2.1.200 (Claude Code)').bin).stderr;
  assert.match(warning, /oldest/i);
  assert.doesNotMatch(warning, /tested/i);
});

const SPEAK_ALLOW = 'Bash(node tts/speak.js *)';

test('--tts adds the voice note and the speak command to this launch only, and is not passed on', () => {
  const stub = stubClaude('2.1.311 (Claude Code)');
  const result = play(stub.bin, '--tts', '--continue');
  assert.equal(result.status, 0, result.stderr);
  const argv = stub.argv();
  assert.equal(argv[0], '/play');
  assert.ok(!argv.includes('--tts'), 'the flag belongs to play.sh, not to Claude Code');
  assert.equal(argv.at(-1), '--continue');
  const allowAt = argv.indexOf('--allowedTools');
  assert.deepEqual(argv.slice(allowAt + 1, allowAt + 3), [ALLOW, SPEAK_ALLOW]);
  const noteAt = argv.indexOf('--append-system-prompt');
  assert.ok(noteAt > 0 && noteAt < allowAt, 'the note goes before the allow list');
  assert.match(argv.slice(noteAt + 1).join('\n'), /node tts\/speak\.js <f\|m>/);
});

test('without --tts the speak command is never allowed', () => {
  const stub = stubClaude('2.1.311 (Claude Code)');
  play(stub.bin);
  assert.ok(!stub.argv().includes(SPEAK_ALLOW));
});

test('an existing voice marker turns voice mode on without the flag', () => {
  const stub = stubClaude('2.1.311 (Claude Code)');
  const marker = join(stub.bin, 'marker');
  writeFileSync(marker, 'on\n');
  const result = spawnSync('/bin/bash', [join(root, 'play.sh'), '-t'], {
    env: { ...process.env, PATH: `${stub.bin}:/usr/bin:/bin`, JSDND_TTS_MARKER: marker },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const argv = stub.argv();
  assert.ok(argv.includes(SPEAK_ALLOW));
  assert.ok(argv.includes('--append-system-prompt'));
});

// Web mode: the default. The stub Node is the real one, so the real server starts; the stub `claude` records
// its arguments and ends at once, and the server ends with it.
function withNode(stub) {
  symlinkSync(process.execPath, join(stub.bin, 'node'));
  return stub;
}

const playWeb = (bin, ...args) =>
  spawnSync('/bin/bash', [join(root, 'play.sh'), ...args], {
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, JSDND_TTS_MARKER: join(bin, 'no-voice-marker') },
    encoding: 'utf8',
    timeout: 60000,
  });

test('web mode is the default: the game opens as a page, and Claude Code gets the same arguments as in the terminal', () => {
  const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
  const result = playWeb(stub.bin);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:\d+\/\?t=[\w-]{20,}/);
  assert.deepEqual(stub.argv(), ['/play', '--model', 'sonnet', '--allowedTools', ALLOW]);
});

test('web mode prints a line for every finished step before the address, with no escape codes in a pipe', () => {
  const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
  const result = playWeb(stub.bin);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split('\n');
  const at = (pattern) => lines.findIndex((line) => pattern.test(line));
  const steps = [
    /Claude Code 2\.1\.311/,
    /Node\.js v\d/,
    /packages are installed/,
    /terminal can be started/,
    /local server is listening/,
    /http:\/\/127/,
  ];
  const places = steps.map(at);
  assert.ok(
    places.every((n) => n >= 0),
    `a step is missing: ${JSON.stringify(places)}`,
  );
  assert.deepEqual(
    [...places].sort((a, b) => a - b),
    places,
    'the steps come in order, the address last',
  );
  assert.ok(!result.stdout.includes(String.fromCharCode(27)), 'no escape codes when the output is not a terminal');
});

test('-t and --terminal play in the terminal: no page, and the flag is not passed on', () => {
  for (const flag of ['-t', '--terminal']) {
    const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
    const result = playWeb(stub.bin, flag, '--continue');
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /http:/);
    assert.deepEqual(stub.argv(), ['/play', '--model', 'sonnet', '--allowedTools', ALLOW, '--continue']);
  }
});

test('the flag can come after other arguments', () => {
  const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
  const result = playWeb(stub.bin, '--continue', '--terminal');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(stub.argv().at(-1), '--continue');
  assert.ok(!stub.argv().includes('--terminal'));
});

test('pass-through arguments and --tts work in web mode too', () => {
  const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
  const result = playWeb(stub.bin, '--tts', '--continue');
  assert.equal(result.status, 0, result.stderr);
  const argv = stub.argv();
  assert.equal(argv[0], '/play');
  assert.ok(!argv.includes('--tts'));
  assert.equal(argv.at(-1), '--continue');
  assert.ok(argv.includes(SPEAK_ALLOW));
});

// A copy of play.sh next to a stub web folder, so a failing check can be seen without breaking the real one.
function brokenWeb() {
  const dir = mkdtempSync(join(tmpdir(), 'jsdnd-playsh-web-'));
  copyFileSync(join(root, 'play.sh'), join(dir, 'play.sh'));
  mkdirSync(join(dir, 'web'));
  writeFileSync(
    join(dir, 'web', 'check.js'),
    "console.error('Web mode cannot start: a stub problem.\\nFix: stub fix\\nYou can play in the terminal meanwhile: bash play.sh -t');\nprocess.exit(1);\n",
  );
  writeFileSync(
    join(dir, 'web', 'server.js'),
    `import { writeFileSync } from 'node:fs';\nwriteFileSync('${dir}/server-started', '');\n`,
  );
  return dir;
}

test('when web mode cannot start, play.sh stops with the cause, the fix, and the terminal way, and starts nothing', () => {
  const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
  const dir = brokenWeb();
  const result = spawnSync('/bin/bash', [join(dir, 'play.sh')], {
    env: { ...process.env, PATH: `${stub.bin}:/usr/bin:/bin`, JSDND_TTS_MARKER: join(stub.bin, 'no-voice-marker') },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Web mode cannot start: a stub problem/);
  assert.match(result.stderr, /Fix: stub fix/);
  assert.match(result.stderr, /bash play\.sh -t/);
  assert.equal(existsSync(join(dir, 'server-started')), false);
  assert.equal(existsSync(join(stub.bin, 'argv.txt')), false, 'Claude Code must not start');
});

test('the terminal way still works when web mode is broken', () => {
  const stub = withNode(stubClaude('2.1.311 (Claude Code)'));
  const dir = brokenWeb();
  const result = spawnSync('/bin/bash', [join(dir, 'play.sh'), '-t'], {
    env: { ...process.env, PATH: `${stub.bin}:/usr/bin:/bin`, JSDND_TTS_MARKER: join(stub.bin, 'no-voice-marker') },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(stub.argv()[0], '/play');
});

test('without Node, web mode says so and names the terminal way', (t) => {
  if (['/usr/bin/node', '/bin/node'].some((path) => existsSync(path))) return t.skip('Node is in a system folder here');
  const stub = stubClaude('2.1.311 (Claude Code)');
  const result = playWeb(stub.bin);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Node\.js was not found/);
  assert.match(result.stderr, /bash play\.sh -t/);
});
