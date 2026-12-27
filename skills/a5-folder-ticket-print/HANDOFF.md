# Handoff

## Current status

The a5-folder-ticket-print skill is implemented for Windows A5 batch printing without WPS.

## Completed requirement

| Date | Requirement | Status |
| --- | --- | --- |
| 2026-09-28 | Reusable skill for the verified ticket-printing workflow | Completed |

## Main behavior

- Preflights PDF and ZIP counts, railway classification, page counts, hashes, duplicates, and blank-page warnings.
- Defaults to railway tickets times two and other PDFs times one.
- Uses 600 DPI, A5, simplex, automatic orientation, proportional fit, and centering.
- Corrects Canon landscape printable-area width and height before scaling.
- Prints only with explicit --execute; supports a one-page railway sample.
- Reports submission and queue evidence without claiming physical output.

## Validation

- Run quick_validate.py against the skill directory.
- Run the helper without --execute against a known folder and verify expected counts.
- Do not use --execute as a validation step unless the user explicitly authorizes a print.

## Limitations and risks

- Railway classification uses PDF text keywords plus a numeric-filename fallback and must be reviewed during preflight.
- The execution path requires Windows PowerShell, System.Drawing.Printing, A5 driver support, and the bundled Python PDF packages.
- Actual paper output is not independently verified unless the user confirms it.
