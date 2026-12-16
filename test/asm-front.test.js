import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loadSource } from '../src/asm/source.js';
import { evalExpr, parseDecimalConstant } from '../src/asm/expr.js';
import { OPCODES } from '../src/asm/opcodes.js';
import { refPath } from './helpers.js';

const mem = (files) => (name) => {
  if (!(name in files)) throw new Error(`no such file ${name}`);
  return files[name];
};

test('crlf and tabs', () => {
  const a = loadSource('A.agc', mem({ 'A.agc': '\tCA\tO37774\t# x\r\nLBL\tTCF\tLBL\r\n' }));
  const b = loadSource('A.agc', mem({ 'A.agc': '    CA   O37774   # x\nLBL TCF LBL\n' }));
  assert.deepEqual(a, b);
  assert.equal(a.length, 2);
  assert.deepEqual(a[0], { file: 'A.agc', lineNo: 1, label: '', op: 'CA', operand: 'O37774', comment: 'x' });
  assert.deepEqual(a[1], { file: 'A.agc', lineNo: 2, label: 'LBL', op: 'TCF', operand: 'LBL', comment: '' });
});

test('comments, blank and label-only lines', () => {
  const l = loadSource('A.agc', mem({ 'A.agc': '# full comment\n\nONLY\n\tTC\tQ\n' }));
  assert.equal(l[0].op, '');
  assert.equal(l[0].comment, 'full comment');
  assert.equal(l[1].op, '');
  assert.equal(l[2].label, 'ONLY');
  assert.equal(l[2].op, '');
  assert.equal(l[3].label, '');
});

test('include', () => {
  const files = { 'A.agc': '\tINHINT\n$B.agc\t# pulled in\n\tRELINT\n', 'B.agc': 'X\tOCT\t5\n' };
  const l = loadSource('A.agc', mem(files));
  assert.deepEqual(l.map((x) => [x.file, x.lineNo, x.op]), [
    ['A.agc', 1, 'INHINT'], ['B.agc', 1, 'OCT'], ['A.agc', 3, 'RELINT'],
  ]);
  assert.equal(l[1].label, 'X');
});

test('missing include is an error line', () => {
  const l = loadSource('A.agc', mem({ 'A.agc': '$Nope.agc\n\tRELINT\n' }));
  assert.equal(l.length, 2);
  assert.match(l[0].error, /Nope\.agc/);
  assert.equal(l[0].file, 'A.agc');
  assert.equal(l[0].lineNo, 1);
  assert.equal(l[1].error, undefined);
});

test('self-including file does not loop', () => {
  const l = loadSource('A.agc', mem({ 'A.agc': '$A.agc\n' }));
  assert.match(l[0].error, /A\.agc/);
});

test('expressions', () => {
  const syms = new Map([['LBL', 0o2000], ['MAXP-1', 0o37776], ['S+1', 1], ['-1CHK', 0o7565]]);
  assert.deepEqual(evalExpr('10D', syms, 0), { value: 10 });
  assert.deepEqual(evalExpr('17', syms, 0), { value: 0o17 });
  assert.deepEqual(evalExpr('19', syms, 0), { value: 19 });
  assert.deepEqual(evalExpr('LBL +3', syms, 0), { value: 0o2003 });
  assert.deepEqual(evalExpr('LBL 3', syms, 0), { value: 0o2003 });
  assert.deepEqual(evalExpr('LBL -1', syms, 0), { value: 0o1777 });
  assert.deepEqual(evalExpr('-1', syms, 0o4100), { value: 0o4077 });
  assert.deepEqual(evalExpr('+2', syms, 0o4100), { value: 0o4102 });
  assert.deepEqual(evalExpr('MAXP-1', syms, 0), { value: 0o37776 });
  assert.deepEqual(evalExpr('S+1', syms, 0), { value: 1 });
  assert.deepEqual(evalExpr('-1CHK', syms, 0o4100), { value: 0o7565 });
  assert.deepEqual(evalExpr('LBL +10D', syms, 0), { value: 0o2012 });
});

test('symbols containing + or - are never split', () => {
  const syms = new Map([['MAXP', 0o37777], ['LBL', 0o2000]]);
  const r = evalExpr('MAXP-1', syms, 0);
  assert.equal(r.unknown, 'MAXP-1');
  assert.match(r.error, /MAXP-1/);
  const r2 = evalExpr('LBL+3', syms, 0);
  assert.equal(r2.unknown, 'LBL+3');
  assert.ok(r2.error);
});

test('read errors are distinct from not found', () => {
  const files = { 'A.agc': '$B.agc\n' };
  const rd = (n) => {
    if (n in files) return files[n];
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
  };
  const l = loadSource('A.agc', rd);
  assert.match(l[0].error, /Cannot read include file "B\.agc".*permission denied/);
});

