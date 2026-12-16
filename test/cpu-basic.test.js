import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machine } from './helpers.js';
import { overflowOf } from '../src/core/word.js';

const A = 0, L = 1, Q = 2;
const reg = (m, a) => m.mem.erasable[a];
const run = (m, n) => { const out = []; for (let i = 0; i < n; i++) out.push(m.cpu.step()); return out; };

test('TC sets Q to the return address and jumps in 1 MCT', () => {
  const m = machine([0o4100]);
  assert.equal(m.cpu.step(), 1);
  assert.equal(m.cpu.z, 0o4100);
  assert.equal(reg(m, Q), 0o4001);
});

test('RETURN: first step jumps to 2 leaving Q, then Q executes as TC', () => {
  const m = machine([0o4100, 0, 0, 0], { fixed: { 0o4100: 0o2 } });
  m.cpu.step();                      // TC 04100
  assert.equal(reg(m, Q), 0o4001);
  assert.equal(m.cpu.step(), 1);     // RETURN
  assert.equal(m.cpu.z, 2);
  assert.equal(reg(m, Q), 0o4001);   // doc 3.4: Q not written by TC Q itself
  // Word in Q (04001) is fetched from address 2 and executed as a TC to 04001.
  m.mem.erasable[Q] = 0o4001;        // the real return word, as the instruction 04001 = TC 04001
  assert.equal(m.cpu.step(), 1);
  assert.equal(m.cpu.z, 0o4001);
  assert.equal(reg(m, Q), 3);
});

test('XLQ and XXALQ execute L and A as instructions', () => {
  let m = machine([0o1], { erasable: { [L]: 0o4200 } });
  m.cpu.step();                      // TC L: Q = 04001, fetch L
  assert.equal(m.cpu.z, 1);
  assert.equal(reg(m, Q), 0o4001);
  m.cpu.step();                      // L as TC 04200
  assert.equal(m.cpu.z, 0o4200);
  assert.equal(reg(m, Q), 2);

  m = machine([0o0], { erasable: { [A]: 0o4300 } });
  m.cpu.step();
  assert.equal(m.cpu.z, 0);
  assert.equal(reg(m, Q), 0o4001);
  m.cpu.step();
  assert.equal(m.cpu.z, 0o4300);
});

test('TCF leaves Q alone', () => {
  const m = machine([0o12100]);
  assert.equal(m.cpu.step(), 1);
  assert.equal(m.cpu.z, 0o2100);
  assert.equal(reg(m, Q), 0);
});

test('CCS four-way branch', () => {
  const cases = [[5, 4, 0o4001, 0], [0, 0, 0o4002, 0], [0o77772, 4, 0o4003, 0], [0o77777, 0, 0o4004, 0]];
  for (const [k, a, z] of cases) {
    const m = machine([0o10100], { erasable: { 0o100: k } });
    assert.equal(m.cpu.step(), 2);
    assert.equal(reg(m, A), a, `A for K=${k.toString(8)}`);
    assert.equal(m.cpu.z, z, `Z for K=${k.toString(8)}`);
  }
});

test('CA and CS sign-extend into A', () => {
  let m = machine([0o30100, 0o40100], { erasable: { 0o100: 0o40000 } });
  assert.equal(m.cpu.step(), 2);
  assert.equal(reg(m, A), 0o140000);
  m.cpu.step();
  assert.equal(reg(m, A), 0o37777);
  m = machine([0o40100], { erasable: { 0o100: 0 } });
  m.cpu.step();
  assert.equal(reg(m, A), 0o177777);  // CS of +0 is -0 in 16 bits
});

test('AD overflow sets A to 040000 with overflow indicator +1', () => {
  const m = machine([0o30100, 0o60101], { erasable: { 0o100: 0o37777, 0o101: 1 } });
  run(m, 2);
  assert.equal(reg(m, A), 0o040000);
  assert.equal(overflowOf(reg(m, A)), 1);
});

