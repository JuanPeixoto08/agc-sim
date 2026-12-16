import { RUPT } from './cpu.js';

// Scaler, TIME1-TIME6 counters and the DOWNRUPT timer (doc 5, 6, 7.1, 8.1).
// Time advances one MCT at a time through call(); the CPU is not involved except for interrupt requests.

export const TIME2 = 0o24, TIME1 = 0o25, TIME3 = 0o26, TIME4 = 0o27, TIME5 = 0o30, TIME6 = 0o31;
const SCALER2 = 3, SCALER1 = 4, OUT13 = 0o13, DOWN1 = 0o34, DOWN2 = 0o35;
const T6_ENABLE = 0o40000;     // channel 13 bit 15
const RADAR_ACTIVITY = 0o10;   // channel 13 bit 4
const IN31 = 0o31, IN32 = 0o32;

const SCALER_STEP = 3;         // each MCT adds 3 to the scaler counter
const SCALER_TICK = 80;
// DSKY flash clock, as yaAGC does it (agc_engine.c:542-543 DSKY_OVERFLOW 81920 and DSKY_FLASH_PERIOD 4; :1934
// DskyTimer += 3 per MCT; :1727-1731 the flash counter steps each time the timer passes 81920; :1733-1743 the
// lamps are in the flash-off phase when the counter is 0). So a phase is 81920/3 MCT = 0.32 s, the cycle is 4
// phases = 1.28 s, and the dark phase is 1 of 4 (75% duty on). yaAGC starts in the dark phase.
const DSKY_OVERFLOW = 81920, DSKY_FLASH_PERIOD = 4;
// Fictitious output channel 0163 (yaAGC's derived DSKY lamps, doc 7.3). Programs never read it and the CPU has no
// side effect on it. We write only bit 6 (040), meaning "flash-off phase now", on each change of phase; the DSKY
// model ANDs it with channel 011 bits 5-7. The Runner keeps this derived channel out of the channel log.
export const CH_FLASH = 0o163, FLASH_DARK = 0o40;        // and every 80 is one scaler tick: 1/3200 s
// DOWNRUPT follows the second of channels 034 and 035 by this many MCT. 20 ms is 1706.7 MCT; 1707 is the
// alignment measured against the oracle (1706 and 1708 both fall out of lockstep), not a plain conversion (doc 9.7).
export const DOWNRUPT_DELAY = 1707;

// PINC: counts up; +0 -> +1 is not special but -0 -> +1 is. Returns the new value, or -1 on overflow (to +0).
const pinc = (v) => (v === 0o37777 ? -1 : v === 0o77777 ? 1 : (v + 1) & 0o77777);

export class Timers {
  constructor(memory, cpu, channels) {
    this.mem = memory;
    this.cpu = cpu;
    this.channels = channels;
    channels.onWrite((ch) => this.channelWritten(ch));
    this.reset();
  }

  // Power-on: scaler at 0, DOWNRUPT requested at once (doc 8.1).
  reset() {
    this.cycle = 0;            // MCTs since reset
    this.phase = 0;            // scaler counter, 0-79
    this.dskyTimer = 0;        // yaAGC DskyTimer: +3 per MCT
    this.dskyFlash = 0;        // flash phase 0-3; 0 is the dark phase (the DSKY model starts lit: first 0.32 s differ)
    this.radarGate = 0;        // TIME5 periods counted since the radar activity bit was set
    this.wrote034 = false;
    this.wrote035 = false;
    this.downTime = 0;
    this.downPending = false;  // a DOWNRUPT is scheduled for cycle downTime
    this.cpu.requestInterrupt(RUPT.DOWN);
  }

  // Channels 034 and 035 are the downlink words: once both are written, DOWNRUPT follows 20 ms later.
  channelWritten(ch) {
    if (ch === DOWN1) this.wrote034 = true;
    else if (ch === DOWN2) this.wrote035 = true;
    if (this.wrote034 && this.wrote035) {
      this.wrote034 = this.wrote035 = false;
      this.downTime = this.cycle + DOWNRUPT_DELAY;
      this.downPending = true;
    }
  }

  // One MCT passes. Returns 0 for an ordinary MCT. When the scaler ticks and some counters need an
  // increment, the whole event steals k MCTs (this one included) from the CPU; k is returned and the
  // remaining k-1 MCTs have already been counted here.
  call() {
    this.mcts1();
    if (this.phase < SCALER_TICK) return 0;
    this.phase -= SCALER_TICK;
    const k = this.tick();
    for (let i = 1; i < k; i++) this.mcts1();
    return k;
  }

