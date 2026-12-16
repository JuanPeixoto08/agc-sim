#!/usr/bin/env node
// Lockstep: runs our Agc and the yaAGC oracle side by side on one rope, row by row.
//
//   node scripts/lockstep.js <rope.bin> <n> [--keys file] [--no-alarms] [--until-z <octal>]
//
// Prints "MATCH n instructions" (exit 0), or the first divergent row with 5 rows of context from both
// traces, in the oracle's format (exit 1). --until-z stops after the first row whose Z is that address.
// The oracle comes from ../ref/build (or $AGC_REF_DIR/build); see scripts/build-ref.sh.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { Agc } from '../src/core/agc.js';
import { parseBin, toBin } from '../src/core/binfile.js';

const here = dirname(fileURLToPath(import.meta.url));
export const ORACLE = resolve(process.env.AGC_REF_DIR ?? resolve(here, '..', '..', 'ref'), 'build', 'oracle.exe');

export const PRO_DOWN = 0o100, PRO_UP = 0o101;   // the oracle's --keys codes for PRO (channel 032 bit 14)
const CONTEXT = 5;

// Keys are [mct, code] pairs; the file format is the oracle's: "<mct-octal> <code-octal>" per line.
export const keysText = (keys) => keys.map(([m, c]) => `${m.toString(8)} ${c.toString(8)}\n`).join('');
export function parseKeys(text) {
  return text.split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length === 2 && f[0])
    .map(([m, c]) => [parseInt(m, 8), parseInt(c, 8)]);
}

// A PRO press and release every `period` MCT (down for the first half), up to `untilMct`.
export function proSchedule(period, untilMct) {
  const keys = [];
  for (let t = period; t < untilMct; t += period) keys.push([t, PRO_DOWN], [t + Math.floor(period / 2), PRO_UP]);
  return keys;
}

// One trace row, as numbers: [mct, Z, A, L, Q, EB, FB, BB].
export const formatRow = (r) => [
  r[0].toString(8), ...[r[1], r[2], r[3], r[4], r[5], r[6], r[7]].map((v, i) => v.toString(8).padStart(i >= 1 && i <= 3 ? 6 : 5, '0')),
].join(' ');

// Our machine, fed the same keys as the oracle: each key is scheduled at its MCT, like the oracle's --keys.
// `onStep(agc)` is called after every instruction.
export function agcRunner(rope, keys, onStep) {
  const agc = new Agc();
  agc.loadRope(rope);
  agc.reset();
  for (const [mct, code] of keys) {
    agc.schedule(mct, code === PRO_DOWN ? () => agc.setPro(true)
      : code === PRO_UP ? () => agc.setPro(false) : () => agc.pressKey(code));
  }
  const e = agc.memory.erasable;
  return {
    agc,
    step() {
      agc.step();
      onStep?.(agc);
      return [agc.mct, e[5], e[0], e[1], e[2], e[3], e[4], e[6]];
    },
  };
}

// Runs the lockstep. Returns { match, count, mine, theirs, gojam, ended, agc }:
//   count      rows that matched
//   mine/theirs  on a divergence, the context rows (up to 5 before, the divergent one, up to 5 after)
//   gojam      the oracle's GOJAM line, if it restarted (our CPU has no alarms, so that ends the run)
// Options: keys ([mct, code] pairs), alarms (default true, like the oracle; false passes --no-alarms), untilZ,
// setup(agc) (before the first instruction), onStep(agc) (after each of our instructions), onRow(mine, theirs) (each matched row).
export async function lockstep(rope, n, { keys = [], alarms = true, untilZ, setup, onStep, onRow } = {}) {
  if (!existsSync(ORACLE)) throw new Error(`oracle missing: ${ORACLE} (run scripts/build-ref.sh)`);
  const dir = mkdtempSync(join(tmpdir(), 'agc-lockstep-'));
  try {
    const ropeFile = join(dir, 'rope.bin');
    writeFileSync(ropeFile, toBin(rope));
    const args = [ropeFile, String(n)];
    if (keys.length) {
      writeFileSync(join(dir, 'keys.txt'), keysText(keys));
      args.push('--keys', join(dir, 'keys.txt'));
    }
    if (!alarms) args.push('--no-alarms');
    const child = spawn(ORACLE, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise((res) => child.on('close', res));
    const ours = agcRunner(rope, keys, onStep);
    setup?.(ours.agc);
    const history = [];   // last CONTEXT matched rows
    const result = { match: true, count: 0, mine: [], theirs: [], gojam: null, ended: false, agc: ours.agc };
    let after = -1;       // rows still to collect after a divergence
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of lines) {
      if (line.startsWith('GOJAM')) {
        if (after < 0) { result.match = false; result.gojam = line.trim(); result.mine = [...history]; result.theirs = [...history]; }
        break;
      }
      if (!/^[0-7]+ /.test(line)) continue;
      const theirs = line.trim().split(/\s+/).map((x) => parseInt(x, 8));
      const mine = ours.step();
      if (after >= 0) {
        result.mine.push(mine); result.theirs.push(theirs);
        if (--after === 0) break;
        continue;
      }
      if (mine.every((v, i) => v === theirs[i])) {
        result.count++;
        onRow?.(mine, theirs);
        history.push(mine);
        if (history.length > CONTEXT) history.shift();
        if (untilZ !== undefined && mine[1] === untilZ) { result.ended = true; break; }
        continue;
      }
      result.match = false;
      result.mine = [...history, mine];
      result.theirs = [...history, theirs];
      after = CONTEXT;
    }
    lines.close();
    child.kill();
    await exited;
    if (result.match && !result.ended && result.count < n) { result.match = false; result.short = true; }
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function report(r, n) {
  if (r.match) return `MATCH ${r.count} instructions${r.ended ? ' (stopped at --until-z)' : ''}`;
  if (r.short) return `SHORT: the oracle stopped after ${r.count} matching instructions (of ${n})`;
  const out = [];
  out.push(r.gojam ? `DIVERGE after ${r.count} matched instructions: oracle ${r.gojam}`
    : `DIVERGE at instruction ${r.count} (of ${n})`);
  const pad = (s) => s.padEnd(48);
  out.push(`${pad('  ours')}  oracle`);
  const diverged = r.gojam ? -1 : Math.min(r.count, CONTEXT);
  for (let i = 0; i < Math.max(r.mine.length, r.theirs.length); i++) {
    const mark = i === diverged ? '>' : ' ';
    out.push(`${mark} ${pad(r.mine[i] ? formatRow(r.mine[i]) : '')}  ${r.theirs[i] ? formatRow(r.theirs[i]) : ''}`);
  }
  return out.join('\n');
}

async function main(argv) {
  const usage = 'usage: node scripts/lockstep.js <rope.bin> <n> [--keys file] [--no-alarms] [--until-z <octal>]';
  if (argv.length < 2) { console.error(usage); return 2; }
  const [ropePath, nText, ...rest] = argv;
  const opts = { alarms: true };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--keys' && rest[i + 1]) opts.keys = parseKeys(readFileSync(rest[++i], 'utf8'));
    else if (rest[i] === '--no-alarms') opts.alarms = false;
    else if (rest[i] === '--until-z' && rest[i + 1]) opts.untilZ = parseInt(rest[++i], 8);
    else { console.error(usage); return 2; }
  }
  const n = Number(nText);
  const r = await lockstep(parseBin(readFileSync(ropePath)), n, opts);
  console.log(report(r, n));
  return r.match ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
