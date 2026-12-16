import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble } from '../src/asm/assemble.js';
import { toBin, parseBin } from '../src/core/binfile.js';
import { refPath, skipUnlessRef } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, 'fixtures', 'asm');
const EXAMPLES = resolve(here, '..', 'web', 'examples');
const YAYUL = refPath('build', 'yaYUL.exe');

const mem = (files) => (name) => {
  if (!(name in files)) throw Object.assign(new Error(`no such file ${name}`), { code: 'ENOENT' });
  return files[name];
};
const asm = (text) => assemble('T.agc', mem({ 'T.agc': text }));
const fixed = (rope, addr, n) => Array.from(rope.slice(2 * 1024 + (addr - 0o4000), 2 * 1024 + (addr - 0o4000) + n));
const fromDir = (dir) => (name) => readFileSync(join(dir, name), 'utf8');
const o = (n, w = 5) => n.toString(8).padStart(w, '0');

test('minimal program', () => {
  const r = asm('\tSETLOC\t4000\n\tINHINT\n\tCA\tK\n\tTCF\t-1\nK\tOCT\t5\n');
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  // INHINT = TC 4; CA K = 3 0000 + 4003; TCF -1 = 1 0000 + 4001.
  assert.deepEqual(fixed(r.rope, 0o4000, 4), [0o00004, 0o34003, 0o14001, 0o00005]);
  assert.deepEqual(r.symbols.get('K'), { bank: 2, addr: 0o4003 });
});

test('extracode', () => {
  const r = asm('\tSETLOC\t4000\n\tEXTEND\n\tWRITE\t10\n');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(fixed(r.rope, 0o4000, 2), [0o00006, 0o01010]);
});

test('K+1 forms and INDEX after EXTEND', () => {
  const r = asm([
    '\tSETLOC\t4000',
    '\tDXCH\t10',
    '\tDAS\t20',
    '\tEXTEND',
    '\tDCA\tD',
    '\tEXTEND',
    '\tDCS\tD',
    '\tEXTEND',
    '\tINDEX\tD',
    '\tDCA\tD',
    'D\t2DEC\t1 B-28',
  ].join('\n'));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(fixed(r.rope, 0o4000, 10),
    [0o52011, 0o20021, 6, 0o34012, 6, 0o44012, 6, 0o54011, 0o34012, 0]);
});

test('data directives produce ones\' complement words', () => {
  const r = asm('\tSETLOC\t4000\n\tDEC\t5\n\tDEC\t-5\n\t2DEC\t-1 B-28\n\tOCT\t77777\n\tDEC\t-0\n');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(fixed(r.rope, 0o4000, 6), [5, 0o77772, 0o77777, 0o77776, 0o77777, 0o77777]);
});

test('errors do not produce a rope', () => {
  const r = asm('\tSETLOC\t4000\n\tINHINT\n\tCAX\t5\n');
  assert.equal(r.ok, false);
  assert.equal(r.rope, null);
  assert.equal(r.errors.length, 1);
  assert.deepEqual(r.errors[0], { file: 'T.agc', lineNo: 3, message: 'Unknown opcode "CAX"' });
});

test('operands that the instruction cannot reach are errors', () => {
  const cases = [
    ['\tCCS\tK', /not reachable/],           // CCS is K10: fixed address
    ['\tTCF\t100', /not reachable/],         // TCF needs fixed memory
    ['\tEXTEND\n\tREAD\t1000', /not reachable/], // channel field is 9 bits
    ['\tCAF\t100', /not in fixed memory/],
    ['\tDCA\tK', /EXTEND/],                  // missing EXTEND
    ['\tEXTEND\n\tCA\tK', /EXTEND/],         // EXTEND before a basic instruction
    ['\tCA\tNOPE', /Symbol "NOPE"/],
  ];
  for (const [src, re] of cases) {
    const r = asm(`\tSETLOC\t4000\n${src}\nK\tOCT\t1\n`);
    assert.equal(r.ok, false, src);
    assert.equal(r.errors.length, 1, src);
    assert.match(r.errors[0].message, re, src);
  }
});

test('yaYUL quirks that are only warnings keep the rope', () => {
  const r = asm([
    'A\tEQUALS\t0',
    '\tTC\t4000',          // no SETLOC yet: not stored (yaYUL drops it silently)
    '\tSETLOC\t4000',
    '\tTS\tK',             // 04001 in a K10 field with TS's own quarter code: truncated
    'K\tOCT\t1',
    '\tBANK\t4',
    'FAR\tTC\tOTHER',      // bank 04 -> bank 05: yaYUL does not check
    '\tBANK\t5',
    'OTHER\tTC\tFAR',
  ].join('\n'));
  assert.deepEqual(r.errors, []);
  assert.ok(r.rope);
  assert.deepEqual(r.warnings.map((w) => w.lineNo), [2, 4, 7, 9]);
  assert.match(r.warnings[1].message, /truncated/);
  assert.match(r.warnings[2].message, /another bank/);
  assert.equal(r.rope[2 * 1024], 0o54001);
});

