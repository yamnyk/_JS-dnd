import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vendorSums } from '../../web/seal-vendor.js';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

test('the vendored browser files match their checksums', () => {
  const sealed = readFileSync(join(web, 'vendor.sha256'), 'utf8').trim();
  assert.equal(
    vendorSums(web),
    sealed,
    'a vendored file changed: restore it, or run node web/seal-vendor.js after an intended update',
  );
});

test('the vendored files are the three the page loads, plus the license', () => {
  const names = readFileSync(join(web, 'vendor.sha256'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('  ')[1])
    .sort();
  assert.deepEqual(names, ['vendor/LICENSE-xterm', 'vendor/addon-fit.mjs', 'vendor/xterm.css', 'vendor/xterm.mjs']);
});

test('the vendored scripts have no source map comment pointing at a file that is not shipped', () => {
  for (const name of ['xterm.mjs', 'addon-fit.mjs'])
    assert.doesNotMatch(readFileSync(join(web, 'vendor', name), 'utf8'), /sourceMappingURL/);
});
