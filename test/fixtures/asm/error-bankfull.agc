# Parity fixture (must be rejected): bank 07 is used to its last word, so
# there is no room for its bugger word.
# expect error on line 7
		SETLOC	4000
		TCF	4000
		SETLOC	27777		# bank 07, offset 1777
		OCT	1
