// Two-pass assembler: source lines -> core rope, symbols, listing, errors.
//
// The rules follow yaYUL (the Virtual AGC assembler) so that the rope is
// byte-identical to yaYUL's .bin: the same location-counter arithmetic
// (address.js), the same operand checks, and the same per-bank "bugger word"
// checksums (rope.js). Where yaYUL rejects a line, we reject it too, with an
// English message that names the offending token.
//
// Passes: the layout pass is repeated until no symbol changes value (yaYUL
// also iterates until its symbols settle); the last, stable pass is the one
// whose words and errors are reported.

import { loadSource } from './source.js';
import { parseDecimalConstant } from './expr.js';
import { OPCODES } from './opcodes.js';
import { INVALID, register, fromPseudo, incPc, fixedBankOf, usageOf, sameAddress } from './address.js';
import { addBuggerWords, cpuAddress, ROPE_BANKS } from './rope.js';

const MAX_PASSES = 20;
const o = (n, w = 4) => (n < 0 ? '-' : '') + Math.abs(n).toString(8).padStart(w, '0');

// yaYUL number syntax: octal unless it has an 8/9 or a trailing D. A leading
// sign is allowed. Returns null when the token is not a number.
export function parseNumber(s) {
  if (/^[+-]?[0-7]+$/.test(s)) return parseInt(s, 8);
  if (/^[+-]?\d+D$/.test(s) || /^[+-]?\d*[89]\d*$/.test(s)) return parseInt(s, 10);
  return null;
}
const signed = (s) => s[0] === '+' || s[0] === '-';

// Implied-address forms are spelled as another instruction with a fixed
// operand. "$n" names register n; A, L, Q and Z must be defined by the program,
// exactly as in yaYUL.
const ALIASES = {
  XXALQ: ['TC', 'A'], XLQ: ['TC', 'L'], RETURN: ['TC', 'Q'], RELINT: ['TC', '$3'], INHINT: ['TC', '$4'],
  EXTEND: ['TC', '$6'], COM: ['CS', 'A'], DOUBLE: ['AD', 'A'], DDOUBL: ['DAS', 'A'], ZL: ['LXCH', '$7'],
  ZQ: ['QXCH', '$7'], OVSK: ['TS', 'A'], TCAA: ['TS', 'Z'], DTCF: ['DXCH', '$4'], DTCB: ['DXCH', 'Z'],
  RESUME: ['INDEX', '$17'], SQUARE: ['MP', 'A'], DCOM: ['DCS', 'A'],
};
const REGISTERS = new Map(['$3', '$4', '$5', '$6', '$7', '$17'].map((r) => [r, register(parseInt(r.slice(1), 8))]));

// Address-field rule per instruction, derived from the opcode table:
//   'qc'  K10: the quarter-code bits must be 0 (or equal the opcode's own)
//   'pc'  K9 channel: the peripheral-code bits must be 0 (or the opcode's)
//   'nz'  fixed memory only: the quarter code must be nonzero (TCF, BZF, BZMF)
//   ''    K12: any address
function instruction(name) {
  if (name === 'EDRUPT') return { code: 0o7000, check: 'pc', extended: true, kPlus1: false };
  const op = OPCODES[name];
  if (!op || (op.kind !== 'basic' && op.kind !== 'extra') || name === 'INDEX') return null;
  const check = op.fixedOnly ? 'nz' : op.addrBits === 10 ? 'qc' : op.addrBits === 9 ? 'pc' : '';
  return { code: op.code, check, extended: op.kind === 'extra', kPlus1: !!op.kPlus1, fixed: name === 'CAF' };
}

const REACH = {
  qc: 'it takes an erasable address (0000-1777)',
  pc: 'it takes a channel number (000-777)',
  nz: 'it takes a fixed-memory address (2000-7777)',
};

// ---------------------------------------------------------------------------

