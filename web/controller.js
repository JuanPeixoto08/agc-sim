// Page logic without any DOM: assemble, load, run, keys, and the data the panels show. web/app.js only renders it.
import { assemble } from '../src/asm/assemble.js';
import { Agc } from '../src/core/agc.js';
import { Runner } from '../src/runner.js';
import { KEYCODES, DIGIT_CODES, RELAY_LAYOUT, decodeRelayWord, DskyModel } from '../src/dsky/dsky.js';
import { RUPT } from '../src/core/cpu.js';
import { TIME1, TIME2, TIME3, TIME4, TIME5, TIME6 } from '../src/core/timers.js';
import { disassemble } from '../src/core/disasm.js';
import { parseBin } from '../src/core/binfile.js';

export const MAIN_NAME = 'editor.agc';

// The real Apollo 11 Lunar Module software, assembled by yaYUL (see web/roms/README.md).
export const LUMINARY = {
  path: 'roms/Luminary099.bin',
  title: 'Luminary099',
  hint: 'Luminary099 (Apollo 11 LM) is running. Try VERB 3 5 ENTR (lamp test), then RSET; VERB 1 6 NOUN 3 6 ENTR (mission clock); VERB 0 5 NOUN 0 9 ENTR (alarm codes). PROG is lit because there is no IMU to align yet.',
};
const ROPE_BYTES = 36 * 1024 * 2;
export const SPEEDS = { '0.1x': 0.1, '1x': 1, '10x': 10, 'Max': Infinity };

// The shortest correct bare-metal program that lights PROG 11. It owns its vectors and stays alarm-safe: a
// periodic T3RUPT, and an idle loop that touches NEWJOB (067) and runs a non-TC instruction.
export const DEFAULT_PROGRAM = `# PROG 11 - the shortest bare-metal program that lights the DSKY PROG display.
# Nothing is resident: this program owns every vector at 04000.

A		EQUALS	0			# register definitions (as in yaYUL)
L		EQUALS	1
ARUPT		EQUALS	10			# interrupt save cell for A
LRUPT		EQUALS	11			# interrupt save cell for L
TIME3		EQUALS	26
NEWJOB		EQUALS	67			# touching it feeds the Night Watchman

		SETLOC	4000
		INHINT				# interrupts stay off while we set up
		TCF	START
		NOOP
		NOOP

		SETLOC	4004			# T6RUPT: unused vectors just resume
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4010			# T5RUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4014			# T3RUPT: periodic wake-up
		TCF	T3RUPT
		NOOP
		NOOP
		NOOP

		SETLOC	4020			# T4RUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4024			# KEYRUPT1: a key press must not crash us
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4030			# KEYRUPT2
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4034			# UPRUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4040			# DOWNRUPT (pending at power-on)
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4044			# RADAR RUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4050			# HANDRUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4100
START		CA	T3START
		TS	TIME3			# first T3RUPT in 40 ms
		CA	PROG11
		EXTEND
		WRITE	10			# channel 010, row 013: PROG = 1 1
		RELINT
IDLE		CA	NEWJOB			# touch NEWJOB, then a non-TC instruction
		TCF	IDLE

T3RUPT		DXCH	ARUPT			# save A and L
		CA	T3START
		TS	TIME3			# schedule the next T3RUPT
		DXCH	ARUPT			# restore A and L
		RESUME

PROG11		OCT	54143			# row 013, left digit 1 (03 << 5), right digit 1 (03)
T3START		OCT	37774			# TIME3 overflows after 4 counts of 10 ms = 40 ms (Rupt Lock needs this to be short)
`;

// ---- Editor document: dirty flag, replace confirmation, autosave restore (the DOM layer does the side effects) ----
export const AUTOSAVE_KEY = 'agc-sim.editor-source';
export const CONFIRM_REPLACE = 'The editor has changes that are not saved to a file. Replace them?';

export class EditorDoc {
  // `clean` is the text last loaded from the default, an example or a file, or last saved to a file.
  constructor(clean = '') {
    this.clean = clean;
    this.text = clean;
  }

