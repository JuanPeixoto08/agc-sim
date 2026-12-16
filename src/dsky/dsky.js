// DSKY model: decodes channel 010 relay words and channel 011 lamp bits (doc 7.2, 7.3).
// It changes only through channel writes and never reads CPU state. The keyboard goes the other way through
// agc.pressKey / agc.setPro (channel 015 + KEYRUPT1, PRO on channel 032 bit 14).

// 5-bit keycodes for channel 015 (doc 7.4). PRO is not here: it goes through agc.setPro.
export const KEYCODES = Object.freeze({
  0: 0o20, 1: 0o01, 2: 0o02, 3: 0o03, 4: 0o04, 5: 0o05, 6: 0o06, 7: 0o07, 8: 0o10, 9: 0o11,
  VERB: 0o21, RSET: 0o22, KEYREL: 0o31, PLUS: 0o32, MINUS: 0o33, ENTR: 0o34, CLR: 0o36, NOUN: 0o37,
});

// Digit (index) -> 5-bit relay code (doc 7.2, cross-checked with RELTAB). Code 0 is blank.
export const DIGIT_CODES = Object.freeze([0o25, 0o03, 0o31, 0o33, 0o17, 0o36, 0o34, 0o23, 0o35, 0o37]);

const CODE_TO_DIGIT = new Map(DIGIT_CODES.map((c, d) => [c, d]));

// 5-bit relay code -> 0..9, or null for blank (0) and for any code that is not a digit.
export function digitFromCode(code5) {
  const d = CODE_TO_DIGIT.get(code5 & 0o37);
  return d === undefined ? null : d;
}

// Splits a channel 010 word: row = bits 15-12, bit11, left = bits 10-6 (shift 5), right = bits 5-1 (digits or null).
export function decodeRelayWord(word) {
  return {
    row: (word >> 11) & 0o17,
    bit11: (word & 0o2000) !== 0,
    left: digitFromCode((word >> 5) & 0o37),
    right: digitFromCode(word & 0o37),
  };
}

// Row 014 lamp bits (1 = LSB). Bits 1 and 2 (PRIO DISP, NO DAP) are NOT confirmed by the sources behind the
// reference doc (see its section 9, item 6); their order here is from general knowledge. Bits 7 and 10 are
// equally unconfirmed and are not decoded.
const ROW14_LAMPS = [
  ['prioDisp', 0o1], ['noDap', 0o2], ['vel', 0o4], ['noAtt', 0o10], ['alt', 0o20], ['gimbalLock', 0o40],
  ['tracker', 0o200], ['prog', 0o400],
];
// Channel 011 lamp bits (doc 7.3). Bit 6 asks for the V/N flash; it shows as flashVerbNoun only in the dark phase.
const CH11_LAMPS = [
  ['issWarning', 0o1], ['compActy', 0o2], ['uplinkActy', 0o4], ['temp', 0o10], ['keyRel', 0o20], ['oprErr', 0o100],
];
const CH11_FLASH = 0o40;

// Each row's relay word is latched as written. +/- signs live on separate rows (bit 11 of each).
const ROW = { PROG: 0o13, VERB: 0o12, NOUN: 0o11, LAMPS: 0o14 };
// [row, which field] for each register digit, in display order.
const REG_DIGITS = {
  r1: [[0o10, 'right'], [0o7, 'left'], [0o7, 'right'], [0o6, 'left'], [0o6, 'right']],
  r2: [[0o5, 'left'], [0o5, 'right'], [0o4, 'left'], [0o4, 'right'], [0o3, 'left']],
  r3: [[0o3, 'right'], [0o2, 'left'], [0o2, 'right'], [0o1, 'left'], [0o1, 'right']],
};
const SIGN_ROWS = { r1: [0o7, 0o6], r2: [0o5, 0o4], r3: [0o2, 0o1] };

export class DskyModel {
  constructor(agc) {
    this.agc = agc;
    this.listeners = new Set();
    this.rows = new Uint16Array(16);   // latched channel 010 word per row
    this.ch11 = 0;
    this.flashDark = false;   // fictitious channel 0163 bit 6: the flash-off phase (the machine's clock, doc 7.3)
    this.state = null;
    this.#decode();
    // Channels.reset() keeps listeners, so one subscription lasts for the model's life.
    agc.channels.onWrite((ch, value) => this.#onWrite(ch, value));
  }

  // Blanks all digits, signs and lamps. The Runner calls this next to agc.reset(); src/core does not know the DSKY.
  reset() {
    this.rows.fill(0);
    this.ch11 = 0;
    this.flashDark = false;
    this.#decode();
    this.#emit();
  }

  // fn() fires after each channel 010/011 write that changed the display. Returns an unsubscribe function.
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #onWrite(ch, value) {
    if (ch === 0o10) {
      const row = (value >> 11) & 0o17;
      if (this.rows[row] === value) return;
      this.rows[row] = value;
    } else if (ch === 0o11) {
      const v = value & 0o77777;
      if (this.ch11 === v) return;
      this.ch11 = v;
    } else if (ch === 0o163) {
      const dark = (value & CH11_FLASH) !== 0;
      if (this.flashDark === dark) return;
      this.flashDark = dark;
    } else return;
    this.#decode();
    this.#emit();
  }

  #emit() {
    for (const fn of this.listeners) fn(this.state);
  }

  #digit(row, side) {
    return decodeRelayWord(this.rows[row])[side];
  }

  #pair(row) {
    const w = decodeRelayWord(this.rows[row]);
    return [w.left, w.right];
  }

  // Rebuilds `state` as a fresh plain object (never mutated afterwards, so it is safe to hold).
  #decode() {
    const lamps = {};
    for (const [name, bit] of ROW14_LAMPS) lamps[name] = (this.rows[ROW.LAMPS] & bit) !== 0;
    for (const [name, bit] of CH11_LAMPS) lamps[name] = (this.ch11 & bit) !== 0;
    // KEY REL and OPR ERR blink: off during the flash-off phase (doc 7.3, channel 0163 bits 5 and 7).
    if (this.flashDark) lamps.keyRel = lamps.oprErr = false;
    const reg = (key) => {
      const [plusRow, minusRow] = SIGN_ROWS[key];
      const plus = (this.rows[plusRow] & 0o2000) !== 0;
      const minus = (this.rows[minusRow] & 0o2000) !== 0;
      // Both lit is not a real display state; show the minus.
      return { sign: minus ? '-' : plus ? '+' : '', digits: REG_DIGITS[key].map(([r, s]) => this.#digit(r, s)) };
    };
    this.state = {
      prog: this.#pair(ROW.PROG),
      verb: this.#pair(ROW.VERB),
      noun: this.#pair(ROW.NOUN),
      r1: reg('r1'),
      r2: reg('r2'),
      r3: reg('r3'),
      lamps,
      /** True when ch11 bit 6 asks for flashing AND the flash-off phase is on: the verb/noun digits are DARK now. */
      flashVerbNoun: (this.ch11 & CH11_FLASH) !== 0 && this.flashDark,
    };
  }
}

// The relay layout tables above, for the reference card in the web page (read-only views of the decode tables).
export const RELAY_LAYOUT = Object.freeze({ ROW, REG_DIGITS, SIGN_ROWS, ROW14_LAMPS, CH11_LAMPS, CH11_FLASH });
