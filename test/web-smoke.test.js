import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Controller, DEFAULT_PROGRAM, decodeLogEntries, parseExamplesIndex, mergeGutterMarks } from '../web/controller.js';
import { skipUnlessRef, assertAlarmSafe } from './helpers.js';

const clock = () => { const c = { t: 0, now: () => c.t }; return c; };
const make = () => {
  const c = clock();
  return { c, ctl: new Controller({ now: c.now }) };
};
const advance = (c, ctl, ms, step = 16) => {
  for (let t = 0; t < ms; t += step) { c.t += step; ctl.tick(); }
};

// Bare metal: PROG 11 at start, and a KEYRUPT handler that shows the raw keycode in R1's last digit.
const KEY_PROGRAM = `# test program
A		EQUALS	0
ARUPT		EQUALS	10
NEWJOB		EQUALS	67
		SETLOC	4000
		INHINT
		TCF	START
		SETLOC	4024
		TCF	KEYRUPT
		SETLOC	4040
		RESUME
		SETLOC	4100
START		RELINT
		CA	NEWJOB
		TCF	START
KEYRUPT		XCH	ARUPT
		EXTEND
		READ	15
		MASK	LOW5
		AD	ROWR1
		EXTEND
		WRITE	10
		XCH	ARUPT
		RESUME
LOW5		OCT	37
ROWR1		OCT	36000
`;

