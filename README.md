# Scodex Workbench

Scodex 工作台是基于 Electron、React 和 Vite 的 Windows 桌面应用。它支持无项目对话、本地任务、项目文件、Git 和拉取请求、技能及 MCP 连接。

当前仓库源码版本为 **1.3.228**。下方下载入口仍对应已发布的 **1.3.214** 便携包，本次源码上传未更新发行资产。源码测试与程序包的对应边界见[项目交接](docs/HANDOFF.md)和[测试交接](docs/TEST_HANDOFF.md)。

## 下载 Windows x64 便携版

从 [1.3.214 发行页](https://github.com/song123-jian/-0/releases/tag/v1.3.214) 下载 **Scodex-Workbench-1.3.214-x64.exe**。将文件放在普通目录中，双击即可启动。程序会临时解包，正常退出后清理临时文件。EXE 无 Authenticode 签名。下载后用 [发行校验信息](docs/RELEASE.json) 核对 SHA-256。

首次运行时程序使用本机资料目录。请在「模型与连接」填写自己的服务地址和凭据。便携包内置 Node.js、Python 和 pip。Git 功能使用系统 PATH 中已有的 Git，缺少时可安装 [Git for Windows](https://gitforwindows.org/) 后重启工作台。设置里的「重新安装」只修复便携包内置工具。

受限命令仍依赖 Windows ProcessContainer。遇到 PSEC 不可用时，请按 [Microsoft 支持表](https://github.com/microsoft/mxc/blob/v1.1.0/docs/backends/process-container/os-version-support.md) 检查 Windows 版本与更新状态。

## 从源码开发

需要 Windows x64、Node.js 24.x 和 npm。以下命令在源码根目录运行。

    npm ci
    npm exec --no -- install-electron
    npm run prepare:windows-sandbox
    npm run build
    npm run dev

test 脚本运行单元测试。需要单独安装旧版 Windows 命令行启动器的用例可通过 SCODEX_LEGACY_ROOT 指定其目录。测试记录和本机隔离复验方法见[测试交接](docs/TEST_HANDOFF.md)。

完整 Windows 便携包所需的固定版本资源及构建步骤见[构建输入](docs/BUILD_INPUTS.md)。仓库只跟踪本版源码与所需构建材料。成品 EXE 存放在同仓库的发行资产中。

[项目交接](docs/HANDOFF.md) · [开发流程](docs/WORKFLOW.md)