  // Startup: the autosaved text (when there is some) wins over the default program. Anything that differs from
  // the default counts as unsaved work, so replacing it asks first.
  static start(stored, defaultText) {
    const doc = new EditorDoc(defaultText);
    const restored = typeof stored === 'string' && stored.trim() !== '' && stored !== defaultText;
    if (restored) doc.text = stored;
    doc.restored = restored;
    return doc;
  }

  edit(text) { this.text = text; }
  get dirty() { return this.text !== this.clean; }
  // True when replacing the text would throw away unsaved edits.
  needsConfirm() { return this.dirty && this.text.trim() !== ''; }
  // The text now matches a file or example (loaded or saved).
  markClean(text = this.text) { this.text = text; this.clean = text; }
}

const ROWS = { 0o13: ['PROG'], 0o12: ['VERB'], 0o11: ['NOUN'], 0o10: ['R1'], 0o7: ['R1'], 0o6: ['R1'],
  0o5: ['R2'], 0o4: ['R2'], 0o3: ['R2', 'R3'], 0o2: ['R3'], 0o1: ['R3'] };
const LAMP_NAMES = { prioDisp: 'PRIO DISP', noDap: 'NO DAP', vel: 'VEL', noAtt: 'NO ATT', alt: 'ALT',
  gimbalLock: 'GIMBAL LOCK', tracker: 'TRACKER', prog: 'PROG', issWarning: 'ISS WARNING', compActy: 'COMP ACTY',
  uplinkActy: 'UPLINK ACTY', temp: 'TEMP', keyRel: 'KEY REL', oprErr: 'OPR ERR' };

const oct = (n, w) => n.toString(8).padStart(w, '0');
const dig = (d) => (d === null ? '_' : String(d));

function regText(name, st) {
  if (name === 'PROG' || name === 'VERB' || name === 'NOUN') return `${name} ${st[name.toLowerCase()].map(dig).join('')}`;
  const r = st[name.toLowerCase()];
  return `${name} ${r.sign || ' '}${r.digits.map(dig).join('')}`;
}

// Turns channel log entries into readable lines. The relay rows are replayed through a throwaway DskyModel
// (fed only by channel writes, like the real one), so the display text is the register as it looked after that write.
// `baseline` is replayed first (silently): the latched rows from before the entries began (see Runner.logBaseline).
export function decodeLogEntries(entries, baseline = []) {
  let onWrite = null;
  const replay = new DskyModel({ channels: { onWrite: (fn) => { onWrite = fn; } } });
  for (const { ch, value } of baseline) onWrite(ch, value);
  return entries.map(({ mct, ch, value }) => {
    const head = `${String(mct).padStart(9)}  WRITE ${oct(ch, 2)} ${oct(value, 5)}`;
    onWrite(ch, value);
    const st = replay.state;
    if (ch === 0o10) {
      const { row } = decodeRelayWord(value);
      if (row === 0o14) {
        const lit = Object.keys(LAMP_NAMES).filter((k) => st.lamps[k] && ['prioDisp', 'noDap', 'vel', 'noAtt', 'alt', 'gimbalLock', 'tracker', 'prog'].includes(k));
        return `${head}  LAMPS ${lit.map((k) => LAMP_NAMES[k]).join(', ') || 'none'}`;
      }
      const names = ROWS[row];
      if (!names) return `${head}  row ${oct(row, 2)}`;
      return `${head}  ${names.map((n) => regText(n, st)).join('  ')}`;
    }
    if (ch === 0o11) {
      const lit = ['issWarning', 'compActy', 'uplinkActy', 'temp', 'keyRel', 'oprErr'].filter((k) => st.lamps[k]).map((k) => LAMP_NAMES[k]);
      if (value & 0o40) lit.push('V/N FLASH');   // the request bit; the dark phase comes from the clock, not from this write
      return `${head}  ${lit.join(', ') || 'lamps off'}`;
    }
    return head;
  });
}

export class Controller {
  constructor({ now, wall } = {}) {
    this.agc = new Agc();
    const opts = {};
    if (now) opts.now = now;
    if (wall) opts.wall = wall;
    this.runner = new Runner(this.agc, opts);
    this.symbols = new Map();
    this.lastResult = null;
    this.loaded = null;   // title of a booted rope image, or null when the editor's program is loaded
  }

