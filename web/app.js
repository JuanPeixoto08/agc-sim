// Thin DOM layer over controller.js: it renders and forwards events. Machine logic lives in the tested modules.
import { Controller, LUMINARY, DEFAULT_PROGRAM, EditorDoc, AUTOSAVE_KEY, CONFIRM_REPLACE, referenceData, parseExamplesIndex, mergeGutterMarks } from './controller.js';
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

// Keyboard bindings are active only when focus is not in the editor (or another text field or select).
// A focused button only keeps Enter and Space for itself. Esc leaves the editor or any field.
const FIELD = /^(TEXTAREA|INPUT|SELECT)$/;
addEventListener('keydown', (ev) => {
  const tag = document.activeElement?.tagName ?? '';
  if (ev.key === 'Escape' && (FIELD.test(tag) || tag === 'BUTTON')) { document.activeElement.blur(); return; }
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
  if (FIELD.test(tag)) return;
  if (tag === 'BUTTON' && (ev.key === 'Enter' || ev.key === ' ')) return;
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
// Chrome and Edge focus a clicked button; hand focus back so the DSKY keys keep working after Run, Assemble, etc.
document.addEventListener('click', (ev) => { if (ev.target.closest?.('button')) ev.target.closest('button').blur(); });
document.addEventListener('change', (ev) => { if (ev.target.tagName === 'SELECT') ev.target.blur(); });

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
src.addEventListener('input', () => {
  drawGutter();
  doc.edit(src.value);
  try { localStorage.setItem(AUTOSAVE_KEY, src.value); } catch { /* storage full or blocked: autosave is best effort */ }
});
src.addEventListener('scroll', () => { gutter.scrollTop = src.scrollTop; });
src.addEventListener('keydown', (ev) => {
  if (ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey) {
    ev.preventDefault();
    src.setRangeText('\t', src.selectionStart, src.selectionEnd, 'end');
    drawGutter();
  } else if (ev.key === 'Enter' && ev.ctrlKey) {
    ev.preventDefault();
    doAssemble();
    src.blur();   // hand the keyboard back to the DSKY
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

// The editor text as the machine's document: dirty flag, restore at start (decisions live in controller.js).
let storedText = null;
try { storedText = localStorage.getItem(AUTOSAVE_KEY); } catch { /* storage blocked */ }
const doc = EditorDoc.start(storedText, DEFAULT_PROGRAM);

// Replaces the editor text with a file or example. Returns false (nothing changed) when the user keeps their edits.
function replaceSource(text) {
  doc.edit(src.value);
  if (doc.needsConfirm() && !confirm(CONFIRM_REPLACE)) return false;
  setSource(text);
  doc.markClean(text);
  try { localStorage.setItem(AUTOSAVE_KEY, text); } catch { /* best effort */ }
  return true;
}

function saveSource() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([src.value], { type: 'text/plain' }));
  a.download = 'program.agc';
  a.click();
  URL.revokeObjectURL(a.href);
  doc.markClean(src.value);
  setStatus('Saved program.agc');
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
  marks = mergeGutterMarks(res.errors, res.warnings);
  const add = (m, cls) => {
    const li = document.createElement('li');
    li.className = cls;
    const where = document.createElement('span');
    where.className = 'where';
    where.textContent = m.lineNo > 0 ? `line ${m.lineNo}` : 'source';
    li.append(where, m.message);
    if (m.lineNo > 0) {
      li.addEventListener('click', () => jumpToLine(m.lineNo));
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
    $('boot-hint').hidden = true;
    renderSymbols();
    setStatus(`Assembled: ${res.symbols.size} symbols${ctl.running ? ', running' : ', paused'}`, 'good');
  } else {
    setStatus(`${res.errors.length} error${res.errors.length === 1 ? '' : 's'}; previous program unchanged`, 'bad');
  }
  renderDebug(true);
}

// ---- Buttons --------------------------------------------------------------
$('btn-assemble').addEventListener('click', doAssemble);
$('btn-luminary').addEventListener('click', bootLuminary);

// Boots the shipped Luminary099 rope and starts it. The editor text is left alone: Assemble switches back.
async function bootLuminary() {
  try {
    const res = await fetch(LUMINARY.path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    ctl.bootRope(new Uint8Array(await res.arrayBuffer()), LUMINARY.title);
  } catch (err) {
    setStatus(`Could not boot ${LUMINARY.title}: ${err.message}`, 'bad');
    return;
  }
  renderSymbols();
  ctl.run();
  $('boot-hint').textContent = LUMINARY.hint;
  $('boot-hint').hidden = false;
  setStatus(`${LUMINARY.title} running; press Assemble to go back to your program`, 'good');
  renderDebug(true);
}
$('btn-run').addEventListener('click', () => { ctl.run(); setStatus('Running'); });
$('btn-pause').addEventListener('click', () => { ctl.pause(); setStatus('Paused'); renderDebug(true); });
$('btn-step').addEventListener('click', () => { ctl.step(); setStatus('Paused (stepped)'); renderDebug(true); });
$('btn-reset').addEventListener('click', () => { ctl.reset(); renderDebug(true); });
$('speed').addEventListener('change', (ev) => ctl.setSpeed(ev.target.value));
$('log-clear').addEventListener('click', () => { ctl.clearLog(); renderDebug(true); });

// ---- Open file / examples -------------------------------------------------
$('btn-open').addEventListener('click', () => $('file-open').click());
$('btn-save').addEventListener('click', saveSource);
$('file-open').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if (f && replaceSource(await f.text())) setStatus(`Opened ${f.name}`);
  ev.target.value = '';
});

let exampleFiles = [];
async function loadExamplesMenu() {
  const sel = $('examples');
  try {
    const res = await fetch('examples/index.json');
    if (!res.ok) throw new Error(String(res.status));
    exampleFiles = parseExamplesIndex(await res.json());
    if (exampleFiles.length === 0) throw new Error('empty');
    exampleFiles.forEach((e, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = e.title;
      o.title = e.blurb;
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
    if (replaceSource(await res.text())) setStatus(`Loaded ${e.title}`);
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
setSource(doc.text);
buildReference();
loadExamplesMenu();
doAssemble();
setStatus(doc.restored ? 'Paused; restored your last session\'s source' : 'Paused; press Run', '');
function frame() {
  try {
    ctl.tick();
    renderDebug(false);
  } catch (err) {
    ctl.pause();
    setStatus(`Stopped by an internal error: ${err.message}`, 'bad');
    console.error(err);
  } finally {
    requestAnimationFrame(frame);
  }
}
requestAnimationFrame(frame);
