# AGC Block II hardware reference (behavioral, derived from yaAGC)

Purpose: the behavioral spec for a clean-room JavaScript AGC emulator. It describes what the
Virtual AGC reference emulator (yaAGC) does. It does not reproduce yaAGC code.

Citation keys (paths are relative to `ref/virtualagc/` or `apollo-11/`):

| Key | File |
|---|---|
| `E:` | `yaAGC/agc_engine.c` |
| `H:` | `yaAGC/agc_engine.h` |
| `I:` | `yaAGC/agc_engine_init.c` |
| `S:` | `yaAGC/SocketAPI.c` |
| `YP:` / `YG:` / `YY:` | `yaYUL/Pass.c` / `yaYUL/ParseGeneral.c` / `yaYUL/yaYUL.c` |
| `L/<file>:` | `Luminary099/<file>.agc` |

Conventions: all numbers are **octal** unless marked `D` (decimal). Bits are numbered 1..15 (LSB = 1)
as in MIT documents, with bit 16 the accumulator's extra (overflow) bit. yaAGC stores a 15-bit
word right-aligned in an int16 (bit 1 = value bit 0). It does **not** model the parity bit in
memory words (`E:1840-1848`).

---

## 1. Memory map

### 1.1 Address space seen by instructions (12-bit S address, 0000-7777)

| S address | Region | Physical location | Ref |
|---|---|---|---|
| 0000-0377 | Unswitched erasable E0 | `Erasable[0][addr & 0377]` | `E:707-708` |
| 0400-0777 | Unswitched erasable E1 | `Erasable[1][...]` | `E:709-710` |
| 1000-1377 | Unswitched erasable E2 | `Erasable[2][...]` | `E:711-712` |
| 1400-1777 | Switched erasable | `Erasable[EB>>8 & 7][addr & 0377]` | `E:713-718` |
| 2000-3777 | Switched fixed | `Fixed[bank][addr & 1777]`, bank = `FB>>10 & 037`, +010 if superbank (below) | `E:719-725` |
| 4000-5777 | Fixed-fixed | `Fixed[2][addr & 1777]` | `E:726-727` |
| 6000-7777 | Fixed-fixed | `Fixed[3][addr & 1777]` | `E:728-729` |

- Erasable is 8 banks × 0400 words (E0-E7). Fixed is stored as 40D banks × 02000 words (`H:380-384`), but only
  banks 00-43 (36D) are loaded from the rope (`I:156`).
- An erasable bank can be reached two ways. For example, EB=1 makes 1400-1777 alias 0400-0777.
- With FB = 2 or 3, the switched-fixed window shows the same words as fixed-fixed.
- **Superbank:** if the FB bank number has both bits 030 set (banks 30-37) **and** channel 7 bit 7 (0100) is 1,
  then 010 is added. Banks 30-37 become 40-47 (`E:723-724`). Only 40-43 exist in a 36-bank rope. Banks 44-47 read
  as 0, and raise a parity alarm if parity checking is on (`E:733-750`).
  Luminary says channel 7 "uses bits 5-7" and is "NOT RESET BY RESTART" (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:46-47`).
  yaAGC keeps only bits 5-7 (`& 0160`) and decodes only bit 7.
- A write through a pointer into fixed memory is silently ignored, because `AssignFromPointer` only accepts erasable
  (`E:888-897`). A write instruction aimed at fixed memory has no effect.
- Accessing S address 0067 (NEWJOB) in any way clears the Night Watchman flag (`E:697-702`). See §8.3.

### 1.2 Bank registers EB / FB / BB

| Reg | Addr | Meaningful bits | Mask | Ref |
|---|---|---|---|---|
| EB | 0003 | bits 9-11 = erasable bank 0-7 | `03400` | `E:3499` |
| FB | 0004 | bits 11-15 = fixed bank 0-37 | `76000` | `E:3500` |
| BB | 0006 | bits 11-15 = FB, bits 1-3 = EB | `76007` | `E:3501` |

Synchronization happens **once, at the end of each instruction** (`E:3490-3501`). EB, FB and BB are sampled
at the start of the instruction (`E:2447-2449`).

1. If BB changed during the instruction, then FB = BB & 76000 and EB = (BB & 7) << 8.
2. Otherwise, if EB or FB changed, then BB = (FB & 76000) | ((EB & 03400) >> 8).
3. Mask all three as shown in the table.

So a write to BB takes effect for addressing only from the next instruction. Memory lookups inside the same
instruction use the old EB/FB values.

### 1.3 Central and special registers (E0)

| Addr | Name | Width in yaAGC | Notes | Ref |
|---|---|---|---|---|
| 00 | A | 16-bit | accumulator with overflow bit 16 | `H:212,216` |
| 01 | L | 16 stored, **normalized** | at the end of every instruction L = SignExtend(OverflowCorrected(L)) | `E:3502-3504` |
| 02 | Q | 16-bit | | `H:218` |
| 03 | EB | 15 | see §1.2 | |
| 04 | FB | 15 | | |
| 05 | Z | 15 stored | program counter; see below | |
| 06 | BB | 15 | | |
| 07 | ZERO | always reads 0 | writes are forced to +0, and it is re-zeroed after every instruction | `E:871-873,3481` |
| 10-12 | ARUPT, LRUPT, QRUPT | 15 | plain erasable; saved by software | `H:224-226` |
| 13-14 | spare | 15 | | |
| 15 | ZRUPT | 15 | written by the hardware on an interrupt | `E:2529` |
| 16 | BBRUPT | 15 | plain erasable; saved by software | |
| 17 | BRUPT | 15 | written by the hardware on an interrupt (the pending instruction) | `E:2530` |
| 20-23 | CYR, SR, CYL, EDOP | 15 | editing registers | `E:846-870` |
| 24-60 | counters | 15 | TIME2 24, TIME1 25, TIME3 26, TIME4 27, TIME5 30, TIME6 31, CDUX-Z 32-34, OPTY 35, OPTX 36, PIPAX-Z 37-41, RHCP/Y/R 42-44, INLINK 45, RNRAD 46, GYROCTR 47, CDU*CMD 50-54, OUTLINK 57, ALTM 60 | `H:236-265` |
| 61-3777 | general erasable | 15 | | |

"16-bit register" means addresses `< REG16 = 3`, which are A, L and Q (`H:209-212`). Instructions take a special
16-bit path for these: no sign-extension and no overflow correction. Every other address is stored masked to
15 bits (`E:878-884`).

**Z behavior.**
- Before an instruction executes, Z is set to (fetched address + 1). Reading Z during an instruction therefore
  gives the address of the next instruction (`E:2579-2582`).
- An instruction that writes Z (through Assign) sets NextZ (`E:843-845`). That is how a write to Z becomes a jump.
- At the end of the instruction, Z = NextZ & 07777. The only exception is the instruction after RESUME, when Z is
  not truncated (`E:3483-3487`).
- The fetch always uses Z & 07777 (`E:2460`).

### 1.4 Editing registers (transform on WRITE)

These transforms are applied whenever a value is stored to the register through Assign (`E:846-870`). The input
is first masked to 15 bits.

| Reg | Transform of 15-bit value v |
|---|---|
| CYR 020 | rotate right one place: `(v >> 1) | ((v & 1) << 14)` |
| SR 021 | arithmetic shift right: `(v >> 1) | (v & 040000)` (sign bit 15 is duplicated) |
| CYL 022 | rotate left one place: `((v << 1) | (v >> 14)) & 077777` |
| EDOP 023 | `(v >> 7) & 0177` (bits 8-14 moved to bits 1-7) |

**On read** there is no transform. However, several instructions **write the read value back**, which edits the
register again:
- CA, CS, AD, SU, CCS: `E:2826,2850,3001,3401,2652`
- MSU, DCA, DCS: only when the address is 020-023 (`E:3252-3253,3352-3355,3384-3387`)

So `CA CYR` loads the current contents of CYR and leaves CYR rotated once more. MASK, MP, DV, INDEX, XCH, TS and
the I/O instructions do not write back.

### 1.5 L and Q as channels 1 and 2

Channels 1 and 2 are the L and Q registers (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:26-27`).
- `ReadIO` and `WriteIO` redirect channels 1 and 2 to `Erasable[0][1]` and `Erasable[0][2]` (`E:563-564,577-578`).
- The I/O instructions take a separate full 16-bit path when the channel is L or Q (`E:3023-3085`). For example,
  READ L gives A = L (16 bits), and WRITE Q gives Q = A (16 bits).

