import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Reference artifacts live outside the repo (built by scripts/build-ref.sh).
export const REF_DIR = process.env.AGC_REF_DIR
  ? resolve(process.env.AGC_REF_DIR)
  : resolve(here, '..', '..', 'ref');

export function refPath(...parts) {
  return resolve(REF_DIR, ...parts);
}

// Skips the running test when a reference file is missing. Returns true if skipped.
export function skipUnlessRef(t, file) {
  const p = refPath(file);
  if (existsSync(p)) return false;
  t.skip(`reference artifact missing: ${p} (run scripts/build-ref.sh)`);
  return true;
}
