// Operand expressions and numeric constants.
//
// Number syntax: octal by default; a trailing D makes it decimal; a digit 8 or
// 9 also implies decimal. An unsigned number is absolute. A signed number
// ("+2", "-1") at the start of an expression is relative to the location
// counter. Symbols may themselves contain '+' and '-' ("MAXP-1", "S+1"), so a
// whole-token symbol lookup comes before any attempt to split at an operator.

const NUMBER = /^[+-]?\d+D?$/;

function parseNumber(s) {
  if (!NUMBER.test(s)) return null;
  const neg = s[0] === '-';
  let digits = s.replace(/^[+-]/, '');
  let decimal = false;
  if (digits.endsWith('D')) { decimal = true; digits = digits.slice(0, -1); }
  if (/[89]/.test(digits)) decimal = true;
  const v = parseInt(digits, decimal ? 10 : 8);
  return neg ? -v : v;
}

function lookup(symbols, name) {
  if (!symbols) return undefined;
  const v = typeof symbols.get === 'function' ? symbols.get(name) : symbols[name];
  return typeof v === 'number' ? v : undefined;
}

// Resolves one blank-free expression; returns { value } or { error, unknown? }.
function resolve(s, symbols, here, leading) {
  if (s === '') return { error: 'Missing operand' };
  const n = parseNumber(s);
  if (n !== null) {
    if (/^[+-]/.test(s) && leading) {
      if (typeof here !== 'number') return { error: `Relative operand "${s}" needs a location counter` };
      return { value: here + n };
    }
    return { value: n };
  }
  const sym = lookup(symbols, s);
  if (sym !== undefined) return { value: sym };
  // Try "left +/- term", rightmost operator first.
  let numericTailFailure = null;
  for (let i = s.length - 1; i > 0; i--) {
    if (s[i] !== '+' && s[i] !== '-') continue;
    const right = resolve(s.slice(i + 1), symbols, here, false);
    if (right.error) continue;
    const left = resolve(s.slice(0, i), symbols, here, leading);
    if (!left.error) return { value: left.value + (s[i] === '-' ? -right.value : right.value) };
    if (!numericTailFailure) numericTailFailure = left;
  }
  if (numericTailFailure) return numericTailFailure;
  if (!/^[A-Za-z0-9+\-/_.$*]+$/.test(s)) return { error: `Cannot parse operand "${s}"` };
  return { error: `Unknown symbol "${s}"`, unknown: s };
}

// evalExpr(text, symbols, here) -> { value, error?, unknown? }
// symbols: Map<string, number> (or plain object); here: location counter.
// On failure value is 0 and error is set; `unknown` names the missing symbol.
export function evalExpr(text, symbols, here) {
  const s = String(text ?? '').trim().replace(/\s*([+-])\s*/g, '$1').replace(/\s+/g, ' ');
  if (/ /.test(s)) return { value: 0, error: `Cannot parse operand "${String(text).trim()}"` };
  const r = resolve(s, symbols, here, true);
  if (r.error) return { value: 0, error: r.error, ...(r.unknown ? { unknown: r.unknown } : {}) };
  return { value: r.value };
}

function scaleFactor(token) {
  if (!token) return 1;
  const n = parseInt(token.slice(1), 10);
  if (token[0] === 'B') return Math.pow(2, n);
  // E: exact powers of ten, avoiding platform pow() differences.
  let p = 1;
  for (let i = 0; i < Math.abs(n); i++) p *= 10;
  return n < 0 ? 1 / p : p;
}

// DEC / 2DEC operand -> ones' complement words, matching yaYUL bit for bit.
// text: e.g. "-5", "21911761 B-28", "-0", ".5 B0", "1.5E2 B-14".
// double: false -> one 15-bit word (DEC), true -> two (2DEC, 28-bit magnitude).
// Without a '.' and without scale factors the value is an integer as written
// (yaYUL's listing prints a B-14/B-28 default, which does not alter the word).
export function parseDecimalConstant(text, double = false) {
  const fail = (message) => ({ words: [], error: message });
  const s = String(text ?? '').replace(/\s+/g, '');
  if (s === '') return fail('Operand is missing');
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)?)((?:[EB][+-]?\d+){0,2})$/.exec(s);
  if (!m || (m[1] === '' && m[2] === '') || m[1] === '+' || m[1] === '-') {
    return fail(`Bad decimal constant "${String(text).trim()}"`);
  }
  const neg = s[0] === '-';
  let x = m[1] === '' ? 1 : parseFloat(m[1]);
  for (const t of m[2].match(/[EB][+-]?\d+/g) ?? []) x *= scaleFactor(t);
  if (x < 0 || Object.is(x, -0)) x = -x;

  const bits = double ? 28 : 14;
  const frac = Math.abs(x % 1);
  let value;
  if (frac < 1e-10 || frac > 1 - 1e-10) {
    value = Math.trunc(x);
  } else {
    if (x >= 1) return fail(`Decimal constant "${String(text).trim()}" is out of range`);
    value = 0;
    for (let i = 0; i < bits; i++) {
      value *= 2;
      if (x >= 0.5) { value += 1; x -= 0.5; }
      x *= 2;
    }
    if (x >= 0.5 && value < Math.pow(2, bits) - 1) value += 1;
  }
  if (double) {
    let lo = value % 0x4000;
    let hi = Math.floor(value / 0x4000) % 0x4000;
    if (neg) { lo = ~lo & 0x7fff; hi = ~hi & 0x7fff; }
    return { words: [hi, lo] };
  }
  return { words: [neg ? ~value & 0x7fff : value & 0x7fff] };
}