class Pass {
  constructor(lines, symbols) {
    this.lines = lines;
    this.symbols = symbols; // name -> { addr, file, lineNo }, kept across passes
    this.changed = false;
    this.defined = new Set();
    this.used = new Array(0o44).fill(0);
    this.rope = new Uint16Array(ROPE_BANKS * 1024);
    this.written = new Uint8Array(ROPE_BANKS * 1024);
    this.listing = [];
    this.errors = [];
    this.warnings = [];
  }

  run() {
    let state = { pc: INVALID, extend: 0, indexValid: false };
    for (const line of this.lines) {
      this.line = line;
      const r = { pcIn: state.pc, pc: INVALID, extend: 0, indexValid: false, words: [], equals: false, fatal: null, warning: null };
      this.r = r;
      if (line.error) {
        Object.assign(r, { pc: state.pc, extend: state.extend, indexValid: state.indexValid, fatal: line.error });
      } else if (!line.op) {
        Object.assign(r, { pc: state.pc, extend: state.extend, indexValid: state.indexValid });
      } else {
        this.operation(line.op, line.operand.split(' '), state);
      }
      if (line.label && !r.equals) this.define(line.label, r.pcIn);
      this.store(r);
      const u = usageOf(r.pc);
      if (u && u[1] > this.used[u[0]]) this.used[u[0]] = u[1];
      if (r.fatal) this.errors.push({ file: line.file, lineNo: line.lineNo, message: r.fatal });
      else if (r.warning) this.warnings.push({ file: line.file, lineNo: line.lineNo, message: r.warning });
      state = { pc: r.pc, extend: r.extend, indexValid: r.indexValid };
    }
    return this;
  }

  fail(message) { this.r.fatal = message; }
  warn(message) { if (!this.r.warning) this.r.warning = message; }

  define(name, addr) {
    if (this.defined.has(name)) {
      this.fail(`Symbol "${name}" is defined more than once`);
      return;
    }
    this.defined.add(name);
    const old = this.symbols.get(name);
    if (!old || !sameAddress(old.addr, addr)) this.changed = true;
    this.symbols.set(name, { addr, file: this.line.file, lineNo: this.line.lineNo });
  }

  lookup(name) {
    return REGISTERS.get(name) ?? this.symbols.get(name)?.addr;
  }

  // Operand "SYM", "SYM +3", "+2" (relative), "" (the current location).
  symbolPlusOffset(pc, operand, mod) {
    if (operand === '') return pc;
    const n = parseNumber(operand);
    if (n !== null) return incPc(pc, n);
    const sym = this.lookup(operand);
    if (!sym) return null;
    if (mod !== '') {
      const off = parseNumber(mod);
      if (off !== null) return fromPseudo(sym.value + off);
      this.warn(`Offset "${mod}" after "${operand}" is not a number and is ignored`);
    }
    return sym;
  }

  // Words go to the rope only when the location counter is in fixed memory.
  store(r) {
    if (r.words.length === 0) return;
    const bank = fixedBankOf(r.pcIn);
    if (bank < 0) {
      this.warn(r.pcIn.invalid
        ? 'No location is set (use SETLOC), so this word is not stored in the rope'
        : 'The location counter is in erasable memory, so this word is not stored in the rope');
      return;
    }
    r.words.forEach((w, i) => {
      const off = (r.pcIn.sreg + i) & 0o1777;
      const idx = bank * 1024 + off;
      this.rope[idx] = w & 0o77777;
      this.written[idx] = 1;
      this.listing.push({ file: this.line.file, lineNo: this.line.lineNo, bank, addr: cpuAddress(bank, off), word: w & 0o77777 });
    });
  }

  // yaYUL rejects most directives right after EXTEND or INDEX.
  notAfterExtendOrIndex(op, state) {
    if (state.extend && !state.indexValid) this.fail(`${op} cannot follow EXTEND`);
    if (state.indexValid) this.fail(`${op} cannot follow INDEX`);
  }

