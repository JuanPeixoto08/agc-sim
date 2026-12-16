// Assembler address values, modelled on yaYUL's segmented addresses so that
// location counters, symbol values and operands behave exactly like yaYUL's.
//
// A pseudo-address is one linear number for all memory:
//   00000-01377  unswitched erasable
//   01400-03777  switched erasable, bank = value / 0400
//   04000-07777  fixed-fixed (banks 02 and 03)
//   010000-0107777  fixed bank N at 010000 + N*02000 (N = 00-37)
//   0110000-0117777 superbank banks 40-43
// An address also carries the S-register form the CPU would use
// (sreg, 12 bits) and the bank fields. `constant` marks numbers defined with
// EQUALS / "=" that have not been turned into addresses yet.

export const INVALID = Object.freeze({
  invalid: true, constant: false, address: false, sreg: 0, erasable: false, fixed: false,
  unbanked: false, banked: false, eb: 0, fb: 0, sup: false, overflow: false, value: 0,
});

const make = (fields) => ({ ...INVALID, invalid: false, ...fields });

// A low erasable register, e.g. $4 (FB) used by the implied forms.
export const register = (n) => make({ address: true, erasable: true, unbanked: true, sreg: n, value: n });

// Pseudo-address -> address. Returns INVALID outside 0-0117777.
export function fromPseudo(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0o117777) return INVALID;
  if (value <= 0o1377) return make({ address: true, erasable: true, unbanked: true, sreg: value, value });
  if (value <= 0o3777) {
    return make({ address: true, erasable: true, banked: true, sreg: 0o1400 + (value & 0o377), eb: value >> 8, value });
  }
  if (value <= 0o7777) return make({ address: true, fixed: true, unbanked: true, sreg: value, value });
  const sup = value >= 0o110000;
  const fb = sup ? (value - 0o30000) >> 10 : (value - 0o10000) >> 10;
  return make({ address: true, fixed: true, banked: true, sreg: 0o2000 + (value & 0o1777), fb, sup, value });
}

// Advances a location counter (or an address operand) by `inc` words, the way
// yaYUL does: within the current memory region only. Leaving the region sets
// `overflow` and pins sreg at the region's edge. Increments of 010000 or more
// also step the bank number (yaYUL applies them twice; kept for parity).
export function incPc(a, inc) {
  let bankInc;
  if (inc >= 0) {
    bankInc = 7 & (inc >> 12);
    inc &= 0o7777;
  } else {
    bankInc = -(7 & (-inc >> 12));
    inc = -(0o7777 & -inc);
  }
  const n = { ...a };
  if (n.invalid) return n;
  if (n.constant) {
    // Small constants become unswitched erasable addresses; others stay put.
    if (n.value < 0 || n.value >= 0o1400) return n;
    Object.assign(n, { constant: false, address: true, erasable: true, fixed: false, banked: false,
      unbanked: true, eb: 0, fb: 0, sup: false, sreg: n.value });
  }
  if (n.overflow) return n;

  const i = n.sreg + inc;
  n.sreg = i & 0o7777;
  if (n.banked && n.erasable) n.eb = (n.eb + bankInc) & 7;
  else if (n.banked && n.fixed) n.fb = (n.fb + bankInc) & 0o37;
  if (n.fixed && bankInc !== 0 && n.fb === 0) {
    Object.assign(n, { erasable: true, fixed: false, banked: false, unbanked: true, eb: 0, fb: 0, sup: false });
  }

  let min;
  let max;
  if (n.erasable) {
    if (n.unbanked) [min, max] = [0, 0o1377];
    else { [min, max] = [0o1400, 0o1777]; n.eb = (n.eb + bankInc) & 7; }
  } else if (n.banked) {
    [min, max] = [0o2000, 0o3777];
    n.fb = (n.fb + bankInc) & 0o37;
  } else {
    [min, max] = [0o4000, 0o7777];
  }
  if (i < min) { n.overflow = true; n.sreg = min; } else if (i > max) { n.overflow = true; n.sreg = max; }

  if (n.unbanked) n.value = n.sreg;
  else if (n.erasable) n.value = (n.sreg - 0o1400) + 0o400 * n.eb;
  else {
    n.value = 0o10000 + (n.sreg - 0o2000) + 0o2000 * n.fb;
    if (n.sup && n.fb >= 0o30) n.value += 0o10 * 0o2000;
  }
  return n;
}

// Fixed bank holding a fixed-memory location counter, or -1.
export function fixedBankOf(pc) {
  if (pc.invalid || !pc.address || !pc.fixed) return -1;
  if (pc.banked) return pc.fb + (pc.fb >= 0o20 && pc.sup ? 0o10 : 0);
  return pc.sreg >> 10;
}

// Bank-usage contribution of a location counter: [bank, words used] or null.
export function usageOf(pc) {
  if (pc.invalid || !pc.address || !pc.fixed || pc.overflow) return null;
  if (pc.banked) return [pc.fb + 0o10 * (pc.sup ? 1 : 0), pc.sreg - 0o2000];
  if (pc.sreg >= 0o4000 && pc.sreg < 0o6000) return [2, pc.sreg - 0o4000];
  if (pc.sreg >= 0o6000) return [3, pc.sreg - 0o6000];
  return null;
}

export const sameAddress = (a, b) =>
  !!a && !!b && Object.keys(INVALID).every((k) => a[k] === b[k]);
