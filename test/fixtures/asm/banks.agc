# Parity fixture: fixed banks, cross-bank TC/TCF, BANK/SETLOC/BLOCK, and
# banks filled close to the end (bugger words with fewer TC-self words).
$inc-registers.agc

		SETLOC	4000
		TC	IN4		# fixed-fixed -> switched bank (FB set at run time)
		TCF	IN5
		CA	BANKS4
		TS	FB
		TC	IN4
		EXTEND
		DCA	JUMP5
		DTCF
JUMP5		2FCADR	IN5
BANKS4		OCT	10000
HOME		TCF	HOME

		BANK	4
IN4		TC	IN5		# bank 04 -> bank 05: yaYUL does not check banks
		TC	HOME
		TCF	HOME
		RETURN

		BANK	5
IN5		CA	IN4 +1
		TCF	BACK4

		BANK	4		# continue bank 04 where it stopped
BACK4		TCF	IN4

		BLOCK	02		# continue fixed-fixed bank 02
		TC	BACK4
		BLOCK	03
B3		TCF	B3
		BANK	3
		TC	B3

		BANK	7
NEAR7		OCT	7
		SETLOC	27775		# bank 07, offset 1775: one TC-self word fits
		OCT	1

		SETLOC	31776		# bank 10, offset 1776: only the bugger word fits
		OCT	2

		SETLOC	NEAR7
		SETLOC	NEAR7 5
		OCT	3

		BANK	40		# superbank range
SUP		TC	SUP
		BANK	43
		TC	SUP
