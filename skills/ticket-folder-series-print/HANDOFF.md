# Handoff

## Current status

The `ticket-folder-series-print` skill is implemented as an orchestration layer over `a5-folder-ticket-print`. It plans multiple top-level ticket folders, records a batch ledger, and verifies queue state without claiming physical paper output.

## Completed requirements

| Date | Requirement | Status |
| --- | --- | --- |
| 2026-12-21 | Multi-folder A5 ticket preflight and batch orchestration | Completed |
| 2026-12-21 | Atomic claim and duplicate-run protection | Completed |
| 2026-12-21 | Unknown queue or receipt state must not trigger reprint | Completed |

## Main behavior

- Reuses `a5-folder-ticket-print/scripts/batch_print_a5.py` for classification, rendering, and actual Windows printing.
- Includes top-level PDFs only; reports and excludes ZIP files without extracting them.
- Preserves duplicate files as separate inputs, while recording duplicate SHA-256 groups.
- Computes an order-independent plan ID from folders, PDF hashes, printer, and copy rules.
- Stores `manifest.json` and `summary.md` under the configured state directory.
- Requires `--execute` for printing and `--allow-reprint` for a previously recorded plan.
- Marks missing receipts, partial submissions, unobserved jobs, queue errors, and timeouts as `unconfirmed`.
- `queue_drained` means the relevant queue entries were observed and later absent; it does not verify physical paper output.

## Validation

- `python -B -m py_compile scripts/series_print.py scripts/test_series_print.py`: passed.
- `python -B -m unittest discover -s scripts -p test_series_print.py -v`: 9 tests passed.
- `quick_validate.py` with `PYTHONUTF8=1` and a temporary minimal YAML shim: passed (`Skill is valid!`).
- CLI preflight against an isolated synthetic fixture: 3 PDFs, 1 ZIP excluded, 1 railway PDF, 4 expected jobs; no execution ledger was created.

## Limitations and risks

- Live `--execute` printing was intentionally not run during Skill construction; the current authorization covered Skill creation and tests, not new paper output.
- Physical paper output remains an independent confirmation step.
- Queue verification requires Windows PowerShell and the installed printer to be queryable.
- A stale lock directory after a crashed process requires an operator to verify no process is running before removing it.

## Installation and Continue

- Installed copy: `%USERPROFILE%\.codex\skills\ticket-folder-series-print` (final residuals were moved to the workspace `手动删除` archive; no residuals remain in the installed directory).
- For real printing, run preflight first, inspect the plan, then add `--execute` only after explicit user authorization for the selected folders.
