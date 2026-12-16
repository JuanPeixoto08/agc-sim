import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machine } from './helpers.js';
import { Channels } from '../src/core/channels.js';
import { Memory } from '../src/core/memory.js';
import { Cpu } from '../src/core/cpu.js';

const A = 0, L = 1, Q = 2;
const EXTEND = 0o6;
const reg = (m, a) => m.mem.erasable[a];
const sx = (w) => (w & 0o40000 ? w | 0o100000 : w);   // 15-bit word as it sits in A or L

// Runs `EXTEND; <word>` with the given register/memory state and returns the machine and the
// MCT count of the extracode itself. `erasable` keys are physical erasable indexes.
function ext(word, erasable = {}, opts = {}) {
  const m = machine([EXTEND, word, ...(opts.after ?? [])], { erasable, fixed: opts.fixed });
  m.cpu.step();
  m.mct = m.cpu.step();
  return m;
}

// ---- channel I/O ------------------------------------------------------------------------

test('READ and WRITE move words between A and a channel', () => {
  let m = machine([EXTEND, 0o0010], { erasable: {} });
  m.ch.values[0o10] = 0o12345;
  m.cpu.step();
  assert.equal(m.cpu.step(), 2);
  assert.equal(reg(m, A), 0o12345);

  m = machine([EXTEND, 0o0010]);
  m.ch.values[0o10] = 0o40001;                       // READ sign-extends
  m.cpu.step(); m.cpu.step();
  assert.equal(reg(m, A), 0o140001);

  m = machine([EXTEND, 0o1010], { erasable: { [A]: 0o23456 } });
  const seen = [];
  m.ch.onWrite((ch, v) => seen.push([ch, v]));
  m.cpu.step();
  assert.equal(m.cpu.step(), 2);
  assert.equal(m.ch.read(0o10), 0o23456);
  assert.deepEqual(seen, [[0o10, 0o23456]]);
  assert.equal(reg(m, A), 0o23456);                  // WRITE leaves A alone
});

test('WRITE stores the overflow-corrected accumulator', () => {
  const m = ext(0o1011, { [A]: 0o140002 });          // negative, no overflow
  assert.equal(m.ch.read(0o11), 0o40002);
  const o = ext(0o1011, { [A]: 0o040002 });          // positive overflow: bit 16 (0) goes to bit 15
  assert.equal(o.ch.read(0o11), 0o2);
});

test('READ 1 reads L and WRITE 2 writes Q, 16 bits wide', () => {
  let m = ext(0o0001, { [L]: 0o177776 });
  assert.equal(reg(m, A), 0o177776);
  m = ext(0o0002, { [Q]: 0o123456 & 0o177777 });
  assert.equal(reg(m, A), 0o123456);
  m = ext(0o1002, { [A]: 0o040000 });                // overflowed A is copied whole
  assert.equal(reg(m, Q), 0o040000);
  m = ext(0o1001, { [A]: 0o177776 });
  assert.equal(reg(m, L), 0o177776);
});

test('RAND, WAND, ROR, WOR, RXOR', () => {
  const chv = { 0o12: 0o07070 };
  const run = (word, a) => {
    const m = machine([EXTEND, word], { erasable: { [A]: a } });
    m.ch.values[0o12] = chv[0o12];
    m.cpu.step(); m.cpu.step();
    return m;
  };
  let m = run(0o2012, 0o05555);                       // RAND
  assert.equal(reg(m, A), 0o05050);
  assert.equal(m.ch.read(0o12), 0o07070);             // RAND does not write
  m = run(0o3012, 0o05555);                           // WAND
  assert.equal(reg(m, A), 0o05050);
  assert.equal(m.ch.read(0o12), 0o05050);
  m = run(0o4012, 0o05555);                           // ROR
  assert.equal(reg(m, A), 0o07575);
  assert.equal(m.ch.read(0o12), 0o07070);
  m = run(0o5012, 0o05555);                           // WOR
  assert.equal(reg(m, A), 0o07575);
  assert.equal(m.ch.read(0o12), 0o07575);
  m = run(0o6012, 0o05555);                           // RXOR
  assert.equal(reg(m, A), 0o02525);
  assert.equal(m.ch.read(0o12), 0o07070);
  // The result is sign-extended (the oracle does this for WOR too).
  m = run(0o5012, 0o150000);
  assert.equal(reg(m, A), 0o157070);
});

