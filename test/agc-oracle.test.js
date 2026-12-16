import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipUnlessRef } from './helpers.js';
import { prng, pokeRope, generator, runOracle } from './fuzz.js';
import { Agc } from '../src/core/agc.js';

// Whole-machine lockstep with the yaAGC oracle over long runs (>= 20,000 MCT), with real interrupts.
// Every vector at 04000 + 4n jumps to a handler that saves A and L, does something observable (reload a timer,
// read a scaler channel, store the key code) and RESUMEs. The main program loops over random instructions,
// including scaler reads, channel 013 writes, 034/035 writes (DOWNRUPT) and INDEX in front of interrupts.

const MCT_RUN = 20000;
const RUPT_NAMES = { 0o4004: 'T6', 0o4010: 'T5', 0o4014: 'T3', 0o4020: 'T4', 0o4024: 'KEY1', 0o4040: 'DOWN' };

const MAIN = 0o4400, CONSTS = 0o5000, COUNTERS = 0o300;
const PRELUDE = 13;   // words of set-up before the loop
const DXCH_ARUPT = 0o52011, RESUME = 0o50017, EXTEND = 6;
const CA = (a) => 0o30000 | a, TS = (a) => 0o54000 | a, INCR = (a) => 0o24000 | a, TCF = (a) => 0o10000 | a;
const READ = (ch) => ch, WRITE = (ch) => 0o1000 | ch;

