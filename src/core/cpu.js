import { installExtracodes } from './cpu-extracodes.js';
import { MASK15, MASK16, signExtend, overflowCorrect, add16, overflowOf } from './word.js';

// AGC Block II CPU: basic instructions, implied instructions and MCT timing.
// Behavior follows docs/reference/agc-hardware.md (sections 1-5).

// Mapped register addresses.
const A = 0, L = 1, Q = 2, EB = 3, FB = 4, Z = 5, BB = 6;
const EB_MASK = 0o3400, FB_MASK = 0o76000, BB_MASK = 0o76007;
const ZRUPT = 0o15, BRUPT = 0o17;
const TIME1 = 0o25, TIME2 = 0o24, TIME3 = 0o26, TIME4 = 0o27, TIME5 = 0o30;

// Interrupt request numbers; the vector is 04000 + 4n and a lower n wins (doc 5.1).
export const RUPT = { T6: 1, T5: 2, T3: 3, T4: 4, KEY1: 5, KEY2: 6, UP: 7, DOWN: 8, RADAR: 9, HAND: 10 };

// MCTs per decode slot, indexed by word >> 10 (doc 3.2, 3.3). The handlers return the same numbers.
const BASIC_COST = [1, 1, 1, 1, 2, 1, 1, 1, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2];
const EXTRA_COST = [2, 2, 2, 2, 6, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 1, 1, 1, 3, 3, 3, 3];

const PLUS_ONE16 = 1;
const MINUS_ONE16 = 0o177776;

// 16-bit value of the +1/-1/+0 overflow indicator of a 16-bit value.
const overflowIndicator = (v16) => {
  const o = overflowOf(v16);
  return o === 1 ? PLUS_ONE16 : o === -1 ? MINUS_ONE16 : 0;
};

export class Cpu {
  constructor(memory, channels) {
    this.mem = memory;
    this.channels = channels;
    this.reset();
  }

  // Power-on start (GOJAM's Q = old Z, doc 8.2, is not modeled): Z = 04000, interrupts allowed, extracode/index state cleared.
  // Erasable memory is not touched.
  reset() {
    this.mem.erasable[Z] = 0o4000;
    this.extend = false;
    this.indexValue = 0;
    this.inIsr = false;
    this.inhibit = false;
    this.pendingRupts = new Set();
    this.substitute = false;   // next instruction comes from BRUPT (after RESUME)
    this.nextZ = 0o4000;
    this.keepZ = false;        // RESUME leaves NextZ untruncated
    this.deferred = [];        // bank-register writes, applied at instruction end
    this.entered = false;
    this.latched = null;       // instruction decoded by begin(), run by finish()
    this.handTraps = 0;        // HANDRUPT traps armed through channel 013 bits 12-14 (doc 7.1): 1 = 31A, 2 = 31B, 4 = 32
  }

  get z() { return this.mem.erasable[Z]; }

  requestInterrupt(n) { this.pendingRupts.add(n); }

  // Channels 1 and 2 are L and Q (16-bit); the rest live in Channels.
  readChannel(ch) {
    if (ch === 1) return this.mem.erasable[L];
    if (ch === 2) return this.mem.erasable[Q];
    return this.channels.read(ch);
  }

  // A CPU write. Some channels transform the value on the way in (doc 7.1).
  writeChannel(ch, v) {
    if (ch === 1) this.mem.erasable[L] = v & MASK16;
    else if (ch === 2) this.mem.erasable[Q] = v & MASK16;
    else if (ch === 0o7) this.channels.write(ch, v & 0o160);
    else if (ch === 0o13) {
      // Bits 12-14 arm the HANDRUPT traps and cannot be read back.
      this.handTraps |= (v >> 11) & 7;
      this.channels.write(ch, v & 0o43777);
    }
    else if (ch === 0o33) this.channels.write(ch, this.channels.read(ch) | 0o76000);
    else if (ch === 0o77) this.channels.write(ch, 0);
    else this.channels.write(ch, v);
  }

  // ---- operand access -------------------------------------------------

  // Load: A, L, Q give their raw 16 bits; everything else is sign-extended.
  rd(addr) {
    const v = this.mem.read(addr);
    return addr < 3 ? v : signExtend(v);
  }

