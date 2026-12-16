// yaYUL .bin <-> rope image.
// File: big-endian 16-bit words, (data15 << 1) | parity, banks ordered
// 02, 03, 00, 01, 04, 05, ... 043. The rope is indexed by logical bank:
// rope[bank * 1024 + offset] holds 15-bit data.
const BANKS = 36;
const WORDS = 1024;

// Logical bank <-> position in the file (banks below 4 are XORed with 2).
const filePos = (bank) => (bank < 4 ? bank ^ 2 : bank);

export function parseBin(bytes) {
  if (bytes.length % 2) throw new Error('rope file has an odd number of bytes');
  const nBanks = bytes.length / (2 * WORDS);
  if (nBanks > BANKS) throw new Error(`rope file has more than ${BANKS} banks`);
  const rope = new Uint16Array(BANKS * WORDS);
  const nWords = bytes.length / 2;
  for (let i = 0; i < nWords; i++) {
    const raw = (bytes[2 * i] << 8) | bytes[2 * i + 1];
    const pos = Math.floor(i / WORDS);
    const bank = pos < 4 ? pos ^ 2 : pos;
    rope[bank * WORDS + (i % WORDS)] = raw >> 1;
  }
  return rope;
}

// Parity bit is written as 0, as yaYUL does by default.
export function toBin(rope) {
  const out = new Uint8Array(BANKS * WORDS * 2);
  for (let bank = 0; bank < BANKS; bank++) {
    let o = filePos(bank) * WORDS * 2;
    for (let i = 0; i < WORDS; i++) {
      const raw = (rope[bank * WORDS + i] & 0o77777) << 1;
      out[o++] = raw >> 8;
      out[o++] = raw & 0xff;
    }
  }
  return out;
}
