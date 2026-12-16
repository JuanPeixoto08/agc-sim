import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBin, toBin } from '../src/core/binfile.js';
import { refPath, skipUnlessRef } from './helpers.js';

test('roundtrip', () => {
  const r = new Uint16Array(36 * 1024);
  for (let i = 0; i < r.length; i++) r[i] = Math.floor(Math.random() * 0o100000);
  const bytes = toBin(r);
  assert.equal(bytes.length, 73728);
  assert.deepEqual(parseBin(bytes), r);
});

test('bank order: logical bank 2 is first in the file', () => {
  const r = new Uint16Array(36 * 1024);
  r[2 * 1024] = 0o00004;
  r[0] = 0o77777;
  const b = toBin(r);
  assert.deepEqual([b[0], b[1]], [0x00, 0x08]);
  assert.deepEqual([b[4096], b[4097]], [0xff, 0xfe]); // bank 0 is third
});

test('short file is allowed; odd length and oversize are errors', () => {
  const r = parseBin(new Uint8Array(2048));
  assert.equal(r.length, 36 * 1024);
  assert.throws(() => parseBin(new Uint8Array(3)));
  assert.throws(() => parseBin(new Uint8Array(73728 + 2048)));
});

test('validation bin', (t) => {
  if (skipUnlessRef(t, 'build/val/Validation.agc.bin')) return;
  const rope = parseBin(new Uint8Array(readFileSync(refPath('build/val/Validation.agc.bin'))));
  assert.equal(rope[2 * 1024 + 0], 0o00004); // INHINT
  assert.equal(rope[2 * 1024 + 1] >> 12, 3); // CA opcode
});

test('luminary bin size and byte-exact roundtrip', (t) => {
  if (skipUnlessRef(t, 'build/lum/MAIN.agc.bin')) return;
  const x = new Uint8Array(readFileSync(refPath('build/lum/MAIN.agc.bin')));
  assert.equal(x.length, 73728);
  assert.deepEqual(toBin(parseBin(x)), x);
});