  // Common checks for address-constant operands; true when usable.
  checkTarget(a, operand) {
    if (!a) this.fail(`Symbol "${operand}" is not defined`);
    else if (a.invalid) this.fail(`Address of "${operand}" is not resolved`);
    else if (!a.address) this.fail(`"${operand}" is not a memory address`);
    else return true;
    return false;
  }

  advance(state, n) {
    const pc = incPc(state.pc, n);
    if (!pc.invalid && pc.overflow) this.warn('This line runs past the end of its memory bank');
    this.r.pc = pc;
  }

  // -------------------------------------------------------------------------

  operation(op, fields, state) {
    const r = this.r;
    let [operand = '', mod1 = '', mod2 = ''] = fields;
    let alias = '';
    if (op === 'NOOP') {
      if (operand) this.warn('NOOP takes no operand');
      [op, operand, mod1, mod2, alias] = state.pc.erasable ? ['CA', 'A', '', '', 'NOOP'] : ['TCF', '+1', '', '', 'NOOP'];
    } else if (ALIASES[op]) {
      if (operand) this.warn(`${op} takes no operand`);
      alias = op;
      [op, operand] = ALIASES[op];
      mod1 = mod2 = '';
    }
    const ins = instruction(op);
    if (ins) return this.general(op, ins, operand, mod1 + mod2, state, alias);
    const handler = DIRECTIVES[op];
    if (handler) return handler.call(this, { op, operand, mod1, mod2, state });
    this.fail(`Unknown opcode "${op}"`);
    r.pc = incPc(state.pc, 1);
  }

  // Basic instructions and extracodes with an address field.
  general(op, ins, operand, args, state, alias) {
    const r = this.r;
    const name = alias || op;
    this.advance(state, 1);
    let word = ins.code | (ins.check === 'nz' ? 0o6000 : 0);
    let offset = 0;

    if (state.extend && !ins.extended && !state.indexValid) {
      if (state.extend !== 2) this.fail(`${name} cannot follow EXTEND (it is not an extracode)`);
    } else if (!state.extend && ins.extended) {
      this.fail(`${name} is an extracode: put EXTEND on the line before it`);
    }

    if (op === 'TCF' && operand === '') operand = '+0';
    let k;
    const n = parseNumber(operand);
    if (n !== null) {
      k = signed(operand) ? incPc(state.pc, n) : fromPseudo(n);
      if (args !== '') {
        const off = parseNumber(args);
        if (off !== null) offset = off;
      }
    } else {
      k = this.symbolPlusOffset(state.pc, operand, args);
      if (!k) this.fail(`Symbol "${operand}" is not defined`);
    }

    if (k) {
      if (k.invalid) this.fail(`Address of "${operand}" is not resolved`);
      else if (k.overflow) this.fail(`Address "${operand}" is outside its memory bank`);
      else if (!k.address && !k.constant) this.fail(`Operand "${operand}" is not an address`);
      else {
        if (k.constant) k = fromPseudo(k.value);
        if (ins.kPlus1) k = incPc(k, 1);
        let i = k.sreg;
        if (!state.indexValid) i = this.checkReach(name, ins, k, i);
        this.checkBank(state.pc, k);
        word = ins.code | i;
      }
    }

    if (opcodeIsTC6(ins, k)) r.extend = alias ? 1 : 2;
    word = addOffset(word, offset);
    r.words = [word];
  }

  // yaYUL accepts an operand in another switched bank (FB is a run-time
  // matter), so this is only a warning: code running in bank M cannot see
  // bank N through the switched window.
  checkBank(pc, k) {
    if (!(pc.fixed && pc.banked && k.fixed && k.banked)) return;
    const from = fixedBankOf(pc);
    const to = fixedBankOf(k);
    if (from !== to) this.warn(`Address ${o(to, 2)},${o(k.sreg)} is in another bank than this code (bank ${o(from, 2)})`);
  }