test('default program assembles cleanly', () => {
  const { ctl } = make();
  const r = ctl.assemble(DEFAULT_PROGRAM);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test('default program lights PROG 11 and T3RUPT fires periodically', () => {
  const { c, ctl } = make();
  assert.equal(ctl.assemble(DEFAULT_PROGRAM).ok, true);
  assert.equal(ctl.running, false, 'stays paused after assemble');
  ctl.run();
  let t3 = 0;
  const step = ctl.agc.step.bind(ctl.agc);
  ctl.agc.step = () => { const used = step(); if (ctl.agc.lastEntry === 0o4014) t3++; return used; };
  advance(c, ctl, 1000, 4);   // 1 s of emulated time at 1x
  assert.deepEqual(ctl.dskyState.prog, [1, 1]);
  assert.match(ctl.decodedLog().join('\n'), /PROG 11/);
  assert.ok(t3 >= 20, `T3RUPT entries seen: ${t3}`);
});

test('a DSKY key press cannot crash the default program (every vector is filled)', () => {
  const { c, ctl } = make();
  assert.equal(ctl.assemble(DEFAULT_PROGRAM).ok, true);
  ctl.run();
  advance(c, ctl, 100);
  ctl.press('VERB');
  ctl.pro(true);
  advance(c, ctl, 500);
  ctl.pro(false);
  assert.deepEqual(ctl.dskyState.prog, [1, 1]);
  const z = ctl.agc.cpu.z;
  assert.ok(z >= 0o4000 && z < 0o4200, `Z = ${z.toString(8)}`);
});

test('default program is alarm-safe on yaAGC (no GOJAM with Rupt Lock etc. enabled)', (t) => {
  if (skipUnlessRef(t, 'build/yaYUL.exe') || skipUnlessRef(t, 'build/oracle.exe')) return;
  assertAlarmSafe(DEFAULT_PROGRAM);
});

test('key press goes through channel 015 and shows in the DSKY and decoded log', () => {
  const { c, ctl } = make();
  assert.equal(ctl.assemble(KEY_PROGRAM).ok, true);
  ctl.run();
  advance(c, ctl, 100);
  ctl.press(3);   // keycode 03 -> relay code 03 -> digit 1
  advance(c, ctl, 100);
  assert.equal(ctl.dskyState.r1.sign, '+');
  assert.equal(ctl.dskyState.r1.digits[2], 1);
  const lines = ctl.decodedLog();
  assert.ok(lines.some((l) => l.includes('R1 +__1__')), lines.join('\n'));
});

test('PRO goes through setPro and channel 032', () => {
  const { ctl } = make();
  ctl.pro(true);
  assert.equal(ctl.agc.channels.values[0o32] & 0o20000, 0);
  ctl.pro(false);
  assert.equal(ctl.agc.channels.values[0o32] & 0o20000, 0o20000);
});

test('assemble errors carry line numbers; failure keeps the previous rope running', () => {
  const { c, ctl } = make();
  assert.equal(ctl.assemble(DEFAULT_PROGRAM).ok, true);
  ctl.run();
  advance(c, ctl, 200);
  const before = ctl.agc.memory.fixed.slice(0, 4096);
  const r = ctl.assemble('# line 1\n\t\tSETLOC\t4000\n\t\tBOGUS\t12\n');
  assert.equal(r.ok, false);
  assert.ok(r.errors.length > 0);
  assert.equal(r.errors[0].lineNo, 3);
  assert.equal(ctl.running, true);
  assert.deepEqual(ctl.agc.memory.fixed.slice(0, 4096), before);
});

test('assemble while running keeps running; symbols and memory window work', () => {
  const { ctl } = make();
  ctl.assemble(DEFAULT_PROGRAM);
  ctl.run();
  assert.equal(ctl.assemble(DEFAULT_PROGRAM).ok, true);
  assert.equal(ctl.running, true);
  const sym = ctl.symbolList().find((s) => s.name === 'START');
  assert.ok(sym, 'START symbol listed');
  const win = ctl.memoryWindow(sym.bank ?? 0, 0o4000);
  assert.equal(win.length, 64);
  assert.equal(win[0].addr, 0o4000);
  assert.match(ctl.nextInstruction(), /\S/);
  assert.match(ctl.registers().Z, /^[0-7]{4,5}$/);
});

test('decodeLogEntries decodes row words and lamps', () => {
  const lines = decodeLogEntries([
    { mct: 1, ch: 0o10, value: 0o54000 | (0o03 << 5) | 0o03 },
    { mct: 2, ch: 0o10, value: (0o10 << 11) | 0o31 },
    { mct: 3, ch: 0o10, value: (0o7 << 11) | 0o2000 | (0o03 << 5) | 0o33 },
    { mct: 4, ch: 0o11, value: 0o2 },
    { mct: 5, ch: 0o13, value: 0o1000 },
  ]);
  assert.match(lines[0], /PROG 11/);
  assert.match(lines[1], /R1 {2}2____/);
  assert.match(lines[2], /R1 \+213__/);
  assert.match(lines[3], /COMP ACTY/);
  assert.match(lines[4], /WRITE 13/);
});

test('referenceData is built from the emulator constants', async () => {
  const { referenceData } = await import('../web/controller.js');
  const d = referenceData();
  assert.equal(d.relayRows.length, 12);
  assert.deepEqual(d.relayRows.find((r) => r.row === 0o7), { row: 0o7, bit11: '+R1', left: 'R1D2', right: 'R1D3' });
  assert.equal(d.relayRows.find((r) => r.row === 0o3).left, 'R2D5');
  assert.equal(d.digitCodes[0].code, 0o25);
  assert.equal(d.vectors.find((v) => v.name === 'T3RUPT').addr, 0o4014);
  assert.equal(d.timeRegs.find((t) => t.name === 'TIME1').addr, 0o25);
  assert.ok(d.row14Bits.some((b) => b.name === 'PROG' && b.bit === 9));
  assert.ok(d.ch11Bits.some((b) => b.name === 'COMP ACTY' && b.bit === 2));
});

test('parseExamplesIndex normalizes the canonical array and tolerated shapes', () => {
  assert.deepEqual(parseExamplesIndex([{ file: 'a.agc', title: 'A', blurb: 'first' }]), [{ file: 'a.agc', title: 'A', blurb: 'first' }]);
  assert.deepEqual(parseExamplesIndex({ examples: ['b.agc'] }), [{ file: 'b.agc', title: 'b.agc', blurb: '' }]);
  assert.deepEqual(parseExamplesIndex([{ path: 'c.agc', name: 'C' }, { title: 'no file' }, 7, null]), [{ file: 'c.agc', title: 'C', blurb: '' }]);
  assert.deepEqual(parseExamplesIndex(null), []);
  assert.deepEqual(parseExamplesIndex('junk'), []);
});

test('mergeGutterMarks: an error beats a warning on the same line; lineNo 0 is ignored', () => {
  const m = mergeGutterMarks(
    [{ lineNo: 3, message: 'e' }, { lineNo: 0, message: 'x' }],
    [{ lineNo: 3, message: 'w' }, { lineNo: 5, message: 'w' }]);
  assert.deepEqual([...m], [[3, 'err'], [5, 'warn']]);
  const m2 = mergeGutterMarks([], [{ lineNo: 2 }, { lineNo: 2 }]);
  assert.deepEqual([...m2], [[2, 'warn']]);
});
