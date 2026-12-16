// Thin DOM layer over controller.js: it renders and forwards events. Machine logic lives in the tested modules.
import { Controller, DEFAULT_PROGRAM, referenceData } from './controller.js';
import { createDskyView, KEY_BINDINGS, LEGEND } from './dsky-view.js';

const $ = (id) => document.getElementById(id);
const ctl = new Controller();
const oct = (n, w) => n.toString(8).padStart(w, '0');

// ---- DSKY -----------------------------------------------------------------
const view = createDskyView($('dsky'), {
  key: (id) => ctl.press(id),
  pro: (down) => ctl.pro(down),
});
ctl.dsky.onChange((st) => view.render(st));
view.render(ctl.dskyState);
$('legend').textContent = LEGEND;

// Keyboard bindings are active only when focus is not in the editor (or another text field).
addEventListener('keydown', (ev) => {
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
  if (/^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
  const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  const id = KEY_BINDINGS[k];
  if (id === undefined) return;
  ev.preventDefault();
  view.press(id, true);
  if (id !== 'PRO') view.press(id, false);
});
addEventListener('keyup', (ev) => {
  if (ev.key.toLowerCase() === 'p') view.press('PRO', false);
});
addEventListener('blur', () => view.press('PRO', false));

// ---- Editor ---------------------------------------------------------------
const src = $('src');
const gutter = $('gutter');
const LINE_H = 18;
let marks = new Map();   // line number -> 'err' | 'warn'

function drawGutter() {
  const n = src.value.split('\n').length;
  let out = '';
  for (let i = 1; i <= n; i++) out += `<span${marks.has(i) ? ` class="${marks.get(i)}"` : ''}>${i}</span>`;
  gutter.innerHTML = out;
  gutter.scrollTop = src.scrollTop;
}
src.addEventListener('input', drawGutter);
src.addEventListener('scroll', () => { gutter.scrollTop = src.scrollTop; });
src.addEventListener('keydown', (ev) => {
  if (ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey) {
    ev.preventDefault();
    src.setRangeText('\t', src.selectionStart, src.selectionEnd, 'end');
    drawGutter();
  } else if (ev.key === 'Enter' && ev.ctrlKey) {
    ev.preventDefault();
    doAssemble();
  }
});

function jumpToLine(lineNo) {
  const lines = src.value.split('\n');
  const idx = Math.min(Math.max(lineNo, 1), lines.length) - 1;
  let start = 0;
  for (let i = 0; i < idx; i++) start += lines[i].length + 1;
  src.focus();
  src.setSelectionRange(start, start + lines[idx].length);
  src.scrollTop = Math.max(0, idx * LINE_H - src.clientHeight / 2);
  gutter.scrollTop = src.scrollTop;
}

function setSource(text) {
  src.value = text;
  marks = new Map();
  drawGutter();
  src.scrollTop = 0;
}

// ---- Assemble / messages --------------------------------------------------
function setStatus(text, cls = '') {
  const s = $('status');
  s.textContent = text;
  s.className = `status ${cls}`;
}

function showMessages(res) {
  const ul = $('errors');
  ul.textContent = '';
  marks = new Map();
  const add = (m, cls) => {
    const li = document.createElement('li');
    li.className = cls;
    const where = document.createElement('span');
    where.className = 'where';
    where.textContent = m.lineNo > 0 ? `line ${m.lineNo}` : 'source';
    li.append(where, m.message);
    if (m.lineNo > 0) {
      li.addEventListener('click', () => jumpToLine(m.lineNo));
      if (!marks.has(m.lineNo) || cls === 'error') marks.set(m.lineNo, cls === 'error' ? 'err' : 'warn');
    }
    ul.appendChild(li);
  };
  res.errors.forEach((e) => add(e, 'error'));
  res.warnings.forEach((w) => add(w, 'warning'));
  if (res.ok && res.warnings.length === 0) {
    const li = document.createElement('li');
    li.className = 'ok';
    li.textContent = 'Assembled with no errors.';
    ul.appendChild(li);
  }
  drawGutter();
}

function doAssemble() {
  const res = ctl.assemble(src.value);
  showMessages(res);
  if (res.ok) {
    renderSymbols();
    setStatus(`Assembled: ${res.symbols.size} symbols${ctl.running ? ', running' : ', paused'}`, 'good');
  } else {
    setStatus(`${res.errors.length} error${res.errors.length === 1 ? '' : 's'}; previous program unchanged`, 'bad');
  }
  renderDebug(true);
}

// ---- Buttons --------------------------------------------------------------
$('btn-assemble').addEventListener('click', doAssemble);
$('btn-run').addEventListener('click', () => { ctl.run(); setStatus('Running'); });
$('btn-pause').addEventListener('click', () => { ctl.pause(); setStatus('Paused'); renderDebug(true); });
$('btn-step').addEventListener('click', () => { ctl.step(); setStatus('Paused (stepped)'); renderDebug(true); });
$('btn-reset').addEventListener('click', () => { ctl.reset(); renderDebug(true); });
$('speed').addEventListener('change', (ev) => ctl.setSpeed(ev.target.value));
$('log-clear').addEventListener('click', () => { ctl.clearLog(); renderDebug(true); });

// ---- Open file / examples -------------------------------------------------
$('btn-open').addEventListener('click', () => $('file-open').click());
$('file-open').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if (f) { setSource(await f.text()); setStatus(`Opened ${f.name}`); }
  ev.target.value = '';
});

