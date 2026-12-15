# Scodex 项目交接

## 1.3.209 源码整理与 GitHub 同步（2026-12-15）

从 `534338d3d4f9baa669b849353ef7814dd1c3a7f0` 整理并提交 1.3.209 最新源码：39 个已跟踪文件修改和 2 个新增源码/测试文件，共 41 个文件，提交差异为 1,188 行新增、261 行删除。内容涵盖在线用途路由与原文资格、会话接续、压缩输出上限、文件读取逐文件呈现、相应测试及版本/Skill 文档。

提交 `ab191155e053fed61e1a5f178880ecf170c3fb36` 已推送到 `origin/main`。推送后 `git ls-remote` 回读与该提交一致，`git fetch origin` 后本地 `main` 与 `origin/main` 为 `0/0`。旧文件 `v1.3.207-source.zip`（103,895,565 字节）版本落后且未纳入仓库，保留在工作区。

整理时发现系统级 `core.autocrlf=true` 让 638 个字节与 HEAD 相同的 LF 文件因索引缓存大小按 CRLF 记录而显示为修改。逐一依据 Git 内容差异筛出这些路径后，仅刷新其索引元数据；没有改写文件内容。最终工作区只剩上述旧 ZIP 未跟踪。

本轮没有构建或替换 EXE。功能测试未在仓库同步步骤中重跑；已记录的定向测试证据见[测试交接](TEST_HANDOFF.md)。若需回退这次源码提交，使用 `git revert ab191155e053fed61e1a5f178880ecf170c3fb36`，不重写远端历史。

## 文档读取逐文件呈现同步四用途路线（2026-12-15）

将助手读取文件的活动记录改成逐文件显示，样式沿用现有绿色下划线文件名按钮；每个有可靠名称的文件单独一行，名称仍显示安全短标签并保留原打开回调。路径不进入可见标签。只对“文件”类型逐项拆行；网页、技能资料、目录、路径和图片继续沿用各自原来的合并或预览行为。失败、无文件名、重复路径、截断标记和文件读取顺序继续按原规则处理。

四种用途路线使用同一个 `AssistantTranscript` → `messageDisplayEntries` 消息呈现链路，因此此次共享组件改动同步适用于默认、通用对话与办公、代码与工具、翻译与摘要路线；没有改路线选择和模型配置。

实现见 [读取摘要整理](../src/lib/message-presentation.js)、[聊天记录呈现](../src/components/message-content.jsx) 和 [紧凑逐行样式](../src/styles.css)。回归覆盖见 [呈现行为测试](../tests/chat-visual-presentation.test.mjs) 与 [Electron 界面驱动](../tests/chat-reference-parity-ui.cjs)。

源码定向结果：呈现行为 **17/17**，用途路线选择 **14/14**；两个相关测试驱动文件语法检查通过。Electron 界面验收未完成：启动 Vite 与隔离 Electron 的操作被自动审批以 `blocked by policy` 拒绝，操作未执行；一次只读回查确认端口 4178 无监听、验收输出目录未创建。没有生成界面截图或报告，现有正式 EXE 也未重建，因此不声称打包程序已包含改动。

恢复方式：用本轮限定差异逐文件反向还原 `message-presentation.js`、`message-content.jsx`、`styles.css` 及两个读取呈现测试文件；不重置其他工作区内容、不改正式程序。实际界面复验需在获准启动隔离 Vite/Electron 的环境中运行上述界面驱动。

## 四用途路线的摘要压缩输出上限修复（2026-12-15）

四种用途路线共用 `runStandaloneTask` 的文字摘要调用。缺陷在于该调用用容量计算出的摘要令牌数覆盖了所选模型的 `maxOutputTokens`。例如 272,000 tokens 的模型窗口会请求 8,192 输出 tokens，即使该模型设置为 2,048；受控夹具证实这会收到 HTTP 400。此为代码路径与合成服务的复现，真实供应商返回尚未核实。

修复在共享摘要入口处将计算上限与 `modelOutputReservation` 给出的所选模型输出预留取较小值。摘要仍使用当前选定模型与 API 协议。路线选择、至少两个启用且已配置凭据模型的比较门槛、摘要提示词、历史/当前需求/工具配对保护、容量预算和失败时保留原记录的行为未改；没有跨模型自动重发，也没有改动四项路线文案。

