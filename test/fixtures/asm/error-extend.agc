# Parity fixture (must be rejected): extracode without EXTEND.
# expect error on line 4
		SETLOC	4000
		DCA	K
		TCF	-1
K		2DEC	5
