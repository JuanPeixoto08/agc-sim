// Assembler directives (SETLOC, BANK, EQUALS, DEC, ...) and INDEX, which has
// its own operand rules. Each handler runs with `this` bound to the assembler
// Pass (assemble.js) and fills this.r: pc, words, extend, indexValid, equals.
// The rules follow yaYUL; see assemble.js.

import { parseDecimalConstant } from './expr.js';
import { INVALID, fromPseudo, incPc } from './address.js';

export const o = (n, w = 4) => (n < 0 ? '-' : '') + Math.abs(n).toString(8).padStart(w, '0');

// yaYUL number syntax: octal unless it has an 8/9 or a trailing D. A leading
// sign is allowed. Returns null when the token is not a number.
export function parseNumber(s) {
  if (/^[+-]?[0-7]+$/.test(s)) return parseInt(s, 8);
  if (/^[+-]?\d+D$/.test(s) || /^[+-]?\d*[89]\d*$/.test(s)) return parseInt(s, 10);
  return null;
}
export const signed = (s) => s[0] === '+' || s[0] === '-';

export const REACH = {
  qc: 'it takes an erasable address (0000-1777)',
  pc: 'it takes a channel number (000-777)',
  nz: 'it takes a fixed-memory address (2000-7777)',
};

// A numeric offset after a numeric operand ("TC 6 +1") is added to the whole
// word, with yaYUL's correction when the sum crosses into the sign bit.
export function addOffset(word, offset) {
  const sum = (word + offset) & 0o77777;
  return (sum & 0o40000) && !(word & 0o40000) ? sum - 1 : sum;
}

export const DIRECTIVES = {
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
    if (operand === '') {
      this.fail('INDEX operand is missing');
    } else if (!k) {
      this.fail(`Symbol "${operand}" is not defined`);
    } else {
      let sreg = k.sreg;
      if (!k.address && !k.constant) {
        this.fail(k.invalid ? this.unresolved(operand, state) : `Index "${operand}" is not an address`);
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
    if (!this.checkTarget(a, operand, state)) return;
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
    if (operand === '') return this.fail('EBANK= operand is missing');
    if (mod1) this.warn('EBANK= takes one operand');
    const n = parseNumber(operand);
    let a;
    if (n !== null) {
      if (n < 0o10 || n > 0o3777) return this.fail(`EBANK= address ${operand} is out of range (0010-3777)`);
      a = fromPseudo(n);
    } else {
      a = this.symbolPlusOffset(state.pc, operand, '');
      if (!a) return this.fail(`Symbol "${operand}" is not defined`);
      if (a.invalid) return this.fail(this.unresolved(operand, state));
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
  if (a.invalid) return this.fail(this.unresolved(operand, state));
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
  if (!this.checkTarget(a, operand, state)) return;
  if (!a.fixed || !a.banked) return this.fail(`"${operand}" is not in a switched fixed bank`);
  let v = a.value;
  if (a.sup && a.fb >= 0o30) v -= 0o10 * 0o2000;
  if (v < 0o10000 || v > 0o107777) return this.fail(`Address of "${operand}" is out of range`);
  r.words = [v - 0o10000];
}
