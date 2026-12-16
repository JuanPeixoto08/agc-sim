import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agc } from '../src/core/agc.js';
import { Runner } from '../src/runner.js';

const ropeWith = (words, at = 0o4000) => {
  const rope = new Uint16Array(36 * 1024);
  rope[2 * 1024 + 0o40] = 0o50017;   // DOWNRUPT is pending at power-on: RESUME straight away
  words.forEach((w, i) => { rope[2 * 1024 + (at - 0o4000) + i] = w; });
  return rope;
};
const clock = () => { const c = { t: 0, now: () => c.t }; return c; };
const make = (words, opts = {}) => {
  const agc = new Agc();
  agc.loadRope(ropeWith(words));
  const c = clock();
  const runner = new Runner(agc, { now: c.now, ...opts });
  runner.reset();
  return { agc, runner, c };
};
const SELF_LOOP = [0o14000];   // TCF 4000

test('runaway program yields', () => {
  const { runner, c } = make(SELF_LOOP);
  runner.speed = 1000;
  runner.start();
  c.t += 1000;
  const began = performance.now();
  const ran = runner.tick();
  assert.ok(performance.now() - began < 100);
  assert.ok(ran > 0);
});

test('Infinity speed runs and returns', () => {
  const { runner, c } = make(SELF_LOOP);
  runner.speed = Infinity;
  runner.start();
  const began = performance.now();
  assert.ok(runner.tick() > 0);
  assert.ok(performance.now() - began < 100);
});

test('real-time pacing: 1000 ms is 85333 MCT', () => {
  const { runner, c } = make(SELF_LOOP);
  runner.start();
  c.t += 1000;
  assert.ok(Math.abs(runner.tick() - 85333) <= 1);
});

test('overshoot is carried, so pacing stays exact over many ticks', () => {
  const { runner, agc, c } = make([0o30000 | 0o100, 0o14000]);
  runner.start();
  const before = agc.timers.cycle;
  for (let i = 0; i < 100; i++) { c.t += 10; runner.tick(); }
  assert.ok(Math.abs(agc.timers.cycle - before - 85333) <= 8);
});

test('paused tick does nothing; stepInstruction runs one instruction', () => {
  const { runner, agc, c } = make(SELF_LOOP);
  c.t += 1000;
  assert.equal(runner.tick(), 0);
  let fired = 0;
  runner.onState(() => fired++);
  const before = agc.timers.cycle;
  const used = runner.stepInstruction();
  assert.equal(agc.timers.cycle - before, used);
  assert.equal(fired, 1);
});

test('onState fires after a tick that ran something and after reset', () => {
  const { runner, c } = make(SELF_LOOP);
  let fired = 0;
  runner.onState(() => fired++);
  runner.start();
  runner.tick();           // no time elapsed
  assert.equal(fired, 0);
  c.t += 10;
  runner.tick();
  assert.equal(fired, 1);
  runner.reset();
  assert.equal(fired, 2);
});

test('channel log records a WRITE 10 with its MCT, as a snapshot', () => {
  // CA 4010 ; EXTEND ; WRITE 10 ; TCF 4003 ; data word at 4010
  const { runner, agc } = make([0o34010, 0o00006, 0o01010, 0o14003, 0, 0, 0, 0, 0o12345]);
  for (let i = 0; i < 20 && !runner.channelLog.some((e) => e.ch === 0o10); i++) runner.stepInstruction();
  const log = runner.channelLog;
  const hit = log.find((e) => e.ch === 0o10);
  assert.ok(hit);
  assert.equal(hit.value, 0o12345);
  assert.ok(hit.mct > 0 && hit.mct <= agc.timers.cycle);
  log.length = 0;
  assert.ok(runner.channelLog.length > 0);
});

test('channel log keeps the last 500, oldest first', () => {
  const { runner, agc } = make(SELF_LOOP);
  for (let i = 0; i < 700; i++) agc.channels.write(0o10, i + 1);
  const log = runner.channelLog;
  assert.equal(log.length, 500);
  assert.equal(log[0].value, 201);
  assert.equal(log[499].value, 700);
  runner.clearLog();
  assert.equal(runner.channelLog.length, 0);
});

test('reset mid-run: Z back at 4000, TIME1 zero, DSKY blank, log empty', () => {
  // INCR 0100 ; TCF 4000
  const { runner, agc } = make([0o24100, 0o14000]);
  const dsky = runner.dsky;
  agc.channels.write(0o10, (0o13 << 11) | (0o25 << 5) | 0o25);   // PROG digits
  for (let i = 0; i < 200; i++) runner.stepInstruction();
  assert.ok(agc.memory.erasable[0o100] > 0);
  assert.ok(dsky.state.prog.some((d) => d !== null));
  assert.ok(runner.channelLog.length > 0);
  runner.reset();
  assert.equal(agc.cpu.z, 0o4000);
  assert.equal(agc.memory.erasable[0o24], 0);
  assert.equal(agc.memory.erasable[0o100], 0);
  assert.ok(dsky.state.prog.every((d) => d === null));
  assert.equal(runner.channelLog.length, 0);
});

test('channel log leaves out the superbank register and downlink telemetry, which Luminary writes constantly', async () => {
  const { Agc } = await import('../src/core/agc.js');
  const { Runner } = await import('../src/runner.js');
  const agc = new Agc();
  const runner = new Runner(agc);
  for (const ch of [0o07, 0o34, 0o35, 0o10, 0o11]) agc.channels.write(ch, 1);
  assert.deepEqual(runner.channelLog.map((e) => e.ch), [0o10, 0o11]);
});
