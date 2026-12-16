// DSKY rendering: SVG seven-segment digits, lamps and keys. It shows runner.dsky.state and sends key events out.
// It holds no machine logic. Keys go to callbacks (agc.pressKey / agc.setPro are called by the page).

const SVG = 'http://www.w3.org/2000/svg';
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };

const T = 6;   // segment thickness in a 36 x 60 digit cell
function hexH(x0, x1, y) {
  return [[x0, y], [x0 + T / 2, y - T / 2], [x1 - T / 2, y - T / 2], [x1, y], [x1 - T / 2, y + T / 2], [x0 + T / 2, y + T / 2]];
}
function hexV(x, y0, y1) {
  return [[x, y0], [x + T / 2, y0 + T / 2], [x + T / 2, y1 - T / 2], [x, y1], [x - T / 2, y1 - T / 2], [x - T / 2, y0 + T / 2]];
}
const SEG_POINTS = {
  a: hexH(7, 29, 4), g: hexH(7, 29, 30), d: hexH(7, 29, 56),
  f: hexV(4, 7, 27), b: hexV(32, 7, 27), e: hexV(4, 33, 53), c: hexV(32, 33, 53),
};

function el(tag, attrs = {}, parent) {
  const ns = ['svg', 'polygon', 'g', 'rect', 'text'].includes(tag) && attrs.__svg !== false ? SVG : null;
  const e = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k !== '__svg') e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
const html = (tag, cls, parent, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
};

function makeDigit(parent) {
  const svg = el('svg', { viewBox: '0 0 36 60', class: 'digit' }, parent);
  const segs = {};
  for (const [name, pts] of Object.entries(SEG_POINTS)) {
    segs[name] = el('polygon', { points: pts.map((p) => p.join(',')).join(' '), class: 'seg' }, svg);
  }
  return { set(d) {
    const on = d === null || d === undefined ? '' : SEGMENTS[d];
    for (const [n, s] of Object.entries(segs)) s.classList.toggle('on', on.includes(n));
  } };
}

// A sign cell: a plus bar and a minus bar (the plus is the bar plus a vertical stroke).
function makeSign(parent) {
  const svg = el('svg', { viewBox: '0 0 36 60', class: 'digit sign' }, parent);
  const minus = el('polygon', { points: hexH(8, 28, 30).map((p) => p.join(',')).join(' '), class: 'seg' }, svg);
  const vert = el('polygon', { points: hexV(18, 16, 44).map((p) => p.join(',')).join(' '), class: 'seg' }, svg);
  return { set(sign) {
    minus.classList.toggle('on', sign === '+' || sign === '-');
    vert.classList.toggle('on', sign === '+');
  } };
}

function makeGroup(parent, n, cls) {
  const wrap = html('div', `digits ${cls ?? ''}`, parent);
  const digits = Array.from({ length: n }, () => makeDigit(wrap));
  return { wrap, set(list) { digits.forEach((d, i) => d.set(list[i])); } };
}

// Rows of two lamps, in the real panel order. state key null = no decoded channel (always off here).
const LAMP_ROWS = [
  [['UPLINK ACTY', 'uplinkActy', 'white'], ['TEMP', 'temp', 'amber']],
  [['NO ATT', 'noAtt', 'white'], ['GIMBAL LOCK', 'gimbalLock', 'amber']],
  [['STBY', null, 'white'], ['PROG', 'prog', 'amber']],
  [['KEY REL', 'keyRel', 'white'], ['RESTART', null, 'amber']],
  [['OPR ERR', 'oprErr', 'white'], ['TRACKER', 'tracker', 'amber']],
  [['PRIO DISP', 'prioDisp', 'white'], ['ALT', 'alt', 'white']],
  [['NO DAP', 'noDap', 'white'], ['VEL', 'vel', 'white']],
];

// Real arrangement in columns; [label, key id, top row (1-6), row span]. The id is a KEYCODES name, or PRO.
const KEY_COLUMNS = [
  [['VERB', 'VERB', 2], ['NOUN', 'NOUN', 4]],
  [['+', 'PLUS', 1], ['\u2212', 'MINUS', 3], ['0', 0, 5]],
  [['7', 7, 1], ['4', 4, 3], ['1', 1, 5]],
  [['8', 8, 1], ['5', 5, 3], ['2', 2, 5]],
  [['9', 9, 1], ['6', 6, 3], ['3', 3, 5]],
  [['CLR', 'CLR', 1], ['PRO', 'PRO', 3], ['KEY REL', 'KEYREL', 5]],
  [['ENTR', 'ENTR', 2], ['RSET', 'RSET', 4]],
];

