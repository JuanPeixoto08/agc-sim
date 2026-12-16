#!/usr/bin/env bash
# Builds the reference artifacts into ../ref/build (never committed):
#   yaYUL.exe, oracle.exe, val/Validation.agc.bin(+.lst), lum/MAIN.agc.bin(+.lst)
# Idempotent: safe to re-run over existing state.
# Needs: git, gcc (MinGW on Windows). The Luminary099 sources are read from ../apollo-11
# (clone https://github.com/chrislgarry/Apollo-11 there first).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REF="${AGC_REF_DIR:-$HERE/../ref}"
APOLLO11="${AGC_APOLLO11_DIR:-$HERE/../apollo-11}"
mkdir -p "$REF"
REF="$(cd "$REF" && pwd)"
BUILD="$REF/build"
VAGC="$REF/virtualagc"
mkdir -p "$BUILD"

# 1. virtualagc (sparse: yaAGC, yaYUL, Validation)
if [ ! -d "$VAGC/.git" ]; then
  git clone --depth 1 --filter=blob:none --sparse https://github.com/virtualagc/virtualagc "$VAGC"
fi
git -C "$VAGC" sparse-checkout set yaAGC yaYUL Validation

# 2. yaYUL
( cd "$VAGC" && gcc -O1 -w '-DNVER="local"' -o "$BUILD/yaYUL.exe" yaYUL/*.c )

# 3. Sources: LF-normalized copies (CRLF breaks yaYUL)
[ -d "$APOLLO11/Luminary099" ] || { echo "missing $APOLLO11/Luminary099" >&2; exit 1; }
rm -rf "$BUILD/lum" "$BUILD/val"
cp -r "$APOLLO11/Luminary099" "$BUILD/lum"
cp -r "$VAGC/Validation" "$BUILD/val"
find "$BUILD/lum" "$BUILD/val" -type f -name '*.agc' -exec sed -i 's/\r$//' {} +
# The apollo-11 repo renamed these two files; MAIN.agc still includes the old names.
cp "$BUILD/lum/GENERAL_LAMBERT_AIMPOINT_GUIDANCE.agc" "$BUILD/lum/LAMBERT_AIMPOINT_GUIDANCE.agc"
cp "$BUILD/lum/TRIM_GIMBAL_CONTROL_SYSTEM.agc" "$BUILD/lum/TRIM_GIMBAL_CNTROL_SYSTEM.agc"

# 4. Assemble; keep the listing (stdout) next to the .bin; fail unless 0 fatal errors
assemble() { # dir source
  ( cd "$BUILD/$1" && "$BUILD/yaYUL.exe" "$2" > "$2.lst" )
  grep -q 'Fatal errors:  0' "$BUILD/$1/$2.lst" || { echo "yaYUL failed for $1/$2" >&2; exit 1; }
  [ -s "$BUILD/$1/$2.bin" ] || { echo "no .bin for $1/$2" >&2; exit 1; }
}
assemble lum MAIN.agc
assemble val Validation.agc

# 5. Oracle harness. NullAPI's ChannelOutput is renamed so that oracle.c can define the real one: it keeps
#    channel 07 (the superbank bit) the way yaAGC's SocketAPI does, then hands over to NullAPI's.
YA="$VAGC/yaAGC"
gcc -O1 -w -I"$YA" -DChannelOutput=NullApiChannelOutput -c "$YA/NullAPI.c" -o "$BUILD/NullAPI.o"
gcc -O1 -w -I"$YA" "$HERE/tools/oracle/oracle.c" "$BUILD/NullAPI.o" \
  "$YA/agc_engine.c" "$YA/agc_engine_init.c" "$YA/agc_utilities.c" \
  "$YA/Backtrace.c" "$YA/rfopen.c" -lws2_32 -o "$BUILD/oracle.exe"

echo "Reference build OK in $BUILD"
