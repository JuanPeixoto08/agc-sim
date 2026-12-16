// 15/16-bit ones' complement word helpers for the AGC.
// +0 = 00000 and -0 = 77777 are distinct. No two's-complement shortcuts.

export const MASK15 = 0o77777;
export const MASK16 = 0o177777;

// Copy bit 15 (sign) into bit 16: 15-bit word -> 16-bit word.
export function signExtend(w15) {
  return (w15 & 0o77777) | ((w15 << 1) & 0o100000);
}

// Keep bits 1-14 and move bit 16 (true sign) into bit 15; bit 15 (overflow) is dropped.
export function overflowCorrect(w16) {
  return (w16 & 0o37777) | ((w16 >> 1) & 0o40000);
}

// 16-bit ones' complement add with end-around carry. May show overflow (bits 16/15 differ).
export function add16(a16, b16) {
  let s = (a16 & MASK16) + (b16 & MASK16);
  if (s & 0o200000) s = (s + 1) & MASK16;
  return s & MASK16;
}

// 15-bit ones' complement add (no overflow information; the result wraps on 15 bits).
export function add15(a, b) {
  let s = (a & MASK15) + (b & MASK15);
  if (s & 0o100000) s = (s + 1) & MASK15;
  return s & MASK15;
}

export function neg15(w) {
  return ~w & MASK15;
}

export function neg16(w) {
  return ~w & MASK16;
}

export function isPlusZero(w) {
  return w === 0;
}

export function isMinusZero15(w) {
  return w === MASK15;
}

// 15-bit word -> JS number; -0 is returned as -0.
export function toNumber15(w) {
  w &= MASK15;
  if (w & 0o40000) return -(~w & 0o37777);
  return w;
}

// JS number (-0 included) -> 15-bit word. Magnitude must be <= 037777.
export function fromNumber15(n) {
  if (Object.is(n, -0)) return MASK15;
  if (n < 0) return ~(-n) & MASK15;
  return n & MASK15;
}

// Overflow of a 16-bit value: 01 -> +1, 10 -> -1, else 0.
export function overflowOf(a16) {
  const hi = (a16 >> 14) & 3;
  if (hi === 1) return 1;
  if (hi === 2) return -1;
  return 0;
}
