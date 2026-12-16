import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipUnlessRef } from './helpers.js';
import { prng, pokeRope, generator, runOracle } from './fuzz.js';
import { Agc } from '../src/core/agc.js';

// Differential test against the yaAGC oracle: random programs of basic
// instructions and extracodes must produce identical register traces and MCT counts.
// The whole machine runs, timers included, so scaler reads, TIME6 and DOWNRUPT are exercised too.
// Interrupt entry and the ISR are covered by agc-oracle.test.js, which has handlers that RESUME.

const START = 0o4040;   // the oracle takes DOWNRUPT on cycle 0, so code starts at its vector
const BODY = 70;
// Long enough for the scaler counters (TIME4 steals a cycle at 214 MCT) and a DOWNRUPT 20 ms after 034/035 are written.
const MCT_LIMIT = 4000;

function buildProgram(seed) {
  const rnd = prng(seed);
  const rope = new Uint16Array(36 * 1024);
  const consts = 0o4200;
  const int = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[int(arr.length)];
  for (let i = 0; i < 32; i++) {
    const r = rnd();
    pokeRope(rope, consts + i, r < 0.2 ? pick([0, 0o77777, 0o37777, 0o40000, 1, 0o77776]) : int(0o100000));
  }
  pokeRope(rope, consts + 32, 0o1400);
  // EB = 1 keeps the 01400 window off A, L, Q and the editing registers (a yaAGC corner we do not chase).
  const words = [0o30000 | (consts + 32), 0o54003];
  // Prelude: load random constants into assorted erasable cells.
  const cells = [0, 1, 2, 0o20, 0o21, 0o22, 0o60, 0o61, 0o62, 0o63, 0o100, 0o101, 0o1440, 0o1441, 0o1000, 0o1001];
  for (let i = 0; i < 12; i++) {
    words.push(0o30000 | (consts + int(32)));
    words.push(0o54000 | pick(cells));
  }
  // Channels 07 (its output is dropped by the oracle's NullAPI) is only read; 03 and 04 are the scaler.
  const gen = generator(rnd, {
    target: () => START + int(words.length + BODY),
    cells,
    consts,
    channels: [1, 2, 0o3, 0o4, 0o7, 0o10, 0o11, 0o12, 0o13, 0o14, 0o15, 0o16, 0o30, 0o31, 0o32, 0o33, 0o77, 0o5, 0o6,
      0o34, 0o35, 0o13, 0o34, 0o35],
    readOnly: [0o7, 0o3, 0o4],
  });
  for (let n = 0; n < BODY;) {
    const ws = gen.int(100) < 45 ? gen.extra() : [gen.basic()];
    words.push(...ws);
    n += ws.length;
  }
  words.forEach((w, i) => pokeRope(rope, START + i, w));
  return rope;
}

function runAgc(rope, n) {
  const agc = new Agc();
  agc.loadRope(rope);
  agc.reset();
  const e = agc.memory.erasable;
  const rows = [];
  rows.extra = [];   // rows[i] was executed as an extracode
  for (let i = 0; i < n; i++) {
    const wasExtra = agc.cpu.extend;
    agc.step();
    if (agc.cpu.entered) continue;   // the oracle folds an interrupt entry into the next instruction's row
    if (agc.mct > MCT_LIMIT) break;
    rows.extra.push(wasExtra);
    rows.push([agc.mct, e[5], e[0], e[1], e[2], e[3], e[4], e[6]]);
  }
  return rows;
}

const SEEDS = Number(process.env.AGC_FUZZ_SEEDS ?? 200);

test('random programs of basic and extra instructions match the yaAGC oracle', (t) => {
  if (skipUnlessRef(t, 'build/oracle.exe')) return;
  let compared = 0, comparedExtra = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rope = buildProgram(seed);
    const mine = runAgc(rope, 4000);
    const theirs = runOracle(rope, mine.length);
    assert.ok(theirs.length >= mine.length, `seed ${seed}: oracle returned ${theirs.length} rows, expected ${mine.length}`);
    const n = mine.length;
    for (let i = 0; i < n; i++) {
      if (theirs[i][0] > 1e9) break;   // yaAGC corrupted its own cycle counter (DAS 0 reached through A, L or Q)
      compared++;
      if (mine.extra[i]) comparedExtra++;
      assert.deepEqual(mine[i], theirs[i],
        `seed ${seed}, instruction ${i}: mine ${mine[i].map((x) => x.toString(8))} oracle ${theirs[i].map((x) => x.toString(8))}`);
    }
  }
  assert.ok(compared > 50 * SEEDS, `only ${compared} instructions compared over ${SEEDS} seeds`);
  assert.ok(comparedExtra > 5 * SEEDS, `only ${comparedExtra} extracodes compared over ${SEEDS} seeds`);
});
