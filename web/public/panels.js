// The side panels and the full map. They only build DOM from the snapshot; every word comes from the
// snapshot's strings (the save's language), and every name goes in as text, never as markup, because places and
// people are written by the Master.
import { band, clip, fill, layoutFrame, layoutWorld, percent, signed } from './model.js';

const SVG = 'http://www.w3.org/2000/svg';

export function h(tag, { classes = [], text, attrs = {}, on = {} } = {}, children = []) {
  const node = document.createElement(tag);
  if (classes.length) node.classList.add(...classes);
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  for (const [name, handler] of Object.entries(on)) node.addEventListener(name, handler);
  for (const child of children) if (child) node.append(child);
  return node;
}

const svg = (tag, attrs = {}, children = []) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  for (const child of children) node.append(child);
  return node;
};

const label = (S, key, params) => fill(S[key], params);

const card = (title, children, classes = []) =>
  h('section', { classes: ['card', ...classes] }, [h('h2', { text: title }), ...children]);

const bar = (value, max, tone) =>
  h('div', { classes: ['bar'] }, [
    h('div', {
      classes: ['fill', tone ?? band(percent(value, max))],
      attrs: { style: `width:${percent(value, max)}%` },
    }),
  ]);

const row = (name, value) => h('div', { classes: ['row'] }, [h('span', { text: name }), h('strong', { text: value })]);