  get running() { return this.runner.running; }
  get dsky() { return this.runner.dsky; }
  get dskyState() { return this.runner.dsky.state; }

  // Assembles `text`. On success the new rope is loaded (machine reset, paused unless it was running);
  // on failure the machine is left alone.
  assemble(text, name = MAIN_NAME) {
    const res = assemble(name, (n) => (n === name ? text : undefined));
    const errors = res.errors.map((e) => ({ file: e.file ?? name, lineNo: e.lineNo, message: e.message }));
    const warnings = res.warnings.map((e) => ({ file: e.file ?? name, lineNo: e.lineNo, message: e.message }));
    // A program that stores nothing (no SETLOC into fixed memory) would replace the running rope with an empty one.
    // The assembler only warns about it (as yaYUL does); here it is an error so the running program is kept.
    if (res.ok && res.listing.length === 0) {
      res.ok = false;
      errors.push({ file: name, lineNo: 0, message: 'The program stores no words in the rope: start it with SETLOC 4000, and give it code or data' });
    }
    if (res.ok) {
      this.runner.load(res.rope);
      this.symbols = res.symbols;
      this.loaded = null;
    }
    this.lastResult = { ok: res.ok, errors, warnings, symbols: res.symbols };
    return this.lastResult;
  }

  // Loads a ready-made rope image (a yaYUL .bin, e.g. Luminary099) in place of the editor's program:
  // machine reset, paused, no symbols. Throws on bytes that are not a 36-bank rope.
  bootRope(bytes, title) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== ROPE_BYTES) {
      throw new Error(`${title} is not a rope image (expected ${ROPE_BYTES} bytes)`);
    }
    this.runner.pause();
    this.runner.load(parseBin(bytes));
    this.symbols = new Map();
    this.loaded = title;
  }

  run() { this.runner.start(); }
  pause() { this.runner.pause(); }
  step() { this.runner.pause(); this.runner.stepInstruction(); }
  reset() { this.runner.reset(); }
  tick() { return this.runner.tick(); }
  setSpeed(label) { this.runner.speed = SPEEDS[label] ?? 1; }
  onState(fn) { return this.runner.onState(fn); }
  clearLog() { this.runner.clearLog(); }

  // key: a KEYCODES name or digit (0-9, VERB, NOUN, PLUS, MINUS, ENTR, CLR, RSET, KEYREL).
  press(key) {
    const code = KEYCODES[key];
    if (code === undefined) throw new Error(`Unknown key ${key}`);
    this.agc.pressKey(code);
  }

  pro(down) { this.agc.setPro(down); }

  registers() {
    const e = this.agc.memory.erasable;
    return { A: oct(e[0], 6), L: oct(e[1], 5), Q: oct(e[2], 5), Z: oct(e[5], 5), EB: oct(e[3], 4), FB: oct(e[4], 5), BB: oct(e[6], 5) };
  }

  nextInstruction() {
    const { cpu } = this.agc;
    const z = cpu.z & 0o7777;
    // The word the CPU will really run: BRUPT right after RESUME, or the memory word plus a pending INDEX value.
    const word = cpu.peekWord();
    const note = cpu.substitute ? '  (BRUPT)' : cpu.indexValue ? '  (indexed)' : '';
    return `${oct(z, 4)}  ${oct(word, 5)}  ${disassemble(word, { extend: cpu.extend, address: z })}${note}`;
  }

  // 64 words from `addr` in `bank` (EB bank for 1400-1777, fixed bank for 2000-3777; others ignore it).
  memoryWindow(bank, addr) {
    const { memory } = this.agc;
    const out = [];
    for (let i = 0; i < 64; i++) {
      const a = (addr + i) & 0o7777;
      let word;
      if (a < 0o1400) word = a === 7 ? 0 : memory.erasable[a];
      else if (a < 0o2000) word = memory.erasable[(bank & 7) * 256 + (a & 0o377)];
      else if (a < 0o4000) word = memory.readFixed(bank, a);
      else word = memory.readFixed(a < 0o6000 ? 2 : 3, a);
      out.push({ addr: a, word });
    }
    return out;
  }

  symbolList() {
    return [...this.symbols].map(([name, s]) => ({ name, bank: s.bank, addr: s.addr }))
      .sort((a, b) => (a.addr - b.addr) || a.name.localeCompare(b.name));
  }

  decodedLog() { return decodeLogEntries(this.runner.channelLog, this.runner.logBaseline); }
}