test('logical channel operations on L and Q use all 16 bits', () => {
  let m = ext(0o2001, { [A]: 0o140007, [L]: 0o140005 }); // RAND L
  assert.equal(reg(m, A), 0o140005);
  m = ext(0o4002, { [A]: 0o040000, [Q]: 0o000001 });     // ROR Q keeps an overflowed A overflowed
  assert.equal(reg(m, A), 0o040001);
  m = ext(0o3001, { [A]: 0o177700, [L]: 0o177000 });     // WAND L writes L
  assert.equal(reg(m, L), 0o177000);
  assert.equal(reg(m, A), 0o177000);
});

test('channel writes: 07 keeps bits 5-7, 013 drops its trap bits, 033 sets bits 11-15, 077 clears', () => {
  let m = ext(0o1007, { [A]: 0o177777 });
  assert.equal(m.ch.read(7), 0o160);
  m = ext(0o1013, { [A]: 0o147777 });
  assert.equal(m.ch.read(0o13), 0o43777);
  m = machine([EXTEND, 0o1033]);
  m.ch.values[0o33] = 0o01234;
  m.cpu.step(); m.cpu.step();
  assert.equal(m.ch.read(0o33), 0o77234);
  m = machine([EXTEND, 0o1077], { erasable: { [A]: 0o12345 } });
  m.ch.values[0o77] = 0o444;
  m.cpu.step(); m.cpu.step();
  assert.equal(m.ch.read(0o77), 0);
});

// ---- MP and DV ------------------------------------------------------------------------------

const mp = (a, k) => { const m = ext(0o70100, { [A]: sx(a), 0o100: k }); return [reg(m, A), reg(m, L), m.mct]; };

test('MP: (+3)x(+4) gives high word in A and low word in L', () => {
  assert.deepEqual(mp(3, 4), [0, 12, 3]);
  assert.deepEqual(mp(0o37777, 0o37777), [0o37776, 1, 3]);   // (2^14-1)^2
});

test('MP signs and zeros', () => {
  assert.deepEqual(mp(0o77774, 4), [0o177777, 0o177763, 3]);   // -3 x 4: both words negative, A = -0
  assert.deepEqual(mp(0o77774, 0o77773), [0, 12, 3]);          // -3 x -4
  assert.deepEqual(mp(5, 0), [0, 0, 3]);                       // [K] = +0
  assert.deepEqual(mp(0o77774, 0o77777), [0, 0, 3]);           // [K] = -0 still gives +0,+0
  assert.deepEqual(mp(0, 5), [0, 0, 3]);                       // A = +0 and equal signs
  assert.deepEqual(mp(0o77777, 5), [0o177777, 0o177777, 3]);   // A = -0, K positive: -0,-0
  assert.deepEqual(mp(0o77777, 0o77773), [0, 0, 3]);           // A = -0, K negative: +0,+0
});

test('SQUARE: MP A squares the overflow-corrected accumulator', () => {
  const m = ext(0o70000, { [A]: 0o177774 });                     // -3
  assert.equal(reg(m, A), 0);
  assert.equal(reg(m, L), 9);
  assert.equal(m.mct, 3);
});

const dv = (a, l, k) => {
  const m = ext(0o10100, { [A]: sx(a), [L]: sx(l), 0o100: k });
  return [reg(m, A), reg(m, L), m.mct];
};

test('DV: normal quotient and remainder', () => {
  assert.deepEqual(dv(3, 0o1000, 7), [0o15666, 6, 6]);       // (3*2^14+512)/7
  assert.deepEqual(dv(0, 7, 2), [3, 1, 6]);
  assert.deepEqual(dv(0, 0o77770, 2), [0o177774, 0o177776, 6]); // -7 / 2: truncates, remainder keeps the sign
  assert.deepEqual(dv(0, 0o77770, 0o77775), [3, 0o177776, 6]);  // -7 / -2
  assert.deepEqual(dv(0, 4, 0o77775), [0o177775, 0, 6]);        // 4 / -2 = -2 r +0
  assert.deepEqual(dv(0, 0o77773, 0o77775), [2, 0o177777, 6]);  // -4 / -2 = 2 r -0 (negative dividend)
  assert.deepEqual(dv(0, 1, 5), [0, 1, 6]);                     // a zero quotient is +0
});

test('DV: mixed-sign A and L are folded together', () => {
  assert.deepEqual(dv(1, 0o77776, 2), [0o17777, 1, 6]);         // 2^14 - 1, halved
  assert.deepEqual(dv(1, 0o77777, 2), [0o177777, 0o177777, 6]); // folds to a zero dividend
});

