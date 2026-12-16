/*
 * oracle.c - headless trace printer around the yaAGC CPU core.
 *
 * This is our own small harness. It only links against yaAGC (GPL) through its
 * public API (agc_engine_init / agc_engine); no yaAGC code is copied here.
 *
 * Usage: oracle <rope.bin> <maxInstructions> [--keys <file>] [--no-alarms] [--quiet]
 *
 * Output (all numbers in octal):
 *   <mctTotal> <Z> <A> <L> <Q> <EB> <FB> <BB>   one line per completed instruction
 *   GOJAM <mct> <reason>                        whenever a GOJAM restart happens
 *   END <mct> <Z>                               final line (--quiet only)
 * --quiet prints only the GOJAM lines and END.
 *
 * Keys file: lines "<mct> <keycode-octal>" (mct in octal like all numbers here).
 * Once the CPU's MCT counter reaches <mct>, the code is put in input channel 015
 * and KEYRUPT1 (interrupt request 5) is raised, as yaAGC's socket layer does.
 * Two codes are not keys: 0100 presses PRO and 0101 releases it (channel 032 bit 14,
 * active low, no interrupt), matching Agc.setPro.
 *
 * "Instruction completed": agc_engine() is called once per MCT. A call completes
 * an instruction when it did not return early. Early returns are: unprogrammed
 * counter/timer cycles (the call in which a scaler tick steps TIME1/3/4/5 or 6; the
 * engine returns early from it, but the harness cannot see that, so it recognizes the
 * tick phases itself), ExtraDelay cycles, the waiting cycles of a multi-MCT
 * instruction (PendFlag && PendDelay > 0), and GOJAM. The call that executes the
 * last MCT of an instruction leaves PendFlag == 0 and no new ExtraDelay.
 * Interrupt entry (2 MCT) is NOT printed as its own line; its cost is simply
 * included in the mctTotal of the first instruction of the handler.
 *
 * GOJAM detection (harness side, no hooks in yaAGC): a GOJAM call leaves
 * Z == 04000, Q == the previous Z, InIsr == 0, every interrupt request cleared
 * and ExtraDelay >= 2, starting from ExtraDelay == 0. It never happens when
 * --no-alarms (InhibitAlarms) is set. The reason is the set of alarm bits in (sticky, so they accumulate)
 * channel 077 (PARITY, TCTRAP, RUPTLOCK, NIGHTWATCHMAN).
 *
 * Channel 07 (FEB, the superbank bits 5-7): after every instruction yaAGC sets
 * InputChannel[7] = OutputChannel7 & 0160, and only the I/O layer's ChannelOutput() is
 * expected to keep OutputChannel7 up to date. NullAPI's ChannelOutput() does nothing, so
 * with it READ 07 always gives 0 and superbanks never switch. This harness therefore
 * supplies ChannelOutput() itself: every CPU write to channel 07 (WRITE, WAND, WOR all go
 * through CpuWriteIO -> ChannelOutput) is latched into OutputChannel7, as yaAGC's SocketAPI
 * does, and every call is then passed on to NullAPI's ChannelOutput, which build-ref.sh
 * compiles under the name NullApiChannelOutput.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "agc_engine.h"

static agc_t S;

void NullApiChannelOutput (agc_t * State, int Channel, int Value);

void
ChannelOutput (agc_t * State, int Channel, int Value)
{
  if (Channel == 07)
    State->InputChannel[07] = State->OutputChannel7 = Value & 0160;
  NullApiChannelOutput (State, Channel, Value);
}

#define MAXKEYS 100000
static unsigned long long keyMct[MAXKEYS];
static int keyCode[MAXKEYS];
static int nKeys = 0, nextKey = 0;

static void loadKeys(const char *path)
{
  FILE *f = fopen(path, "r");
  char line[256];
  if (!f) { fprintf(stderr, "cannot open keys file %s\n", path); exit(2); }
  while (fgets(line, sizeof line, f) && nKeys < MAXKEYS)
    {
      unsigned long long m; unsigned c;
      if (sscanf(line, "%llo %o", &m, &c) == 2)
        { keyMct[nKeys] = m; keyCode[nKeys] = (int)c; nKeys++; }
    }
  fclose(f);
}

static void reasonText(char *out, size_t n)
{
  int ch = S.InputChannel[077];
  out[0] = 0;
  if (ch & CH77_PARITY_FAIL) strncat(out, "PARITY ", n - strlen(out) - 1);
  if (ch & CH77_TC_TRAP) strncat(out, "TCTRAP ", n - strlen(out) - 1);
  if (ch & CH77_RUPT_LOCK) strncat(out, "RUPTLOCK ", n - strlen(out) - 1);
  if (ch & CH77_NIGHT_WATCHMAN) strncat(out, "NIGHTWATCHMAN ", n - strlen(out) - 1);
  if (!out[0]) strcpy(out, "UNKNOWN");
  else out[strlen(out) - 1] = 0;
}

static int anyRequest(void)
{
  int i;
  for (i = 1; i <= NUM_INTERRUPT_TYPES; i++)
    if (S.InterruptRequests[i]) return 1;
  return 0;
}

int main(int argc, char **argv)
{
  const char *keysPath = NULL;
  int noAlarms = 0, quiet = 0, i;
  long long maxInstr, done = 0;
  static char obuf[1 << 16];

  if (argc < 3)
    {
      fprintf(stderr, "usage: %s <rope.bin> <maxInstructions> [--keys <file>] [--no-alarms] [--quiet]\n", argv[0]);
      return 2;
    }
  maxInstr = atoll(argv[2]);
  for (i = 3; i < argc; i++)
    {
      if (!strcmp(argv[i], "--keys") && i + 1 < argc) keysPath = argv[++i];
      else if (!strcmp(argv[i], "--no-alarms")) noAlarms = 1;
      else if (!strcmp(argv[i], "--quiet")) quiet = 1;
      else { fprintf(stderr, "unknown option %s\n", argv[i]); return 2; }
    }
  setvbuf(stdout, obuf, _IOFBF, sizeof obuf);
  if (keysPath) loadKeys(keysPath);
  InhibitAlarms = noAlarms;

  if (agc_engine_init(&S, argv[1], NULL, 0))
    {
      fprintf(stderr, "agc_engine_init failed for %s\n", argv[1]);
      return 1;
    }

  while (done < maxInstr)
    {
      int preExtra, prePend, preZ, preScaler, preCh13, skip, gojam;
      char reason[96];

      while (nextKey < nKeys && S.CycleCounter >= keyMct[nextKey])
        {
          if (keyCode[nextKey] == 0100) S.InputChannel[032] &= ~020000;        /* PRO down: active low */
          else if (keyCode[nextKey] == 0101) S.InputChannel[032] |= 020000;    /* PRO up */
          else
            {
              S.InputChannel[015] = keyCode[nextKey] & 077777;
              S.InterruptRequests[5] = 1;
            }
          nextKey++;
        }

      preExtra = S.ExtraDelay;
      prePend = S.PendFlag && S.PendDelay > 0;
      preZ = S.Erasable[0][RegZ];
      preScaler = S.ScalerCounter;
      preCh13 = S.InputChannel[013];
      skip = preExtra > 0 || prePend;
      agc_engine(&S);

      if (skip) continue;

      gojam = !InhibitAlarms && S.Erasable[0][RegZ] == 04000
              && S.Erasable[0][RegQ] == preZ && !S.InIsr
              && !anyRequest() && S.ExtraDelay >= 2;
      if (gojam)
        {
          reasonText(reason, sizeof reason);
          printf("GOJAM %llo %s\n", (unsigned long long)S.CycleCounter, reason);
          continue;
        }
      /* A scaler tick (the scaler counter wrapped) that steps a counter takes the whole call: TIME1 and
         TIME3 at phase 020 of SCALER1, TIME5 at 000, TIME4 at 010, and TIME6 on odd phases while enabled. */
      if (S.ScalerCounter < preScaler)
        {
          int t = S.InputChannel[04] & 037;
          if (t == 0 || t == 010 || t == 020 || ((S.InputChannel[04] & 1) && (preCh13 & 040000)))
            continue;
        }
      /* Early return (timer cycle, multi-MCT start) or interrupt entry. */
      if (S.PendFlag || S.ExtraDelay > 0) continue;

      done++;
      if (!quiet)
        printf("%llo %05o %06o %06o %06o %05o %05o %05o\n",
               (unsigned long long)S.CycleCounter,
               S.Erasable[0][RegZ] & 0177777, S.Erasable[0][RegA] & 0177777,
               S.Erasable[0][RegL] & 0177777, S.Erasable[0][RegQ] & 0177777,
               S.Erasable[0][RegEB] & 077777, S.Erasable[0][RegFB] & 077777,
               S.Erasable[0][RegBB] & 077777);
    }
  if (quiet)
    printf("END %llo %05o\n", (unsigned long long)S.CycleCounter,
           S.Erasable[0][RegZ] & 0177777);
  return 0;
}