  mcts1() {
    this.cycle++;
    this.phase += SCALER_STEP;
    this.dskyTimer += SCALER_STEP;
    if (this.dskyTimer >= DSKY_OVERFLOW) {
      this.dskyTimer -= DSKY_OVERFLOW;
      this.dskyFlash = (this.dskyFlash + 1) % DSKY_FLASH_PERIOD;
      if (this.dskyFlash <= 1) this.channels.write(CH_FLASH, this.dskyFlash === 0 ? FLASH_DARK : 0);
    }
    if (this.downPending && this.cycle >= this.downTime) {
      this.downPending = false;
      this.cpu.requestInterrupt(RUPT.DOWN);
    }
  }

  // Advances `mcts` MCTs of wall time; counter steals are part of them. Returns the MCTs counted
  // (a steal that straddles the end is finished).
  advance(mcts) {
    let done = 0;
    while (done < mcts) done += Math.max(this.call(), 1);
    return done;
  }

  // A scaler tick: SCALER1 (channel 04) counts, carrying into SCALER2 (channel 03), and the phase
  // within the 10 ms frame decides which counters step (doc 6.2). Returns the number of increments.
  tick() {
    const v = this.channels.values;
    let s1 = v[SCALER1] + 1;
    if (s1 >= 0o40000) {
      s1 = 0;
      v[SCALER2] = (v[SCALER2] + 1) & 0o37777;
    }
    v[SCALER1] = s1;
    let k = 0;
    const phase = s1 & 0o37;
    if (phase === 0o20) {
      k += 1;
      if (!this.increment(TIME1, null)) {            // TIME1 overflow carries into TIME2: one more increment
        k += 1;
        this.increment(TIME2, null);
      }
      k += 1;
      this.increment(TIME3, RUPT.T3);
    } else if (phase === 0) {
      k += 1;
      this.increment(TIME5, RUPT.T5);
      if (v[OUT13] & RADAR_ACTIVITY) this.radarGate++;
    } else if (phase === 0o10) {
      k += 1;
      this.increment(TIME4, RUPT.T4);
    }
    if ((v[OUT13] & T6_ENABLE) && (s1 & 1)) {
      k += 1;
      this.decrementTime6();
    }
    this.watchInputs(s1);
    return k;
  }

  // HANDRUPT and RADARUPT, checked on every scaler tick (doc 5.1). Their timing is only roughly the hardware's.
  watchInputs(s1) {
    const v = this.channels.values;
    const cpu = this.cpu;
    // An armed trap fires when its input bits drop below all-ones, and disarms itself.
    const fire = (bit, ch, mask) => {
      if ((cpu.handTraps & bit) && (v[ch] & mask) !== mask) {
        cpu.handTraps &= ~bit;
        cpu.requestInterrupt(RUPT.HAND);
      }
    };
    fire(1, IN31, 0o77);
    fire(2, IN31, 0o7700);
    fire(4, IN32, 0o1777);
    // A radar cycle is 9 TIME5 periods with the activity bit set, ending at phase 036: it clears the bit and
    // raises RADARUPT. (yaAGC leaves RNRAD to its host; there is no radar data here.)
    if (this.radarGate === 9 && (s1 & 0o37) === 0o36) {
      this.radarGate = 0;
      this.channels.write(OUT13, v[OUT13] & ~RADAR_ACTIVITY);
      cpu.requestInterrupt(RUPT.RADAR);
    }
  }

  // PINC a counter. Returns true when it did not overflow; on overflow requests `rupt` (if any).
  increment(addr, rupt) {
    const e = this.mem.erasable;
    const n = pinc(e[addr]);
    if (n < 0) {
      e[addr] = 0;
      if (rupt) this.cpu.requestInterrupt(rupt);
      return false;
    }
    e[addr] = n;
    return true;
  }

  // DINC TIME6 towards zero. Finding +-0 requests T6RUPT and clears the enable (doc 6.2).
  decrementTime6() {
    const e = this.mem.erasable;
    const v = e[TIME6];
    if (v === 0 || v === 0o77777) {
      this.cpu.requestInterrupt(RUPT.T6);
      this.channels.write(OUT13, this.channels.values[OUT13] & ~T6_ENABLE);   // yaAGC does this through CpuWriteIO
    } else {
      // Ones' complement: 1 + -1 is -0, so a positive count passes through -0 on its way down.
      e[TIME6] = (v & 0o40000) ? v + 1 : v === 1 ? 0o77777 : v - 1;
    }
  }
}
