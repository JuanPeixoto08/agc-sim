// Boots the real Luminary099 rope shipped in web/roms and talks to it through the DSKY, as the page does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Controller, LUMINARY } from '../web/controller.js';
import { refPath } from './helpers.js';

const ROM = fileURLToPath(new URL(`../web/${LUMINARY.path}`, import.meta.url));
const clock = () => { const c = { t: 0, now: () => c.t }; return c; };
const advance = (c, ctl, ms, step = 16) => { for (let t = 0; t < ms; t += step) { c.t += step; ctl.tick(); } };
const keys = (c, ctl, seq) => { for (const k of seq) { ctl.press(k); advance(c, ctl, 150); } };
const show = (r) => (r.sign || ' ') + r.digits.map((d) => d ?? '_').join('');

function boot() {
  const c = clock();
  const ctl = new Controller({ now: c.now });
  ctl.bootRope(new Uint8Array(readFileSync(ROM)), LUMINARY.title);
  ctl.run();
  advance(c, ctl, 3000);
  return { c, ctl };
}

test('the shipped Luminary099 rope is a full 36-bank image', () => {
  assert.equal(readFileSync(ROM).length, 73728);
});

test('the shipped rope is the one scripts/build-ref.sh assembles with yaYUL', (t) => {
  const built = refPath('build', 'lum', 'MAIN.agc.bin');
  if (!existsSync(built)) return t.skip('reference build missing: run bash scripts/build-ref.sh');
  assert.deepEqual(readFileSync(ROM), readFileSync(built));
});

test('bootRope replaces the program, clears the symbols and reports what is loaded', () => {
  const c = clock();
  const ctl = new Controller({ now: c.now });
  ctl.assemble('A\tEQUALS\t0\n\t\tSETLOC\t4000\n\t\tTCF\t4000\n');
  assert.ok(ctl.symbols.size > 0);
  ctl.bootRope(new Uint8Array(readFileSync(ROM)), LUMINARY.title);
  assert.equal(ctl.symbols.size, 0);
  assert.equal(ctl.loaded, LUMINARY.title);
  assert.equal(ctl.running, false, 'stays paused until Run');
});

test('bootRope rejects a file that is not a rope image', () => {
  const ctl = new Controller();
  assert.throws(() => ctl.bootRope(new Uint8Array(3), 'junk'), /not a rope image/);
});

test('Luminary099 answers V35E with the lamp test (all 8s)', () => {
  const { c, ctl } = boot();
  keys(c, ctl, ['VERB', '3', '5', 'ENTR']);
  advance(c, ctl, 1000);
  const s = ctl.dskyState;
  assert.deepEqual(s.prog, [8, 8]);
  assert.deepEqual(s.verb, [8, 8]);
  assert.deepEqual(s.noun, [8, 8]);
  for (const r of [s.r1, s.r2, s.r3]) assert.equal(show(r), '+88888');
});

test('Luminary099 answers V16N36E with the mission clock, and it keeps counting', () => {
  const { c, ctl } = boot();
  keys(c, ctl, ['VERB', '1', '6', 'NOUN', '3', '6', 'ENTR']);
  advance(c, ctl, 1000);
  const s1 = ctl.dskyState;
  assert.deepEqual(s1.verb, [1, 6]);
  assert.deepEqual(s1.noun, [3, 6]);
  const centis = (r) => Number(r.digits.join(''));
  const before = centis(s1.r3);
  advance(c, ctl, 2000);
  const after = centis(ctl.dskyState.r3);
  // R3 is seconds in centiseconds: about 200 more after 2 s (the display refreshes once a second).
  assert.ok(after - before >= 100 && after - before <= 300, `R3 went ${before} -> ${after}`);
});
