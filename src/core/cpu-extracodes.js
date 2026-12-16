import { MASK15, MASK16, signExtend, overflowCorrect, add16, overflowOf } from './word.js';

// AGC Block II extracodes (the instructions that follow EXTEND), plus channel I/O.
// Behavior follows docs/reference/agc-hardware.md sections 3.3, 3.5 and 1.5.
// The extracode INDEX lives in cpu.js beside the basic INDEX and RESUME.

// A, L and Q are 16-bit registers; cpu.rd() gives their raw 16 bits and other words sign-extended.
const A = 0, L = 1, Q = 2, Z = 5;
const ZRUPT = 0o15, BRUPT = 0o17;
const MINUS_ONE16 = 0o177776;

const k9 = (w) => w & 0o777;
const k10 = (w) => w & 0o1777;
const k12 = (w) => w & 0o7777;

// ---- channel I/O (READ, WRITE, RAND, WAND, ROR, WOR, RXOR) ---------------------------------------

// Channels 1 and 2 are L and Q: their operations run on the full 16 bits (doc 1.5).
const is16 = (ch) => ch === L || ch === Q;

// Value of channel `ch` as an operand.
const chan = (cpu, ch) => {
  const v = cpu.readChannel(ch);
  return is16(ch) ? v : signExtend(v);
};

// The accumulator as it goes to a channel: 16 bits for L and Q, overflow-corrected otherwise.
const toChan = (a, ch) => (is16(ch) ? a : overflowCorrect(a));

// What lands in A: 16 bits for L and Q, sign-extended 15 bits otherwise.
const result = (v, ch) => (is16(ch) ? v : signExtend(v));

const ioOps = [
  // READ
  (cpu, ch) => { cpu.mem.erasable[A] = chan(cpu, ch); },
  // WRITE
  (cpu, ch) => { cpu.writeChannel(ch, toChan(cpu.mem.erasable[A], ch)); },
  // RAND
  (cpu, ch) => { cpu.mem.erasable[A] = result(toChan(cpu.mem.erasable[A], ch) & chan(cpu, ch), ch); },
  // WAND
  (cpu, ch) => {
    const v = toChan(cpu.mem.erasable[A], ch) & chan(cpu, ch);
    cpu.writeChannel(ch, v);
    cpu.mem.erasable[A] = result(v, ch);
  },
  // ROR
  (cpu, ch) => { cpu.mem.erasable[A] = result(toChan(cpu.mem.erasable[A], ch) | chan(cpu, ch), ch); },
  // WOR (the doc says A = v with no sign extension; the oracle sign-extends 15-bit channels)
  (cpu, ch) => {
    const v = toChan(cpu.mem.erasable[A], ch) | chan(cpu, ch);
    cpu.writeChannel(ch, v);
    cpu.mem.erasable[A] = result(v, ch);
  },
  // RXOR
  (cpu, ch) => { cpu.mem.erasable[A] = result(toChan(cpu.mem.erasable[A], ch) ^ chan(cpu, ch), ch); },
];

// ---- double precision --------------------------------------------------------------------

// Sign-magnitude view of a 15-bit word.
const isNeg15 = (w) => (w & 0o40000) !== 0;
const mag15 = (w) => (isNeg15(w) ? ~w & 0o37777 : w & 0o37777);

// MP: A,L = A x [K]; high word in A, low word in L, both carrying the product's sign.
function mp(cpu, w) {
  const e = cpu.mem.erasable;
  const k = k12(w);
  const kv = k < 3 ? overflowCorrect(cpu.mem.read(k)) : cpu.mem.read(k);
  const a = overflowCorrect(e[A]);
  let hi = 0, lo = 0;
  const neg = isNeg15(a) !== isNeg15(kv);
  if (mag15(kv) === 0 && (kv === 0 || kv === MASK15)) {
    // [K] is +-0: the product is +0,+0 whatever the signs (doc 9.3).
  } else if (mag15(a) === 0) {
    if (neg) { hi = MASK15; lo = MASK15; }
  } else {
    const prod = mag15(a) * mag15(kv);
    hi = Math.floor(prod / 0o40000);
    lo = prod % 0o40000;
    if (neg) { hi = ~hi & MASK15; lo = ~lo & MASK15; }
  }
  e[A] = signExtend(hi);
  e[L] = signExtend(lo);
  return 3;
}