  // Mirrors yaYUL's address-field checks; returns the (possibly masked) field.
  checkReach(name, ins, k, i) {
    const addr = `Address 0${o(k.sreg)}`;
    if (ins.fixed && !k.fixed) {
      i &= ~0o7000;
      this.fail(`${addr} is not in fixed memory (${name} reads fixed memory only)`);
    }
    if (ins.check === 'pc') {
      if ((i & 0o7000) !== 0 && (i & 0o7000) !== (ins.code & 0o7000)) {
        i &= ~0o7000;
        this.fail(name === 'EDRUPT'
          ? `EDRUPT operand 0${o(k.sreg)} is out of range: write "EDRUPT 0"`
          : `Channel 0${o(k.sreg)} is not reachable by ${name}: ${REACH.pc}`);
      }
    } else if (ins.check === 'qc') {
      if ((i & 0o6000) !== 0 && (i & 0o6000) !== (ins.code & 0o6000)) {
        i &= ~0o6000;
        this.fail(`${addr} is not reachable by ${name}: ${REACH.qc}`);
      } else if ((i & 0o6000) !== 0) {
        this.warn(`${addr} is truncated to 0${o(i & 0o1777)} by ${name}: ${REACH.qc}`);
      }
    } else if (ins.check === 'nz' && (k.sreg & 0o6000) === 0) {
      i |= 0o6000;
      this.fail(`${addr} is not reachable by ${name}: ${REACH.nz}`);
    }
    return i;
  }
}

// A numeric offset after a numeric operand ("TC 6 +1") is added to the whole
// word, with yaYUL's correction when the sum crosses into the sign bit.
function addOffset(word, offset) {
  const sum = (word + offset) & 0o77777;
  return (sum & 0o40000) && !(word & 0o40000) ? sum - 1 : sum;
}

// TC 6 (or EXTEND) makes the next instruction an extracode.
function opcodeIsTC6(ins, k) {
  return ins.code === 0 && !ins.extended && k && !k.invalid && (k.constant || (k.erasable && k.unbanked)) && k.sreg === 6;
}

// ---------------------------------------------------------------------------
// Directives, plus INDEX (its own operand rules). `this` is the Pass; each sets
// this.r (pc, words, extend, ...).