test('TS variants', () => {
  // no overflow: stores, no skip
  let m = machine([0o30100, 0o54101], { erasable: { 0o100: 5 } });
  run(m, 2);
  assert.equal(reg(m, 0o101), 5);
  assert.equal(reg(m, A), 5);
  assert.equal(m.cpu.z, 0o4002);
  // positive overflow
  m = machine([0o30100, 0o60100, 0o54101], { erasable: { 0o100: 0o37777 } });
  run(m, 3);
  assert.equal(reg(m, 0o101), 0o37776);
  assert.equal(reg(m, A), 1);
  assert.equal(m.cpu.z, 0o4004);
  // negative overflow
  m = machine([0o30100, 0o60100, 0o54101], { erasable: { 0o100: 0o40000 } });
  run(m, 3);
  assert.equal(reg(m, A), 0o177776);
  assert.equal(m.cpu.z, 0o4004);
  // OVSK only skips
  m = machine([0o30100, 0o60100, 0o54000], { erasable: { 0o100: 0o37777 } });
  run(m, 3);
  assert.equal(reg(m, A), 0o077776);
  assert.equal(overflowOf(reg(m, A)), 1);
  assert.equal(m.cpu.z, 0o4004);
});

test('TS stores the overflow-corrected value', () => {
  const m = machine([0o30100, 0o60100, 0o54101], { erasable: { 0o100: 0o37777 } });
  run(m, 3);
  // 037777 + 037777 = 077776 (positive overflow); corrected = 037776.
  assert.equal(reg(m, 0o101), 0o37776);
});

test('XCH, LXCH and DXCH', () => {
  let m = machine([0o30100, 0o56101], { erasable: { 0o100: 7, 0o101: 9 } });
  run(m, 2);
  assert.equal(reg(m, A), 9);
  assert.equal(reg(m, 0o101), 7);
  m = machine([0o30100, 0o22101], { erasable: { 0o100: 7, 0o101: 9 } });
  run(m, 2);
  assert.equal(reg(m, L), 9);
  assert.equal(reg(m, 0o101), 0);
  // DXCH K: field is K+1; A,L <-> K,K+1
  m = machine([0o52101], { erasable: { 0o100: 0o11, 0o101: 0o22, [A]: 1, [L]: 2 } });
  assert.equal(m.cpu.step(), 3);
  assert.equal(reg(m, A), 0o11);
  assert.equal(reg(m, L), 0o22);
  assert.equal(reg(m, 0o100), 1);
  assert.equal(reg(m, 0o101), 2);
});

test('DAS adds double precision and leaves overflow indicator in A, L = +0', () => {
  let m = machine([0o20101], { erasable: { 0o100: 1, 0o101: 0o10, [A]: 2, [L]: 0o20 } });
  assert.equal(m.cpu.step(), 3);
  assert.equal(reg(m, 0o100), 3);
  assert.equal(reg(m, 0o101), 0o30);
  assert.equal(reg(m, A), 0);
  assert.equal(reg(m, L), 0);
  // positive overflow of the MSW
  m = machine([0o20101], { erasable: { 0o100: 0o37777, 0o101: 0, [A]: 1, [L]: 0 } });
  m.cpu.step();
  assert.equal(reg(m, A), 1);
  assert.equal(reg(m, L), 0);
  assert.equal(reg(m, 0o100), 0);
  // negative overflow
  m = machine([0o20101], { erasable: { 0o100: 0o40000, 0o101: 0, [A]: 0o140000, [L]: 0 } });
  m.cpu.step();
  assert.equal(reg(m, A), 0o177776);
});

test('INCR, ADS, MASK', () => {
  let m = machine([0o24100], { erasable: { 0o100: 0o77777 } });
  assert.equal(m.cpu.step(), 2);
  assert.equal(reg(m, 0o100), 1);          // -0 + 1 = +1
  m = machine([0o24100], { erasable: { 0o100: 0o37777 } });
  m.cpu.step();
  assert.equal(reg(m, 0o100), 0);          // 037777 + 1 wraps to +0
  m = machine([0o30100, 0o26101], { erasable: { 0o100: 3, 0o101: 4 } });
  run(m, 2);
  assert.equal(reg(m, A), 7);
  assert.equal(reg(m, 0o101), 7);
  m = machine([0o30100, 0o70101], { erasable: { 0o100: 0o125252, 0o101: 0o07777 } });
  run(m, 2);
  assert.equal(reg(m, A), 0o125252 & 0o07777);
});

test('INDEX adds to the next instruction and accumulates', () => {
  let m = machine([0o50102, 0o30100], { erasable: { 0o100: 11, 0o101: 22, 0o102: 1 } });
  assert.equal(m.cpu.step(), 2);
  m.cpu.step();
  assert.equal(reg(m, A), 22);             // CA 0100 + 1
  assert.equal(m.cpu.indexValue, 0);
});

