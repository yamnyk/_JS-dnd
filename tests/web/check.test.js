import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWeb, fixSpawnHelpers } from '../../web/check.js';

test('fixSpawnHelpers gives every node-pty helper back its exec bit', () => {
  const root = mkdtempSync(join(tmpdir(), 'jsdnd-check-'));
  const helpers = ['darwin-arm64', 'darwin-x64'].map((platform) => {
    const dir = join(root, 'node_modules', 'node-pty', 'prebuilds', platform);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'spawn-helper'), '');
    chmodSync(join(dir, 'spawn-helper'), 0o644);
    return join(dir, 'spawn-helper');
  });
  assert.equal(fixSpawnHelpers(root), 2);
  for (const helper of helpers) assert.ok(statSync(helper).mode & 0o111, helper);
});

test('fixSpawnHelpers does nothing when node-pty is not installed', () => {
  assert.equal(fixSpawnHelpers(mkdtempSync(join(tmpdir(), 'jsdnd-check-none-'))), 0);
});

test('checkWeb names the missing packages and the fix', async () => {
  const problem = await checkWeb(mkdtempSync(join(tmpdir(), 'jsdnd-check-empty-')));
  assert.match(problem.cause, /not installed/);
  assert.match(problem.cause, /node-pty/);
  assert.equal(problem.fix, 'bash setup.sh');
});

test('checkWeb passes in this repo, where the packages are installed', async () => {
  assert.equal(await checkWeb(), null);
});

test('checkWeb reports each finished check, in order, and stops reporting at the first problem', async () => {
  const steps = [];
  assert.equal(await checkWeb(undefined, { onStep: (text) => steps.push(text) }), null);
  assert.equal(steps.length, 2);
  assert.match(steps[0], /packages/);
  assert.match(steps[1], /terminal/);
  const none = [];
  await checkWeb(mkdtempSync(join(tmpdir(), 'jsdnd-check-empty2-')), { onStep: (text) => none.push(text) });
  assert.deepEqual(none, []);
});
