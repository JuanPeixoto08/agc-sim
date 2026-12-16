import { Channels } from './channels.js';
import { Memory } from './memory.js';
import { Cpu, RUPT } from './cpu.js';
import { Timers } from './timers.js';

const KEYCODE_CHANNEL = 0o15;
const PRO_CHANNEL = 0o32, PRO_BIT = 0o20000;   // channel 032 bit 14, active low

// The whole machine: memory, channels, CPU and timers, run one instruction at a time.
export class Agc {
  constructor() {
    this.channels = new Channels();
    this.memory = new Memory(this.channels);
    this.cpu = new Cpu(this.memory, this.channels);
    this.timers = new Timers(this.memory, this.cpu, this.channels);
    this.mct = 0;              // MCTs since reset
    this.reset();
  }

  // Power-on (doc 8.1): erasable, channels, CPU and timers go back to their initial state.
  // The loaded rope stays. DOWNRUPT is pending, so the first thing the CPU does is take it.
  reset() {
    this.memory.reset();
    this.channels.reset();
    // Channels 030-033 are inverted inputs: all bits set means nothing is asserted.
    const v = this.channels.values;
    v[0o30] = 0o37777;
    v[0o31] = v[0o32] = v[0o33] = 0o77777;
    this.cpu.reset();
    this.timers.reset();
    this.mct = 0;
  }

  loadRope(rope) {
    this.memory.loadRope(rope);
  }

  // Runs one instruction, or one interrupt entry, together with the MCTs that counter cycles steal around it
  // (doc 6.2). Returns the MCTs used and advances the timers by them. An instruction takes effect on its last
  // MCT, so counter cycles that fall before that are already done when it runs.
  step() {
    const { cpu, timers } = this;
    const start = timers.cycle;
    while (timers.call() > 0);            // counter cycles ahead of the first MCT
    let rest = cpu.begin() - 1;                 // interrupt check and decode on the first MCT
    while (rest > 0) {
      if (timers.call() === 0) rest--;
    }
    cpu.finish();
    this.mct = timers.cycle;
    return timers.cycle - start;
  }

  // Runs whole instructions until at least `n` MCTs have passed. Returns the MCTs run.
  runMcts(n) {
    let ran = 0;
    while (ran < n) ran += this.step();
    return ran;
  }

  // A DSKY key goes in as a 5-bit code on channel 015 and raises KEYRUPT1 (doc 7.4).
  pressKey(code5) {
    this.channels.values[KEYCODE_CHANNEL] = code5 & 0o37;
    this.cpu.requestInterrupt(RUPT.KEY1);
  }

  // PRO is channel 032 bit 14, active low: 0 means pressed. It raises no interrupt.
  setPro(down) {
    const v = this.channels.values;
    v[PRO_CHANNEL] = down ? v[PRO_CHANNEL] & ~PRO_BIT : v[PRO_CHANNEL] | PRO_BIT;
  }
}
