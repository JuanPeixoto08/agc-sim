import { Channels } from '../src/core/channels.js';
import { Memory } from '../src/core/memory.js';
import { Cpu } from '../src/core/cpu.js';
import { existsSync } from 'node:fs';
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