test('INDEX accumulation: INDEX of an INDEX', () => {
  // INDEX 0102 (=1); INDEX 0103 becomes INDEX 0104 (0103+1); [0104] = 1 -> CA 0100 becomes CA 0101.
  const m = machine([0o50102, 0o50103, 0o30100],
    { erasable: { 0o100: 11, 0o101: 22, 0o102: 1, 0o103: 5, 0o104: 1 } });
  run(m, 3);
  assert.equal(reg(m, A), 22);
});

test('INHINT, RELINT, EXTEND', () => {
  const m = machine([0o4, 0o3, 0o6]);
  assert.equal(m.cpu.step(), 1);
  assert.equal(m.cpu.inhibit, true);
  assert.equal(reg(m, Q), 0);
  m.cpu.step();
  assert.equal(m.cpu.inhibit, false);
  assert.equal(m.cpu.step(), 1);
  assert.equal(m.cpu.extend, true);
  assert.equal(m.cpu.z, 0o4003);
});

test('implied-address forms', () => {
  // COM
  let m = machine([0o40000], { erasable: { [A]: 0o5 } });
  m.cpu.step();
  assert.equal(reg(m, A), 0o177772);
  // DOUBLE
  m = machine([0o60000], { erasable: { [A]: 0o5 } });
  m.cpu.step();
  assert.equal(reg(m, A), 0o12);
  // DDOUBL: A,L doubled
  m = machine([0o20001], { erasable: { [A]: 1, [L]: 0o10000 } });
  assert.equal(m.cpu.step(), 3);
  assert.equal(reg(m, A), 2);
  assert.equal(reg(m, L), 0o20000);
  // ZL
  m = machine([0o22007], { erasable: { [L]: 0o123 } });
  m.cpu.step();
  assert.equal(reg(m, L), 0);
  // NOOP (CA A)
  m = machine([0o30000], { erasable: { [A]: 0o321 } });
  assert.equal(m.cpu.step(), 2);
  assert.equal(reg(m, A), 0o321);
  assert.equal(m.cpu.z, 0o4001);
});

test('TCAA, DTCF and DTCB', () => {
  let m = machine([0o54005], { erasable: { [A]: 0o4200 } });
  assert.equal(m.cpu.step(), 2);
  assert.equal(m.cpu.z, 0o4200);
  // DTCF: FB <-> A and Z <-> L (jump to L in bank A)
  m = machine([0o52005], { erasable: { [A]: 0o10000, [L]: 0o2345 } });
  assert.equal(m.cpu.step(), 3);
  assert.equal(m.cpu.z, 0o2345);
  assert.equal(m.mem.erasable[4], 0o10000);
  assert.equal(reg(m, L), 0o4001);
  // DTCB: Z <-> A and BB <-> L
  m = machine([0o52006], { erasable: { [A]: 0o4400, [L]: 0o10003 } });
  m.cpu.step();
  assert.equal(m.cpu.z, 0o4400);
  assert.equal(m.mem.erasable[6], 0o10003);
  assert.equal(m.mem.erasable[4], 0o10000);
  assert.equal(m.mem.erasable[3], 0o1400);
});

test('RESUME executes BRUPT then continues at ZRUPT', () => {
  // BRUPT = CA 0100, ZRUPT = 04200
  const m = machine([0o50017], { erasable: { 0o15: 0o4200, 0o17: 0o30100, 0o100: 0o77 } });
  m.cpu.inIsr = true;
  assert.equal(m.cpu.step(), 2);
  assert.equal(m.cpu.inIsr, false);
  assert.equal(m.cpu.step(), 2);
  assert.equal(reg(m, A), 0o77);
  assert.equal(m.cpu.z, 0o4200);
});

test('reading an editing register writes it back', () => {
  let m = machine([0o30020, 0o30020], { erasable: { 0o20: 0b000000000000100 } });
  m.cpu.step();
  assert.equal(reg(m, A), 0b100);
  assert.equal(reg(m, 0o20), 0b10);
  m.cpu.step();
  assert.equal(reg(m, A), 0b10);
  assert.equal(reg(m, 0o20), 0b1);
  m = machine([0o70020], { erasable: { [A]: 0o7, 0o20: 0b100 } });
  m.cpu.step();
  assert.equal(reg(m, 0o20), 0b100);
  assert.equal(reg(m, A), 0b100 & 0o7);
});

