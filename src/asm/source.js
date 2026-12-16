// Source loading for the assembler front end: reads the main file, expands
// "$Name.agc" includes recursively, and splits every line into fields.
//
// Column rules (same convention as yaYUL, simplified): a token that starts in
// column 1 is a label; otherwise the first token is the operation. A '#'
// starts a comment. CR characters are dropped and tabs count as blanks.

const MAX_INCLUDE_DEPTH = 16;

// Splits one physical line (already free of CR) into its fields.
function splitLine(text) {
  let code = text;
  let comment = '';
  const hash = text.indexOf('#');
  if (hash >= 0) {
    code = text.slice(0, hash);
    comment = text.slice(hash + 1).trim();
  }
  const tokens = code.trim().split(/\s+/).filter((t) => t !== '');
  let label = '';
  if (tokens.length > 0 && !/\s/.test(code[0])) label = tokens.shift();
  const op = tokens.length > 0 ? tokens.shift() : '';
  const operand = tokens.join(' ');
  return { label, op, operand, comment };
}

function errorLine(file, lineNo, message) {
  return { file, lineNo, label: '', op: '', operand: '', comment: '', error: message };
}

function load(name, readFile, out, stack) {
  let text;
  try {
    text = readFile(name);
  } catch (e) {
    const notFound = e && (e.code === 'ENOENT' || e.code === undefined);
    return notFound ? false : { failed: e.message || String(e) };
  }
  if (typeof text !== 'string') return false;
  const rows = text.replace(/\r/g, '').split('\n');
  if (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
  rows.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (raw[0] === '$') {
      const inc = raw.slice(1).split('#')[0].trim().split(/\s+/)[0];
      if (!inc) {
        out.push(errorLine(name, lineNo, 'Include directive has no file name'));
      } else if (stack.length >= MAX_INCLUDE_DEPTH || stack.includes(inc)) {
        out.push(errorLine(name, lineNo, `Include "${inc}" is nested too deeply or includes itself`));
      } else {
        stack.push(inc);
        const ok = load(inc, readFile, out, stack);
        stack.pop();
        if (ok && ok.failed) out.push(errorLine(name, lineNo, `Cannot read include file "${inc}": ${ok.failed}`));
        else if (!ok) out.push(errorLine(name, lineNo, `Include file "${inc}" not found`));
      }
      return;
    }
    out.push({ file: name, lineNo, ...splitLine(raw) });
  });
  return true;
}

// Returns Line[]: { file, lineNo, label, op, operand, comment, error? }.
// Every source line is returned (blank and comment-only lines have empty
// label and op). A failing include yields a line with an `error` field.
export function loadSource(mainName, readFile) {
  const out = [];
  const ok = load(mainName, readFile, out, [mainName]);
  if (ok && ok.failed) out.push(errorLine(mainName, 0, `Cannot read source file "${mainName}": ${ok.failed}`));
  else if (!ok) out.push(errorLine(mainName, 0, `Source file "${mainName}" not found`));
  return out;
}