// Tables for the reference card, built from the same constants the emulator uses (nothing retyped).
export function referenceData() {
  const { ROW, REG_DIGITS, SIGN_ROWS, ROW14_LAMPS, CH11_LAMPS, CH11_FLASH } = RELAY_LAYOUT;
  const rows = new Map();
  const slot = (row) => { if (!rows.has(row)) rows.set(row, { row, bit11: '-', left: '-', right: '-' }); return rows.get(row); };
  const named = { [ROW.PROG]: ['MD1 (program)', 'MD2'], [ROW.VERB]: ['VD1 (verb)', 'VD2'], [ROW.NOUN]: ['ND1 (noun)', 'ND2'] };
  for (const [row, [l, r]] of Object.entries(named)) Object.assign(slot(Number(row)), { left: l, right: r });
  for (const [reg, digits] of Object.entries(REG_DIGITS)) {
    digits.forEach(([row, side], i) => { slot(row)[side] = `${reg.toUpperCase()}D${i + 1}`; });
    const [plus, minus] = SIGN_ROWS[reg];
    slot(plus).bit11 = `+${reg.toUpperCase()}`;
    slot(minus).bit11 = `\u2212${reg.toUpperCase()}`;
  }
  Object.assign(slot(ROW.LAMPS), { bit11: 'lamps', left: 'see lamp bits', right: '' });
  const bitNo = (mask) => Math.log2(mask) + 1;
  const lampName = (k) => LAMP_NAMES[k] ?? k;
  return {
    relayRows: [...rows.values()].sort((a, b) => b.row - a.row),
    digitCodes: DIGIT_CODES.map((code, digit) => ({ digit, code })),
    row14Bits: ROW14_LAMPS.map(([k, mask]) => ({ bit: bitNo(mask), name: lampName(k) })).sort((a, b) => a.bit - b.bit),
    ch11Bits: [...CH11_LAMPS.map(([k, mask]) => ({ bit: bitNo(mask), name: lampName(k) })),
      { bit: bitNo(CH11_FLASH), name: 'VERB/NOUN FLASH' }].sort((a, b) => a.bit - b.bit),
    keycodes: Object.entries(KEYCODES).map(([key, code]) => ({ key, code })),
    vectors: [{ name: 'START / GOJAM', addr: 0o4000 },
      ...Object.entries(RUPT).map(([name, n]) => ({ name: `${name}RUPT`, addr: 0o4000 + 4 * n }))],
    timeRegs: Object.entries({ TIME1, TIME2, TIME3, TIME4, TIME5, TIME6 }).map(([name, addr]) => ({ name, addr })),
  };
}

/**
 * Normalizes web/examples/index.json. Canonical format: an array of `{ file, title, blurb }`, where `file` is a
 * path relative to web/examples/. Also tolerated: `{ examples: [...] }`, plain string entries (the file name),
 * `path` for `file` and `name` for `title`. Entries without a file are dropped; anything unusable gives [].
 */
export function parseExamplesIndex(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.examples) ? json.examples : [];
  const out = [];
  for (const e of list) {
    if (typeof e === 'string') out.push({ file: e, title: e, blurb: '' });
    else if (e && typeof e === 'object') {
      const file = e.file ?? e.path;
      if (typeof file === 'string' && file) out.push({ file, title: String(e.title ?? e.name ?? file), blurb: String(e.blurb ?? '') });
    }
  }
  return out;
}

// Editor gutter marks: line number -> 'err' | 'warn'. An error beats a warning on the same line; lineNo 0 has no line.
export function mergeGutterMarks(errors, warnings) {
  const marks = new Map();
  for (const w of warnings) if (w.lineNo > 0) marks.set(w.lineNo, 'warn');
  for (const e of errors) if (e.lineNo > 0) marks.set(e.lineNo, 'err');
  return marks;
}
