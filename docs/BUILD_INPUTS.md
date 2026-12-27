# Windows 便携包构建输入

应用代码位于 electron、src、team-service 和 build。package-lock.json 固定 npm 软件包。开发阶段的渲染器构建可直接从干净检出完成。

## 完整 Windows x64 打包

1. 运行 `npm ci` 和 `npm exec --no -- install-electron` 安装锁定依赖和运行时。候选构建脚本会核对固定的 Microsoft MXC 1.1.0 沙盒资源。 全量模块测试还需要可启动的 Windows Codex App Server。没有默认的 `../bin/codex.exe` 时，将环境变量 `SCODEX_TEST_APP_SERVER` 指向已安装并确认可运行的 `codex.exe` 绝对路径；测试启动隔离进程并仅向本地模拟服务发请求。
2. 安装 Visual Studio C++ x64 和 Windows SDK，供构建时编译桌面捕获助手。
3. 源码检出已包含离线翻译的 Windows x64 Python 依赖和模型权重（`resources/encoder-decoder/`）、llama.cpp 运行时（`resources/local-model-runtime/`）、固定版本的 Windows 沙盒（`resources/windows-command-sandbox/`），以及 Node.js、Python 与 pip 归档（`resources/workspace-tools-bundle/`）。保留随资源提供的许可证与第三方声明，不复制机器本地配置、真实凭据或用户资料。翻译输入按 [版本清单](../resources/encoder-decoder/manifest.json) 和各 wheel 的 `*.dist-info/RECORD` 核验；Python 字节码缓存不入库。
4. 使用下面的脚本生成并验收公开便携候选包。它只随包分发三个工作区工具归档。另有个人安装包构建入口可使用脚本 scripts/download-workspace-tools.cjs 从官方来源恢复带校验的第三方工具输入，其中包括 MinGit。

    npm run dist:public-portable

正式候选构建使用上述 npm 入口，避免直接运行打包器跳过桌面回归。各发行脚本先跑 `npm run test:release`，包含模块测试和隔离桌面技能／目录附件回归；公开便携入口在打包后用同一套回归实跑候选 EXE。桌面检查使用隔离资料、真实 Electron 和本机回环模型，不发起线上模型请求。独立复测可用 `npm run test:desktop:skill-folder -- <候选 EXE 绝对路径>`。

仍引用 `tests/codex-package-tui-shortcuts.cjs` 的 14 个旧 CLI/TUI 脚本属于历史验收，保留供查阅。当前 `test:release` 和应用打包均不调用这些脚本。旧配套和当时使用的 CLI 未包含在当前检出中，未经补齐和实测，不能用这些脚本证明现有版本通过了对应的 TUI 功能验收。当前检查范围见 [上线审查测试交接](TEST_HANDOFF.md#launch-audit-steps-1-2)。

Windows x64 默认配置、离线安装包和公开便携包共用 `afterPack` 发行完整性门禁。应用目录组装完成、最终 EXE 封装前，门禁检查应用 EXE、`icudtl.dat`、`resources.pak`、`locales/en-US.pak`、`resources/app.asar` 的版本和 main 入口，并按 ASAR 清单核对 `app.asar.unpacked` 中所有解包文件的存在及大小，同时确认 Windows x64 Canvas 原生 `.node` 模块。任何一项缺失或不符都会中止打包，阻止不完整的应用目录进入发行件。更新时应从完整构建输出发布，不要只手工复制 `app.asar` 或主 EXE。

公开便携包使用系统 Git。应用没有找到可用 Git 时，用户可以自行安装 Git for Windows 后重新打开。MinGit 不在公开便携包或源码树中；只在需要内置 Git 的离线打包时运行 `node scripts/download-workspace-tools.cjs`，按固定版本和 SHA-256 恢复归档。

这里只跟踪运行所需的可分发资源。`node_modules/`、Electron 下载缓存、编译生成的桌面捕获助手和发行成品均不入库。Decoder-Only 所用 GGUF 由应用按预设来源和 SHA-256 下载到用户资料目录，不从其他机器复制缓存。模型服务凭据通过程序设置或相应的本机环境变量提供。

Windows 上若离线翻译报权重文件不存在，先核对哈希并从不含非 ASCII 字符的检出目录验证。相同输入在含中文用户名的目录中曾触发 SentencePiece 打开 `source.spm` 失败；这不是权重缺失。

## Windows 浏览器接力扩展

Windows x64 打包在完整性校验后，使用 Windows .NET Framework x64 的 C# 编译器生成本机浏览器桥接，并随包复制扩展。以下步骤适用于包含 `resources/browser-handoff` 的候选。内置浏览器与 Windows 窗口接力无需安装这个扩展。

1. 在 Scodex 发送栏旁选择「打开扩展安装目录」。在机器允许执行本地脚本的 PowerShell 中，从该目录运行 `./register.ps1 -Action Register -Browser Chrome`。Edge 使用 `-Browser Edge`。脚本只注册当前 Windows 用户，遇到其他副本的注册会停下并保留原值。
2. 在 Chrome 或 Edge 的扩展管理页启用开发者模式，加载该目录下的 `extension` 文件夹。保持该候选的安装路径不变。扩展目前通过本地目录加载。
3. 在 Scodex 打开要续办的聊天并选择「交接 Chrome／Edge 标签」。保持原网页为活动标签，在扩展弹窗输入这次生成的配对码，再从 Scodex 发送任务。
4. 用扩展弹窗或 Scodex 发送栏旁的按钮接管和归还。在原标签完成登录、验证码或其他敏感输入。切换到其他站点、关闭标签或断开连接会撤回共享。需要时重新打开目标页并共享。
5. 移除此候选的接入时，从同一目录运行 `./register.ps1 -Action Unregister -Browser Chrome` 或对应的 Edge 命令，然后在浏览器中移除该扩展。浏览器资料和网站登录状态保留。

`browser-extension/manifest.json` 的 `key` 是为本地加载固定扩展 ID 的公钥。凭据、配对码、签名私钥及浏览器资料均不属于构建输入。

## 上游资料

- [Electron 45.0.0](https://github.com/electron/electron/releases/tag/v45.0.0)
- [Microsoft MXC SDK](https://github.com/microsoft/mxc) 与 [Visual C++ 可再分发文件](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution)
- [Node.js 24.11.0](https://nodejs.org/dist/v24.11.0/)、[Python 3.13.9](https://www.python.org/downloads/release/python-3139/) 和 [pip 25.3](https://pypi.org/project/pip/25.3/)
- [llama.cpp](https://github.com/ggml-org/llama.cpp) 与 [翻译模型登记](../resources/encoder-decoder/manifest.json)
