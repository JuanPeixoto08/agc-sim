// One-word disassembler for the debug panel (display only). The names come from the assembler's mnemonic table.
import { OPCODES, EXTENDED_INDEX } from '../asm/opcodes.js';

const entries = Object.entries(OPCODES).filter(([, d]) => !d.alias);
const IMPLIED = { plain: new Map(), extended: new Map() };
for (const [name, d] of entries) {
  if (d.kind === 'implied' && !d.noop) IMPLIED[d.extra ? 'extended' : 'plain'].set(d.code, name);
}
const BASIC = entries.filter(([, d]) => d.kind === 'basic');
const EXTRA = [...entries.filter(([, d]) => d.kind === 'extra'), ['INDEX', EXTENDED_INDEX]];

const FIXED_START = 0o2000;
const oct = (n, w) => n.toString(8).padStart(w, '0');

// word: 15-bit instruction word. extend: the extracode flag is set for this word.
// address: where the word lives (optional); it decides NOOP, which is CA A in erasable and TCF next in fixed.
export function disassemble(word, { extend = false, address } = {}) {
  word &= 0o77777;
  const noop = entries.find(([, d]) => d.noop);
  if (!extend && noop) {
    if (word === noop[1].code && (address === undefined || address < FIXED_START)) return noop[0];
    if (address !== undefined && address >= FIXED_START && word === (0o10000 | ((address + 1) & 0o7777))) return noop[0];
  }
  const implied = IMPLIED[extend ? 'extended' : 'plain'].get(word);
  if (implied) return implied;
  for (const [name, d] of extend ? EXTRA : BASIC) {
    if (word >> d.addrBits !== d.code >> d.addrBits) continue;
    const mask = (1 << d.addrBits) - 1;
    let field = word & mask;
    if (d.fixedOnly && field < FIXED_START) continue;
    if (d.kPlus1) field = (field - 1) & mask;
    return `${name} ${oct(field, d.addrBits === 9 ? 2 : 4)}`;
  }
  return `OCT ${oct(word, 5)}`;
}