test('symbol table uses CPU addresses', () => {
  const r = asm('Q\t=\t2\n\tSETLOC\t1500\nE\tERASE\n\tSETLOC\t4000\nF\tTC\tF\n\tBANK\t11\nG\tTC\tG\n');
  assert.deepEqual(r.symbols.get('Q'), { bank: null, addr: 2 });
  assert.deepEqual(r.symbols.get('E'), { bank: 3, addr: 0o1500 });
  assert.deepEqual(r.symbols.get('F'), { bank: 2, addr: 0o4000 });
  assert.deepEqual(r.symbols.get('G'), { bank: 0o11, addr: 0o2000 });
});

test('messages for beginners', () => {
  const only = (src) => {
    const r = asm(src);
    assert.equal(r.errors.length, 1, src);
    return r.errors[0].message;
  };
  // Implied forms name themselves and the missing register.
  assert.equal(only('\tSETLOC\t4000\nSUB\tRETURN\n'), 'RETURN means "TC Q", but Q is not defined: add "Q EQUALS 2"');
  assert.equal(only('\tSETLOC\t4000\n\tCOM\n'), 'COM means "CS A", but A is not defined: add "A EQUALS 0"');
  assert.equal(only('\tSETLOC\t4000\n\tDTCB\n'), 'DTCB means "DXCH Z", but Z is not defined: add "Z EQUALS 5"');
  assert.equal(only('\tSETLOC\t1000\n\tNOOP\n'), 'NOOP means "CA A", but A is not defined: add "A EQUALS 0"');
  // No SETLOC yet.
  assert.equal(only('\tCA\tK\nK\tOCT\t5\n'), 'No location set: start the program with SETLOC 4000');
  // Numbers outside the address space.
  assert.equal(only('\tSETLOC\t4000\n\tCA\t200000\n'), 'Operand 200000 is out of range (0-117777)');
  // Missing operands.
  assert.equal(only('\tSETLOC\t4000\n\tINDEX\n'), 'INDEX operand is missing');
  assert.equal(only('\tSETLOC\t4000\n\tEBANK=\n'), 'EBANK= operand is missing');
  // Lower case.
  assert.equal(only('\tSETLOC\t4000\n\tca\t5\n'), 'Unknown opcode "ca" (mnemonics are upper case: CA)');
  assert.equal(only('\tsetloc\t4000\n'), 'Unknown opcode "setloc" (mnemonics are upper case: SETLOC)');
  assert.equal(only('\tSETLOC\t4000\n\tfoo\t5\n'), 'Unknown opcode "foo"');
});

test('an instruction with no operand refers to itself, with a warning', () => {
  const r = asm('\tSETLOC\t4000\n\tTC\n\tCA\n');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(fixed(r.rope, 0o4000, 2), [0o4000, 0o34001]);
  assert.deepEqual(r.warnings.map((w) => w.message), [
    'TC has no operand; it refers to its own location',
    'CA has no operand; it refers to its own location',
  ]);
});

test('a full bank is reported on the last line that stored a word there', () => {
  const r = asm('\tSETLOC\t27776\n\tOCT\t1\n\tOCT\t2\n\tSETLOC\t4000\n\tTC\t4000\n');
  assert.deepEqual(r.errors, [{ file: 'T.agc', lineNo: 3, message: 'Bank 07 is full: no room for its bugger word at 07,3777' }]);
});

test('duplicate labels are errors', () => {
  const r = asm('\tSETLOC\t4000\nX\tOCT\t1\nX\tOCT\t2\n');
  assert.equal(r.ok, false);
  assert.match(r.errors[0].message, /"X" is defined more than once/);
});

test('listing covers every emitted word, bugger words included', () => {
  const r = asm('\tSETLOC\t4000\n\tINHINT\n\tCA\tK\n\tTCF\t-1\nK\tOCT\t5\n');
  const byAddr = new Map(r.listing.map((e) => [e.bank * 1024 + (e.addr & 0o1777), e]));
  for (let i = 0; i < r.rope.length; i++) {
    if (r.rope[i] !== 0) assert.ok(byAddr.has(i), `word at index ${i} is not in the listing`);
  }
  const ca = r.listing.find((e) => e.addr === 0o4001);
  assert.deepEqual(ca, { file: 'T.agc', lineNo: 3, bank: 2, addr: 0o4001, word: 0o34003 });
  // Bank 02 used 4 words: two "TC self" words then the bugger word.
  assert.deepEqual(fixed(r.rope, 0o4004, 2), [0o4004, 0o4005]);
  assert.ok(r.listing.some((e) => e.addr === 0o4006 && e.auto === 'bugger'));
});

// ---------------------------------------------------------------------------
// yaYUL parity