const DIRECTIVES = {
  INDEX({ operand, mod1, state }) {
    const r = this.r;
    r.extend = state.extend;
    this.advance(state, 1);
    r.indexValid = true;
    let k;
    let offset = 0;
    const n = parseNumber(operand);
    if (n !== null) {
      k = signed(operand) ? incPc(state.pc, n) : fromPseudo(n);
      if (mod1 !== '' && parseNumber(mod1) !== null) offset = parseNumber(mod1);
    } else {
      k = this.symbolPlusOffset(state.pc, operand, mod1);
    }
    let word = 0o50000;
    if (!k) {
      this.fail(`Symbol "${operand}" is not defined`);
    } else {
      let sreg = k.sreg;
      if (!k.address && !k.constant) {
        this.fail(k.invalid ? `Address of "${operand}" is not resolved` : `Index "${operand}" is not an address`);
        sreg = 0;
      }
      if ((state.extend && sreg > 0o7777) || (!state.extend && sreg > 0o1777)) {
        this.fail(`Address 0${o(sreg)} is not reachable by INDEX: ${REACH.qc} (EXTEND first allows 0000-7777)`);
        sreg = 0;
      }
      word = 0o50000 + (k.constant ? k.value : sreg);
    }
    word = addOffset(word, offset);
    r.words = [word];
    if (word === 0o50017) r.indexValid = false; // RESUME
  },

  SETLOC({ operand, mod1, state }) {
    const r = this.r;
    r.extend = state.extend;
    if (state.indexValid) this.fail('SETLOC cannot follow INDEX');
    const n = parseNumber(operand);
    let pc;
    if (n !== null) {
      pc = signed(operand) ? incPc(state.pc, n) : fromPseudo(n);
      if (!signed(operand) && pc.invalid) this.fail(`SETLOC address ${operand} is outside 0-117777`);
    } else {
      pc = this.lookup(operand);
      if (!pc) {
        this.fail(`Symbol "${operand}" is not defined`);
        pc = INVALID;
      }
    }
    const off = parseNumber(mod1);
    if (off !== null) pc = incPc(pc, off);
    r.pc = r.pcIn = pc;
  },

  BANK({ operand, state }) {
    const r = this.r;
    r.extend = state.extend;
    if (state.indexValid) this.fail('BANK cannot follow INDEX');
    if (operand === '') {
      // Continue the current bank where its used words end.
      const pc = { ...state.pc };
      r.pc = pc;
      if (pc.invalid) return;
      if (!pc.address || !pc.fixed) {
        this.fail('BANK without an operand works only in fixed memory');
        return;
      }
      if (pc.banked) {
        const b = pc.fb + 0o10 * (pc.sup ? 1 : 0);
        pc.sreg = 0o2000 + this.used[b];
        pc.value = 0o10000 + b * 0o2000 + this.used[b];
      } else if (pc.value >= 0o4000 && pc.value <= 0o7777) {
        const b = pc.value >> 10;
        pc.sreg = pc.value = b * 0o2000 + this.used[b];
      }
      r.pcIn = pc;
      return;
    }
    const n = parseNumber(operand);
    if (n === null) {
      this.fail(`BANK operand "${operand}" is not a number`);
      r.pc = r.pcIn = INVALID;
    } else if (n < 0 || n > 0o43) {
      this.fail(`BANK ${operand} is out of range (00-43)`);
      r.pc = r.pcIn = INVALID;
    } else {
      const sup = n >= 0o40;
      const value = (n === 2 || n === 3 ? n * 0o2000 : 0o10000 + n * 0o2000) + this.used[n];
      r.pc = r.pcIn = { ...INVALID, invalid: false, address: true, fixed: true, banked: true,
        sreg: 0o2000 + this.used[n], fb: sup ? n - 0o10 : n, sup, value };
    }
  },

  BLOCK({ operand, state }) {
    const r = this.r;
    this.notAfterExtendOrIndex('BLOCK', state);
    const n = parseNumber(operand);
    if (n === 0 || n === 2 || n === 3) {
      const at = this.used[n] + n * 0o2000;
      r.pc = { ...INVALID, invalid: false, address: true, unbanked: true, erasable: n === 0, fixed: n !== 0, sreg: at, value: at };
    } else {
      this.fail(operand === '' ? 'BLOCK needs an operand (0, 2 or 3)' : `BLOCK operand "${operand}" must be 0, 2 or 3`);
      r.pc = INVALID;
    }
    r.pcIn = r.pc;
  },

  EQUALS(args) { equate.call(this, args); },
  '='(args) { equate.call(this, args); },

  ERASE({ op, operand, mod1, mod2, state }) {
    const r = this.r;
    this.advance(state, 1);
    this.notAfterExtendOrIndex('ERASE', state);
    if (operand === '') return;
    const n = parseNumber(operand);
    if (n === null) return this.fail(`ERASE operand "${operand}" is not a number`);
    if (n < 0) return this.warn('ERASE count is negative');
    if (mod1 === '-') return equate.call(this, { op, operand, mod1, mod2, state });
    if (mod1 !== '') this.warn(`Extra field "${mod1}" is ignored`);
    r.pc = incPc(state.pc, n + 1);
    if (r.pc.invalid) return;
    if (!r.pc.erasable) this.fail('ERASE with a count works only in erasable memory');
    else if (r.pc.overflow) this.warn('ERASE runs past the end of its erasable bank');
  },

  OCT({ operand, state }) {
    const r = this.r;
    this.advance(state, 1);
    if (!/^[+-]?[0-7]+$/.test(operand)) {
      this.fail(`"${operand}" is not an octal number`);
      return;
    }
    let v = parseInt(operand.replace(/^[+-]/, ''), 8);
    if (v > 0o77777) {
      v &= 0o77777;
      this.warn(`Octal constant ${operand} is out of range and is truncated`);
    }
    r.words = [operand[0] === '-' ? ~v & 0o77777 : v];
  },

  DEC(args) { decimal.call(this, args, false); },
  '2DEC'(args) { decimal.call(this, args, true); },

  '2FCADR'({ op, operand, mod1, state }) {
    const r = this.r;
    this.advance(state, 2);
    this.notAfterExtendOrIndex(op, state);
    r.words = [0, 0];
    const a = this.symbolPlusOffset(state.pc, operand, mod1);
    if (!this.checkTarget(a, operand)) return;
    if (!a.fixed) return this.fail(`"${operand}" is not in fixed memory`);
    r.words = a.sreg < 0o4000 ? [(a.fb << 10) | (a.sreg - 0o2000), a.sreg] : [a.sreg, a.sreg];
  },

  GENADR(args) { genadr.call(this, args); },
  ADRES(args) { genadr.call(this, args); },
  CADR(args) { cadr.call(this, args); },
  FCADR(args) { cadr.call(this, args); },

  'EBANK='({ operand, mod1, state }) {
    // Accepted and checked like yaYUL, but it does not change the encoding.
    const r = this.r;
    Object.assign(r, { pc: state.pc, extend: state.extend, indexValid: state.indexValid });
    if (mod1) this.warn('EBANK= takes one operand');
    const n = parseNumber(operand);
    let a;
    if (n !== null) {
      if (n < 0o10 || n > 0o3777) return this.fail(`EBANK= address ${operand} is out of range (0010-3777)`);
      a = fromPseudo(n);
    } else {
      a = this.symbolPlusOffset(state.pc, operand, '');
      if (!a) return this.fail(`Symbol "${operand}" is not defined`);
      if (a.invalid) return this.fail(`Address of "${operand}" is not resolved`);
    }
    if (!a.erasable) this.fail(`EBANK= operand "${operand}" is not in erasable memory`);
  },

  'SBANK='({ state }) {
    this.r.pc = state.pc;
    this.notAfterExtendOrIndex('SBANK=', state);
  },

  COUNT({ state }) { this.r.pc = state.pc; },
  'COUNT*'({ state }) { this.r.pc = state.pc; },
};

