import { MASK15, MASK16 } from './word.js';

// Register addresses.
const A = 0, L = 1, Q = 2, EB = 3, FB = 4, Z = 5, BB = 6, ZERO = 7;
const CYR = 0o20, SR = 0o21, CYL = 0o22, EDOP = 0o23;

const EB_MASK = 0o3400;
const FB_MASK = 0o76000;
const BB_MASK = 0o76007;
const SUPERBANK_BIT = 0o100; // channel 07 bit 7
const FIXED_BANKS = 36;

// Erasable (8 banks x 256) and fixed (36 banks x 1024) memory, with the
// mapped registers at 0-7 and the editing registers at 020-023.
// Bank-register writes couple EB/FB/BB immediately; deferring that to the end
// of an instruction is the CPU's job.
export class Memory {
  constructor(channels) {
    this.channels = channels;
    this.erasable = new Uint16Array(8 * 256);
    this.fixed = new Uint16Array(FIXED_BANKS * 1024);
  }

  reset() {
    this.erasable.fill(0);
  }

  loadRope(rope) {
    this.fixed.fill(0);
    this.fixed.set(rope.subarray(0, this.fixed.length));
  }

  readFixed(bank, offset) {
    if (bank < 0 || bank >= FIXED_BANKS) return 0;
    return this.fixed[bank * 1024 + (offset & 0o1777)];
  }

  // Physical fixed bank seen through the switched window 2000-3777.
  switchedBank() {
    let bank = (this.erasable[FB] >> 10) & 0o37;
    if ((bank & 0o30) === 0o30 && (this.channels.read(7) & SUPERBANK_BIT)) bank += 0o10;
    return bank;
  }

  read(addr) {
    addr &= 0o7777;
    if (addr < 0o1400) {
      return addr === ZERO ? 0 : this.erasable[addr];
    }
    if (addr < 0o2000) {
      return this.erasable[((this.erasable[EB] >> 8) & 7) * 256 + (addr & 0o377)];
    }
    if (addr < 0o4000) return this.readFixed(this.switchedBank(), addr);
    return this.readFixed(addr < 0o6000 ? 2 : 3, addr);
  }

  write(addr, value) {
    addr &= 0o7777;
    const e = this.erasable;
    if (addr < 0o1400) {
      this.writeUnswitched(addr, value);
    } else if (addr < 0o2000) {
      e[((e[EB] >> 8) & 7) * 256 + (addr & 0o377)] = value & MASK15;
    }
    // Fixed memory ignores writes.
  }

  writeUnswitched(addr, value) {
    const e = this.erasable;
    switch (addr) {
      case A: case L: case Q:
        e[addr] = value & MASK16;
        return;
      case ZERO:
        return;
      case EB:
        e[EB] = value & EB_MASK;
        e[BB] = (e[FB] & FB_MASK) | (e[EB] >> 8);
        return;
      case FB:
        e[FB] = value & FB_MASK;
        e[BB] = (e[FB] & FB_MASK) | (e[EB] >> 8);
        return;
      case BB: {
        const bb = value & BB_MASK;
        e[BB] = bb;
        e[FB] = bb & FB_MASK;
        e[EB] = (bb & 7) << 8;
        return;
      }
      case CYR: {
        const v = value & MASK15;
        e[addr] = (v >> 1) | ((v & 1) << 14);
        return;
      }
      case SR: {
        const v = value & MASK15;
        e[addr] = (v >> 1) | (v & 0o40000);
        return;
      }
      case CYL: {
        const v = value & MASK15;
        e[addr] = ((v << 1) | (v >> 14)) & MASK15;
        return;
      }
      case EDOP:
        e[addr] = ((value & MASK15) >> 7) & 0o177;
        return;
      default:
        e[addr] = value & MASK15;
    }
  }
}
