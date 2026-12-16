import { Channels } from '../src/core/channels.js';
import { Memory } from '../src/core/memory.js';
import { Cpu } from '../src/core/cpu.js';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Reference artifacts live outside the repo (built by scripts/build-ref.sh).
export const REF_DIR = process.env.AGC_REF_DIR
  ? resolve(process.env.AGC_REF_DIR)
  : resolve(here, '..', '..', 'ref');

export function refPath(...parts) {
  return resolve(REF_DIR, ...parts);
}

// Skips the running test when a reference file is missing. Returns true if skipped.
export function skipUnlessRef(t, file) {
  const p = refPath(file);
  if (existsSync(p)) return false;
  t.skip(`reference artifact missing: ${p} (run scripts/build-ref.sh)`);
  return true;
}

// Builds a ready-to-run machine. `words` are raw instruction words poked at `at`
// (fixed-fixed, 04000-07777); `fixed` maps extra fixed-fixed addresses to words;
// `erasable` maps physical erasable indexes (0-03777) to raw values.
export function machine(words, { at = 0o4000, erasable = {}, fixed = {} } = {}) {
  const ch = new Channels();
  const mem = new Memory(ch);
  const rope = new Uint16Array(36 * 1024);
  const poke = (addr, w) => { rope[2 * 1024 + (addr - 0o4000)] = w & 0o77777; };
  words.forEach((w, i) => poke(at + i, w));
  for (const [a, w] of Object.entries(fixed)) poke(Number(a), w);
  mem.loadRope(rope);
  for (const [a, v] of Object.entries(erasable)) mem.erasable[Number(a)] = v;
  const cpu = new Cpu(mem, ch);
  cpu.reset();
  mem.erasable[5] = at;
  return { mem, ch, cpu };
}

// Assembles `text` with the reference yaYUL in a temp dir and returns { bin, dir } (null if it failed; `log` has the listing).
// Callers must have checked skipUnlessRef(t, 'build/yaYUL.exe'). Remove `dir` when done.
export function yaYulAssemble(text) {
  const dir = mkdtempSync(join(tmpdir(), 'agc-yayul-'));
  const src = join(dir, 'prog.agc');
  writeFileSync(src, text.replace(/\r/g, ''));
  const run = spawnSync(refPath('build', 'yaYUL.exe'), ['prog.agc'], { cwd: dir, encoding: 'utf8' });
  const log = run.stdout ?? '';
  const bin = join(dir, 'prog.agc.bin');
  return { bin: existsSync(bin) && /Fatal errors:\s+0/.test(log) ? bin : null, dir, log };
}

// Runs the oracle with alarms ON (Night Watchman, TC Trap, Rupt Lock) for `n` instructions and returns its GOJAM lines.
export function oracleGojams(bin, n = 2000000) {
  const run = spawnSync(refPath('build', 'oracle.exe'), [bin, String(n), '--quiet'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return (run.stdout ?? '').split('\n').filter((l) => l.startsWith('GOJAM'));
}

// The alarm-safety check every example must pass: assemble with yaYUL, run on the oracle, expect no GOJAM.
export function assertAlarmSafe(text, n = 2000000) {
  const { bin, dir, log } = yaYulAssemble(text);
  try {
    if (!bin) throw new Error(`yaYUL failed:\n${log}`);
    const gojams = oracleGojams(bin, n);
    if (gojams.length) throw new Error(`oracle GOJAMs (${gojams.length}): ${gojams.slice(0, 3).join('; ')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