  // Store: A, L, Q take 16 bits; memory takes the overflow-corrected value.
  // Z is a jump target; EB/FB/BB writes wait for the end of the instruction.
  wr(addr, v16) {
    if (addr < 3) this.mem.write(addr, v16);
    else this.put(addr, overflowCorrect(v16));
  }

  // DAS stores its low word overflow-corrected even into the 16-bit registers (sign-extended back).
  wrCorrected(addr, v16) {
    const c = overflowCorrect(v16);
    if (addr < 3) this.mem.write(addr, signExtend(c));
    else this.put(addr, c);
  }

  // Store a 15-bit value.
  put(addr, v15) {
    addr &= 0o7777;
    if (addr >= 0o1400 && addr < 0o2000) {
      // EB, FB, Z and BB reached through the 01400 window (EB = 0) are still those registers:
      // Z jumps and the bank registers wait for the end of the instruction.
      const phys = ((this.mem.erasable[EB] >> 8) & 7) * 256 + (addr & 0o377);
      if (phys >= EB && phys <= BB) addr = phys;
    }
    if (addr === Z) this.nextZ = v15 & MASK15;
    else if (addr === EB || addr === FB || addr === BB) this.deferred.push(addr, v15);
    else this.mem.write(addr, v15);
  }

  // CA, CS, AD, SU and CCS store the word they read back to its address. That is what
  // makes reading an editing register edit it again, and it also reaches A, L or Q when
  // they are addressed through an erasable bank alias (CCS 01400 with EB = 0).
  writeBack(addr, v15) {
    if (addr < 3) return;
    const e = this.mem.erasable;
    if (addr >= 0o1400 && addr < 0o2000) {
      const phys = ((e[EB] >> 8) & 7) * 256 + (addr & 0o377);
      if (phys < 3) {                      // an aliased 16-bit register is written sign-extended
        e[phys] = signExtend(v15 & MASK15);
        return;
      }
    }
    this.put(addr, v15);
  }

  // ---- instruction cycle ----------------------------------------------

  // Doc 1.2: if BB changed, EB and FB follow it; otherwise a change of EB or FB updates BB.
  // This also catches bank registers written through an erasable alias (INCR 01404 with EB = 0).
  syncBanks(eb0, fb0, bb0) {
    const e = this.mem.erasable;
    if (e[BB] !== bb0) {
      e[FB] = e[BB] & FB_MASK;
      e[EB] = (e[BB] & 7) << 8;
    } else if (e[EB] !== eb0 || e[FB] !== fb0) {
      e[BB] = (e[FB] & FB_MASK) | ((e[EB] & EB_MASK) >> 8);
    }
    e[EB] &= EB_MASK;
    e[FB] &= FB_MASK;
    e[BB] &= BB_MASK;
  }

  // ---- interrupts (doc 5) ----------------------------------------------

  // Takes the highest-priority pending request (lowest number) off the list; 0 if there is none.
  // Interrupt entry and EDRUPT share this.
  takePending() {
    let n = 0;
    for (const r of this.pendingRupts) if (n === 0 || r < n) n = r;
    if (n) this.pendingRupts.delete(n);
    return n;
  }

  // The word the next fetch would execute, index applied, without side effects.
  // After RESUME it is BRUPT, which already holds an indexed word.
  peekWord() {
    const mem = this.mem;
    if (this.substitute) return mem.erasable[BRUPT];
    const at = mem.erasable[Z] & 0o7777;
    // Fetching from A, L or Q runs their low 15 bits (SignExtend ignores bit 16).
    return overflowCorrect(add16(signExtend(this.indexValue), signExtend(mem.read(at)))) & MASK15;
  }

  // Doc 5.2: not in an ISR, not inhibited, no EXTEND pending (a pending INDEX does not block),
  // no overflow in A, the word about to run is not RELINT, INHINT or EXTEND, and a request is pending.
  canInterrupt(word) {
    return this.pendingRupts.size > 0 && !this.inIsr && !this.inhibit && !this.extend
      && overflowOf(this.mem.erasable[A]) === 0 && word !== 3 && word !== 4 && word !== 6;
  }