test('bank register writes land at instruction end', () => {
  // TS FB (FB = 2000 -> bank 1); next instruction CA 02000 sees bank 1.
  const m = machine([0o30000, 0o54004, 0o32000]);
  m.mem.fixed[1 * 1024] = 0o1111;
  m.mem.fixed[0] = 0o2222;
  m.mem.erasable[0] = 0o2000;   // A (CA A is noop)
  run(m, 2);
  assert.equal(m.mem.erasable[4], 0o2000);
  m.cpu.step();
  assert.equal(reg(m, A), 0o1111);
});

test('instruction after TS FB uses old bank within the same instruction', () => {
  // XCH FB: A <- old FB (0), FB <- A, and no early bank switch.
  const m = machine([0o56004], { erasable: { [A]: 0o4000 } });
  m.cpu.step();
  assert.equal(reg(m, A), 0);
  assert.equal(m.mem.erasable[4], 0o4000);
  assert.equal(m.mem.erasable[6], 0o4000);
});

test('executing zeros does not throw', () => {
  const m = machine([]);
  for (let i = 0; i < 1000; i++) m.cpu.step();
});

test('reset state and exposed interrupt state', () => {
  const m = machine([]);
  assert.equal(m.cpu.inIsr, false);
  assert.equal(m.cpu.extend, false);
  assert.equal(m.cpu.indexValue, 0);
  assert.ok(m.cpu.pendingRupts instanceof Set);
  m.cpu.requestInterrupt(3);
  assert.ok(m.cpu.pendingRupts.has(3));
});

test('channels 1 and 2 map to L and Q', () => {
  const m = machine([], { erasable: { [L]: 0o100123, [Q]: 0o100456 } });
  assert.equal(m.cpu.readChannel(1), 0o100123);
  assert.equal(m.cpu.readChannel(2), 0o100456);
  m.cpu.writeChannel(1, 0o111);
  m.cpu.writeChannel(2, 0o222);
  assert.equal(reg(m, L), 0o111);
  assert.equal(reg(m, Q), 0o222);
  m.cpu.writeChannel(0o10, 0o12345);
  assert.equal(m.cpu.readChannel(0o10), 0o12345);
});

test('INCR overflow of a counter requests its interrupt', () => {
  const m = machine([0o24026, 0o24027, 0o24030], { erasable: { 0o26: 0o37777, 0o27: 0o37777, 0o30: 0o37777 } });
  m.cpu.inhibit = true;   // keep the requests pending: an interrupt would be taken at the next boundary
  run(m, 3);
  assert.deepEqual([...m.cpu.pendingRupts].sort(), [2, 3, 4]);
  assert.equal(reg(m, 0o26), 0);
});

test('CCS on A uses the 16-bit value', () => {
  let m = machine([0o10000], { erasable: { [A]: 0o40000 } });   // positive overflow counts as > 0
  m.cpu.step();
  assert.equal(m.cpu.z, 0o4001);
  m = machine([0o10000], { erasable: { [A]: 0o177776 } });      // -1: skip 2, A = +0
  m.cpu.step();
  assert.equal(m.cpu.z, 0o4003);
  assert.equal(reg(m, A), 0);
});

test('extracode INDEX keeps the extracode flag and indexes the next word', () => {
  const m = machine([0o6, 0o50102], { erasable: { 0o102: 1 } });
  run(m, 2);
  assert.equal(m.cpu.extend, true);
  assert.equal(m.cpu.indexValue, 1);
});

test('extracode INDEX 036 is RESUME (yaAGC quirk, doc 9.1)', () => {
  const m = machine([0o6, 0o50036], { erasable: { 0o15: 0o4200, 0o17: 0o30100, 0o100: 0o77 } });
  m.cpu.inIsr = true;
  run(m, 2);
  assert.equal(m.cpu.inIsr, false);
  assert.equal(m.cpu.extend, false);
  assert.equal(m.cpu.z, 0o4177);
  m.cpu.step();
  assert.equal(reg(m, A), 0o77);
  assert.equal(m.cpu.z, 0o4200);
});

test('DAS 01403 with EB = 0: the window aliases EB (low word) and Q (high word); EB write is deferred (seed 3825)', () => {
  const m = machine([0o20000 | 0o1403], { erasable: { [A]: 0o21403, [L]: 0o1400, [Q]: 0o4140 } });
  m.cpu.step();
  assert.equal(reg(m, Q), 0o25543);      // Q = 04140 + 021403, read before EB moved
  assert.equal(reg(m, 3), 0o1400);       // EB = the low word
  assert.equal(reg(m, 6) & 7, 3);        // BB follows
});
