import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agc } from '../src/core/agc.js';
import { RUPT } from '../src/core/cpu.js';
import { DskyModel, KEYCODES, DIGIT_CODES, decodeRelayWord, digitFromCode } from '../src/dsky/dsky.js';

const word = (row, b11, l, r) => (row << 11) | (b11 ? 0o2000 : 0) | (l << 5) | r;
const D = DIGIT_CODES;

function setup() {
  const agc = new Agc();
  agc.reset();
  const dsky = new DskyModel(agc);
  return { agc, dsky };
}

test('row 0o13 sets PROG', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, (0o13 << 11) | (D[7] << 5) | D[7]);
  assert.deepEqual(dsky.state.prog, [7, 7]);
});

test('rows 0o12 and 0o11 set VERB and NOUN', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, word(0o12, 0, D[3], D[7]));
  agc.channels.write(0o10, word(0o11, 0, D[6], D[5]));
  assert.deepEqual(dsky.state.verb, [3, 7]);
  assert.deepEqual(dsky.state.noun, [6, 5]);
});

test('R1 sign: row 7 bit 11 gives +, row 6 bit 11 gives -, neither gives empty', () => {
  const { agc, dsky } = setup();
  assert.equal(dsky.state.r1.sign, '');
  agc.channels.write(0o10, word(0o7, 1, 0, 0));
  assert.equal(dsky.state.r1.sign, '+');
  agc.channels.write(0o10, word(0o7, 0, 0, 0));
  assert.equal(dsky.state.r1.sign, '');
  agc.channels.write(0o10, word(0o6, 1, 0, 0));
  assert.equal(dsky.state.r1.sign, '-');
});

test('R2 and R3 signs come from rows 5/4 and 2/1', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, word(0o5, 1, 0, 0));
  agc.channels.write(0o10, word(0o1, 1, 0, 0));
  assert.equal(dsky.state.r2.sign, '+');
  assert.equal(dsky.state.r3.sign, '-');
  agc.channels.write(0o10, word(0o5, 0, 0, 0));
  agc.channels.write(0o10, word(0o4, 1, 0, 0));
  agc.channels.write(0o10, word(0o2, 1, 0, 0));
  agc.channels.write(0o10, word(0o1, 0, 0, 0));
  assert.equal(dsky.state.r2.sign, '-');
  assert.equal(dsky.state.r3.sign, '+');
});

test('register digits are spread over their rows', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, word(0o10, 0, 0, D[1]));
  agc.channels.write(0o10, word(0o7, 0, D[2], D[3]));
  agc.channels.write(0o10, word(0o6, 0, D[4], D[5]));
  agc.channels.write(0o10, word(0o5, 0, D[6], D[7]));
  agc.channels.write(0o10, word(0o4, 0, D[8], D[9]));
  agc.channels.write(0o10, word(0o3, 0, D[0], D[1]));
  agc.channels.write(0o10, word(0o2, 0, D[2], D[3]));
  agc.channels.write(0o10, word(0o1, 0, D[4], D[5]));
  assert.deepEqual(dsky.state.r1.digits, [1, 2, 3, 4, 5]);
  assert.deepEqual(dsky.state.r2.digits, [6, 7, 8, 9, 0]);
  assert.deepEqual(dsky.state.r3.digits, [1, 2, 3, 4, 5]);
});

test('blank: digit code 0 gives null; unknown codes give null', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, word(0o13, 0, D[1], D[2]));
  agc.channels.write(0o10, word(0o13, 0, 0, 0));
  assert.deepEqual(dsky.state.prog, [null, null]);
  assert.equal(digitFromCode(0), null);
  assert.equal(digitFromCode(0o01), null);
  assert.equal(digitFromCode(0o25), 0);
  assert.equal(digitFromCode(0o37), 9);
});

test('digit codes match the RELTAB packing in the reference doc', () => {
  assert.deepEqual(D, [0o25, 0o03, 0o31, 0o33, 0o17, 0o36, 0o34, 0o23, 0o35, 0o37]);
});

test('decodeRelayWord splits row, bit 11 and digits', () => {
  assert.deepEqual(decodeRelayWord(word(0o7, 1, D[4], D[0])), { row: 0o7, bit11: true, left: 4, right: 0 });
  assert.deepEqual(decodeRelayWord(word(0o13, 0, 0, D[9])), { row: 0o13, bit11: false, left: null, right: 9 });
});

test('lamps: channel 011 bit 7 lights oprErr, bit 2 compActy, others map per doc', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o11, 0o100);
  assert.equal(dsky.state.lamps.oprErr, true);
  assert.equal(dsky.state.lamps.compActy, false);
  agc.channels.write(0o11, 0o2);
  assert.equal(dsky.state.lamps.oprErr, false);
  assert.equal(dsky.state.lamps.compActy, true);
  agc.channels.write(0o11, 0o1 | 0o4 | 0o10 | 0o20);
  const l = dsky.state.lamps;
  assert.deepEqual([l.issWarning, l.uplinkActy, l.temp, l.keyRel], [true, true, true, true]);
});

