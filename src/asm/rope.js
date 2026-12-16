// Rope layout helpers and the per-bank "bugger word" checksums that yaYUL
// appends to every fixed bank it used.

export const ROPE_BANKS = 36; // fixed banks 00-43

const o = (n, w) => n.toString(8).padStart(w, '0');

// CPU address of a rope word: banks 02/03 are fixed-fixed (04000-07777),
// every other bank is seen through the switched window 02000-03777.
export function cpuAddress(bank, offset) {
  if (bank === 2) return 0o4000 + offset;
  if (bank === 3) return 0o6000 + offset;
  return 0o2000 + offset;
}

// Ones' complement 15-bit word <-> signed integer, for the checksum sum.
const toInt = (w) => ((w & 0o40000) ? -(~w & 0o77777) : w);
const toWord = (n) => (n >= 0 ? n : ~(-n) & 0o77777);

// Bank-sum addition: ones' complement add with end-around carry. A -0 operand
// counts as +0 and a zero result is +0.
export function sumAdd(a, b) {
  let s = toInt(a) + toInt(b);
  if (s > 16383) s = s - 16384 + 1;
  else if (s < -16383) s = s + 16384 - 1;
  return toWord(s);
}

// For every bank with `used[bank]` > 0 words (the highest location reached in
// that bank), yaYUL appends up to two "TC self" words and then the bugger word,
// chosen so that the ones' complement sum of the bank equals +bank or -bank:
//   sum   = sumAdd over words 0 .. n-1 (including the TC-self words)
//   word  = sum >= +0 ? sumAdd(bank, ~sum) : sumAdd(~bank, ~sum)
// A bank with no free slot for this is an error, as in yaYUL.
// The error names the last source line that stored a word in the bank.
export function addBuggerWords(rope, written, used, listing, errors) {
  for (let bank = 0; bank < ROPE_BANKS; bank++) {
    let n = used[bank];
    if (!(n > 0)) continue;
    const base = bank * 1024;
    const put = (word, auto) => {
      if (written[base + n] || rope[base + n] !== 0) {
        const last = listing.findLast((e) => e.bank === bank && e.file);
        errors.push({ file: last?.file ?? null, lineNo: last?.lineNo ?? 0,
          message: `Bank ${o(bank, 2)} is full: no room for its bugger word at ${o(bank, 2)},${o(cpuAddress(bank, n), 4)}` });
        return false;
      }
      rope[base + n] = word;
      listing.push({ file: null, lineNo: 0, bank, addr: cpuAddress(bank, n), word, auto });
      n++;
      return true;
    };
    if (n < 0o1776 && !put(cpuAddress(bank, n), 'tc-self')) continue;
    if (n < 0o1777 && !put(cpuAddress(bank, n), 'tc-self')) continue;
    if (n >= 0o2000) continue;
    let sum = 0;
    for (let i = 0; i < n; i++) sum = sumAdd(sum, rope[base + i]);
    const word = (sum & 0o40000) === 0
      ? sumAdd(bank, ~sum & 0o77777)
      : sumAdd(~bank & 0o77777, ~sum & 0o77777);
    put(word, 'bugger');
  }
}
