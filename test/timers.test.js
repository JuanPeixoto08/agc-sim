import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agc } from '../src/core/agc.js';
import { RUPT } from '../src/core/cpu.js';

const TIME2 = 0o24, TIME1 = 0o25, TIME3 = 0o26, TIME4 = 0o27, TIME5 = 0o30, TIME6 = 0o31;

// An Agc with the cycle-0 DOWNRUPT out of the way and interrupts held off, so requests stay visible.
// The rope is empty: the CPU spins on TC 0, one MCT per instruction.
function idleAgc() {
  const agc = new Agc();
  agc.step();
  agc.cpu.inhibit = true;
  return agc;
}
const e = (agc) => agc.memory.erasable;

test('TIME1 ticks every 10 ms (853.3 MCT)', () => {
  const agc = idleAgc();
  agc.runMcts(854 - agc.mct);
  assert.equal(e(agc)[TIME1], 1);
  agc.runMcts(1708 - agc.mct);
  assert.equal(e(agc)[TIME1], 2);
});

test('TIME1 carries into TIME2 at overflow', () => {
  const agc = idleAgc();
  e(agc)[TIME1] = 0o37777;
  e(agc)[TIME2] = 5;
  agc.runMcts(500);
  assert.equal(e(agc)[TIME1], 0);
  assert.equal(e(agc)[TIME2], 6);
});

test('PINC passes through -0: -0 becomes +1', () => {
  const agc = idleAgc();
  e(agc)[TIME1] = 0o77777;
  agc.runMcts(500);
  assert.equal(e(agc)[TIME1], 1);
});

test('TIME3 overflow requests T3RUPT; TIME5 requests T5RUPT; TIME4 requests T4RUPT', () => {
  const agc = idleAgc();
  e(agc)[TIME3] = 0o37777;
  e(agc)[TIME4] = 0o37777;
  e(agc)[TIME5] = 0o37777;
  agc.runMcts(1000);
  assert.deepEqual([...agc.cpu.pendingRupts].sort(), [RUPT.T5, RUPT.T3, RUPT.T4].sort());
  assert.equal(e(agc)[TIME3], 0);
  assert.equal(e(agc)[TIME4], 0);
  assert.equal(e(agc)[TIME5], 0);
});

test('phases within the 10 ms frame: TIME4 at scaler tick 8, TIME1 and TIME3 at tick 16, TIME5 at tick 32', () => {
  const agc = idleAgc();
  e(agc)[TIME4] = 0o37777;
  e(agc)[TIME3] = 0o37777;
  e(agc)[TIME5] = 0o37777;
  const seen = [];
  while (agc.mct < 1000) {
    agc.step();
    for (const n of agc.cpu.pendingRupts) if (!seen.some((s) => s[0] === n)) seen.push([n, agc.mct]);
  }
  const at = (n) => seen.find((s) => s[0] === n)[1];
  assert.ok(at(RUPT.T4) >= 214 && at(RUPT.T4) <= 216, `T4 at ${at(RUPT.T4)}`);     // scaler tick 8 = 213.3 MCT
  assert.ok(at(RUPT.T3) >= 427 && at(RUPT.T3) <= 431, `T3 at ${at(RUPT.T3)}`);     // tick 16 = 426.7 MCT
  assert.ok(at(RUPT.T5) >= 854 && at(RUPT.T5) <= 856, `T5 at ${at(RUPT.T5)}`);     // tick 32 = 853.3 MCT
});

test('scaler channels: 04 counts every 1/3200 s and carries into 03', () => {
  const agc = idleAgc();
  const start = agc.mct;
  agc.runMcts(2667 - start);
  assert.equal(agc.channels.read(4), Math.floor(agc.mct * 3 / 80));
  agc.channels.values[4] = 0o37777;
  agc.channels.values[3] = 0o37777;
  agc.runMcts(30);
  assert.equal(agc.channels.read(4), 0);   // 040000 wraps to 0 ...
  assert.equal(agc.channels.read(3), 0);   // ... and SCALER2 is 14 bits wide
  agc.channels.values[4] = 0o37777;
  agc.channels.values[3] = 5;
  agc.runMcts(30);
  assert.equal(agc.channels.read(3), 6);
});