// EQUALS / "=": the label takes the operand's value instead of the location.
function equate({ op, operand, mod1, mod2, state }) {
  const r = this.r;
  r.pc = state.pc;
  r.equals = true;
  r.extend = 0;
  const label = this.line.label;
  if (!label) return;
  if (operand === '' && mod1 === '') return this.define(label, state.pc);
  const n = parseNumber(operand);
  if (n === null) {
    let mod = mod1;
    if (mod1 === '+' || mod1 === '-') {
      if (mod2 === '') return this.fail(`Offset after "${operand} ${mod1}" is missing`);
      mod = mod1 + mod2;
    }
    const a = this.symbolPlusOffset(state.pc, operand, mod);
    if (!a) return this.fail(`Symbol "${operand}" is not defined`);
    return this.define(label, a);
  }
  if (signed(operand)) return this.define(label, incPc(state.pc, n));
  let v = n;
  if (v < -16383 || v > 32767) {
    this.warn(`Value ${operand} is out of range and is truncated`);
    v = Math.max(-16383, Math.min(32767, v));
  }
  let value = { ...INVALID, invalid: false, constant: true, value: v };
  const seg = fromPseudo(v);
  if (!seg.invalid) value = { ...seg, constant: !(op === 'ERASE' || (v >= 0o2000 && op === 'EQUALS')) };
  this.define(label, value);
}

function decimal({ op, state }, double) {
  const r = this.r;
  this.advance(state, double ? 2 : 1);
  this.notAfterExtendOrIndex(op, state);
  const { words, error } = parseDecimalConstant(this.line.operand, double);
  if (error) return this.fail(error);
  r.words = words;
}

