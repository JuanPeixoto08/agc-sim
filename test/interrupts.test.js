import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machine } from './helpers.js';
import { Agc } from '../src/core/agc.js';
import { RUPT } from '../src/core/cpu.js';

const A = 0, BB = 6, ZRUPT = 0o15, BRUPT = 0o17;
const EXTEND = 6, INHINT = 4, RELINT = 3, RESUME = 0o50017;
const NOOP = 0o30000;   // CA A

// A machine with a pending T3RUPT whose vector holds RESUME.
const withT3 = (words, opts = {}) => {
  const m = machine(words, { ...opts, fixed: { 0o4014: RESUME, 0o4020: RESUME, 0o4024: RESUME, ...opts.fixed } });
  m.cpu.requestInterrupt(RUPT.T3);
  return m;
};

test('interrupt numbers and vectors follow doc 5.1', () => {
  assert.deepEqual(RUPT, { T6: 1, T5: 2, T3: 3, T4: 4, KEY1: 5, KEY2: 6, UP: 7, DOWN: 8, RADAR: 9, HAND: 10 });
});

test('taken at an instruction boundary: Z = vector, ZRUPT = interrupted Z, BRUPT = its word, ISR entered', () => {
  const m = withT3([NOOP, NOOP]);
  const mcts = m.cpu.step();
  assert.equal(mcts, 2);
  assert.equal(m.cpu.entered, true);
  assert.equal(m.cpu.z, 0o4014);
  assert.equal(m.mem.erasable[ZRUPT], 0o4001);   // address of the interrupted instruction + 1
  assert.equal(m.mem.erasable[BRUPT], NOOP);
  assert.equal(m.cpu.inIsr, true);
  assert.equal(m.cpu.pendingRupts.has(RUPT.T3), false);
});

test('blocked by INHINT, and an instruction about to run that is INHINT, RELINT or EXTEND', () => {
  let m = withT3([INHINT, NOOP]);
  m.cpu.step();                                  // INHINT itself is not interrupted
  assert.equal(m.cpu.entered, false);
  m.cpu.step();                                  // inhibited
  assert.equal(m.cpu.entered, false);
  assert.equal(m.cpu.z, 0o4002);
  assert.equal(m.cpu.pendingRupts.has(RUPT.T3), true);

  m = withT3([RELINT, NOOP]);                    // the word about to run is RELINT: it runs first
  m.cpu.step();
  assert.equal(m.cpu.entered, false);
  assert.equal(m.cpu.z, 0o4001);
  m.cpu.step();                                  // now the interrupt is taken
  assert.equal(m.cpu.entered, true);

  m = withT3([INHINT, RELINT, NOOP]);
  m.cpu.step(); m.cpu.step();
  assert.equal(m.cpu.z, 0o4002);
  m.cpu.step();
  assert.equal(m.cpu.entered, true);
});

test('blocked by overflow in A', () => {
  const m = withT3([NOOP, NOOP], { erasable: { [A]: 0o040000 } });   // positive overflow
  m.cpu.step();
  assert.equal(m.cpu.entered, false);
  m.mem.erasable[A] = 0o100000;                                      // negative overflow
  m.cpu.step();
  assert.equal(m.cpu.entered, false);
  m.mem.erasable[A] = 0o140000;                                      // no overflow
  m.cpu.step();
  assert.equal(m.cpu.entered, true);
});

test('blocked after EXTEND: EXTEND and its instruction are atomic', () => {
  const m = withT3([EXTEND, 0o00010, NOOP]);     // EXTEND; READ 010
  m.cpu.step();
  assert.equal(m.cpu.entered, false);
  assert.equal(m.cpu.extend, true);
  m.cpu.step();                                  // the extracode runs, still no interrupt
  assert.equal(m.cpu.entered, false);
  assert.equal(m.cpu.z, 0o4002);
  m.cpu.step();
  assert.equal(m.cpu.entered, true);
});

test('blocked while in an ISR', () => {
  const m = withT3([NOOP, NOOP]);
  m.cpu.inIsr = true;
  m.cpu.step();
  assert.equal(m.cpu.entered, false);
  assert.equal(m.cpu.z, 0o4001);
});

