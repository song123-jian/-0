# Scodex Workbench

A Windows desktop workbench built with Electron, React, and Vite. Start a conversation and complete local tasks without creating a project; projects are optional and the last project can be archived or deleted. It brings project files, coding tasks, Git and pull-request workflows, installed skills, and MCP connections into one local application.

## Source and release status

This checkout contains Scodex Workbench source version **1.3.207**. The Windows x64 program reports **1.3.207.0** in its executable metadata.

The chat timeline keeps text and tool activity in order. Expand tool groups for command and search results. The composer keeps model selection, execution settings, permissions, pause, resume, stop, and unsent drafts accessible.

[Project handoff](docs/HANDOFF.md) · [Acceptance tests](docs/TEST_HANDOFF.md)

## Download

Download the [Scodex Workbench Windows x64 ZIP](https://github.com/song123-jian/-0/releases/tag/v1.3.207) and extract the entire archive. Double-click `EXE快捷启动.lnk` or open `Scodex工作台.exe` in the extracted folder. Keep `resources`, `locales`, and the other files beside the EXE. The release includes SHA-256 checksums and a per-file manifest.

The Windows ZIP includes the accepted runtime, the translation runtime and its bundled models, and the workspace runtimes. The source checkout includes the application code, build scripts, and development inputs. Complete offline packaging also uses version-matched runtime assets from the release.

## Requirements

- Windows 10 or later, x64
- Node.js 24.x and npm for source development; the downloaded application includes its workspace runtimes

### Windows command sandbox

Read-only and workspace-write commands require Windows ProcessContainer (PSEC). For Windows 11 25H2 x64, the bundled MXC 1.1.0 runner requires OS build `26200.9278` or later. Use `winver` to check the build. On earlier builds, use Windows Update and complete any requested restart. [Microsoft MXC 1.1.0 Windows support table](https://github.com/microsoft/mxc/blob/v1.1.0/docs/backends/process-container/os-version-support.md)

From the extracted folder containing `Scodex工作台.exe`, run the bundled probe in PowerShell.

```powershell
& '.\resources\windows-command-sandbox\wxc-exec.exe' --probe
```

Check the JSON for `probes.baseContainerApiPresent: true` and a healthy ProcessContainer status before testing restricted commands. The probe can exit with code `0` even when it reports `PSEC is not enabled`. In that state Scodex refuses restricted commands.

## Development

```powershell
npm ci
npm run prepare:windows-sandbox
npm run dev
```

Windows x64 packaging checks the pinned MXC runner and MIT license in the source tree and in the packaged application. It downloads verified copies from the npm registry when files are missing. For an offline build, supply the pinned `@microsoft/mxc-sdk@1.1.0` npm archive locally.

```powershell
npm run prepare:windows-sandbox -- 'D:\packages\mxc-sdk-1.1.0.tgz'
```

If a local resource fails verification, move the reported file aside and rerun the command. Already verified files are reused. The generated resources go under `resources/windows-command-sandbox/`.

Run the automated tests and build the renderer with:

```powershell
npm test
npm run build
```

Create the Windows x64 portable build and run the smoke checks with:

```powershell
npm run dist
```

The portable build uses the Node, Python, pip, and Git archives under `resources/workspace-tools-bundle/`. Build outputs and local application data are not source files and are excluded from Git.

## Project layout

- `electron/` — main process, IPC, local tools, Git/PR, SKILL, and MCP services
- `src/` — React interface and renderer-side application code
- `tests/` — unit tests and isolated UI acceptance drivers
- `scripts/` — build-time support scripts
- `docs/WORKFLOW.md` — development, verification, Git, SKILL, and MCP workflow notes

## Data and external services

Application credentials and user data remain local and are not included in this repository. GitHub and MCP access use the user-configured services and authentication. Local loopback fixtures are for development tests only; they do not establish compatibility with public services.