test('unknown symbol', () => {
  const r = evalExpr('NOSUCH +1', new Map(), 0);
  assert.match(r.error, /NOSUCH/);
  assert.equal(r.unknown, 'NOSUCH');
  assert.match(evalExpr('FOO', new Map(), 0).error, /Unknown symbol "FOO"/);
  assert.equal(evalExpr('A B', new Map(), 0).unknown, 'A');
  assert.ok(evalExpr('LBL +3 4', new Map([['LBL', 1]]), 0).error);
});

test('decimal constants', () => {
  assert.deepEqual(parseDecimalConstant('5').words, [5]);
  assert.deepEqual(parseDecimalConstant('-5').words, [0o77772]);
  assert.deepEqual(parseDecimalConstant('-0').words, [0o77777]);
  assert.deepEqual(parseDecimalConstant('-0', true).words, [0o77777, 0o77777]);
  assert.deepEqual(parseDecimalConstant('21911761 B-28', true).words, [0o02471, 0o14321]);
  assert.deepEqual(parseDecimalConstant('.5 B0').words, [0o20000]);
  assert.ok(parseDecimalConstant('abc').error);
  assert.match(parseDecimalConstant('99999').error, /out of range/);
  assert.match(parseDecimalConstant('268435456', true).error, /out of range/);
  assert.deepEqual(parseDecimalConstant('16383').words, [0o37777]);
});

test('opcode table shape', () => {
  assert.deepEqual(OPCODES.CA, { kind: 'basic', code: 0o30000, addrBits: 12 });
  assert.equal(OPCODES.DXCH.kPlus1, true);
  assert.equal(OPCODES.WRITE.kind, 'extra');
  assert.equal(OPCODES.INHINT.code, 0o4);
  assert.equal(OPCODES.SETLOC.kind, 'directive');
  for (const m of ['TC', 'CCS', 'TCF', 'DAS', 'LXCH', 'INCR', 'ADS', 'CA', 'CS', 'INDEX', 'DXCH', 'TS', 'XCH', 'AD', 'MASK',
    'READ', 'WRITE', 'RAND', 'WAND', 'ROR', 'WOR', 'RXOR', 'EDRUPT', 'DV', 'BZF', 'MSU', 'QXCH', 'AUG', 'DIM', 'DCA', 'DCS',
    'SU', 'BZMF', 'MP', 'XXALQ', 'XLQ', 'RETURN', 'RELINT', 'INHINT', 'EXTEND', 'NOOP', 'COM', 'DOUBLE', 'DDOUBL', 'ZL',
    'ZQ', 'OVSK', 'TCAA', 'DTCF', 'DTCB', 'RESUME', 'SQUARE', 'DCOM',
    'SETLOC', 'BANK', 'BLOCK', 'EQUALS', '=', 'ERASE', 'DEC', '2DEC', 'OCT', 'ADRES', 'CADR', 'GENADR', 'FCADR', '2FCADR',
    'EBANK=', 'SBANK=', 'COUNT']) {
    assert.ok(OPCODES[m], `missing ${m}`);
  }
});

const valDir = refPath('build', 'val');
const haveVal = existsSync(`${valDir}/Validation.agc`);
const readFromRefVal = (name) => readFileSync(`${valDir}/${name}`, 'utf8');

test('parses all of Validation', { skip: haveVal ? false : `reference missing: ${valDir}` }, () => {
  const lines = loadSource('Validation.agc', readFromRefVal);
  assert.ok(lines.length > 5000);
  assert.deepEqual(lines.filter((l) => l.error), []);
  const bad = lines.filter((l) => l.op !== '' && !(l.op in OPCODES));
  assert.deepEqual(bad.map((l) => `${l.file}:${l.lineNo} ${l.op}`), []);
});

test('decimal constants match yaYUL', { skip: haveVal ? false : `reference missing: ${valDir}` }, () => {
  const src = loadSource('Validation.agc', readFromRefVal).filter((l) => l.op === 'DEC' || l.op === '2DEC');
  const lst = readFileSync(`${valDir}/Validation.agc.lst`, 'utf8').split('\n');
  const expected = [];
  for (const row of lst) {
    const m = /^\d{6},\d{6}:\s+(?:\d\d,)?[0-7]{4}\s+((?:[0-7]{5}\s+){1,2})(?:\S+\s+)?(2?DEC)\s/.exec(row);
    if (m) expected.push({ op: m[2], words: m[1].trim().split(/\s+/).map((w) => parseInt(w, 8)) });
  }
  assert.ok(expected.length >= 20);
  assert.equal(src.length, expected.length);
  src.forEach((l, i) => {
    const r = parseDecimalConstant(l.operand, l.op === '2DEC');
    assert.equal(r.error, undefined, `${l.file}:${l.lineNo}`);
    assert.equal(l.op, expected[i].op);
    assert.deepEqual(r.words, expected[i].words, `${l.file}:${l.lineNo} DEC ${l.operand}`);
  });
});
