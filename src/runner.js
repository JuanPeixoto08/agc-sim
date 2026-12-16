// Real-time pacing, chunked execution and the channel log. Nothing here touches the DOM.
import { DskyModel } from './dsky/dsky.js';
import { CH_FLASH } from './core/timers.js';

export const MCT_PER_MS = 85.3333;   // 1 MCT = 11.71875 us
const WALL_BUDGET_MS = 50;           // real time one tick() may spend running
const CHUNK_MCTS = 2048;             // MCTs between wall-clock checks
const LOG_SIZE = 500;
// Channels kept out of the log: the derived V/N flash phase (0163), the superbank register (07, memory banking
// rather than I/O) and downlink telemetry (034/035). Luminary writes these hundreds of times a second, which would
// evict every DSKY write from the 500-entry log within a fraction of a second.
const UNLOGGED = new Set([CH_FLASH, 0o07, 0o34, 0o35]);

export class Runner {
  // now: clock that paces emulated time (injectable for tests). wall: clock for the 50 ms cap (always real by default).
  constructor(agc, { now = () => performance.now(), wall = () => performance.now(), dsky } = {}) {
    this.agc = agc;
    this.dsky = dsky ?? new DskyModel(agc);
    this.now = now;
    this.wall = wall;
    this.speed = 1;
    this.running = false;
    this.listeners = new Set();
    this.last = null;      // clock reading at the previous tick
    this.carry = 0;        // MCTs overshot by the last instruction, owed back next tick
    this.log = new Array(LOG_SIZE);
    this.logStart = 0;
    this.logCount = 0;
    this.latched = new Map();   // display state of entries that left the log (Clear or ring wrap), see logBaseline
    agc.channels.onWrite((ch, value) => this.#record(ch, value));
  }

  get channelLog() {
    const out = [];
    for (let i = 0; i < this.logCount; i++) out.push(this.log[(this.logStart + i) % LOG_SIZE]);
    return out;
  }

  // The latched DSKY relay words (channel 010 rows, channel 011) of the entries that have left the log, as
  // synthetic writes. Replaying them before channelLog gives a decoder the display as it stood at the log's head.
  get logBaseline() {
    return [...this.latched.values()].map(([ch, value]) => ({ mct: 0, ch, value }));
  }

  #latch({ ch, value }) {
    if (ch === 0o10) this.latched.set(`10:${(value >> 11) & 0o17}`, [ch, value]);
    else if (ch === 0o11) this.latched.set('11', [ch, value]);
  }

  clearLog() {
    for (const e of this.channelLog) this.#latch(e);
    this.logStart = 0;
    this.logCount = 0;
  }

  #record(ch, value) {
    if (UNLOGGED.has(ch)) return;
    const entry = { mct: this.agc.timers.cycle, ch, value };
    if (this.logCount < LOG_SIZE) this.log[(this.logStart + this.logCount++) % LOG_SIZE] = entry;
    else {
      this.#latch(this.log[this.logStart]);
      this.log[this.logStart] = entry;
      this.logStart = (this.logStart + 1) % LOG_SIZE;
    }
  }

  onState(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #emit() {
    for (const fn of this.listeners) fn();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = this.now();
    this.carry = 0;
  }

  pause() {
    this.running = false;
  }

  // Runs the MCTs owed for the real time since the last tick. Returns the MCTs run.
  tick() {
    if (!this.running) return 0;
    const t = this.now();
    const elapsed = Math.max(0, t - (this.last ?? t));
    this.last = t;
    const owed = this.speed === Infinity ? Infinity : elapsed * MCT_PER_MS * this.speed + this.carry;
    const began = this.wall();
    let ran = 0;
    let capped = false;
    while (owed - ran >= 1) {
      ran += this.agc.runMcts(Math.min(CHUNK_MCTS, Math.floor(owed - ran)));
      if (owed - ran >= 1 && this.wall() - began >= WALL_BUDGET_MS) { capped = true; break; }
    }
    // A shortfall is dropped, never accumulated; only the instruction overshoot is carried.
    this.carry = capped || owed === Infinity ? 0 : owed - ran;
    if (ran > 0) this.#emit();
    return ran;
  }

  stepInstruction() {
    const used = this.agc.step();
    this.#emit();
    return used;
  }

  reset() {
    this.agc.reset();
    this.dsky.reset();
    this.clearLog();
    this.latched.clear();   // the display is blank again
    this.last = this.running ? this.now() : null;
    this.carry = 0;
    this.#emit();
  }

  load(rope) {
    this.agc.loadRope(rope);
    this.reset();
  }
}