test('not blocked by a pending INDEX: BRUPT gets the indexed word and RESUME runs it', () => {
  // INDEX 0100 (value 1) in front of CA 0200: the instruction is CA 0201.
  const m = machine([0o50100, 0o30200, NOOP], {
    erasable: { 0o100: 1, 0o200: 0o111, 0o201: 0o222 },
    fixed: { 0o4014: RESUME },
  });
  m.cpu.step();                                  // INDEX
  assert.equal(m.cpu.indexValue, 1);
  m.cpu.requestInterrupt(RUPT.T3);
  m.cpu.step();                                  // taken before CA 0200 runs
  assert.equal(m.cpu.entered, true);
  assert.equal(m.mem.erasable[BRUPT], 0o30201);
  assert.equal(m.mem.erasable[ZRUPT], 0o4002);
  assert.equal(m.cpu.indexValue, 0);
  m.cpu.step();                                  // RESUME
  assert.equal(m.cpu.inIsr, false);
  m.cpu.step();                                  // the saved instruction: CA 0201
  assert.equal(m.mem.erasable[A], 0o222);
  assert.equal(m.cpu.z, 0o4002);
});

test('priority: the lowest number goes first (T6, T5, T3, T4, KEY1, KEY2, UP, DOWN, RADAR, HAND)', () => {
  const m = machine([NOOP, NOOP]);
  for (const n of [10, 5, 3, 9, 1, 8, 4, 2, 7, 6]) m.cpu.requestInterrupt(n);
  const order = [];
  for (let i = 0; i < 10; i++) {
    m.cpu.inIsr = false;
    m.mem.erasable[5] = 0o4000;
    m.cpu.step();
    assert.equal(m.cpu.entered, true);
    order.push((m.cpu.z - 0o4000) / 4);
  }
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(m.cpu.pendingRupts.size, 0);

  const m2 = withT3([NOOP]);                    // T3 and KEY1 together: T3 first, KEY1 stays pending
  m2.cpu.requestInterrupt(RUPT.KEY1);
  m2.cpu.step();
  assert.equal(m2.cpu.z, 0o4014);
  assert.deepEqual([...m2.cpu.pendingRupts], [RUPT.KEY1]);
});

test('RESUME returns: Z and BB are restored, the ISR ends and the next pending interrupt is taken', () => {
  const m = withT3([NOOP, NOOP], { erasable: { [BB]: 0o2003 } });
  m.cpu.requestInterrupt(RUPT.T4);
  m.cpu.step();                                  // T3 entry
  assert.equal(m.cpu.z, 0o4014);
  m.cpu.step();                                  // RESUME
  assert.equal(m.cpu.inIsr, false);
  assert.equal(m.cpu.z, 0o4000);                 // ZRUPT - 1: the saved instruction is replayed next
  m.cpu.step();                                  // T4 is pending: taken right before the saved instruction
  assert.equal(m.cpu.entered, true);
  assert.equal(m.cpu.z, 0o4020);
  assert.equal(m.mem.erasable[ZRUPT], 0o4001);
  m.cpu.step();                                  // RESUME
  m.cpu.step();                                  // the interrupted CA A finally runs
  assert.equal(m.cpu.z, 0o4001);
  assert.equal(m.mem.erasable[BB], 0o2003);
  assert.equal(m.cpu.inIsr, false);
});

test('DOWNRUPT convention: pending after reset, and again 20 ms after both 034 and 035 are written', () => {
  const agc = new Agc();
  assert.equal(agc.cpu.pendingRupts.has(RUPT.DOWN), true);
  agc.step();                                    // taken on the first cycle
  assert.equal(agc.cpu.entered, true);
  assert.equal(agc.cpu.z, 0o4040);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.DOWN), false);
  agc.cpu.inIsr = false;

  const idle = (mcts) => { const end = agc.mct + mcts; while (agc.mct < end) agc.step(); };
  agc.cpu.writeChannel(0o34, 0o123);
  idle(3000);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.DOWN), false);   // one word alone does not schedule it

  agc.cpu.inhibit = true;                        // keep the request visible
  agc.cpu.writeChannel(0o35, 0o456);
  idle(1700);                                    // 20 ms is 1707 MCT
  assert.equal(agc.cpu.pendingRupts.has(RUPT.DOWN), false);
  idle(20);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.DOWN), true);
});

test('KEYRUPT1 goes to 04024 with the key code on channel 015', () => {
  const agc = new Agc();
  agc.step(); agc.cpu.inIsr = false;             // the DOWNRUPT of cycle 0
  agc.pressKey(0o31);
  assert.equal(agc.channels.read(0o15), 0o31);
  agc.step();
  assert.equal(agc.cpu.entered, true);
  assert.equal(agc.cpu.z, 0o4024);
});