function buildProgram(seed) {
  const rnd = prng(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[int(arr.length)];
  // A program that strays (an INDEXed jump, say) lands in TCF to the loop, not in an endless TC 0.
  const rope = new Uint16Array(36 * 1024).fill(TCF(MAIN + PRELUDE));
  const poke = (a, w) => pokeRope(rope, a, w);
  let nConsts = 0;
  const konst = (v) => { poke(CONSTS + nConsts, v); return CONSTS + nConsts++; };

  // Timer reloads: close to overflow so that T3, T4 and T5 fire every few 10 ms periods; TIME6 counts down from a few tens.
  const reload = () => 0o37777 - 1 - int(4);
  const k = {
    t3: konst(0o37777 - int(6)), t4: konst(0o37777 - int(6)), t5: konst(0o37777 - int(6)), t6: konst(5 + int(40)),
    t3r: konst(reload()), t4r: konst(reload()), t5r: konst(reload()), t6r: konst(10 + int(60)),
    enable: konst(0o40000), eb: konst(0o1400),
  };
  const timerReload = (kReload, timer) => [CA(kReload), TS(timer)];

  // Vector slots and handlers (each handler is 16 words at 04100 + 020 n).
  const handlerAt = (n) => 0o4100 + 0o20 * n;
  const body = {
    1: [...timerReload(k.t6r, 0o31), CA(k.enable), EXTEND, WRITE(0o13)],
    2: [...timerReload(k.t5r, 0o30), EXTEND, READ(4), TS(COUNTERS + 12)],
    3: [...timerReload(k.t3r, 0o26), EXTEND, READ(4), TS(COUNTERS + 13)],
    4: [...timerReload(k.t4r, 0o27), EXTEND, READ(3), TS(COUNTERS + 14)],
    5: [EXTEND, READ(0o15), TS(COUNTERS + 15)],
    8: [CA(0o25), TS(COUNTERS + 16)],
  };
  poke(0o4000, TCF(MAIN));   // BRUPT after the DOWNRUPT of cycle 0: RESUME runs it
  for (let n = 1; n <= 10; n++) {
    poke(0o4000 + 4 * n, TCF(handlerAt(n)));
    const h = [DXCH_ARUPT, INCR(COUNTERS + n), ...(body[n] ?? []), DXCH_ARUPT, RESUME];
    h.forEach((w, i) => poke(handlerAt(n) + i, w));
  }

  // Main program: set the timers up, then loop over a random body.
  const prelude = [CA(k.eb), TS(3), CA(k.t3), TS(0o26), CA(k.t4), TS(0o27), CA(k.t5), TS(0o30), CA(k.t6), TS(0o31),
    CA(k.enable), EXTEND, WRITE(0o13)];
  const cells = [0, 1, 2, 0o20, 0o21, 0o22, 0o60, 0o61, 0o62, 0o63, 0o100, 0o101, 0o1440, 0o1441, 0o1000, 0o1001, 0o24, 0o26, 0o27, 0o30, 0o31];
  const consts = CONSTS + 32;
  for (let i = 0; i < 32; i++) {
    const r = rnd();
    poke(consts + i, r < 0.2 ? pick([0, 0o77777, 0o37777, 0o40000, 1, 0o77776]) : int(0o100000));
  }
  assert.equal(prelude.length, PRELUDE);
  const bodyStart = MAIN + PRELUDE;
  const BODY = 60 + int(40);
  const gen = generator(rnd, {
    target: () => bodyStart + int(BODY),
    cells,
    consts,
    // The handlers own ARUPT..BRUPT (010-017) and their counters; Z and BB are left alone. yaAGC drains the IMU drive
    // counters (GYROCTR 047, CDUXCMD-OPTXCMD 050-054) into its output channels, which is not modeled.
    avoid: (a) => (a >= 0o10 && a <= 0o17) || (a >= COUNTERS && a < 0o400) || a === 5 || a === 6 || (a >= 0o47 && a <= 0o54),
    // Channel 077 holds the alarm bits (Night Watchman, TC Trap, Rupt Lock), which our CPU does not model.
    channels: [1, 2, 0o3, 0o4, 0o3, 0o4, 0o10, 0o11, 0o12, 0o13, 0o14, 0o15, 0o16, 0o30, 0o31, 0o32, 0o33, 0o5, 0o6, 0o34, 0o35],
    readOnly: [0o3, 0o4],
    resume: false,
    jumpy: false,
    dv: false,   // an overflowing DV of (A > 0, L = -0) is not modeled exactly (cpu-oracle.test.js covers DV)
  });
  const words = [...prelude];
  words.push(3);   // RELINT, in case the random body left interrupts inhibited
  for (let n = 0; n < BODY;) {
    const ws = gen.int(100) < 45 ? gen.extra() : [gen.basic()];
    words.push(...ws);
    n += ws.length;
  }
  if (gen.int(100) < 80) {   // DOWNRUPT 20 ms after both downlink channels are written
    const at = 1 + gen.int(words.length - 1);
    words.splice(at, 0, EXTEND, WRITE(0o34), EXTEND, WRITE(0o35));
  }
  words.push(TCF(bodyStart));   // loop back past the prelude
  words.forEach((w, i) => poke(MAIN + i, w));
  return rope;
}

// Words the oracle does not match, and which an INDEXed word can still turn into: DAS, DXCH, DCA and DCS with a zero
// field (K-1 = -1 makes yaAGC read outside its memory; 01400 is the window onto the word before an erasable bank),
// and anything addressing the IMU drive counters (047-054), which yaAGC drains into its output channels. A run ends there.
function unmodeledWord(word, ext) {
  const slot = word >> 10;
  const double = ext ? slot >= 12 && slot < 20 : slot === 8 || slot === 21;
  const field = word & (ext ? 0o7777 : 0o1777);
  if (double && (field === 0 || field === 0o1400)) return true;
  const inDrive = (a) => a >= 0o47 && a <= 0o55;
  return inDrive(word & 0o1777) || inDrive(word & 0o7777);
}

// Runs the whole machine until MCT_RUN passes. `keys` are [mct, code] pairs injected at those MCT.
function runAgc(rope, keys = []) {
  const agc = new Agc();
  agc.loadRope(rope);
  agc.reset();
  const e = agc.memory.erasable;
  const rows = [];
  const entries = {};
  let nextKey = 0;
  while (agc.mct < MCT_RUN) {
    if (unmodeledWord(agc.cpu.peekWord(), agc.cpu.extend)) break;
    while (nextKey < keys.length && agc.mct >= keys[nextKey][0]) agc.pressKey(keys[nextKey++][1]);
    agc.step();   // one row of the oracle's trace: an interrupt entry is folded into the first handler instruction
    if (agc.lastEntry) {
      const name = RUPT_NAMES[agc.lastEntry] ?? `0${agc.lastEntry.toString(8)}`;
      entries[name] = (entries[name] ?? 0) + 1;
    }
    rows.push([agc.mct, e[5], e[0], e[1], e[2], e[3], e[4], e[6]]);
  }
  return { rows, entries };
}

function compare(seed, mine, theirs) {
  assert.ok(theirs.length >= mine.length, `seed ${seed}: oracle returned ${theirs.length} rows, expected ${mine.length}`);
  for (let i = 0; i < mine.length; i++) {
    if (theirs[i][0] > 1e9) return i;   // yaAGC corrupted its own cycle counter
    assert.deepEqual(mine[i], theirs[i],
      `seed ${seed}, instruction ${i}: mine ${mine[i].map((x) => x.toString(8))} oracle ${theirs[i].map((x) => x.toString(8))}`);
  }
  return mine.length;
}

const SEEDS = Number(process.env.AGC_LOCKSTEP_SEEDS ?? 40);

test('whole-machine traces with timers and interrupts match the yaAGC oracle', (t) => {
  if (skipUnlessRef(t, 'build/oracle.exe')) return;
  let compared = 0;
  const total = {};
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rope = buildProgram(seed);
    const mine = runAgc(rope);
    compared += compare(seed, mine.rows, runOracle(rope, mine.rows.length));
    for (const [k, v] of Object.entries(mine.entries)) total[k] = (total[k] ?? 0) + v;
  }
  // Anti-silent-pass floors: the programs must really run long and really take the interrupts.
  assert.ok(compared > 2000 * SEEDS, `only ${compared} instructions compared over ${SEEDS} seeds`);
  for (const name of ['T3', 'T4', 'T5', 'T6', 'DOWN']) {
    assert.ok((total[name] ?? 0) > SEEDS, `only ${total[name] ?? 0} ${name}RUPT entries over ${SEEDS} seeds`);
  }
});

test('a key press raises KEYRUPT1 at the same instruction boundary as in the oracle', (t) => {
  if (skipUnlessRef(t, 'build/oracle.exe')) return;
  let compared = 0, taken = 0;
  for (let seed = 1; seed <= Math.min(SEEDS, 20); seed++) {
    const rope = buildProgram(seed);
    const rnd = prng(seed * 7919);
    // Press at a boundary of the keyless run, so that both machines see the key before the same first MCT.
    const base = runAgc(rope).rows;
    const at = base[Math.floor(rnd() * base.length * 0.8)][0];
    const keys = [[at, 1 + Math.floor(rnd() * 0o37)]];
    const mine = runAgc(rope, keys);
    compared += compare(seed, mine.rows, runOracle(rope, mine.rows.length, keys));
    taken += mine.entries.KEY1 ?? 0;
  }
  assert.ok(compared > 2000 * 20, `only ${compared} instructions compared`);
  assert.ok(taken >= 15, `KEYRUPT1 taken only ${taken} times`);
});
