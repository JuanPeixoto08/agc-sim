# LAMPS - walks through the DSKY lamps, one lamp per second.
#
# Two groups of lamps are driven by two different output channels:
#	channel 011 (DSALMOUT): bit 2 COMP ACTY, 3 UPLINK ACTY,
#	  4 TEMP, 5 KEY REL, 7 OPR ERR. (Bit 1 is ISS WARNING, which the LM
#	  DSKY has no lamp for, so the walk skips it. KEY REL and OPR ERR blink
#	  with the DSKY flash clock while they are on.)
#	channel 010, row 014 (octal, "row 12" of the lamp relay matrix): bit 3 VEL,
#	  4 NO ATT, 5 ALT, 6 GIMBAL LOCK, 8 TRACKER, 9 PROG. The word is
#	  row 014 in bits 15-12 (060000) plus one lamp bit.
# Every second the next step of an 11-step table is written to both channels,
# so exactly one lamp is lit at a time and the walk repeats forever.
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
LIDX		EQUALS	101			# erasable: current step, 0 to 11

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
START		CA	ZERO
		TS	TICKS
		TS	LIDX
		CA	T3START
		TS	TIME3			# first T3RUPT in 40 ms
		TC	SHOWLMP			# step 0: COMP ACTY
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
		CA	LIDX
		AD	ONE
		TS	LIDX
		AD	NEG11			# LIDX + 1 - 11 is zero at the end of the table
		EXTEND
		BZF	WRAP
		TCF	SHOWNEXT
WRAP		CA	ZERO
		TS	LIDX			# start the walk again
SHOWNEXT	TC	SHOWLMP
T3EXIT		EXTEND
		QXCH	QRUPT			# restore Q
		DXCH	ARUPT			# restore A and L
		RESUME

# SHOWLMP - writes step LIDX of both tables.
SHOWLMP		INDEX	LIDX
		CA	CH11TAB
		EXTEND
		WRITE	11			# the channel 011 lamps
		INDEX	LIDX
		CA	ROW14TAB
		EXTEND
		WRITE	10			# the row 014 lamps
		TC	Q

ZERO		OCT	0
ONE		OCT	1
NEG25		DEC	-25
NEG11		DEC	-11
T3START		OCT	37774			# TIME3 overflows after 4 counts of 10 ms = 40 ms

# Channel 011 value for each step.
CH11TAB		OCT	00002			# COMP ACTY
		OCT	00004			# UPLINK ACTY
		OCT	00010			# TEMP
		OCT	00020			# KEY REL
		OCT	00100			# OPR ERR
		OCT	0			# (the next six steps use row 014)
		OCT	0
		OCT	0
		OCT	0
		OCT	0
		OCT	0
# Row 014 word for each step: 060000 plus the lamp bit.
ROW14TAB	OCT	60000			# (the first five steps use channel 011)
		OCT	60000
		OCT	60000
		OCT	60000
		OCT	60000
		OCT	60004			# VEL
		OCT	60010			# NO ATT
		OCT	60020			# ALT
		OCT	60040			# GIMBAL LOCK
		OCT	60200			# TRACKER
		OCT	60400			# PROG
