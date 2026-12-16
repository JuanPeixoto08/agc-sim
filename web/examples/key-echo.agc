# KEY-ECHO - press a DSKY key and see what the computer received.
#
# A key press reaches the program in two steps: the keyboard puts a 5-bit key
# code in INPUT CHANNEL 015 and raises KEYRUPT1, the interrupt at 04024. The
# handler below reads channel 015 (READ is an extracode, hence the EXTEND),
# shows the key code in octal in NOUN and, when the key is a digit 0-9, shows
# that digit in the last place of R3. KEY REL is lit while the key is being
# handled and for a fifth of a second after, so you can see it.
# Key codes (octal): 1-9 = 01-011, 0 = 020, VERB 021, RSET 022, KEY REL 031,
# + 032, - 033, ENTR 034, CLR 036, NOUN 037.
#
# An interrupt may arrive in the middle of anything, so the handler must leave
# A, L and Q as it found them: DXCH ARUPT and QXCH QRUPT save them on entry
# and the same two instructions put them back just before RESUME.
#
# The 40 ms T3RUPT heartbeat (TIME3 = 37774) keeps Rupt Lock quiet and times
# the KEY REL lamp; the idle loop touches NEWJOB for the Night Watchman.

A		EQUALS	0			# register definitions (as in yaYUL)
L		EQUALS	1
Q		EQUALS	2
ARUPT		EQUALS	10			# interrupt save cell for A
LRUPT		EQUALS	11			# interrupt save cell for L
QRUPT		EQUALS	12			# interrupt save cell for Q
TIME3		EQUALS	26
NEWJOB		EQUALS	67			# touching it feeds the Night Watchman

KEYCODE		EQUALS	100			# erasable: the code read from channel 015
TENS		EQUALS	101			# erasable: key code, octal 8s digit
UNITS		EQUALS	102			# erasable: key code, octal 1s digit
WORD		EQUALS	103			# erasable: relay word under construction
KRCNT		EQUALS	104			# erasable: heartbeats left before KEY REL goes out
EIGHT		EQUALS	105			# erasable: DV can only divide by an erasable cell, so 8 lives here

# The vector table below follows hello-dsky.agc, where it is explained.
		SETLOC	4000
		INHINT				# GO: interrupts stay off during set-up
		TCF	START
		NOOP
		NOOP

		SETLOC	4004			# T6RUPT: unused vectors just resume
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4010			# T5RUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4014			# T3RUPT: the 40 ms heartbeat
		DXCH	ARUPT			# save A and L
		EXTEND
		QXCH	QRUPT			# save Q
		TCF	T3RUPT

		SETLOC	4020			# T4RUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4024			# KEYRUPT1: a key was pressed
		DXCH	ARUPT			# save A and L
		EXTEND
		QXCH	QRUPT			# save Q
		TCF	KEYRUPT

		SETLOC	4030			# KEYRUPT2
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4034			# UPRUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4040			# DOWNRUPT (pending at power-on)
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4044			# RADAR RUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4050			# HANDRUPT
		RESUME
		NOOP
		NOOP
		NOOP

		SETLOC	4100
START		CA	EIGHTK
		TS	EIGHT			# the divisor for DV
		CA	ZERO
		TS	KRCNT
		CA	T3START
		TS	TIME3			# first T3RUPT in 40 ms
		RELINT
IDLE		CA	NEWJOB			# touch NEWJOB, then a non-TC instruction
		TCF	IDLE

# KEYRUPT1 handler. A, L and Q were saved by the vector at 04024.
KEYRUPT		EXTEND
		READ	15			# the key code, in bits 5-1
		MASK	LOW5
		TS	KEYCODE
		CA	KEYRELBIT
		EXTEND
		WRITE	11			# KEY REL on
		CA	KRTIME
		TS	KRCNT			# T3RUPT turns it off again

# NOUN shows the key code as two octal digits. DV by 8 splits it:
# with A = 0 and L = code, A = code / 8 and L = code mod 8.
		CA	KEYCODE
		TS	L
		CA	ZERO
		EXTEND
		DV	EIGHT
		TS	TENS
		CA	L
		TS	UNITS
		INDEX	TENS
		CA	LEFTTAB
		TS	WORD
		INDEX	UNITS
		CA	RIGHTTAB
		AD	WORD
		AD	ROW11
		EXTEND
		WRITE	10			# row 011: NOUN

# R3 shows the digit if the key was 0-9.
		CA	KEYCODE
		AD	NEG16
		EXTEND
		BZF	KEYZERO			# code 020 is the 0 key
		CA	KEYCODE
		AD	NEG9
		EXTEND
		BZMF	KEYDIGIT		# codes 01-011 are the keys 1-9
		TCF	KEYEXIT
KEYZERO		CA	ZERO
		TCF	SHOWDIG
KEYDIGIT	CA	KEYCODE			# for 1-9 the code is the digit
SHOWDIG		TS	WORD
		INDEX	WORD
		CA	RIGHTTAB
		AD	ROW01
		EXTEND
		WRITE	10			# row 01: R3 digit 5 (the last place)
KEYEXIT		EXTEND
		QXCH	QRUPT			# restore Q
		DXCH	ARUPT			# restore A and L
		RESUME

T3RUPT		CA	T3START
		TS	TIME3			# schedule the next T3RUPT
		CCS	KRCNT
		TCF	KRTICK			# > 0: A = KRCNT - 1
		TCF	T3EXIT			# +0: lamp already off
		TCF	T3EXIT
		TCF	T3EXIT
KRTICK		TS	KRCNT
		EXTEND
		BZF	KROFF
		TCF	T3EXIT
KROFF		CA	ZERO
		EXTEND
		WRITE	11			# KEY REL off
T3EXIT		EXTEND
		QXCH	QRUPT			# restore Q
		DXCH	ARUPT			# restore A and L
		RESUME

ZERO		OCT	0
EIGHTK		DEC	8
NEG9		DEC	-9
NEG16		DEC	-16
LOW5		OCT	37			# a key code is 5 bits
KRTIME		DEC	5			# 5 heartbeats = 200 ms
KEYRELBIT	OCT	20			# channel 011 bit 5: KEY REL
ROW11		OCT	44000			# row 011: NOUN
ROW01		OCT	04000			# row 01: R3 digits 4 and 5 (digit 5 is the right one)
T3START		OCT	37774			# TIME3 overflows after 4 counts of 10 ms = 40 ms

# Digit relay codes (octal): 0=25 1=03 2=31 3=33 4=17 5=36 6=34 7=23 8=35 9=37.
# LEFTTAB holds each code shifted into bits 10-6 (code * 040); RIGHTTAB holds it in bits 5-1.
LEFTTAB		OCT	1240			# 0
		OCT	0140			# 1
		OCT	1440			# 2
		OCT	1540			# 3
		OCT	0740			# 4
		OCT	1700			# 5
		OCT	1600			# 6
		OCT	1140			# 7
		OCT	1640			# 8
		OCT	1740			# 9
RIGHTTAB	OCT	0025			# 0
		OCT	0003			# 1
		OCT	0031			# 2
		OCT	0033			# 3
		OCT	0017			# 4
		OCT	0036			# 5
		OCT	0034			# 6
		OCT	0023			# 7
		OCT	0035			# 8
		OCT	0037			# 9