let exampleFiles = [];
async function loadExamplesMenu() {
  const sel = $('examples');
  try {
    const res = await fetch('examples/index.json');
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.examples ?? [];
    if (list.length === 0) throw new Error('empty');
    exampleFiles = list.map((e) => (typeof e === 'string' ? { file: e, title: e } : { file: e.file ?? e.path, title: e.title ?? e.name ?? e.file }));
    exampleFiles.forEach((e, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = e.title;
      sel.appendChild(o);
    });
  } catch {
    sel.options[0].textContent = 'No examples yet';
    sel.disabled = true;
  }
}
$('examples').addEventListener('change', async (ev) => {
  const e = exampleFiles[Number(ev.target.value)];
  ev.target.value = '';
  if (!e) return;
  try {
    const res = await fetch(`examples/${e.file}`);
    if (!res.ok) throw new Error(String(res.status));
    setSource(await res.text());
    setStatus(`Loaded ${e.title}`);
  } catch (err) {
    setStatus(`Could not load ${e.file}: ${err.message}`, 'bad');
  }
});

// ---- Debug panel ----------------------------------------------------------
let memBank = 0, memAddr = 0o4000;
function renderMem() {
  const win = ctl.memoryWindow(memBank, memAddr);
  let out = '';
  for (let r = 0; r < 8; r++) {
    out += `<span class="addr">${oct(win[r * 8].addr, 4)}</span> `;
    out += win.slice(r * 8, r * 8 + 8).map((w) => oct(w.word, 5)).join(' ') + '\n';
  }
  $('mem').innerHTML = out;
}
function showMem(bank, addr) {
  memBank = bank; memAddr = addr;
  $('mem-bank').value = oct(bank, 2).replace(/^0+(?=.)/, '');
  $('mem-addr').value = oct(addr, 4);
  renderMem();
}
$('mem-go').addEventListener('click', () => {
  const b = parseInt($('mem-bank').value, 8), a = parseInt($('mem-addr').value, 8);
  if (Number.isFinite(b) && Number.isFinite(a)) { memBank = b; memAddr = a & 0o7777; renderMem(); }
});

function renderSymbols() {
  const f = $('sym-filter').value.trim().toUpperCase();
  const ul = $('symbols');
  ul.textContent = '';
  for (const s of ctl.symbolList()) {
    if (f && !s.name.includes(f)) continue;
    const li = document.createElement('li');
    const a = document.createElement('span'), b = document.createElement('span');
    a.textContent = s.name;
    b.textContent = `${s.bank === null ? '--' : oct(s.bank, 2)}:${oct(s.addr, 4)}`;
    li.append(a, b);
    li.addEventListener('click', () => showMem(s.bank ?? 0, s.addr & ~7));
    ul.appendChild(li);
  }
}
$('sym-filter').addEventListener('input', renderSymbols);

let lastDebug = 0, dirty = true;
ctl.onState(() => { dirty = true; });
function renderDebug(force) {
  const now = performance.now();
  if (!force && (!dirty || now - lastDebug < 100)) return;
  lastDebug = now; dirty = false;
  const r = ctl.registers();
  $('regs').innerHTML = Object.entries(r).map(([k, v]) => `<span><b>${k}</b><i>${v}</i></span>`).join('');
  $('next').innerHTML = `<b>NEXT</b>${ctl.nextInstruction()}`;
  renderMem();
  const lines = ctl.decodedLog();
  const log = $('log');
  const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
  log.textContent = lines.slice(-200).join('\n');
  if (stick) log.scrollTop = log.scrollHeight;
}

// ---- Reference card -------------------------------------------------------
function table(head, rows) {
  const t = document.createElement('table');
  const tr = t.insertRow();
  head.forEach((h) => { const th = document.createElement('th'); th.textContent = h; tr.appendChild(th); });
  rows.forEach((r) => { const row = t.insertRow(); r.forEach((c) => { row.insertCell().textContent = c; }); });
  return t;
}
function buildReference() {
  const d = referenceData();
  const body = $('refbody');
  const section = (title, t) => { const h = document.createElement('h3'); h.textContent = title; body.append(h, t); };
  section('Channel 010 relay word: AAAA B CCCCC DDDDD (rows octal)', table(['Row', 'Bit 11', 'Bits 10-6', 'Bits 5-1'],
    d.relayRows.map((r) => [oct(r.row, 2), r.bit11, r.left, r.right])));
  section('5-bit digit codes', table(['Digit', 'Binary', 'Octal'],
    [['blank', '00000', '00'], ...d.digitCodes.map((c) => [String(c.digit), c.code.toString(2).padStart(5, '0'), oct(c.code, 2)])]));
  section('Channel 010 row 014 lamp bits', table(['Bit', 'Lamp'], d.row14Bits.map((b) => [String(b.bit), b.name])));
  section('Channel 011 bits', table(['Bit', 'Function'], d.ch11Bits.map((b) => [String(b.bit), b.name])));
  section('Keycodes (channel 015); PRO is channel 032 bit 14, active low', table(['Key', 'Code'], d.keycodes.map((k) => [k.key, oct(k.code, 2)])));
  section('Interrupt vectors', table(['Vector', 'Address'], d.vectors.map((v) => [v.name, oct(v.addr, 4)])));
  section('Timer registers', table(['Register', 'Address'], d.timeRegs.map((t) => [t.name, oct(t.addr, 2)])));
}

// ---- Start ----------------------------------------------------------------
setSource(DEFAULT_PROGRAM);
buildReference();
loadExamplesMenu();
doAssemble();
setStatus('Paused; press Run', '');
function frame() {
  ctl.tick();
  renderDebug(false);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