test('DV: zero dividend', () => {
  assert.deepEqual(dv(0, 0, 5), [0, 0, 6]);
  assert.deepEqual(dv(0, 0, 0o77772), [0o177777, 0, 6]);        // signs differ: -0
  assert.deepEqual(dv(0, 0, 0), [0o37777, 0, 6]);               // 0/0
  assert.deepEqual(dv(0, 0, 0o77777), [0o140000, 0, 6]);        // 0 / -0: signs differ
});

test('DV: divisor equal to the dividend high word', () => {
  assert.deepEqual(dv(5, 0, 5), [0o37777, 5, 6]);
  assert.deepEqual(dv(5, 0, 0o77772), [0o140000, 5, 6]);
});

test('DV: quotient overflow runs the hardware shift-and-subtract anyway', () => {
  assert.deepEqual(dv(3, 1, 3), [0o37777, 4, 6]);               // |A| = |K|, L != 0
  assert.deepEqual(dv(0o12, 5, 3), [0o37777, 8, 6]);            // |A| > |K|
  assert.deepEqual(dv(0o12, 5, 0o77774), [0o140000, 8, 6]);
  assert.deepEqual(dv(0o77765, 0o77772, 3), [0o140000, 0o177767, 6]);
  assert.deepEqual(dv(0o37777, 0o37777, 0o37777), [0o20000, 0o17777, 6]);
});

test('DV A divides by -|A|', () => {
  const m = ext(0o10000, { [A]: 3, [L]: 0o1000 });
  assert.equal(reg(m, A), 0o140000);
  assert.equal(reg(m, L), 0o1003);
});

// ---- subtraction and branches -------------------------------------------------------------------

test('SU subtracts and writes the operand back', () => {
  let m = ext(0o60100, { [A]: 5, 0o100: 7 });
  assert.equal(reg(m, A), 0o177775);                // 5 - 7 = -2
  assert.equal(m.mct, 2);
  m = ext(0o60100, { [A]: 0, 0o100: 0 });
  assert.equal(reg(m, A), 0o177777);                // 0 - (+0) = -0
  m = ext(0o60000, { [A]: 0o1234 });                // SU A
  assert.equal(reg(m, A), 0o177777);
  m = ext(0o60020, { 0o20: 0o10 });                 // SU CYR rotates the register again
  assert.equal(reg(m, 0o20), 0o4);
});

test('MSU: modular subtract', () => {
  let m = ext(0o20100, { [A]: 5, 0o100: 7 });
  assert.equal(reg(m, A), 0o177775);                // -2
  m = ext(0o20100, { [A]: 7, 0o100: 5 });
  assert.equal(reg(m, A), 2);
  m = ext(0o20100, { [A]: 6, 0o100: 6 });
  assert.equal(reg(m, A), 0);
  m = ext(0o20002, { [A]: 5, [Q]: 7 });             // MSU Q keeps 16 bits
  assert.equal(reg(m, A), 0o177775);
  assert.equal(m.mct, 2);
});

test('MSU with A, L or Q works on all 16 bits, overflow of A included (oracle values)', () => {
  assert.equal(reg(ext(0o20002, { [A]: 0o177777, [Q]: 0o54415 }), A), 0o123362);   // MSU Q: bit 16 of the result is kept
  assert.equal(reg(ext(0o20001, { [A]: 0o47244, [L]: 0 }), A), 0o147243);          // MSU L: A is overflowed, bit 15 is sign-extended
  assert.equal(reg(ext(0o20000, { [A]: 0o47244 }), A), 0);                          // MSU A: A - A
});

test('BZF branches on +-0 only; BZMF on zero or negative; both take 1 MCT', () => {
  const run = (word, a) => {
    const m = machine([EXTEND, word], { erasable: { [A]: a } });
    m.cpu.step();
    const mct = m.cpu.step();
    return [m.cpu.z, mct];
  };
  const BZF = 0o10000 | 0o4100, BZMF = 0o60000 | 0o4100;
  assert.deepEqual(run(BZF, 0), [0o4100, 1]);
  assert.deepEqual(run(BZF, 0o177777), [0o4100, 1]);
  assert.deepEqual(run(BZF, 1), [0o4002, 1]);
  assert.deepEqual(run(BZF, 0o177776), [0o4002, 1]);
  assert.deepEqual(run(BZF, 0o040000), [0o4002, 1]);   // overflow never branches
  assert.deepEqual(run(BZMF, 0), [0o4100, 1]);
  assert.deepEqual(run(BZMF, 0o177777), [0o4100, 1]);
  assert.deepEqual(run(BZMF, 0o177776), [0o4100, 1]);
  assert.deepEqual(run(BZMF, 0o140000), [0o4100, 1]);  // negative overflow counts as negative
  assert.deepEqual(run(BZMF, 1), [0o4002, 1]);
  assert.deepEqual(run(BZMF, 0o040000), [0o4002, 1]);
});

