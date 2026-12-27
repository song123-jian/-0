# Skill Project Handoff

## 2026-12-21 component-verification supplement

The existing Skill now includes `scripts/verify_release.py` and [its contract](references/component-verification.md). The helper snapshots an explicitly identified package component set and checks missing/changed/unexpected files plus optional real Windows shortcut routing. It has no third-party runtime dependency and does not replace the app, modify shortcuts, or establish functional acceptance. The existing installer/data-migration/remote-publication boundaries remain in place.

This phase passed the official structure validator using PyYAML isolated in the authoring workspace. A fresh local Codex app-server 0.149.1 `skills/list` request with `forceReload=true` discovered this exact path as enabled; the old desktop conversation catalog was not asserted refreshed. Twelve desktop helper tests passed, including Windows COM shortcuts with Chinese paths. These results supersede the historical limitations below for the current artifact, while actual app-release forward testing remains a per-application task.

Main project: `C:/Users/宋建建/Documents/Codex/2026-12-21/skill-14/HANDOFF.md`; test evidence is linked from that project’s `TEST_HANDOFF.md`. Original Skill and metadata snapshots are preserved under its `backups/windows-local-app-release/`. Only three Skill packages were in scope.

## Prior authoring record (historical)


## Current status

The personal Skill `windows-local-app-release` is authored at `SKILL.md`, with UI metadata at `agents/openai.yaml`. It covers candidate build, formal replacement, rollback, preserving separate user data/configuration, local-folder package boundaries, and evidence reporting.

Live discovery in the current Codex session is unverified: the available Skill catalog is a turn-start snapshot and no Skill reload/lookup tool is exposed here. The bundled structure validator is also blocked because the active Python environment does not provide PyYAML. Manual structure and encoding checks passed; details are in `TEST_HANDOFF.md`.

## Completed request

| Request | Result | Evidence / limitation |
| --- | --- | --- |
| Create the recommended local Windows app release Skill | Authored `SKILL.md` and `agents/openai.yaml` | Manual structure/UTF-8 checks passed; independent read-only review scored 96/100; live discovery and bundled validator remain unverified |

## Scope and decisions

- Applies to packaged Windows desktop applications updated in an existing local folder.
- Excludes MSI/MSIX and other installer lifecycle tasks, ordinary bug diagnosis, and remote GitHub publishing.
- Formal replacement requires authorization for the target. Candidate build does not imply permission to replace the formal installation.
- User data/configuration remain outside the versioned program replacement set. Program rollback is not treated as data rollback; format changes require a migration and data-recovery plan.
- No scripts, dependencies, or extra runtime resources are required.

## Continue

1. When a current Skill loader or refreshed catalog is available, verify that the new Skill is discovered under the exact name `windows-local-app-release`.
2. When PyYAML is available in an approved existing validation environment, run the bundled `quick_validate.py` against this folder. Do not install a dependency solely to remove the documented limitation without checking the active task's scope.
3. Revise only if actual use reveals a concrete routing or workflow defect.