test('counter increments steal MCTs between instructions: 2 at TIME1+TIME3, 1 at TIME4 and TIME5', () => {
  const agc = idleAgc();
  const costs = [];
  while (agc.mct < 1000) { const before = agc.mct; const used = agc.step(); costs.push([before, used]); }
  const extra = costs.filter(([, used]) => used > 1).map(([before, used]) => [before, used - 1]);
  // Ticks 8 (214), 16 (427), 32 (854): the instruction that would start on those MCTs starts one to two MCT later.
  assert.deepEqual(extra, [[213, 1], [426, 2], [853, 1]]);
});

test('TIME1 overflow into TIME2 costs one more MCT', () => {
  const agc = idleAgc();
  e(agc)[TIME1] = 0o37777;
  let extra = 0;
  while (agc.mct < 500) { const used = agc.step(); if (used > 1) extra = used - 1; }
  assert.equal(extra, 3);
});

test('TIME6 only counts when enabled through channel 013 bit 15; T6RUPT clears the enable', () => {
  const agc = idleAgc();
  e(agc)[TIME6] = 3;
  agc.runMcts(2000);
  assert.equal(e(agc)[TIME6], 3);                       // not enabled: no decrement
  assert.equal(agc.cpu.pendingRupts.has(RUPT.T6), false);

  agc.cpu.writeChannel(0o13, 0o40000);
  assert.equal(agc.channels.read(0o13), 0o40000);       // the enable reads back
  const start = agc.mct;
  while (!agc.cpu.pendingRupts.has(RUPT.T6) && agc.mct < start + 1000) agc.step();
  // One DINC per 1/1600 s: 3 -> 2 -> 1 -> -0, and the fourth finds zero.
  assert.equal(agc.cpu.pendingRupts.has(RUPT.T6), true);
  assert.ok(agc.mct - start >= 4 * 53 && agc.mct - start <= 4 * 54 + 55, `T6RUPT after ${agc.mct - start} MCT`);
  assert.equal(e(agc)[TIME6], 0o77777);                 // 1 + -1 is -0
  assert.equal(agc.channels.read(0o13) & 0o40000, 0);
  agc.runMcts(500);
  assert.equal(e(agc)[TIME6], 0o77777);                 // disabled again
});

test('negative TIME6 counts up towards -0', () => {
  const agc = idleAgc();
  e(agc)[TIME6] = 0o77775;                              // -2
  agc.cpu.writeChannel(0o13, 0o40000);
  agc.runMcts(80);                                      // one or two DINCs
  assert.ok(e(agc)[TIME6] === 0o77776 || e(agc)[TIME6] === 0o77777);
});

test('radar activity: nine TIME5 periods end in RADARUPT and clear channel 013 bit 4', () => {
  const agc = idleAgc();
  agc.cpu.writeChannel(0o13, 0o10);
  agc.runMcts(9 * 853 - 100);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.RADAR), false);
  agc.runMcts(2 * 853);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.RADAR), true);
  assert.equal(agc.channels.read(0o13) & 0o10, 0);
});

test('HANDRUPT: an armed trap fires when its input channel bits drop, once', () => {
  const agc = idleAgc();
  agc.cpu.writeChannel(0o13, 0o4000);                   // arm 31A; the arming bits are not stored
  assert.equal(agc.channels.read(0o13) & 0o4000, 0);
  agc.runMcts(100);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.HAND), false);
  agc.channels.values[0o31] = 0o77776;
  agc.runMcts(100);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.HAND), true);
  agc.cpu.pendingRupts.clear();
  agc.runMcts(100);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.HAND), false);   // the trap disarmed itself
});

test('Timers.advance counts MCT, steals included', () => {
  const agc = idleAgc();
  const start = agc.timers.cycle;
  const done = agc.timers.advance(1000);
  assert.ok(done >= 1000 && done <= 1002);
  assert.equal(agc.timers.cycle - start, done);
  assert.equal(e(agc)[TIME1], 1);
});
