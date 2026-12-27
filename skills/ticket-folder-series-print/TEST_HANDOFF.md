# Test Handoff

## Acceptance object

`ticket-folder-series-print/scripts/series_print.py` and its regression tests, using the existing A5 helper at `C:\Users\宋建建\.codex\skills\a5-folder-ticket-print\scripts\batch_print_a5.py`.

## Environment and inputs

- Windows PowerShell host.
- Bundled Python: `C:\Users\宋建建\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe`.
- Packages verified: `pypdf`, `pypdfium2`, `Pillow`, `reportlab`.
- Synthetic input: one numeric railway-ticket PDF, two identical regular PDFs, one ZIP, and one nested PDF that must be ignored.
- No live printer submission was performed.

## Test records

| Check | Command or entry point | Expected | Actual | Status |
| --- | --- | --- | --- | --- |
| Syntax/import | `python -B -m py_compile scripts/series_print.py scripts/test_series_print.py` | No syntax errors | Exit 0 | Passed |
| Regression suite | `python -B -m unittest discover -s scripts -p test_series_print.py -v` | Planning, claim, receipt and queue cases pass | 9/9 passed | Passed |
| Skill structure | `quick_validate.py <skill>` with UTF-8 mode and temporary YAML shim | Valid frontmatter and no TODO scaffold | `Skill is valid!` | Passed |
| CLI preflight | `series_print.py <regular> <rail> --helper <a5 helper>` | 3 PDFs, 1 ZIP excluded, 4 expected jobs, no ledger | Actual counts matched and no state directory | Passed |
| Installed tree and encoding | Recursive file listing plus UTF-8/BOM check | Six formal files only; no cache or test residue; UTF-8 without BOM | Six expected files, all UTF-8 without BOM | Passed |
| Helper integrity | SHA-256 of `a5-folder-ticket-print/scripts/batch_print_a5.py` | Existing helper remains unchanged | `81FAF7E787BABDAD8ED3C5CF9013A477C1235B19C91198249284ECDB85BF8D4D` | Passed |

## Covered behavior

- Order-independent plan ID and SHA-256 duplicate reporting.
- Duplicate folder rejection and source-change detection after preflight.
- Atomic claim under two concurrent writers.
- Existing plan rejection unless `--allow-reprint` is explicit.
- Missing receipt, unsuccessful receipt, partial submission, missing queue observation, and queue probe error all remain `unconfirmed`.
- Successful mocked receipt plus empty relevant queue reaches `queue_drained` while `physical_output_verified` remains false.

## Not run and补验条件

- Live printer execution with `--execute`: not run; requires an explicit user request to print a selected real folder.
- Physical paper inspection: not available in this construction run; requires user or on-site confirmation.
- Real historical folders from earlier conversation: not present in the current environment; use a fresh preflight before any live execution.