// GENADR / ADRES: the 12-bit S-register form of an address.
function genadr({ op, operand, mod1, state }) {
  const r = this.r;
  this.advance(state, 1);
  this.notAfterExtendOrIndex(op, state);
  const n = parseNumber(operand);
  let a = n !== null && mod1 === '' ? incPc(state.pc, n) : this.symbolPlusOffset(state.pc, operand, mod1);
  r.words = [0];
  if (!a) return this.fail(`Symbol "${operand}" is not defined`);
  if (a.invalid) return this.fail(`Address of "${operand}" is not resolved`);
  if (a.constant) a = fromPseudo(a.value);
  if (!a.address) return this.fail(`"${operand}" is not a memory address`);
  r.words = [a.sreg];
  const pc = state.pc;
  if (op !== 'ADRES') return;
  if (pc.erasable && a.erasable && pc.banked && a.banked && pc.eb !== a.eb) {
    this.fail(`"${operand}" must be in the current erasable bank`);
  } else if (pc.fixed && a.fixed && pc.banked && a.banked && (pc.fb !== a.fb || pc.sup !== a.sup)) {
    this.fail(`"${operand}" must be in the current fixed bank`);
  }
}

// CADR / FCADR: complete address of a switched-fixed location.
function cadr({ op, operand, mod1, mod2, state }) {
  const r = this.r;
  this.advance(state, 1);
  this.notAfterExtendOrIndex(op, state);
  const n = parseNumber(operand);
  const a = n !== null && mod1 === '' ? fromPseudo(n) : this.symbolPlusOffset(state.pc, operand, mod1 + mod2);
  r.words = [0];
  if (!this.checkTarget(a, operand)) return;
  if (!a.fixed || !a.banked) return this.fail(`"${operand}" is not in a switched fixed bank`);
  let v = a.value;
  if (a.sup && a.fb >= 0o30) v -= 0o10 * 0o2000;
  if (v < 0o10000 || v > 0o107777) return this.fail(`Address of "${operand}" is out of range`);
  r.words = [v - 0o10000];
}

// ---------------------------------------------------------------------------

function publicSymbol(a) {
  if (a.invalid) return null;
  if (a.constant || !a.address) return { bank: null, addr: a.value };
  if (a.fixed) {
    const bank = fixedBankOf(a);
    return { bank, addr: cpuAddress(bank, a.sreg & 0o1777) };
  }
  return { bank: a.banked ? a.eb : a.sreg >> 8, addr: a.sreg };
}

// assemble(mainName, readFile) -> { ok, rope, symbols, listing, errors, warnings }
//   rope:    Uint16Array(36*1024) indexed bank*1024+offset, or null on errors
//   symbols: Map name -> { bank, addr }; addr is the CPU address (fixed banks
//            02/03 as 04000-07777, other fixed banks 02000-03777, erasable
//            0000-1777 with bank = EB); EQUALS numbers have bank null
//   listing: one { file, lineNo, bank, addr, word } per word in the rope;
//            words added by the assembler have file null and `auto` set
export function assemble(mainName, readFile) {
  const lines = loadSource(mainName, readFile);
  const symbols = new Map();
  let pass;
  for (let n = 0; n < MAX_PASSES; n++) {
    pass = new Pass(lines, symbols).run();
    if (!pass.changed) break;
  }
  const errors = [...pass.errors];
  if (pass.changed) errors.push({ file: mainName, lineNo: 0, message: 'Symbol values did not settle (circular definitions?)' });
  addBuggerWords(pass.rope, pass.written, pass.used, pass.listing, errors, mainName);

  const pub = new Map();
  for (const [name, s] of symbols) {
    const v = publicSymbol(s.addr);
    if (v) pub.set(name, v);
  }
  const ok = errors.length === 0;
  return { ok, rope: ok ? pass.rope : null, symbols: pub, listing: pass.listing, errors, warnings: pass.warnings };
}
