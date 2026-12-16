import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { refPath, skipUnlessRef } from './helpers.js';
import { lockstep, proSchedule, formatRow } from '../scripts/lockstep.js';
import { parseBin } from '../src/core/binfile.js';

// Fidelity gate: whole programs run in lockstep with the yaAGC oracle (scripts/lockstep.js), row for row.

const VALIDATION = 'build/val/Validation.agc.bin';
const LUMINARY = 'build/lum/MAIN.agc.bin';
const DONE = 0o7436;              // Validation's final "TCF DONE" (Validation.agc.lst)
const VAL_MAX_ROWS = 3_000_000;   // DONE comes after about 1.91 million instructions (3.3 million MCT)
// Validation stops in ERRORDSP (PRONWAIT) at start-up and after each error, until PRO is pressed and released.
// Both machines get the same periodic PRO: pressed for 4096 MCT every 8192 MCT (about 0.1 s).
const PRO_PERIOD = 8192;
const LUM_ROWS = 2_000_000;

// Minimal DSKY decode of a channel 010 word: relay row in bits 15-12, two 5-bit digit codes below (doc 7.3).
const DIGITS = { 0o25: '0', 0o3: '1', 0o31: '2', 0o33: '3', 0o17: '4', 0o36: '5', 0o34: '6', 0o23: '7', 0o35: '8', 0o37: '9', 0: ' ' };
const PROG = 0o13, NOUN = 0o11;
const relayRow = (v) => v >> 11;
const digitPair = (v) => (DIGITS[(v >> 5) & 0o37] ?? '?') + (DIGITS[v & 0o37] ?? '?');

// The word at Z in fixed memory (fixed-fixed, or the switched bank FB selects), or -1 for erasable.
function fixedWord(rope, z, fb) {
  if (z >= 0o4000) return rope[(z >> 10) * 1024 + (z & 0o1777)];
  if (z >= 0o2000) return rope[(fb >> 10) * 1024 + (z & 0o1777)];
  return -1;
}

// What Validation shows on PROG (ERRNUM) and NOUN (ERRSUB), in order.
//   ours:   decoded from our channel 010 writes (the DSKY path)
//   oracle: decoded from the oracle's trace: a row whose previous two instructions were EXTEND and WRITE 010
//           holds the written word in A (no interrupt can come between EXTEND and its extracode).
async function runValidation() {
  const rope = parseBin(readFileSync(refPath(VALIDATION)));
  const ours = [], oracle = [];
  const shown = (list, v) => {
    if (relayRow(v) === PROG) list.push({ prog: digitPair(v) });
    else if (relayRow(v) === NOUN && list.length) list.at(-1).noun = digitPair(v);
  };
  const recent = [];   // last two oracle rows
  const r = await lockstep(rope, VAL_MAX_ROWS, {
    keys: proSchedule(PRO_PERIOD, 10_000_000),
    alarms: true,   // Validation is alarm-safe; a GOJAM in the oracle would end the run as a divergence
    untilZ: DONE,
    setup: (agc) => agc.channels.onWrite((ch, v) => { if (ch === 0o10) shown(ours, v); }),
    onRow: (_, row) => {
      if (recent.length === 2) {
        const [r0, r1] = recent;
        if (fixedWord(rope, r0[1], r0[6]) === 6 && fixedWord(rope, r1[1], r1[6]) === 0o1010) shown(oracle, row[2] & 0o77777);
        recent.shift();
      }
      recent.push(row);
    },
  });
  return { r, ours, oracle };
}

let validation;
const validationRun = () => (validation ??= runValidation());

test('validation lockstep: identical to the oracle on every row from reset to DONE', async (t) => {
  if (skipUnlessRef(t, 'build/oracle.exe') || skipUnlessRef(t, VALIDATION)) return;
  const { r } = await validationRun();
  assert.ok(r.match, `diverged after ${r.count} rows${r.gojam ? `: oracle ${r.gojam}` : ''}\n`
    + r.mine.map((m, i) => `ours ${formatRow(m)}   oracle ${formatRow(r.theirs[i])}`).join('\n'));
  assert.ok(r.ended, `DONE (0${DONE.toString(8)}) not reached in ${r.count} rows`);
  assert.ok(r.count > 1_000_000, `only ${r.count} rows`);
});

test('validation passes: PROG 77 at DONE, and both machines displayed the same error codes', async (t) => {
  if (skipUnlessRef(t, 'build/oracle.exe') || skipUnlessRef(t, VALIDATION)) return;
  const { r, ours, oracle } = await validationRun();
  assert.ok(r.ended, 'DONE not reached');
  const show = (list) => list.map((d) => `${d.prog}/${d.noun ?? '--'}`).join(' ');
  t.diagnostic(`PROG/NOUN shown by ours:   ${show(ours)}`);
  t.diagnostic(`PROG/NOUN shown by oracle: ${show(oracle)}`);
  assert.deepEqual(ours, oracle);
  // ERRORDSP blanks the display (PROG included) before it shows ERRNUM; the blanks are not codes.
  const codes = ours.filter((d) => d.prog !== '  ').map((d) => d.prog);
  assert.equal(codes.at(-1), '77');
  assert.equal(codes[0], '00');   // INIT shows 00 and waits for PRO once, by design ("-SIMULATION")
  // Every other code is an error the suite reported. With yaAGC as the arbiter there are none: the suite passes.
  assert.deepEqual(codes.slice(1, -1), []);
});

test('luminary boot lockstep (report only, AGC_LONG=1)', async (t) => {
  if (!process.env.AGC_LONG) { t.skip('set AGC_LONG=1 to run the 2,000,000-instruction Luminary099 lockstep'); return; }
  if (skipUnlessRef(t, 'build/oracle.exe') || skipUnlessRef(t, LUMINARY)) return;
  const rope = parseBin(readFileSync(refPath(LUMINARY)));
  const r = await lockstep(rope, LUM_ROWS, { alarms: false });
  // Not asserted: Level 1 leaves out the alarms Luminary may trip. The count is the Level 2 baseline.
  t.diagnostic(r.match ? `Luminary099: MATCH ${r.count} instructions`
    : `Luminary099: matched ${r.count} instructions, then\n`
      + r.mine.map((m, i) => `ours ${formatRow(m)}   oracle ${r.theirs[i] ? formatRow(r.theirs[i]) : ''}`).join('\n'));
});
