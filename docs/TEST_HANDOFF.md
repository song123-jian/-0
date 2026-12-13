# Scodex 测试交接

## 1.3.207.0 正式版（2026-12-13）

Windows 11 x64 build 26300、Node.js 24.11.0。桌面应用由 Vite 和 Electron Builder 离线配置构建。候选和正式入口采用隔离资料、合成聊天及本机回环模型。正式产品版本为 `1.3.207.0`。

- `Scodex工作台.exe` 与 `Scodex.exe` 的 SHA‑256 均为 `A36A3F8659A47DB3AB8E07ECAEFA92B05AACC591156A4D42C5EFD972463EBE02`。
- `resources/app.asar` 的 SHA‑256 为 `B89B97C572EADCB9937DBB247A4C99311A2E3999D96DA77C9103551F931134DB`。

| 验收范围 | 操作与期望 | 实际结果 |
| --- | --- | --- |
| 聊天与键盘 | [界面驱动](../tests/chat-reference-parity-ui.cjs) 检查消息顺序、工具组、失败明细、复制、回到最新、键盘焦点及 390 × 660 视口。 | 候选和正式各 11/11。 |
| 模型与设置 | [执行设置驱动](../tests/execution-settings-ui.cjs) 切换模型、路线和回答深度，核对实际回环请求。 | 候选和正式各 29/29。 |
| 暂停、继续和权限 | [续接驱动](../tests/chat-continuation-ui.cjs) 在主窗口和独立窗口执行暂停、继续、停止、重启及权限交接，核对回执与文件操作次数。 | 候选和正式各 6/6。 |
| 上下文 | [上下文驱动](../tests/context-budget-ui.cjs) 检查路线菜单、预算、合成长历史压缩和重开恢复。 | 候选和正式各 4/4。 |
| 草稿和附件 | [草稿驱动](../tests/new-chat-draft-ui.cjs) 检查退出后恢复草稿、计划状态、历史条数、附件及发送。 | 候选、正式、部署清理后以及从发布 ZIP 解压的程序各 9/9。 |
| 正式冒烟 | [冒烟驱动](../tests/smoke.cjs) 检查导航、设置持久化、旧会话迁移、浏览器、终端、文件读写和关闭时保存草稿。 | 正式入口退出码 0。 |
| 发布包 | 使用正式部署清单核对 ZIP 内文件哈希。从解压目录调用 `EXE快捷启动.lnk`，确认打开同目录的 `Scodex工作台.exe`。 | 核对 ZIP 内 1,606 项，快捷启动成功。校验表和 ZIP 摘要见 [发布页](https://github.com/song123-jian/-0/releases/tag/v1.3.207)。 |

在源码目录运行驱动。聊天驱动依次接收 EXE 路径、输出目录和 `1.3.207`。草稿驱动使用 `SCODEX_DRAFT_EXE` 和 `SCODEX_DRAFT_VERSION=1.3.207`。冒烟驱动使用 `SCODEX_SMOKE_EXE`。其余参数由对应驱动声明。

90% 视觉相似度、真实 Supabase 双向同步、真实公网模型、独立 CLI App Server 和干净 Windows 系统上的安装器均未测试。