  // Interrupt entry (doc 5.3): ZRUPT = address of the interrupted instruction + 1, BRUPT = its (indexed) word,
  // Z = vector. A, L, Q and BB are not saved by the hardware.
  enterInterrupt(word) {
    const e = this.mem.erasable;
    const n = this.takePending();
    e[ZRUPT] = ((this.substitute ? e[Z] : e[Z] & 0o7777) + 1) & MASK15;
    e[BRUPT] = word;
    e[Z] = 0o4000 + 4 * n;
    this.extend = false;
    this.indexValue = 0;
    this.substitute = false;
    this.inIsr = true;
    this.entered = true;
  }

  // First half of an instruction cycle: the interrupt check and decode, run at the start of the
  // first MCT. Returns the MCTs the cycle will take (2 for an interrupt entry, which is performed here);
  // an instruction takes effect in finish(), after the last of its MCTs.
  begin() {
    this.entered = false;
    const word = this.peekWord();
    if (this.canInterrupt(word)) {
      this.enterInterrupt(word);
      this.latched = null;
      return 2;
    }
    const mcts = (this.extend ? EXTRA_COST : BASIC_COST)[word >> 10];
    this.latched = { word, ext: this.extend, mcts };
    return mcts;
  }

  // Second half: fetch and execute the instruction decoded by begin().
  finish() {
    const latched = this.latched;
    if (!latched) return;
    this.latched = null;
    const mem = this.mem;
    const { word, ext, mcts } = latched;
    this.extend = false;
    if (this.substitute) {
      this.substitute = false;
      mem.erasable[Z] = (mem.erasable[Z] + 1) & MASK15;
    } else {
      mem.erasable[Z] = (mem.erasable[Z] & 0o7777) + 1;
    }
    this.indexValue = 0;
    const eb0 = mem.erasable[EB], fb0 = mem.erasable[FB], bb0 = mem.erasable[BB];
    this.nextZ = mem.erasable[Z];
    this.keepZ = false;
    this.deferred.length = 0;

    const table = ext ? EXTRACODES : BASIC;
    const handler = table[word >> 10];
    if (!handler) throw new Error(`unimplemented ${ext ? 'extracode' : 'instruction'} ${word.toString(8)}`);
    // The handlers return their own MCT count; it must agree with the table the timing was planned from.
    if (handler(this, word, ext) !== mcts) throw new Error(`MCT table mismatch for ${ext ? 'extracode' : 'instruction'} ${word.toString(8)}`);

    // End of instruction: Z, bank registers (BB wins), L normalization.
    mem.erasable[Z] = this.keepZ ? this.nextZ : this.nextZ & 0o7777;
    for (let i = 0; i < this.deferred.length; i += 2) mem.write(this.deferred[i], this.deferred[i + 1]);
    this.syncBanks(eb0, fb0, bb0);
    mem.erasable[L] = signExtend(overflowCorrect(mem.erasable[L]));
  }

  // Runs one instruction (or takes one interrupt entry); returns the MCTs used.
  step() {
    const mcts = this.begin();
    this.finish();
    return mcts;
  }

  // INCR on a counter register that overflows: TIME1 carries into TIME2, the others request
  // their interrupt (T3RUPT, T4RUPT, T5RUPT). Timers proper belong to timers.js.
  counterOverflow(addr) {
    switch (addr) {
      case TIME1: {
        const t2 = this.mem.read(TIME2);
        this.mem.write(TIME2, t2 === 0o37777 ? 0 : add16(signExtend(t2), 1) & MASK15);
        break;
      }
      case TIME3: this.requestInterrupt(3); break;
      case TIME4: this.requestInterrupt(4); break;
      case TIME5: this.requestInterrupt(2); break;
      default:
    }
  }
}

// ---- dispatch tables, indexed by word >> 10 (opcode and quarter code) ------

const BASIC = new Array(32).fill(null);
const EXTRACODES = new Array(32).fill(null);   // see cpu-extracodes.js (plus INDEX below)
const defineBasic = (opcode, qc, fn) => { BASIC[(opcode << 2) | qc] = fn; };
const defineExtra = (opcode, qc, fn) => { EXTRACODES[(opcode << 2) | qc] = fn; };
// Opcodes whose address field is K12 use all four quarter codes.
const defineBasicK12 = (opcode, fn) => { for (let qc = 0; qc < 4; qc++) defineBasic(opcode, qc, fn); };

