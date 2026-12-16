# Windows 便携包构建输入

应用代码位于 electron、src、team-service 和 build。package-lock.json 固定 npm 软件包。开发阶段的渲染器构建可直接从干净检出完成。

## 完整 Windows x64 打包

1. 运行 npm ci、npm exec --no -- install-electron、npm run prepare:windows-sandbox 和 npm run build。命令沙盒构建脚本核对固定的 Microsoft MXC 1.1.0 下载及安装包内容。
2. 安装 Visual Studio C++ x64 和 Windows SDK。运行 npm run build:desktop-capture 编译桌面捕获助手。
3. 恢复与发行版本对应的翻译 Python 依赖、模型权重和本地模型运行时。可从已校验的同版便携 EXE 用 7-Zip 读取 NSIS 应用负载。将负载中 resources/encoder-decoder 下的 python 和 weights 复制到源码同名位置，将 resources/local-model 复制到源码的 resources/local-model-runtime。按 [版本清单](../resources/encoder-decoder/manifest.json) 核对模型及 Python 软件包版本。机器本地配置和用户资料无需复制。
4. 使用下面的配置生成公开便携包。它只随包分发三个工作区工具归档。另有个人安装包构建入口可使用脚本 scripts/download-workspace-tools.cjs 从官方来源恢复带校验的第三方工具输入，其中包括 MinGit。

    npm exec --no -- electron-builder --config build/public-portable-builder.cjs --win portable --x64

公开便携包使用系统 Git。应用没有找到可用 Git 时，用户可以自行安装 Git for Windows 后重新打开。Git 客户端不在公开便携包或当前源码树中。

## 上游资料

- [Electron 45.0.0](https://github.com/electron/electron/releases/tag/v45.0.0)
- [Microsoft MXC SDK](https://github.com/microsoft/mxc) 与 [Visual C++ 可再分发文件](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution)
- [Node.js 24.11.0](https://nodejs.org/dist/v24.11.0/)、[Python 3.13.9](https://www.python.org/downloads/release/python-3139/) 和 [pip 25.3](https://pypi.org/project/pip/25.3/)
- [llama.cpp](https://github.com/ggml-org/llama.cpp) 与 [翻译模型登记](../resources/encoder-decoder/manifest.json)