// ---- exchanges, AUG/DIM, double loads --------------------------------------------------------------

test('QXCH and ZQ', () => {
  let m = ext(0o22100, { [Q]: 0o1111, 0o100: 0o2222 });
  assert.equal(reg(m, Q), 0o2222);
  assert.equal(m.mem.erasable[0o100], 0o1111);
  assert.equal(m.mct, 2);
  m = ext(0o22007, { [Q]: 0o1111 });                // ZQ
  assert.equal(reg(m, Q), 0);
  m = ext(0o22002, { [Q]: 0o1111 });                // QXCH Q is a no-op
  assert.equal(reg(m, Q), 0o1111);
});

const mem100 = (m) => m.mem.erasable[0o100];

test('AUG moves a value away from zero, DIM toward it', () => {
  const aug = (v) => mem100(ext(0o24100, { 0o100: v }));
  const dim = (v) => mem100(ext(0o26100, { 0o100: v }));
  assert.equal(aug(5), 6);
  assert.equal(aug(0o77772), 0o77771);              // -5 -> -6
  assert.equal(aug(0), 1);
  assert.equal(aug(0o77777), 0o77776);              // -0 -> -1
  assert.equal(aug(0o37777), 0);                    // positive overflow wraps to +0
  assert.equal(dim(5), 4);
  assert.equal(dim(0o77772), 0o77773);              // -5 -> -4
  assert.equal(dim(0), 0);
  assert.equal(dim(0o77777), 0o77777);              // +-0 unchanged
  assert.equal(dim(1), 0o77777);                    // 1 + (-1) is -0 in ones' complement
});

test('AUG on a timer register that overflows requests its interrupt; DIM never does', () => {
  let m = ext(0o24026, { 0o26: 0o37777 });          // AUG TIME3
  assert.ok(m.cpu.pendingRupts.has(3));
  assert.equal(m.mem.erasable[0o26], 0);
  m = ext(0o26026, { 0o26: 0o37777 });
  assert.equal(m.cpu.pendingRupts.size, 0);
});

test('AUG and DIM on A, L, Q use 16 bits', () => {
  let m = ext(0o24000, { [A]: 0o177777 });          // AUG A: -0 -> -1
  assert.equal(reg(m, A), 0o177776);
  m = ext(0o26002, { [Q]: 0o000005 });
  assert.equal(reg(m, Q), 4);
});

test('DCA, DCS, DCOM', () => {
  let m = ext(0o30101, { 0o100: 0o1234, 0o101: 0o77777 });   // field = K+1
  assert.equal(reg(m, A), 0o1234);
  assert.equal(reg(m, L), 0o177777);
  assert.equal(m.mct, 3);
  m = ext(0o40101, { 0o100: 0o1234, 0o101: 0o77777 });
  assert.equal(reg(m, A), 0o176543);
  assert.equal(reg(m, L), 0);
  assert.equal(m.mct, 3);
  m = ext(0o40001, { [A]: 0o1234, [L]: 0o140000 });          // DCOM
  assert.equal(reg(m, A), 0o176543);
  assert.equal(reg(m, L), 0o37777);
  m = ext(0o30001, { [A]: 0o1234, [L]: 0o140000 });           // DCA A: only renormalizes L
  assert.equal(reg(m, A), 0o1234);
  assert.equal(reg(m, L), 0o140000);
});

test('DCA writes editing registers back', () => {
  const m = ext(0o30021, { 0o20: 0o2, 0o21: 0o1 });          // K = CYR, K+1 = SR
  assert.equal(reg(m, A), 0o2);
  assert.equal(reg(m, L), 0o1);
  assert.equal(reg(m, 0o20), 0o1);                           // CYR rotated again
  assert.equal(reg(m, 0o21), 0);                             // SR shifted again
});

// ---- INDEX and EXTEND --------------------------------------------------------------------------------

