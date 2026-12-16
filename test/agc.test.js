import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agc } from '../src/core/agc.js';
import { RUPT } from '../src/core/cpu.js';

test('reset is power-on: erasable cleared, channels 030-033 inverted-high, Z = 04000, DOWNRUPT pending, rope kept', () => {
  const agc = new Agc();
  const rope = new Uint16Array(36 * 1024);
  rope[2 * 1024 + 0o40] = 0o14040;   // TCF . at 04040
  agc.loadRope(rope);
  agc.memory.erasable[0o100] = 0o123;
  agc.memory.erasable[0] = 7;
  agc.channels.values[0o10] = 0o1234;
  agc.step(); agc.step();
  agc.reset();
  assert.equal(agc.memory.erasable[0o100], 0);
  assert.equal(agc.memory.erasable[0], 0);
  assert.equal(agc.channels.read(0o10), 0);
  assert.equal(agc.channels.read(0o30), 0o37777);
  for (const ch of [0o31, 0o32, 0o33]) assert.equal(agc.channels.read(ch), 0o77777);
  assert.equal(agc.cpu.z, 0o4000);
  assert.equal(agc.mct, 0);
  assert.equal(agc.cpu.inIsr, false);
  assert.deepEqual([...agc.cpu.pendingRupts], [RUPT.DOWN]);
  assert.equal(agc.memory.read(0o4040), 0o14040);
});

test('step is one completed instruction: it returns the MCTs used, an interrupt entry folded in', () => {
  const agc = new Agc();
  const rope = new Uint16Array(36 * 1024);
  rope[2 * 1024 + 0o40] = 0o14040;
  agc.loadRope(rope);
  agc.reset();
  assert.equal(agc.step(), 3);           // DOWNRUPT entry (2) folded with the first handler instruction, TCF . (1)
  assert.equal(agc.lastEntry, 0o4040);
  assert.equal(agc.cpu.entered, false);
  assert.equal(agc.cpu.z, 0o4040);
  assert.equal(agc.mct, 3);
  assert.equal(agc.timers.cycle, 3);
  assert.equal(agc.step(), 1);
  assert.equal(agc.lastEntry, 0);
  assert.equal(agc.runMcts(1000), 1000);
  assert.equal(agc.mct, 1004);
});

test('setPro drives channel 032 bit 14 low while the key is down', () => {
  const agc = new Agc();
  assert.equal(agc.channels.read(0o32) & 0o20000, 0o20000);
  agc.setPro(true);
  assert.equal(agc.channels.read(0o32) & 0o20000, 0);
  assert.equal(agc.channels.read(0o32), 0o57777);
  agc.setPro(false);
  assert.equal(agc.channels.read(0o32), 0o77777);
  assert.equal(agc.cpu.pendingRupts.has(RUPT.HAND), false);   // PRO raises no interrupt
});

test('pressKey puts the code on channel 015 and requests KEYRUPT1 only', () => {
  const agc = new Agc();
  agc.cpu.pendingRupts.clear();
  agc.pressKey(0o34);
  assert.equal(agc.channels.read(0o15), 0o34);
  assert.deepEqual([...agc.cpu.pendingRupts], [RUPT.KEY1]);
});

// Host inputs change at any MCT, not only between instructions. An instruction takes effect on its last MCT
// (yaAGC too: in Validation's PRONWAIT loop the oracle's READ 032 sees a PRO press made on its second MCT).
test('schedule applies an input at its MCT: a READ sees a change made during its own last MCT', () => {
  const run = (at) => {
    const agc = new Agc();
    const rope = new Uint16Array(36 * 1024);
    rope.set([0o6, 0o32, 0o14042], 2 * 1024 + 0o40);   // EXTEND; READ 032; TCF .
    agc.loadRope(rope);
    agc.reset();
    agc.schedule(at, () => agc.setPro(true));
    assert.equal(agc.step(), 3);   // DOWNRUPT entry + EXTEND: MCTs 0-2
    assert.equal(agc.step(), 2);   // READ 032: MCTs 3 and 4
    return agc.memory.erasable[0] & 0o20000;
  };
  assert.equal(run(3), 0);         // during the READ's first MCT
  assert.equal(run(4), 0);         // during its last MCT
  assert.equal(run(5), 0o20000);   // after it
});

test('schedule runs inputs in MCT order, and ones already due before the next instruction', () => {
  const agc = new Agc();
  const rope = new Uint16Array(36 * 1024);
  rope[2 * 1024 + 0o40] = 0o14040;   // TCF .
  agc.loadRope(rope);
  agc.reset();
  const seen = [];
  agc.schedule(7, () => seen.push([7, agc.timers.cycle]));
  agc.schedule(0, () => seen.push([0, agc.timers.cycle]));
  agc.schedule(7, () => seen.push(['7b', agc.timers.cycle]));
  agc.runMcts(10);
  assert.deepEqual(seen, [[0, 0], [7, 7], ['7b', 7]]);
});
