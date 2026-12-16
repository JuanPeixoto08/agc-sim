# Rope images

`Luminary099.bin` is the Apollo 11 Lunar Module flight software (Luminary 099), as a 36-bank core-rope image in yaYUL's `.bin` format (73,728 bytes).

- Source: the Luminary099 listing transcribed by the Virtual AGC project, from github.com/chrislgarry/apollo-11 at commit d2474c7. The Apollo source code is in the public domain.
- Assembled with yaYUL (Virtual AGC) by `scripts/build-ref.sh`. That script normalizes line endings to LF and restores two include names that the repository renamed (`LAMBERT_AIMPOINT_GUIDANCE.agc`, `TRIM_GIMBAL_CNTROL_SYSTEM.agc`). yaYUL reports 0 fatal errors.
- `test/luminary-boot.test.js` checks that this file is byte-identical to a fresh `scripts/build-ref.sh` build (when `../ref` exists), and that the booted software answers V35E and V16N36E on the DSKY.

The page loads it with the **Boot Luminary099** button.
