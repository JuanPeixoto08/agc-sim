# FIBONACCI - steps the Fibonacci numbers in R1, one per second.
#
# R1 starts at 1 and then shows 1, 2, 3, 5, 8, 13 ... one step each second.
# The AGC adds in 15-bit ones' complement, so the largest number is 16383.
# TS leaves a sign-corrected A and SKIPS the next instruction when the value
# it was storing had overflowed, which is how this program notices that the
# next Fibonacci number (17711) no longer fits. It then holds the last value
# (10946) and flashes the OPR ERR lamp, once a second, forever.
#
# The 40 ms T3RUPT heartbeat (TIME3 = 37774) keeps Rupt Lock quiet; the
# one-second step is a software count of 25 heartbeats. The handler saves and
# restores A, L and Q; the idle loop touches NEWJOB for the Night Watchman.

A		EQUALS	0			# register definitions (as in yaYUL)
L		EQUALS	1
Q		EQUALS	2
ARUPT		EQUALS	10			# interrupt save cell for A
LRUPT		EQUALS	11			# interrupt save cell for L
QRUPT		EQUALS	12			# interrupt save cell for Q
TIME3		EQUALS	26
NEWJOB		EQUALS	67			# touching it feeds the Night Watchman

TICKS		EQUALS	100			# erasable: 40 ms ticks seen so far this second
PREV		EQUALS	101			# erasable: the previous Fibonacci number
CUR		EQUALS	102			# erasable: the number shown in R1
NEXT		EQUALS	103			# erasable: the sum being tried
HOLD		EQUALS	104			# erasable: nonzero once the sum overflowed
FLASH		EQUALS	105			# erasable: OPR ERR on/off while holding
WORK		EQUALS	106
DIGIX		EQUALS	107
TEMP		EQUALS	110
DIG1		EQUALS	111			# erasable: five decimal digits, DIG1 is the leftmost
DIG2		EQUALS	112
DIG3		EQUALS	113
DIG4		EQUALS	114
DIG5		EQUALS	115
TEN		EQUALS	116			# erasable: DV can only divide by an erasable cell, so 10 lives here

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

		SETLOC	4024			# KEYRUPT1: this program ignores keys, but must survive them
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
START		CA	TEN10
		TS	TEN			# the divisor for DV
		CA	ZERO
		TS	TICKS
		TS	PREV
		TS	HOLD
		TS	FLASH
		CA	ONE
		TS	CUR			# the sequence starts 1, 1, 2 ...
		CA	T3START
		TS	TIME3			# first T3RUPT in 40 ms
		CA	CUR
		TS	WORK
		TC	SHOWR1			# R1 = +00001
		RELINT
IDLE		CA	NEWJOB			# touch NEWJOB, then a non-TC instruction
		TCF	IDLE

T3RUPT		CA	T3START
		TS	TIME3			# schedule the next T3RUPT
		CA	TICKS
		AD	ONE
		TS	TICKS
		AD	NEG25			# 25 ticks of 40 ms = 1 s
		EXTEND
		BZF	ONESEC
		TCF	T3EXIT

ONESEC		CA	ZERO
		TS	TICKS
		CA	HOLD
		EXTEND
		BZF	ADVANCE			# not holding yet: take the next step
		CA	FLASH			# holding: flash OPR ERR
		EXTEND
		BZF	LAMPON
		CA	ZERO
		TCF	LAMPWR
LAMPON		CA	OPRERR
LAMPWR		TS	FLASH
		EXTEND
		WRITE	11			# channel 011 bit 7 = OPR ERR
		TCF	T3EXIT

ADVANCE		CA	CUR
		AD	PREV
		TS	NEXT			# skips the next word if the sum overflowed 15 bits
		TCF	NOOVF
		CA	ONE			# the next value would not fit: hold
		TS	HOLD
		CA	OPRERR
		TS	FLASH
		EXTEND
		WRITE	11			# OPR ERR on
		TCF	T3EXIT
NOOVF		CA	CUR
		TS	PREV
		CA	NEXT
		TS	CUR
		TS	WORK
		TC	SHOWR1			# show the new value in R1
T3EXIT		EXTEND
		QXCH	QRUPT			# restore Q
		DXCH	ARUPT			# restore A and L
		RESUME

# SHOWR1 - shows the unsigned number in WORK as +nnnnn in R1.
# BIN2DEC peels off decimal digits with DV: with A = 0 and L = n, "DV TEN"
# leaves n/10 in A and the remainder in L. Digits go to DIG1..DIG5, least
# significant last. Then each relay word is built from the digit tables.
SHOWR1		CA	FOUR
		TS	DIGIX			# digit index: 4 (DIG5) down to 0 (DIG1)
B2DLOOP		CA	WORK
		TS	L			# dividend = A:L = 0:WORK
		CA	ZERO
		EXTEND
		DV	TEN			# A = quotient, L = remainder
		TS	WORK			# quotient is what is left to convert
		CA	L			# remainder = this decimal digit
		INDEX	DIGIX
		TS	DIG1
		CCS	DIGIX
		TCF	B2DNEXT			# DIGIX was > 0: A = DIGIX - 1
		TCF	B2DDONE			# DIGIX was +0: all five digits done
		TCF	B2DDONE			# (negative values cannot occur)
		TCF	B2DDONE
B2DNEXT		TS	DIGIX
		TCF	B2DLOOP

B2DDONE		INDEX	DIG1			# row 010: R1 digit 1 in the right field
		CA	RIGHTTAB
		AD	ROW10
		EXTEND
		WRITE	10
		INDEX	DIG2			# row 07: + sign, R1 digits 2 and 3
		CA	LEFTTAB
		TS	TEMP
		INDEX	DIG3
		CA	RIGHTTAB
		AD	TEMP
		AD	ROW07PLUS
		EXTEND
		WRITE	10
		INDEX	DIG4			# row 06: R1 digits 4 and 5
		CA	LEFTTAB
		TS	TEMP
		INDEX	DIG5
		CA	RIGHTTAB
		AD	TEMP
		AD	ROW06
		EXTEND
		WRITE	10
		TC	Q

ZERO		OCT	0
ONE		OCT	1
FOUR		OCT	4
TEN10		DEC	10
ROW10		OCT	40000			# row 010 (R1 digit 1)
ROW07PLUS	OCT	36000			# row 07 with bit 11 set: the + sign
ROW06		OCT	30000			# row 06
NEG25		DEC	-25
OPRERR		OCT	100			# channel 011 bit 7: OPR ERR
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