// DV: (A,L) / [K] -> A = quotient, L = remainder.
// The dividend is a sign-magnitude pair; when the signs of A and L disagree, L is folded into A
// (a borrow). A is +-0: the sign comes from L.
function dividendOf(aOc, lOc) {
  const aMag = mag15(aOc), lMag = mag15(lOc);
  if (aMag === 0) return { neg: isNeg15(lOc), a: 0, l: lMag, lSim: lMag };
  const neg = isNeg15(aOc);
  const mixed = neg ? !isNeg15(lOc) && lOc !== 0 : isNeg15(lOc);
  if (!mixed) return { neg, a: aMag, l: lMag, lSim: lMag };
  // The borrowed low word is 2^14 - |L|. The comparisons see it modulo 2^14, but the shift-and-subtract
  // steps of an overflowing DV (lSim) see all of it.
  const borrowed = 0o40000 - lMag;
  return { neg, a: aMag - 1, l: borrowed & 0o37777, lSim: borrowed };
}

function dv(cpu, w) {
  const e = cpu.mem.erasable;
  const k = k10(w);
  const aOc = overflowCorrect(e[A]);
  const lOc = overflowCorrect(e[L]);
  const dd = dividendOf(aOc, lOc);
  // DV A divides by -|A|.
  let d16;
  if (k === A) d16 = signExtend(~mag15(aOc) & MASK15);
  else if (k === L) d16 = signExtend(overflowCorrect(add16(dd.neg ? ~e[L] & MASK16 : e[L], 0o40000)));
  else if (k === Z) d16 = (e[Z] & MASK15) | (dd.neg ? 0o100000 : 0);
  else d16 = cpu.rd(k);
  const dOc = overflowCorrect(d16);
  const dNeg = isNeg15(dOc);
  const dMag = mag15(dOc);
  const same = dd.neg === dNeg;
  const quotient = (q) => signExtend(q === 0 ? 0 : same ? q : ~q & MASK15);
  const remainder = (r) => signExtend(dd.neg ? ~r & MASK15 : r);

  if (dd.a > dMag || (dd.a === dMag && dd.l !== 0) || overflowOf(d16) !== 0) {
    // The quotient cannot fit: the hardware's 14 shift-and-subtract steps run anyway, on a 15-bit register.
    // An overflowed divisor takes part with all 16 bits of its magnitude, and a zero quotient keeps its sign.
    const divisor = overflowOf(d16) === 0 ? dMag : (d16 & 0o100000 ? ~d16 : d16) & MASK16;
    let a = dd.a, l = dd.lSim, q = 0;
    for (let i = 0; i < 14; i++) {
      a = ((a << 1) | (l >> 13)) & MASK15;
      l = (l << 1) & 0o37777;
      q <<= 1;
      if (a >= divisor) { a -= divisor; q |= 1; }
    }
    e[A] = signExtend(same ? q : ~q & MASK15);
    e[L] = remainder(a & 0o37777);
  } else if (dd.a === 0 && dd.l === 0) {
    // A zero dividend leaves L alone; the sign of the quotient comes from L.
    const sameL = isNeg15(lOc) === dNeg;
    e[A] = signExtend(dMag === 0 ? (sameL ? 0o37777 : 0o40000) : (sameL ? 0 : MASK15));
  } else if (dd.a === dMag) {
    e[L] = signExtend(aOc);
    e[A] = signExtend(same ? 0o37777 : 0o40000);
  } else {
    const n = dd.a * 0o40000 + dd.l;
    e[A] = quotient(Math.floor(n / dMag));
    e[L] = remainder(n % dMag);
  }
  return 6;
}

// ---- subtraction, branches, exchanges ---------------------------------------------------------

// Editing registers (020-023) are written back by the double-word loads and MSU.
const isEditing = (k) => k >= 0o20 && k <= 0o23;

// MSU: modular subtract, for counters that are read as unsigned.
function msu(cpu, w) {
  const e = cpu.mem.erasable;
  const k = k10(w);
  const v = cpu.mem.read(k);
  if (isEditing(k)) cpu.writeBack(k, v);
  let d;
  if (k < 3) {
    // With A, L or Q as the operand everything is 16 bits wide, A's overflow bit included (doc 3.3).
    // MSU A and MSU Q keep all 16 bits of the result; MSU L sign-extends bit 15 (both checked against the oracle).
    d = (e[A] + (~v & MASK16) + 1) & MASK16;
  } else {
    d = (overflowCorrect(e[A]) + (~v & MASK15) + 1) & MASK15;   // a carry out of bit 15 is dropped
  }
  if (d & 0o40000) { d |= 0o100000; d -= 1; }       // two's complement result -> ones' complement
  e[A] = k === A || k === Q ? d : signExtend(d & MASK15);
  return 2;
}