---

## 2. Number representation and helpers

- Words are 15-bit **ones' complement**. Bit 15 is the sign. +0 = 00000 and −0 = 77777. +1 = 00001 and −1 = 77776
  (`E:484-487`).
- A (and the 16-bit register paths) hold 16 bits. Bit 16 is the true sign, and bit 15 is a copy of it unless
  the value overflowed.

| Bits 16,15 | Meaning | `ValueOverflowed` returns |
|---|---|---|
| 00 / 11 | no overflow | +0 |
| 01 | positive overflow | +1 (00001) |
| 10 | negative overflow | −1 (77776) |

Ref: `E:1025-1037`.

Helper semantics. Implement these exactly.

| Helper | Definition | Ref |
|---|---|---|
| SignExtend(w15) | `(w & 077777) | ((w << 1) & 0100000)`: copy bit 15 into bit 16 | `E:1051-1055` |
| OverflowCorrected(v16) | `(v & 037777) | ((v >> 1) & 040000)`: keep bits 1-14, put bit 16 into bit 15. This preserves the sign and drops the overflowed bit 15 | `E:1042-1046` |
| AddSP16(a16, b16) | s = a + b. If bit 17 (0200000) is set, s = (s + 1) & 0177777 (end-around carry). The result can show overflow | `E:1141-1152` |
| dabs(w15) | if negative, w = ~w & 037777. Then result = w − 1 if w > 1, else +0 | `E:903-913` |
| odabs(v16) | same as dabs, on 16 bits (sign = bit 16, complement & 0177777) | `E:916-926` |
| NegateSP(w) | `~w & 077777` | `E:1174-1178` |

Rules applied throughout `E:2635-3470`:
- **Loading** a 15-bit memory word into A, L or Q uses SignExtend.
- **Storing** A, L or Q into a 15-bit location uses OverflowCorrected.
- When the operand is itself A, L or Q, the raw 16-bit value is used.
- Double-precision helpers (`SpToDecent` / `DecentToSp`, `E:1068-1138`) join MSW and LSW into a 28-bit magnitude
  plus sign. Mixed-sign pairs are first normalized to a common sign. If the MSW is ±0, the sign comes from the LSW.

---

## 3. Instruction set

### 3.1 Encoding and decode

- The 15-bit instruction word is split as: bits 15-13 = opcode (OC), bits 12-11 = quarter code (QC), bits 12-10 =
  peripheral code (PC, I/O only).
- yaAGC decodes `ExtendedOpcode = word >> 9`, and ORs in 0100 when the extracode flag is set (`E:2479-2481`).
- Address fields (`E:2483-2486`):
  - **K12** = bits 1-12 (any memory)
  - **K10** = bits 1-10 (erasable 0000-1777)
  - **K9** = bits 1-9 (channel)
- Instructions whose QC must be nonzero (TCF, BZF, BZMF) can only reach K ≥ 2000, which means fixed memory.
- Double-word instructions (DAS, DXCH, DCA, DCS) are **assembled with K+1 in the address field**
  (`YG:320,325,330,350`, KPLUS1 at `YG:193-194`). yaAGC treats the field as the address of the low word, and K−1
  as the high word (`E:2899`).
- Cycle timing: the instruction takes `1 + table[OC*4+QC]` MCT (`E:495-518,2550-2564`). 1 MCT = 12/1.024 MHz
  = 11.71875 µs, so there are 85333D MCT per second (`H:204-207`). The instruction's effect is applied on its
  **last** MCT (`E:1970-1978`).

### 3.2 Basic instructions (extracode flag = 0)

