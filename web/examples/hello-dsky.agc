# HELLO-DSKY - the first program: PROG 11, VERB 06, NOUN 01 and R1 = +12345.
#
# HOW A DSKY IS DRIVEN.
# The DSKY has no memory of its own that the program can read. The computer
# talks to it through OUTPUT CHANNEL 010 (octal). Each write to channel 010
# carries one RELAY WORD that sets one ROW of the display:
#
#	bits 15-12	the row number (a 4-bit field)
#	bit 11		a sign relay (+ or -) on rows that carry one
#	bits 10-6	the LEFT digit, as a 5-bit relay code
#	bits 5-1	the RIGHT digit, as a 5-bit relay code
#
# The digit codes are not binary numbers; they are relay patterns:
#	blank 00	0 25	1 03	2 31	3 33	4 17
#	5 36		6 34	7 23	8 35	9 37		(all octal)
# Rows: 013 PROG, 012 VERB, 011 NOUN, 010 R1 digit 1, 07 R1 digits 2-3 and
# the + sign, 06 R1 digits 4-5. Row numbers are OCTAL.
#
# WHY THE VECTORS EXIST.
# Nothing is resident in this machine: no operating system, no library. The
# hardware starts at address 04000 (GO), and when an interrupt arrives it
# jumps to a fixed slot, four words apart, from 04004 up to 04050. A program
# must own all of those slots. Unused ones hold RESUME (return to whatever was
# interrupted) plus three NOOPs, so a stray interrupt - a key press, say -
# does no harm.
#
# WHY THE IDLE LOOP TOUCHES NEWJOB.
# The real computer has a watchdog, the NIGHT WATCHMAN. The Executive was
# expected to look at location NEWJOB (067) regularly; if nothing does for
# about 1.28 s the hardware decides the software is lost and forces a restart.
# So the idle loop reads NEWJOB on every pass. It also runs a CA, not just a
# TCF: a loop made only of TC instructions trips another alarm, TC TRAP.
#
# WHY T3RUPT MUST BE FREQUENT.
# A third watchdog, RUPT LOCK, restarts the machine when no interrupt has been
# serviced for roughly 140 ms. So this program arms TIME3 to fire T3RUPT every
# 40 ms and the handler just re-arms it. 37774 is 4 counts short of overflow,
# and TIME3 counts every 10 ms. A slower tick (once a second, say) is made in
# software by counting these 40 ms interrupts, as the other examples do.

A		EQUALS	0			# register definitions (as in yaYUL)
L		EQUALS	1
Q		EQUALS	2
ARUPT		EQUALS	10			# interrupt save cell for A
LRUPT		EQUALS	11			# interrupt save cell for L
QRUPT		EQUALS	12			# interrupt save cell for Q
TIME3		EQUALS	26
NEWJOB		EQUALS	67			# touching it feeds the Night Watchman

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

		SETLOC	4024			# KEYRUPT1: this program ignores keys
		RESUME
		NOOP
		NOOP
		NOOP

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
START		CA	T3START
		TS	TIME3			# first T3RUPT in 40 ms

		CA	PROGWD
		EXTEND
		WRITE	10			# PROG 11
		CA	VERBWD
		EXTEND
		WRITE	10			# VERB 06
		CA	NOUNWD
		EXTEND
		WRITE	10			# NOUN 01
		CA	R1ROW0
		EXTEND
		WRITE	10			# R1 digit 1
		CA	R1ROW7
		EXTEND
		WRITE	10			# + sign, R1 digits 2 and 3
		CA	R1ROW6
		EXTEND
		WRITE	10			# R1 digits 4 and 5
		RELINT				# now interrupts may come

IDLE		CA	NEWJOB			# touch NEWJOB, then a non-TC instruction
		TCF	IDLE

T3RUPT		CA	T3START
		TS	TIME3			# schedule the next T3RUPT
		EXTEND
		QXCH	QRUPT			# restore Q
		DXCH	ARUPT			# restore A and L
		RESUME

# The relay words. Row = bits 15-12, sign = bit 11, left digit = bits 10-6,
# right digit = bits 5-1.
PROGWD		OCT	54143			# row 013 (PROG): left 1 = 03 (03<<5 = 0140), right 1 = 03
VERBWD		OCT	51274			# row 012 (VERB): left 0 = 25 (25<<5 = 1240), right 6 = 34
NOUNWD		OCT	45243			# row 011 (NOUN): left 0 = 25 (1240), right 1 = 03
R1ROW0		OCT	40003			# row 010: R1 digit 1 only, in the right field: 1 = 03
R1ROW7		OCT	37473			# row 07 with bit 11 = + sign: left 2 = 31 (31<<5 = 1440), right 3 = 33
R1ROW6		OCT	30776			# row 06, bit 11 clear: left 4 = 17 (17<<5 = 0740), right 5 = 36
T3START		OCT	37774			# TIME3 overflows after 4 counts of 10 ms = 40 ms
