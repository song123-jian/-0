# Scodex 项目交接

## 1.3.207.0 正式版（2026-12-13）

| 范围 | 当前状态 |
| --- | --- |
| 正式程序 | 源码和应用版本为 1.3.207，Windows x64 程序产品版本为 1.3.207.0。正式入口已经验收。下载交付采用完整 ZIP，包含正式 EXE、运行依赖、资源和相对路径快捷方式。 |
| 聊天阅读 | 正文、文件摘要和工具活动按实际顺序显示。工具组可折叠，展开可查看命令、搜索、失败、停止和中断。审批和运行状态有独立提示。打开明细时保持阅读位置，「回到最新消息」可返回最新回复。 |
| 输入与控制 | 「模型与执行选项」集中管理模型、路线和回答深度。附件、权限、暂停、恢复和停止可直接操作。未发送草稿可跨重启恢复。 |
| 同步 | 应用保留本机资料及 Supabase 同步设置。真实项目的双向同步、真实公网模型和独立 CLI App Server 未纳入本次验收。 |
| 发布文件 | 源码与两份交接在仓库中。程序文件、运行依赖和校验清单在 [1.3.207 发布页](https://github.com/song123-jian/-0/releases/tag/v1.3.207)。 |

解压完整 ZIP 后双击 `EXE快捷启动.lnk`。同目录的 `Scodex工作台.exe` 也可直接打开。更新前先退出旧程序。需要回退时，保留用户资料并换用与目标版本匹配的程序目录。

实现见 [消息正文](../src/components/message-content.jsx)、[消息时间线](../src/components/message-timeline.jsx)、[工作台](../src/workbench.jsx) 和 [同步服务](../electron/supabase-sync.cjs)。验收环境、用例和哈希见 [测试交接](TEST_HANDOFF.md)。

## 文件自动化安全矩阵补齐与本机更新状态（2026-12-14）

- 源码基线：Git 标签 `v1.3.207`，提交 `dd5852cda5c444d55cedbe04ef3cf12c866cfedb`。新增 [文件操作安全矩阵](../tests/file-operation-security-matrix.test.mjs)，覆盖该版本的文件移动、路径授权、链接/别名、冲突、取消、中断恢复与日志隔离；仅修改测试与交接，没有产品实现差异。
- 定向验证：矩阵 23/23 通过；现有 `agent-tools` 文件操作回归 20/20 通过。逐项结果见 [测试交接](TEST_HANDOFF.md#文件自动化安全矩阵2026-12-14)。
- 程序更新状态：本机现有入口仍指向 `release/Scodex-Workbench-1.3.180-verified/win-unpacked/Scodex工作台.exe`（产品版本 1.3.180.0，SHA-256 `F8A0770F8368383C2B72B77361DE5EFC7632DF228764C51470AE604E99822D84`），用户资料参数仍为 `D:\cx\Scodex\Local\scodex-workbench`。本工作区没有 v1.3.207 完整程序包；标签构建输入缺少 `resources/local-model-runtime`，故未声称完成程序构建、替换或桌面验收。
- 清理记录：旧版不兼容矩阵副本因删除未执行，已从临时测试树移入 `D:\cx\Scodex\手动删除\agent-file-security-matrix-v1.3.207-incompatible-20261214.mjs`；SHA-256 `39CB2771353FC9D8EE7328256953AEA610696C1E1ACF771AA4A902CD545B3D33`，待人工删除。
- 安全约束与待办：不覆盖用户资料，不改快捷方式，不清理唯一已核实的旧版回退程序。先取得并校验 v1.3.207 完整分发包或补齐其版本匹配的构建资源，再完成实际程序验收、正式切换及旧版专属文件清理。

## GitHub v1.3.207 源码 ZIP 下载（2026-12-14）

- 官方 GitHub 标签源码归档保存为 [`v1.3.207-source.zip`](../v1.3.207-source.zip)，来源为 `https://codeload.github.com/song123-jian/-0/zip/refs/tags/v1.3.207`。标签提交：`dd5852cda5c444d55cedbe04ef3cf12c866cfedb`。
- 校验结果：ZIP 可读取，720 个条目；归档根目录 `-0-1.3.207`，其中 `package.json` 版本为 `1.3.207`；文件大小 103,895,565 字节，SHA-256 `D44F4B333B9B08ACFB0DFCB8A51AEC3767A7DCF2B786BD885A0A72B79467FDDF`。
- 仓库同步：本地 `main` 已通过普通快进推送，`origin/main` 从 `e25e745d2faa2edb860d17749c6480734cdec5b4` 更新至 `104f88e493b2fd60efbdd9f89238fcb76007ab6f`，包含 v1.3.207 发布、文件安全矩阵和本次交接记录；源码 ZIP 保留为本地下载文件，未加入 Git。
- 下载目标在操作前不存在，因此本次为新建保存，并非覆盖已有 ZIP。该文件是源码归档，不是 Windows 完整程序包；未解压覆盖工作区，也未更改快捷方式、用户资料或现有 1.3.180.0 程序。