// QXCH: swap Q and [K] (ZQ is QXCH 7).
function qxch(cpu, w) {
  const k = k10(w);
  const old = cpu.mem.erasable[Q];
  const tmp = cpu.rd(k);
  cpu.mem.erasable[Q] = tmp;
  cpu.wr(k, old);
  return 2;
}

// AUG: move [K] one step away from zero; DIM: one step toward it.
function aug(cpu, w) {
  const k = k10(w);
  const v = cpu.rd(k);
  const sum = add16(v, v & 0o100000 ? MINUS_ONE16 : 1);
  cpu.wr(k, sum);
  if (k >= 3 && overflowOf(sum) !== 0) cpu.counterOverflow(k);
  return 2;
}

function dim(cpu, w) {
  const k = k10(w);
  const v = cpu.rd(k);
  if (v === 0 || v === MASK16) return 2;
  cpu.wr(k, add16(v, v & 0o100000 ? 1 : MINUS_ONE16));
  return 2;
}

// DCA / DCS: the address field is K+1, the low word; K is the high word.
function doubleLoad(complement) {
  return (cpu, w) => {
    const lo = k12(w);
    const hi = (lo - 1) & 0o7777;
    const e = cpu.mem.erasable;
    const vLo = cpu.mem.read(lo);
    if (isEditing(lo)) cpu.writeBack(lo, vLo);
    const xLo = lo < 3 ? vLo : signExtend(vLo);
    e[L] = complement ? ~xLo & MASK16 : xLo;
    // L was just loaded; as the high word it is read normalized (overflow-corrected, then sign-extended), as yaAGC does.
    const vHi = hi === L ? signExtend(overflowCorrect(e[L])) : cpu.mem.read(hi);
    if (isEditing(hi)) cpu.writeBack(hi, vHi);
    const xHi = hi < 3 ? vHi : signExtend(vHi);
    e[A] = complement ? ~xHi & MASK16 : xHi;
    return 3;
  };
}

// SU: A = A - [K], written back like AD.
function su(cpu, w) {
  const k = k10(w);
  const v = cpu.mem.read(k);
  cpu.writeBack(k, v);
  cpu.mem.erasable[A] = add16(cpu.mem.erasable[A], ~(k < 3 ? v : signExtend(v)) & MASK16);
  return 2;
}

// EDRUPT always enters the interrupt path (doc 5.3), whatever the inhibit state.
// With nothing pending the vector is 0.
function edrupt(cpu, w) {
  const e = cpu.mem.erasable;
  const n = cpu.takePending();
  e[ZRUPT] = e[Z] & MASK15;
  e[BRUPT] = w & MASK15;
  cpu.inIsr = true;
  cpu.entered = true;
  cpu.substitute = false;
  cpu.nextZ = n ? 0o4000 + 4 * n : 0;
  return 2;
}

export function installExtracodes(define) {
  // Opcode 0: quarter codes group the I/O instructions two to a slot (bit 10 picks READ/WRITE etc.).
  const io = (even, odd) => (cpu, w) => {
    const op = w & 0o1000 ? odd : even;
    ioOps[op](cpu, k9(w));
    return 2;
  };
  define(0, 0, io(0, 1));
  define(0, 1, io(2, 3));
  define(0, 2, io(4, 5));
  define(0, 3, (cpu, w) => {
    if (w & 0o1000) return edrupt(cpu, w);
    ioOps[6](cpu, k9(w));
    return 2;
  });
  define(1, 0, dv);
  const bzf = (cpu, w) => {
    const a = cpu.mem.erasable[A];
    if (a === 0 || a === MASK16) cpu.nextZ = k12(w);
    return 1;
  };
  const bzmf = (cpu, w) => {
    const a = cpu.mem.erasable[A];
    if (a === 0 || (a & 0o100000)) cpu.nextZ = k12(w);
    return 1;
  };
  for (let qc = 1; qc < 4; qc++) { define(1, qc, bzf); define(6, qc, bzmf); }
  define(2, 0, msu);
  define(2, 1, qxch);
  define(2, 2, aug);
  define(2, 3, dim);
  for (let qc = 0; qc < 4; qc++) {
    define(3, qc, doubleLoad(false));
    define(4, qc, doubleLoad(true));
    define(7, qc, mp);
  }
  define(6, 0, su);
}
