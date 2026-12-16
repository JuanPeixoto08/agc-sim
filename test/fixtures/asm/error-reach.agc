# Parity fixture (must be rejected): CCS cannot reach fixed memory.
# expect error on line 5
A		EQUALS	0
		SETLOC	4000
LOOP		CCS	K
		TCF	LOOP
K		OCT	5
