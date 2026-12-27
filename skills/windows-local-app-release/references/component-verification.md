# Component verification contract

Use an available Python 3.10+ interpreter. The helper uses only the standard library.

## Create an explicit component baseline

Run from a known working directory; substitute the current task's actual paths:

~~~powershell
& $taskPython "<skill>/scripts/verify_release.py" snapshot --root "<candidate>" --entry "App.exe" --version "<actual-version>" --exclude "user-data" --out "<evidence>/candidate.json"
& $taskPython "<skill>/scripts/verify_release.py" verify --root "<staged-or-formal>" --manifest "<evidence>/candidate.json" --expected-version "<actual-version>" --shortcut "<entry>.lnk" --working-directory "<staged-or-formal>" --out "<evidence>/formal.json"
~~~

Snapshot the complete package, including resources and sidecars, after the build finishes. Confirm the entry and known required components against the build's package contract before treating the snapshot as complete: a snapshot cannot detect something already absent from its input. The version argument is recorded as caller-supplied, not read from PE metadata or the UI.

Exclusions name only previously identified non-versioned data directories/files, relative to the package root. They are explicit in the manifest and apply when comparing copies. Do not exclude program resources to make a check pass. Verification is strict: an unlisted component fails just like a missing or changed one. For a folder containing other applications, first isolate this application's component root.

## Evidence and results

- The manifest records schema version 1, entry, version label, exclusions, and every ordinary file's relative path, byte count, and SHA-256.
- Verification checks all members and unexpected files, and optionally reads an existing Windows shortcut using WScript.Shell. It does not create, update, launch, or delete a shortcut.
- To verify arguments without logging their contents, use `--expected-arguments-sha256`. Without this flag only target routing is checked; `--working-directory` separately checks the working directory. Unsupported environments produce an error rather than an inferred pass.
- Exit 0 means the requested integrity check passed, 1 means a completed comparison found differences, and 2 means invalid input, a lock/read failure, a timeout, or another incomplete check. JSON stdout describes the scope and issues. Reports and manifests use exclusive creation; choose a new evidence filename for another run.
- Paths are normalized for Windows separators; absolute paths, traversal, duplicate components, and reparse points in the component set are rejected. Hashing checks whether file size or modification time changed during reading; quiesce the build/install before comparison. This is a consistency aid, not a filesystem transaction.

## Recovery and acceptance boundary

A failed comparison does not change the program. Keep the candidate and evidence, diagnose the differing component, and use the established local release workflow for any authorized replacement or rollback. Do not generate a new baseline from a broken formal installation to turn the result green. Verify the previous rollback copy against its own original manifest.

After a successful byte comparison, separately launch the real target through the intended entry, inspect its displayed/embedded version, and exercise the changed workflow with isolated data. For queue or relay changes, cover the relevant failure timing and persisted result. Package matching never proves that model quality, UI behavior, settings preservation, or data recovery passed.
