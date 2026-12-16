import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skipUnlessRef, refPath } from './helpers.js';
import { Channels } from '../src/core/channels.js';
import { Memory } from '../src/core/memory.js';
import { Cpu } from '../src/core/cpu.js';
import { toBin } from '../src/core/binfile.js';

// Differential test against the yaAGC oracle: random programs of basic
// instructions and extracodes must produce identical register traces and MCT counts.

const L = 1;
const START = 0o4040;   // the oracle takes DOWNRUPT on cycle 0, so code starts at its vector
const BODY = 70;
// The oracle steals a cycle for TIME4 at ~213 MCT (timers are Task 5), so traces stop before that.
const MCT_LIMIT = 212;

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildProgram(seed) {
  const rnd = prng(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[int(arr.length)];
  const rope = new Uint16Array(36 * 1024);
  const poke = (addr, w) => { rope[2 * 1024 + (addr - 0o4000)] = w & 0o77777; };
  const consts = 0o4200;
  for (let i = 0; i < 32; i++) {
    const r = rnd();
    poke(consts + i, r < 0.2 ? pick([0, 0o77777, 0o37777, 0o40000, 1, 0o77776]) : int(0o100000));
  }
  poke(consts + 32, 0o1400);
  // EB = 1 keeps the 01400 window off A, L, Q and the editing registers (a yaAGC corner we do not chase).
  const words = [0o30000 | (consts + 32), 0o54003];
  // Prelude: load random constants into assorted erasable cells.
  const cells = [0, 1, 2, 0o20, 0o21, 0o22, 0o60, 0o61, 0o62, 0o63, 0o100, 0o101, 0o1440, 0o1441, 0o1000, 0o1001];
  for (let i = 0; i < 12; i++) {
    words.push(0o30000 | (consts + int(32)));
    words.push(0o54000 | pick(cells));
  }
  const erasable = () => pick([...cells, 3, 4, 5, 6, 7, 0o23, 0o64, 0o1777, int(0o1400)]);
  // DAS/DXCH 0 would address K-1 = -1, which corrupts yaAGC state; 01400 would address the word before an erasable bank.
  const pair = () => pick([1, 2, 0o20, 0o21, 0o22, 0o23, 0o60, 0o61, 0o100, 0o101, 0o1441, 0o1442, 3, 4, 5, 6, 7, 0o1000, 1 + int(0o1377)]);
  const anyAddr = () => pick([...cells, 0o2000 + int(0o100), consts + int(32), 0o4000 + int(0o300), 7]);
  const target = () => START + int(words.length + BODY);
  const basic = () => {
    const op = int(16);
    switch (op) {
      case 0: return pick([0, 1, 2, 4]);
      case 1: return target() | 0;           // TC
      case 2: return 0o10000 | erasable();   // CCS
      case 3: return 0o12000 | (0o2000 + int(0o1000)) | 0;
      case 4: return 0o20000 | pair();        // DAS
      case 5: return 0o22000 | erasable();   // LXCH
      case 6: return 0o24000 | erasable();   // INCR
      case 7: return 0o26000 | erasable();   // ADS
      case 8: return 0o30000 | anyAddr();    // CA
      case 9: return 0o40000 | anyAddr();    // CS
      case 10: return 0o50000 | pick([erasable(), erasable(), 0o17]);  // INDEX
      case 11: return 0o52000 | pair();      // DXCH
      case 12: return 0o54000 | erasable();  // TS
      case 13: return 0o56000 | erasable();  // XCH
      case 14: return 0o60000 | anyAddr();   // AD
      default: return 0o70000 | anyAddr();   // MASK
    }
  };
  // Channels whose side effects need nothing from timers or interrupts. Left out: 034/035 (DOWNRUPT), 013 writes
  // (TIME6, HANDRUPT traps) and 003/004 (scaler), which are Task 5. Writes to 07 are lost in the oracle
  // (its NullAPI never sees the output), so channel 07 is only read.
  const channel = () => pick([1, 2, 0o7, 0o10, 0o11, 0o12, 0o13, 0o14, 0o15, 0o16, 0o30, 0o31, 0o32, 0o33, 0o77, 0o5, 0o6]);
  const writable = () => { let c; do c = channel(); while (c === 0o7 || c === 0o13); return c; };
  // DV A (with an overflowed A), DV L (mixed-sign dividend) and DV Z hit hardware corners that are not modeled.
  const divisor = () => { let k; do k = erasable(); while (k === 0 || k === L || k === 5); return k; };
  // An extracode, preceded by its EXTEND.
  const extra = () => {
    const op = int(22);
    let w;
    switch (op) {
      case 0: w = 0o00000 | channel(); break;   // READ
      case 1: w = 0o01000 | writable(); break;   // WRITE
      case 2: w = 0o02000 | channel(); break;   // RAND
      case 3: w = 0o03000 | writable(); break;   // WAND
      case 4: w = 0o04000 | channel(); break;   // ROR
      case 5: w = 0o05000 | writable(); break;   // WOR
      case 6: w = 0o06000 | channel(); break;   // RXOR
      case 7: w = 0o07000; break;               // EDRUPT
      case 8: case 9: w = 0o10000 | divisor(); break;   // DV
      case 10: w = pick([0o10000, 0o60000]) | target(); break;   // BZF, BZMF
      case 11: w = 0o20000 | erasable(); break;   // MSU
      case 12: w = 0o22000 | erasable(); break;   // QXCH
      case 13: w = 0o24000 | erasable(); break;   // AUG
      case 14: w = 0o26000 | erasable(); break;   // DIM
      case 15: w = 0o30000 | pair(); break;       // DCA
      case 16: w = 0o40000 | pair(); break;       // DCS
      case 17: w = 0o50000 | pick([erasable(), erasable(), 0o17, 0o36]); break;   // extracode INDEX
      case 18: w = 0o60000 | erasable(); break;   // SU
      default: w = 0o70000 | anyAddr(); break;    // MP
    }
    return [6, w];
  };
  for (let n = 0; n < BODY;) {
    const ws = int(100) < 45 ? extra() : [basic()];
    words.push(...ws);
    n += ws.length;
  }
  words.forEach((w, i) => poke(START + i, w));
  return rope;
}

function runOracle(rope, n) {
  const dir = mkdtempSync(join(tmpdir(), 'agc-oracle-'));
  try {
    const file = join(dir, 'rope.bin');
    writeFileSync(file, toBin(rope));
    const out = execFileSync(refPath('build', 'oracle.exe'), [file, String(n), '--no-alarms'], { encoding: 'utf8' });
    return out.split('\n').filter((l) => /^[0-7]+ /.test(l)).map((l) => l.trim().split(/\s+/).map((x) => parseInt(x, 8)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runCpu(rope, n) {
  const ch = new Channels();
  const mem = new Memory(ch);
  mem.loadRope(rope);
  const cpu = new Cpu(mem, ch);
  // State left by the DOWNRUPT entry on cycle 0: ZRUPT = 04001, BRUPT = the word at 04000.
  mem.erasable[5] = START;
  mem.erasable[0o15] = 0o4001;
  mem.erasable[0o17] = rope[2 * 1024];
  cpu.inIsr = true;
  // Input channels 030-033 power up inverted (all bits set).
  ch.values[0o30] = 0o37777;
  ch.values[0o31] = ch.values[0o32] = ch.values[0o33] = 0o77777;
  // An indexed word can decode to any channel. The ones the oracle models and we do not (scaler 03/04, the TIME6 enable
  // in 013, the superbank write to 07, which its NullAPI drops) end the comparison at that instruction.
  let unmodeled = false;
  const read = ch.read.bind(ch), write = ch.write.bind(ch);
  ch.read = (c) => { if (c === 3 || c === 4) unmodeled = true; return read(c); };
  ch.write = (c, v) => { if (c === 7 || c === 0o13 || c === 3 || c === 4) unmodeled = true; write(c, v); };
  let mct = 2;   // interrupt entry at cycle 0
  const e = mem.erasable;
  const rows = [];
  rows.extra = [];   // rows[i] was executed as an extracode
  for (let i = 0; i < n; i++) {
    const wasExtra = cpu.extend;
    mct += cpu.step();
    if (unmodeled) break;
    if (cpu.entered) continue;   // the oracle folds an interrupt entry into the next instruction's row
    if (mct > MCT_LIMIT) break;
    rows.extra.push(wasExtra);
    rows.push([mct, e[5], e[0], e[1], e[2], e[3], e[4], e[6]]);
  }
  return rows;
}

const SEEDS = Number(process.env.AGC_FUZZ_SEEDS ?? 200);

test('random programs of basic and extra instructions match the yaAGC oracle', (t) => {
  if (skipUnlessRef(t, 'build/oracle.exe')) return;
  let compared = 0, comparedExtra = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rope = buildProgram(seed);
    const mine = runCpu(rope, 200);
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
