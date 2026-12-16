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
import { OPCODES } from './opcodes.js';
import { INVALID, register, fromPseudo, incPc, fixedBankOf, usageOf, sameAddress } from './address.js';
import { addBuggerWords, cpuAddress, ROPE_BANKS } from './rope.js';
import { DIRECTIVES, REACH, addOffset, o, parseNumber, signed } from './directives.js';

export { parseNumber };

const MAX_PASSES = 20;

// Implied-address forms are spelled as another instruction with a fixed
// operand. "$n" names register n; A, L, Q and Z must be defined by the program,
// exactly as in yaYUL.
const ALIASES = {
  XXALQ: ['TC', 'A'], XLQ: ['TC', 'L'], RETURN: ['TC', 'Q'], RELINT: ['TC', '$3'], INHINT: ['TC', '$4'],
  EXTEND: ['TC', '$6'], COM: ['CS', 'A'], DOUBLE: ['AD', 'A'], DDOUBL: ['DAS', 'A'], ZL: ['LXCH', '$7'],
  ZQ: ['QXCH', '$7'], OVSK: ['TS', 'A'], TCAA: ['TS', 'Z'], DTCF: ['DXCH', '$4'], DTCB: ['DXCH', 'Z'],
  RESUME: ['INDEX', '$17'], SQUARE: ['MP', 'A'], DCOM: ['DCS', 'A'],
};
// Usual addresses of the register names the implied forms refer to, for the
// hint when the program has not defined them.
const REGISTER_NUMBERS = { A: 0, L: 1, Q: 2, EB: 3, FB: 4, Z: 5, BB: 6 };
const NO_LOCATION = 'No location set: start the program with SETLOC 4000';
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
      if (line.label && !line.op && this.isMnemonic(line.label)) this.warn(this.column1Hint(line.label));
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

  // An opcode, alias or directive name (exact, upper case), as typed.
  isMnemonic(name) {
    return name === 'NOOP' || !!ALIASES[name] || !!instruction(name) || !!DIRECTIVES[name];
  }

  column1Hint(name) {
    return `"${name}" in column 1 is read as a label; indent it to make it an instruction`;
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
        ? `${NO_LOCATION} (this word is not stored in the rope)`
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

  // Message for an operand whose address could not be worked out.
  unresolved(operand, state) {
    if (operand !== '' && parseNumber(operand) !== null && !signed(operand)) {
      return `Operand ${operand} is out of range (0-117777)`;
    }
    if (state.pc.invalid) return NO_LOCATION;
    if (operand !== '' && parseNumber(operand) === null) {
      return `"${operand}" has no address because no location is set where it is defined: start the program with SETLOC 4000`;
    }
    return `Address of "${operand}" is not resolved`;
  }

  // Message for a symbol that is not defined; implied forms explain themselves.
  undefinedSymbol(operand, alias, op) {
    if (alias && operand in REGISTER_NUMBERS) {
      return `${alias} means "${op} ${operand}", but ${operand} is not defined: add "${operand} EQUALS ${REGISTER_NUMBERS[operand]}"`;
    }
    return `Symbol "${operand}" is not defined`;
  }

  // Common checks for address-constant operands; true when usable.
  checkTarget(a, operand, state) {
    if (!a) this.fail(`Symbol "${operand}" is not defined`);
    else if (a.invalid) this.fail(this.unresolved(operand, state));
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
    const upper = op.toUpperCase();
    const known = upper !== op && (upper === 'NOOP' || ALIASES[upper] || instruction(upper) || DIRECTIVES[upper]);
    const lab = this.line.label;
    const hint = lab && this.isMnemonic(lab) ? `. ${this.column1Hint(lab)}` : '';
    this.fail(`Unknown opcode "${op}"${known ? ` (mnemonics are upper case: ${upper})` : ''}${hint}`);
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

    if (operand === '') this.warn(`${name} has no operand; it refers to its own location`);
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
      if (!k) this.fail(this.undefinedSymbol(operand, alias, op));
    }

    if (k) {
      if (k.invalid) this.fail(this.unresolved(operand, state));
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


// TC 6 (or EXTEND) makes the next instruction an extracode.
function opcodeIsTC6(ins, k) {
  return ins.code === 0 && !ins.extended && k && !k.invalid && (k.constant || (k.erasable && k.unbanked)) && k.sreg === 6;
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
  addBuggerWords(pass.rope, pass.written, pass.used, pass.listing, errors);

  const pub = new Map();
  for (const [name, s] of symbols) {
    const v = publicSymbol(s.addr);
    if (v) pub.set(name, v);
  }
  const ok = errors.length === 0;
  return { ok, rope: ok ? pass.rope : null, symbols: pub, listing: pass.listing, errors, warnings: pass.warnings };
}
