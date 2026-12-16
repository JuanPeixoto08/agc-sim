import { MASK15 } from './word.js';

// I/O channel store (15-bit values) with write listeners.
// Channels 1 and 2 are L and Q; the CPU maps them and they are not stored here.
export class Channels {
  constructor() {
    this.values = new Uint16Array(0o1000);
    this.listeners = new Set();
  }

  read(ch) {
    return this.values[ch & 0o777];
  }

  write(ch, value) {
    const v = value & MASK15;
    this.values[ch & 0o777] = v;
    for (const fn of this.listeners) fn(ch, v);
  }

  onWrite(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  reset() {
    this.values.fill(0);
  }
}
