# Parity fixture: every basic instruction once, plus the implied forms.
$inc-registers.agc

		SETLOC	4000
START		TC	SUB		# TC K12
		CCS	VAR
		TCF	START
		DAS	DVAR		# encodes K+1
		LXCH	VAR
		INCR	VAR
		ADS	VAR
		CA	CONST
		CAF	CONST
		CS	CONST
		INDEX	VAR
		DXCH	DVAR		# encodes K+1
		TS	VAR
		XCH	VAR
		AD	CONST
		MASK	CONST
		TC	+2		# relative operands
		TCF	-1
		CA	6000		# absolute number

# Implied-address forms
		XXALQ
		XLQ
		RETURN
		RELINT
		INHINT
		EXTEND
		ZQ
		NOOP
		COM
		DOUBLE
		DDOUBL
		ZL
		OVSK
		TCAA
		DTCF
		DTCB
		RESUME
		TC	6		# explicit TC 6 also sets EXTEND
		DV	VAR
SUB		RETURN

CONST		OCT	12345
		SETLOC	100
VAR		ERASE
DVAR		ERASE	1
		NOOP			# NOOP in erasable is CA A (not stored)