// Keyboard bindings (also used for the legend).
export const KEY_BINDINGS = {
  0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9,
  v: 'VERB', n: 'NOUN', '+': 'PLUS', '=': 'PLUS', '-': 'MINUS', Enter: 'ENTR', Backspace: 'CLR', p: 'PRO', r: 'RSET', k: 'KEYREL',
};
export const LEGEND = '0-9 digits \u00b7 V verb \u00b7 N noun \u00b7 + / - signs \u00b7 Enter ENTR \u00b7 Backspace CLR \u00b7 P PRO (hold) \u00b7 R RSET \u00b7 K KEY REL';

// Builds the DSKY into `root`. handlers: { key(id), pro(down) }. Returns { render(state), press(id, down) }.
export function createDskyView(root, handlers) {
  root.textContent = '';
  const body = html('div', 'dsky-body', root);
  const top = html('div', 'dsky-top', body);

  // Left annunciator panel
  const lampPanel = html('div', 'lamp-panel', top);
  const lamps = [];
  for (const row of LAMP_ROWS) {
    for (const [label, key, color] of row) {
      const lamp = html('div', `lamp ${color}`, lampPanel, label);
      lamps.push({ lamp, key });
    }
  }

  // Display panel
  const disp = html('div', 'display', top);
  const r0 = html('div', 'disp-row top-row', disp);
  const comp = html('div', 'block lit', html('div', 'cell comp', r0), 'COMP ACTY');
  const progCell = html('div', 'cell', r0);
  html('div', 'block lit', progCell, 'PROG');
  const prog = makeGroup(progCell, 2);

  const r1 = html('div', 'disp-row', disp);
  const verbCell = html('div', 'cell', r1);
  html('div', 'block lit', verbCell, 'VERB');
  const verb = makeGroup(verbCell, 2);
  const nounCell = html('div', 'cell', r1);
  html('div', 'block lit', nounCell, 'NOUN');
  const noun = makeGroup(nounCell, 2);

  const regs = {};
  for (const name of ['r1', 'r2', 'r3']) {
    html('div', 'rule', disp);
    const row = html('div', 'disp-row reg', disp);
    const sign = makeSign(row);
    regs[name] = { sign, digits: makeGroup(row, 5) };
  }

  // Keyboard
  const pad = html('div', 'keypad', body);
  const keyEls = new Map();
  KEY_COLUMNS.forEach((col, c) => {
    for (const [label, id, rowStart] of col) {
      const b = html('button', `key${label.length > 2 ? ' small' : ''}`, pad, label);
      b.type = 'button';
      b.style.gridColumn = String(c + 1);
      b.style.gridRow = `${rowStart} / span 2`;
      b.dataset.key = String(id);
      keyEls.set(id, b);
      const down = (ev) => { ev.preventDefault(); press(id, true); };
      const up = () => press(id, false);
      b.addEventListener('mousedown', down);
      b.addEventListener('mouseup', up);
      b.addEventListener('mouseleave', () => { if (b.classList.contains('pressed')) press(id, false); });
    }
  });

  const held = new Set();
  // down=true: key goes down (and, except for PRO, is sent at once). PRO is held until up.
  function press(id, down) {
    const b = keyEls.get(id);
    if (!b) return;
    if (down) {
      if (held.has(id)) return;
      held.add(id);
      b.classList.add('pressed');
      if (id === 'PRO') handlers.pro(true); else handlers.key(id);
    } else {
      if (!held.has(id)) return;
      held.delete(id);
      b.classList.remove('pressed');
      if (id === 'PRO') handlers.pro(false);
    }
  }

  function render(state) {
    for (const { lamp, key } of lamps) lamp.classList.toggle('lit', key !== null && !!state.lamps[key]);
    comp.classList.toggle('off', !state.lamps.compActy);   // COMP ACTY is a channel 011 lamp: dim green when off
    prog.set(state.prog);
    // flashVerbNoun true means the verb/noun digits are dark in this flash phase.
    verb.set(state.flashVerbNoun ? [null, null] : state.verb);
    noun.set(state.flashVerbNoun ? [null, null] : state.noun);
    for (const name of ['r1', 'r2', 'r3']) {
      regs[name].sign.set(state[name].sign);
      regs[name].digits.set(state[name].digits);
    }
  }

  return { render, press };
}
