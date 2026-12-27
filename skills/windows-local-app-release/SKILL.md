---
name: windows-local-app-release
description: >-
  Build, replace, verify, or roll back a Windows desktop app installed in a local
  folder. Use when changing the formal local EXE or packaged app and candidate
  validation, preserving user data, or restoring the prior release matters. Do
  not use for ordinary bug diagnosis, installer lifecycle, or GitHub publishing.
---

# Windows Local App Release

Use this skill to move a requested Windows desktop release from a build candidate
to a verified local installation while keeping the app's user data and settings
separate from versioned program files.

## Identify the release boundary

- Confirm the requested outcome: candidate build, formal local replacement, or
  rollback. Building a candidate does not by itself authorize replacing the
  user's formal copy.
- Locate the actual source, build command, packaged entry point, formal install
  directory, version source, and any version-specific resources or sidecars.
- Locate runtime data, configuration, logs, and backups. Treat paths and files
  outside the program's versioned component set as user state unless evidence
  proves otherwise. Never include secrets or customer records in release logs.
- Check the project handoff and existing local changes when available. Preserve
  user changes and use the project's established version scheme and build tool.

## Build and qualify a candidate

1. Record the current formal version and the names, sizes, and SHA-256 hashes of
   the program components that a release may replace. Record data and config
   hashes or non-sensitive summaries without exposing their contents. If no
   formal release exists yet, mark the baseline as absent.
2. Build into an isolated candidate directory. Do not write build output into
   the formal install directory. Keep the source, build command, tool versions,
   candidate path, version, and artifact hashes traceable.
3. Check the candidate's expected files and embedded version. Run it with the
   app's supported disposable profile or copied test data when practical. Do
   not point a candidate at live user data when the workflow may write to it.
   For each affected workflow, record the test input/data, actions, expected and
   actual result, and any persisted-state readback. A successful build or
   process launch alone is not functional acceptance.
4. When process lifecycle or single-instance behavior changed, verify normal
   startup, a second launch, graceful exit, and a fresh restart. Confirm the
   second launch reaches the existing instance where that is the app contract.
5. If the release changes a persistent format (such as a database or config),
   validate migration and compatibility on a copy. Define whether old and new
   app versions can read/write that format and how user data is restored. Use
   `data-migration-validation` when available. Restoring the old program does
   not roll back already-migrated data; if the data recovery plan is unclear,
   do not replace the formal copy.
6. Do not replace the formal copy when the candidate fails, the data boundary is
   unclear, or the replacement set is incomplete.

## Replace or roll back the formal copy

- Before formal replacement, confirm the user authorized that target and that
  the current formal path and version still match the recorded baseline. If
  another process changed them, stop and reconcile the new state. Authorization
  to replace program files does not automatically authorize a data migration.
- Confirm a complete, readable, restorable copy of the previous version exists
  before touching versioned files. Keep user data and configuration outside the
  replacement set. If the package uses versioned resources or sidecars, replace
  the complete identified set rather than only the EXE.
- Ask the running app to exit through its supported graceful path and verify
  that it stopped. Do not force-kill an unknown process to release a file lock.
  If a process remains or the target is still held, stop the replacement and
  report the blocker.
- Stage the candidate beside the formal directory, then replace only the
  identified versioned components. Re-read the formal path, version, and hashes
  after the change.
- Start the formal installation and verify the affected real workflow plus the
  expected data and configuration state. If startup or acceptance fails, stop
  cleanup, restore the saved prior version, and verify the restored entry point
  and data compatibility separately.
- Remove temporary artifacts only after acceptance and rollback-copy integrity
  are confirmed. Delete or move only files proven to belong to this task; retain
  user state, historical evidence, and the chosen rollback copy.

## Executable integrity helper

Use [the helper contract](references/component-verification.md) when comparing a candidate, staged formal copy, or rollback directory. `scripts/verify_release.py` snapshots the complete identified component set, detects missing/changed/unexpected files, and optionally resolves a real Windows `.lnk` to check its target, working directory, and arguments digest. Keep manifests and reports outside the component root.

The helper is read-only with respect to the program and shortcuts. A matching snapshot verifies bytes and entry routing; it does not verify the embedded version, a real workflow, data migration, or recovery. Keep those results separate. A caller-supplied version is a label until checked against the program.

## Scope boundaries

This skill covers replacement of a packaged desktop app's versioned files in an
existing local folder. It does not cover MSI/MSIX or other installer-based
install, upgrade, or uninstall flows. Use an installer-specific skill only if
one is actually available; otherwise handle that as a separately scoped task.
Ordinary defect diagnosis belongs to the available debugging/diagnostics skill.
Remote GitHub Release publication belongs to `github-release-publisher`.

## Report evidence

Summarize the source and build command, build/tool version, candidate and formal
paths, app version, artifact hashes, rollback path, test environment and input,
operations, expected/actual result, persisted-state readback, and data/config
preservation check. Clearly distinguish candidate-only from formal replacement.
Mark any unavailable runtime, UI, rollback, migration, or Skill-loading check as
unverified with its reason; do not infer success from a returned command,
existing process, or open page alone.