定向回归覆盖默认、通用对话与办公、代码与工具、翻译与摘要四种路线，以及 Chat 和 Responses 两种协议；Responses 原生压缩明确被拒后，兼容摘要仍留在同一模型和协议。新增实现位于 [摘要调用](../electron/standalone-task.cjs)，回归用例位于 [上下文压缩测试](../tests/context-compaction.test.mjs)。三个相关测试文件合计 45/45 通过。压缩失败事件现在只附带过滤后的 4xx/5xx 数值 `httpStatus`，不包含供应商错误正文。

本轮仅修改源码和测试，没有重建桌面程序或替换入口；不能据此声称当前正式 EXE 已包含修复。真实供应商、真实资料及打包后的界面验收未覆盖。

## 1.3.209.0 桌面正式入口切换（2026-12-15）

已将正式启动入口切换到隔离验收的 `1.3.209.0`。桌面唯一活动快捷方式为 `C:\Users\宋建建\Desktop\Scodex工作台.lnk`，目标是 `D:\cx\Scodex\release\workbench-1.3.209-local\program-verified\win-unpacked\Scodex工作台.exe`，SHA-256 为 `2a951d6d4c07eda0864fd93ac97f586ba9ca6c17450dc3276053ede3f402ccb4`；启动参数继续使用正式资料目录 `D:\cx\Scodex\scodex-workbench`。正式资料本轮未由新版启动或迁移。

旧版 `1.3.208.0` 程序目录保持原样，清单 87/87 项匹配；额外文件是版本专属 `scodex-local-profile.json`。新版清单 85/85 项匹配；EXE 与 ASAR 哈希见[入口切换记录](../release/workbench-1.3.209-local/launch-switch.json)。切换前制作的正式资料回滚副本包含 10,788 个文件、826,108,862 字节，树 SHA-256 `5c855c636f8b17fe8b077157b945ea19fd2f859f9233e6ed94f0594cf6ea10d6`，位于 `D:\cx\Scodex\release\workbench-1.3.209-local\rollback\profile-pre-1.3.209.0-20261214`。