test('channel 011 bit 6 requests the V/N flash; digits go dark only in the flash-off phase (ch 0163)', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, word(0o12, 0, D[3], D[7]));
  assert.equal(dsky.state.flashVerbNoun, false);
  agc.channels.write(0o11, 0o40);
  assert.equal(dsky.state.flashVerbNoun, false, 'requested, but the lit phase');
  agc.channels.write(0o163, 0o40);
  assert.equal(dsky.state.flashVerbNoun, true, 'dark phase');
  agc.channels.write(0o163, 0);
  assert.equal(dsky.state.flashVerbNoun, false);
  agc.channels.write(0o163, 0o40);
  agc.channels.write(0o11, 0);
  assert.equal(dsky.state.flashVerbNoun, false, 'no request: never dark');
});

test('KEY REL and OPR ERR follow the flash-off phase when lit', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o11, 0o20 | 0o100 | 0o2);
  agc.channels.write(0o163, 0o40);
  const l = dsky.state.lamps;
  assert.deepEqual([l.keyRel, l.oprErr, l.compActy], [false, false, true]);
  agc.channels.write(0o163, 0);
  assert.deepEqual([dsky.state.lamps.keyRel, dsky.state.lamps.oprErr], [true, true]);
});

test('the machine clock drives the flash: lit 0.32 s phases, dark 1 of 4, period 1.28 s (yaAGC)', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o11, 0o40 | 0o20);
  const PHASE = 81920 / 3;
  const seen = [];
  dsky.onChange((s) => seen.push([Math.round(agc.timers.cycle / PHASE * 10) / 10, s.flashVerbNoun, s.lamps.keyRel]));
  agc.timers.advance(Math.ceil(PHASE * 5.5));
  // lit for phases 0.5 to 3 (the model starts lit), dark for phase 4 (t = 1.28 s), lit again at phase 5
  assert.deepEqual(seen.map((e) => e.slice(1)), [[true, false], [false, true]]);
  assert.ok(Math.abs(seen[0][0] - 4) < 0.01 && Math.abs(seen[1][0] - 5) < 0.1, JSON.stringify(seen));
});

test('row 0o14 lamps, including the uncertain bits 1 and 2', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, 0o60674);
  const l = dsky.state.lamps;
  assert.deepEqual([l.vel, l.noAtt, l.alt, l.gimbalLock, l.tracker, l.prog], [true, true, true, true, true, true]);
  assert.deepEqual([l.prioDisp, l.noDap], [false, false]);
  agc.channels.write(0o10, (0o14 << 11) | 0o3);
  assert.deepEqual([dsky.state.lamps.prioDisp, dsky.state.lamps.noDap, dsky.state.lamps.vel], [true, true, false]);
});

test('onChange fires on a changing 010/011 write, not on a no-op, and unsubscribes', () => {
  const { agc, dsky } = setup();
  let n = 0;
  const off = dsky.onChange(() => n++);
  agc.channels.write(0o10, word(0o13, 0, D[1], D[2]));
  assert.equal(n, 1);
  agc.channels.write(0o10, word(0o13, 0, D[1], D[2]));
  assert.equal(n, 1);
  agc.channels.write(0o11, 0o2);
  assert.equal(n, 2);
  agc.channels.write(0o11, 0o2);
  agc.channels.write(0o12, 0o77);
  assert.equal(n, 2);
  off();
  agc.channels.write(0o11, 0);
  assert.equal(n, 2);
});

test('reset blanks everything and keeps listeners', () => {
  const { agc, dsky } = setup();
  agc.channels.write(0o10, word(0o13, 0, D[1], D[2]));
  agc.channels.write(0o10, word(0o7, 1, 0, 0));
  agc.channels.write(0o10, 0o60674);
  agc.channels.write(0o11, 0o140);
  dsky.reset();
  const s = dsky.state;
  assert.deepEqual(s.prog, [null, null]);
  assert.equal(s.r1.sign, '');
  assert.deepEqual(s.r1.digits, [null, null, null, null, null]);
  assert.ok(Object.values(s.lamps).every((v) => v === false));
  assert.equal(s.flashVerbNoun, false);
  agc.reset();
  agc.channels.write(0o10, word(0o13, 0, D[5], D[5]));
  assert.deepEqual(dsky.state.prog, [5, 5]);
});

test('key press: VERB puts 0o21 in channel 015 and raises KEY1; rapid presses keep the last code', () => {
  const { agc } = setup();
  agc.cpu.pendingRupts.delete(RUPT.KEY1);
  agc.pressKey(KEYCODES.VERB);
  assert.equal(KEYCODES.VERB, 0o21);
  assert.equal(agc.channels.read(0o15), 0o21);
  assert.ok(agc.cpu.pendingRupts.has(RUPT.KEY1));
  agc.pressKey(KEYCODES.NOUN);
  assert.equal(agc.channels.read(0o15), 0o37);
  assert.equal([...agc.cpu.pendingRupts].filter((r) => r === RUPT.KEY1).length, 1);
});

test('KEYCODES match the reference doc', () => {
  assert.deepEqual(KEYCODES, {
    0: 0o20, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 0o10, 9: 0o11,
    VERB: 0o21, RSET: 0o22, KEYREL: 0o31, PLUS: 0o32, MINUS: 0o33, ENTR: 0o34, CLR: 0o36, NOUN: 0o37,
  });
  assert.ok(!('PRO' in KEYCODES));
});
