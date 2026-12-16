// Mnemonic table (pure data). See docs/reference/agc-hardware.md section 3.
//
// kind 'basic'     instruction word = code + address (addrBits wide)
// kind 'extra'     same, but only valid right after EXTEND (the source writes
//                  EXTEND explicitly; the table does not insert it)
// kind 'implied'   complete word `code`, no operand. `extra: true` means the
//                  source must write EXTEND before it (ZQ, DCOM, SQUARE, EDRUPT)
// kind 'directive' assembler directive; `code` is null
//
// Optional fields:
//   kPlus1     the address field holds K+1 (DAS, DXCH, DCA, DCS)
//   fixedOnly  operand must lie in fixed memory (address >= 02000): the QC bits
//              of the word are part of the address (TCF, BZF, BZMF)
//   noop       NOOP: word `code` in erasable memory, "TCF here+1" in fixed memory
//   alias      this mnemonic is another spelling of the named entry (CAF = CA)
//
// INDEX after EXTEND is an extracode with a 12-bit address that keeps the
// extracode flag set; it is described by EXTENDED_INDEX below.

const basic = (code, addrBits, more = {}) => ({ kind: 'basic', code, addrBits, ...more });
const extra = (code, addrBits, more = {}) => ({ kind: 'extra', code, addrBits, ...more });
const implied = (code, more = {}) => ({ kind: 'implied', code, addrBits: 0, ...more });
const directive = () => ({ kind: 'directive', code: null, addrBits: 0 });

export const OPCODES = {
  // Basic instructions
  TC: basic(0o00000, 12),
  CCS: basic(0o10000, 10),
  TCF: basic(0o10000, 12, { fixedOnly: true }),
  DAS: basic(0o20000, 10, { kPlus1: true }),
  LXCH: basic(0o22000, 10),
  INCR: basic(0o24000, 10),
  ADS: basic(0o26000, 10),
  CA: basic(0o30000, 12),
  CAF: basic(0o30000, 12, { alias: 'CA' }),
  CS: basic(0o40000, 12),
  INDEX: basic(0o50000, 10),
  DXCH: basic(0o52000, 10, { kPlus1: true }),
  TS: basic(0o54000, 10),
  XCH: basic(0o56000, 10),
  AD: basic(0o60000, 12),
  MASK: basic(0o70000, 12),

  // Extracodes (after EXTEND)
  READ: extra(0o00000, 9),
  WRITE: extra(0o01000, 9),
  RAND: extra(0o02000, 9),
  WAND: extra(0o03000, 9),
  ROR: extra(0o04000, 9),
  WOR: extra(0o05000, 9),
  RXOR: extra(0o06000, 9),
  DV: extra(0o10000, 10),
  BZF: extra(0o10000, 12, { fixedOnly: true }),
  MSU: extra(0o20000, 10),
  QXCH: extra(0o22000, 10),
  AUG: extra(0o24000, 10),
  DIM: extra(0o26000, 10),
  DCA: extra(0o30000, 12, { kPlus1: true }),
  DCS: extra(0o40000, 12, { kPlus1: true }),
  SU: extra(0o60000, 10),
  BZMF: extra(0o60000, 12, { fixedOnly: true }),
  MP: extra(0o70000, 12),

  // Implied-address forms (exact words, reference doc section 3.4)
  XXALQ: implied(0o00000),
  XLQ: implied(0o00001),
  RETURN: implied(0o00002),
  RELINT: implied(0o00003),
  INHINT: implied(0o00004),
  EXTEND: implied(0o00006),
  NOOP: implied(0o30000, { noop: true }),
  COM: implied(0o40000),
  DOUBLE: implied(0o60000),
  DDOUBL: implied(0o20001),
  ZL: implied(0o22007),
  ZQ: implied(0o22007, { extra: true }),
  OVSK: implied(0o54000),
  TCAA: implied(0o54005),
  DTCF: implied(0o52005),
  DTCB: implied(0o52006),
  RESUME: implied(0o50017),
  SQUARE: implied(0o70000, { extra: true }),
  DCOM: implied(0o40001, { extra: true }),
  EDRUPT: implied(0o07000, { extra: true }),

  // Directives
  SETLOC: directive(),
  BANK: directive(),
  BLOCK: directive(),
  EQUALS: directive(),
  '=': directive(),
  ERASE: directive(),
  DEC: directive(),
  '2DEC': directive(),
  OCT: directive(),
  ADRES: directive(),
  CADR: directive(),
  GENADR: directive(),
  FCADR: directive(),
  '2FCADR': directive(),
  'EBANK=': directive(),
  'SBANK=': directive(),
  COUNT: directive(),
};

// INDEX immediately after EXTEND: 12-bit address, extracode flag stays set.
export const EXTENDED_INDEX = extra(0o50000, 12, { keepsExtend: true });

// Directives that are accepted and ignored.
export const IGNORED_DIRECTIVES = new Set(['COUNT', 'EBANK=', 'SBANK=']);