Windows Shell 通过隔离资料快捷方式打开候选，实见窗口标题 `Scodex` 和 PE `1.3.209.0`。项目 packaged smoke 读取到应用版本 `1.3.209.0` 并确认界面载入，但在工作区渲染资源身份断言处失败；细节见[测试交接](TEST_HANDOFF.md#132090-正式入口切换)。四条路线先前的 106/106 定向测试作为独立证据，本轮未重跑。首次用新版打开正式资料尚待验证。

项目根原有两条旧链接和用户开始菜单原有两条 Scodex 链接均以原 SHA-256 移入 `D:\cx\Scodex\release\workbench-1.3.209-local\rollback\shortcuts-pre-1.3.209.0`，按原位置分类保留。项目根、桌面及用户/公共开始菜单目前只枚举到桌面这一条活动 Scodex 入口。恢复时将旧链接从归档目录移回原路径，并把桌面链接目标改回 `release\workbench-1.3.208-local\program\win-unpacked\Scodex工作台.exe`。

隔离启动资料克隆已移至 `D:\cx\Scodex\手动删除\workbench-1.3.209-formal-launch-test-20261215`：10,863 个文件、826,423,565 字节。它与保留作回滚用途的 profile 副本分开；此前的 `workbench-1.3.209-ui-jmpR4b` 未动。

以应用 `1.3.208.0` 为基线，完成在线路线和文本来源资格优化。离线模型与翻译不在范围内；本轮只构建隔离候选，没有切换快捷入口或正式发布。

| 路线标记 | 保存与在线行为 |
| --- | --- |
| 默认（不指定用途） | 保存后清除该模型的显式路线标记，按默认候选参与选路。 |
| 通用对话与办公（`app-server`） | 保存为显式 `app-server`。普通聊天沿用 Scodex App Server 执行链；自动候选条件相同时优先于默认项。 |
| 代码与工具（`decoder-only`） | 作为代码和工具类任务的优先候选。 |
| 翻译与摘要（`encoder-decoder`） | 作为带完整、非空原文的翻译和摘要任务优先候选。目录清单、工作台状态、空内容、截断内容及缺少来源元数据的旧记录不能据此选入该类任务。 |

在线修改标记不会单独更换模型、服务地址或 API 协议。显式文本来源资格已贯通直接发送、历史、队列、运行中补充、重试和续接；历史保留原文但历史裁切会撤销资格。旧记录仍可读，缺少元数据时保守按通用任务处理。实现见 [来源资格](../electron/file-context.cjs)、[在线路由](../electron/architecture-routing.cjs)、[主进程调度](../electron/main.cjs) 和 [聊天入口](../src/workbench.jsx)。

隔离候选 `1.3.209.0` 位于 `D:\cx\Scodex\release\workbench-1.3.209-local\program-verified\win-unpacked\Scodex工作台.exe`，85 个文件；EXE SHA-256 `2a951d6d4c07eda0864fd93ac97f586ba9ca6c17450dc3276053ede3f402ccb4`，ASAR SHA-256 `6c0c15fb3d04565f7decf60dd3e423eb0df8d4222abf22e2c1190412e523c525`。设置页保存并回读四类标记；模型名、地址和协议保持不变。六条本机环回请求按预期命中通用、Decoder-Only 或 Encoder-Decoder 候选，详见 [界面验收报告](../release/workbench-1.3.209-local/online-routing-ui.json) 和 [测试交接](TEST_HANDOFF.md#13209-在线四条路线与原文资格优化)。

候选正常退出，隔离资料从临时目录完整移入 `D:\cx\Scodex\手动删除\workbench-1.3.209-ui-jmpR4b`，共 3,370 个文件、384,873,513 字节；自动删除被策略拦截，未重试删除。两条快捷方式未改动，仍指向 `1.3.208.0`。本轮未打开真实资料、未测试公网模型，也未验收离线路径。

## 2026-12-14 · Codex 与 Scodex 规则和技能

1.3.208 的个人规则在 `scodex-workbench/codex-home/AGENTS.md`，同目录 `skills` 下新增 3 项专用入口。`resources/bundled-skills` 的 3 个内置源保留既有名称，分别补充模板、哈希、页序和资料出处验收。改动针对可加载文档与技能选择，未重建、切换或发布程序。

| 需求 | 当前结论 | 证据及恢复 |
| --- | --- | --- |
| 规则与技能替换 | 已核对正式文件和两端加载。Scodex 以两个精确 ID 排除历史浏览器备份；同名 PDF 仍按来源选择。 | [交付说明](C:/Users/宋建建/Documents/Codex/2026-10-01/gu/work/redesign-20261214-145917/交付说明.md)；[原件备份](C:/Users/宋建建/Documents/Codex/2026-10-01/gu/work/redesign-20261214-145917/before.zip)。恢复前核对安装哈希与后续差异。 |

插件更新后须按新版本检查覆盖状态。未测试外部业务、打印及计费服务。

## 1.3.208 在线任务自动选路（本机 D 盘）

两个 D 盘快捷入口 **已切换至 1.3.208.0，并完成隔离启动与清理后复验**。开始菜单、用户资料及资料路径保持不变。在本轮范围内交付本机程序；源码和交接保留在原 `main` 工作区，未提交、未推送或创建 GitHub 发布。

| 范围 | 本轮结果 |
| --- | --- |
| 路由标记 | 聊天、模型设置和上下文显示统一使用「默认（不指定用途）」「通用对话与办公」「代码与工具」「翻译与摘要」。原保存值不变；标记不改变模型架构、服务地址或 API 协议。 |
| 在线自动选路 | 新请求按用途从已启用且已配置模型、地址和凭据的在线服务中选择。代码和纯文本翻译／摘要优先匹配对应标记，办公与普通问答优先用通用配置；缺少专用配置时回退通用或默认配置，无合适候选时保留原选择。界面展示实际模型及选择原因。 |
| 保留边界 | 手动模式保留所选模型；已绑定实施线路、图片请求及断点续接不被自动改选。内嵌原文的明确纯翻译／摘要不把原文中的操作词当成工具指令。服务失败不自动向其他服务重发。 |
| 程序与验收 | 应用版本 `1.3.208`，Windows x64 PE `1.3.208.0`，候选包与本机入口使用同一文件集。两个入口指向 `D:\cx\Scodex\release\workbench-1.3.208-local\program\win-unpacked\Scodex工作台.exe`；87 项程序文件与本机资料路由均已核对。见 [测试交接](TEST_HANDOFF.md#13208-在线任务自动选路本机-d-盘)、[组件清单](../release/workbench-1.3.208-local/package-verification.json)、[入口实测](../release/workbench-1.3.208-local/launch-switch-completed.json)。 |

**使用：** 在模型设置中为已配置的在线服务选择「路由标记」，保存后，在聊天的「执行路线」中选「自动选路」。如需固定服务，选择模型及「按模型配置」；也可在模型设置启用未手动指定聊天的自动选路默认值。

**回退与清理：** 保留 `D:\cx\Scodex\release\workbench-1.3.207-local\program\win-unpacked` 的完整旧包。需要回退时，先退出 1.3.208，再用本轮 [原快捷方式备份目录](../release/workbench-1.3.208-local/rollback) 的同名链接恢复两条 D 盘入口。不要同时用两个版本打开同一资料；如果新版已写入真实资料，回退前先备份并确认兼容性。递归删除被策略拦截，本轮 10 项已移入 `D:\cx\Scodex\手动删除\workbench-1.3.208-local-36593ed9ab1b`，并未删除，可按 [清单](../release/workbench-1.3.208-local/cleanup.json) 手动处理。未移动启动包、旧版和用户资料。

**边界：** 本轮不扩展、不验收离线模型。模型交互测试使用本机环回服务；未测试真实模型供应商、真实资料、开始菜单、原生 PSEC、协作或完整办公文件生成。实现见 [在线路由](../electron/architecture-routing.cjs)、[主进程调度](../electron/main.cjs)、[聊天入口](../src/workbench.jsx) 和 [设置](../src/components/architecture-routing-settings.jsx)。以下为 1.3.207 历史记录。

## 本机 D 盘 EXE 快捷启动（2026-12-14）

- **入口：** 新增 `D:\cx\Scodex\EXE快捷启动.lnk`，将已有 `D:\cx\Scodex\Scodex工作台.lnk` 从 1.3.180.0 切换至 1.3.207.0。新版程序为 `D:\cx\Scodex\release\workbench-1.3.207-local\program\win-unpacked\Scodex工作台.exe`。开始菜单仍指向旧版。见 [入口切换记录](../release/workbench-1.3.207-local/launch-switch.json)。
- **构建和资料：** [公开资产列表](https://github.com/song123-jian/-0/releases/expanded_assets/v1.3.207) 本次仅列源码归档。新版以 `v1.3.207` 标签源码 ZIP 在 D 盘隔离构建，是标准 x64 桌面版，不是原发布二进制。两个快捷方式及本地路由配置指向旧目录联接背后的同一实际目录 `D:\cx\Scodex\scodex-workbench`。没有迁移资料、用真实资料试跑、改动应用源码或推送仓库。
- **验证和回退：** [组件清单](../release/workbench-1.3.207-local/package-verification.json) 记录新版 87 个程序文件和原版 88 项逐一核对。实际隔离启动通过，边界见 [测试交接](TEST_HANDOFF.md)。退出新版后，可复制 `D:\cx\Scodex\release\workbench-1.3.207-local\rollback\Scodex工作台.lnk` 恢复同名入口，旧版完整程序目录原样保留。新增的「EXE快捷启动」仍指向新版；不要同时用两个版本打开同一资料。若已用新版写入真实资料，回退前先备份并核对兼容性。
- **清理：** 自动递归删除被策略拦截，五项本轮暂存已移至 `D:\cx\Scodex\手动删除\workbench-1.3.207-local-fa87b27cd0`，可手动删除该批次，不影响新旧程序。见 [清理记录](../release/workbench-1.3.207-local/cleanup.json)。

以下为 2026-12-13 历史发布记录，不作为本机程序或当前下载资产的凭据。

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