| Mnemonic | Encoding | Addr | MCT | Semantics in yaAGC (ref) |
|---|---|---|---|---|
| TC K | 0 0000+K | K12 | 1 | Q = NextZ (return address). Jump to K. **Exceptions:** K=2 (RETURN) does not write Q. K=3, 4, 6 are RELINT, INHINT, EXTEND: no jump and no Q write (`E:2600-2634`). See §3.4. |
| CCS K | 1 0000+K | K10 | 2 | Memory K: A = dabs(K) and K is written back. Branch: >+0 → next instruction (PC+1); +0 → PC+2; <−0 → PC+3; −0 → PC+4. For A, L or Q: A = odabs(16-bit). Positive overflow counts as ">0" and negative overflow as "<0". Otherwise the decision uses the overflow-corrected value (`E:2635-2674`). |
| TCF K | 1 2000-1 7777 | K12 (fixed) | 1 | Jump to K, Q unchanged (`E:2675-2686`). |
| DAS K | 2 0000+(K+1) | K10 | 3 | Lsw = L + [K+1], Msw = A + [K] (AddSP16). A carry of Lsw overflow (±1) goes into Msw. [K+1] = OverflowCorrected(Lsw), [K] = OverflowCorrected(Msw). Then **A = overflow indicator of Msw** (+1, −1 as 177776, or +0) and **L = +0** (`E:2687-2742`). |
| LXCH K | 2 2000+K | K10 | 2 | Swap L and K. Memory gets OverflowCorrected(L), and L gets SignExtend(mem). For A or Q the swap is 16-bit. LXCH L is a no-op. LXCH 7 = **ZL** (L = +0) (`E:2743-2770`). |
| INCR K | 2 4000+K | K10 | 2 | K = K + 1 (AddSP16 on the sign-extended value), stored overflow-corrected. So 37777 becomes +0 with overflow, and −0 becomes +1. If the sum overflowed: K=TIME1 → TIME2 is incremented by PINC; K=TIME3 → T3RUPT; TIME4 → T4RUPT; TIME5 → T5RUPT (`E:2771-2786,1345-1360`). A, L, Q: 16-bit +1 with no side effects. |
| ADS K | 2 6000+K | K10 | 2 | A = A + K (16-bit, keeps overflow). K = OverflowCorrected(A). ADS A doubles A (`E:2787-2808`). |
| CA K | 3 0000+K | K12 | 2 | A = SignExtend([K]) and K is written back. CA A = **NOOP** (encoded 030000). For L or Q, A gets the raw 16 bits (`E:2809-2827`). |
| CS K | 4 0000+K | K12 | 2 | A = SignExtend(~[K]) and K is written back. CS A = **COM**: A = ~A on 16 bits (`E:2828-2851`). |
| INDEX K | 5 0000+K | K10 | 2 | IndexValue = [K]. For A, L or Q the value is overflow-corrected. **K = 017 executes RESUME** (`E:2852-2863`). See §4. |
| DXCH K | 5 2000+(K+1) | K10 | 3 | First L ↔ [K+1], then A ↔ [K]. Memory gets OverflowCorrected values; registers get SignExtended values. L is renormalized. A write to Z sets the jump target (`E:2895-2938`). |
| TS K | 5 4000+K | K10 | 2 | [K] = A (OverflowCorrected for memory, raw 16 bits for L or Q). **If A had overflow:** A = ±1 (SignExtend of the overflow indicator) and the next instruction is skipped. If there was no overflow, A is unchanged. TS A = **OVSK** (skip if overflow, A unchanged). TS Z = **TCAA**: jump to A & 77777 (then truncated to 12 bits); if A had overflow, A = ±1 (`E:2939-2967`). |
| XCH K | 5 6000+K | K10 | 2 | A = SignExtend([K]) and [K] = OverflowCorrected(A). For L or Q the swap is 16-bit. XCH A is a no-op (`E:2968-2984`). |
| AD K | 6 0000+K | K12 | 2 | A = AddSP16(A, SignExtend([K])) and K is written back. AD A = **DOUBLE** (`E:2985-3004`). |
| MASK K | 7 0000+K | K12 | 2 | A = SignExtend(OverflowCorrected(A) & [K]). For A, L or Q it is a raw 16-bit AND. No write-back (`E:3005-3021`). |

### 3.3 Extracode instructions (after EXTEND)