installExtracodes(defineExtra);

const k10 = (w) => w & 0o1777;
const k12 = (w) => w & 0o7777;

// ---- TC family -------------------------------------------------------------

defineBasicK12(0, (cpu, w) => {
  const k = k12(w);
  switch (k) {
    case 2: cpu.nextZ = 2; break;            // RETURN: Q is not written
    case 3: cpu.inhibit = false; break;      // RELINT
    case 4: cpu.inhibit = true; break;       // INHINT
    case 6: cpu.extend = true; break;        // EXTEND
    default:
      cpu.mem.erasable[Q] = cpu.mem.erasable[Z];
      cpu.nextZ = k;
  }
  return 1;
});

const tcf = (cpu, w) => { cpu.nextZ = k12(w); return 1; };
for (let qc = 1; qc < 4; qc++) defineBasic(1, qc, tcf);

// CCS: A = |K| - 1 (or +0); skip 0..3 by sign/zero of the original value.
defineBasic(1, 0, (cpu, w) => {
  const k = k10(w);
  const mem = cpu.mem;
  let skip;
  if (k < 3) {
    const v = mem.read(k);
    const ov = overflowOf(v);
    const c = overflowCorrect(v);
    const neg = (v & 0o100000) !== 0;
    const m = neg ? ~v & MASK16 : v;
    mem.erasable[A] = m > 1 ? m - 1 : 0;
    if (ov === 1) skip = 0;
    else if (ov === -1) skip = 2;
    else skip = c === 0 ? 1 : c === MASK15 ? 3 : (c & 0o40000) ? 2 : 0;
  } else {
    const v = mem.read(k);
    const m = (v & 0o40000) ? ~v & 0o37777 : v;
    mem.erasable[A] = m > 1 ? m - 1 : 0;
    skip = v === 0 ? 1 : v === MASK15 ? 3 : (v & 0o40000) ? 2 : 0;
    cpu.writeBack(k, v);
  }
  cpu.nextZ = (cpu.nextZ + skip) & MASK15;
  return 2;
});

// ---- double-precision add and exchanges ----------------------------------------

// DAS: the address field is K+1, the low word; K is the high word.
defineBasic(2, 0, (cpu, w) => {
  const lo = k10(w);
  const hi = (lo - 1) & 0o1777;
  const mem = cpu.mem;
  const lsw = add16(mem.erasable[L], cpu.rd(lo));
  const carry = overflowIndicator(lsw);
  if (lo === 1) {
    // DDOUBL: L is only overflow-corrected, A keeps its overflow.
    const a = add16(add16(mem.erasable[A], mem.erasable[A]), carry);
    mem.erasable[A] = a;
    mem.erasable[L] = signExtend(overflowCorrect(lsw));
    return 3;
  }
  const msw = add16(add16(mem.erasable[A], cpu.rd(hi)), carry);
  // A and L are set first, so a word that lands in A or L (DAS 0, DAS 2) survives, as in yaAGC.
  mem.erasable[A] = overflowIndicator(msw);
  mem.erasable[L] = 0;
  cpu.wrCorrected(lo, lsw);
  cpu.wr(hi, msw);                        // a register as the high word keeps its raw 16 bits
  return 3;
});

defineBasic(2, 1, (cpu, w) => {          // LXCH
  const k = k10(w);
  const old = cpu.mem.erasable[L];
  const tmp = cpu.rd(k);
  cpu.mem.erasable[L] = tmp;
  cpu.wr(k, old);                        // memory last, so an aliased A/L/Q ends up with the stored value
  return 2;
});

// INCR: overflow of a counter register raises the TIME interrupts.
defineBasic(2, 2, (cpu, w) => {
  const k = k10(w);
  const sum = add16(cpu.rd(k), 1);
  cpu.wr(k, sum);
  if (k >= 3 && overflowOf(sum) !== 0) cpu.counterOverflow(k);
  return 2;
});

defineBasic(2, 3, (cpu, w) => {          // ADS
  const k = k10(w);
  const sum = add16(cpu.mem.erasable[A], cpu.rd(k));
  cpu.mem.erasable[A] = sum;
  cpu.wr(k, sum);
  return 2;
});