// Compares two ropes; returns null when equal, else a readable diagnostic.
function diffRopes(ours, theirs, listing) {
  for (let i = 0; i < ours.length; i++) {
    if (ours[i] === theirs[i]) continue;
    const bank = Math.floor(i / 1024);
    const off = i % 1024;
    const addr = bank === 2 ? 0o4000 + off : bank === 3 ? 0o6000 + off : 0o2000 + off;
    const src = [...listing].reverse().find((e) => e.bank === bank && (e.addr & 0o1777) === off);
    const where = src ? (src.file ? `${src.file}:${src.lineNo}` : `(${src.auto})`) : '(no listing entry)';
    return `first difference at bank ${o(bank, 2)}, address ${o(addr, 4)}: ours ${o(ours[i])}, yaYUL ${o(theirs[i])}; source ${where}`;
  }
  return null;
}

test('yaYUL parity: Validation', (t) => {
  if (skipUnlessRef(t, 'build/val/Validation.agc.bin')) return;
  const dir = refPath('build', 'val');
  const r = assemble('Validation.agc', fromDir(dir));
  assert.deepEqual(r.errors, []);
  const theirs = readFileSync(join(dir, 'Validation.agc.bin'));
  const ours = toBin(r.rope);
  if (!Buffer.from(ours).equals(theirs)) {
    assert.fail(diffRopes(r.rope, parseBin(theirs), r.listing) ?? 'files differ in length');
  }
});

// Runs yaYUL on `main` inside a scratch copy of `srcDir`. Returns the rope, or
// null when yaYUL refused to produce one.
function runYaYUL(srcDir, main) {
  const work = mkdtempSync(join(tmpdir(), 'agc-asm-'));
  try {
    for (const f of readdirSync(srcDir)) if (f.endsWith('.agc')) copyFileSync(join(srcDir, f), join(work, f));
    let out = '';
    try {
      out = execFileSync(YAYUL, [main], { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      out = String(e.stdout ?? '');
    }
    const bin = join(work, `${main}.bin`);
    return { rope: existsSync(bin) ? parseBin(readFileSync(bin)) : null, out };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function parityCheck(t, dir, main) {
  const ours = assemble(main, fromDir(dir));
  const theirs = runYaYUL(dir, main);
  const expectFailure = main.startsWith('error-');
  if (expectFailure) {
    assert.equal(ours.ok, false, `${main}: our assembler accepted it`);
    const want = /# expect error on line (\d+)/.exec(readFileSync(join(dir, main), 'utf8'));
    assert.ok(want, `${main}: needs a "# expect error on line N" comment`);
    assert.deepEqual(ours.errors.map((e) => [e.file, e.lineNo]), [[main, Number(want[1])]], `${main}: error lines`);
    assert.equal(theirs.rope, null, `${main}: yaYUL accepted it`);
    t.diagnostic(`${main}: rejected by both (${ours.errors.map((e) => `${e.lineNo}: ${e.message}`).join('; ')})`);
    return;
  }
  assert.deepEqual(ours.errors, [], `${main}: our errors`);
  assert.ok(theirs.rope, `${main}: yaYUL produced no rope:\n${theirs.out.split('\n').filter((l) => /Error|Warning/.test(l)).join('\n')}`);
  const d = diffRopes(ours.rope, theirs.rope, ours.listing);
  if (d) assert.fail(`${main}: ${d}`);
}

test('yaYUL parity: hand-written programs', (t) => {
  if (skipUnlessRef(t, 'build/yaYUL.exe')) return;
  const mains = readdirSync(FIXTURES).filter((f) => f.endsWith('.agc') && !f.startsWith('inc-')).sort();
  assert.ok(mains.length >= 7, 'expected at least 6 programs plus an error case');
  for (const main of mains) parityCheck(t, FIXTURES, main);
  t.diagnostic(`checked ${mains.length} fixtures: ${mains.join(', ')}`);
});

test('yaYUL parity: web examples', (t) => {
  if (skipUnlessRef(t, 'build/yaYUL.exe')) return;
  const mains = existsSync(EXAMPLES) ? readdirSync(EXAMPLES).filter((f) => f.endsWith('.agc')).sort() : [];
  if (mains.length === 0) t.diagnostic(`no web/examples/*.agc yet (${EXAMPLES}); loop ran 0 times`);
  for (const main of mains) parityCheck(t, EXAMPLES, main);
});

test('an instruction typed in column 1 warns that it is read as a label (no code, parity unchanged)', () => {
  const res = asm('\t\tSETLOC\t4000\nINHINT\n\t\tTC\tINHINT\n');
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings.map((w) => [w.lineNo, w.message]),
    [[2, '"INHINT" in column 1 is read as a label; indent it to make it an instruction']]);
  assert.equal(fixed(res.rope, 0o4000, 1)[0], 0o4000);   // TC INHINT -> TC 4000: INHINT is just a label here
});

test('column-1 mnemonic followed by an unknown opcode gets the same hint', () => {
  const res = asm('\t\tSETLOC\t4000\nCA\tFOO\n');
  assert.equal(res.ok, false);
  assert.match(res.errors[0].message, /Unknown opcode "FOO"\. "CA" in column 1 is read as a label; indent it/);
});

test('an ordinary label, or one with a real operation, raises no column-1 warning', () => {
  const res = asm('\t\tSETLOC\t4000\nSTART\t\tTC\tSTART\nLOOP\n\t\tTC\tLOOP\n');
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings, []);
});