| Mnemonic | Encoding | Addr | MCT | Semantics in yaAGC (ref) |
|---|---|---|---|---|
| READ ch | 0 0000+ch | K9 | 2 | A = SignExtend(channel). For L or Q, A gets the raw 16 bits (`E:3022-3027`). |
| WRITE ch | 0 1000+ch | K9 | 2 | channel = OverflowCorrected(A) via CpuWriteIO (§7). For L or Q the copy is 16-bit (`E:3028-3033`). |
| RAND ch | 0 2000+ch | K9 | 2 | A = SignExtend(OC(A) & ch) (`E:3034-3043`) |
| WAND ch | 0 3000+ch | K9 | 2 | v = OC(A) & ch. Write v to the channel, and A = SignExtend(v) (`E:3044-3054`) |
| ROR ch | 0 4000+ch | K9 | 2 | A = SignExtend(OC(A) \| ch) (`E:3055-3064`) |
| WOR ch | 0 5000+ch | K9 | 2 | v = OC(A) \| ch. Write v to the channel, and A = v (`E:3065-3075`) |
| RXOR ch | 0 6000+ch | K9 | 2 | A = SignExtend(OC(A) ^ ch) (`E:3076-3085`) |
| EDRUPT | 0 7000 | — | 2 | Handled in the interrupt logic, not in the switch (`E:2492,2517-2523,3086-3089`). See §5. |
| DV K | 1 0000+K | K10 | 6 | See §3.5 (`E:3090-3205`). |
| BZF K | 1 2000-1 7777 | K12 (fixed) | 1 | Jump to K if the 16-bit A is +0 (000000) or −0 (177777). A with overflow never branches (`E:3206-3220`). |
| MSU K | 2 0000+K | K10 | 2 | Modular subtract. d = OC(A) + (~[K] & 77777) + 1 (two's complement). If bit 15 of d is set: d \|= 0100000, then d −= 1. A = SignExtend(d & 77777). Exception: MSU Q keeps the full 16-bit d. For A, L or Q the operands are 16-bit (`E:3221-3255`). |
| QXCH K | 2 2000+K | K10 | 2 | Same as LXCH but with Q. QXCH Q is a no-op. QXCH 7 = **ZQ** (`E:3256-3277`). |
| AUG K | 2 4000+K | K10 | 2 | Add +1 if K ≥ +0 (bit 16 clear after sign extension), else add −1. Stored overflow-corrected. Overflow raises the same TIME interrupts as INCR (`E:3278-3302`). |
| DIM K | 2 6000+K | K10 | 2 | If K is ±0, nothing happens. Positive K gets −1 added; negative K gets +1 added. No interrupt side effects (`E:3303-3326`). |
| DCA K | 3 0000+(K+1) | K12 | 3 | L = SignExtend([K+1]), then A = SignExtend([K]). Editing registers are written back. "DCA A" (field = 1) only renormalizes L (`E:3327-3356`). |
| DCS K | 4 0000+(K+1) | K12 | 3 | L = ~[K+1] and A = ~[K] (sign-extended). Field = 1 is **DCOM**: A = ~A, L = ~L (`E:3357-3388`). |
| INDEX K | 5 0000+K | K12 | 2 | Same as basic INDEX, but with a 12-bit address, and the **extracode flag stays set** so the next instruction is also an extracode (`E:2864-2894`). yaAGC treats field == **036** (not 017) as RESUME here; see §9. |
| SU K | 6 0000+K | K10 | 2 | A = A + SignExtend(~[K]) and K is written back. SU A sets A = −0 (177777) (`E:3390-3404`). |
| BZMF K | 6 2000-6 7777 | K12 (fixed) | 1 | Jump if A == 000000, or if bit 16 of A is set (negative, −0, or negative overflow) (`E:3405-3419`). |
| MP K | 7 0000+K | K12 | 3 | A,L = OC(A) × [K] as a double-precision product. A gets the high 14 bits plus sign; L gets the low 14 bits plus the **same** sign. Special cases: if [K] is ±0 the result is +0,+0. If A is ±0 (and K is not) the result is −0,−0 when the signs differ, else +0,+0. MP A = **SQUARE**. Note that yaAGC overflow-corrects A first (`E:3420-3470`). |

### 3.4 Implied-address forms (exact words)

| Mnemonic | Word | Meaning in yaAGC | Ref |
|---|---|---|---|
| XXALQ | 000000 (TC A) | Q = return address. Then the 15 low bits of A are executed as an instruction (the fetch reads address 0). | `YP:355` |
| XLQ | 000001 (TC L) | Q = return address, then the contents of L are executed. | `YP:354` |
| RETURN | 000002 (TC Q) | Jump to 2 without writing Q. The word in Q (e.g. 04xyz) is then fetched as a TC to the return address. **That TC itself sets Q = 00003.** | `YP:329`, `E:2628-2630` |
| RELINT | 000003 | AllowInterrupt = 1 | `YP:326`, `E:2602-2609` |
| INHINT | 000004 | AllowInterrupt = 0 | `YP:310`, `E:2610-2617` |
| EXTEND | 000006 | ExtraCode = 1 for the next instruction | `YP:305`, `E:2618-2624` |
| NOOP | 030000 (CA A) in erasable; `TCF .+1` in fixed | | `YP:2155-2186` |
| COM | 040000 | | `YP:281` |
| DOUBLE | 060000 | | `YP:295` |
| DDOUBL | 020001 (DAS A) | 32-bit A,L doubled. A keeps overflow. L = SignExtend(OC(2L)) | `E:2696-2708` |
| ZL | 022007 | | `YP:356` |
| ZQ | EXTEND 022007 | | `YP:357` |
| OVSK | 054000 | | `YP:322` |
| TCAA | 054005 | | `YP:346` |
| DTCF | 052005 (DXCH FB) | FB ↔ A and Z ↔ L: jump to L in bank A | `YP:297` |
| DTCB | 052006 (DXCH Z) | Z ↔ A and BB ↔ L: jump to A with BB = L | `YP:296` |
| RESUME | 050017 (INDEX 017) | see §4 | `YP:328` |
| SQUARE | EXTEND 070000 | | `YP:335` |
| DCOM | EXTEND 040001 | | `YP:287` |
| EDRUPT | EXTEND 007000 | | `YG:353-378` |

Note: TC 3 = RELINT, TC 4 = INHINT, TC 6 = EXTEND (not any other pairing).

### 3.5 DV (divide) in detail (`E:3090-3205`, `E:1757-1829`)

The dividend is the double word (OC(A), L), normalized to a common sign. If A is ±0, the sign comes from L.

The divisor `D16` is read from K, with these exceptions:
- **DV A**: D16 = −|A|. yaAGC models that A is modified before the divisor is read.
- **DV L**: L is negated if the dividend is negative, then 40000 is added, and the result is overflow-corrected
  and sign-extended.
- **DV Z**: Z with bit 16 set if the dividend is negative.

|AK| denotes |OC(D16)|. The cases are checked in this order:
1. If |A| > |AK|, or (|A| == |AK| and L ≠ +0), or D16 has overflow: run a bit-level hardware model
   (`SimulateDV`). It gives "nonsense" results that match the hardware. Implement it only if you need bit-exact
   misuse behavior.
2. Dividend is ±0 (|A| = |L| = 0): A = +0 if the signs of L and the divisor agree, else −0. If the divisor is
   also 0, A = 37777 or 40000 instead. **L is unchanged.**
3. |A| == |AK| and L == +0: A = 37777 if the signs agree, else 40000. L = SignExtend(OC(A_original)).
4. Normal case: quotient and remainder by signed integer division with **C semantics** (truncate toward zero;
   the remainder takes the dividend's sign). A = quotient. L = remainder. If the remainder is 0 and the dividend
   is negative, L = −0.

---

## 4. Extracode flag, INDEX, and their interaction with interrupts

- **EXTEND** sets `ExtraCode = 1` and keeps it through the end of that instruction (`E:2618-2624`). The next
  fetched instruction is decoded with `|0100`. At the end of that next instruction ExtraCode is cleared, unless
  that instruction was EXTEND again or an extracode INDEX (`E:3488-3489,2892`).
- **INDEX** stores IndexValue. On the **next fetch** the instruction word is computed as
  `OverflowCorrected(AddSP16(SignExtend(IndexValue), SignExtend(mem[Z])))`, masked to 15 bits (`E:2468-2475`).
  The index is added to the entire word, so it can change the opcode. IndexValue is cleared after that
  instruction starts executing (`E:2568-2569`).
- An index chain such as INDEX → INDEX is legal. Each INDEX consumes the previous index and sets a new one.
- **RESUME** (basic INDEX with K10 == 017) does the following (`E:2874-2881`):
  - NextZ = ZRUPT − 1, InIsr = 0, SubstituteInstruction = 1.
  - On the next cycle the instruction executed is **BRUPT**, not memory. Z is not truncated (`E:2465-2466,3486`),
    and Z then advances to ZRUPT.
  - Index is **not** re-applied to BRUPT. BRUPT already holds the indexed word.
- When an interrupt may be taken, see §5.2. A pending EXTEND blocks it (`!ExtraCode`), so EXTEND+instruction is
  atomic. A pending INDEX does **not** block it: the indexed instruction is saved whole in BRUPT and replayed by
  RESUME.

---

## 5. Interrupts

### 5.1 Vectors and priority (`E:2502-2515`, `L/INTERRUPT_LEAD_INS:29-87`)

Vector = 04000 + 4·n. Each vector slot is 4 words. A lower n has higher priority.

| n | Name | Vector | Source in yaAGC |
|---|---|---|---|
| — | GOJAM (restart) | 04000 | power-on and alarms (§8) |
| 1 | T6RUPT | 04004 | TIME6 DINC finds ±0 (`E:2189-2197`) |
| 2 | T5RUPT | 04010 | TIME5 overflow (`E:2169-2173`) |
| 3 | T3RUPT | 04014 | TIME3 overflow (`E:2165-2166`) |
| 4 | T4RUPT | 04020 | TIME4 overflow (`E:2181-2185`) |
| 5 | KEYRUPT1 | 04024 | any input packet on channel 015 (`S:240-241`) |
| 6 | KEYRUPT2 | 04030 | **never requested by yaAGC's socket layer** (channel 016 input does not raise it) |
| 7 | UPRUPT | 04034 | fictitious input channel 0173: INLINK = value (`S:245-249`) |
| 8 | DOWNRUPT | 04040 | 20 ms after both channels 034 and 035 have been written (`E:665-675,1894-1898`) |
| 9 | RADARUPT | 04044 | radar cycle (`E:2223-2235`) |
| 10 | HANDRUPT / RUPT10 | 04050 | ch31/32 traps armed by writing ch13 bits 12-14 (`E:607-620,2202-2218`) |

### 5.2 Conditions for taking an interrupt (`E:2488-2543`)

The check happens at the first MCT of each instruction fetch. An interrupt is taken only if **all** of these hold:
- `!InIsr`. Interrupts do not nest.
- `AllowInterrupt`, meaning INHINT is not in effect.
- `!ExtraCode`. The previous instruction was not EXTEND, and not an extracode INDEX.
- `!PendFlag`. This simply means "at an instruction boundary".
- A has **no overflow** (bits 16 and 15 equal).
- The (indexed) word about to execute is not 000003, 000004 or 000006 (RELINT, INHINT, EXTEND).
- Some request flag is set.

EDRUPT (extracode 0107) **always** enters this path, ignoring the conditions above.

### 5.3 Actions when an interrupt is taken

- The highest-priority request is cleared, and Z goes to its vector.
- If no request is pending and the instruction is EDRUPT, the vector is **0**.
- ZRUPT = (address of the interrupted, not-yet-executed instruction) + 1.
- BRUPT = that instruction word, with any index already applied.
- ExtraCode = 0, IndexValue = 0, SubstituteInstruction = 0, InIsr = 1.
- Total cost is 2 MCT (`E:2540`).
- **The hardware saves nothing else.** A, L, Q and BB are saved by the ISR code (`DXCH ARUPT`, etc.;
  `L/INTERRUPT_LEAD_INS:37-90`).
- RESUME restores the state as described in §4. The interrupted instruction executes after RESUME, and another
  interrupt can be taken right before it executes.

---

## 6. Timers, counters, scaler

### 6.1 Timebase (`E:1850-1851,1933,2006-2019`)

Each MCT adds 3 to `ScalerCounter`. When it reaches ≥ 80 it is reduced by 80 and a scaler tick occurs. One tick
is every 80/3 MCT = **1/3200 s (312.5 µs)**. On each tick:
- SCALER1 (**channel 4**) increments.
- When channel 4 reaches 40000 it resets to 0, and SCALER2 (**channel 3**) increments, masked to 14 bits.
  Channel 3's LSB is 5.12 s (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:28-33`).

### 6.2 Counter-register updates on a tick (not in standby; `E:2156-2198`)

`t = channel4 & 037` (phase within a 10 ms frame):

| Counter | Addr | When | Op | Effect of overflow |
|---|---|---|---|---|
| TIME1 | 025 | t == 020 (every 10 ms) | PINC | TIME2 (024) is incremented by PINC. TIME2:TIME1 together form a centisecond clock. |
| TIME3 | 026 | t == 020 | PINC | T3RUPT |
| TIME5 | 030 | t == 000 (5 ms after TIME3) | PINC | T5RUPT |
| TIME4 | 027 | t == 010 (7.5 ms after TIME3) | PINC | T4RUPT |
| TIME6 | 031 | channel 013 bit 15 set **and** channel 4 odd, i.e. every 1/1600 s = 625 µs | DINC | When DINC finds ±0: T6RUPT, and channel 13 bit 15 is cleared. So a load of N fires after N+1 DINCs. |

**Counter operations** (`E:1188-1339`):
- **PINC**: 37777 → +0 with overflow. Otherwise +1, and −0 → +1.
- **MINC**: 40000 → −0 with overflow. Otherwise −1, and +0 → −1.
- **PCDU / MCDU**: two's complement ±1 on 15 bits.
- **DINC**: if ±0, report "zero" (ZOUT). If >0, add −1 (POUT). If <0, add +1 (MOUT).
- **SHINC**: shift left. **SHANC**: shift left plus 1. Both overflow on bit 14, and the result is masked to 14 bits.

**Cost:** each counter increment steals **1 MCT** (`ExtraDelay++`, `E:2158-2191`). TIME1 overflow into TIME2 costs
1 more MCT. Unprogrammed increments from peripherals (packets with channel bit 0x80) also cost 1 MCT each
(`E:1951-1952`, `S:222-229`). These cycles are taken between instructions, never in the middle of one.

---

## 7. I/O channels and the DSKY

### 7.1 Channel write side effects (`E:569-676`)

| Channel | Behavior |
|---|---|
| 07 | Only bits 0160 are kept. Bit 7 (0100) is the superbank bit (`S:114-118`, `E:3482`). |
| 010 | Latched per row: `OutputChannel10[(v>>11)&017] = v`. Then broadcast. |
| 011 | Writing a 1 to bit 10 (01000) clears the RESTART light flip-flop. |
| 013 | Bits 12, 13 and 14 arm HANDRUPT traps 31A, 31B and 32. These bits are **not stored** (value &= 43777). |
| 033 | A CPU write ignores the value and **sets** bits 11-15 (resets the latches). Bit 14 stays 0 while the warning filter is above its threshold. |
| 077 | A write clears the register. The Night-Watchman bit stays asserted for 1.28 s after it trips. |
| 034, 035 | Downlink words. Writing both schedules DOWNRUPT 20 ms later. |

Channels 030-033 are **inverted** inputs: 0 means the signal is present (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:143`).
At reset, ch30 = 37777 and ch31, ch32, ch33 = 77777 (`I:255-258`).

### 7.2 Channel 010 relay word (DSKY digits)

Format: `AAAA B CCCCC DDDDD`.
- AAAA = bits 15-12 = row 1-014.
- B = bit 11 = sign or special relay.
- CCCCC = bits 10-6 = left digit.
- DDDDD = bits 5-1 = right digit.

Refs: `L/PINBALL_GAME_BUTTONS_AND_LIGHTS:386-430`, `L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:49-51`.

| Row (AAAA) | Bit 11 | Bits 10-6 | Bits 5-1 |
|---|---|---|---|
| 13 (1011) | — | MD1 (program) | MD2 |
| 12 (1010) | — | VD1 (verb) | VD2 |
| 11 (1001) | — | ND1 (noun) | ND2 |
| 10 (1000) | — | — | R1D1 |
| 7 (0111) | +R1 | R1D2 | R1D3 |
| 6 (0110) | −R1 | R1D4 | R1D5 |
| 5 (0101) | +R2 | R2D1 | R2D2 |
| 4 (0100) | −R2 | R2D3 | R2D4 |
| 3 (0011) | — | R2D5 | R3D1 |
| 2 (0010) | +R3 | R3D2 | R3D3 |
| 1 (0001) | −R3 | R3D4 | R3D5 |
| 14 (1100) | indicator lamps, see below | | |

The row numbers in this table are octal. Luminary's table lists them as DSPTAB index + 1; for example, DSPTAB 10
corresponds to RELAYWD 1011 = row 013.

**5-bit digit codes** (`L/PINBALL_GAME_BUTTONS_AND_LIGHTS:434-445`):

| Digit | Code (binary) | Code (octal) |
|---|---|---|
| blank | 00000 | 00 |
| 0 | 10101 | 25 |
| 1 | 00011 | 03 |
| 2 | 11001 | 31 |
| 3 | 11011 | 33 |
| 4 | 01111 | 17 |
| 5 | 11110 | 36 |
| 6 | 11100 | 34 |
| 7 | 10011 | 23 |
| 8 | 11101 | 35 |
| 9 | 11111 | 37 |

These codes are cross-checked against `RELTAB` (`L/T4RUPT_PROGRAM:59-70`), which packs "row n, digit n−1"
words: 04025, 10003, 14031, 20033, 24017, 30036, 34034, 40023, 44035, 50037, 54000, 60000.

A sign is shown as follows: + lit if bit 11 of the "+" row is set, − lit if bit 11 of the "−" row is set. If
neither is set, the sign is blank.

**Row 014 (lamps, LM).** Software writes DSPTAB+11D with RELTAB11 = 60000 = row 014 (`L/T4RUPT_PROGRAM:70,80-88`).

| Bit | Lamp | Ref |
|---|---|---|
| 3 | VEL | VLITE = BIT3 (`L/P20-P25:5180`) |
| 4 | NO ATT | OCT40010 (`L/IMU_MODE_SWITCHING_ROUTINES:281-283,307`) |
| 5 | ALT | HLITE = BIT5 (`L/P20-P25:5179`) |
| 6 | GIMBAL LOCK | `L/T4RUPT_PROGRAM:620` |
| 8 | TRACKER | `L/P20-P25:1542` |
| 9 | PROG | OCT40400 (`L/ALARM_AND_ABORT:85-87`) |
| 1, 2 | PRIO DISP and NO DAP | not confirmed in these sources (see §9) |

The lamp test writes 40674, which lights bits 3, 4, 5, 6, 8 and 9 (`L/PINBALL_GAME_BUTTONS_AND_LIGHTS:3667`).

### 7.3 Channel 011 (DSALMOUT) lamps (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:55-70`)

| Bit | Function |
|---|---|
| 1 | ISS WARNING |
| 2 | COMP ACTY |
| 3 | UPLINK ACTY |
| 4 | TEMP |
| 5 | KEY REL |
| 6 | VERB/NOUN FLASH |
| 7 | OPR ERR |
| 10 | caution reset (clears RESTART in yaAGC) |
| 13 | ENGINE ON |
| 14 | ENGINE OFF |

yaAGC derives the "hardware" lamps itself and emits them on fictitious channel 0163 (`E:1688-1748`, bits in
`H:283-290`):

| 0163 bit | Name | Lit when |
|---|---|---|
| 1 | AGC WARN | the warning filter exceeds its threshold |
| 4 (010) | TEMP | ch11 bit 4 is set, or ch30 bit 15 is set |
| 5 (020) | KEY REL | ch11 bit 5 is set; **off** during the flash-off phase |
| 6 (040) | VN FLASH | ch11 bit 6 is set during the flash-off phase. When set, this bit means **"verb and noun digits are dark now"**. |
| 7 (0100) | OPR ERR | ch11 bit 7 is set; off during the flash-off phase |
| 8 (0200) | RESTART | the RestartLight flip-flop is set, or ch13 bit 10 (lamp test) is set |
| 9 (0400) | STBY | in standby, or ch13 bit 10 is set |
| 10 (01000) | EL OFF | the panel is off in standby |

The flash period is 1.28 s, and the lamps are off for 1 quarter of it (`E:1726-1743`; 81920/3 MCT ≈ 0.32 s per
phase).

### 7.4 Keyboard input: channel 015, KEYRUPT1 (`L/PINBALL_GAME_BUTTONS_AND_LIGHTS:371-384,474-510`)

The 5-bit keycode goes in bits 1-5. Every input packet to channel 015 sets KEYRUPT1 (`S:240-241`). There is no
key-up event.

| Key | Code (octal) |
|---|---|
| 1-7 | 01-07 |
| 8 | 10 |
| 9 | 11 |
| 0 | 20 |
| VERB | 21 |
| RSET (ERROR RESET) | 22 |
| KEY REL | 31 |
| + | 32 |
| − | 33 |
| ENTR | 34 |
| CLR | 36 |
| NOUN | 37 |

Writing code 22 (RSET) to channel 015 or 016 also clears the RESTART light directly (`E:586-591`).

**PRO (PROCEED / STBY):**
- The key is **channel 032 bit 14 (020000), active-low**: 0 means pressed (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:199`, `E:1990-1994,2061-2062`).
- It has no keycode and raises no interrupt. T4RUPT polls it every 120 ms (`L/T4RUPT_PROGRAM:144-170`).
- Holding PRO across the 1.28 s check with ch13 bit 11 set enters standby. Holding it again leaves standby
  (`E:2022-2056`).

### 7.5 Channel 013 bits that matter (`L/INPUT_OUTPUT_CHANNEL_BIT_DESCRIPTIONS:90-108`)

| Bit | Function |
|---|---|
| 4 | radar activity |
| 8, 9 | RHC counter enable and RHC read |
| 10 (01000) | test alarms and DSKY lamp test: lights RESTART and STBY, and charges the warning filter |
| 11 (02000) | enable standby |
| 12-14 | HANDRUPT trap reset/arm; write-only |
| 15 (040000) | **enable TIME6 / T6RUPT**; cleared by the hardware when T6RUPT fires |

---

## 8. Startup, GOJAM, and alarms

### 8.1 Power-on (`I:252-320`, `E:1900-1904`)

- All erasable memory is set to 0, so A, L, Q, EB, FB and BB are all 0. **Z = 04000.**
- All channels are 0, except ch30 = 37777 and ch31-33 = 77777.
- AllowInterrupt = 1, ExtraCode = 0, IndexValue = 0, InIsr = 0, and every interrupt request is cleared.
  Line 270 sets the DOWNRUPT request, but the loop at 281-282 clears it again.
- `DownruptTime = 0` and `DownruptTimeValid = 1`, so **DOWNRUPT is requested on the very first cycle**
  (`E:1894-1898`).
- The RESTART light is turned on at cycle 0.
- The fixed rope comes from the .bin file (§8.4). Execution starts at 04000, which is the GOJAM lead-in in
  Luminary: `INHINT; CAF GOBB; XCH BBANK; TCF GOPROG` (`L/INTERRUPT_LEAD_INS:29-34`).

### 8.2 GOJAM (restart), triggered by alarms (`E:2239-2304`)

Actions (+2 MCT):
- Q = old Z, then Z = 04000.
- InIsr = 0, AllowInterrupt = 1, every interrupt request is cleared, and the HANDRUPT traps are cleared.
- Channels 05, 06, 010, 011, 012, 013, 014, 034 and 035 are written with 0. The pending DOWNRUPT is cancelled.
- Channel 033 bit 11 is set.
- IndexValue = 0, ExtraCode = 0, SubstituteInstruction = 0, and pending instruction state is cleared.
- RESTART light = 1 (unless entering standby).
- **Erasable memory and channel 7 are preserved.**
- This is suppressed by the `InhibitAlarms` option, but the channel 77 bits are still set.

### 8.3 Alarms that cause GOJAM (unless inhibited)

Each alarm also sets a bit in channel 77 (`H:278-281`).

| Alarm | Rule | Ref |
|---|---|---|
| **Night Watchman** | Address 0067 must be accessed between the 1.28 s scaler phase (ch4 & 7777 == 4000) and the next (== 0). Otherwise the alarm trips. | `E:2022-2081` |
| **TC Trap** | In each 5 ms window there must be at least one TC/TCF (or a TC0 transient from CS, TS, XCH or DXCH) **and** at least one other instruction. | `E:2128-2145,3510-3512` |
| **Rupt Lock** | In each 160 ms window, by phase 0300, the CPU must have spent time both inside and outside an ISR. | `E:2109-2126,3506-3508` |
| **Parity fail** | Access to a fixed word whose stored parity is wrong. This only applies if the .bin contains parity bits. | `E:733-750` |

### 8.4 Core-rope .bin format (`I:128-224`, `YY:520-654`)

- The file is a sequence of **big-endian 16-bit words**. There is no header.
- Each word is `(data15 << 1) | parity`. Default yaYUL output has parity bit 0; `--parity` fills it
  (`YY:640-653`).
- yaAGC recovers `data = raw >> 1`. If any parity bit is 1, it enables parity checking (`I:192-202`).
- **Bank order in the file:** 02, 03, 00, 01, 04, 05, …, 043. Each bank is 02000 words (2048D bytes).
  - yaYUL produces this order by XOR-ing bank numbers < 4 with 2 (`YY:521-527`).
  - The loader maps the file back in the same order (`I:184-218`).
- A full rope is 36D banks × 1024D words × 2 bytes = **73,728D bytes**.
- Load errors:
  - odd byte length: error 3
  - more than 36D banks: error 2
  - a shorter file is allowed, and the remaining banks stay 0
- `yaYUL --hardware` uses a different layout: no bank swap, and parity in bit 16. yaAGC's loader does **not**
  handle it.

---

## 9. Uncertain points and yaAGC quirks (decide deliberately)

1. **Extracode INDEX RESUME** (`E:2872`): the RESUME check compares the 12-bit field to `017 << 1` = 036, not 017.
   This looks like a leftover from an older word layout. Basic `INDEX 017` is the real RESUME. Treat EXTEND INDEX 017
   as an ordinary index unless you find evidence otherwise.
2. **BZF and BZMF timing:** the comments say an extra cycle is added when the branch is not taken (`E:506-508,2546-2549`),
   but no code does it. yaAGC uses 1 MCT always. The real AGC is believed to take 2 MCT when the branch is not taken.
3. **MP with a ±0 operand** gives +0,+0 even when the signs would make −0 (`E:3442-3443`). The comment at `E:3429-3433`
   admits that SQUARE overflow-corrects A, which may differ from the hardware.
4. **DV normal case:** a zero quotient comes out as +0 regardless of sign (`cpu2agc(0)`, `E:3191`). The real AGC may
   give −0.
5. **KEYRUPT2** (channel 016, nav DSKY / mark keys) is never requested by the socket layer. If you need marks, add it.
6. **Row 014 bits 1 and 2** (PRIO DISP, NO DAP) and bits 7 and 10: these assignments come from general knowledge,
   not from the sources read here. Check them against a yaDSKY2 source or LM DSKY documentation.
7. **DOWNRUPT** timing is an emulator convention (20 ms after both 034 and 035 are written), not a hardware model.
   The `InterruptRequests[8] = 1` at `I:270` is dead code.
8. **Multi-MCT accounting:** counter increments and unprogrammed increments are taken only at instruction
   boundaries or between pending cycles. Several back-to-back scaler ticks can be serviced late. Exact cycle
   placement is not hardware-accurate.
9. **RETURN leaves Q = 3**, because the word in Q is executed as `TC addr` (`E:2628-2630`). This matches the
   two-step mechanism, but it has not been verified against the hardware.
10. **L normalization at the end of every instruction** (`E:3502-3504`) is an emulator shortcut. The comment says the
    hardware does this on read. It is observable only if code relies on bit 16 of L, which it should not.
11. The **standby, warning filter, radar gate and HANDRUPT trap timings** are approximations, as the comments at
    `E:2085-2088,2200-2222` admit.

### Findings from lockstep (Task 5)

Found by comparing the JS machine with the oracle row for row. They refine or correct the sections above.

- **Counter steals stretch the instruction (corrects §6.2, "never in the middle").** A scaler tick that steps a counter takes whole MCTs: k MCT for k increments (TIME1+TIME3 = 2, +1 if TIME1 overflows into TIME2, TIME4 = 1, TIME5 = 1, TIME6 = 1). The tick call at an instruction's first MCT delays the instruction. A tick that falls while a multi-MCT instruction is pending is serviced on its last MCT, before the effect. Either way the instruction completes k MCT later, and the counter has already changed when it runs. The scaler counts every MCT, steals included.
- **DOWNRUPT delay is 1707 MCT** from the MCT that completes the 034/035 pair (either order). 20 ms is 1706.7 MCT; 1706 and 1708 fall out of lockstep.
- **RADARUPT:** while ch13 bit 4 is set, each TIME5 tick (scaler phase 000) counts a gate. At 9, on the scaler phase 036, the gate resets, ch13 bit 4 clears and RADARUPT is requested. RNRAD is left to the host. **HANDRUPT:** writing ch13 bits 12, 13, 14 arms trap 31A (`ch31 & 077`), 31B (`& 07700`) or 32 (`ch32 & 01777`). A trap fires once, when its bits are not all ones, then disarms.
- **TIME6:** DINC takes a positive count through -0 (1 + -1 = -0); finding +-0 requests T6RUPT and clears ch13 bit 15 through a normal channel write.
- **MSU with A, L or Q as the operand** works on all 16 bits of A (overflow included): `d = A16 + ~X16 + 1` modulo 2^16, then the bit-15 fix-up. MSU A and MSU Q keep the 16-bit result; MSU L sign-extends bit 15 of it.
- **DCA L / DCS L:** L is loaded first, then read as the high word *normalized* (overflow-corrected, sign-extended). A Q with overflow therefore gives A = normalized Q, not the raw Q.
- Unmodeled in yaAGC-vs-JS lockstep: the IMU drive counters (047-054) are drained into output channels; channel 077 alarm bits are set even with alarms inhibited; DAS/DXCH/DCA/DCS with a zero field read outside memory.

### Findings from lockstep (Task 6)

- **Inputs are sampled on the instruction's last MCT.** yaAGC runs an instruction on its last `agc_engine()` call, so a channel input that changes during a multi-MCT instruction (PRO pressed on the second MCT of `READ 032`) is already seen by it. Validation's PRONWAIT loop showed it. `Agc.schedule(mct, fn)` applies host inputs at an exact MCT, even inside an instruction, and the lockstep feeds keys and PRO through it.
- **Channel 07 in the oracle.** yaAGC copies `OutputChannel7 & 0160` into channel 07 after every instruction, and only the I/O layer's `ChannelOutput()` sets `OutputChannel7` (SocketAPI does; NullAPI does not). Our harness (`tools/oracle/oracle.c`) defines `ChannelOutput()` to latch channel 07 writes, then calls NullAPI's, which `build-ref.sh` compiles as `NullApiChannelOutput`. Without it, READ 07 gives 0 and superbanks never switch (Luminary099 diverged at instruction 547).
- **Validation passes on both machines** with a periodic PRO (down 4096 MCT every 8192 MCT): PROG shows 00 (INIT's deliberate wait) and then 77, no error code in between; DONE (07436) comes after 1,910,783 instructions, 3,297,300 MCT, with no GOJAM. Luminary099 matches 2,000,000 instructions with `--no-alarms` (20,000,000 checked once by hand).
