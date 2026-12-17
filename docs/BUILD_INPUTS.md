# Windows 便携包构建输入

应用代码位于 electron、src、team-service 和 build。package-lock.json 固定 npm 软件包。开发阶段的渲染器构建可直接从干净检出完成。

## 完整 Windows x64 打包

1. 运行 `npm ci` 和 `npm exec --no -- install-electron` 安装锁定依赖和运行时。候选构建脚本会核对固定的 Microsoft MXC 1.1.0 沙盒资源。 全量模块测试还需要可启动的 Windows Codex App Server。没有默认的 `../bin/codex.exe` 时，将环境变量 `SCODEX_TEST_APP_SERVER` 指向已安装并确认可运行的 `codex.exe` 绝对路径；测试启动隔离进程并仅向本地模拟服务发请求。
2. 安装 Visual Studio C++ x64 和 Windows SDK，供构建时编译桌面捕获助手。
3. 恢复与发行版本对应的翻译 Python 依赖、模型权重和本地模型运行时。可从已校验的同版便携 EXE 用 7-Zip 读取 NSIS 应用负载。将负载中 resources/encoder-decoder 下的 python 和 weights 复制到源码同名位置，将 resources/local-model 复制到源码的 resources/local-model-runtime。按 [版本清单](../resources/encoder-decoder/manifest.json) 核对模型及 Python 软件包版本。机器本地配置和用户资料无需复制。
4. 使用下面的脚本生成并验收公开便携候选包。它只随包分发三个工作区工具归档。另有个人安装包构建入口可使用脚本 scripts/download-workspace-tools.cjs 从官方来源恢复带校验的第三方工具输入，其中包括 MinGit。

    npm run dist:public-portable

正式候选构建使用上述 npm 入口，避免直接运行打包器跳过桌面回归。各发行脚本先跑 `npm run test:release`，包含模块测试和隔离桌面技能／目录附件回归；公开便携入口在打包后用同一套回归实跑候选 EXE。桌面检查使用隔离资料、真实 Electron 和本机回环模型，不发起线上模型请求。独立复测可用 `npm run test:desktop:skill-folder -- <候选 EXE 绝对路径>`。

Windows x64 默认配置、离线安装包和公开便携包共用 `afterPack` 发行完整性门禁。应用目录组装完成、最终 EXE 封装前，门禁检查应用 EXE、`icudtl.dat`、`resources.pak`、`locales/en-US.pak`、`resources/app.asar` 的版本和 main 入口，并按 ASAR 清单核对 `app.asar.unpacked` 中所有解包文件的存在及大小，同时确认 Windows x64 Canvas 原生 `.node` 模块。任何一项缺失或不符都会中止打包，阻止不完整的应用目录进入发行件。更新时应从完整构建输出发布，不要只手工复制 `app.asar` 或主 EXE。

公开便携包使用系统 Git。应用没有找到可用 Git 时，用户可以自行安装 Git for Windows 后重新打开。Git 客户端不在公开便携包或当前源码树中。

## 上游资料

- [Electron 45.0.0](https://github.com/electron/electron/releases/tag/v45.0.0)
- [Microsoft MXC SDK](https://github.com/microsoft/mxc) 与 [Visual C++ 可再分发文件](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution)
- [Node.js 24.11.0](https://nodejs.org/dist/v24.11.0/)、[Python 3.13.9](https://www.python.org/downloads/release/python-3139/) 和 [pip 25.3](https://pypi.org/project/pip/25.3/)
- [llama.cpp](https://github.com/ggml-org/llama.cpp) 与 [翻译模型登记](../resources/encoder-decoder/manifest.json)
