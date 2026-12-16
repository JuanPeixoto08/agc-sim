import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refPath } from './helpers.js';
import { toBin } from '../src/core/binfile.js';

// Shared by the oracle tests: a seeded random source, a random instruction generator and the oracle runner.

const L = 1;

export function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Writes a rope image word into fixed-fixed memory (04000-07777 lives in banks 2 and 3).
export function pokeRope(rope, addr, w) {
  rope[2 * 1024 + (addr - 0o4000)] = w & 0o77777;
}

// Random instruction generator. Options:
//   target()   address of a jump target inside the program body
//   cells      erasable cells the program loads and stores to
//   avoid(a)   true for erasable addresses a program must leave alone
//   channels   channels the program may read; writable ones are those not in `readOnly`
//   resume     allow RESUME (INDEX 017 and the extracode INDEX 036 quirk)
//   jumpy      allow TC 0, TC 1 and RETURN (they run registers or Q as code), TCF into the switched-fixed window and EDRUPT
//              (it jumps to vector 0 when nothing is pending)
//   dv         allow DV (its out-of-range quotients run a bit-level hardware model; see the DV notes in cpu-extracodes.js)
export function generator(rnd, { target, cells, consts, avoid = () => false, channels, readOnly = [], resume = true, jumpy = true, dv = true }) {
  const int = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[int(arr.length)];
  const okay = (gen) => { let a; do a = gen(); while (avoid(a)); return a; };
  const erasable = () => okay(() => pick([...cells, 3, 4, 5, 6, 7, 0o23, 0o64, 0o1777, int(0o1400)]));
  // DAS/DXCH 0 would address K-1 = -1, which corrupts yaAGC state; 01400 would address the word before an erasable bank.
  const pair = () => okay(() => pick([1, 2, 0o20, 0o21, 0o22, 0o23, 0o60, 0o61, 0o100, 0o101, 0o1441, 0o1442, 3, 4, 5, 6, 7, 0o1000, 1 + int(0o1377)]));
  const anyAddr = () => okay(() => pick([...cells, 0o2000 + int(0o100), consts + int(32), 0o4000 + int(0o300), 7]));
  const channel = () => pick(channels);
  const writable = () => { let c; do c = channel(); while (readOnly.includes(c)); return c; };
  // DV A (with an overflowed A), DV L (mixed-sign dividend) and DV Z hit hardware corners that are not modeled.
  const divisor = () => { let k; do k = erasable(); while (k === 0 || k === L || k === 5); return k; };
  const index = () => pick(resume ? [erasable(), erasable(), 0o17] : [erasable(), erasable()]);
  const basic = () => {
    const op = int(16);
    switch (op) {
      case 0: return pick(jumpy ? [0, 1, 2, 4] : [3, 4]);
      case 1: return target() | 0;           // TC
      case 2: return 0o10000 | erasable();   // CCS
      case 3: return jumpy ? 0o12000 | (0o2000 + int(0o1000)) : 0o10000 | target();   // TCF
      case 4: return 0o20000 | pair();        // DAS
      case 5: return 0o22000 | erasable();   // LXCH
      case 6: return 0o24000 | erasable();   // INCR
      case 7: return 0o26000 | erasable();   // ADS
      case 8: return 0o30000 | anyAddr();    // CA
      case 9: return 0o40000 | anyAddr();    // CS
      case 10: return 0o50000 | index();     // INDEX
      case 11: return 0o52000 | pair();      // DXCH
      case 12: return 0o54000 | erasable();  // TS
      case 13: return 0o56000 | erasable();  // XCH
      case 14: return 0o60000 | anyAddr();   // AD
      default: return 0o70000 | anyAddr();   // MASK
    }
  };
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
      case 7: w = jumpy ? 0o07000 : 0o06000 | channel(); break;   // EDRUPT (RXOR when it would leave the program)
      case 8: case 9: w = dv ? 0o10000 | divisor() : 0o70000 | anyAddr(); break;   // DV (MP when left out)
      case 10: w = pick([0o10000, 0o60000]) | target(); break;   // BZF, BZMF
      case 11: w = 0o20000 | erasable(); break;   // MSU
      case 12: w = 0o22000 | erasable(); break;   // QXCH
      case 13: w = 0o24000 | erasable(); break;   // AUG
      case 14: w = 0o26000 | erasable(); break;   // DIM
      case 15: w = 0o30000 | pair(); break;       // DCA
      case 16: w = 0o40000 | pair(); break;       // DCS
      case 17: w = 0o50000 | pick(resume ? [erasable(), erasable(), 0o17, 0o36] : [erasable(), erasable()]); break;   // extracode INDEX
      case 18: w = 0o60000 | erasable(); break;   // SU
      default: w = 0o70000 | anyAddr(); break;    // MP
    }
    return [6, w];
  };
  return { int, pick, erasable, basic, extra };
}

// Runs the oracle on a rope image. `keys` are [mct, keycode] pairs for its --keys option.
// Returns rows [mct, Z, A, L, Q, EB, FB, BB] as numbers.
export function runOracle(rope, n, keys = []) {
  const dir = mkdtempSync(join(tmpdir(), 'agc-oracle-'));
  try {
    const file = join(dir, 'rope.bin');
    writeFileSync(file, toBin(rope));
    const args = [file, String(n), '--no-alarms'];
    if (keys.length) {
      const keyFile = join(dir, 'keys.txt');
      writeFileSync(keyFile, keys.map(([m, c]) => `${m.toString(8)} ${c.toString(8)}\n`).join(''));
      args.push('--keys', keyFile);
    }
    const out = execFileSync(refPath('build', 'oracle.exe'), args,
      { encoding: 'utf8', maxBuffer: 1 << 28 });
    return out.split('\n').filter((l) => /^[0-7]+ /.test(l)).map((l) => l.trim().split(/\s+/).map((x) => parseInt(x, 8)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
