import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../src/core/memory.js';
import { Channels } from '../src/core/channels.js';

function make() {
  const channels = new Channels();
  const mem = new Memory(channels);
  return { channels, mem };
}

test('channels: store, listeners, unsubscribe, reset', () => {
  const c = new Channels();
  const seen = [];
  const off = c.onWrite((ch, v) => seen.push([ch, v]));
  c.write(0o10, 0o177777);
  assert.equal(c.read(0o10), 0o77777);
  assert.deepEqual(seen, [[0o10, 0o77777]]);
  off();
  c.write(0o10, 1);
  assert.equal(seen.length, 1);
  c.reset();
  assert.equal(c.read(0o10), 0);
});

test('eb/fb/bb coupling', () => {
  const { mem } = make();
  mem.write(3, 0o3400);
  assert.equal(mem.read(6) & 7, 7);
  assert.equal(mem.read(3), 0o3400);
  mem.write(4, 0o54000);
  assert.equal(mem.read(6), 0o54007);
  mem.write(6, 0o30002);
  assert.equal(mem.read(4), 0o30000);
  assert.equal(mem.read(3), 0o1000);
  // junk bits are masked
  mem.write(3, 0o77777);
  assert.equal(mem.read(3), 0o3400);
});

test('switched erasable', () => {
  const { mem } = make();
  mem.write(3, 3 << 8);
  mem.write(0o1400, 0o1234);
  assert.equal(mem.erasable[3 * 256], 0o1234);
  assert.equal(mem.read(0o1400), 0o1234);
  mem.write(3, 5 << 8);
  mem.write(0o0100, 0o4321);
  assert.equal(mem.erasable[0o100], 0o4321);
  mem.write(0o1000, 0o111);
  assert.equal(mem.erasable[2 * 256], 0o111);
});

test('switched fixed', () => {
  const { mem } = make();
  const rope = new Uint16Array(36 * 1024);
  rope[5 * 1024] = 0o12345;
  rope[2 * 1024] = 0o22222;
  rope[3 * 1024 + 7] = 0o33333;
  rope[2 * 1024 + 0o1777] = 0o11111;
  mem.loadRope(rope);
  mem.write(4, 5 << 10);
  assert.equal(mem.read(0o2000), 0o12345);
  assert.equal(mem.read(0o4000), 0o22222);
  assert.equal(mem.read(0o5777), 0o11111);
  assert.equal(mem.read(0o6007), 0o33333);
  assert.equal(mem.readFixed(5, 0), 0o12345);
});

test('superbank', () => {
  const { mem, channels } = make();
  const rope = new Uint16Array(36 * 1024);
  rope[0o30 * 1024] = 0o111;
  rope[0o40 * 1024 + 3] = 0o777;
  rope[0o20 * 1024] = 0o555;
  mem.loadRope(rope);
  mem.write(4, 0o30 << 10);
  assert.equal(mem.read(0o2000), 0o111);
  assert.equal(mem.read(0o2003), 0);
  channels.write(7, 0o100);
  assert.equal(mem.read(0o2000), 0);
  assert.equal(mem.read(0o2003), 0o777);
  // banks below 030 are unaffected by the superbank bit
  mem.write(4, 0o20 << 10);
  assert.equal(mem.read(0o2000), 0o555);
  // banks 44-47 are not in a 36-bank rope and read as 0
  mem.write(4, 0o34 << 10);
  assert.equal(mem.read(0o2000), 0);
});

test('ZERO register', () => {
  const { mem } = make();
  mem.write(7, 5);
  assert.equal(mem.read(7), 0);
});

test('register widths: A, L, Q are 16 bits, others 15', () => {
  const { mem } = make();
  for (const a of [0, 1, 2]) {
    mem.write(a, 0o177777);
    assert.equal(mem.read(a), 0o177777);
  }
  mem.write(5, 0o177777);
  assert.equal(mem.read(5), 0o77777);
  mem.write(0o61, 0o177777);
  assert.equal(mem.read(0o61), 0o77777);
});

test('editing registers', () => {
  const { mem } = make();
  mem.write(0o20, 0o00001);
  assert.equal(mem.read(0o20), 0o40000);
  mem.write(0o21, 0o40000);
  assert.equal(mem.read(0o21), 0o60000);
  mem.write(0o22, 0o40000);
  assert.equal(mem.read(0o22), 0o00001);
  mem.write(0o23, 0o77777);
  assert.equal(mem.read(0o23), 0o177);
  mem.write(0o23, 0o40200);
  assert.equal(mem.read(0o23), 1); // bit 15 dropped, bit 8 -> bit 1
  // reads are side-effect free
  assert.equal(mem.read(0o23), mem.read(0o23));
});

test('fixed is read-only and unprogrammed reads 0', () => {
  const { mem } = make();
  assert.equal(mem.read(0o4000), 0);
  mem.write(0o4000, 0o1234);
  assert.equal(mem.read(0o4000), 0);
  mem.write(0o2000, 0o1234);
  assert.equal(mem.read(0o2000), 0);
});

test('reset clears erasable but keeps the rope', () => {
  const { mem } = make();
  const rope = new Uint16Array(36 * 1024);
  rope[2 * 1024] = 4;
  mem.loadRope(rope);
  mem.write(0o100, 7);
  mem.reset();
  assert.equal(mem.read(0o100), 0);
  assert.equal(mem.read(0o4000), 4);
});
