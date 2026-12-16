import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disassemble } from '../src/core/disasm.js';

test('implied forms use their names', () => {
  assert.equal(disassemble(0o00006), 'EXTEND');
  assert.equal(disassemble(0o54000), 'OVSK');
  assert.equal(disassemble(0o00002), 'RETURN');
  assert.equal(disassemble(0o50017), 'RESUME');
  assert.equal(disassemble(0o22007), 'ZL');
  assert.equal(disassemble(0o22007, { extend: true }), 'ZQ');
  assert.equal(disassemble(0o70000, { extend: true }), 'SQUARE');
});

test('operands print in octal without a prefix', () => {
  assert.equal(disassemble(0o31234), 'CA 1234');
  assert.equal(disassemble(0o14005), 'TCF 4005');
  assert.equal(disassemble(0o10005), 'CCS 0005');
  assert.equal(disassemble(0o00000 | 0o4000), 'TC 4000');
  assert.equal(disassemble(0o01010, { extend: true }), 'WRITE 10');
  assert.equal(disassemble(0o50123, { extend: true }), 'INDEX 0123');
  assert.equal(disassemble(0o12005, { extend: true }), 'BZF 2005');
});

test('K+1 forms show K', () => {
  assert.equal(disassemble(0o52101), 'DXCH 0100');
  assert.equal(disassemble(0o20101), 'DAS 0100');
  assert.equal(disassemble(0o30101, { extend: true }), 'DCA 0100');
  assert.equal(disassemble(0o40101, { extend: true }), 'DCS 0100');
});

test('NOOP depends on the location', () => {
  assert.equal(disassemble(0o30000, { address: 0o100 }), 'NOOP');
  assert.equal(disassemble(0o30000, { address: 0o4000 }), 'CA 0000');
  assert.equal(disassemble(0o14001, { address: 0o4000 }), 'NOOP');
  assert.equal(disassemble(0o14005, { address: 0o4000 }), 'TCF 4005');
});
