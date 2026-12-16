# Parity fixture: erasable memory, switched erasable banks, ERASE.
$inc-registers.agc

		SETLOC	24
T2		ERASE
T1		ERASE
PAIR		ERASE	1
LIST		ERASE	+3
		SETLOC	1400		# switched erasable bank 3
E3A		ERASE
E3B		ERASE	2
		SETLOC	3400		# bank 7
E7A		ERASE
E7Z		EQUALS	3777
		SETLOC	2000		# bank 4
E4		ERASE

		SETLOC	4000
		EBANK=	E3A
		CA	E3A
		TS	E3B
		INCR	E3B +1
		ADS	E7A
		XCH	E4
		LXCH	E7Z
		DXCH	E3B
		DAS	PAIR
		INDEX	E7A
		CCS	E7Z
		TC	+1
		EBANK=	E7A
		AD	T1
		CA	LIST +2
		MASK	1400
		TS	3777
		CS	2000
		TC	+1