// DXCH: L <-> [K+1], then A <-> [K]. The field is K+1.
defineBasic(5, 1, (cpu, w) => {
  const lo = k10(w);
  const hi = (lo - 1) & 0o1777;
  const mem = cpu.mem;
  // Memory first, registers last (differs from XCH only when K aliases A, L or Q).
  const newL = cpu.rd(lo);
  cpu.wr(lo, mem.erasable[L]);
  mem.erasable[L] = signExtend(overflowCorrect(newL));   // L is renormalized between the halves
  const newA = cpu.rd(hi);
  cpu.wr(hi, mem.erasable[A]);
  mem.erasable[A] = newA;
  return 3;
});

// ---- loads, stores, arithmetic ---------------------------------------------------

defineBasicK12(3, (cpu, w) => {          // CA
  const k = k12(w);
  const v = cpu.mem.read(k);
  cpu.writeBack(k, v);                   // before A is set: CA 01400 aliases A
  cpu.mem.erasable[A] = k < 3 ? v : signExtend(v);
  return 2;
});

defineBasicK12(4, (cpu, w) => {          // CS
  const k = k12(w);
  const v = cpu.mem.read(k);
  cpu.writeBack(k, v);
  cpu.mem.erasable[A] = ~(k < 3 ? v : signExtend(v)) & MASK16;
  return 2;
});

defineBasicK12(6, (cpu, w) => {          // AD
  const k = k12(w);
  const v = cpu.mem.read(k);
  cpu.writeBack(k, v);
  cpu.mem.erasable[A] = add16(cpu.mem.erasable[A], k < 3 ? v : signExtend(v));
  return 2;
});

defineBasicK12(7, (cpu, w) => {          // MASK
  const k = k12(w);
  const a = cpu.mem.erasable[A];
  cpu.mem.erasable[A] = k < 3 ? a & cpu.mem.read(k) : signExtend(overflowCorrect(a) & cpu.mem.read(k));
  return 2;
});

// TS: store A; on overflow A = +-1 and skip the next instruction.
// TS A = OVSK (A unchanged), TS Z = TCAA (jump to A).
defineBasic(5, 2, (cpu, w) => {
  const k = k10(w);
  const mem = cpu.mem;
  const a = mem.erasable[A];
  const ov = overflowOf(a);
  if (k === A) {
    if (ov !== 0) cpu.nextZ = (cpu.nextZ + 1) & MASK15;
    return 2;
  }
  if (k === Z) cpu.nextZ = a & MASK15;
  else cpu.wr(k, a);
  if (ov !== 0) {
    mem.erasable[A] = overflowIndicator(a);
    if (k !== Z) cpu.nextZ = (cpu.nextZ + 1) & MASK15;
  }
  return 2;
});

defineBasic(5, 3, (cpu, w) => {          // XCH
  const k = k10(w);
  if (k === A) return 2;
  const tmp = cpu.rd(k), old = cpu.mem.erasable[A];
  cpu.mem.erasable[A] = tmp;
  cpu.wr(k, old);
  return 2;
});

// ---- INDEX and RESUME ----------------------------------------------------------------

function resume(cpu) {
  cpu.nextZ = (cpu.mem.erasable[ZRUPT] - 1) & MASK15;
  cpu.keepZ = true;
  cpu.inIsr = false;
  cpu.substitute = true;
  return 2;
}

defineBasic(5, 0, (cpu, w) => {
  const k = k10(w);
  if (k === 0o17) return resume(cpu);
  const v = cpu.mem.read(k);
  cpu.indexValue = k < 3 ? overflowCorrect(v) : v;
  return 2;
});

// Extracode INDEX: 12-bit address, and the next instruction is an extracode too.
// yaAGC quirk (doc 9.1): field 036, not 017, is RESUME here.
for (let qc = 0; qc < 4; qc++) defineExtra(5, qc, (cpu, w) => {
  const k = k12(w);
  if (k === 0o36) return resume(cpu);
  const v = cpu.mem.read(k);
  cpu.indexValue = k < 3 ? overflowCorrect(v) : v;
  cpu.extend = true;
  return 2;
});
