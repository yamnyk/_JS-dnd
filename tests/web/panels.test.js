import { test, before } from 'node:test';
import assert from 'node:assert/strict';

// A very small stand-in for the browser's DOM: enough to build the panels and read them back as text and tags.
class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.classList = { add: (...names) => (this.classes = [...(this.classes ?? []), ...names]) };
    this.hidden = false;
    this._text = '';
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  addEventListener(name, handler) {
    this.listeners[name] = handler;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
    this._text = '';
  }
  all(tag) {
    return this.children.flatMap((c) => (typeof c === 'string' ? [] : [...(c.tag === tag ? [c] : []), ...c.all(tag)]));
  }
}
globalThis.document = {
  createElement: (tag) => new FakeNode(tag),
  createElementNS: (_ns, tag) => new FakeNode(tag),
};

let panels;
let webState;
let setup;
before(async () => {
  panels = await import('../../web/public/panels.js');
  ({ webState } = await import('../../game/web-state.js'));
  setup = await import('../game/world-fixtures.js');
});

async function stateFor(name) {
  const { freshDb } = await import('../game/helpers.js');
  const { createSave, createHeroFromChoices } = await import('../../game/hero.js');
  const { setSetting, fillWorld } = await import('../../game/world.js');
  const { enterDetour } = await import('../../game/detours.js');
  const { inventNpc } = await import('../../game/improv-npcs.js');
  const db = freshDb();
  const saveId = createSave(db, {});
  createHeroFromChoices(db, saveId, { name, race: 'hobbit', heroClass: 'rogue', scores: [8, 15, 14, 8, 8, 15] });
  setSetting(db, saveId, setup.SETTING);
  fillWorld(db, saveId, setup.goodWorld());
  enterDetour(db, saveId, { name: 'Old Mill', description: 'Loud.', dir: 'w' });
  inventNpc(db, saveId, { name: 'Miller Tam', description: 'Dusty and kind.', voice: 'Slow and warm.' });
  return webState(db);
}

test('the side column shows the hero, place, map, people and errands from a snapshot', async () => {
  const state = await stateFor('Bilbo');
  const root = new FakeNode('aside');
  const ui = { zoom: 0, overlay: false, change() {} };
  panels.renderSide(root, state, ui);
  const text = root.textContent;
  for (const needle of [
    'Bilbo',
    'Old Mill',
    'Miller Tam',
    'Dusty and kind.',
    state.strings['web.tasks.none'],
    state.strings['web.abilities'],
  ])
    assert.ok(text.includes(needle), needle);
  assert.equal(root.all('svg').length, 1, 'one mini-map');
  assert.equal(root.all('rect').length, 1, 'the mini-map has the place the hero is in');
});

test('a name that looks like markup becomes text, never an element', async () => {
  const state = await stateFor('<img src=x onerror=alert(1)>');
  const root = new FakeNode('aside');
  panels.renderSide(root, state, { zoom: 0, overlay: false, change() {} });
  assert.ok(root.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.equal(root.all('img').length, 0);
  assert.equal(root.all('script').length, 0);
});

test('the full map opens only when asked and shows all six places', async () => {
  const state = await stateFor('Bilbo');
  const overlay = new FakeNode('div');
  panels.renderOverlay(overlay, state, { overlay: false });
  assert.equal(overlay.hidden, true);
  panels.renderOverlay(overlay, state, { overlay: true, change() {} });
  assert.equal(overlay.hidden, false);
  assert.equal(overlay.all('rect').length, 6);
});

test('an empty save explains itself instead of showing panels', async () => {
  const { freshDb } = await import('../game/helpers.js');
  const { createSave } = await import('../../game/hero.js');
  const db = freshDb();
  createSave(db, {});
  const state = webState(db);
  const root = new FakeNode('aside');
  panels.renderSide(root, state, { zoom: 0, overlay: false, change() {} });
  assert.ok(root.textContent.includes(state.strings['web.empty.noHero']));
  assert.equal(root.all('svg').length, 0);
});