test('EXTEND; INDEX K; MP X executes MP with an indexed address', () => {
  const m = machine([EXTEND, 0o50100, 0o70101], { erasable: { [A]: 3, 0o100: 1, 0o101: 99, 0o102: 4 } });
  m.cpu.step();
  assert.equal(m.cpu.step(), 2);            // extracode INDEX
  assert.equal(m.cpu.extend, true);         // and the next word is an extracode too
  assert.equal(m.cpu.step(), 3);
  assert.equal(reg(m, A), 0);
  assert.equal(reg(m, L), 12);              // 3 x [0102]
});

test('the extend flag survives INDEX: EXTEND; INDEX 020; CA X decodes as DCA', () => {
  const m = machine([EXTEND, 0o50020, 0o30102], { erasable: { 0o20: 0, 0o101: 0o2222, 0o102: 0o1111 } });
  m.cpu.step();
  assert.equal(m.cpu.step(), 2);
  assert.equal(m.cpu.extend, true);
  assert.equal(m.cpu.step(), 3);            // DCA, not CA
  assert.equal(reg(m, A), 0o2222);          // [K]
  assert.equal(reg(m, L), 0o1111);          // [K+1]
  assert.equal(m.cpu.extend, false);
});

test('an extracode INDEX value can change the extracode family', () => {
  // [0100] = 010000 turns the word 040101 (DCS) into 050101: another extracode INDEX.
  const m = machine([EXTEND, 0o50100, 0o40101], { erasable: { 0o100: 0o10000 } });
  m.cpu.step(); m.cpu.step();
  assert.equal(m.cpu.step(), 2);
  assert.equal(m.cpu.extend, true);
});

test('extracode INDEX 036 is RESUME (yaAGC quirk); 017 is an ordinary index', () => {
  let m = machine([EXTEND, 0o50036], { erasable: { 0o15: 0o4100 } });
  m.cpu.step(); m.cpu.step();
  assert.equal(m.cpu.substitute, true);
  m = machine([EXTEND, 0o50017], { erasable: { 0o17: 0o10 } });
  m.cpu.step(); m.cpu.step();
  assert.equal(m.cpu.substitute, false);
  assert.equal(m.cpu.indexValue, 0o10);
});

// ---- EDRUPT ----------------------------------------------------------------------------------------------

test('EDRUPT with nothing pending jumps to 0 and saves ZRUPT and BRUPT', () => {
  const m = ext(0o7000, {});
  assert.equal(m.mct, 2);
  assert.equal(m.cpu.entered, true);
  assert.equal(m.cpu.z, 0);
  assert.equal(reg(m, 0o15), 0o4002);       // address of the word after EDRUPT
  assert.equal(reg(m, 0o17), 0o7000);
  assert.equal(m.cpu.inIsr, true);
  assert.equal(m.cpu.extend, false);
});

test('EDRUPT ignores INHINT and takes the highest-priority pending request', () => {
  const m = machine([4, EXTEND, 0o7000]);   // INHINT; EXTEND; EDRUPT
  m.cpu.requestInterrupt(4);
  m.cpu.requestInterrupt(3);
  m.cpu.step(); m.cpu.step(); m.cpu.step();
  assert.equal(m.cpu.z, 0o4014);            // T3RUPT vector
  assert.ok(m.cpu.pendingRupts.has(4));
  assert.ok(!m.cpu.pendingRupts.has(3));
});

// ---- nothing may throw ---------------------------------------------------------------------------------------

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('random words never throw', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const rnd = prng(seed);
    const word = () => Math.floor(rnd() * 0o100000);
    const ch = new Channels();
    const mem = new Memory(ch);
    const rope = new Uint16Array(36 * 1024);
    for (let i = 0; i < rope.length; i++) rope[i] = word();
    mem.loadRope(rope);
    for (let i = 0; i < mem.erasable.length; i++) mem.erasable[i] = word();
    const cpu = new Cpu(mem, ch);
    for (let i = 0; i < 5000; i++) {
      try {
        cpu.step();
      } catch (err) {
        assert.fail(`seed ${seed}, step ${i}, Z ${cpu.z.toString(8)}: ${err.message}`);
      }
    }
  }
});

test('DCA L and DCS L read the freshly loaded L as a normalized high word (oracle values)', () => {
  let m = ext(0o30002, { [Q]: 0o137777, [L]: 0o177776 });   // L = Q (overflowed), then A = normalized L
  assert.equal(reg(m, A), 0o177777);
  assert.equal(reg(m, L), 0o177777);
  m = ext(0o40002, { [Q]: 0o40000, [L]: 0 });                // DCS L, checked against the oracle
  assert.equal(reg(m, A), 0);
  assert.equal(reg(m, L), 0o177777);
});
