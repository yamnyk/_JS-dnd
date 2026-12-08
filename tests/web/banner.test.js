import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkBlock, styler } from '../../web/banner.js';

const ESC = String.fromCharCode(27);
const URL = 'http://127.0.0.1:50000/?t=abc';

test('on a terminal the address is a hyperlink with the plain address under it', () => {
  const text = linkBlock(URL, { tty: true, label: 'Open it', stop: 'Stop it.' });
  assert.ok(text.includes(`${ESC}]8;;${URL}${ESC}\\`), 'an OSC 8 hyperlink to the address');
  assert.ok(text.includes('Open it'));
  assert.ok(text.includes(URL));
  assert.ok(text.includes(`${ESC}]8;;${ESC}\\`), 'the hyperlink is closed');
  assert.ok(text.includes('Stop it.'));
});

test('into a pipe or a file there are no escape codes, only the address and the stop line', () => {
  const text = linkBlock(URL, { tty: false, label: 'Open it', stop: 'Stop it.' });
  assert.equal(text, `${URL}\nStop it.`);
  assert.ok(!text.includes(ESC));
});

test('NO_COLOR removes the colour and keeps the hyperlink', () => {
  const text = linkBlock(URL, { tty: true, noColor: true, label: 'Open it' });
  assert.ok(!text.includes(`${ESC}[`), 'no colour codes');
  assert.ok(text.includes(`${ESC}]8;;${URL}`));
});

test('a finished step is a line with a check mark, plain when there is no terminal', () => {
  assert.equal(styler({ tty: false }).ok('Done'), `  ✓ Done`);
  assert.ok(styler({ tty: true }).ok('Done').includes(`${ESC}[32m`));
  assert.equal(styler({ tty: true, noColor: true }).ok('Done'), `  ✓ Done`);
});