export function drawMap(layout, S) {
  const parts = layout.lines.map((l) => svg('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, class: 'road' }));
  for (const b of layout.boxes) {
    const state = [b.hero ? 'here' : '', b.visited ? '' : 'unseen'].filter(Boolean).join(' ');
    const title = svg('title');
    title.textContent = `${b.name}${b.visited ? '' : ` (${S['web.map.notVisited']})`}${b.hero ? ` - ${S['web.map.hero']}` : ''}`;
    const text = svg('text', { x: b.px + b.w / 2, y: b.py + b.h / 2 + 4, 'text-anchor': 'middle' });
    text.textContent = clip(b.name);
    parts.push(
      svg('g', { class: `place ${state}`.trim() }, [
        title,
        svg('rect', { x: b.px, y: b.py, width: b.w, height: b.h, rx: 6 }),
        text,
      ]),
    );
  }
  return svg('svg', { viewBox: `0 0 ${layout.width} ${layout.height}`, class: 'map', role: 'img' }, parts);
}

function heroCard(state) {
  const S = state.strings;
  const { hero, stamina } = state;
  return card(
    S['web.hero'],
    [
      h('div', { classes: ['name'], text: hero.name }),
      h('div', {
        classes: ['sub'],
        text: `${hero.race} ${hero.heroClass} - ${label(S, 'web.level', { level: hero.level })}`,
      }),
      row(S['web.hp'], `${hero.hp}/${hero.maxHp}`),
      bar(hero.hp, hero.maxHp),
      row(S['web.gold'], String(hero.gold)),
      row(S['web.honor'], signed(hero.honor)),
      row(
        S['web.stamina'],
        `${label(S, 'web.stamina.left', { left: stamina.left })}${stamina.estimated ? ` (${S['web.stamina.estimated']})` : ''}`,
      ),
      bar(stamina.left, 100),
      h('div', { classes: ['sub'], text: label(S, 'web.stamina.reset', { reset: stamina.reset }) }),
      h('h3', { text: S['web.abilities'] }),
      h(
        'div',
        { classes: ['abilities'] },
        hero.abilities.map((a) =>
          h('div', { classes: ['ability'], attrs: { title: S[`web.ability.${a.key}`] } }, [
            h('span', { text: a.key }),
            h('strong', { text: String(a.total) }),
            h('span', { classes: ['sub'], text: signed(a.mod) }),
          ]),
        ),
      ),
      h('h3', { text: `${S['web.items']} (${hero.items.length})` }),
      hero.items.length
        ? h(
            'ul',
            {},
            hero.items.map((name) => h('li', { text: name })),
          )
        : h('div', { classes: ['sub'], text: S['web.items.none'] }),
    ],
    ['hero'],
  );
}

function placeCard(state) {
  const S = state.strings;
  const { location } = state;
  return card(S['web.location'], [
    h('div', { classes: ['name'], text: location.name }),
    location.detour
      ? h('div', { classes: ['sub'], text: label(S, 'web.location.detour', { place: location.place }) })
      : null,
    h('p', { text: location.description }),
  ]);
}

function mapCard(state, ui) {
  const S = state.strings;
  const { map } = state;
  if (!map) return null;
  const last = map.frames.length - 1;
  ui.zoom = Math.min(ui.zoom, last);
  const frame = map.frames[ui.zoom];
  const notes = [];
  if (frame.lost?.length)
    notes.push(h('div', { classes: ['sub'], text: label(S, 'web.map.lost', { list: frame.lost.join(', ') }) }));
  if (frame.out) notes.push(h('div', { classes: ['sub'], text: label(S, 'web.map.out', { name: frame.out }) }));
  return card(S['web.map'], [
    drawMap(layoutFrame(frame, map.hero.chain), S),
    ...notes,
    h('div', { classes: ['buttons'] }, [
      h('button', {
        text: S['web.map.back'],
        attrs: ui.zoom === 0 ? { disabled: '' } : {},
        on: { click: () => ui.change({ zoom: ui.zoom - 1 }) },
      }),
      h('button', {
        text: S['web.map.zoomOut'],
        attrs: ui.zoom >= last ? { disabled: '' } : {},
        on: { click: () => ui.change({ zoom: ui.zoom + 1 }) },
      }),
      h('button', { text: S['web.map.full'], on: { click: () => ui.change({ overlay: true }) } }),
    ]),
  ]);
}

function encounterCard(state) {
  const S = state.strings;
  if (state.fight) {
    const { fight, move } = state;
    const { enemy } = fight;
    return card(
      S['web.fight'],
      [
        h('div', { classes: ['name'], text: enemy.name }),
        h('div', {
          classes: ['sub'],
          text: `${label(S, 'web.fight.tier', { tier: enemy.tier })} - ${label(S, 'web.fight.armor', { armor: enemy.ac })} - ${label(S, 'web.fight.round', { round: fight.round })}`,
        }),
        row(S['web.hp'], `${enemy.hp}/${enemy.hpMax}`),
        bar(enemy.hp, enemy.hpMax, 'enemy'),
        move ? h('div', { classes: ['sub'], text: label(S, 'web.fight.move', { title: move.title }) }) : null,
      ],
      ['fight'],
    );
  }
  return card(S['web.people'], [
    state.people.length
      ? h(
          'ul',
          { classes: ['people'] },
          state.people.map((p) =>
            h('li', {}, [
              h('strong', { text: p.name }),
              p.knockedOut ? h('span', { classes: ['tag'], text: S['web.people.knockedOut'] }) : null,
              h('div', { classes: ['sub'], text: p.description }),
            ]),
          ),
        )
      : h('div', { classes: ['sub'], text: S['web.people.none'] }),
  ]);
}

function tasksCard(state) {
  const S = state.strings;
  const items = [];
  if (state.move && !state.fight) {
    items.push(
      h('li', {}, [
        h('strong', { text: state.move.title }),
        h('div', { classes: ['sub'], text: label(S, 'web.tasks.attempts', { count: state.move.attemptsLeft }) }),
        h('code', { text: label(S, 'web.tasks.file', { file: state.move.file }) }),
      ]),
    );
  }
  for (const task of state.tasks) {
    items.push(
      h('li', {}, [
        h('strong', { text: task.title }),
        task.giver ? h('div', { classes: ['sub'], text: label(S, 'web.tasks.giver', { giver: task.giver }) }) : null,
        task.kind === 'js'
          ? h('div', { classes: ['sub'], text: label(S, 'web.tasks.attempts', { count: task.attemptsLeft }) })
          : null,
        task.kind === 'js' ? h('code', { text: label(S, 'web.tasks.file', { file: task.file }) }) : null,
      ]),
    );
  }
  return card(S['web.tasks'], [
    items.length ? h('ul', { classes: ['tasks'] }, items) : h('div', { classes: ['sub'], text: S['web.tasks.none'] }),
  ]);
}

// The whole side column. ui: { zoom, overlay, change(patch) }.
export function renderSide(root, state, ui) {
  const S = state.strings;
  const cards = [];
  if (state.hero) cards.push(heroCard(state));
  if (state.stage === 'no-hero') cards.push(card(S['web.hero'], [h('p', { text: S['web.empty.noHero'] })]));
  if (state.stage === 'no-world') cards.push(card(S['web.location'], [h('p', { text: S['web.empty.noWorld'] })]));
  if (state.stage === 'play') cards.push(placeCard(state), mapCard(state, ui), encounterCard(state), tasksCard(state));
  root.replaceChildren(...cards.filter(Boolean));
}

// The full map over the page: the whole land, closed by the button, the backdrop, or Escape (app.js).
export function renderOverlay(root, state, ui) {
  const open = Boolean(ui.overlay && state?.map);
  root.hidden = !open;
  if (!open) return root.replaceChildren();
  const S = state.strings;
  root.replaceChildren(
    h('div', { classes: ['sheet'] }, [
      h('h2', { text: S['web.map.full'] }),
      drawMap(layoutWorld(state.map.world), S),
      h('div', { classes: ['buttons'] }, [
        h('button', { text: S['web.map.back'], on: { click: () => ui.change({ overlay: false }) } }),
      ]),
    ]),
  );
}

export function renderNotice(root, text) {
  root.hidden = !text;
  root.textContent = text ?? '';
}
