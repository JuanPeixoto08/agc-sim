# agc-sim

A faithful emulator of the Apollo Guidance Computer (Block II) in plain JavaScript, with no dependencies, plus
a browser page with a working DSKY, an assembler, an editor and a debug panel. You write bare-metal AGC
assembly, assemble it in the page and watch it drive the DSKY the way the real program did: through output
channels 010 and 011, with keys coming back through channel 015 and KEYRUPT1.

The CPU follows yaAGC cycle for cycle (see "How faithful is it?"), and the assembler produces the same rope as
yaYUL.

## Requirements

- Node 22 or newer. That is all you need to run the page and the main test suite.
- Optional, for the fidelity tests: Git Bash and gcc. They build yaYUL and a yaAGC-based oracle into `../ref`.
  Without them those tests skip with a message and everything else still runs.

## Run it

```
npm start
```

This serves the page and opens it in your browser. The address is http://localhost:8069/web/
(`http://127.0.0.1:8069/web/` works too). Set `PORT` to use another port, or pass `--no-open` to
`node scripts/serve.js` to skip opening the browser.

## Test it

```
npm test
```

runs `node --test`. To also run the long Luminary099 lockstep against yaAGC:

```
AGC_LONG=1 npm test                  # Git Bash
$env:AGC_LONG=1; npm test            # PowerShell
```

The long lockstep is report-only: it prints how far the two cores agreed and does not fail the run.

Fidelity tests need the reference build. It is generated outside the repository and never committed:

```
bash scripts/build-ref.sh
```

The script builds `yaYUL.exe`, `oracle.exe` and the Validation and Luminary099 ropes into `../ref/build`. It needs
git and gcc, and expects the Luminary099 sources from https://github.com/chrislgarry/Apollo-11 in `../apollo-11`
(see the header of the script). It is safe to re-run.

## Talk to the real Apollo 11 computer

Press **Boot Luminary099** under the DSKY. It loads the actual Lunar Module flight software of Apollo 11
(`web/roms/Luminary099.bin`, see `web/roms/README.md`) and starts it. Then type on the DSKY the way the crew did,
VERB + NOUN + ENTR:

- `VERB 3 5 ENTR`: lamp test, every display shows 8 and every lamp lights. `RSET` clears it.
- `VERB 1 6 NOUN 3 6 ENTR`: the mission clock (R1 hours, R2 minutes, R3 seconds), updating live.
- `VERB 0 5 NOUN 0 9 ENTR`: the program alarm codes.

The PROG lamp is lit after boot because there is no inertial platform (IMU) to align yet: simulating the
spacecraft around the computer is Level 3. Press Assemble to go back to your own program.

## Your first program

1. Run `npm start`.
2. Pick "Hello, DSKY" in the Examples menu. It loads `web/examples/hello-dsky.agc` into the editor.
3. Press Assemble (Ctrl+Enter), then Run. The DSKY shows PROG 11, VERB 06, NOUN 01 and R1 +12345.
4. Read the file from the top. The comments are the tutorial. They explain what channel 010 is, why a program
   owns its interrupt vectors at 04000, why the idle loop touches NEWJOB (the Night Watchman) and why T3RUPT
   must fire every 40 ms (Rupt Lock). Each display word is an `OCT` constant with a comment that decodes it:
   the row in octal, bit 11, and the two 5-bit digit codes.
5. Open "DSKY reference" (the card under the DSKY) to look up the rows and digit codes, then change a digit.
   For example R1 digits 4 and 5 are in row 06: `OCT 30776` is left digit 4 (code 17), right digit 5 (code 36).
   Change the codes, assemble again and watch the display change.
6. Try the other examples in order:
   - `counter.agc`: a seconds counter. A 40 ms T3RUPT counts 25 ticks per second, and DV by 10 converts to decimal.
   - `fibonacci.agc`: one Fibonacci number per second, with OPR ERR flashing when the next one overflows 15 bits.
   - `key-echo.agc`: press DSKY keys and see the channel 015 key code in NOUN (octal). Digit keys also show in R3.
   - `lamps.agc`: walks through the channel 011 lamps and the row 014 lamps.

All examples are alarm-safe: they survive the Night Watchman, TC Trap and Rupt Lock alarms on yaAGC, because
they keep a 40 ms T3RUPT running and touch NEWJOB in an idle loop that is not made only of TC instructions.

## How faithful is it?

Measured against yaAGC, through an oracle harness around its core that prints a trace of every instruction:

- Validation (the yaAGC validation suite): 1,910,783 instructions, identical to yaAGC at every step, ending
  in PROG 77, which is the program's "all tests passed" code.
- Luminary099, the Apollo 11 LM flight software: with `AGC_LONG=1` (alarms disabled on both sides), our CPU
  matched yaAGC for 2,000,000 instructions. That test reports the result and asserts nothing, and it is skipped in
  the regular run. A one-off 20,000,000-instruction run also matched.
- The Validation rope assembled by our assembler is byte-identical to the one from yaYUL, and so are the
  example programs and the hand-written assembler fixtures.

Where yaAGC has a known quirk, such as the way an extracode INDEX is checked or that there is no KEYRUPT2,
we reproduce it, so that lockstep holds. The reference notes are in `docs/reference/agc-hardware.md`.
The Night Watchman, TC Trap and Rupt Lock alarms are not modeled by our CPU yet.

## What's next

- Level 2: the real Luminary flight software already boots and answers the DSKY (Boot Luminary099); next come the restart alarms, symbols from the listing, and the programs that need an IMU.
- Level 3: a simulated descent to the lunar surface.
