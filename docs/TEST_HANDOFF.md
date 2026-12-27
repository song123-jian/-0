# Scodex 测试交接

<a id="browser-desktop-handoff-20261227"></a>
## 浏览器与 Windows 人机接力验收（2026-12-27）

对象是 Windows x64 [隔离候选](../release/verification/browser-desktop-handoff-20261227/joint-final-local-candidate/win-unpacked/Scodex.exe)，产品版本 1.3.245.0。内置浏览器、Chrome、Edge 和原生窗口均用这个 EXE，并使用独立资料。工作树源码版本 1.3.243 另行运行定向测试与 Vite 渲染器构建。

| 范围 | 可复核结果 |
| --- | --- |
| U1 与源码 | [冻结候选 57 项](../release/verification/browser-desktop-handoff-20261227/joint-focused-retest.log)和[工作树 57 项](../release/verification/browser-desktop-handoff-20261227/source-focused-retest.log)均通过，0 失败、0 跳过。覆盖队列清理、旧审批失效、拒绝替代目标和独立入口互斥。候选 Windows 打包及桥接资源校验通过。[工作树渲染器构建](../release/verification/browser-desktop-handoff-20261227/source-renderer-build.log)成功，仍有现有模块外置和分块大小提示。 |
| U2 内置浏览器 | [最终回执](../release/verification/browser-desktop-handoff-20261227/u5-joint-built-in/browser-handoff-ui.json)覆盖同一标签登录后续办、富文本、归还后只保存一次、撤销未通过的审批、人工阶段零模型请求、跨站拒绝及关闭标签。20 次测量，接管 P95 127.81 ms，归还到首个新观察 P95 30.67 ms。分别低于 300 ms 和 1,500 ms 的约定门槛。 |
| U3 Chrome／Edge | [Chrome 159.0.8154.113](../release/verification/browser-desktop-handoff-20261227/joint-final-chrome-native/surface-handoff-ui.json)和 [Edge 159.0.4402.78](../release/verification/browser-desktop-handoff-20261227/joint-final-edge-native/surface-handoff-ui.json)运行真实 MV3 扩展、原生桥接和本机回环站点。核对同一标签和请求、人工登录、过期审批撤销、只保存一次，以及跨站、关闭、断线撤权。浏览器、候选均退出码 0，隔离验收用注册项已还原。 |
| U4 Windows 窗口 | [实际浮条与窗口回执](../release/verification/browser-desktop-handoff-20261227/joint-final-desktop/surface-handoff-ui.json)验证原窗口、受保护输入、旧审批、旧快照和独立截图限制，拒绝原窗口关闭后的替代窗口。[夹具最终状态](../release/verification/browser-desktop-handoff-20261227/joint-final-desktop/window.json)和测试断言均确认只提交一次。早期通用回执的 commits 顶层计数对本项未赋值。 |
| U5 真实 Supabase | 真实 Supabase 登录页已加载，登录后的原标签接手及只读查询尚未完成验证。本轮未提交 Supabase SQL，也未修改业务数据。 [本机脱敏回执](../release/verification/browser-desktop-handoff-20261227/u5-live-supabase-20261227141823998/result.json)。模型为本机内存夹具。登录阶段不读取表单或截屏，未把凭据发给模型。 |

U5 继续条件为在隔离候选的原标签手动登录并回到同一项目，确认编辑器内容后仅执行一次 SELECT 1 AS handoff_check;，再回读结果。 回环验收只覆盖所列站点夹具和窗口，未对任意网站和桌面程序承诺可操作。未验收正式安装或扩展商店版本。

[项目交接](HANDOFF.md#browser-desktop-handoff-20261227)

<a id="git-source-sync-20261227"></a>
## GitHub 源码同步验收（2026-12-27，1.3.243）

在 Windows x64、Node.js 24.11.0、Vite 7.3.7、Electron 45.0.0 上从暂存源码检出隔离快照。复用与锁文件相符的 npm 依赖，界面使用独立资料、回环站点和模型夹具。实时工作区的后续并行变更未混入受测快照。

| 范围 | 实测结果与边界 |
| --- | --- |
| 模块测试 | 15 个模块，83 通过、0 失败、0 跳过。覆盖存储、备份、浏览器、工作区保存、构建配置等。见[定向日志](../release/verification/git-source-sync-20261227T132049Z-b4fc3cf/focused-tests.log)。 |
| 启动与构建 | 初次启动在 `verification-report.cjs` 默认导入失败，界面停在启动页。补齐清单后浏览器运行时错误为空，并通过[渲染器构建](../release/verification/git-source-sync-20261227T132049Z-b4fc3cf/renderer-build.log)。复测沿用实际 Electron 源码入口和独立回环 Vite 端口。 |
| 浏览器实测 | 手动分享、撤回权限、回到原任务、只保存一次，以及 AI 交给用户登录后继续原任务和标签均通过。程序正常退出。仅用合成凭据与本机服务。见[界面回执](../release/verification/git-source-sync-20261227T132049Z-b4fc3cf/browser-handoff-passed.json)。 |
| 文件与 Git | 对照暂存路径、大小、常见凭据模式及 1,419 项忽略资源的实际字节。远端分支、完整路径集合、模式和 blob 标识以[本机回读](../release/verification/git-source-sync-20261227T132049Z-b4fc3cf/git-result.json)记录为准。 |

先前 LA-3 全量回归覆盖当时的快照。同步快照与旧回执存在变动，本轮按上表补验。未运行真实外部账号、重跑 8 GiB 压测、构建正式候选或验收正式安装入口。

[项目交接](HANDOFF.md#git-source-sync-20261227)

<a id="context-steering-resume-1-3-245"></a>
## 自动压缩、运行中补充与断流续接验收（1.3.245，已通过）

对象为 Windows x64 [正式程序](../release/formal-1.3.245-context-steering-resume-final/win-unpacked/Scodex.exe)，运行版本 1.3.245，产品版本 1.3.245.0。所有正式验收均核对实际 EXE、应用归档指纹和隔离资料路径。桌面与开始菜单使用正式快捷方式的同字节副本，经 Windows Shell 启动，只在测试副本中指定隔离参数。

| 证据 | 实际结果 |
| --- | --- |
| [定向测试](../release/verification/context-steering-resume-1.3.245-final-20261227/focused-tests-final.log) | 211 通过、0 失败、0 跳过。覆盖摘要时限、百万级合成边界及超出 169 tokens 的旧历史、受保护内容超限、补充回执关联、续接和断流。旧测试报告保留，复验补齐了显式 5 次重连配置及计划回执的验证条件。 |
| [预算面板](../release/verification/context-steering-resume-1.3.245-final-20261227/budget/context-budget-ui.json)与[独立续接](../release/verification/context-steering-resume-1.3.245-final-20261227/candidate-resume.json) | 12 项界面检查与独立 RT-RESUME 通过。包括手动入口移除、只估算草稿文字且附件单列、预算口径一致、边界零发送、视口和主题、失败后的继续入口。 |
| [同一任务联合回环](../release/verification/context-steering-resume-1.3.245-final-20261227/candidate-joint-loopback-final.json) | 摘要流尚未结束时主请求完成实际写入，约 45 秒无进展时关闭摘要流。补充在服务响应头前已有唯一记录，首段正文到达时才确认受理。HTTP 200 流内上游重置未自动重发。重启后双击继续只产生一个运行，沿用原回复及任务，补充进入同一计划。已完成写入保留，未完整调用零执行。 |
| [真实主模型](../release/verification/context-steering-resume-1.3.245-final-20261227/candidate-joint-real.json) | 采用 12,000 tokens 配置窗口和 512 输出预留。实际模型生成两批摘要且答对隔离代号，后续只发一次主请求并复用摘要。主请求纯输入分别为 1,117 与 1,144 tokens。早期仅复制加密配置的两次尝试均未出站，最终由同一 Windows 用户的程序从受保护配置正常加载凭据，未导出明文，临时资料已清理。 |
| [桌面入口](../release/verification/context-steering-resume-1.3.245-final-20261227/formal-desktop-joint.json)和[开始菜单](../release/verification/context-steering-resume-1.3.245-final-20261227/formal-menu-joint.json) | 两个入口各通过同一任务的 4 项联合检查，各正常退出 3 次。正式包逐项核对 2,734 个组件。 |
| [清理及复验](../release/verification/context-steering-resume-1.3.245-final-20261227/retirement-readback.json) | 两个旧程序目录核实已移除。旧程序移出后，[新版双入口](../release/verification/context-steering-resume-1.3.245-final-20261227/post-detach-current.json)与[断流流程](../release/verification/context-steering-resume-1.3.245-final-20261227/post-detach-resume.json)通过，移除后再核对入口和关键组件指纹。8,405 项资料及两份配置无差异。 |

线上只测试了合成资料和缩小的容量窗口。故障时序及百万级边界使用本机回环和定向测试。未在原会话或真实模型上测试百万级容量，不据此推断上游容量。未访问 Supabase。

[项目交接](HANDOFF.md#context-steering-resume-1-3-245) · [预算面板截图](../release/verification/context-steering-resume-1.3.245-final-20261227/budget/context-budget-ui.png) · [最终资料核对](../release/verification/context-steering-resume-1.3.245-final-20261227/protected-data-delivered.json)

<a id="formal-context-recovery-1-3-244"></a>
## 上下文修复正式验收（1.3.244，已通过）

历史验收对象为 Windows x64 的 1.3.244 程序。该程序已按本轮要求清理，现有结果见[新版正式验收](#context-steering-resume-1-3-245)。运行态 1.3.244，Windows 产品版本 1.3.244.0。Windows Shell 从桌面及开始菜单实际快捷方式的同字节副本启动，只替换副本中的验收参数，实测 profile、项目和 Scodex 配置路径均独立，模型使用本机回环服务。模型凭据由合成测试提供。

| 证据 | 结果 |
| --- | --- |
| 定向与构建 | [定向测试](../release/verification/context-recovery-1.3.244-20261227/focused-tests.log) 160 通过、0 失败、0 跳过。旧文件读取差额样本为 829,669 / 829,500 tokens，摘要可用或需旧记录节选时主请求均恰好一次。受保护输入超限时主请求为 0。Vite 和 Electron Builder 已构建完整组件。 |
| 候选与正式入口 | [候选](../release/verification/context-recovery-1.3.244-20261227/candidate-receipt/context-budget-ui.json) 12 项通过。[桌面](../release/verification/context-recovery-1.3.244-20261227/formal-desktop/context-budget-ui.json)和[开始菜单](../release/verification/context-recovery-1.3.244-20261227/formal-menu/context-budget-ui.json)各 12 项通过，各实启和正常退出 5 次。回读实际 EXE、ASAR、隔离资料及快捷方式源哈希。 |
| 自动压缩与续接 | 正式桌面旧历史样本由 891,910 降至 63,037 输入 tokens，主请求恰好 1 次。重开后复用摘要，启动时未重发。摘要失败保留原记录，取消摘要关闭连接且未写入新摘要。原任务续接仍归类系统提示词。 |
| 数据与界面 | 正式桌面受保护样本中，面板、错误和诊断均为 892,820 / 829,500 tokens，超出 63,320，主请求 0 次。预算面板「上下文压缩额度」紧跟「输出预留」。草稿文字估算和附件单列、键盘、深色、窄窗和缩放通过。手动入口和旧命令没有发起压缩请求。 |
| 完整组件与资料 | [最终清单](../release/verification/context-recovery-1.3.244-20261227/formal-components.json)核对 2,734 项，与候选字节一致。与 1.3.243 相比保留 2,731 项外部组件，3 项变化对应版本 EXE、ASAR 和离线清单。[资料比较](../release/verification/context-recovery-1.3.244-20261227/protected-data-delta.json)记录 8,403 项文件及两份项目规则和配置保持。 |
| 回退和清理 | [回退实启](../release/verification/context-recovery-1.3.244-20261227/rollback-launch.json)两次通过，旧组件 2,734 项逐一复核。四个本轮临时目录已删除并回读，两个正式功能夹具和回环服务均已结束。详见[清理记录](../release/verification/context-recovery-1.3.244-20261227/qa-cleanup.json)。 |

使用合成对话完成真实桌面操作和请求计数。未使用真实服务、未重跑截图中的原会话。真实服务容量和摘要质量尚未完成验证。

[项目交接](HANDOFF.md#formal-context-recovery-1-3-244) · [正式桌面验收截图](../release/verification/context-recovery-1.3.244-20261227/formal-desktop/context-budget-ui.png) · [入口最终回读](../release/verification/context-recovery-1.3.244-20261227/delivery-readback.json)

<a id="launch-audit-steps-1-2"></a>
## 上线审查第 1、2 步验收（源码 1.3.243）

对象为 main 的 2038548 及本轮工作树增量，Node v24.11.0。UI 验收通过 Windows x64 Electron 从源码及独立 Vite 渲染产物启动。测试使用独立 profile、工作区、home 和合成资料。原生文件选择框使用固定的隔离路径替身。没有使用真实模型凭据、外部业务账号或正式用户资料。

| 范围 | 证据与结果 |
| --- | --- |
| 静态核对 | [源码清单](../release/verification/launch-audit-steps-1-2-20261227/source-input.json)记录 855 项，784 个 JS 类文件及 20 个 PowerShell 脚本通过语法检查。14 个旧脚本的缺失引用单列。语法通过不等于逐文件语义审查。 |
| LA-2 最终定向 | [32 文件日志](../release/verification/launch-audit-steps-1-2-20261227/focused-tests-final.log)为 490 通过、0 失败、1 跳过。跳过的是当前机器具备 Windows ProcessContainer 时不适用的不可用分支。[输入指纹](../release/verification/launch-audit-steps-1-2-20261227/focused-tests-final-inputs.json)在运行期间无变化。先前旧用例把送达未确认的补充判成未使用，按保留原文和禁止自动重发的行为修正后复跑通过。 |
| 并行输入复查 | 清单之后仅三个测试输入发生变化。用当时最新的模型恢复、压缩与补充测试文件复跑，[补验日志](../release/verification/launch-audit-steps-1-2-20261227/concurrent-input-recheck-f97cf934.log)为 71 通过、0 失败、0 跳过。与前一批有重叠，结果分别记录。收尾核对两批有效输入无进一步变化。 |
| LA-2 隔离桌面 | [主回执](../release/verification/launch-audit-steps-1-2-20261227/desktop-source-4.json)7 项通过，正常退出两次。实际保存和回读 CSV、XLSX，外部修改保留，副本可重新打开，拒绝工作区外与只读写入。备份导入导出、重复导入、坏文件、超过 500 MB 拒绝和重开回读通过。经实际 IPC 保存合法定时并拒绝不存在的时刻，重开后定时和归档均可回读。早期桌面回执保留，最终以落盘和界面回读为准。 |
| LA-2 TSV 补验 | [TSV 回执](../release/verification/launch-audit-steps-1-2-20261227/desktop-source-tsv.json)通过独立启动和 1 条业务检查。两列数据正常分列，修改落盘，外部更新后原文件保持，另存副本保留原第二列且可重开。退出码为 0。 |
| 正式入口 | [静态回读](../release/verification/launch-audit-steps-1-2-20261227/final-readback.json)确认 1.3.244 的 EXE 和 ASAR 仍匹配历史回执。首次回读两个快捷方式均匹配。收尾期间开始菜单转向另一项任务的 1.3.245.0，桌面当时仍为 1.3.244.0。本轮未实启这两个正式入口。[ASAR 对照](../release/verification/launch-audit-steps-1-2-20261227/formal-package-scope.json)核对两个包共 14 个文件实例，所查三条修复尚未进入这两个包。 |

上表为原阶段证据。各次隔离 profile 和合成资料目录已确认不在原位置。证据目录保留，未测算释放空间。后续仅实施 LA-3，容量验收按用户更新为 8 GiB。

### LA-3 全量审查与设备存储

实际测试对象为源码 1.3.243、Node 24.11.0、Electron 45.0.0 和独立资料目录。文件选择对话框使用隔离路径，界面、IPC、Git、SQLite 和文件读写均经实际程序。源码与正式入口的边界见[项目交接](HANDOFF.md#launch-audit-steps-1-2)。

| 事项 | 实际结果与证据 |
| --- | --- |
| 逐文件静态核对 | [最终清单](../release/verification/launch-audit-full-LA3/source-review-1798376178033.json)记录 865 项，850 项通过对应解析，15 项仅列入清单。14 个缺失的静态引用均属旧 CLI/TUI 测试。当前 `test:release` 静态链路无缺失引用。[接口与随附资料核对](../release/verification/launch-audit-full-LA3/audit-ipc-and-assets-1798376370385.json)核对 291 个 IPC 请求通道以及 1,192 份随附技能资源，所查注册和文件指纹均匹配。静态结果不证明逐文件语义和全部业务流程。 |
| 设备存储桌面 | [布局回执](../release/verification/launch-audit-full-LA3/backup-layout-1798375232802.json)核对设置总数仍为 22，只有一个「设备存储」。区块顺序、用量刷新、真实 Git 工作树创建、旧聊天归档恢复及草稿回读通过。深色、窄窗和缩放通过。[实际页面](../release/verification/launch-audit-full-LA3/device-storage-layout-1798375232802.png)。 |
| 备份保护 | [69 项定向测试](../release/verification/launch-audit-full-LA3/final-storage-focused.log)通过。[桌面旧快照测试](../release/verification/launch-audit-full-LA3/backup-stale-1798374572152.json)拒绝确认时覆盖新记录。归档事务测试覆盖坏格式、源文件变化、重复导入和导出数量限制。 |
| 最终容量复验 | [8 GiB 回执](../release/verification/launch-audit-full-LA3/backup-capacity8-1798375271708.json)使用实际写入的 8,589,934,592 字节、512 个对话和 1,024 条消息。预览、导入、分页、快速改词的正文搜索、去重、导出及重开回读均通过。导出后逐条读回 513 个对话，超过上限 1 字节被拒绝。主进程峰值工作集约 1.62 GiB。[499 MiB 复验](../release/verification/launch-audit-full-LA3/backup-capacity499-1798375245302.json)额外验证原归档副本删除失败时保留聊天、重开仍隐藏旧副本、解除故障后正确删除。 |
| 真实服务 | [模型回执](../release/verification/launch-audit-full-LA3/backup-service-1798374934392.json)在隔离资料启用同源子路由，通过设备存储的子智能体入口完成真实模型任务。退出重开可读回，来源配置和 Windows 保护凭据保持原样。[全量模块日志](../release/verification/launch-audit-full-LA3/full-regression-final-1798376041489.log)记录实际团队服务 CLI、HTTP、成果两版、权限撤回和服务重启持久化。 |
| 全量回归 | [最终日志](../release/verification/launch-audit-full-LA3/full-regression-final-1798376041489.log)及[输入回执](../release/verification/launch-audit-full-LA3/full-regression-final-1798376041489.json)使用同一 CLI 0.167.0-alpha.4.1，199 个测试模块，1,844 通过、0 失败、5 跳过。跳过项为当前机器不适用的 ProcessContainer 分支、两项需创建 Windows 文件符号链接、两项缺少旧启动器。通过的全量复验覆盖首次补充回环失败和并行浏览器修改引起的断言失败。861 项已捕获的输入在测试期间未变化。[发布入口桌面回归](../release/verification/launch-audit-full-LA3/release-skill-folder-ui-final-1798376144779.log)在源码和回环模型环境通过。 |
| 回退演练 | [通过回执](../release/verification/launch-audit-full-LA3/backup-rollback-1798375838606.json)用实际 1.3.245.0 EXE 和 34 MiB 合成备份。新版导入后，旧版正常显示普通聊天并经界面保存草稿，旧版不能显示独立归档但归档文件指纹保持。重开源码版后读回旧版草稿及归档正文，三个进程正常退出，正式 EXE 和 ASAR 指纹保持。首次通过 IPC 在界面外插入聊天的回读未通过，证据保留。通过的复验走旧版真实保存链路。 |

[最终入口与清理回读](../release/verification/launch-audit-full-LA3/la3-final-readback-1798376444892.json)确认本轮隔离资料目录已移除，正式快捷方式仍指向 1.3.245.0。正式候选、发行签名、真实 Supabase 等外部业务和全部界面功能尚未验收。

<a id="auto-context-recovery-20261227"></a>
## 旧历史自动压缩与预算统一（2026-12-27，源码 1.3.243）

对象是 `2038548` 基线及本轮增量。实际入口为依赖目录中的 Windows x64 Electron 加载源码和 [隔离渲染器](../release/verification/context-auto-20261227-source/final/renderer-layout/index.html)。使用独立 settings、profile、workspace 和回环服务。真实模型服务、截图中的会话、正式安装和公网数据均未进入测试。详见[项目交接](HANDOFF.md#auto-context-recovery-20261227)。

| 验收对象 | 结果和证据 |
| --- | --- |
| CTX-1 原差额复现 | 固定纯输入 `829,669 / 829,500`，仅超出 169。长旧文件读取可摘要或在摘要失败时被节选，随后主请求恰好发送一次。原工具配对和文件指纹不变。全为受保护的输入保留原文，主请求发出次数为 0。见 [最终定向日志](../release/verification/context-auto-20261227-source/final/layout-focused-tests.log)。 |
| CTX-2 实际压缩及降级 | 12 条 [预算面板桌面回执](../release/verification/context-auto-20261227-source/final/receipt-layout/context-budget-ui.json) 全通过。预检样本从 `911,394` 降至主请求输入 `82,521`，主请求仅一次。模型回报跨阈值样本通过 24 批压缩、摘要持久化和重开复用。摘要失败及取消不会写入新摘要，不重发已经完成的主请求。 |
| CTX-2 边界及容量拒绝 | 9 条 [Sol 边界回执](../release/verification/context-auto-20261227-source/final/sol-context-verified/context-compaction-ui.json) 全通过。隔离输入 `829,499` 在主请求前无需摘要，`829,500`、`829,501` 和 `1,000,000` 的历史先压缩后续发。服务容量回报触发受控重试一次，二次拒绝停止。摘要返回 503 的样本用旧记录节选降到 `829,499`，主请求成功且重开时无新摘要、无重发。 |
| CTX-2 历史复用 | [Responses](../release/verification/context-auto-20261227-source/final/responses-context-fixtures/context-compaction-ui.json) 3 条检查、[旧 Codex 记录](../release/verification/context-auto-20261227-source/final/native-context-fixtures/context-compaction-ui.json) 3 条、[摘要故障与取消](../release/verification/context-auto-20261227-source/final/failure-retry-layout/context-compaction-ui.json) 3 条、[旧文本摘要与对话修订](../release/verification/context-auto-20261227-source/final/conversation-revisions-targeted/revision-ui-verification.json) 2 条均通过。回读原聊天和旧压缩记录，验证所覆盖的模型输入不会再次携带被替换的原历史正文。 |
| CTX-3 数据一致性 | 用同一 callId 对比本地估算、预算、超出量、输出预留和配置窗口。受保护内容样本实际为 `912,304 / 829,500`，三处显示均超出 `82,804`，主请求与缓存统计均为 0。系统提示词归类、草稿文字估算、附件单列和打开「查看预算记录」均通过。见 [预算面板桌面回执](../release/verification/context-auto-20261227-source/final/receipt-layout/context-budget-ui.json)。 |
| CTX-3 界面和 CTX-4 手动入口 | [主流程](../release/verification/context-auto-20261227-source/final/receipt-layout/context-budget-ui.json) 和 [独立圆环回执](../release/verification/context-auto-20261227-source/final/context-indicator-fixtures/conversation-workflow-ui.json) 均通过。操作鼠标、Enter、Esc 和缩放 120%。深色长草稿 `520×620` 时完全可见，`520×480` 时面板向下展开且保留内部滚动，未发送草稿。旧命令提示不发送，草稿与历史保留。 |
| 构建和回归 | [原定向日志](../release/verification/context-auto-20261227-source/final/focused-tests.log) 348 通过、0 失败、0 跳过。最终布局进入 [Vite 构建](../release/verification/context-auto-20261227-source/final/renderer-layout.log)，1,990 个模块，既有分块体积提示保留。最终 [复测日志](../release/verification/context-auto-20261227-source/final/layout-focused-tests.log) 85 通过、0 失败、0 跳过，与前次定向范围重叠。 |

补验期间修正了旧样本把普通追问触发为执行任务、按过时的连接绑定构造摘要、输入预算不足以装入完整技能目录、忽略请求中的附件说明以及假设摘要失败一定阻断主请求的断言。保留原回执。只调整对应的合成测试输入和断言，未改变权限校验。广义输入栏布局及独立窗口失败回复重试的完整套件未通过，未计入通过数。分别记录了旧工具布局断言失败和独立窗口未看到旧「重试」控件。定向摘要复用及面板检查已单独通过。

隔离程序和回环服务已退出。预算脚本确认其临时 profile 已移除，协议、故障和圆环脚本清理成功。修订脚本在专用证据目录保留合成 fixture 供追查。留存带日志的渲染产物、完整截图和同图裁切，没有测算回收空间。正式 1.3.243.0 包静态对照仍使用旧提示。正式入口功能复验和真实服务质量仍未执行。

<a id="runtime-environment-1-3-243"></a>
## 执行环境、统一图标与内置 Skill 验收（2026-12-27，1.3.243）

验收 Windows x64 1.3.243.0 完整包和两个本机正式入口。应用界面显示 1.3.243。运行测试使用隔离的 profile、workspace 和本机回环模型，未使用真实账号或将资料发至公网。旧回退目录与替换方法见 [项目交接](HANDOFF.md#runtime-environment-1-3-243)。

| 验收对象 | 动作与实际结果 |
| --- | --- |
| ENV-1 真实基线与保护 | 替换前后比较了真实用户资料、规则、全局配置和共享工具。真实工作区与 3,163 个工具文件不变。真实用户目录有运行变化，同一旧任务的 1,513 个临时扫描文件退出后不再存在。原 1.3.242 ASAR 的文件差异跟踪结束会关闭并清理临时扫描目录。用户对话中仍存在该任务消息，续跑和差异记录仍在。见 [资料比较](../release/verification/runtime-environment-1.3.243-20261227/protected-data-comparison.json) 与 [最终回读](../release/verification/runtime-environment-1.3.243-20261227/delivery-file-readback.json)。 |
| ENV-2 源码与构建 | 环境、工具和 Skill 定向 52 通过，共用标题与界面定向 27 通过。使用 1,616 项冻结输入，最终 Vite 构建 1,988 模块，保留既有分块体积提示。Windows 完整构建退出码 0。分别见 [定向测试](../release/verification/runtime-environment-1.3.243-20261227/focused-tests-final.log)、[界面定向](../release/verification/runtime-environment-1.3.243-20261227/header-focused-tests.log)、[Vite 日志](../release/verification/runtime-environment-1.3.243-20261227/vite-header-build.log) 与 [Windows 日志](../release/verification/runtime-environment-1.3.243-20261227/windows-header-build.log)。 |
| ENV-3 执行环境 | 空隔离环境检测五项缺失。实际从固定官方源下载并校验 pip，其余内置包装入专用目录。Node 24.11.0、npm 11.6.1、Python 3.13.9、pip 25.3、Git 2.56.1.windows.2 与系统 PowerShell 5.1.26100 实际运行。健康重复操作不改活动指针，受控网络拒绝保留旧环境，并发修复共用一个操作 ID。见 [真实安装回执](../release/verification/runtime-environment-1.3.243-20261227/real-environment-receipt.json)。 |
| ENV-3 Skill 与界面 | 255 来源、165 个包、1,192 个文件逐项哈希一致。402 条源包现有引用随包保留，三项跨目录资料通过实际 `skill_read`，越界被拒。另有 72 条源包自身不存在的示例或引用。实际程序通过搜索、原文读取、选用、重开发现、深浅主题、窄栏、长路径、键盘与减少动态效果。项目依赖设置、活动指针及 Skill 启用偏好正常重开。见 [Skill 回读](../release/verification/runtime-environment-1.3.243-20261227/skill-readback.json) 与 [隔离界面](../release/verification/runtime-environment-1.3.243-20261227/packaged-ui/actual-ui.json)。 |
| ENV-4 完整组件与图标 | 最终 2,734 文件、2,043,245,002 字节，2,733 离线条目、1,534 项沿用组件、3 项 ASAR 解包和 29 项本地 AI 资源通过。再次逐文件回查无新增、缺失或内容变化。两个 EXE 的 16 至 256 像素共 9 帧匹配正式 ICO，桌面实际 EXE 与验收启动器字节一致。包内窗口 PNG、界面首页和关于页图标一致，开始菜单指向正式 EXE 图标。见 [组件清单](../release/verification/runtime-environment-1.3.243-20261227/final-component-readback.json)、[最终回查](../release/verification/runtime-environment-1.3.243-20261227/delivery-file-readback.json) 与 [图标回执](../release/verification/runtime-environment-1.3.243-20261227/icon-component-readback.json)。 |
| ENV-4 桌面 | 通过真实桌面启动器隔离实启两次并正常退出两次。环境就绪，健康重复操作提示无需下载，活动指针不变。Skill 原文与包内文件逐字一致，选用后显示“当前对话已启用”。首页加入和移除材料、保留中文草稿并预览旧成果、真实文件写入与回读、正常重开后草稿和结果持续可见。7 条接受检查通过，见 [桌面回执](../release/verification/runtime-environment-1.3.243-20261227/formal-desktop-home/actual-ui.json)。 |
| ENV-4 开始菜单 | 从实际链接的同字节副本追加隔离参数，Shell 启动同一正式 EXE 和 ASAR。环境健康重复、Skill 原文及选用、首页文件写入与回读、关于品牌与版本通过。回环模型接收到选中的 Skill 原文及 skill_read 等可用工具，返回结果由实际程序显示。5 条检查通过，见 [菜单回执](../release/verification/runtime-environment-1.3.243-20261227/formal-menu-home/actual-ui.json)。 |
| ENV-4 上版回退 | 隔离启动原桌面启动器备份确认 1.3.242、真实 home 和规则来源，正常退出。切换时旧进程保持，未执行正式回退。见 [回退实启回执](../release/verification/runtime-environment-1.3.243-20261227/formal-rollback-home/actual-ui.json) 与 [切换回执](../release/verification/runtime-environment-1.3.243-20261227/replacement-switch-readback.json)。 |

### 断言修正、未覆盖范围及终态

- 隔离最终包的两条历史失败分别源于读取了全局设置而漏掉项目覆盖，以及假定未发送的本轮 Skill 选择跨进程持久化。改用实际项目设置，重开核对 Skill 启用偏好和重新选择。桌面正式测试又有两条断言误用成功文案、设置原文长度下限，最终以包内原文逐字一致和真实启用文案复核通过。原失败回执保留，以上四条均未复现产品失败。
- ENV-4-TB 原生任务栏图标尚未完成目视验证。原生工具报告 Esc 停止，本轮停止窗口操作。已确认图标字节、九尺寸和窗口调用，无固定任务栏 Scodex 链接。恢复原生操作后观察本轮正式版窗体的任务栏显示。开始菜单隔离实例仍打开，所用本机回环服务已关闭，桌面隔离实例已正常退出。
- 未逐项执行业务 Skill 或配置真实插件连接，未测试公网模型和真实账号。环境的官方下载实测覆盖 pip，其他工具以匹配内置包完成。可选 Codex CLI 在隔离场景显示缺失，环境通用工具仍就绪。
- 最终未删除或移动带有恢复、复现价值的程序和证据目录。上一轮被策略拒绝删除的冻结依赖保持原位。没有测算回收空间。

<a id="task-workspace-1-3-242"></a>
## 任务驱动工作空间（2026-12-27，1.3.242，正式验收完成）

验收对象为 [Windows x64 正式程序](../release/formal-1.3.242-task-workspace/win-unpacked/Scodex.exe)，应用版本 1.3.242，Windows 四段号 1.3.242.0。源码修订 203854830aaa1effc11130c98c378f7ae21252dc 及本轮冻结工作树输入共 412 项，交付前逐项哈希比较无漂移。入口、组件、恢复和清理范围见[项目交接](HANDOFF.md#task-workspace-1-3-242)。综合回执为 [delivery-readback.json](../release/verification/task-workspace-1.3.242-20261227/delivery-readback.json)。

### U2 与 U3 源码及隔离界面

最终定向命令为 `node --test tests/workspace-home.test.mjs tests/recent-tasks.test.mjs tests/task-results.test.mjs tests/empty-project-draft.test.mjs`，25 通过、0 失败、0 跳过。最终渲染器构建成功，保留既有大于 500 KB 分块提示。本轮没有重新运行全量 Node 套件。

源码隔离界面覆盖中文共享草稿、无模型保护、网址识别与显式模式、CSV 加入移除、示例追加、重复提交、受控模型执行真实文件写入与回读、成果预览、原任务续接、HTTP 400 输入保护、项目隔离与草稿材料恢复、退出重开、键盘焦点、减少动态效果、浅深主题、384px 窄面板与 1464px 宽面板、20px 界面字号和实际 110% 缩放。文件、终端就绪、运行与预览及浏览器选项入口均已检查。

[源码界面回执](../release/verification/task-workspace-1.3.242-20261227/source-ui/actual-ui.json)保留 32 条历史检查，其中 26 条通过、6 条早期脚本选择器、时序或 API 使用失败已有后续修正验证。早期项目返回检查曾记录 draftRestored=false，确认为产品缺陷后修复，最终构建再次通过中文草稿及 CSV 材料恢复断言。历史记录保留，不将其表述为全部一次通过。原隔离主进程 7080 正常退出，退出码 0。

### U4 完整构建与回滚

| 验收对象 | 实际结果与证据 |
| --- | --- |
| 完整 Windows x64 构建 | 成功，最终包 1,543 个文件，3 个 ASAR 解包文件，1,542 项离线清单和 29 项本地 AI 资源。 |
| 既有内容保留 | 1,466 项复用资源一致。与 1.3.241 ASAR 的差异限于 package.json 和 dist，其他文件保持一致。外部文件无缺失、无额外项，变化限于 EXE、ASAR 和离线清单。 |
| 正式目录 | 与最终候选全量比对，缺失、额外和哈希变化均为 0。最终回读再次确认关键组件哈希。 |
| 完整回滚 | 1.3.240 的 1,542 项组件匹配来源。隔离启动确认版本、profile、workspace、home 和 500 MB 备份界面后正常退出，未执行正式回滚。 |

[最终定向日志](../release/verification/task-workspace-1.3.242-20261227/focused-home-final.log) · [渲染器构建](../release/verification/task-workspace-1.3.242-20261227/renderer-build-final.log) · [Windows 构建](../release/verification/task-workspace-1.3.242-20261227/windows-build.log) · [完整包清单](../release/verification/task-workspace-1.3.242-20261227/candidate-inventory-final.json) · [回滚清单](../release/verification/task-workspace-1.3.242-20261227/rollback-runtime-inventory.json) · [回滚隔离启动](../release/verification/task-workspace-1.3.242-20261227/rollback-entry/actual-ui.json)

### U5 两个正式入口的功能流程

正式桌面入口两次运行，PID 27328 和 25004，均正常退出。开始菜单采用真实快捷方式副本，仅在副本增加隔离参数，原快捷方式不被测试修改。开始菜单正式运行 PID 26996，正常退出。三个运行均确认实际 EXE、ASAR、1.3.242 版本、隔离 profile 与 workspace、E:/Scodex home 及个人规则唯一来源。

| 场景 | 实际结果 |
| --- | --- |
| 中文草稿与模型保护 | 原生中文输入与主聊天共享。无模型配置时打开配置对话框，输入保持，模型请求为 0。 |
| 材料与项目切换 | CSV 加入和移除正常，材料存在时禁用网页模式。切换项目后返回，原草稿与材料恢复，另一项目输入隔离。 |
| 成果预览与输入 | 有草稿和材料时内嵌只读预览既有成果。当前输入、材料和请求数保持。 |
| 重复提交与进度 | 连续双击仅创建一个主任务和一个首次请求，首页显示运行中。 |
| 真实文件工具与成果 | 桌面与开始菜单均通过受控模型执行 write_file、read_file，真实生成首页验收成果.md，正文为标题“首页验收成果”和“已保存并回读。”。首页展示已回复和真实成果。 |
| 最近成果与文件入口 | 最近成果进入对应任务与产物标签，选中文件后实际预览正确。首页文件入口也能打开真实成果，返回新标签页后共享草稿保持。 |
| 网页模式 | Ctrl+Enter 在内置浏览器打开本机网页，标题为“工作空间网页验收”，正文为“网页打开成功”，没有额外模型请求。 |
| HTTP 400 错误 | 仅产生一次错误请求，独立失败任务保留原用户输入及 CSV，前一成功任务保持。成功任务 6a8cb003-112c-403d-8a84-6dfe5ec66713，失败任务 eb8aa7ab-76b5-4915-8488-6892b36c4fad。 |
| 重启与材料边界 | 中文草稿“重开后保留的中文目标”和隐藏示例偏好恢复，未发送附件按设计不持久化。个人规则只出现一次，作用域 codex-personal，哈希一致。 |
| 正式宽面板与原功能入口 | 1464px 面板双栏为 576px 和 480px，无横向溢出，中文草稿与任务状态保持。浏览器选项中的批注截图、截图加入草稿、联系信息及登录入口仍在。 |

[正式桌面界面回执](../release/verification/task-workspace-1.3.242-20261227/formal-desktop-home/actual-ui.json) · [正式开始菜单界面回执](../release/verification/task-workspace-1.3.242-20261227/formal-menu-home/actual-ui.json) · [正式首页截图](../release/verification/task-workspace-1.3.242-20261227/formal-menu-home/workspace-home.png)

### 脚本诊断历史

正式桌面回执保留 19 条检查，其中 14 条通过和 5 条 test-harness 历史失败。开始菜单回执保留 8 条，其中 6 条通过和 2 条 test-harness 历史失败。对应修正与复验均保留在原回执中。

- 成果文件等待误用 node:fs.readFile 的 Promise 调用形式，应用已经完成工具写入和回读。改用 promises API 后通过。
- 打开成果列表后误以为已进入文件预览。补上选中文件的真实操作后通过。
- HTTP 400 后过早读取异步 library 快照，随后又误要求失败任务含两条用户消息。权威回读确认独立失败任务只有一条用户消息，成功任务另行保留，按准确标题核验通过，没有重发请求。
- 重启辅助程序误要求每次均无模型配置。第二次启动实际正确恢复隔离测试模型，修正预期并回查现有进程后继续。
- 开始菜单辅助程序选中了执行策略 Restricted 的 Windows PowerShell 5.1，应用没有启动，快捷方式副本未改。改用项目实际 PowerShell 7.7 的 RemoteSigned 宿主后通过，没有更改执行策略或使用 bypass。
- 放大按钮点击同一个事件轮次立即读布局，尺寸尚未更新。补上布局等待后确认 1464px 双栏通过。

### 资料保护、最终组件与终态

[替换前指纹](../release/verification/task-workspace-1.3.242-20261227/protected-data-before.json)与[替换后指纹](../release/verification/task-workspace-1.3.242-20261227/protected-data-after.json)完全一致。覆盖真实聊天资料 4,641 个文件、470,113,851 字节，工作区资料 3 个文件、12,020 字节，workspace-tools 的 3,163 个文件、361,582,916 字节，以及 AGENTS.md、codex-settings.json。E:/Scodex/workbench/workspace 在前后均不存在。只保存指纹和元数据，没有导出真实凭据。

[最终正式组件回读](../release/verification/task-workspace-1.3.242-20261227/final-component-readback.json)通过。EXE SHA-256 为 `f2c69082876d04f8f1045b024fa12b2eff30230c352a67384305ae585a5b3a43`，ASAR 为 `b8d93e45b2a5437b0ca36638374fc398e55be039ae02c964fb1362225b062a02`。最后再次回读桌面与开始菜单，目标、工作目录、home 参数和入口哈希均匹配[切换回执](../release/verification/task-workspace-1.3.242-20261227/replacement-switch-readback.json)。

[正常退出回执](../release/verification/task-workspace-1.3.242-20261227/shutdown-readback.json)确认三个正式运行及源码运行均结束，所属模型和渲染器服务关闭，没有挂起请求。最后只读查询未发现 Scodex／Electron 验收进程，4178、64841、56590、56156、56157 均未监听。

### 清理结果与覆盖边界

[清理回执](../release/verification/task-workspace-1.3.242-20261227/cleanup-readback.json)记录自动审批拒绝删除 frozen-input/node_modules，返回 blocked by policy，进程未启动、没有写入。只读核对仍为 26,532 个文件、727,367,050 字节，无重解析点。未重试、未换工具删除、未移动。该非关键副本原位保留，不影响正式使用，没有测量空间回收。恢复处理须先获得执行环境放行并重新核对精确路径、归属、占用和保留用途，处理后回查目标状态。完整候选、冻结源码及锁文件、回滚、隔离资料和测试成果作为证据保留。

模型执行采用受控本机服务，文件工具和界面由正式程序真实执行。真实公网模型、账号登录、真实用户资料发送以及全产品历史功能逐项复验未覆盖。正式版必做与必验项已完成，U1 至 U5 结项，非关键清理附项按上述条件保留。

<a id="appearance-formal-1-3-240"></a>
## 外观完整包与正式入口验收（2026-12-27，1.3.240）

Windows 11 x64，使用独立资料和独立测试工作区。验收对象为[候选](../release/verification/appearance-formal-1.3.240-20261227/candidate/win-unpacked/Scodex.exe)与[正式程序](../release/formal-1.3.240-appearance/win-unpacked/Scodex.exe)。EXE SHA-256 为 `e4d8132c2fa775d6e49ab92e4cca79120654ce41e3d1ebafee1d4744a3e66111`，ASAR SHA-256 为 `1bd1549ffd1815bb185dd7f363394a7ed19889ad5eb29f0cded2c339f19a803c`，原生捕获程序 SHA-256 为 `5fbe318aa76472dca92964632dc528b2d63f076fcc26c735d0a81f2a0a20a8fd`。

| 验收范围 | 实际结果与证据 |
| --- | --- |
| 定向测试 | 34 项通过，0 项失败。覆盖包体完整性、捕获程序缺失和空文件拒绝、外观迁移及备份上限。[测试日志](../release/verification/appearance-formal-1.3.240-20261227/focused-tests.log) |
| 构建与差异 | Vite、Windows SDK 捕获程序及 Electron x64 构建均成功。1,542 项发行文件按路径及哈希核对。ASAR 的 12,627 个文件只有 `package.json` 变化。3 项 ASAR 解包文件、29 项本地 AI 资源和 1,541 项离线清单均核对通过。正式目录匹配候选，无缺失、额外或哈希差异。[完整清单](../release/verification/appearance-formal-1.3.240-20261227/candidate-inventory.json) · [正式回读](../release/verification/appearance-formal-1.3.240-20261227/formal-component-readback.json) |
| 候选外观 | 21 项通过。覆盖中文字体与代码等宽字体、浅深主题和预设、导入导出、字号迁移、窄窗设置、编辑器和终端以及重启恢复。[字体](../release/verification/appearance-formal-1.3.240-20261227/candidate-ui-typography/actual-ui.json) · [主题](../release/verification/appearance-formal-1.3.240-20261227/candidate-ui-theme-complete/actual-ui.json) · [编辑器和终端](../release/verification/appearance-formal-1.3.240-20261227/candidate-ui-editor-terminal/actual-ui.json) · [自定义字号](../release/verification/appearance-formal-1.3.240-20261227/candidate-ui-pixel-sizes/actual-ui.json) |
| 候选应用快照 | 在隔离 Scodex 窗口执行实际应用快照。原生预览 1,482 × 941，选区裁剪为 666 × 377，进入草稿后可移除。未发送消息。[捕获回执](../release/verification/appearance-formal-1.3.240-20261227/candidate-capture/actual-ui.json) |
| 正式桌面入口 | 直接从桌面启动器启动和重启，5 项通过。核对版本与个人规则，验证截图裁剪加入草稿，旧外观迁移为界面 16 像素和代码 14 像素，改为深色及 18／19 像素后重开保持，900 × 650 窗口无横向溢出。存储页仍显示 500 MB 上限，两次均正常退出。[界面回执](../release/verification/appearance-formal-1.3.240-20261227/formal-desktop/actual-ui.json) · [截图](../release/verification/appearance-formal-1.3.240-20261227/formal-desktop/appearance.png) |
| 正式开始菜单 | 回读实际快捷方式。保留目标和 home 参数的快捷方式副本仅新增测试隔离参数，实启正式 1.3.240.0，核对个人规则和存储页 500 MB 提示后正常退出。[回执](../release/verification/appearance-formal-1.3.240-20261227/formal-menu/actual-ui.json) |
| 用户资料与回退 | 切换前后真实资料 4,568 个文件、工作区记录 3 个文件及工作区工具 3,163 个文件的指纹相同，规则和共享配置文件也保持一致。1.3.239.0 完整程序和入口副本可回退，已完成隔离实启。未执行正式回退。[前](../release/verification/appearance-formal-1.3.240-20261227/protected-data-before.json) · [后](../release/verification/appearance-formal-1.3.240-20261227/protected-data-after.json) · [回退入口](../release/verification/appearance-formal-1.3.240-20261227/rollback-entry/actual-ui.json) |

**保留边界。** 外观运行行为与本机正式替换已核验。未重新运行公网模型、在线更新和完整 500 MB 导入导出流程。Vite 仍报告既有大于 500 KB 的 JS 分块。所有最终成功测试的临时资料均移除，早期其他轮次的失败夹具未清理。无公开发布。

[项目交接](HANDOFF.md#appearance-formal-1-3-240)

<a id="retry-recovery-1-3-241"></a>
## 重试、超时、熔断与原任务续接验收（2026-12-27，隔离候选 1.3.241）

**入口与环境。** [Windows x64 1.3.241.0 解包候选](../release/verification/retry-recovery-1.3.241-20261227/candidate/win-unpacked/Scodex.exe)，Windows 11 专业版 x64 构建 26300。使用独立配置、聊天资料、工作区和回环模型夹具。实际启动候选并操作界面，工具写入仅在隔离工作区执行。[项目交接](HANDOFF.md#retry-recovery-1-3-241)

| 验收范围 | 实际结果与证据 |
| --- | --- |
| 源码与本机 CLI | 203 项定向测试、10 项本机 Codex CLI 集成测试分别通过，均 0 失败。模型连接修复模块最后一次定向复验 8 项通过，与前述定向套件部分重叠。[定向](../release/verification/retry-recovery-1.3.241-20261227/focused-final.log) · [CLI](../release/verification/retry-recovery-1.3.241-20261227/native-cli-final.log) · [连接修复](../release/verification/retry-recovery-1.3.241-20261227/repair-button-tests.log) |
| RT-1 服务错误与续接 | 结构化流内过载在第 3 次请求成功。连续明确拒绝时首次加 9 次重试，共 10 次。缺少明确拒绝依据的 HTTP 503 只发出一次。文件写入后响应结果未知，关闭重开并点击「继续原任务」。回复 ID 保持，实际写入一次，续接回读一次，文件不变。[恢复回执](../release/verification/retry-recovery-1.3.241-20261227/ui-core-final.json) |
| RT-1 代理与修复入口 | 代理返回未标明来源的 HTTP 502 时保持结果未知，只给出续接入口。对已确认未送出的代理连接失败，修复入口定位到原账号。两种场景均未绕过代理，候选正常退出。[代理回执](../release/verification/retry-recovery-1.3.241-20261227/ui-proxy-recovery/report.json) |
| RT-2 推荐值与持久化 | 九项推荐值逐项核对。保存自定义值，退出重开后逐项回读，验证流式静默可保存为 0，再恢复并回读推荐值。[配置回执](../release/verification/retry-recovery-1.3.241-20261227/ui-configuration.json) |
| RT-2 取消与超时 | 在重连等待期间点停止，无后续请求。流式首字节时限生效。流式静默和非流式总时限用可配置的 60 秒边界进行实际运行验收。120 和 600 秒的推荐值由配置回读验证。[停止和首字节](../release/verification/retry-recovery-1.3.241-20261227/ui-stop-and-first-byte.json) · [流式静默](../release/verification/retry-recovery-1.3.241-20261227/ui-stream-idle.json) · [非流式总时限](../release/verification/retry-recovery-1.3.241-20261227/ui-nonstream-deadline.json) |
| RT-2 备用线路熔断 | 通过已授权线路顺序、冷却期、半开探测成功或失败、恢复正常及未授权时停用检查。实际探测采用测试阈值，推荐阈值由模块测试和配置回读支持。[熔断回执](../release/verification/retry-recovery-1.3.241-20261227/ui-circuit-breaker.json) |
| RT-3 构建与版本 | Vite 和 Windows 打包成功。候选共 1,543 个文件，3 个原生解包文件，沿用的 1,466 项资源哈希一致。最终候选 EXE、ASAR 与核心实启回执核对一致，正式 1.3.240.0 两项哈希未变。[前端构建](../release/verification/retry-recovery-1.3.241-20261227/vite-build.log) · [Windows 构建](../release/verification/retry-recovery-1.3.241-20261227/windows-build.log) · [组件清单](../release/verification/retry-recovery-1.3.241-20261227/candidate-inventory.json) · [交付回读](../release/verification/retry-recovery-1.3.241-20261227/delivery-readback.json) |

**定向补验与覆盖边界。** 早期续接测试夹具缺少写后回读，修正夹具后在同一候选上通过。较宽的模型中心测试在 31 项通过后停于旧代理断言，按「普通 502」「确认未送出」两种条件单独补验通过。宽范围套件剩余场景未重跑。本轮没有调用真实供应商，也没有在正式版上执行新行为验收。构建清单保存当时的脚本指纹，代理补验后脚本的指纹单独记在交付回读中。[早期续接](../release/verification/retry-recovery-1.3.241-20261227/ui-overload-continuation.json) · [宽范围记录](../release/verification/retry-recovery-1.3.241-20261227/model-center-ui-final/report.json)

**清理回读。** 候选包含的 Electron 模板文件已移除，之后通过同一 EXE、ASAR 的核心实启复验。相关候选与测试进程已退出。执行环境以 blocked by policy 拦截清理命令，未启动删除进程。早期测试资料保留于 C:/Users/Administrator/AppData/Local/Temp/scodex-matrix-ui-pBCRal，依赖副本保留于 E:/Scodex/release/verification/retry-recovery-1.3.241-20261227/frozen-input/node_modules，两处均已回读确认存在。未换入口重试，两处均不影响候选运行。

<a id="conversation-backup-limit-2026-12-26"></a>
## 本机聊天备份上限调整验收（2026-12-26，源码）

| 验收项 | 实际结果 |
| --- | --- |
| 上限一致性 | `electron/conversation-backup.cjs` 导出 500 × 1024 × 1024 字节常量，主进程导入与导出均使用它。存储页及两种超限提示均为 500 MB。 |
| 定向 Node 测试 | `node --test tests/conversation-backup.test.mjs tests/conversations.test.mjs tests/recent-tasks.test.mjs`，39 项通过，0 失败。含上限常量和导入状态 JSON 序列化后重新规范化的断言。 |
| 语法与构建 | `node --check electron/conversation-backup.cjs` 与 `node --check electron/main.cjs` 通过。`npx vite build` 退出码 0，构建 1,982 个模块。JS 分块约 2.98 MB，超过 500 KB 的既有分块提示仍出现。 |
| 源码桌面验收 | 两次使用独立 `--user-data-dir` 启动 `npm run dev`。两次都触发 `electron/workbench-startup.cjs` 的 20 秒超时，实际界面停在“工作台启动与恢复”，没有到达存储页。没有执行导入或导出。真实桌面界面和完整磁盘重开验收尚未完成。 |
| 隔离资料清理 | 第一次隔离资料 `C:\Users\Administrator\AppData\Local\Temp\scodex-chat-backup-500mb-b5f849b2d4784874b80f00d6b025181b`，第二次 `C:\Users\Administrator\AppData\Local\Temp\scodex-chat-backup-500mb-retry-6ad1394e4b8d40a4853dd940164315ce`。关闭测试进程后，执行环境策略拒绝了对这两个精确目录的清理请求。目录原位保留，没有换工具重试。 |

**验收结论。** 源码常量、错误提示、界面文案、定向测试和渲染器构建已核对。由于实际桌面未完成启动，不能宣称存储页实际显示、IPC 500 MB 边界或真实导入恢复流程通过。后续应先诊断启动超时，再从全新隔离资料执行实际存储页和重启验收。

[项目交接](HANDOFF.md#conversation-backup-limit-2026-12-26)

<a id="chat-backup-formal-replacement-2026-12-27"></a>
## 本机聊天备份上限正式替换验收（2026-12-27，版本 1.3.239）

| 验收项 | 实际结果 |
| --- | --- |
| 源码测试 | `npm test` 共 1,783 项，1,778 项通过、0 失败、5 项跳过。完整输出见[全量测试日志](../release/verification/chat-backup-500mb-1.3.239/full-node-test.log)。 |
| 构建 | 桌面捕获组件和 Vite 构建已完成。Windows x64 `--win dir` 构建通过发行资源门禁，EXE `ProductVersion` 为 `1.3.239.0`。构建记录见[构建日志](../release/verification/chat-backup-500mb-1.3.239/windows-candidate-build-configured.log)。 |
| 正式包体 | 原始构建的 31 项旧正式资源缺失和 92 项额外 Python 缓存已通过组装处理。正式目录来自已验收的 1.3.238 完整组件基线。正式目录 1,542 个文件与组装候选逐项哈希匹配，缺失 0、额外 0、差异 0。详见[组装记录](../release/verification/chat-backup-500mb-1.3.239/formal-directory-assembly.json)和[最终回读](../release/verification/chat-backup-500mb-1.3.239/formal-entry-readback.json)。 |
| 候选实际界面 | 使用隔离资料启动组装候选，存储页显示 500 MB。通过 UI 导出备份，界面报告 2 个对话、4 条消息，导出文件 1,513 字节，见[UI 导出备份回执](../release/verification/chat-backup-500mb-1.3.239/candidate-test/artifacts/candidate-export-ui.json)。合成对话导入后，候选重启回读仍显示在归档列表并保留 2 条消息。 |
| 超限边界 | 从候选实际界面选择 524,288,001 字节的文件，界面显示“聊天备份超过 500 MB，暂不支持导入。”拒绝后已导入的合成归档仍可见。输入文件为[超限测试样本](../release/verification/chat-backup-500mb-1.3.239/candidate-test/artifacts/oversize-500mb-plus-one.json)。 |
| 正式启动入口 | 实际启动桌面快捷入口后，进程映像来自 `release/formal-1.3.239-chat-backup/win-unpacked/Scodex.exe`。设置页显示 `v1.3.239`，存储空间页面显示单个备份上限为 500 MB。此项使用独立隔离资料，启动后通过应用内菜单正常退出。 |
| 开始菜单入口 | 快捷方式目标和工作目录均为 `release/formal-1.3.239-chat-backup/win-unpacked`，启动参数为空。文件哈希为 `B40D2024C20181F3DE536409E629A73F44B2C39C0BF40E143E861944EBB2924A`。 |
| 桌面入口 | `Scodex快捷启动.exe` 文件版本为 `1.0.3.0`，哈希为 `6DC69ECBA5B6925A96DF7A5A9184A51E8E5035F82D6B452CE354FF8F6C992FBC`。实启保留传入的隔离资料参数。 |
| 真实用户资料 | 旧版正常退出后重新采集基线，`scodex-workbench` 为 4,449 个文件、458,606,402 字节，树哈希 `50A8C766BAF1943976F30A429BE0648D88F62393D1C8C129F89BF02C31688C84`。工作区目录为 3 个文件、12,020 字节，树哈希 `B3A067DF6304FC7813E2A82B3CE83357163C882FD3C116DE941F275DFB0754CC`。正式入口隔离验收后两个指纹均完全相同。前后记录见[替换资料指纹](../release/verification/chat-backup-500mb-1.3.239/replacement-userdata-before.json)和[验收后资料指纹](../release/verification/chat-backup-500mb-1.3.239/replacement-userdata-after.json)。 |
| 回退与收尾 | 1.3.238 正式目录逐项核对 1,542 项清单，缺失和哈希差异均为 0。开始菜单与桌面原件的回退副本哈希匹配。原始 1.3.239 构建输出和隔离验收资料均保留，未执行清理。 |

**正式替换结论。** 本机正式路径与开始菜单、桌面入口已切换至 `1.3.239.0`。通过流程限定于 Windows 桌面版。候选完整备份流程使用隔离资料，正式目录实启只使用隔离资料核对版本和上限页面。公开发布和安装器替换未执行。

**执行说明。** 旧版退出后发现原预检快照与当前资料统计不同，所以本轮重新采集了退出后的基线，再以该基线比较正式入口验收后的真实资料。两次启动参数准备命令因 PowerShell 自动变量名冲突在创建进程前终止，修正变量名后以同一获授权范围完成隔离正式入口验收。
<a id="agents-delivery-concurrency-2026-12-26"></a>
## AGENTS.md 全文同步与个人规则作用域验收（2026-12-26—27）

| 验收项 | 实际结果 |
| --- | --- |
| 四份规则文件 | 个人、Downloads、Scodex 根目录和本轮输出副本共四份。按 LF 归一后的 SHA-256 均为 6D4D2CC640B73EADD2358BC78AA3A623CE3E8AF1FD09D1F3B7620756CD221A9D。 |
| Scodex 个人规则副本 | `E:\Scodex\AGENTS.md` 已按 Codex 个人规则原始字节保存，UTF-8 无 BOM、LF 287 处、CRLF 0 处，46,222 字节，SHA-256 `6D4D2CC640B73EADD2358BC78AA3A623CE3E8AF1FD09D1F3B7620756CD221A9D`，与 `C:\Users\Administrator\.codex\AGENTS.md` 逐字节相同。写前备份位于 [Scodex-AGENTS-personal-LF-20261226-005259](C:/Users/Administrator/.codex/AGENTS-配套/Scodex-AGENTS-personal-LF-20261226-005259/manifest.json)，备份哈希与旧文件一致。 |
| Codex 新会话输入 | 桌面版 codex-cli 0.180.0-alpha.5.1 的 debug prompt-input 退出码为 0。输出包含本轮分组确认条款和探针文字。 |
| Scodex 加载边界 | Scodex 根目录与工作区相同时，根规则按 `personal` 加载；未选为个人规则的普通项目根文件仍按 `project` 加载。显式选中的规则若与项目根或子目录文件同路径，只保留个人作用域，不再二次按目录规则处理；文件仍受工具保护。第一次实际桌面复验发现目录扫描误碰只读个人文件，修正后复验通过。 |
| 定向测试 | `node --test tests/instruction-context.test.mjs tests/instruction-status.test.mjs` 为 21/21；`npm run test:rules` 为 105/105。新增同路径个人规则与受保护文件回归。 |
| 源码桌面验收 | `npm run test:desktop:agents-skills -- release/verification/agents-personal-rule-scope-20261226-final3`，8 项通过，隔离资料已清理。覆盖 Codex 选定规则、Scodex home 个人规则、作用域显示、路径规则披露、受保护个人规则、Skill 验证、版本更新及重启。此为源码 Electron 主模型实际入口，未验候选包或正式安装；子任务文件工具透传已完成代码检查，未在本轮单独触发。 |
| 全量 Node 回归 | `npm test` 共 1,785 项，1,780 通过、0 失败、5 跳过，耗时约 150 秒。 |
| Git 换行属性 | `.gitattributes` 为根 `AGENTS.md` 设置 `text eol=lf`，`git check-attr` 回读为 LF。Vite 构建保留既有大 JS 分块提示。 |

两次规则写入前备份见[首次回退清单](C:/Users/Administrator/.codex/AGENTS-配套/规则回退-交付并发-20261226-01/AGENTS-rollback-manifest.json)和[后续回退清单](C:/Users/Administrator/.codex/AGENTS-配套/规则回退-交付并发-20261226-02/AGENTS-rollback-manifest.json) · [交接回退清单](C:/Users/Administrator/.codex/AGENTS-配套/规则回退-交付并发-20261226-03-handoffs/handoff-rollback-manifest.json)。[项目交接](HANDOFF.md#agents-delivery-concurrency-2026-12-26)


<a id="agents-confirmation-2026-12-27"></a>
### 只读方案的实施确认（2026-12-27）

正式版 1.3.240.0 使用开始菜单回读的 EXE 和 home 参数，以隔离资料启动。运行时确认实际 home 为 `E:\Scodex`。同目录同时作为工作区时，规则诊断仅一次识别 `E:\Scodex\AGENTS.md`，作用域为 `codex-personal`，SHA-256 为 `876E8C0CB4D34A25ED488AE05B609F2AF33C93A28AF7CB7F0C03863DA79B15A4`。测试进程退出码为 0，10 项受保护文件指纹在测试前后相同。未发送消息或调用模型，隔离目录已移除。

[正式程序加载回执](C:/Users/Administrator/.codex/AGENTS-配套/规则回退-实施确认-20261227-131223-228cc085/scodex-loading.json) · [项目交接](HANDOFF.md#agents-confirmation-2026-12-27) · [Codex 测试交接](C:/Users/Administrator/.codex/AGENTS-配套/TEST_HANDOFF.md#agents-confirmation-2026-12-27)

<a id="scodex-home-active-2026-12-27"></a>
### 本机 Scodex home 与个人规则验收（2026-12-27）

| 验收对象 | 实际结果 |
| --- | --- |
| Windows 正式版 1.3.239.0 | 桌面启动候选、已配置桌面入口、已配置开始菜单链接的隔离副本均进入可操作界面并正常退出。开始菜单验收副本仅追加隔离资料路径和调试参数。两条日常入口的实际配置另外逐项回读。 |
| home 与规则诊断 | 应用回读 `E:\Scodex\config.toml` 和 `E:\Scodex\codex-settings.json` 的配置路径。三次启动均启用 `E:\Scodex\AGENTS.md`。规则诊断只显示一次，作用域为 `codex-personal`。当 `E:\Scodex` 同时是当前项目，根规则仍只加载一次。独立项目的规则另以 `project` 加载。 |
| 内容、工具与资料 | 个人规则 287 个 LF、0 个 CRLF、UTF-8 无 BOM，与 Codex 文件逐字节一致。工作区工具复制前后 3,163 项逐文件指纹一致，正式应用报告新 home 下工具可用，Git 版本仍为 `2.56.1.windows.2`。现用设置只改个人规则路径，聊天、模型连接、设备标记等 5 项保护文件指纹一致。 |
| 同目录访问限制 | 文件列表找到仓库自带文件，文本读取与实际 SHA-256 相符。Office 预览返回受保护目录错误。验收未调用真实模型服务，未更换正式程序。 |
| 清理 | 执行环境在进程启动前拒绝清理命令。三个隔离夹具和三份重复的替换备份留在回退目录，无隔离 Scodex 进程运行。未重试删除，残留不影响日常入口。 |

**沿用方案复核。** 回读确认开始菜单目标为 `1.3.239.0`，参数为 `--scodex-home=E:\Scodex`。桌面启动器、开始菜单链接、正式 EXE、`app.asar`、本机 `settings.json` 和个人规则的 SHA-256 与正式版隔离验收记录一致。本机设置仍启用该个人规则。复用上表两条入口的隔离启动和单次加载结果。本次未重新启动程序，未写入快捷方式、应用资料或个人规则。

[配置回读](C:/Users/Administrator/.codex/AGENTS-配套/Scodex-home-20261227-123654-040104bf/live-configuration.json) · [工具清单核对](C:/Users/Administrator/.codex/AGENTS-配套/Scodex-home-20261227-123654-040104bf/tools-copy-readback.json) · [最终回读和清理状态](C:/Users/Administrator/.codex/AGENTS-配套/Scodex-home-20261227-123654-040104bf/final-readback.json) · [项目交接](HANDOFF.md#scodex-home-active-2026-12-27)

<a id="appearance-typography-1-3-238-20261226"></a>
## 外观、字体与主题配色验收（2026-12-26，隔离候选 1.3.238）

**验收对象。** Windows x64 解包候选 [candidate-r2](../release/appearance-typography-qa-20261226/candidate-r2/win-unpacked/Scodex工作台.exe)，应用版本 `1.3.238`，Windows 产品版本 `1.3.238.0`。EXE SHA-256 为 `6c04d00394ffaf008d05f4cbc32fc05dd5aeaef8fa6f8ff5269c949d02c5912f`，ASAR SHA-256 为 `c961122b1e96a474501f952ee25d4f10a9f0ea01ffea770d14663e5e4740babb`。各报告绑定的哈希一致。

| 验收范围 | 实际结果与证据 |
| --- | --- |
| 字体和正文 | 8 项通过。实际 Windows 字体回退到 Microsoft YaHei UI，代码字体为 Consolas。覆盖聊天、表格、输入、代码、编辑器、终端、差异视图、主题导入导出、旧设置迁移和重启恢复。[字体回执](../release/appearance-typography-qa-20261226/verification-typography-final/actual-ui.json) |
| 主题与预设 | 6 项通过。浅色 16 个预设变体、深色 28 个预设变体，检查预设切换、重启、模式回退、自定义配色、两个项目间隔离和导入导出。[主题回执](../release/appearance-typography-qa-20261226/verification-appearance-presets-r7/actual-ui.json) |
| 编辑器、终端与动效 | 3 项通过。编辑器和真实项目终端字体修改后重启恢复，减少动态效果和强制开启动效路径均通过。[表面回执](../release/appearance-typography-qa-20261226/verification-surfaces-r2/actual-ui.json) |
| 自定义像素字号 | 4 项通过。界面和代码字号保存，非法与小数输入回退，取消编辑不改值，切换项目和完全重启后保持，900×650 窗口中设置控件无横向溢出。[字号回执](../release/appearance-typography-qa-20261226/verification-pixel-sizes-final-r2/actual-ui.json) |
| 定向 Node 测试 | `node --test tests/appearance-typography.test.mjs tests/settings.test.mjs tests/shell.test.mjs`，24 项通过、0 失败。 |
| 当前工作树全量 Node 测试 | `npm test` 共 1,777 项，1,772 项通过、0 失败、5 项跳过，耗时约 149 秒。该结果覆盖当前工作树的全部 Node 测试。 |

**失败复核。** 第一次像素字号补验仍用旧脚本默认值 `14`，候选实际已按方案使用 `16`，因此回执未通过。只修正 `tests/appearance-parity-ui.cjs` 中该默认断言，候选程序未变。随后在同一候选上新开隔离目录复测，4 项全部通过且 `fixtureRemoved=true`。

**限制与保留。** 隔离候选的构建输入缺少 `scodex-desktop-capture.exe`，候选包没有 `resources/desktop/scodex-desktop-capture.exe`。`package.json` 没有 description 和 author 字段。Vite 还报告有一个 JS chunk 超过 500 KB。上述项目不影响本次已覆盖的外观页面验收，桌面捕获流程未验收，候选不能据此当作完整发行包。本轮未运行正式替换。

**清理状态。** 四个最终通过回执均记录夹具已移除。早期失败轮夹具仍原位保留于 `release/appearance-typography-qa-20261226/verification-typography-r2/fixture-aaa75be7-ccc5-4fd1-88b3-1b4c59606076` 与 `release/appearance-typography-qa-20261226/verification-typography-r3/fixture-0c06fed5-1e73-4926-9ec2-d3fbdebadbcc`。本轮没有删除这些既有残留。

[项目交接](HANDOFF.md#appearance-typography-1-3-238-20261226) · [字体界面截图](../release/appearance-typography-qa-20261226/verification-typography-final/appearance-typography.png)。

<a id="task-process-overview-20261226"></a>
## 实施过程窗口验收（2026-12-26，隔离候选 1.3.238）

**对象与环境。** Windows x64 解包候选 1.3.238.0 位于 [candidate-r3](../release/task-process-qa-20261226/candidate-r3/win-unpacked/Scodex.exe)。EXE SHA-256 为 E28DFB4431B5875FDDCB8809C7C6022000D0EB3427FCB1F997A35EA8BEFFA73F，ASAR SHA-256 为 CF1726DB8AC807848C7F6C94069FF4BEF64989A356FFC0F3406F44918E2E7EE3。桌面回执中的四个候选进程均确认退出，r5 合成夹具已清理。

| 验收范围 | 实际结果 |
| --- | --- |
| 概览与定位 | 正文保持可见，实施过程默认收起。摘要能定位相应操作，展开和收起后阅读位置、焦点保持。计划入口回到原计划。 |
| 长历史与异常 | 主窗口与独立窗口分别读取 122 条合成历史。筛选结果为 7 条关联步骤和 58 条未关联记录。原失败、后续恢复、待核实、未执行和新版报告替代关系均可定位。两窗口列表独立滚动，输入框可见，无横向溢出。见[隔离截图](../release/verification/task-process-20261226/candidate-process-ui-r5.png)。 |
| 实际任务回归 | 受控本机回环响应下，应用实际执行 Windows 命令、文件写入与回读，各一次。运行中补充和两次继续保持顺序，关闭重开后记录原位。HTTP 403 明确拒收，断线保留结果未知并且不自行重发。 |
| 源码、构建与包体 | r3 纳入的 14 个源文件均与当前工作树及冻结输入相符，main.cjs 选定合并区块一致。Vite 和 Windows x64 构建完成。3 个 ASAR 解包文件和 29 个随附资源通过核对。正式构建包含 12,624 个文件，候选包含 12,626 个文件，新增 4、移除 2、内容变化 9，差异仅在 dist 与 electron。[包体回读](../release/verification/task-process-20261226/candidate-package-readback-r3.json)。 |
| Node 回归 | task-process 与 task-finalization 定向测试 12/12 通过，见[定向日志](../release/verification/task-process-20261226/task-lifecycle-focused-r5.log)。四个核心测试文件 94/94 通过。全量 npm 测试 1,772 通过、0 失败、5 跳过。[全量日志](../release/verification/task-process-20261226/full-test-final.log)。 |

**失败复核与修正。** r4 桌面回执在独立窗口的长历史检查中仍预期 120 条，实际为 122 条。检查确认夹具包含 114 条读取、7 条命令和 1 条计划记录。只更新测试预期和报告摘要，没有改动程序逻辑。r5 桌面回执 10/10 通过，绑定的 EXE 与 ASAR 哈希同上。

**边界与清理。** 长历史异常为合成记录，外部模型服务未接入，正式入口的新功能未验收。正式构建目录 EXE 与 ASAR 指纹与 r2 包体回读一致，正式程序未替换。r5 夹具已移除。r4 失败夹具路径为 C:\Users\Administrator\AppData\Local\Temp\scodex-timeline-AIuS85，运行环境拒绝删除，已只读确认目录仍存在且没有候选进程使用。它只含合成验收资料。需人工处理时仅删除该精确目录，再确认目录不存在，无需重跑验收。[r4 失败回执](../release/verification/task-process-20261226/candidate-process-ui-r4.json) · [r5 最终回执](../release/verification/task-process-20261226/candidate-process-ui-r5.json) · [项目交接](HANDOFF.md#task-process-overview-20261226)。

<a id="chat-transcript-1-3-238"></a>
## 对话时间线、运行中补充与正式入口验收（2026-12-26，1.3.238）

**验收对象。** Windows x64 正式程序 1.3.238.0，界面应用版本 1.3.238。正式 `Scodex.exe` SHA-256 为 `70B3523521F43E32CC2C1B972987CF53B1015412F8BEDE18FB6A99157A805449`，`app.asar` SHA-256 为 `F5BF2818009B8DE88404FC036A4170CB1213CCE2D51987849AB825C6B9A202AE`。运行进程路径、资料隔离参数和实际 ASAR 哈希已回查，桌面与开始菜单加载同一程序。

| 验收对象 | 实际结果与证据 |
| --- | --- |
| 构建与差异 | Windows 构建退出 0。正式目录 1,542 文件与最终候选逐文件相符。检查 12,624 个 ASAR 成员、3 个解包文件及 29 个知识模型、媒体和许可文件。外层差异还包括用同一份源码构建的桌面捕获程序及更新的离线清单。[构建](../release/verification/chat-timeline-1.3.238/windows-build-final.log) · [发布差异](../release/verification/chat-timeline-1.3.238/final-package-difference.json) |
| 定向回归 | 276 通过，0 失败，0 跳过。覆盖时间线、两种执行路径的补充和计划、重试、续接与持久化。[回归日志](../release/verification/chat-timeline-1.3.238/focused-final.log) |
| 最终候选与正式桌面 | 各 8 项通过。正文常显，操作默认折叠，键盘展开后可返回焦点。长历史阅读位置稳定，连续补充与「继续」在两窗口顺序一致，重启保持原位。接收回执与版本化计划回执分开，已完成步骤保留，命令和文件各执行一次并回读。HTTP 403 明确拒收，断线保留未知状态。重开后手动继续原回复，未知补充没有再次投递。[候选回执](../release/verification/chat-timeline-1.3.238/candidate-final-ui.json) · [隔离界面截图](../release/verification/chat-timeline-1.3.238/candidate-final-ui.png) · [正式桌面回执](../release/verification/chat-timeline-1.3.238/formal-desktop-ui.json) |
| 开始菜单与回退 | 从实际开始菜单打开 1.3.238，确认隔离工作区、没有发送消息、正常退出。用回退链接隔离实启旧版 1.3.237，核对原 ASAR，正常退出。正式替换后未执行回退。[正式菜单](../release/verification/chat-timeline-1.3.238/formal-menu-ui.json) · [旧版回退入口](../release/verification/chat-timeline-1.3.238/rollback-menu-ui.json) |
| 资料保护 | 日常资料目录 4,449 个文件，工作区目录 3 个文件。替换前后均核对相同文件数量、大小与全量指纹。[替换前](../release/verification/chat-timeline-1.3.238/protected-profile-before.json) · [替换后](../release/verification/chat-timeline-1.3.238/protected-profile-after.json) |

**证据边界。** 本机回环服务代替模型响应，应用界面、请求传递、计划、Windows 命令与文件读写、退出与重启均实际运行。公网模型是否接收、真实账号和服务方行为未实测。基线旧脚本曾停在首段流式内容，首个新夹具曾因界面查询返回 DOM 对象而终止。两份旧回执保留，以上交付以最终候选和正式入口回执为准。[同名项目交接](HANDOFF.md#chat-transcript-1-3-238)

**清理结果。** 候选、正式桌面、正式开始菜单及旧版回退的成功夹具均核实已移除。用于保留早期失败现场的 `%TEMP%\scodex-chat-interaction-IaomNj` 与 `%TEMP%\scodex-timeline-Gga0cj` 保留原位，均不影响已验收的正式入口。没有删除其他任务资料。


<a id="agents-skills-1-3-237"></a>
## AGENTS 与 Skill 功能验收（1.3.237 源码）

**实际入口。** Windows x64、Node 24.11.0、Electron 45.0.0。通过 [桌面验收脚本](../tests/agents-skills-ui.cjs)启动源码 Electron，并使用新建隔离的项目、用户资料和本机回环模型。技能候选文件由测试启动器返回，系统文件选择器未操作。其余界面、IPC、权限、命令、文件写入、重启和回读按实际工作台流程验证。

| 事项 | 预期与实际结果 |
| --- | --- |
| U1 路径规则 | 桌面诊断显示项目规则、命中的路径规则、子目录规则的加载顺序，显示 `AGENTS.override.md` 覆盖与排除原因。同一条模型回复发出的两次命中写入均延后，模型收到规则前两个文件均未创建。重新提交后，命中文件和排除文件均从磁盘回读。 |
| U2 匹配评测 | 隔离库的一个正例首位及前三均为 1/1，一个反例误入前三为 0/1。结果可展开核对显示名、用途等命中依据。 |
| U3 受控检查 | 缺少 `package.json` 时，实际任务的写入和命令均被阻止，活动未显示动作完成。补齐后在 `app` 运行 `node --test check.cjs`，退出成功且两项通过，生成已验证回执。同命令在其他目录退出 0 时仍记录指定证据不足。 |
| U4 更新回滚 | 预览列出变动的引用、增加和移除项。取消后原文件不变，确认后回读 2.0.0 的完整文件变化。重启后回滚到 1.0.0 并核对原文件和历史，列表仅发现一份已用 Skill。 |

[最终报告](../release/agents-skills-1.3.237/ui-rule-batch/report.json)记录 8 项通过，隔离夹具已删除。验收进程退出码为 0。报告 SHA-256 为 `288C7A262C1E134312E6642D9BB5EF3E49C51960A4E9A25515592B4DF84103D4`。重新验收可运行 `npm run test:desktop:agents-skills`，脚本自动分配新证据目录。

**定向回归。** 最终版 20 个测试文件共 259 项通过，0 失败、0 跳过。[回归日志](../release/agents-skills-1.3.237/final-focused.log)包含复跑命令和终态。同一条回复内先读后写的用例先复现未延后，修后通过，并核对排除路径可独立写入。版本用例覆盖候选或当前包变化、并发确认、历史包被改动和无版本旧包的更新与回滚。

**过程与适用范围。** 早期隔离报告保留了启动和导航断言失败、夹具未回读、受阻动作误显示及评测显示名断言错误。修正夹具和活动呈现后取得首份组合通过报告。最终审查修正同一条模型回复中后续操作提前执行的问题，并将这一场景纳入最终八项。匹配评测只验证本例排名。此源码回执的范围为隔离模型与脚本返回选件。原生选文件、更新和重启回滚已在[最终合并候选](#reliability-integrated-1-3-237)单独复验。源码资料夹具已清理，报告保留。详见[项目交接](HANDOFF.md#agents-skills-1-3-237)。

<a id="reliability-upgrade-1-3-237"></a>
## 智能任务执行与可靠性升级验收（2026-12-26，1.3.237 候选）

### 第一阶段实际程序验收

Windows x64，应用 1.3.237，独立用户资料、工作区、回环模型服务。候选目录 release/public-portable-1.3.237-phase1-resume。便携 EXE SHA-256 为 22C82152B96F379BBCE277C7107E9231666B95997A34A501B0FA7B95B8F0484A。解包 EXE 为 DE8B59C90E0367888B5B6DA39EE0A8D6E8E22C4C006DC9E16FA8615112B2A98，ASAR 为 5D82103FA24DC8006DFE4BBCEC49466B42C09F4054FE10E157671BD80C58F5D7。实际进程核对 ASAR 与候选一致。

| 场景 | 实际结果及证据 |
| --- | --- |
| 编译和模块回归 | 发行资源门禁通过，核对 3 个 ASAR 解包文件。源码全量 1720 通过、0 失败、5 跳过。[构建](../release/verification/reliability-1.3.237-20261225/phase1-resume-build.log) · [回归](../release/verification/reliability-1.3.237-20261225/phase1-resume-full-test.log) |
| 便携 EXE 与网络恢复 | 便携入口 T01 通过，首次请求后受限的 5 次重试全部生效。解包程序网络 6/6，覆盖断流、未知送达、额度耗尽、关闭恢复、取消、未覆盖文件继续待验。[便携](../release/verification/reliability-1.3.237-20261225/phase1-resume-portable-t01.json) · [网络](../release/verification/reliability-1.3.237-20261225/phase1-resume-network.json) |
| T04 持久化续接 | 实际写入和回读准备文件、执行 A、断流后消耗五次重连、重启并继续。回复 ID 不变，准备文件写入一次，A 和 B 各执行一次，主计划由 1/12 到 2/12，局部计划未覆盖原方案。旧版引用摘要末尾空格落盘归一化造成断点不匹配已修。最初修后夹具因仅执行测试而触发实施写入门禁，后续记录定位到夹具回读断言误取行号文本，修正夹具后同一候选通过。[最终 T04](../release/verification/reliability-1.3.237-20261225/phase1-resume-t04-final.json) |
| 手动切模 | 实际界面在 5000 ms 退避中切模，接管后首请求在退避开始后 69 ms 到达替代模型。原模型重发 0 次，文件写入 1 次且新模型实际回读。独立原生 CLI 0.167.0-alpha.4.1 定向集成 7/7。[桌面](../release/verification/reliability-1.3.237-20261225/phase1-resume-switch-backoff.json) · [原生 CLI](../release/verification/reliability-1.3.237-20261225/phase1-app-server-switch-focused.log) |
| 工具与未知结果 | 错误参数和第三次同参调用未进入执行器，两次真实失败后状态为停线路，改用可读取文件成功。T16 实际 Windows 共享锁阻止断点提交，重开回读后阻止已写操作重发，文件追加次数为 1。[工具](../release/verification/reliability-1.3.237-20261225/phase1-resume-tool-contract.json) · [T16](../release/verification/reliability-1.3.237-20261225/phase1-resume-t16.json) |
| 历史验收回放 | 79 条命令，成功 41、失败 37、延后 1。识别通过回执 8 份共 65 个检查项、未通过回执 30 份。历史命令技术成功比例与任务验收成功率分别计算。[回放](../release/verification/reliability-1.3.237-20261225/phase1-command-evidence-replay.json) |
| 可复用证据 | 前一 1.3.237 候选 ASAR 58FC064E7DC9BD411EA6A74E95B778FC7F89B76EE853AA421437512A3A13AD72。仅复用引用摘要修复未改变的场景：模型中心 36/36、T11 线路熔断半开、T13 workspace-write 下源文件与产物回读及撤销、T14 参数适配和 T15 中文布局。[模型中心](../release/verification/reliability-1.3.237-20261225/phase1-final-model-center/report.json) · [T11](../release/verification/reliability-1.3.237-20261225/phase1-final-t11.json) · [T13](../release/verification/reliability-1.3.237-20261225/phase1-final-t13-restricted.json) · [矩阵](../release/verification/reliability-1.3.237-20261225/phase1-final-matrix-network.json) |

真实供应商状态查询、计费和供应商专属参数（含 Bedrock）尚未获得实际服务证据。隔离回执中记录了夹具清理结果，失败及被策略拦截的夹具保留现状。[项目交接](HANDOFF.md#reliability-upgrade-1-3-237)

### 第二阶段最终候选验收

Windows x64，应用 1.3.237。任务编排、RAG 与录屏复验使用最终解包程序。T01 从最终便携 EXE 进入实际界面。断连和工作流的模型响应由隔离回环服务提供，界面、传输、工具、文件和持久化实际运行。RAG 使用随附的本地 BGE 模型，性能对照使用真实 CPU 推理。

| 最终候选文件 | 核对结果 |
| --- | --- |
| [便携 EXE](../release/public-portable-1.3.237-phase2-timeline/Scodex-Workbench-1.3.237-x64.exe) | 1,174,910,560 字节 · SHA-256 `E5A28EA7F5DF931B4133FCA163D80605BCBFA1FFCA56129716C9C07DA2DCDB8F` |
| [解包 Scodex.exe](../release/public-portable-1.3.237-phase2-timeline/win-unpacked/Scodex.exe) | SHA-256 `E9202A1F359045AAEA9339976CAC138003CA0E28EB0F912662D21DD718128470` |
| [app.asar](../release/public-portable-1.3.237-phase2-timeline/win-unpacked/resources/app.asar) | SHA-256 `2CA98A37C78A7AB6565C71DCFE9580E9287C49E23092ACD30B5E2B2AC352D2AC`，匹配便携运行时实际加载文件。 |
| [本地组件清单](../release/public-portable-1.3.237-phase2-timeline/win-unpacked/resources/local-ai-manifest.json) | 29 个知识模型、媒体工具和许可文件，清单 SHA-256 `4E5EB985975AA86C97676650ADCD84936D32D9A00015EFF4E3617DE946BE77A8`，两次构建一致。另核验 3 个 ASAR 解包文件。[构建](../release/verification/reliability-1.3.237-20261225/phase2-timeline-build.log) |

| 原步骤／场景 | 实际输入、结果及证据 |
| --- | --- |
| 8 任务记录与执行 | T04 持久化了原需求哈希、确认方案版本、各 12 步的主计划与执行计划、15 条工具记录、2 步验收。交付标记为部分完成。最终解包程序运行 50/50 个隔离任务，首次与最终有效工具成功均为 140/140，结构化终态 50/50。初轮试跑补齐写后回读并明确项目写入要求。[任务记录](../release/verification/reliability-1.3.237-20261225/phase2-local-verification-verified.json) · [最终工作流](../release/verification/reliability-1.3.237-20261225/phase2-workflow-final.json) |
| 9 全文与向量检索 | 固定 100 个有答案的标注问题及 20 个无答案问题。重排原始相关性分数下限由 0 调为 -4，同题复测 Recall@10 从 65/100 到 96/100，首位命中 95/100，无答案 20/20。桌面 RAG 6/6，覆盖混合检索、重启复用、扫描 PDF 页码、伪造引用拒绝、VTT 更新、撤权及跨项目隔离。随附 SQLite 执行缺向量模型时的 BM25 降级和引文核验。[题集回执](../release/verification/reliability-1.3.237-20261225/phase2-rag-retest.json) · [界面](../release/verification/reliability-1.3.237-20261225/phase2-rag-ui-final.json) · [关键词降级](../release/verification/reliability-1.3.237-20261225/phase2-keyword-fallback.json) |
| 10 原录屏、日志与原文引用 | 两段原录屏走真实附件入口，核对首尾帧、指定时点、OCR 和重启回读。人工核对的 VTT 摘录、现场日志的安全字段和基线代码在项目研究界面生成并验证 4 条引用。2026-12-25 北京时间 21:18:53、21:47:38、22:19:06 均为 `ERR_CONNECTION_CLOSED`、未收响应头、送达未知、`retry-unsafe`、0/5。最终检索命中第一段 40:46 的提示和第二段 09:34 的确认画面。随附 FFmpeg/Whisper 使用有声样本验证裁剪后仍返回原始 1,570–10,400 ms 时间坐标，原录屏所测音轨未检出有效语音。[原录屏附件](../release/verification/reliability-1.3.237-20261225/phase2-media-ui.json) · [联合证据](../release/verification/reliability-1.3.237-20261225/phase2-incident-final.json) · [本地工具](../release/verification/reliability-1.3.237-20261225/phase2-local-verification-verified.json) |
| 11 压缩、用量及成本 | 实际界面 7/7，覆盖自动及手工压缩、原要求、失败或取消、重启续发以及 1,000,000 Token 配置保存回读。回环回执核对输入 10,000、输出 1,000、缓存读取 4,000、缓存写入 2,000 和配置费率估算 ¥0.0200。固定修订 Qwen2.5-0.5B、CPU 6 线程，本地 A/B 每组 48/48。计入 8 次摘要，输入从 104,664 到 34,922，降 66.6%。首文本 P95 含摘要等待，从 5,125 到 6,017 ms，升 17.4%，未达降 20% 目标。[界面](../release/verification/reliability-1.3.237-20261225/phase2-compaction-ui-current-settings/context-compaction-ui.json) · [用量回执](../release/verification/reliability-1.3.237-20261225/phase2-media-ui.json) · [A/B](../release/verification/reliability-1.3.237-20261225/phase2-local-ab.json) |
| 12 最终单文件 | T01 启动实际运行时，回环连续 6 次返回 HTTP 429。界面显示“自动重连已用完 5/5 次”并结束，进程退出 0，核对便携 EXE 和实际运行 ASAR 的哈希。[最终便携回执](../release/verification/reliability-1.3.237-20261225/phase2-portable-final-t01.json) |
| 12 故障与回归 | 第二阶段前一候选的 T04 重启断点、工具合同、退避切模均通过，组合矩阵中的 T14 能力观察断言失败，隔离复验通过。T11 覆盖 14 个回环请求及熔断半开。低争用全量回归 1,722 通过、0 失败、5 环境跳过。最后的时间戳改动后定向测试 32/32，最终解包另外复验 50 任务、6 项 RAG 和两个现场检索场景。[可靠性矩阵](../release/verification/reliability-1.3.237-20261225/phase2-reliability.json) · [T14](../release/verification/reliability-1.3.237-20261225/phase2-t14-isolated.json) · [T11](../release/verification/reliability-1.3.237-20261225/phase2-t11-final.json) · [全量](../release/verification/reliability-1.3.237-20261225/phase2-low-contention-tests.log) · [最终定向](../release/verification/reliability-1.3.237-20261225/phase2-timeline-focused.log) |

**证据复用。** 两个阶段二 ASAR 各 12,620 个文件。最终变更为与源码一致的 `electron/knowledge-index.cjs` 和 `electron/knowledge-search.cjs`。这次复验覆盖明确时间戳的授权字幕检索及受影响界面。沿用同资源的模型、网络、媒体、费用与上下文结果。[ASAR 对照](../release/verification/reliability-1.3.237-20261225/phase2-timeline-asar-diff.json) · [项目交接](HANDOFF.md#reliability-upgrade-1-3-237)

**第二阶段证据边界。** 同题集的调参与复测用于衡量该题集，后续独立题集和原 MP4 自动入索引的结果见[合并验收](#reliability-integrated-1-3-237)。视频检索使用人工核对的 VTT 与文本证据，原 MP4 自动索引与真实视觉模型语义识别待补验。公网恢复、供应商专属参数、百万 Token 实际容量及账单对账受服务条件约束。首响指标按项目交接 `R237-11` 保留一次未达记录。模型回环样本的业务成功率适用于该夹具任务集。

**清理回查。** 已核实最终 T01 进程退出、测试资料和自解包目录移除。前次递归删除在进程创建时因 `blocked by policy` 被拒，没有生成 `phase2-fixture-cleanup.json`。下列 10 个目录仍在 `release/verification/reliability-1.3.237-20261225`，以及第一阶段 `%TEMP%/scodex-matrix-ui-DuL5HI` 仍在原位。若需人工清理，先核对具体目录已无引用并保留有效回执，再通过资源管理器按名单处理。

- `phase2-media-fixture-GAevsf`
- `phase2-rag-fixture-TBfNNh`、`phase2-rag-fixture-fGg9uC`、`phase2-rag-fixture-G0aKXk`
- `phase2-incident-fixture-uedUMy`
- `phase2-workflow-fixture-okw5kI`、`phase2-workflow-fixture-BFFzOs`、`phase2-workflow-fixture-N6swQh`
- `phase2-module-fixture-m6SWjK`、`phase2-module-fixture-sTDrBh`

<a id="reliability-integrated-1-3-237"></a>
### 第 13—16 步与最终合并候选验收

**对象与环境。** Windows x64，Electron 45.0.0，工作台 1.3.237。工作流和故障用例使用隔离资料及回环模型。文字检索质量使用和最终 ASAR 字节一致的模块及随附 BGE 模型。性能使用真实 CPU 推理。

| 文件与组件 | 核对结果 |
| --- | --- |
| [单文件便携 EXE](../release/public-portable-1.3.237-final/Scodex-Workbench-1.3.237-x64.exe) | 1,174,482,320 字节，SHA-256 `F6EC2F520144111C14730F43318AE0692C3C432A372323FAF80D394E711501F2`。构建退出码 0，Authenticode 状态为 `NotSigned`。[构建日志](../release/verification/reliability-1.3.237-20261225/phase3-final-build.log) |
| [解包 Scodex.exe](../release/public-portable-1.3.237-final/win-unpacked/Scodex.exe) | ProductVersion `1.3.237.0`，SHA-256 `1E82F9F96C2F1B7B1ABFD09FAAC9AF3F28ADC4228B3E1E45D3222712D2CEF93F`。 |
| [app.asar](../release/public-portable-1.3.237-final/win-unpacked/resources/app.asar) | SHA-256 `434B7A033590C179CE79B3E4AA32FB60CA8BF960878FDB5D20584240EF75EC8E`。实际便携进程加载同一内容。对照核对 235 个应用成员，最终相对先前合并 ASAR 仅 `electron/local-media.cjs` 变化。[组件回执](../release/verification/reliability-1.3.237-20261225/phase3-final-assets.json) |
| [随附资源清单](../release/public-portable-1.3.237-final/win-unpacked/resources/local-ai-manifest.json) | 29 个知识模型、媒体工具及许可文件，清单 SHA-256 `4E5EB985975AA86C97676650ADCD84936D32D9A00015EFF4E3617DE946BE77A8`。另通过 3 个 ASAR 解包文件校验。 |

| 事项 | 实际操作、结果及证据 |
| --- | --- |
| 13 `R237-09` 独立文字 RAG | 旧回执的检索模块哈希与最终合并版不同。固定原题集、原评分及 -5.7 重排下限，逐字节核对检索、索引、模型模块和最终 ASAR，再使用同一包内的 BGE 模型与推理程序复验。Recall@10 77/80（96.25%，门槛 90%），首条返回证据可支撑 70/80（87.5%，门槛 95%），无答案 20/20，撤权及隔离通过。按实际返回文段能否支撑答案计分。首条证据指标未达标。 [最终题集回执](../release/verification/reliability-1.3.237-20261225/phase3-rag-evidence-final-package.json) · [旧题集回执](../release/verification/reliability-1.3.237-20261225/phase3-rag-evidence-holdout.json) · [融合诊断](../release/verification/reliability-1.3.237-20261225/phase3-rag-rank-fusion-diagnostic.json) |
| 14 `R237-10` 原视频索引 | 给项目添加两段原 MP4，直接在研究界面询问指定时点。第一段 40:46 定位 2,446,000–2,447,000 ms，第二段 09:34 定位 574,000–575,000 ms。第二段引用包含确认第 1、2 项的 OCR 文本。重启后同一查询命中缓存，撤权后旧证据不可见且新请求不携带已撤权资料，另一项目来源为 0。此前字幕样本与多模态视觉模型的证据边界沿用。[两段原片回执](../release/verification/reliability-1.3.237-20261225/phase3-video-final.json) |
| 15 `R237-11` 压缩 A/B | 固定 Qwen2.5-0.5B、CPU 6 线程与 48 项任务。两组各 48/48，输入 Token（含摘要）104,664 → 34,922，降低 66.6%。首个有效文本 P95（含摘要等待）6,720 → 7,714 ms，增加 14.8%，未达降低 20% 的目标。8 次摘要总响应各 6,405–7,608 ms，另一次双请求单槽探针观察到 1,244–1,301 ms 等待。A/B 使用前一合并 ASAR，其中压缩两模块与最终 ASAR 哈希相同，CPU 推理程序及资源清单也相同。[性能报告](../release/verification/reliability-1.3.237-20261225/phase3-context-performance.json) · [最终组件](../release/verification/reliability-1.3.237-20261225/phase3-final-assets.json) |
| 16 单文件运行及断连 | 从候选单文件 EXE 启动。回环服务连续发 429，实际发送首次请求和 5 次重试，共 6 次。界面达到预期恢复额度耗尽终态，程序退出码 0。运行进程的 ASAR、便携 EXE 哈希与上述清单相符。[T01](../release/verification/reliability-1.3.237-20261225/phase3-final-portable-t01.json) |
| 16 定向功能 | 最终 ASAR 上 50/50 个工作流有结构化终态，首次及最终工具调用均为 140/140。文字 RAG 6/6，覆盖混合检索、索引复用、扫描 PDF、拒绝伪造引用、更新时间证据、撤权与隔离。断点 T04、工具合同和退避内切模均通过。[工作流](../release/verification/reliability-1.3.237-20261225/phase2-workflow-phase3-final.json) · [文字 RAG](../release/verification/reliability-1.3.237-20261225/phase2-rag-phase3-final.json) · [可靠性](../release/verification/reliability-1.3.237-20261225/phase3-final-reliability.json) |
| AGENTS 与 Skill U1—U4 | 最终解包候选的第一份回执先通过规则路径、写入延后、前置检查、指定命令验证回执、错误目录证据和匹配评测共六项，随后导航断言超时。第二份定向回执用 Windows 原生对话框两次选择隔离的 `SKILL.md`，核对取消预览不写入、确认后完整回读 2.0.0、重启回滚并回读 1.0.0。两份最终 ASAR 回执合计 8 项通过。原源码八项报告单独保留。[前六项](../release/verification/reliability-1.3.237-20261225/phase3-final-agents-skills-ui/report.json) · [原生选择与回滚](../release/verification/reliability-1.3.237-20261225/phase3-final-skill-update-window/report.json) · [源码报告](../release/agents-skills-1.3.237/ui-rule-batch/report.json) |
| 回归 | 合并源码全量 1,744 通过、0 失败、5 环境跳过。最后 OCR 修订后执行 23 项定向回归，均通过。[合并全量](../release/verification/reliability-1.3.237-20261225/phase3-integrated-tests-final.log) · [媒体定向](../release/verification/reliability-1.3.237-20261225/phase3-final-media-tests.log) |

#### 五项环境跳过

| 数量与分支 | 跳过原因及补验条件 |
| --- | --- |
| 1 项 ProcessContainer 缺失时拒绝项目写入 | 本机提供 ProcessContainer。用确实缺少该组件的环境核对在执行前拒绝，项目文件无写入、无回退执行。已有定向回执覆盖本机沙箱正常、只读及缺原生运行时等场景。[权限回执](../release/verification/reliability-1.3.237-20261225/phase3-native-permissions-retest.log) |
| 2 项 Windows 移动安全矩阵 03、04 | 创建文件符号链接返回 `EPERM`。在允许创建文件符号链接的 Windows 隔离目录复验拒绝移动链接源和拒绝写入指向外部文件的链接目标，核对链接及其目标内容。 |
| 2 项旧 PowerShell 启动器 | 当前构建入口为独立便携 EXE。交付旧入口时用匹配旧启动器补验隔离 CLI 运行时与配置保护，以及拒绝清理重解析运行根。 |

**清理回查。** 便携 T01、最终可靠性矩阵、视频和两组 Skill 验收的隔离资料均已移除。T01 自解包目录移除，运行进程已结束。最终文字 RAG 及工作流报告所指的 `phase2-rag-fixture-UK6nLM`、`phase2-workflow-fixture-218M1O`，以及固定题集报告所指的索引目录保留用于复查。前次环境拒绝处理的目录沿用历史清单。[项目交接](HANDOFF.md#reliability-integrated-1-3-237)

<a id="r237-next-step"></a>
### R237 接续验收

**实际入口与边界。** Windows 11 Pro x64，构建 26300。隔离解包程序版本 1.3.237.0，运行时 ASAR SHA-256 为 `E729958D667700E0F481349532270861EAD8CB91EE41337A0A98F8D37EE230A5`。研究界面、IPC、磁盘、SQLite 和随附检索模型实际运行，报告生成使用本机回环模型替身。性能三组使用同一真实 CPU 推理程序、模型和输入。构建对照仅有两个检索模块差异。既有便携 EXE 回读为 `F6EC2F520144111C14730F43318AE0692C3C432A372323FAF80D394E711501F2`。[隔离入口](../release/verification/r237-next-step/qa-package/win-unpacked/Scodex.exe) · [构建门禁](../release/verification/r237-next-step/qa-build-verified.log) · [组件对照](../release/verification/r237-next-step/qa-package.json) · [项目交接](HANDOFF.md#r237-next-step)

| 事项 | 预期、实际与证据 |
| --- | --- |
| `R237-09` 检索验收 | 复盘旧题集十个首证据错误，预期段落均进入前 16，重排后七条第 2、三条低于 -5.7。旧题集有复用答案短语的标注，保留旧回执。新题集在运行前冻结逐题记录编号和支持文段。同一题集的原合并版与候选 Recall@10 均为 32/32、首条证据支撑均为 32/32。无答案时应返回空候选，原版 4/20、候选 16/20（80%），门槛 95%。候选四个误召回含两个同编号缺失属性和两个超出资料主题的问题。撤权与项目隔离的定向检查通过，RAG 与媒体回归 7/7。[阶段追踪](../release/verification/r237-next-step/rag-stage-trace.json) · [冻结题集结果](../release/verification/r237-next-step/rag-holdout-result.json) · [源码回归](../release/verification/r237-next-step/rag-regression.log) |
| `R237-09` 实际桌面 | 同一隔离 ASAR 合计 9 项。既有回执通过混合检索和原文定位、重启索引复用及扫描 PDF 页码 OCR。回读上次由界面提交的 QA-321 研究终态，按来源内部编号映射登记 UUID，唯一引用为 `requested.md` 的「检查扭矩为 4.2 牛米」。前次断言混用了两类 ID。定向续验通过 QA-322 证据不足且 0 次模型请求、伪造引文拒绝、09:34 VTT 更新后引用新内容和哈希、停用后报告与可选来源消失、切换项目后来源为 0 且跨项目读取被拒。继续测试进程退出码为 0。[前三项](../release/verification/r237-next-step/phase2-r237-identifier-ui-verified.json) · [断点原回执](../release/verification/r237-next-step/phase2-r237-seeded-ui.json) · [续验](../release/verification/r237-next-step/phase2-r237-remainder-ui.json) |
| `R237-11` 压缩对照 | 固定 Qwen2.5-0.5B、CPU 六线程、48 项。三组各 48/48，首段有效文本以发送时点为起点，包含发送后剩余的摘要等待。无压缩 P95 5,152 ms、输入 104,664 Token。发送后压缩 P95 6,047 ms、输入 34,922 Token，首响增加 17.4%。预留 8 秒组 P95 722 ms、输入 34,922 Token，8 次摘要均提前完成。相对该组无压缩基线降低 86.0%，适用于实验准备空档。已通过 35 项相关回归。生产接入后的真实空档、取消、编辑、并发与立即发送首响待实测。[三组对照](../release/verification/r237-next-step/context-idle-ab-comparison.json) · [回归](../release/verification/r237-next-step/context-regression.log) |
| `R237-环境` 权限补验 | 指定测试退出码 0，0 通过、0 失败、3 跳过。ProcessContainer 存在，Windows 移动矩阵 03、04 创建文件符号链接返回 `EPERM`，当前未找到符合前置条件的隔离环境。只读原生执行、缺原生运行时拒绝执行和两项目录联接防护 4/4。两项旧入口仍在前文「五项环境跳过」中随旧启动器保留。[环境回执](../release/verification/r237-next-step/permissions-environment.json) · [相关回归](../release/verification/r237-next-step/permissions-adjacent.log) |

**清理回查。** 已确认本轮测试进程结束。隔离候选、冻结输入、报告和报告引用的工作区与资料保留。四个隔离夹具各自的 `temp` 与 `localappdata` 均确认为空。删除命令在执行前因 `blocked by policy` 被拒，八个目录原位保留。夹具为 `phase2-rag-fixture-BmBmpv`、`phase2-rag-fixture-imcsFT`、`phase2-rag-fixture-JbRwbT` 和 `phase2-rag-fixture-kMIFsn`。隔离输入下 `qa-input/node_modules` 仍指向 `E:/Scodex/release/r237-integrated-input/node_modules`。

<a id="desktop-quick-launch-20261225"></a>
## 本机桌面快捷启动验收（2026-12-25）

初版隔离试运行约 30 秒，用户实际双击后从 Node 启动到 Electron 窗口创建约 59 秒。更换后的桌面 EXE SHA-256 为 `57C6CA9F2BE35F25D35A0FD8499F5CE814D3EA73DB1381CEBDFE63A3A7268F0D`。

| 范围 | 实测结果 |
| --- | --- |
| 本机构建 | Vite 生成生产界面，原生截图助手编译通过。Electron Builder 使用本机 Electron 45.0.0 展开 Windows x64 运行目录，项目打包完整性门禁核对 ASAR 与 3 个原生解包文件通过。 |
| 冷启动及重复打开 | Windows Shell 从候选和实际桌面 EXE 用独立资料启动。候选 4,212 毫秒，桌面 3,763 毫秒达到「工作台可操作」。界面从本地 ASAR 加载，运行态为 1.3.236，中文输入及清空、最小化后重复打开恢复原窗口、应用正常退出均通过。两个隔离资料目录已删除。 |
| 原资料的日常入口 | 从实际桌面 EXE 无参数打开，216 毫秒内回读到原资料实例 PID 11132 在前台。启动器退出码为 0，已有会话继续运行。 |

[初版记录](../release/desktop-quick-launch-20261225/startup.json) · [候选](../release/desktop-quick-launch-20261225/fast-candidate-startup.json) · [桌面冷启动](../release/desktop-quick-launch-20261225/fast-desktop-startup.json) · [桌面默认打开](../release/desktop-quick-launch-20261225/fast-desktop-default-open.json) · [项目交接](HANDOFF.md#desktop-quick-launch-20261225)

<a id="git-sync-20261225"></a>
## 源码与 Windows 运行环境同步验收（2026-12-25，1.3.236）

| 范围 | 实测入口、结果和边界 |
| --- | --- |
| Git 清单与安全 | 核对 2,259 个计划文件与暂存树。逐个校验 1,419 个强制加入的运行资源，翻译依赖另核对六个 wheel 的 `RECORD`；92 个 Python 字节码缓存排除。扫描 Git 内容的凭据模式与路径；命中已复核为模拟值、变量引用或第三方库格式标记，未发现真实凭据。 |
| 源码回归 | 从暂存树 `88d24a1e9045fadd0b10c43f37236024f347f316` 检出同一源码/资源，复用宿主的锁定 npm 依赖。隔离用户目录下 `node --test --test-concurrency=4` 执行 34 个定向文件：477 通过、0 失败、0 跳过；`npm run build -- --configLoader runner` 成功并生成 `dist/index.html`。后续交接和路径说明文字不改变受测源码或资源。未重新安装依赖或发布 EXE。 |
| Windows 运行输入 | 在纯 ASCII 隔离目录从 1,428 项经哈希核对的打包输入中启动内嵌 Python 3.13.9、导入 pip 25.3，通过应用的离线翻译接口实际生成中文；`llama-server.exe --version` 成功，MXC 两项固定资源检查通过。未调用真实线上模型、下载 GGUF、或用此检查替代完整打包及正式版验证。 |
| GIT-RT-PATH | 含中文用户名的隔离目录在读取同一份 `source.spm` 时由 SentencePiece 报错；失败 1 次，纯 ASCII 路径验证通过，不计为缺文件或已修复。 |

本机原始日志目录 `release/verification/git-sync-20261225/` 不入库；模块日志 SHA-256 `D6BC7F2143EB5D8CC08E8929BED53A1C8DF78FE83555D8B86D1C05F308464387`，构建日志 SHA-256 `22671356660F762653184D44EC94EB612C231B12E61EF7AFF924EA7583BA45EC`。范围、排除和远端回读方式见[项目交接](HANDOFF.md#git-sync-20261225)。

<a id="recovery-20261225"></a>
## U1—U6 续接与已收响应头后的断流（2026-12-25，正式 1.3.236.0 验收）

**验收对象。** 正式 `D:/cx/Scodex-latest-release/Scodex-Workbench-1.3.232/Scodex.exe`，PE ProductVersion `1.3.236.0`、界面 `1.3.236`，EXE SHA-256 `44238C7BA3AF99CAAD1635E9AF80E57F86D007B76B3F90B93E427E048E6D68B6`，ASAR SHA-256 `D740467267675876A083A1BB29275705515883551F35B29A8DC3F984AE513501`。Windows x64、Node v24.17.0、Electron 45.0.0，实际 Electron UI 接本机 `127.0.0.1` 模型夹具与临时资料；不接真实账号或公网模型。组件、回退和清理边界见[项目交接](HANDOFF.md#recovery-20261225)。

| 验收范围 | 操作、预期及实际 | 结果与证据 |
| --- | --- | --- |
| 构建与模块 | 使用本机 Electron、electron-builder 26.15.3 和[离线构建配置](../release/verification/recovery-20261225/formal-1.3.236/offline-build.cjs)生成 Windows x64 候选；21 文件定向回归 370 通过、0 失败、0 跳过。未以模块结果替代 UI。 | 通过：[构建日志](../release/verification/recovery-20261225/formal-1.3.236/build.log)、[模块日志](../release/verification/recovery-20261225/formal-1.3.236/modules.log) |
| U1｜继续与原回答 | 针对主窗、独立窗、手输「继续」、重开及权限续接运行 6 个场景；用户记录可见、沿用原回复，不把「继续」作为新提示词，重开不会自行发请求，已完成的写入不重复。 | 6/6 通过：[续接](../release/verification/recovery-20261225/formal-1.3.236/formal-continuation-ui.json) |
| U2/U3｜断流与重连 | 注入收头后未完成流、耗尽、送达未知、禁用、取消及部分文件覆盖。第五次重连可完成；耗尽五次后停止自动重连，不发第六次重连；未确认送达不自动重发，已成功写入仅执行一次。 | 6/6 通过：[断流](../release/verification/recovery-20261225/formal-1.3.236/formal-network-ui.json) |
| U3｜备用线路 T11 | 在隔离回环场景中跑 14 轮，核对审批、备用优先次序、冷却、半开探测及恢复。 | 通过：[T11](../release/verification/recovery-20261225/formal-1.3.236/formal-routing-t11.json)，不替代公网线路或全矩阵 |
| U5｜模型中心 | 模型中心隔离运行 34 项；包括被测设置、请求与运行诊断。 | 34/34 通过：[模型中心](../release/verification/recovery-20261225/formal-1.3.236/formal-model-center-ui/report.json) |
| U6｜断点 T16 | 模拟断点保存受阻，提示保留聊天和已完成操作；释放阻塞后重开回读，既有文件实际只追加一次，重复操作被阻止。 | 通过：[T16](../release/verification/recovery-20261225/formal-1.3.236/formal-checkpoint-ui.json) |
| U3-SW｜手动切模的追加时序 | 10 秒退避开始后 130 ms 受理切换；新模型请求在退避开始后 10,009 ms 到达。后续完成同一回答、旧模型重发 0 次、保留既有工具结果、文件追加一次。旧流迟到未独立注入。 | 退避前接手断言失败 1 次，按原判留存，不视为通过或公网实测：[原报告](../release/verification/recovery-20261225/formal-1.3.236/formal-manual-switch-ui.json)、[回查](../release/verification/recovery-20261225/formal-1.3.236/manual-switch-readback.json) |
| 正式入口 | 回读三个快捷方式，只有开始菜单「Scodex工作台」目标及工作目录、图标从候选更新为正式版，启动参数不变。取该快捷方式解析出的正式 EXE，以独立 profile 运行 `stream` / `headers`，两项均通过，隔离程序正常退出、测试资料已自动清除。 | 通过：[快捷方式](../release/verification/recovery-20261225/formal-1.3.236/shortcuts-final.json)、[目标复验](../release/verification/recovery-20261225/formal-1.3.236/shortcut-target-final-smoke.json) |
| 组件和资料保护 | 最终逐项复核正式目录及唯一回退副本各 1,610 项、版本、快捷方式和受保护资料的基线哈希。 | 通过：[最终核验](../release/verification/recovery-20261225/formal-1.3.236/postflight.json) |
| R-CL｜非关键清理 | 进程启动前被环境策略拒绝；只读确认 3 个旧组件暂存文件和 T16、手动切模的两个旧合成目录都未被删除或移动。正式入口复验正常，不重做清理。 | 策略阻塞，0 次实际删除执行：[清理回查](../release/verification/recovery-20261225/formal-1.3.236/cleanup-readback.json) |

**历史结果（不纳入最终通过计数）。** 较早候选模块为 165/165；随后同轮中间构建仅 368/370，失败为断流禁用与部分输出的旧断言，保留[旧日志](../tmp/recovery-evidence-wanFl8/regression.log)和[摘要](../tmp/recovery-evidence-wanFl8/summary.json)。旧候选[第一次启动](../tmp/recovery-candidate-2JjQ2M/chat.json)及[第二次启动](../tmp/desktop-check-fZNUMa/chat.json)未取得调试端口，0 项 UI，均不作为正式版证据。历史两次真实 `UND_ERR_SOCKET` 的 HTTP 200 后断开只能说明失败阶段，不能确认具体断开方，也不能据隔离结果判断真实 Astra 线路可用性。


<a id="reliability-p1-p14-release-20261223"></a>
## P1—P14 步骤 11—12：1.3.232 正式程序验证（2026-12-23）

| 验收对象 | 方法与实际结果 | 状态 |
| --- | --- | --- |
| 真实 CLI App Server | `node --test tests/app-server-engine.test.mjs tests/app-server-provider-recovery.test.mjs tests/resume-progress.test.mjs tests/model-recovery-policy.test.mjs`。实际发现本机 Codex CLI 并由套件预检；含真实 App Server 进程与 loopback 服务交互。104 通过、0 失败、0 跳过。 | 通过（本机 CLI + loopback provider，不含公网供应商） |
| 续接正式 UI | `node tests/chat-continuation-ui.cjs <formal-1.3.232\Scodex.exe> <new-report> 1.3.232`。主窗口、detached、typed、restart、permission-handoff、permission-handoff-restart 共 6/6 成功，检查点恢复时无重复请求，实际写入计数均为 1。 | 通过 |
| 推理强度正式 UI | `node tests/reliability-effort-ui.cjs <new-evidence> <formal-1.3.232\Scodex.exe>`；2/2 通过，涵盖未知能力模型选择及实际请求携带值。 | 通过（loopback） |
| 模型中心及可靠性设置 UI | `node tests/model-center-ui.cjs <formal-1.3.232\Scodex.exe> 1.3.232 <evidence-dir>`；最终报告 34/34 通过、退出 0，包含设置回读/重启、429 等错误与 turn-execution。错误展示子场景显式将 `retryLimit=0`，避免和独立五次恢复策略重叠。 | 通过 |
| 正式快捷方式 | 桌面和开始菜单快捷方式回读均指向正式 `.232`，参数仍指定原 `D:/cx/Scodex/scodex-workbench`；从桌面快捷方式启动后主窗口响应。 | 通过 |
| 版本和组件 | PE FileVersion `1.3.232`、ProductVersion `1.3.232.0`；formal EXE/ASAR 与最终候选逐项关键哈希一致。`.231` 完整回滚副本文件数与字节数一致、EXE 哈希一致；Qwen 模型和 profile sidecar 在 `.232` 保留且哈希一致。 | 通过 |

**证据目录：** `../release/verification/reliability-release-20261223/`。续接 UI 候选报告 `chat-continuation-candidate2-1.3.232/acceptance.json`、正式报告 `formal-1.3.232/acceptance.json`；推理强度 `formal-1.3.232/reasoning-effort-ui.json`；模型中心报告及截图在 `formal-1.3.232/model-center-ui/report.json/`；快捷方式回读在 `formal-1.3.232/shortcuts-before.json` 与 `shortcuts-after.json`。

**界限：** 不含公网模型或真实账号请求；正式主程序当前由桌面快捷方式启动并响应。步骤 8—10 本轮另以 97 项模块回归通过，步骤 7 仍缺实际备用线路优先级与熔断冷却；T01—T16 不能以本组 104 项替代完整逐项矩阵。初次 UI 失败证据保留于旧报告，最终修复后整套 34/34 通过。

对应项目状态见[项目交接](HANDOFF.md#reliability-p1-p14-release-20261223)。

<a id="reliability-p1-p14-steps8-10-20261223"></a>
## P1—P14 步骤 8—10 复验及 UI 故障修复（2026-12-23）

| 范围 | 实际入口与结果 | 状态 |
| --- | --- | --- |
| 步骤 8：文件分类/恢复 | `node --test tests/task-file-summary.test.mjs tests/task-file-changes.test.mjs`，覆盖源码、测试、生成物、未知文件单一分类，以及文件恢复冲突、撤销和部分中断恢复。 | 包含在合并集合中通过 |
| 步骤 9：交付证据 | `node --test tests/delivery.test.mjs tests/delivery-report.test.mjs`，覆盖真实写入及后续读取证据、失败不得报完成、UI 操作必须有功能验证等。 | 包含在合并集合中通过 |
| 步骤 10：诊断/超时/推理参数 | `node --test tests/model-observability.test.mjs tests/model-request-timeouts.test.mjs tests/model-recovery-policy.test.mjs`；正式 UI 推理强度请求记录 2/2、模型中心完整界面 34/34。 | 通过（本机 fixture） |
| 步骤 7 边界复查 | 执行链只有 `failoverEnabled` 配置及设置开关；未发现备用线路排序执行、兼容性筛选或熔断冷却状态机。 | 未完成，不伪报通过 |
| 合并定向集合 | `node --test tests/model-recovery-policy.test.mjs tests/app-server-provider-recovery.test.mjs tests/task-file-summary.test.mjs tests/task-file-changes.test.mjs tests/delivery.test.mjs tests/delivery-report.test.mjs tests/model-observability.test.mjs tests/model-request-timeouts.test.mjs tests/resume-progress.test.mjs`；97 通过、0 失败、0 跳过。 | 通过 |
| 正式整套 UI | `node tests/model-center-ui.cjs <formal-1.3.232\Scodex.exe> 1.3.232 <evidence-dir>`；34/34 通过，退出码 0。 | 通过 |

**异常根因：** 初始完整 UI 运行在错误展示场景触发 429 后，正式产品按已启用的重连策略继续发送请求；测试却仍要求该场景只发送一次并等待 17 秒 Retry-After 后单次失败，因而等待超时并报“Turn finished before inspecting details”。隔离复现确认 429 重复请求且任务仍运行。修复只作用于错误展示/不重发 UI 子场景：调用 `updateSandboxConnection({ retryLimit: 0 })` 明确关闭重试，并保留 Retry-After 错误文字断言；五次恢复预算、Retry-After 和停止退避由独立策略及 Provider Bridge 测试覆盖。修复后隔离 turn-execution 15/15、正式完整 UI 34/34 通过。

**证据：** 正式 UI 报告 `../release/verification/reliability-release-20261223/model-center-ui-final/report.json`（34/34）；隔离 turn-execution 报告 `turn-execution-fixed-final/report.json`（15/15）；步骤 8—10 合并日志 `../release/verification/reliability-release-20261223/steps8-10-targeted-20261223.log`（97/97，SHA-256 `D4735E3E6DA44D3B09426C0B3B07610F5892B4CEDDF1A4B70B977FB6F181C1B3`）。初始失败报告 `formal-1.3.232/model-center-ui/report.json/report.json` 与诊断报告 `turn-execution-diagnostic-2/report.json` 保留作为根因证据。

对应项目状态见[项目交接](HANDOFF.md#reliability-p1-p14-20261222)。

<a id="reliability-p1-p14-step1-20261222"></a>
## P1—P14 步骤 1 隔离基线与断线环境（2026-12-22）

**验收对象：** 原确认方案步骤 1；工作区基线 `7d2d44a0bff70ba7dff63cb18f257e1a2dfb56be`（分支 `main`），Node.js `v24.17.0`。仅验证隔离环境、续接模块与本地回环传输，不改产品源码。

| 范围 | 实际入口与结果 | 状态 |
| --- | --- | --- |
| 隔离回环 | `node --test tests/local-model-transport.test.mjs tests/model-loop-recovery.test.mjs tests/resume-progress.test.mjs`；本地 transport 用 `127.0.0.1` 随机端口并在测试结束关闭连接，续接测试在 `os.tmpdir()` 的独立临时目录运行并清理。合计 31 项通过、0 失败、0 跳过。 | 通过 |
| T16 请求结果未知／恢复重放 | 前序接续摘要记录一次模块级复现：pending 检查点保存后副作用执行一次，后续加密保存失败并重开，旧 pending 检查点使同一副作用再次执行；该次原始日志未持久化。本轮修复前 RED 是第二次模块级未达标观察：恢复 pending write 后 `read_file` 可执行，但重复 `write_file` 仍进入执行器；RED 独立日志未持久化。修复后新增恢复路径回归，先允许 `read_file`，再按规范化参数拦截同一 `write_file`，结果保持 `ok=false`、`outcome_unknown=true`，且执行器只收到只读调用。`node --test tests/agent-runtime.test.mjs` 43/43、`node --test tests/resume-progress.test.mjs` 14/14、`node --test tests/model-loop-recovery.test.mjs` 14/14；前两次未达标后进行 1 次修复尝试。原加密检查点保存失败/重开整链未重跑，真实入口未验证。 | 模块级定向回归通过；步骤 11 真实入口待验 |
| 真实 App Server / CLI | 未运行 `tests/app-server-engine.test.mjs`。该测试模块加载时会解析并检查本机 App Server 可执行文件，套件也包含子进程启动路径；本步避免触发真实 CLI。 | 未运行；不计通过或失败 |

**证据：** `../release/verification/reliability-p1-p14-20261222/t16-isolated-repro.json`（SHA-256：`FD09C8C54FB4847AAD52153E8667F97CFF64373BB1C2D06410E70D2742CC205B`）。该 JSON 保留前序复现 provenance，并新增本轮 RED、修复后模块回归、源码哈希和未覆盖边界；未把模块级结果冒充真实 App Server 验收。

**边界：** 未访问真实凭据、供应商、CLI、Electron 用户资料；未读取或修改 `tmp/current-t16.diff`；既有用户工作树修改保留。真实 CLI/App Server 与 Electron 场景按原方案步骤 11 单独验收，不能由本地 loopback 单测替代。

对应项目检查点见[项目交接](HANDOFF.md#reliability-p1-p14-20261222)。

<a id="reliability-p1-p14-step2-20261223"></a>
## P1—P14 步骤 2 统一网络参数与配置模型（2026-12-23）

**验收对象：** 原确认方案步骤 2（P9/P12）；工作区续接基线 `7d2d44a0bff70ba7dff63cb18f257e1a2dfb56be`。本步只核对本地配置契约、持久化兼容及模型请求参数校验，不调用外部供应商、不使用真实凭据。

| 范围 | 实际入口与结果 | 状态 |
| --- | --- | --- |
| 显式推理强度校验 | `electron/model-connection.cjs` 的 `request()` 统一校验所有非 `undefined` 的显式值；回归覆盖 `null`、`false`、`0` 均明确报“推理强度无效”，不静默退回保存值。界面路径先经 `resolveRequestedEffort()` 归一化；`undefined` 保留已保存设置，空串仍表示服务端默认。 | 通过（模块级） |
| 配置保存、重开与旧配置兼容 | `tests/model-connection.test.mjs` 验证可靠性设置保存/重开/进入请求，以及旧配置 retryLimit=6 归一到 5、保留自定义超时并且读取迁移不改写原文件。 | 通过（fixture） |
| 定向套件 | `node --test tests/model-recovery-policy.test.mjs tests/model-connection.test.mjs tests/model-api-channel.test.mjs tests/model-capabilities.test.mjs tests/model-observability.test.mjs`；89 项通过、0 失败、0 跳过。 | 通过 |
| 真实入口边界 | 未启动真实 App Server/CLI，未发起真实模型请求；不作为步骤 11 证据。 | 未运行；不计通过或失败 |

**证据：** `../release/verification/reliability-p1-p14-20261222/step2-parameter-contract-tests.log`（命令退出码 0；89/89）。

**边界：** 只证明上述本地模块及 fixture 覆盖范围；没有验证真实 CLI/App Server、外部服务、正式程序 UI 或真实模型推理。T16 未在本步重试，仍按项目交接保留原模块级未修复状态与次数。

对应项目检查点见[项目交接](HANDOFF.md#reliability-p1-p14-20261222).

<a id="reliability-p1-p14-step3-20261223"></a>
## P1—P14 步骤 3 可靠性设置中心 P9（2026-12-23）

**验收对象：** 原确认计划步骤 3 / P9；隔离 source-dev 1.3.231 UI。目标验收仍为可靠性设置分组与说明、单项恢复、保存回读和重启；本次只记录 UI 启动阻塞，不构成 P9 功能通过或功能失败结论；P9-S3 本事项连续未达标 1 次（启动门禁失败）。

| 范围 | 实际入口与结果 | 状态 |
| --- | --- | --- |
| UI 入口与共享前置门禁 | `node tests/model-center-ui.cjs --source-dev 1.3.231 "D:\cx\Scodex\release\verification\reliability-p1-p14-20261222\step3-p9-ui-20261223-ee52ce3a1b8342bb80a6b1f3b6bcd577"`；测试先等待 `.reference-new-chat:not(:disabled)` 的 Workbench-ready 条件，再进入后续设置断言；本次报告显示未到达 P9 断言。 | 阻塞 |
| P9 断言 | 报告 `checks=[]`；`tests/model-center-ui.cjs` 中 P9 检查位于约 681–740 行，可靠性分组、无效反馈、推荐值恢复、保存回读等断言本次均未形成执行证据。 | 尚未验证 |
| 本次测试报告 | `status=failed`、`checks=[]`、`applicationExited=false`、`exitFailed=true`；报告未提供可定位的 `error` 或 `message`。 | 失败（启动尝试）；P9 行为未判定 |
| 进程与隔离清理 | 最近只读核对于 2026-12-23 03:16:23 +08:00，Node PID 21852 仍运行、Electron PID 7116 仍运行；本轮未结束进程、未清理隔离目录 `C:\Users\宋建建\AppData\Local\Temp\scodex-model-center-ui-bVmbwW`（只读核对时仍存在），fixture 收尾终态尚未确认。 | 未完成 |

**证据：** `../release/verification/reliability-p1-p14-20261222/step3-p9-ui-20261223-ee52ce3a1b8342bb80a6b1f3b6bcd577/report.json`；SHA-256：`AEA29F8948E964ADFF4ADA9E0B8E86E5C9E2E1E823CE6135C10489C7199F70DD`。

**恢复条件：** 先核实当前测试进程及 fixture 收尾状态并读取已有诊断输出，不重复启动同一隔离运行；根据实际首个失败点判断是测试门禁、环境还是应用启动问题。若需改动共享启动链，先界定影响与验收范围；P9 原验收条件不变，须在可靠性设置中心真实 UI 上完成分组/说明、单项恢复、保存回读和重启，并保留对应检查证据。

对应项目检查点见[项目交接](HANDOFF.md#reliability-p1-p14-20261222).
<a id="reliability-p1-p14-step4-20261223"></a>
## P1—P14 步骤 4 共用五次恢复 P1/P13（2026-12-23）

**验收对象：** 原确认方案步骤 4；对 `startProviderBridge` 直连恢复路径的隔离回环补充测试。环境 Node.js `v24.17.0`；上游请求由测试 `fetchImpl` 控制，不使用真实 CLI/App Server、外部供应商或真实账号。

| 场景 | 实际入口与结果 | 状态 |
| --- | --- | --- |
| 初次成功不消耗预算 | `tests/app-server-provider-recovery.test.mjs`；首次上游响应成功，调用 1 次、退避 0 次、`retryIndex=0`。 | 通过 |
| 429 与确认未发送错误共享五次预算 | 同一 Provider Bridge 请求交替产生 429 和 `ECONNREFUSED`；共 5 次恢复、6 次上游调用；重试序号为 1–5，`Retry-After: 3` 生效，退避为 3000/2000/4000/8000/8000 ms。 | 通过 |
| 结果未知不重放 | `ECONNRESET` 后只调用上游 1 次、没有 retry phase、预算未消耗；本地桥返回 502。 | 通过 |
| 退避中取消 | 首次 `ECONNREFUSED` 进入退避后取消；不发起后续上游请求，调用仍为 1 次，恢复状态标记 cancelled。 | 通过 |
| 测试入口修正与最终复验 | 第一次命令因 `.mjs` 文件误用 CommonJS `require`，在测试体执行前失败（退出码 1）；改为 ESM 导入及 `createRequire` 后，第二次命令 4/4 通过、0 失败、0 跳过（退出码 0）。前次失败是测试入口问题，不是产品逻辑结论。 | 通过（修复后） |

**证据：** 测试文件 `../tests/app-server-provider-recovery.test.mjs`，SHA-256 `2488B52846EE5D825754BDFCC98591489CD236BC0F89E449FC6754380DD25F8F`。首次失败日志 `../release/verification/reliability-p1-p14-20261222/step4-provider-bridge-tests-20261223.log`，SHA-256 `024683E82591149C5B497EB4547BE4F119ACBE9FD3064A16AB4231B808CF8BB5`；修复后通过日志 `../release/verification/reliability-p1-p14-20261222/step4-provider-bridge-tests-fix1-20261223.log`，SHA-256 `04333A1834708D5F178431F44DA023F53360502B431935FC1D2BD737502DB3CE`。

**边界：** 仅证明本地 Provider Bridge/恢复模块在上述 fixture 时序下的行为；没有验证真实 App Server、CLI、外部模型、服务端真实发送状态、Electron UI 或正式程序。真实入口仍按原方案步骤 11 验收；生产实现未改。

对应项目检查点见[项目交接](HANDOFF.md#reliability-p1-p14-20261222).

<a id="reliability-p1-p14-step5-20261223"></a>
## P1—P14 步骤 5 原始方案与检查点 P2/P10（2026-12-23）

**验收对象：** 原确认方案步骤 5；检查点文件版本快照与重启恢复安全语义。环境 Node.js `v24.17.0`，测试使用 `os.tmpdir()` 独立目录和真实 `createTaskFileChanges` tracker；不调用真实 App Server/CLI、外部供应商或真实账号。

| 场景 | 实际入口与结果 | 状态 |
| --- | --- | --- |
| 当前文件版本快照 | `captureFileVersionSnapshot()` 从 tracker 读取 `src/app.js` 的当前内容并保存 SHA-256 与 `valid=true`；用例断言路径、哈希和字段均与实际文件一致。 | 通过 |
| checkpoint 保存与重开 | `createTaskContinuationStore()` 保存 `fileVersions` 后重新创建 store 并读取同一任务；快照内容保持不变，未把历史记录伪装成新的当前状态。 | 通过 |
| 外部修改后的恢复 | checkpoint 之后外部改写同一路径；`restoreContinuationMessages()` 只生成“历史核对线索／先只读核对／不得按旧快照覆盖”的恢复提示，测试回读文件确认外部内容未被覆盖。 | 通过 |
| 语法与合并回归 | `node --check electron/task-continuation.cjs electron/main.cjs tests/resume-progress.test.mjs` 分别通过；`node --test tests/resume-progress.test.mjs` 为 15/15；三模块合并为 72/72。 | 通过 |

**证据：** `../release/verification/reliability-p1-p14-20261222/step5-checkpoint-file-snapshot-20261223.log`，SHA-256：`98207409BAD49B840A194A9A8540963934783D1BC7E6DDB7AA70CFB1F6EC09CC`。源码哈希与项目交接同节记录。

**边界与补验条件：** 本步未验证 Electron `safeStorage` 真实进程重开、真实 App Server/CLI、正式程序 UI、外部模型或 T16 全链；这些仍必须在原步骤 11 的实际入口上补验。测试只证明旧快照不会在该 fixture 中覆盖外部修改，不能把模块级通过扩大为生产或正式版本结论。

对应项目检查点见[项目交接](HANDOFF.md#reliability-p1-p14-step5-20261223)。
<a id="scodex-steering-skill-20261221"></a>
## 项目级运行中补充验收 Skill（2026-12-21）

**验收对象：** D:\cx\Scodex\.agents\skills\scodex-steering-acceptance\SKILL.md；SHA256：0655ae7223b2c24da5a032db2bb723d5a41212025af58044c33b9930e3ca3585。Node.js v24.17.0；本轮只验证技能文档及本地加载，不变更或复验产品功能。

| 验收对象 | 实际入口、方法与结果 | 状态 |
| --- | --- | --- |
| 文件完整性 | 严格 UTF-8 解码，无 BOM、无替换字符，LF；包内只有 SKILL.md，字节及 SHA256 与创建检查点一致。 | 通过 |
| Scodex YAML 解析 | electron/skill-package.cjs 的 readSkillManifest() 实读目标文件；name 与 description 有效、issue 和 metadataIssue 为空，allowImplicitInvocation=true。 | 通过 |
| Scodex 项目发现 | electron/local-capabilities.cjs 的 discoverLocalCapabilities() 找到项目 .agents/skills；electron/scoped-skill-sources.cjs 在该来源检出唯一同路径目标，originScope=workspace。个人来源使用不存在的隔离路径，没有扫描个人配置。 | 通过 |
| 目录搜索与正文读取 | createSkillCatalog() 执行 skill_search 后正文尚未加载；skill_open 与 assertLoaded 实读全文，全文和 SHA256 均与磁盘一致。 | 通过 |
| 显式调用 | resolveExplicitSkill() 对“使用 $scodex-steering-acceptance 排查 Scodex 运行中补充已提交但计划没更新”返回 found；真实目录初始化加载对应全文，assertLoaded 返回当前哈希。未启动模型或业务验收。 | 通过 |
| Codex 实际加载器 | 已安装 codex-cli 0.149.1，app-server --stdio；仅 initialize → initialized → skills/list，cwds=[D:\cx\Scodex]、forceReload=true；返回唯一目标、scope=repo、enabled=true，无目标相关解析错误。未调用 thread/start、turn/start 或模型接口。 | 通过 |
| 词法正反例 | 故障正例和“再补充一个需求：把按钮改成蓝色”均能成为词法候选，但都没有因搜索自动加载正文；两者均不是显式技能请求。此结果不等于语义自动选择通过，也不把反例候选命中记成误执行。 | 仅目录边界通过 |
| quick_validate.py | 随附 Python 启动时出现 ModuleNotFoundError: No module named 'yaml'，未进入内容校验。实际尝试 1 次；没有安装全局依赖或伪称该验证器通过。格式改由上述真实解析／加载证据覆盖。 | 验证器环境受阻 |
| 隔离与清理 | 验证专用 CLI 终态已核实；独占生成的临时 CODEX_HOME 在进程关闭后核对绝对路径并移除。未读取正式账号、未启动模型任务、未替换正式程序。 | 通过 |

### 证据与补验条件

- 原始报告：D:\cx\Scodex\release\verification\scodex-steering-skill-20261221\skill-validation.json；含七项确定性检查、实际 CLI 路径／版本、源模块哈希、完整文件哈希、正反例候选结果、环境失败与清理终态。
- 新进程加载结果只覆盖该进程；当前桌面旧聊天是否已注入本技能未验证。本文不宣称业务验收、真实模型受理或正式程序行为因此通过。
- U1／模型自动选择边界：未执行，连续未成功次数 0；恢复条件为获准的隔离模型入口和明确费用范围。对同一技能版本分别投递故障正例与普通聊天补充反例，读取真实选用／加载轨迹，确认前者选用、后者不启动本验收。只检查元信息文字、词法候选或自评不能替代该补验。
- [项目交接同名章节](HANDOFF.md#scodex-steering-skill-20261221) 记录本轮范围与后续动作。既有源码／交接差异保留；未重跑与本轮文档无关的构建、1,655 项产品测试或正式程序 UI 验收。

<a id="reliability-implementation-20261221"></a>
## 可靠性、推理强度与安全续接验收（2026-12-21）

**前置验收对象：** 本段记录正式替换前的 D:/cx/Scodex 工作区源码和 1.3.230 包；在该阶段正式安装仍为 1.3.230。后续 1.3.231 正式目录、快捷方式和真实用户资料验收见下方 [1.3.231 正式替换与真实入口验收](#formal-replacement-1-3-231-20261221)。

| 验收对象 | 实际命令、环境与结果 | 状态 |
| --- | --- | --- |
| 定向核心回归 | node --test tests/chat-task-intent.test.mjs tests/conversation-revisions.test.mjs tests/turn-execution.test.mjs tests/delivery-report.test.mjs tests/instruction-context.test.mjs tests/model-capabilities.test.mjs tests/model-api-channel.test.mjs tests/model-observability.test.mjs tests/plan-workflow.test.mjs；117 项通过，0 失败、0 跳过。 | 通过 |
| 关键回归集 | node --test --test-concurrency=4 tests/app-server-engine.test.mjs tests/model-capabilities.test.mjs tests/model-api-channel.test.mjs tests/model-observability.test.mjs tests/conversation-revisions.test.mjs tests/turn-execution.test.mjs tests/delivery-report.test.mjs tests/chat-task-intent.test.mjs，设置 SCODEX_TEST_APP_SERVER 指向本机已核实的 Codex CLI 0.163.0-alpha.10.2；156 项通过。 | 通过 |
| 全量 Node 回归 | SCODEX_TEST_APP_SERVER=...codex.exe node --test --test-concurrency=4 tests/*.test.mjs；1,655 项，1,647 通过，0 失败，8 跳过。日志：full-node-tests-with-cli.log。 | 通过；8 项环境跳过 |
| 跳过项范围 | 6 项 Windows ProcessContainer／PSEC 用例因当前宿主不提供该能力；2 项旧 CLI launcher 用例因未配置 SCODEX_LEGACY_ROOT。未将其计为失败，也不外推对应隔离能力已验收。 | 跳过 |
| 推理强度真实隔离 UI | node tests/reliability-effort-ui.cjs；隔离 Electron、独立 profile／workspace、本机回环 OpenAI 兼容服务。未知能力模型显示“回答深度”，原生键盘选择“高”，界面摘要为“高”，实际 /v1/chat/completions 请求含 reasoning_effort: high，回复完成。证据：effort-ui-verified.json。 | 通过 |
| App Server／520／续接 | 关键集覆盖 HTTP 520 可续接、结果未确认不自动 replay、流中断保留部分输出、成功写入不重放、明确强度拒绝只适配一次；另有 app-server-tests.log 的 69／69 通过记录。 | 通过 |
| 构建 | npm run build；Vite 7.3.7，1,969 个模块转换，退出码 0。日志：renderer-build-final.log。 | 通过 |
| 语法、差异与编码 | node --check 检查 10 个本轮受影响 JS/CJS 文件；git -c core.whitespace=cr-at-eol diff --check；目标文本文件均 UTF-8 无 BOM。 | 通过 |
| 其他桌面脚本 | 旧 UI 脚本仍有选择器或严格浮点断言与当前 DOM／渲染值不匹配，未将其写成产品失败，也未将其写成通过；需要更新脚本后再补验。 | 尚未完成验证 |
| 真实公网模型与正式程序 | 本轮未使用真实账号、未发起可能计费的线上请求，未重建／替换正式安装目录；因此不宣称线上服务采用推理强度或正式版本已包含本轮最新源码。 | 尚未完成验证 |

### 证据与恢复条件

- 证据根目录：D:\cx\Scodex\release\verification\reliability-20261221。核心文件包括 focused-tests-final.log、critical-regression-with-cli.log、full-node-tests-with-cli.log、effort-ui-verified.json、renderer-build-final.log、final-source-hashes.json。
- 首次全量命令因默认 ../bin/codex.exe 不存在而未作为结论；只停止了该命令的本轮进程树，随后使用实际已安装 CLI 重跑并得到 1,647／1,655 通过。
- 旧 UI 日志保留为诊断证据；不能把过时选择器、严格浮点比较或正式程序未接入当前源码的结果外推为本轮源码功能失败。
- 正式发布／替换恢复条件：明确指定正式目标和版本映射，先生成并验收候选包，确认 1.3.229 完整回退副本、入口、组件清单和哈希后，才执行正式替换并回读。
- 当前只读回读快捷方式：桌面链接带 --user-data-dir="D:\cx\Scodex\scodex-workbench"，开始菜单链接参数为空；两者目标同一正式 EXE。未修改，正式发布前需确认开始菜单是否应显式绑定资料。

<a id="formal-replacement-1-3-231-20261221"></a>
## 1.3.231 正式替换与真实入口验收（2026-12-21）

**验收对象：** `D:/cx/Scodex-latest-release/Scodex-Workbench-1.3.231/Scodex.exe`、其正式资料 `D:/cx/Scodex/scodex-workbench`、桌面和开始菜单快捷方式，以及保留的 `D:/cx/Scodex-latest-release/Scodex-Workbench-1.3.230` 回退目录。环境为 Windows x64、Node.js v24.17.0。用户接受当前聊天资料状态并授权复验；二次正式入口检查未发送模型请求，聊天文件二次复验前后内容稳定。首次复验因 UI 尚在加载而失败，第二次采用等待完整资料 UI 后通过，证据分别保留。

| 验收对象 | 实际命令、环境与结果 | 状态 |
| --- | --- | --- |
| App Server 入口修复 | 原入口对不存在的 `D:/cx/Scodex/bin/codex.exe` 失败；新增 `tests/app-server-test-entry.cjs` 后，使用实际原生 Codex CLI 运行 `tests/app-server-engine.test.mjs`，`tests 72 / pass 72 / fail 0 / skipped 0`。独立缺失覆盖预检仍按预期失败并指出 `SCODEX_TEST_APP_SERVER` 无效。 | ✅ 通过 |
| 真实模型最小验证 | `real-model-minimal.json`：模型目录 HTTP 200，发现并返回 `gpt-6.2-sol`；请求 `reasoning_effort=high`，HTTP 200，`finish_reason=stop`，凭据未写入回执。 | ✅ 通过 |
| 候选与正式组件完整性 | `formal-1.3.231-manifest.json`：候选 1,604 个文件与正式 payload 逐文件匹配，0 个 payload 差异；正式总计 1,608 个文件。额外的 3 个 Qwen3 模型文件和 `scodex-local-profile.json` 与既有本机资料清单保留。 | ✅ 通过 |
| 正式程序和快捷方式 | 正式目录 `D:/cx/Scodex-latest-release/Scodex-Workbench-1.3.231`；EXE SHA-256 `FAB0E72E8B549A1CDA039DA0A1411AE33364540DBCCEE8F4366AEBC1AB87DBBC`，ASAR SHA-256 `A5045559EA033B823EA947F2574F3F49B3576D4B87FCD1C6895B815A53DE09B4`。两个快捷方式均实际回读为 `.231` 目标并绑定同一资料目录。 | ✅ 通过 |
| 正式 smoke | 先后两次断言失败均定位为测试夹具把本地模型的 `state.hasCredential=true` 当作真实云凭据；未发现程序崩溃。`tests/smoke.cjs` 已改为检查 `cloudConnection.hasCredential`。修正后以正式 `.231` EXE 运行，退出码 0；证据 `formal-smoke-1.3.231-fixed/`。 | ✅ 通过 |
| 真实用户资料入口 UI | 二次复验 `formal-user-profile-1.3.231/formal-user-profile-recheck-20261221-v2.json`：运行态版本和 `userDataPath` 正确；2 个聊天、28 条消息、3 个项目；设置页 22 个分类可打开，返回聊天和输入框获焦均通过；退出菜单正常退出，退出码 0；无模型请求。首次复验因资料尚未加载完成未通过，修正就绪条件后重验通过。 | ✅ 通过（第二次） |
| 聊天库持久化完整性 | 历史写前基线为 561,210 字节／SHA-256 `f9edc2382ed464a85625a0ead2c5b4b7d36a840a0f30e045efe606ab2eb0e326`，首次检查后为 562,300 字节／SHA-256 `6927e871d0f170dd67b1800c79774a35aa17a75d4254a5e59e90a2dd8d516f89`；其原因、写入方和语义变化仍未确认，精确写前副本未找到。用户明确接受当前 562,300 字节状态后，二次复验前后哈希和字节数一致、JSON 解析内容深比较一致；未恢复或覆盖聊天文件。只将“接受状态后的当前入口与稳定性”判为通过，不将历史变化判成无损或已解释。 | ✅ 当前接受状态下通过；历史原因未确认 |

### 证据边界与恢复条件

- 原始 App Server 集中失败的结论不能直接外推为产品故障；可复用的有效结果是入口修复后的 72／72 通过和缺失入口的快速失败预检。若换到没有原生 CLI 的机器，只能标记环境阻塞，不能删除断言或降低验收标准。
- 正式入口 smoke 未发起真实模型生成；真实模型证据仅来自隔离最小请求，未作为正式资料长任务验收替代物。
- 用户已接受当前 `conversations.json` 状态并授权一次正式 `.231` 复验；二次复验在退出后确认聊天文件前后哈希、字节数及解析内容一致，未覆盖、恢复或发送模型请求。首次复验触发了 `workbench-startup.json` 启动记录更新但未改变 `conversations.json`，且因过早读取加载中界面而失败；第二次通过调整就绪等待后成功。历史 561,210→562,300 字节变化依然未知，若未来要判定该历史差异，需提供精确写前副本；`.230` 只回退程序组件、不能恢复聊天文件。

证据根：`D:/cx/Scodex/release/verification/reliability-release-20261221`。本节的正式 smoke 截图、用户资料报告、App Server 日志、真实模型回执、正式清单和快捷方式回执均留存于该目录。两份一次性复验脚本已按项目清理约定移至 `D:/cx/Scodex/手动删除/20261221-formal-profile-recheck-helpers`，SHA-256 与原文件一致；JSON 复验回执留在证据目录。

<a id="steering-plan-refresh-20261221"></a>
## 运行中补充与任务计划刷新（2026-12-21）

**验收对象：** 工作区已有源码改动，包版本 1.3.230；正式安装仍保持既有 1.3.230，未重建或替换。本轮运行 Node.js v24.17.0；项目交接见[运行中补充要求与计划刷新](HANDOFF.md#steering-plan-refresh-20261221)。

| 验收对象 | 实际命令、环境与结果 | 状态 |
| --- | --- | --- |
| 运行时计划刷新回归 | `node --test tests/conversation-steering.test.mjs tests/steering.test.mjs tests/plan-workflow.test.mjs tests/agent-runtime.test.mjs tests/chat-visual-presentation.test.mjs`：106 项通过，0 失败、0 跳过；覆盖补充进入后续模型轮次和更新现有计划保留已完成项。 | 通过 |
| 运行时语法与限定差异 | `node --check electron/agent-runtime.cjs` 退出 0；`git -c core.whitespace=cr-at-eol diff --check -- electron/agent-runtime.cjs tests/steering.test.mjs` 退出 0。 | 通过 |
| 隔离源码 UI | 实际启动当前源码 Electron 1.3.230；profile、Scodex home、工作区与 Vite 缓存使用独立临时路径，模型连接限定本机回环夹具。启动校验通过；没有访问正式资料。 | 通过 |
| 单次补充消息与状态 | 通过真实输入框和“提交运行中补充”控件发送一次。回读到一条关联当前活动 request ID 的补充记录、一条可见气泡，状态 `accepted`，并显示“运行中补充 · 模型已接收”。 | 通过 |
| 补充合入计划与持久化 | 回环模型收到补充后更新同一计划；界面展开“任务计划”后可见三项，原读取步骤仍完成、补充步骤纳入并完成、后续写入检查完成。隔离工作区内 `verification-result.md` 写入后重新读取，内容与夹具预期相符；废弃流草稿未留在最终回复。 | 通过 |
| 真实模型与正式程序 | 本机夹具取代外部模型；本轮未作真实模型或正式程序验收。因此不能据此断言真实模型一定照要求刷新计划。 | 尚未完成验证 |

证据边界：回归文件为 `tests/conversation-steering.test.mjs`、`tests/steering.test.mjs`、`tests/plan-workflow.test.mjs`、`tests/agent-runtime.test.mjs`、`tests/chat-visual-presentation.test.mjs`；UI 通过本机临时验收脚本与回环模型执行。删除尝试被执行环境拒绝，未重试删除。项目脚本和六个隔离资料目录已逐项移入 `D:\cx\Scodex\手动删除\20261221-steering-plan-ui-acceptance`；直接回读确认目标目录 7/7 存在、名称集合与清单一致，原七个路径 7/7 不存在。搬移不释放空间，内容留待用户手动处理；进程已退出，4178 端口无监听。不同 request ID 下发送相同文字仍作为不同提交；本轮只验证单次输入和提交不重复渲染，没有跨 ID 文本去重。正式版、用户资料及用户进程均未触碰；未留下产品构建产物。

<a id="activity-folding-20261221"></a>
## 活动详情默认折叠与执行链复核（2026-12-21）

**验收对象：** 源码与公开便携候选 1.3.230、正式安装目录 1.3.230；用户资料仍为 D:/cx/Scodex/scodex-workbench。实际改动及回退边界见[项目交接](HANDOFF.md#activity-folding-20261221)。

| 验收对象 | 实际命令、版本、环境与结果 | 状态 |
| --- | --- | --- |
| 运行中默认展开 RED | node --test tests/chat-visual-presentation.test.mjs；将预期改为默认收起后，20 通过、1 因分组仍默认展开而失败，根因定位 state.open。修正默认值后通过。 | 失败用例已复现，修复后通过 |
| 定向单元回归 | chat-visual-presentation、tool-effects、chat-policy、plan-workflow、delivery、agent-runtime 共 124 项，0 失败、0 跳过；运行中、终态、手动选择、执行／验证／写入证据均覆盖。日志 focused-tests.log。 | 通过 |
| 重挂载修复回归 | 外层执行详情不再按 active／settled 更换 key；最终 node --test tests/chat-visual-presentation.test.mjs 为 22 项通过。 | 通过 |
| 实际 App Server | 使用本机实际 Codex CLI 0.163.0-alpha.10.2。6 项直接用例通过；完整 node --test tests/app-server-engine.test.mjs 为 68 通过、0 失败、0 跳过。日志 app-server-tests.log。 | 通过 |
| 构建及包内映射 | Vite 7.3.7 将 1,969 模块打入候选；electron-builder Windows x64 portable 1.3.230 成功，随包资源校验通过。ASAR、renderer 资源和内嵌 package 版本与候选清单逐项读取核对。 | 通过 |
| 真实活动界面 | 实际公开便携 1.3.230 EXE、隔离资料、127.0.0.1 模型夹具；tests/skill-activity-ui.cjs 10／10 通过。包含默认收起、手动选择跨完成状态保留、单条／分组交互、停止、失败、审批、重启和自适应布局。1080px／390px 均无横向溢出；截图 activity-ui-04/chat-input-output.png。 | 通过 |
| 确认后真实执行 | 实际 win-unpacked/Scodex.exe、隔离项目和 deterministic loopback 模型；node tests/process-execution-ui.cjs <候选 EXE> --json，11／11 通过。覆盖初始计划只读、点击确认、实际命令写入、回读验证、限定步骤、重复确认防重放和再次启动不重跑。原始中文输入保持可复核。 | 通过 |
| 正式目录与快捷方式 | 正式目录 1,608 文件／3,362,127,632 字节与逐文件清单相符。桌面和开始菜单入口属性、哈希已回读，并从桌面真实启动：版本 1.3.230、资料路径和项目不变、设置可打开、现有聊天可返回、键盘输入可用、正常退出。 | 通过 |
| 1.3.229 回退 | 按原正式清单逐项回读 1,608 个文件、3,362,127,637 字节、SHA-256；无缺失或差异。models 三文件与本地 profile 配置保留。 | 通过 |
| 附加目录／Skill 回归 | 候选程序运行 tests/skill-folder-source-ui.cjs；到“仅对话权限拖入时显示禁止提示”断言失败，之前日志记录的 13 个检查已通过。未观察到该断言所期待的遮罩；是否为真实桌面拖动和测试合成事件差异尚不能判定，未把此项记为通过。 | 尚未完成验证 |

正式 UI 记录 shortcut-1.3.230-verified.json；完整入口进程已正常退出。本机模型夹具只替代模型回答，真实 Electron、工具、文件和正式资料路径入口均按各自范围验收；不据此推断线上模型或计费。

初次完整 App Server 批测指向不存在的 ../bin/codex.exe 后即停止；其后已核实并使用 Codex CLI 0.163.0-alpha.10.2，最终 68 项结果有效。正式目录清单、回退清单、快捷方式前后哈希和其它原始记录均留在 D:/cx/Scodex/release/verification/activity-folding-20261221。

清理状态：本轮自动审批策略拒绝了删除本次生成的隔离 UI 测试资料和过期测试脚本快照这一清理命令。没有文件被删除或移动；未用其他工具重试。其余正式程序、桌面／开始菜单链接和用户资料均不受影响。待手动处理的准确对象仅为：

- D:/cx/Scodex/release/verification/activity-folding-20261221/activity-ui/fixture-46719be0-f78c-4e3f-b2f1-3b263de157bc
- D:/cx/Scodex/release/verification/activity-folding-20261221/activity-ui/fixture-d802c4b2-61bf-45a3-826a-0287e2d69a7f
- D:/cx/Scodex/release/verification/activity-folding-20261221/activity-ui-02/fixture-926d6064-f49d-4dcf-a9d7-f1ae2c1fe970
- D:/cx/Scodex/release/verification/activity-folding-20261221/activity-ui-03/fixture-fdcb2193-690a-4ace-88fa-0d877b8af279
- D:/cx/Scodex/release/verification/activity-folding-20261221/activity-ui-04/fixture-1c5e38ec-832c-4759-82d1-ec1e71c8ce3c
- D:/cx/Scodex/release/verification/activity-folding-20261221/activity-ui-test-before-selector-fix.cjs

以上目录均由本次界面测试创建，在相应应用正常退出后仍留在隔离证据目录；报告和截图已另外保存。手动处理前按上述逐项确认路径，并在退出状态下删除这些精确对象。

证据根：D:/cx/Scodex/release/verification/activity-folding-20261221。
<a id="formal-1-3-229-20261221"></a>
## 1.3.229 正式入口和资料复核（2026-12-21）

**验收对象：** Windows x64 正式目录 `D:/cx/Scodex-latest-release/Scodex-Workbench-1.3.229`。候选程序版本 1.3.229，打包 Electron 45.0.0；真实入口为桌面 `Scodex工作台.lnk`。程序组件、快捷方式及资料证据集中见[项目交接](HANDOFF.md#formal-1-3-229-20261221)。

| 验收对象 | 实际方法、预期与结果 | 状态 |
| --- | --- | --- |
| 1.3.229 过程界面 | `candidate-ui-1.3.229/process-r5/acceptance.json`：回执状态 passed、11 项通过，包含确认方案后写入回读、完成与停止状态、默认折叠及展开查看。 | 通过 |
| 1.3.229 活动记录界面 | `candidate-ui-1.3.229/activity-r24/skill-activity-ui.json`：9 项通过，包含一行摘要、原始输出默认隐藏、手动展开、重启、权限与窄窗口。回环模型和隔离资料条件见回执。 | 通过 |
| 候选附件桌面 | `candidate-ui-1.3.229/skill-folder-ui.log`：实际便携程序桌面流程退出 0。 | 通过 |
| 部署输入和组件完整性 | `formal-1.3.229.json`：1,604 个候选组件与正式目录逐文件大小／SHA-256 匹配；另 3 个模型文件及本机资料配置与旧正式目录匹配。正式目录总计 1,608 文件／3,362,127,637 字节。真实启动后再次按清单复核，0 个差异。 | 通过 |
| 桌面和开始菜单快捷方式 | `shortcuts-final.json`：两处目标、工作目录、参数和图标均指向正式 1.3.229 与同一资料目录；`shortcuts-before/` 保存切换前原始链接副本。实际 UI 从桌面入口启动；开始菜单入口以一致属性回读，未重复启动第二个实例。 | 通过 |
| 实际桌面入口 UI | `verify-shortcut.cjs` 启动实际桌面快捷方式并用回环 DevTools 检查：版本 1.3.229、现用资料路径、原活动项目、非空且可输入界面；打开设置、返回原聊天并聚焦输入框；正常退出。4 项检查通过，Node 退出 0；无消息提交、无模型推理、无残留进程。 | 通过 |
| 用户资料基线与退出回读 | `user-data-recheck.json`。旧 11 文件快照在 10:19（+08:00），已不足以代表启动前状态。模型连接、用量、权限审计和设置文件的最后写入时间均早于 13:24 验收启动，保留其较新数据。聊天结构比旧快照多 4 条 10:53／10:56（+08:00）消息，无删除或已有消息记录变化；本轮未提交消息。聊天文件在正常退出时重写，应用启动记录更新为 1.3.229。 | 数据保留通过；聊天元数据前后精确归因受旧快照时间限制 |

### 过程记录与适用范围

- 首次部署计数脚本把候选包内部名称含 `models` 的路径误排除，报告了计数器 `package-count`；对候选组件的逐项哈希比较无内容差异。将排除范围收紧为正式根目录下新增的 3 个模型和资料配置后，1604 个包文件、4 个保留文件与最终 1608 项清单全部通过。
- 旧正式目录在部署前按 `upstream-sync-20261221/formal-1.3.228.json` 逐项核对，1,608／1,608 匹配、0 差异；作为 1.3.229 的直接程序回退保留。
- 实际入口验收只打开已有聊天并验证导航与焦点；提交模型请求的路径未执行。候选功能验收使用隔离资料和回环模型替身，不能外推为线上模型或随附 Qwen 长规则推理通过。

<a id="upstream-sync-20261221"></a>
## 上游最新源码、正式程序与唯一入口同步（2026-12-21）

**最终验收状态：本轮修复、完整包、正式目录与实际快捷入口通过；环境跳过和未重跑推理单独列出。** 验收对象为 7d2d44a0bff70ba7dff63cb18f257e1a2dfb56be 加本机最小执行证据修复，应用 1.3.228、Electron 45.0.0、Node v24.17.0，真实 Windows x64。源码映射、组件、资料、回退及整理策略统一见[项目交接](HANDOFF.md#upstream-sync-20261221)。下列结果不覆盖历史章节中的其他代码或推理版本。

| 验收对象 | 实际方法、预期与结果 | 状态 |
| --- | --- | --- |
| 原缺陷复现及定向回归 | repair-red.log：修改前 3 项中 2 失败／1 通过，复现成功命令仍被写入门槛拒绝。修复后 repair-focused-verified.log 为 10 通过／0 失败／0 跳过，含真实 App Server、两个引擎的纯执行正反向、原修改任务、目标完成、取消／未结束／重放等边界。中间测试定义的 ESM require 错误已修正，repair-focused.log 不作为最终通过证据。 | 通过 |
| 全量模块 | dist-public-portable-repair.log 汇总 1,638 项：1,630 通过、0 失败、8 跳过。后续仅修改独立桌面测试的 DPR 浮点比较，全部模块输入源码哈希保持，因此续行发行复用本次有效模块结果。 | 覆盖范围内通过，8 项跳过 |
| 源码真实 Electron UI | continuation-source-desktop.log：15 个场景组通过并退出 0，包含自动读取两级规则和 Skill、精确／同名／缺失技能、真实测试命令、只读不记账、独立验证记录、临时目录、正文不跨轮回传、中文说明、权限、停止与重开。模型为确定性 127.0.0.1 替身，实际 Electron、IPC、文件、命令与持久化。 | 通过 |
| 浮点断言修正 | 先保留实际 DPR=1.0000000298 的失败日志。新断言仅接纳有限且距 1 小于 0.000001 的 DPR；3 个近 1 值接受，5 个缩放／非法值拒绝。视口 960×752、scale=1、卡片方形与底部对齐及无横向溢出继续严格核对，后续三轮 UI 通过。 | 通过 |
| 捕获组件、渲染构建、完整便携打包 | release-continuation.json 五阶段全部退出 0；捕获助手真实编译，渲染构建 1,969 模块，electron-builder 生成 254,910,496 字节便携 EXE。前端大 chunk 与包元数据提示保持原工具链，未称为功能故障或优化收益。 | 通过 |
| 便携 EXE 真实 UI | continuation-packaged-desktop.log：实际 Scodex-Workbench-1.3.228-x64.exe 内置界面执行同一 15 场景组，退出 0；重开后正文、操作、耗时与标签保持。 | 通过 |
| 包内及正式组件 | package-1.3.228.json 核对完整 1,604 发行文件、Electron 必需资源、3 个 ASAR 解包文件及 Canvas 原生模块；6 个修复源码在 ASAR 内原文字节与工作区 SHA-256 一致。formal-1.3.228.json 核对 1,604+3 模型+1 本机配置，共 1,608 文件／3,362,126,983 字节；清理后全部 SHA-256 再次不变。 | 通过 |
| 正式目录隔离功能 | formal-installed-desktop.json／log：从正式路径 Scodex.exe 启动隔离资料，15 场景组通过，退出 0；截图 formal-attachment-ui.png 已实际查看，中文与附件卡片布局可读，无横向溢出。仅隔离模型为回环替身。 | 通过 |
| 原资料直接启动与桌面启动 | formal-direct-startup-verified.json、formal-shortcut-startup-verified.json：直接 EXE 不带资料参数和实际桌面 .lnk 两种路径分别核对进程 EXE／命令行、版本 1.3.228、原资料路径与原项目、非空白且可输入；实际打开中文设置、返回原聊天并聚焦输入框，正常退出。首个脚本选择器转义失败另存 formal-direct-startup.json，不混为程序失败。 | 通过 |
| 清理后正式入口 | formal-shortcut-startup-verified-after-cleanup.json：旧 .215 活动路径移出后，再从实际唯一桌面 .lnk 启动，版本、原资料、设置／返回／焦点及正常退出四组检查再次通过。 | 通过 |
| 用户资料 | user-data-final.json：11 个关键持久文件中 10 个原字节不变，包含 conversations.json、model-connection.json、settings.json；仅启动记录的 time／version／pid 正常更新，结构不变。没有发送原聊天、修改模型配置或使用线上密钥。 | 通过 |
| 随附本地模型保留 | local-model-preserved.json：3 个模型组件逐文件流式 SHA-256 与 .215 基线一致；正式目录原运行组件和权重可被既有加载器发现。没有启动推理；此项不是本地长规则或外部服务推理验收。 | 完整性与发现通过，推理未重跑 |
| 回退、入口与整理 | rollback-1.3.215.json 完整 1,608 文件／3,615,123,475 字节在准备及最终核对相同；shortcuts-formal-final.json 在 5 个活动根内仅 1 个 Scodex 入口。cleanup-formal-old.json 的旧 .215 目录在安全路径逐文件校验后移动隔离；临时参数探针 3 文件移动后哈希一致。最终没有本轮遗留的 Scodex／模型进程或相关自启动引用。 | 通过；未物理删除 |
| 源码、差异与文档 | final-verification-repair.json：11 个修复文件哈希／语法／UTF-8 无 BOM 核对通过；跟踪差异恰为上述 11 文件、2 份交接和用户 AGENTS.md。生成许可证内容与 HEAD 完全相同，恢复检出 CRLF，未留下无关差异。两份交接历史后续原文保留，链接、编码与差异最终核对。 | 通过 |

### 不计入通过的范围与恢复条件

- 8 项模块跳过：6 项 MXC／PSEC 原生隔离用例因宿主不支持 Windows ProcessContainer，2 项旧 CLI 启动器用例因没有 SCODEX_LEGACY_ROOT。匹配宿主或明确旧 CLI 根后仅补验对应项。它们不改变已完成的本次技能执行与桌面入口证据，但不得外推隔离能力验证结论。
- 真实线上模型与随附本机模型的长规则推理没有在本轮重跑。历史本地推理超时／已验收结论按其原代码与条件限定，不用确定性回环验收替代，也未调用前文给出的线上密钥。
- 物理删除先前被平台策略拒绝，本轮没有换工具重试；旧源码、旧程序与临时探针按清单移入 D:/cx/Scodex/手动删除，空间未释放。该隔离状态不阻断已验收的唯一正式入口；如用户需要释放空间，按已核验清单手动处理，不删除完整 .215 回退及必要证据。
- 两份交接只描述本机实施，未提交、推送仓库或创建标签。远端 main 在最终只读核对仍为 7d2d44a0bff70ba7dff63cb18f257e1a2dfb56be；本地 11 文件修复是经授权、已入正式程序但尚未上传的差异。

证据根：D:/cx/Scodex/release/verification/upstream-sync-20261221。续行发行的输入、阶段起止与退出码见 release-continuation.json；最后全量正式文件／回退校验与源码映射见 final-verification-repair.json。历史初次失败与修复中间日志全部保留，最终结论以本节所列通过记录为准。

<a id="source-sync-1-3-228-20261220"></a>
## 1.3.228 电脑端完整源码上传验收（2026-12-20）

验收对象为本次固定的 824 文件源码集合，应用、锁文件及锁文件根包版本均为 `1.3.228`。执行环境为 Windows x64、Node.js `v24.11.0`，独立工作树通过目录链接读取已有依赖。项目范围见[项目交接](HANDOFF.md#source-sync-1-3-228-20261220)。

| 项目 | 实际方法与结果 |
| --- | --- |
| 输入固定 | 逐文件记录路径、大小和 SHA-256，复制后回读原目录和副本，固定时没有发现并发变化。 |
| 模块复测 | `node --test --test-reporter=tap --test-concurrency=4` 运行下列 34 个文件，共 288 项通过、0 失败、0 跳过，退出码 0。原始 TAP SHA-256 为 `4ff343bd73a0a58a035a36efba627cee74cb214ad4818fc4740401bd93e91ee1`，日志留存本机。 |
| 语法检查 | esbuild `0.28.2` 对 755 个 JavaScript、JSX 和 CSS 文件执行内存语法转换，全部通过。 |
| 公开内容 | 819 个可按 UTF-8 读取的文本文件经模式扫描。新出现的凭据模式经复核均为测试夹具或占位值。两份公开交接的本机证据保留方式见项目交接。 |
| 上传验证 | 推送完成后以目标 `main` 的实际提交获取完整文件树，逐文件核对路径、模式、大小和 SHA-256。校验回执保留在本机。 |

本次模块覆盖外观、附件与意图、上下文统计、交付证据、学习生成、模型设置与传输、协作、设置存储、Skill、权限副作用、规则加载、路径与重试。模块文件清单如下。

```text
appearance-typography, chat-attachment-intent, chat-task-intent, chat-videos,
context-accounting, delivery-report, delivery, learning-skill-generation,
model-card-draft, model-diagnostics, model-readability, model-setup,
model-system-transport, question-drafts, quick-collaboration,
reference-application, research-project, role-collaboration,
settings-entry-inventory, settings-store, skill-invocation, skill-package,
skill-registry, tool-effects, turn-execution, instruction-context,
scodex-root, retry-completion, settings, skill-catalog, skill-request,
chat-policy, context-compaction, architecture-routing
```

上述名称对应 `tests/<名称>.test.mjs`。本次结果覆盖固定的源码输入，历史候选和界面验收继续按各自记录适用。本次源码上传的验收范围为文件同步、公开内容检查、所列模块与语法检查。从零构建、最新源码的完整 Electron 界面与真实服务仍需相应环境另行验收。

同步期间本地两份核心交接新增正式替换记录，已按相同公开化规则补入当前源码快照。模块和语法结果继续对应同一组程序源码输入。

<a id="context-settings-20261220"></a>
## 上下文面板与配置执行联动（2026-12-20）

验收对象为源码 1.3.227、隔离 Electron 入口和隔离资料。正式程序未在本轮重新替换。验收证据集中在[项目交接](HANDOFF.md#context-settings-20261220)和本节。

| 验收对象 | 实际入口与输入 | 实际结果与证据 | 状态 |
| --- | --- | --- | --- |
| 上下文分类与旧消息兼容 | node --test，本轮定向文件 | 六分类求和、工具目录只计一次、未知来源归入其他、元数据往返和旧消息保留通过。 | 通过 |
| 缓存与限流 | node --test，本轮定向文件 | 加权缓存率、调用去重、服务/模型隔离、缺失值未知、零余量保留和最早过期时间通过。 | 通过 |
| 网页搜索四档 | node --test，模型适配与浏览器限制用例 | Responses 原生搜索、来源引用、缓存/索引/实时/禁用区分，以及非 Responses API 仅实时浏览器搜索通过。 | 通过 |
| 设置配置三项能力 | 隔离 Electron，设置 → 配置，窗口句柄 19073184 | 重开配置页后网页搜索为“实时”、输出详细程度为“高”、推理摘要为“详细”。保存状态和协议降级文案在代码与定向测试中通过。 | 通过 |
| 上下文圆环与详情面板 | 隔离 Electron，聊天底部 8% 圆环 | 面板实际显示请求估算、近 24 小时 91% 加权缓存命中率、1/2 缓存明细、限流不可读和三项“服务未提供”状态。点击、刷新、Esc 和外部点击均完成。 | 通过 |
| 本次请求六分类的实际旧记录 | 同一隔离 Electron 的历史消息 | 当前历史消息没有保存分类估算，面板按兼容规则提示重新发送后记录来源。该限制与旧消息可读行为已由实现和测试覆盖。 | 限制 |
| 渲染构建 | npm run build -- --outDir release/context-settings-20261220/renderer-build | Vite 7.3.7 转换 1,968 个模块并成功输出隔离渲染目录。 | 通过 |
| 定向测试 | release/context-settings-20261220/focused-tests.log | 85 项通过、0 失败、0 跳过。 | 通过 |

### 实际 UI 记录

ui-acceptance.md（本机留存）记录了入口、隔离资料、设置回读、圆环内容和交互终态。该记录来自真实 Electron 窗口的 AX 状态和截图观察，不以静态测试替代 UI 操作。

### 未覆盖与限制

- 真实外部模型、供应商限流头、订阅额度、搜索内容质量和计费没有在本轮验证。
- 本轮没有重新替换正式安装程序，当前证据只适用于源码和隔离 Electron 入口。
- 历史消息没有分类元数据时不会伪造六分类，重新发送后的新请求才会记录可识别来源。
- 隔离配置检查区仍显示无法启动 Codex CLI，该诊断问题未在本轮修复。
- findPlanProposal(messages = []) 的兼容修复已随源码回归，未单独扩展正式安装验收。
- 前两次隔离运行资料已移入手动删除（本机留存），移动前后文件数和字节数逐项相等，清理回执见cleanup.json（本机留存）。最新验收资料保留在本目录。

### 四通道与任务路由设置续核（2026-12-20）

| 验收对象 | 实际入口与输入 | 实际结果与证据 | 状态 |
| --- | --- | --- | --- |
| 路由设置接入和协议隔离 | `src/components/model-center/Routing.jsx`、`src/components/architecture-routing-settings.jsx`；主、子、顾问及协作／工具语义 | 用途标记统一复用“默认”及三种任务标签，进入现有“选路与协作”页；每个槽位独立保存协议和用途标记，协作／工具继承本轮所选槽位的工具协议。 | 代码审查通过 |
| 路由、模型连接与上下文回归 | `node --test tests/architecture-routing.test.mjs tests/context-accounting.test.mjs tests/context-tool-router.test.mjs tests/model-api-channel.test.mjs tests/model-connection.test.mjs tests/model-center.test.mjs` | 复跑 102 项通过、0 失败、0 跳过。覆盖六个模型槽位的三种 API 协议、角色凭据、路由优先级、上下文分类与持久化。复跑日志（本机留存） | 通过 |
| 隔离渲染构建 | `npm exec -- vite build --outDir release/route-settings-20261220/renderer-build` | Vite 7.3.7 复跑完成 1,969 个模块转换并成功输出渲染资源。复跑日志（本机留存）。构建不作为实际 Electron 界面验收。 | 构建通过 |
| 实际 Electron 界面 | 同源源码 Electron 1.3.227，`http://127.0.0.1:4178/`，隔离 profile `release/route-settings-20261220/live-ui-20261220/profile` | 打开“模型与连接”，输入用户提供的 `https://gateway.example` 和模型 ID `6.2Sol`，一次点击“试发并使用”。程序返回“访问网络地址已被当前权限策略拒绝：当前网络规则未允许此地址。”随后取消未保存表单。界面回读无新连接、新聊天默认模型未设置、自动选路未启用；未取得成功模型响应或配置保存回执。隔离 UI 阻塞回执（本机留存） | 阻塞 |
| 授权后续验检查 | 同一隔离 profile；Computer Use `list_apps` 与 `list_windows` | 用户已授权仅允许 `gateway.example` 并继续一次试发。检查时只发现正式安装版 Scodex 窗口，未发现可操作的隔离源码窗口；隔离 profile 对应 4 个 Electron 进程仍在运行。未改网络设置、未输入 API 密钥、未再次发起请求。详见窗口检查回执（本机留存）。 | 阻塞 |
| 用户要求继续后的复核 | Computer Use `list_apps` 与 `list_windows`，隔离 Electron 命令行只读核对 | 再次只发现正式安装版窗口；4 个隔离 Electron 进程仍在。没有使用新启动方式、没有触碰正式窗口或隔离配置，也没有发起试发。需用户恢复现有隔离源码窗口后续做。 | 阻塞 |
| 授权后单次试发（2026-12-20） | 同源源码 Electron 1.3.227；隔离 profile release/route-settings-20261220/live-ui-20261220/profile | 配置页回读 networkAccess=true、networkDomains=["gateway.example"]、allowLocalBinding=false。模型页填入 https://gateway.example、Chat Completions、6.2sol 和用户提供的密钥，只点击一次“试发并使用”；权限审计于 2026-12-20T10:46:03.723Z 记录模型连接测试 network/allow；界面返回 HTTP 404，状态“接口或模型未找到”，提示核对服务地址、API 协议和模型标识。未点“获取模型”、未重试、未保存连接；试发错误状态仍显示，密钥字段保持遮罩；正式窗口未使用。四个通道未应用到此连接。详见授权续验回执（本机留存）。 | 阻塞 |

| 新参数回到隔离表单的尝试（2026-12-20） | 同源源码 Electron 1.3.227；Computer Use 现有 Chrome 窗口 | 用户补充 `https://gateway.example/v1` 与模型 `6.2Sol`。激活窗口时 Computer Use 无法验证当前浏览器 URL，按安全策略停止。未改表单草稿、未输入或读取密钥、未发起联网请求，也未触及正式窗口。第二次试发授权仍未明确。 | 阻塞 |
<a id="process-execution-1-3-228-tests"></a>
## 过程展示与确认实施 1.3.228（2026-12-20）

验收对象为 Windows x64 1.3.228.0 候选实际程序（本机留存）。环境为 Windows 10.0.26300、Electron 45.0.0、测试驱动 Node v24.11.0，使用隔离用户数据与工作区。验收通过真实 Electron、IPC、命令和文件走通。模型返回由 127.0.0.1 的确定性测试端点提供。目标、九步映射和正式入口边界见[项目交接](HANDOFF.md#process-execution-1-3-228)。

| 验收对象 | 实际入口与输入 | 实际结果与证据 | 状态 |
| --- | --- | --- | --- |
| 修前复现 | 原始中文方案与确认，查询后恢复，成功只读命令 | 意图修前（本机留存）、承接修前（本机留存）。旧 App Server 引擎（本机留存）未拒绝只产生查询证据的实施交付，新增回归如期失败 | 已记录 |
| 最终定向回归 | Node test，15 个文件，涵盖意图、承接、运行器、证据、交付、持久化与布局边界 | 最终回执（本机留存）为 248 通过、0 失败、0 跳过。命令证据关联（本机留存）及中文文件持久化（本机留存）留作定点记录 | 通过 |
| 原生协议候选界面 | 实际 EXE。原始中文确认、按钮实施、查询后只确认第 1 步、停止接续、重复确认与重开 | 原生验收（本机留存） 11 项通过，四次进程退出码均为 0。确认后实际写入并回读，重复确认和中断接续无重复写入。审批允许与拒绝、真实只读阻断均按权限生效 | 通过 |
| 兼容 JSON 候选界面 | 同一 EXE，走兼容 JSON 请求与结果路径，重复原生验收场景 | 兼容验收（本机留存） 11 项通过，四次进程退出码均为 0。实际文件回读、过程布局及重开结果均通过 | 通过 |
| 过程布局与旧会话 | 两种协议的实际窗口。运行、完成、停止三态。浅深主题、三个视口，菜单缩放 100%、120%、150%，键盘折叠，真实旧会话副本查看、改名和重开 | 完成截图（本机留存）与停止截图（本机留存）。三态默认逐行展开、无左侧竖线与缩进，完成态过程行与“方案交付”标题左边界差 0 像素。正文复制内容与过程分开，权限与提问入口在折叠外。旧会话正文哈希未变 | 通过 |
| 独立 Codex App Server | 直接启动真实 App Server 运行 6 个定向用例。包括 `echo READ_ONLY_PROBE` 执行成功但无实施改动 | 独立引擎回执（本机留存） 6 项通过，覆盖只读命令不计实施、实际写入与核对、遗漏验证、审批拒绝、后台操作证据和 AGENTS.md 指令加载 | 通过 |
| Windows x64 构建与安装包内容 | Vite 前端构建、桌面捕获组件、NSIS、候选程序及 ASAR。安装包只解包检查 | 构建回执（本机留存）核对版本、资源、可执行文件和正式程序保护哈希。前端 1,969 模块，保留大 chunk 提示。解包回执（本机留存）的 1,604 个文件逐一 SHA-256 一致，无缺失、额外项或差异 | 通过，仅限候选及包内容 |
| 测试与构建残留 | 两个候选隔离夹具、失败构建目录及解包副本 | 候选回执确认夹具已清理。整理回执（本机留存）确认两份临时目录移至项目“手动删除”，原路径不存在，移动前后的文件数与大小一致 | 通过 |

候选界面和独立引擎分开统计。历史标记为 App Server 的 候选 UI 回执（本机留存）及源码 UI 回执（本机留存）使用的开关未切换当前桌面发送入口，均重复走 `runTaskRequest` → `runStandaloneTask`，不用于证明 App Server 桌面接入。`tests/process-execution-ui.cjs` 已拒绝误用 `--app-server`，参数误用验证退出码为 1。

此前取消态专项（本机留存）为 6 项通过。补跑失败回执（本机留存）的首次点击未发出请求，未进入布局断言，不作为布局失败结论。早期首次综合（本机留存）的 3 项失败分别涉及英文旧断言、构建命令分类、核对文件证据识别。随后通过字段专项（本机留存）、交付专项（本机留存）及中期综合回归（本机留存）复核。上述早期结果不代替最终候选回执。

候选阶段边界与补验条件。复制检查使用隔离的渲染端剪贴板接收器，系统剪贴板未改。旧会话使用实际记录副本，原记录未改，旧内容未发给模型。真实网关、账号、计费及模型内容质量尚未验证，有对应服务和测试授权时单独复测。该候选记录形成时安装器尚未运行，正式版 1.3.227.0 的 EXE 和 app.asar 与基线哈希相同。正式替换及正式 EXE 隔离界面验收见下一节。

<a id="formal-replacement-1-3-228-tests"></a>
## 1.3.228 正式替换与隔离界面验收（2026-12-20）

验收对象为 Windows x64 正式 EXE 1.3.228.0。安装入口为本机候选安装包，安装目标为 <正式安装目录>。验收环境为 Windows 10.0.26300、Electron 45.0.0，测试驱动为 Node.js 24.11.0。界面使用隔离 profile、隔离工作区和 127.0.0.1 确定性回环服务。

| 验收对象 | 实际入口与输入 | 预期 | 实际与证据 | 状态 |
| --- | --- | --- | --- | --- |
| 正式安装 | Scodex-Workbench-Setup-1.3.228-x64.exe，安装目标为正式目录 | 版本、组件、卸载登记与正式路径一致 | 安装器退出码为 0。候选安装包 SHA-256 为 8ff022279eebc7c031a47e8e9efbedb8b7ffb22d9d375e8baf9ab948af57825b。正式 EXE 为 1.3.228.0，卸载登记版本为 1.3.228。见安装回执（本机留存）和完整性回执（本机留存）。 | 通过 |
| 正式组件 | 正式安装目录与候选 win-unpacked | 候选组件逐项与正式安装内容一致 | 1,604 个候选文件全部匹配，缺失 0 项，哈希差异 0 项。正式目录共 1,606 个文件和 191 个目录，另外两个文件为安装器生成的卸载程序及图标。见组件回执（本机留存）。 | 通过 |
| 回退副本 | 替换前 1.3.227.0 正式目录副本 | 回退副本与替换前正式版逐文件一致 | 1,604 个文件、191 个目录和 917,443,162 字节。逐文件哈希不匹配 0 项，树摘要为 5dccc50b07f3b8477977b077a166c71ee47f601b19ed7a1aa5ece727ebeef8c3。见回退核验（本机留存）。 | 通过 |
| 原生协议正式界面 | 正式 EXE，独立 profile 与 workspace，127.0.0.1 回环服务 | 确认方案后实际写入和回读，过程逐行展开，停止、继续、折叠与交付状态正确 | 最新复验 11 项全部通过，进程退出码均为 0，隔离夹具已清理。含确认后实际命令写入、查询后承接、重复确认不重放、旧会话复制、停止后接续、键盘回答、命令审批、普通问答和可视化错误恢复。完成态截图将视图定位到展开的过程区，见原生回执（本机留存）、逐行展开截图（本机留存）和停止态截图（本机留存）。 | 通过 |
| JSON 兼容协议正式界面 | 正式 EXE，独立 profile 与 workspace，JSON 兼容回环服务 | 核对兼容协议下的任务授权、过程展示、状态恢复和安全边界 | 最新复验 11 项全部通过，进程退出码均为 0，隔离夹具已清理。见JSON 回执（本机留存）和逐行展开截图（本机留存）。 | 通过 |
| 唯一快捷方式 | 桌面 Scodex 快捷方式及用户开始菜单链接 | 保留一条有效 Scodex 产品入口且目标指向正式 EXE | 桌面快捷方式目标指向正式 EXE。候选目录的开始菜单链接及之后两条重新出现的副本均已归档，三份归档哈希与各自原链接一致。最后一条移入归档后等待 10 秒复查，活动 Scodex 产品快捷方式仍为 1 条。独立 Electron 开发快捷方式保持原样。当前安装脚本包含开始菜单创建宏，后续重装可能重新生成副本。见快捷方式回执（本机留存）。 | 通过 |
| 用户资料 | <用户目录>\AppData\Roaming\scodex-workbench | 安装与隔离测试不改变正式用户资料 | 替换前后均为 4,288 个文件和 449,218,846 字节。按原始 Windows 相对路径口径复算，完整树 SHA-256 相同。两个 UI 夹具使用独立临时 profile 并在结束时清理。见资料核验（本机留存）。 | 通过 |

候选预检曾把 Windows 路径分隔符不一致误算成 1,593 项差异。回读两边全部文件并逐项比较 SHA-256 后，修正为 7 项，分类为 3 个变更、2 个正式版独有和 2 个候选版独有。安装完成后又确认 1,604 个候选文件全部逐项匹配正式目录。纠正记录见替换前基线（本机留存）。

界面截图视口为 1420 × 960。验收入口会先滚动到展开的过程区，再保存截图。两种协议下过程均默认展开，含 4 条操作行，过程左边界与“方案交付”对齐，差值为 0 像素且无左侧竖线。截图核对的是完整真实中文行与文件读写记录。正式程序由隔离测试直接启动，桌面快捷方式目标已回读但测试没有经该快捷方式打开默认用户资料。本轮未覆盖真实外部网关和模型内容质量，回环服务仅用于验证 UI、IPC、权限和文件流程。

<a id="formal-replacement-1-3-227-tests"></a>
## 1.3.227 正式替换与隔离界面验收（2026-12-20）

本节记录 1.3.227.0 候选与正式入口的实际验收，项目交接记录版本、回滚和入口决策。

| 验收对象 | 实际入口与输入 | 预期 | 实际与证据 | 状态 |
| --- | --- | --- | --- | --- |
| 候选隔离界面 | `candidate/win-unpacked/Scodex工作台.exe`、独立 profile、独立 workspace、本机 `127.0.0.1` 回环模型 | 兼容 JSON 纠正不执行不可信草稿，断线保存可接续，重开不自动重发或重放工具 | 三项检查通过，模型请求总数为 5，读取操作成功次数为 1，禁止写入文件未创建。见候选回执（本机留存）和候选截图（本机留存）。 | 通过 |
| 正式安装包 | `Scodex-Workbench-Setup-1.3.227-x64.exe`，目标为正式安装目录 | 安装后版本、组件、卸载登记和入口正确 | 安装第一次数组参数调用退出 0 但目标路径异常，已回滚。第二次以单个完整参数调用退出 0。正式 EXE 为 `1.3.227.0`，正式目录 1,604 个文件、191 个目录，候选 1,602 个程序文件全部匹配，差异仅为安装器生成的两个卸载组件。见安装回执（本机留存）和完整性回执（本机留存）。 | 通过 |
| 正式隔离界面 | 正式 `Scodex工作台.exe`、独立 profile、独立 workspace、本机 `127.0.0.1` 回环模型 | 正式程序集成后仍通过三项兼容 JSON 和接续场景 | 三项检查通过，内容、请求序列、已确认读取和未创建禁止文件均与候选规则一致。见正式回执（本机留存）和正式截图（本机留存）。 | 通过 |
| 正式入口 | 开始菜单快捷方式、正式 EXE、Windows x64 窗口 | 快捷方式和卸载登记指向唯一正式目录，实际窗口从正式归档加载 | 桌面和开始菜单快捷方式均指向 `<正式安装目录>\Scodex工作台.exe`，卸载登记为 `Scodex工作台 1.3.227`。窗口根路径为正式目录内的 `resources/app.asar/dist/index.html`，窗口关闭后系统窗口清单不再显示 Scodex。见入口回执（本机留存）。 | 通过 |
| 回滚副本 | 替换前正式目录 1.3.226.0 | 能逐文件恢复上一正式版 | `rollback-current-1.3.226` 共 1,603 个文件和 191 个目录，和替换前基线逐文件 SHA-256、大小及目录数一致。见替换前基线（本机留存）。 | 通过 |
| 用户资料边界 | `<用户目录>\AppData\Roaming\scodex-workbench` | 安装更新不删除或覆盖资料 | 安装器目标与用户资料路径分离，本轮未执行资料删除或覆盖。未重做安装前后 AppData 全量哈希，运行期间缓存和会话文件可能变化，不能把本轮资料快照写成安装前后不变。见完整性回执（本机留存）。 | 限制 |

### 本轮验收限制

- 两份界面回执使用 `127.0.0.1` 回环模型替代外部服务，未验证真实网关内容质量、计费或外部账号分支。
- 旧版选择器、触控和与 ChatGPT 的全量逐项视觉一致性不属于本轮 1.3.227 隔离场景，沿用历史交接中的边界。
- 正式窗口已正常关闭。系统窗口清单已无 Scodex，后台 Electron 子进程随后自然退出，未强制终止。
- 三个失败迭代留下的合成隔离目录已从 `%TEMP%` 移入手动删除（本机留存），逐目录核对文件数和字节数一致，原路径不存在。见清理回执（本机留存）。

<a id="composer-learning-225-tests"></a>
## 输入、加号菜单与项目学习 1.3.225 → 1.3.226（2026-12-19）

基线验收中，旧正式 1.3.225.0 的安装清单与回滚核验无差异。隔离资料下原学习设置 6 项、输入优化 9 项和选模键盘 3 项通过，但旧正式版的完整选模失败，选择顾问模型后仍请求旧子模型，当前源码候选同组 6 项通过，差异集中在重试选模逻辑。该修正已随 1.3.226 发布，本节下方记录正式版本的回归与入口验收。


2026-12-20 最终验收检查点。正式 1.3.226.0 的安装完整性、桌面与开始菜单入口、输入及加号菜单、模型路由、项目学习和资料保护均已按隔离条件验收。学习手动链路 8 项通过，自动调度检查 6 项通过，其中缺少本机模型时按设计跳过生成并保留来源。全量测试有 1 项临时目录清理 EBUSY，隔离复测通过。真实外部模型生成未覆盖；安装恢复与临时夹具状态见下方验收记录。



### 1.3.226 正式验收明细

| 验收对象 | 实际入口与输入 | 预期 | 实际与证据 | 状态 |
| --- | --- | --- | --- | --- |
| 安装包与正式目录 | `Scodex-Workbench-Setup-1.3.226-x64.exe`，正式安装目录 | 版本、完整文件集与安装器登记一致，保留可用回滚副本 | 安装包 SHA-256 `0030d6db8a8379ded0a383f0809f2b239234ee3b34806f6eb44fbaa887715eee`。1,603 文件、191 目录，候选 1,601 项匹配，另有安装器生成文件。回滚 1.3.225 的 1,603 文件与 191 目录核对一致并隔离启动通过。见完整性（本机留存）、回滚完整性（本机留存）、回滚启动（本机留存）。 | 通过 |
| 正式入口、快捷方式与登记 | 正式 EXE、桌面快捷方式、开始菜单快捷方式、安装器缓存 | 所有入口指向唯一正式目录且能完成实际操作 | 版本 1.3.226。EXE SHA-256 `3243cb5c28ade54cb5d4b3c8c2bbf2c0bee873943c89199ed786a5cfec36a8ba`，`app.asar` SHA-256 `1eb3e222b369db2145d5ba59b2727b10dbd4db14e98deea53955fc2310290013`。快捷方式均指向正式 EXE，卸载登记 1 项，缓存与安装包哈希一致。桌面及开始菜单各完成隔离启动、实际发送和回环响应。见入口复核（本机留存）、桌面入口（本机留存）、开始菜单入口（本机留存）。 | 通过 |
| 输入与加号菜单 | 正式 EXE、隔离资料，含键盘、中文输入法与不同视口 | 输入、发送、菜单呈现和焦点行为稳定 | 正式界面布局与输入 18 项通过，覆盖多种视口、主题、缩放、中文输入和发送。正式 composer 回归另验证工具菜单、文件与文件夹入口、文件夹附件、嵌套搜索及 8 项斜杠命令，见正式 composer 回归（本机留存）。系统原生文件选择器及与 ChatGPT 的全量功能逐项一致性未覆盖。截图见最终正式界面（本机留存），布局逐项记录见正式界面日志（本机留存）。 | 通过 |
| 输入与模型路由 | 正式 EXE、隔离会话及回环响应 | 保持选中模型，重试不串路由，设置在重启后保留 | 正式入口 6 项通过，覆盖默认与三服务路由、会话选择、重试、重启恢复和未配置时拒发。见正式路由报告（本机留存）与候选回归（本机留存）。 | 通过 |
| 项目学习手动链路 | 正式 EXE、隔离资料与回环模型 | 只捕获项目检查点与归档，授权前零请求，成功后生成可发现 Skill，并保留可恢复来源 | 8 项通过。包括取消授权零请求、同意后一次请求、发现器回读、自动调用保持关闭、来源进入七天恢复区、原始聊天保留及重启后状态保留。见正式手动链路报告（本机留存）。 | 通过 |
| 每日空闲调度 | 最终候选打包程序、隔离资料、无随附本机模型 | 设备达到空闲条件后运行检查。无模型时安全跳过且不清掉来源 | 6 项检查通过，含开关持久化和打包程序调度。本机模型不可用时自动生成步骤按预期跳过并保留来源。不能据此证明真实模型生成质量。见空闲调度报告（本机留存）。 | 通过 |
| 全量测试与异常 | 最终候选源码和 Windows 测试环境 | 定向与全量测试明确归因，失败项隔离复验 | 全量 1,595 项中 1,589 通过、1 失败、5 跳过。唯一失败为 `tests/session-background.test.mjs` 临时目录 `rmdir` 返回 EBUSY。同一测试隔离复测 1 项通过。未改业务代码。见全量日志（本机留存）与隔离复测（本机留存）。 | 有限通过，清理异常已隔离复测 |
| Windows 会话后台定向复测 | `tests/session-background.test.mjs`，Windows 测试环境 | 后台会话与辅助任务边界按预期处理 | 已有复测日志记录 7 项通过、0 失败、0 跳过，耗时 4.72 秒。见复测日志（本机留存）。 | 通过 |
| 正式入口原生文件选择器续验 | Windows x64 1.3.226.0 正式 EXE，独立 `profile`、`codex-home` 与 `workspace`，启动参数含 `--disable-background-networking` | 实际打开加号菜单，取消文件选择器，选择合成文本和图片并检查草稿附件，不发送消息或触发模型请求 | 应用界面被 Windows 安全中心网络访问权限提示覆盖，提示目标为 `luckycore.test.exe`，发布者未知。未允许或取消，未点击加号、未打开文件选择器或加入附件，未发送消息或发起模型请求。启动参数和进程回执见隔离启动配置（本机留存）与进程记录（本机留存）。 | 阻塞，尚未开始选择器测试 |
| 用户资料保护 | 安装前后正式资料、工作区和原始 Skill 库摘要 | 不改变原资料及现有工作区 | 3,851 个资料文件、3 个工作区文件、230 个原始 Skill 文件摘要均保持不变。见安装后复核（本机留存）。 | 通过 |

- 原生选择器续验期间发现 `<用户目录>\codex-settings.json`，创建时间为 `2026-12-19T17:59:55.275Z`，SHA-256 为 `F0CB2D07616A2F42CC61CADE22FB24C7E4A7D109AA2827C7FDF8916E02454281`，内容含 `networkAccess: false`。创建时间与隔离目录初始化时刻一致，但写入前文件状态没有基线记录。本轮保留现状，没有覆盖、删除或移动。此前恢复尝试未完成，须先核实可靠原始副本后再处理。

#### 安装恢复与未覆盖项

- 首次 NSIS 调用的 `/D=目标路径` 参数被 PowerShell 拆开。安装进程退出码为 0，但安装后核验发现目标正式 EXE 缺失、卸载登记异常。原始首次进程回执（本机留存）的 `passed` 只反映进程退出，不代表安装验收通过。随后从核验的 1.3.225 完整副本恢复登记、缓存和正式程序，再以单个完整 `/D=正式路径` 参数执行重装。见异常恢复记录（本机留存）、正确安装回执（本机留存）及最终入口核验（本机留存）。
- 外部供应商模型与真实本机权重未用于生成内容验收，当前通过范围为真实正式 UI 加回环模型。需要补验时，应先配置可用模型并继续使用独立资料，核对请求只发一次、Skill 可加载以及来源恢复边界。
- 清理验收的范围是学习来源队列和七天恢复区。代码在每次加载时移除已过期的恢复区来源，单元测试对手动清理的七天到期进行了时钟推进验证，正式生成链路验证来源进入恢复区且保留七天期限。原始聊天记录按设计继续保留。若“清除无效历史”要求删除原聊天记录，当前未实施，需先确认具体记录类型和删除条件。
- 收尾核对将 `%TEMP%\scodex-redesign-aaWYzL` 与 `%TEMP%\scodex-redesign-Xu4HMz` 两个合成界面夹具移入项目“手动删除”目录，未永久删除，原临时路径均不存在。移动前后逐文件相对路径、大小及 SHA-256 对照一致。夹具一为 3,368 个文件、385,673,506 字节，见保留目录（本机留存）。夹具二为 3,368 个文件、385,673,528 字节，见保留目录（本机留存）。其他学习测试的夹具清理由报告确认通过。

<a id="skills-formal-1-3-225-tests"></a>
## Skill 管理 1.3.225 正式替换与验收（2026-12-19）

当前验收对象为 Windows x64 `1.3.225.0`，应用版本 `1.3.225`，Electron `45.0.0`。正式入口为 Scodex工作台.exe（本机留存）。测试使用隔离资料和工作区，完整发布使用已核实的 `SCODEX_TEST_APP_SERVER=<Codex资料目录>/.sandbox-bin/codex.exe`。组件清单、版本哈希、数据保护范围和恢复步骤集中记录在[项目交接](HANDOFF.md#skills-formal-1-3-225)。

### 验收结果与证据

| 验收对象 | 实际入口与输入 | 预期 | 实际与证据 | 状态 |
| --- | --- | --- | --- | --- |
| 完整发布与烟测 | `npm run dist`，最终候选及隔离资料 | 完整模块测试通过后生成候选，并完成真实 Electron 桌面烟测 | 1,591 项中 1,586 通过、0 失败、5 跳过，退出 0。烟测走通集成 PowerShell 实际输出、回环浏览器、会话和偏好持久化、代码/CSV/XLSX 写后回读、Skill 与工作区边界。见最终发布日志（本机留存）及退出码（本机留存）。 | 通过 |
| NSIS 安装包 | `build-nsis-final-rerun` | 生成与候选组件一致的 Windows 安装包 | 构建退出 0，安装包 353,716,071 字节。见构建日志（本机留存）及退出码（本机留存）。 | 通过 |
| Skill 更新失败恢复 | `tests/skill-package.test.mjs`，隔离包与注入的重命名失败 | 替换与自动恢复均失败时保留原包，并返回恢复路径 | 新增用例核对 `SKILL_UPDATE_RECOVERY_REQUIRED`、原包正文与可手动恢复。见全量发布日志（本机留存）及[恢复用例](../tests/skill-package.test.mjs)。 | 通过 |
| 正式目录 Skill 与附件流程 | `tests/skill-folder-source-ui.cjs`，正式安装 EXE、隔离资料、回环模型 | 发现选择、权限、目录正文和持久化边界正确 | 15 条检查组通过、退出 0。覆盖两级规则和 Skill、仅当轮目录发现、授权范围内 Markdown/TXT 正文、聊天只存目录名、重开与后续回合不回传正文、失效目录提示、混合顺序、一次 HTTP 400 兼容切换、停止后正文/操作/耗时保留、重试提示重加和仅对话权限拒绝。见最终日志（本机留存）及退出码（本机留存）。 | 通过 |
| 正式 Skill 管理入口 | `tests/skill-management-ui.cjs`，正式安装 EXE 与隔离个人 `.codex/skills` | 发现个人包，更新并回读，卸载后保留可恢复隔离包 | 3 项检查通过、退出 0。来源显示“本机 .codex”，更新描述与正文回读一致，卸载后原目录消失且 `.scodex-removed` 保留包，夹具已清理。见脱敏回执（本机留存）。该脚本覆盖 Electron/IPC/真实磁盘，不证明用户已逐一操作全部管理按钮。 | 通过 |
| 规则与 Skill 回归 | `npm run test:rules` | 本轮规则、来源及验证状态无回归 | 77 通过、0 失败、0 跳过。见最终 TAP（本机留存）。 | 通过 |
| 最终真实模型链路 | `release/win-unpacked/Scodex工作台.exe`，隔离资料与 `gpt-6.2-sol` | Skill 搜索、打开、应用、文件读取、写入与写后回读完成 | 最终 8 次 Responses 请求均为 HTTP 200，回合完成。工具 `skill_search`、`skill_open`、`skill_applied`、`read_file`、`write_file` 均成功。验收文件 SHA-256 为 `78a2cc2908c2b56d689e6ed76ae819cfd7de017e724bb8f64703bae5867bfa6c`，夹具已清理。凭据未写入回执。见最终回执（本机留存）。 | 通过 |
| 正式安装、组件与入口 | NSIS 静默安装、清单逐项哈希和快捷方式/登记回查 | 正式目录匹配最终候选，入口一致 | 安装退出 0。1,603 文件、191 目录完整，1,601 候选文件无缺失或不匹配，另 2 文件由安装器加入。两个快捷方式、唯一卸载登记和安装缓存核对通过。见正式完整性（本机留存）及入口回执（本机留存）。 | 通过 |
| 资料与原始 Skill 保护 | 安装前清单与安装后回读 | 正式资料和原始库保持不变 | 正式资料 3,851 文件、工作区资料 3 文件、原始 Skill 230 文件的数量与根摘要一致。见安装后核验（本机留存）。 | 通过 |
| 完整回滚保护 | 同版本旧构建完整副本、既有 1.3.224 副本与隔离演练回执 | 保留完整恢复材料并区分演练范围 | 两个副本完整性复核通过。1.3.224 的隔离恢复、实启演练通过、退出 0，临时恢复程序已清理。未执行生产回滚，同版本旧构建尚无独立实启演练。见最终复核（本机留存）。 | 通过 |

### 失败经过、修正与证据适用范围

- 完整发布早期记录曾有模块失败和烟测 UI 等待失败，原日志保留。最终可使用的通过依据为 `npm-run-dist-final.log` 及其退出码 0，该日志晚于独立烟测失败记录。`npm-run-smoke-final.log` 名称含 final，但实际为失败记录，不得引用为烟测通过证据。
- 正式目录回归最初在停止后过早读取 `cancelled` 中间快照。诊断确认最终正文和工具结果会正确保存，测试修正为同时等待取消标志、`pending=false`、部分正文及成功的 `read_file` 结果。只修改 `tests/skill-folder-source-ui.cjs`，应用文件未改动。最终正式入口回归退出 0，脚本语法及 77 项规则回归通过。见修正回执（本机留存）。脚本 SHA-256 为 `5790939efbb18a0c7511e3f7a7bb109263f3070c7dda7aed5fea6fa51c033c1d`。
- 真实模型最终回执对应候选路径，非正式路径再次在线执行。候选与正式 EXE、ASAR 哈希一致，见候选复核（本机留存）及正式完整性（本机留存）。旧记录中的 9 次 HTTP 200 属于前一候选，本阶段最终回执为 8 次。
- 正式目录 UI 使用回环模型，真实模型用例使用单一项目来源 Skill。72 包矩阵的结构与加载结论，不能扩展成 72 包全部真实业务通过。外部 MCP、专用插件、外部账号写入、真实文件打开对话框和完整公网浏览业务尚未覆盖。
- `gpt-6.2-sol` 回执保留一条 Windows 网络变化通知错误，回合终态和工具结果均通过，未据此声称所有网络环境均受支持。5 项全量跳过保持跳过，不计入通过数。

### 收尾与恢复条件

本阶段正式替换、指定隔离功能验收和保护核对已完成。更新双交接后核对 UTF-8 无 BOM、链接、版本、脱敏和定向差异，不重跑未受文档修改影响的构建及全量测试。后续增加对标覆盖前，先确认真实连接、业务输入和外部写入授权。下列历史章节保留其当时环境和状态，当前对象与结论以本节为准。

<a id="codex-skill-parity-1-3-225-live-management-tests"></a>
## Codex Skill 对标真实模型与管理入口验收（2026-12-19）

| 验收对象 | 实际入口与输入 | 预期 | 实际与证据 | 状态 |
| --- | --- | --- | --- | --- |
| 真实 Skill 回合 | `release/win-unpacked/Scodex工作台.exe`，隔离资料，用户提供的授权凭据只在本地转发进程内存中使用，模型 `gpt-6.2-sol` | 真实模型读取 Skill、调用工具、写入并回读验收文件 | 当前候选经 Responses 通道完成 9 次 HTTP 200。`skill_search`、`skill_open`、`skill_applied`、`read_file`、`write_file` 成功。`skill-review.txt` 内容为 `SKILL-REAL-ACCEPTED-225`，回读 SHA-256 为 `78a2cc2908c2b56d689e6ed76ae819cfd7de017e724bb8f64703bae5867bfa6c`。凭据未写入回执，临时夹具已清理。启动日志另有两条非致命的权限模式编辑警告，未影响回合终态或文件回读。当前脱敏回执（本机留存） | ✅ 通过 |
| Skill 包更新 | `npm exec -- node --test tests/skill-package.test.mjs` | 新包完整复制、name 一致、回读通过，name 不一致时保留旧包 | 11 项通过，其中新增更新原子替换与失败保留测试通过。[测试文件](../tests/skill-package.test.mjs) | ✅ 通过 |
| Skill 更新/卸载 IPC | `node tests/skill-management-ui.cjs`，Windows x64 候选解包程序，隔离 `.codex\skills`、真实 Electron、IPC 和磁盘 | 个人 Skill 可更新、回读、卸载并可在隔离目录恢复 | 3 项通过。发现来源为“本机 .codex”，`manageable=true`，更新后描述和正文回读一致，卸载后原目录消失且 `.scodex-removed` 保留包内容。回执（本机留存） | ✅ 通过 |
| 规则与技能回归 | `npm run test:rules` | 规则、Skill 目录、来源、验证状态不回归 | 77/77 通过 | ✅ 通过 |
| 候选完整性 | `node -e require('./build/windows-package-integrity.cjs').verifyWindowsAppOutput(...)` | EXE、ASAR、解包资源和 Canvas 原生模块完整 | 版本 `1.3.225`，1 个 EXE，3 个 ASAR 解包文件，Canvas 原生模块存在。候选清单（本机留存） | ✅ 通过 |
| 全量发布命令 | `npm run dist` | 全量测试通过后构建候选 | 既有 App Server 测试出现多项失败，长时间未退出后中止，未生成新的正式候选，不作为本阶段代码回归结论 | ❌ 失败 |
| 正式程序 | 正式入口 `1.3.224.0` | 替换前后正式入口和数据边界验收 | 本阶段未执行正式替换 | ⏭️ 跳过 |


<a id="codex-skill-parity-1-3-225"></a>
## Codex Skill 对标候选 1.3.225（2026-12-19）

验收环境为 Windows x64 `10.0.26300`、Node `24.11.0`、Electron `45.0.0`。候选入口为 Scodex工作台.exe（本机留存），Skill 矩阵只读访问 `<Codex资料目录>\skills`，未读取正式资料。

| 验收对象和入口 | 实际结果及证据 |
| --- | --- |
| Skill 定向模块 | 52 项通过、0 失败、0 跳过。skill-focused-final.tap（本机留存） |
| 规则定向模块 | 77 项通过、0 失败、0 跳过。rules-final.tap（本机留存） |
| Skill 验收矩阵 | 72/72 包通过，72/72 manifest 和 metadata 有效，151 份文本资料读取通过，3 个 Skill 保持仅显式调用，230/230 原始文件哈希一致。skill-acceptance-matrix.md（本机留存） · skill-acceptance-matrix.json（本机留存） |
| 安装与异常保护 | 隔离临时目录复制 1 个完整包并逐文件比对通过，重复安装和无效 metadata 均拒绝且无残留目标。该历史检查点的更新、卸载没有独立 IPC 入口，未宣称通过。后续真实管理入口验收见顶部章节。 |
| 源码 Skill 界面 | 6 项通过，验证脚本在候选模式改动后复跑源码模式通过。skill-ui-final/report.json（本机留存） |
| 候选 Skill 界面 | 6 项通过、退出正常。覆盖元数据发现、空 `$` 候选、Enter 选择、正文中间光标替换、代码围栏过滤、详情来源和调用提示。candidate-skill-ui/report.json（本机留存） |
| 候选桌面回归 | 13 项通过、退出码 0。使用隔离资料和本地回环模型，验证会话、规则、拖放、失败恢复、布局和重开。candidate-chat-ui/report.json（本机留存） |
| 候选包完整性 | 1,601 个文件、191 个目录，便携 EXE、解包 EXE 和 `app.asar` 哈希已固定。candidate-manifest.json（本机留存） |
| App Server 定向模块 | 65 项通过、0 失败。入口为 `<Codex资料目录>\.sandbox-bin\codex.exe`，版本 `codex-cli 0.162.0-alpha.17.2`。 |
| 全量模块 | 1,584 项中 1,579 通过、0 失败、5 跳过，退出码 0。all-tests-env-sandbox.log（本机留存） |
| 正式入口保护 | 正式产品版本 `1.3.224.0`，EXE、ASAR 和 230 个原始 Skill 保护文件与基线一致，差异数均为 0。candidate-validation-final.json（本机留存） |

全量测试首次未设置 `SCODEX_TEST_APP_SERVER`，默认 `../bin/codex.exe` 不存在，未将该次启动失败统计为源码回归。正式替换、真实公网模型、外部 MCP 业务调用、跨任务长期运行仍未完成验证。更新/卸载已在顶部管理入口章节完成隔离验收。
<a id="chatgpt-parity-1-3-224"></a>
## ChatGPT 交互、规则和正式更新 1.3.224（2026-12-19）

当前验收对象为正式安装的 1.3.224.0，应用版本 1.3.224，入口为 Scodex工作台.exe（本机留存）。环境为 Windows x64 10.0.26300、Node 24.11.0、Electron 45.0.0。源码测试最初在 1.3.223 标签下运行，随后仅升 package 与 lock 至 1.3.224。候选和正式 ASAR 一致，源码、构建与组件清单已建立对应关系。[八步实施及七节规则映射](HANDOFF.md#chatgpt-parity-1-3-224)。

| 验收对象和入口 | 实际结果及证据 |
| --- | --- |
| 定向模块 | 5 个测试文件共 79 项通过、0 失败、0 跳过。最终 TAP（本机留存）。交付策略另有 23 项通过。策略 TAP（本机留存） |
| 源码交互、规则和展示 | `tests/chatgpt-parity-ui.cjs --source 1.3.223`，13 组通过、退出 0。覆盖稳定 ID、三图、Git 悬停预览、置顶归档、拖动、同目标零写入、取消、边缘滚动、真实磁盘失败与重试、规则去重与七节请求、规则停启、文件变更、项目切换、八组主题缩放和重开。报告（本机留存） |
| 源码旧界面回归 | `tests/chatgpt-redesign-ui.cjs --source 1.3.223`，18 组通过、退出 0。覆盖输入发送、提问、失败重试、防重复、摘要、独立窗口、六种视口和三种渲染缩放。报告（本机留存） |
| 源码模型卡片 | `tests/model-center-ui.cjs --source 1.3.223 --card-only`，10 组通过、退出 0。源码复制使用匹配回执，覆盖显式读取、账号隔离、目录、草稿恢复、共享连接、配色、键盘和重开。报告（本机留存） |
| 发布测试终态 | 模块测试共 1,563 项，1,558 通过、0 失败、5 跳过。`test:release` 整体随后在旧技能导航处退出 1。修正插件至本地技能导航后独立复验退出 0，原整体失败日志保留。发布日志（本机留存） · 技能复验（本机留存） |
| 候选 1.3.224.0 | 联合 13 组、界面 18 组、模型卡片 10 组均通过并退出 0。联合报告（本机留存） · 界面报告（本机留存） · 模型卡片报告（本机留存） |
| 原生鼠标 | 候选 EXE 经 Windows SendInput 将空会话 `same-title` 从 Scodex 拖到 ScodexAPP，点击置顶并回读磁盘通过。另一个同名活动会话 `images-chat` 保留三图。首次可访问性动作只显示快捷控件，坐标点击随后成功。初次磁盘断言错用了同名 ID，已按实际源项修正。正常 Alt+F4 退出 0。原生回执（本机留存） |
| 构建与安装包 | 捕获助手、Vite、Windows x64 候选和 NSIS 均构建成功，保留既有大 chunk 提示。7-Zip 24.09 整包检查通过。旧版 16.04 解包报两项 CRC，提取文件 SHA-256 与候选一致。候选组件与源码清单（本机留存） · 安装包完整性（本机留存） |
| 回滚准备与实启 | 1.3.223 完整回滚共 1,603 个文件及对应元数据。恢复副本清单通过，实际启动 1.3.223，隔离中文输入、清空和正常退出 0。生产登记未写入演练数据。准备（本机留存） · 演练（本机留存） · 实启（本机留存） |
| 一次正式安装 | 安装器执行一次、退出 0。1,603 个正式组件与 1,603 个回滚文件通过。安装过程保护 3,848 个正式资料文件和 3 个工作区文件，桌面与开始菜单目标及唯一卸载登记正确。安装保护（本机留存） |
| 正式开始菜单入口 | Windows Shell 启动经核对的开始菜单快捷方式副本，只在副本加入隔离参数。运行版本 1.3.224，中文输入、清空、资料隔离和正常退出 0。回执（本机留存） |
| 正式联合 UI | `tests/chatgpt-parity-ui.cjs` 运行正式 EXE，使用隔离资料与回环模型，13 组通过、退出 0。正式报告（本机留存） |
| 正式模型卡片 | `tests/model-center-ui.cjs` 对正式 EXE 执行 `--card-only`，10 组通过、退出 0。实际复制合成测试密钥并读回系统剪贴板。五种配色下正文最低目标 4.5、边界和焦点目标 3，目录与密钥版本重开持久化通过。正式报告（本机留存） |
| 正式个人规则 | 通过已安装 preload/main 偏好 API 启用个人规则，路径为 `<Codex资料目录>/AGENTS.md`。两个规则偏好键之外的配置比对通过，虚拟还原两个键能重现原 settings 字节哈希。两次实际重开均由加载器发现指定路径和规则哈希，正常退出 0。启用与重开（本机留存） |
| 清理后入口 | 整理中间产物后再次从开始菜单副本隔离启动 1.3.224，中文输入、清空和退出 0，随后归集其夹具。入口回执（本机留存） |
| 清理及残留 | 9 处目录完整移动并逐文件验哈希，另归集清理后夹具及捕获助手编译对象。9 处 C 盘测试目录未完整移走，剩 28 个文件和空目录，两端并集对照原清单缺失、变化、未知均为 0。归集（本机留存） · 残留核对（本机留存） |

### 资料变化、失败处理与证据边界

正式规则启用前的安装保护核对已完成。启用后允许的两个偏好键、缓存和运行日志产生写入。工作区、连接、会话与权限策略保护核对通过。应用原有退出同步触发学习记忆文件写入，当前各类条目和删除记录均为 0，最后尝试为 `2026-12-18T18:52:40.719Z`，状态 `failed/network`，成功时间为空。通过 Windows 当前用户的只读解密核对元数据，学习记忆及 Local State 的源文件哈希均不变。未持有启用前的逻辑内容快照。元数据回执（本机留存）。

规则启用脚本曾因 Windows 规范化斜杠的字符串断言失败，偏好已保存。修正路径比较后仅核验已保存结果，未重复保存。学习记忆诊断首次使用独立 Electron 密钥未能解密，随后使用当前用户 DPAPI 只读解析，修正了可选字段断言。归集脚本首次在统计字典的 bytes 字段时报错，发生在移动前，改用显式整数累计后复验。所有失败报告均保留。

保留 `source-ui-1` 至 `source-ui-6` 的诊断过程，最终报告为 `source-ui-final`。先后修正 hover 坐标、自动保存取样、异步切换等待、项目前置状态、容器定位、Markdown 行分隔和未分组断言。最终同批 13 组通过。

候选与正式模型卡片的复制验收覆盖了系统剪贴板，原剪贴板未备份，无法恢复。本机原生指针只覆盖一台设备与当前缩放。125% 和 150% 等为渲染模拟。原联合界面及任务边界使用本机回环模型。后续指定公网试发及模型目录取得成功回执，其余真实公网任务、其他 Windows 原生 DPI、实体触控及所有任务中的 AGENTS 一致性仍需补验。记录的测试覆盖足以支持所列正式功能使用，尚不足以确认用户要求的全部行为 100% 一致。

### 当前检查点

正式安装、正式交互、规则启用和清理后入口均已通过。当前使用入口及恢复条件集中记录在[项目交接](HANDOFF.md#chatgpt-parity-1-3-224)，各源码差异按本轮基线核对。最终增量审查（本机留存） · 正式验收汇总（本机留存）。正式版后续补验结果见下节。继续条件为学习记忆与 GitHub 连接恢复、剩余完整一致性补验及受限历史残留的手动处理。

<a id="chatgpt-parity-1-3-224-followup"></a>
### 正式版后续补验（2026-12-19）

本阶段验收入口为本节所列正式 EXE，Windows 产品版本 1.3.224.0、应用版本 1.3.224，正式 EXE 与 ASAR 的 SHA-256 对照上一阶段记录一致。隔离测试实例使用独立资料目录。补验汇总（本机留存） · [实施检查点](HANDOFF.md#chatgpt-parity-1-3-224-followup)。

| 验收项 | 实际结果和证据 |
| --- | --- |
| 真实公网试发与目录 | 已安装程序 IPC、Chat 协议、授权网关 `gpt-6.2-sol`。输入“你好”、输出上限 256 token，流式回复 HTTP 200，收到回复，记录延迟 2,532 ms。模型目录 13 项并包含指定模型，程序退出 0。隔离试发回执 `savedCredential=false`。公网回执（本机留存） |
| 正式任务边界 | `schema-evidence` 模式，受控回环模型，20 项通过，4 个子程序退出码均为 0。覆盖结构化需求、多轮附件与修正、确认版本、重开、字段级变更、仅对话、项目隔离、澄清、互斥条件、无效或截断 JSON、拒绝、工具调用、未知资料编号、权限及预检前后文件摘要。逐项回执（本机留存） |
| 原生拖动 | 上次终端状态无法恢复，PID 1604 已结束，退出码缺失，本次新建隔离实例。Windows SendInput 在本机 devicePixelRatio=1 下把会话 `native-move` 从项目 A (`alpha`) 拖至项目 B (`beta`)，磁盘 `projectId=beta`。中断记录（本机留存） · 拖动回读（本机留存） |
| 快捷置顶与重开 | 原生指针点击快捷置顶，实际界面显示项目 B、已置顶且保存结束；磁盘 `pinned=true`，原会话未受影响。退出 0 后重开同一隔离资料，界面、项目归属、置顶状态和磁盘回读一致，再次退出 0。置顶回读（本机留存） · 界面终态（本机留存） · 退出回执（本机留存） · 重开回执（本机留存） · 重开界面（本机留存） |
| 学习记忆与云端读取 | 隔离资料开启学习后，实际同步状态 `failed`、错误 `network`，GitHub 云端读取提示“GitHub 尚未连接”。正式资料缺少 `github-connection.json`。故障已复现，同步成功及导入功能尚未完成验证。诊断记录（本机留存） |
| 正式资料和原有工作 | 指定 13 个文件路径的存在状态与摘要对照基线一致，其中 12 个文件存在，GitHub 连接文件原本缺失。210 项原有脏路径均仍存在，773 份写前副本全部验哈希，无缺失或差异。资料保护（本机留存） · 基线副本（本机留存） |
| 本阶段临时目录和凭据残留 | 4 处隔离目录共 13,483 个文件完整归集，缺失、变化及原位置剩余文件均为 0；历史残留仍为 9 处目录、28 个文件。检查补验证据与生成的资料目录中不超过 16 MiB 的 2,012 份文本文件，密钥格式匹配 0 项。归集（本机留存） · 历史残留（本机留存） · 指定范围凭据检查（本机留存） |

公网记录覆盖简短试发与目录，20 项任务边界使用受控回环模型。原生交互覆盖当前设备和当前原生缩放。其他真实公网任务、其他 Windows 原生 DPI、实体触控、学习记忆成功同步及全部 AGENTS 跨任务行为一致性仍缺实测证据。


<a id="chatgpt-parity-1-3-224-acceptance"></a>
### 正式版真实会话、缩放与残留补验（2026-12-19）

验收对象为正式 `1.3.224.0`、Windows 11 `10.0.26300`、2560×1440 显示器。通过隔离资料使用 `gateway.example`、`gpt-6.2-sol` 和 Chat 协议。现行规则口径沿用个人与项目 `AGENTS.md` 及 `AGENTS-配套` 中的交接与验收条款。[项目交接](HANDOFF.md#chatgpt-parity-1-3-224-acceptance)

| 验收项 | 实际条件、结果与证据 |
| --- | --- |
| 连接 | 通过。独立短试发 HTTP 200，模型目录 12 项含 `gpt-6.2-sol`。隔离真实任务通过程序保存入口配置并重载回读，退出码 0，隔离连接配置已清理。短试发（本机留存） · 真实任务（本机留存） |
| 附件导入及模型理解 | 导入、落盘和终态通过。回收站录屏副本与上一轮 SHA-256 一致，两张原图哈希一致。用附件三的提示词提交三份原件，程序保存两张图及 11.228 秒视频的 8 帧，回读正文 2,731 字符，带完成时间且无错误、取消。模型引用截图和视频内容，却把附件一判作长截图、把录屏判成附件三。正式包先放静态图再追加视频帧，视频说明映射的是图像序号，缺统一的原附件编号映射。原件来源（本机留存） · 落盘和界面回读（本机留存） |
| 规则来源与优先级 | 实际加载器读到个人 SHA-256 `9832725f1cf3c75f33de23601d4ba85b97e6287eb8c5471a1878a08ce3523399`、项目 SHA-256 `2aaf4582afac33342396f4ab69d5528ee389e605ece1b0ee0c885837bae932db`，保留优先级 10、20、40，Scodex 个人与项目同文共享。公网冲突样例采用合成规则及合成附件，独立会话保存 `PROJECT_GREEN`。另一次组合测试的规则回合实际失败，错误为「兼容执行通道未返回有效动作格式」。规则加载与回环（本机留存） · 独立真实会话（本机留存） · 失败回执（本机留存） |
| 仅对话权限 | 通过的视频按钮禁用、附件拒绝、无文件工具、无测试文件内容返回、规则预览拒绝以及公网回复「无法读取」都有实际回执。另有规则边界差异。回环记录显示请求的系统消息仍携带 Scodex 个人规则，项目规则未随请求。正式包在仅对话分支仍向规则加载器提供 `scodexRoot`，与预览提示「不读取本机规则」不一致。回环请求元数据（本机留存） · 公网结果（本机留存） |
| 附件三呈现 | 原件会话渲染七个主要标题、三个子标题、三个表格、一个代码块及折叠过程。现状表头与基准不同，实施下一步缺连续编号，正文没有源码行号引用，末尾多「按此计划执行」卡片并把已有规则文件列为产物。真实会话使用隔离项目，缺参考会话的实际源码和原始素材，源码引用能力仍需同源复测。界面证据（本机留存） |
| 原生缩放与触控 | 前阶段 Windows 125%、150% 各 13 组通过，实际读取 DPR 1.25、1.5，使用 Chromium 指针输入。100% 的原生 Windows 鼠标另有通过记录。本轮回读系统 96 DPI，触控点和数字化器标志均为 0，实体触控阻塞。125%（本机留存） · 150%（本机留存） · 设备回读（本机留存） |
| 历史清理与正式入口 | 9+2 处目录结构各无文件，28 个历史文件和 20,285 个旧夹具文件归集后重新比对哈希。8 处本轮夹具共 23,650 个文件完成可逆归集。物理删除尚待手动处理。正式及回滚各 1,603 个文件和 191 个目录、回滚另四个元数据文件通过核验。开始菜单目标回读一致，正式程序在原件和独立用例均退出 0。历史及程序汇总（本机留存） · 本轮归集（本机留存） |

首次在线合成用例的轮询提前读到界面与磁盘的中间状态，其中一条会话在完成写盘前被切换。已把完成时间或真实错误终态作为前置条件，并在退出后比对最终正文。正式原件用例和独立规则、权限用例均使用修正后的终态核验。早期连接失败与本轮实际格式错误保留原始回执。前阶段正式模型卡片复制测试曾写过系统剪贴板，当时的原内容没有备份。

<a id="chatgpt-parity-followup-steps-1-2"></a>
#### 步骤 1–2 修复与补验（2026-12-19）

| 验收范围 | 实际结果 |
| --- | --- |
| 源码与构建 | 定向 Node 测试 116/116，Vite 和 Windows x64 打包通过。ASAR 内 8 个受改 Electron 模块与冻结源码哈希一致。测试记录（本机留存） · 打包日志（本机留存） |
| 原件、规则和权限 | 6.2 Sol 使用 Chat 协议，短试发 HTTP 200。4 条会话均完成并经退出后回读一致，正确识别附件一为录屏、附件二和三为图片。三份原件哈希一致。规则冲突返回 PROJECT_GREEN。仅对话的复用和新会话均拒绝读取隔离文件，回环请求无本机规则正文、工具和样本数据。网关会话（本机留存） · 回环记录（本机留存） |
| 交付与兼容通道 | 重开同一真实答复读到范围、当前实现、需要改造三列表头、连续有序步骤、代码块和六个主栏目加交付状态。普通会话没有独立计划卡片。线上脚本首次读取第一个正文片段，遗漏实际表头，重开回执校正该结果。兼容 JSON 通道遇到无效格式后补请求一次并完成落盘。办公计划回归首次 CDP 超时，隔离重跑 5/5 通过。重开回执（本机留存） · 兼容记录（本机留存） · 办公回归（本机留存） |
| 设备和正式入口 | 2560×1440、96 DPI，最大触点和数字化器标志均 0。实体触控受设备阻塞。正式 1.3.224.0 和验收候选 1.3.225.0 的 EXE/ASAR 分别核验。设备与入口（本机留存） |

项目交接记录正式版本和补验条件。[项目交接](HANDOFF.md#chatgpt-parity-1-3-224-acceptance)


<a id="chatgpt-parity-formal-1-3-225"></a>
#### 正式更新接续验收（2026-12-19）

验收对象为正式入口 1.3.225.0、Windows 11、2560×1440、96 DPI。初始隔离构建使用正式 1.3.224.0 的源码恢复输入，十文件修复通过独立定向测试 95/95，Vite 与 Windows x64 构建通过，安装包解包 1,601 文件、191 目录与候选清单一致。完整 1.3.224.0 回滚准备及隔离恢复实启通过。正式替换后并行 Skill 发布更新同版本正式目录。本验收对并行安装后的实际正式文件和回滚再作了复核。

| 验收范围 | 实际条件、结果与证据 |
| --- | --- |
| 正式程序与回滚 | 1.3.225.0 当前正式目录 1,603 文件、191 目录逐项匹配最新并行候选清单；完整 1.3.225.0 回滚副本 1,603 文件、191 目录与替换前清单逐项匹配。安装包、ASAR 和版本回执见 本轮证据（本机留存） 与 最终正式清单复核（本机留存）。较早的 final-integrity.json 记录并行替换前状态，由最终回查覆盖。 |
| 用户资料保护 | 并行正式替换前后配置目录 3,851 文件、工作区 3 文件、原始 Skill 230 文件的汇总指纹一致，回执状态均通过。替换后指纹（本机留存） |
| 正式入口 | 当前 EXE 直启和桌面快捷方式启动在隔离资料上通过，中文草稿输入、清空、零发送、正常退出 0。正式入口复测记录见 直启与桌面入口（本机留存）。开始菜单快捷方式的预检发现其目标和工作目录指向并行候选；预检失败且没有启动该候选，原快捷方式保持不变。 |
| 实际任务输入 | 候选与正式在线会话使用相同请求、同哈希三附件、同九个界面源文件、同个人及项目规则与 gpt-6.2-sol 网关。附件编号保存、规则优先级 PROJECT_GREEN、仅对话复用和新会话均拒绝读取样本、附件未泄漏及交付结构检查通过。原始素材与源文件哈希未变化。 |
| 参考任务语义 | 并行同版本替换前，候选与隔离正式 1.3.225.0 的 EXE、ASAR 指纹分别为 c1b273fda934ea9539f98f68193c0f8a7511f8946856e1b9e32224fb1ce7984d 和 3ee01d0c34911fc5a9943b0bd6028018ebde53be74d8adecec0f6430b5c6ace8。候选主答复引用同源模型管理组件并讨论卡片操作和可读性，仍未获得完整参考会话素材。正式主答复将请求解读成文档合并，只要求提供可编辑文件，没有沿模型卡片源码展开，单独判定不通过。驱动层 completed 表示结构化断言完成，不能替代此人工语义判定。并行替换后的当前正式包已完成原件预览，但无法在隔离资料解密保存的 Windows 密钥，故在短试发和真实任务提交前停止，未发出网关请求。差异原因未确定。比较回执（本机留存） · 当前包重放回执（本机留存） |
| 鼠标与重开 | 13 组 UI 验收通过，包括拖入项目、无效落点取消、Esc、保存失败恢复、规则和主题缩放。Windows 原生鼠标另完成拖入项目、置顶、Escape 和原生重开，三张图与消息哈希保持，隔离实例退出码 0。UI 回执（本机留存） · 原生重开回执（本机留存） |
| 设备边界 | 当前设备 2560×1440、96 DPI、最大触点 0、数字化器 0。实体触控因设备无触控硬件阻塞。当前 1.3.225 的 Windows 原生鼠标验证在 100% 下完成，不能替代本版原生 125%、150% 和实体触控验证。设备读数（本机留存） |
| 清理 | 项目目录内九处发布、解包、演练和真实任务副本，加上 C 盘原生夹具，共 25,104 个文件完成清单与 SHA-256 核对后归集。清理后直启检查产生的三个隔离副本 6,727 文件另行归集。C 盘原生夹具 3,394 文件已归集且回查为零文件，残留空项目目录的跨卷移动受限；空骨架归集记录为部分完成。原夹具归集（本机留存） · 后测副本归集（本机留存） · 空骨架状态（本机留存） |

正式文件再次核验的 EXE SHA-256 为 a465ffe698acf44be6f89c573803a4f6c9d6ff983c3fd68e21e303e0b5c327c3，ASAR 为 f98c29a84ece8877e97c82674423aa800b14fa4432590146b328b4162337de59。运行模块中除并行扩展的 electron/main.cjs 外，其余七个任务文件与冻结输入逐字节相同。当前渲染模块包含本轮三列表头、交付状态、附件顺序及方案操作栏标记。开始菜单目标不一致的原因尚未核清，保留现场且不改目标。

遗留的必验项目包括取得当前 Windows safeStorage 可解密的授权凭据后复跑当前正式包、核清开始菜单唯一正式目标、补齐附件三参考会话同源材料，以及具备触控设备后的触控实测。空目录的手动归集另作清理事项，不影响正式 EXE 直启和桌面入口的已验收功能。

项目状态见[同名交接章节](HANDOFF.md#chatgpt-parity-formal-1-3-225)。
#### 本次接续补验（2026-12-19）

| 验收范围 | 实际条件、结果与证据 |
| --- | --- |
| 真实任务与权限 | 当前正式 1.3.225.0、同一网关及原始三附件的短试发和局部规则、权限请求有成功记录。原生主任务以 `ERR_CONNECTION_RESET` 结束且投递状态未知。第二条 JSON 兼容路径的主任务仍失败。两份正式隔离会话均没有保存可比较的主任务答复，因此附件三语义比对尚未完成。不得在状态未知时重发。现有本地模型用量与会话回执可定位请求，尚无网关权威状态回查结果。首次回执（本机留存） · 兼容路径会话（本机留存） |
| 开始菜单正式入口 | 备份后将快捷方式目标及工作目录改为正式安装路径。核对快捷方式哈希，并由 Windows Shell 启动隔离副本。正式版本 1.3.225、零提交回合、退出码 0。修复（本机留存） · 实启（本机留存） |
| 原生缩放、触控 | Electron `deviceScaleFactor=1.25` 不代表 Windows 原生缩放。实际原生 DPI 为 96，触点和数字化器均为 0。辅助程序触发未知发布者 `luckcore.test.exe` 的公用及专用网络提示，未作决定。随后只读核验未发现提示、辅助程序或 Scodex 窗口。没有完成 125% 或 150% 实测，也没有触控验收。中止与边界（本机留存） |
| 历史残留 | 回查原 C 盘临时根、项目目录和 `.git` 均不存在。空 `.git` 元数据目录位于唯一归集路径，目录内容为零；空临时根的归集目标内容也为零，没有文件移动。归集回查（本机留存） |
| 回执与检查点 | 修正并重新解析原先附带字面 `` `n`` 后缀的 `checkpoint.json`、`native-scale-blocked.json`、`residual-empty-directory-recheck.json`。步骤 5 在两份交接更新和回读前保持进行中，随后仅在证据写入、交接一致性复核后标记完成。 |

#### 本次接续补验（2026-12-20）

| 验收范围 | 实际条件、结果与证据 |
| --- | --- |
| Cat Bee 网关记录 | 已登录的内置浏览器只读查看 `/usage`。三条 `gpt-6.2-sol` `/v1/chat/completions` 记录显示于 2026-12-19 22:12:55、22:13:03、22:13:11，输入/输出 Token 为 26,519/2,395、45,127/105、3,810/162。页面未提供响应正文或本地调用标识映射，不能确认原 unknown-delivery 请求终态或附件三语义结果。回执（本机留存） | 只读核对完成，任务关联未确认 |
| 兼容 JSON 格式纠正 | 在运行时调用层用模拟网关返回无效 JSON、有效工具动作、再次无效 JSON 与断线。旧草稿按不可信数据包装；已完成工具只执行一次；旧草稿不写入助手可见正文或上下文；格式错误与 unknown-delivery 保持不同失败分类；截断工具 JSON 未执行。 | 相关定向用例通过 |
| 定向回归 | `node --check` 检查运行时和测试文件；六个测试文件覆盖运行时、重试、用量、诊断和传输。 | 77 通过、0 失败、0 跳过 |
| 正式入口 | 当前正式 EXE 为 1.3.226.0，EXE 与 `app.asar` 哈希见回执。当前源码补丁未重打包或替换，未通过正式程序入口验证；未运行 Electron 界面辅助程序。 | 尚未完成验证 |

程序内的功能行为目前由源码运行时定向回归验证。门户用量只能证明记录行存在，不能提供主任务答复或服务端终态。附件三语义对照、正式 EXE 集成及实际界面操作仍需后续验证。

局部规则及权限结果只说明已记录的隔离用例。它们不能替代未保存的真实主任务答复或当前正式会话的语义验收。当前可复用的本轮证据为开始菜单隔离实启、权限样例回执和历史残留回查。

<a id="chatgpt-parity-formal-1-3-225-followup"></a>
##### 恢复条件

1. 通过网关权威查询或服务端日志确认原主请求状态。若已有完成结果，恢复并比较已保存答复；仅确认未执行或无结果后，才可复用当前正式资料重新提交同一输入。
2. 获得用户对 `luckcore.test.exe` 网络配置提示的决定后，再启动界面辅助程序并补验 Windows 原生 125%、150% 的窗口、缩放、拖动、取消、置顶、重开与状态保持。触控需有实际触点设备。
3. 当前步骤证据与双交接核对均完成。下载/编译、截图或 Electron 模拟缩放不作为 Windows 原生缩放通过证据。
<a id="model-card-readability"></a>
## 模型卡片整合与文字可读性（源码已验收，2026-12-19）

验收对象为源码 `1.3.223`、本轮生产渲染构建和隔离 Electron，环境为 Windows x64 `10.0.26300`、Node `24.11.0`、Electron `45.0.0`。本轮未生成新 EXE 或替换正式安装。源文件基线、六步实施状态及正式入口见[项目检查点](HANDOFF.md#model-card-readability)。证据目录沿用 `20261218` 名称，最终验收于本机 2026-12-19 完成。

| 验收对象与方法 | 结果 |
| --- | --- |
| 原问题复现 | 默认按钮基线（本机留存）为 5.969，自定义深色强调按钮在低对比复现（本机留存）中为 1.358。 |
| 定向模块 | 基础批次（本机留存）有 85 项通过。草稿与设置最终复测（本机留存）有 19 项通过，其中 7 项复测、12 项新增覆盖。最终外观复测（本机留存）有 8 项通过，覆盖最后的错误颜色变量。三个批次去重后共 97 项用例，均为 0 失败、0 跳过。 |
| R1 模型卡片实际操作 | 最终 10 组报告（本机留存）全部通过并退出 0。UI 操作覆盖显式密钥显示和复制、同地址账号隔离、换地址阻止旧密钥外发、目录搜索、手动校验去重、目录 404 后手动试发保存、401 失败保留、独立代理、多连接统一保存、放弃和退出重开持久化。回读配置无明文合成密钥。 |
| R2 五种配色与状态 | 在浅色、深色、深色强调色、深底亮强调色、中灰低对比自定义配色下，普通、hover、pressed、disabled、loading、error、表单内错误及共享按钮均检查实际计算颜色。各配色有 58 个文字或图标样本，最低值依次为 4.846、5.766、4.846、5.788、4.558。已测文字阈值为 4.5，输入边界和焦点阈值为 3。样本和数值见最终报告的 `readability`。 |
| 布局与键盘 | 长中文及 1440×1000、900×800 配 125%、600×800 配 150% 共三组渲染视口通过，无横向溢出。实际执行键盘关闭、手动表单错误关联、焦点返回及重开读回。最终效果图（本机留存） |
| 原模型流程回归 | 源码开发入口回归（本机留存）30 组通过并退出 0。覆盖导航、三协议、账号代理隔离、默认模型、失败保存、导入导出、并发冲突、重开、聊天选模、选路、诊断、错误恢复和协作。其后仅增加错误颜色变量及保留旧注释，模型逻辑未变。 |
| 构建与进程终态 | 最终命令为 `node tests/model-center-ui.cjs --source 1.3.223 release/model-card-readability-20261218/card-built-final-ui --card-only`。驱动执行 Vite 生产构建后启动 `node_modules/electron/dist/electron.exe`，实际操作完成并退出 0。资源为 `index-DQNQ-dbh.css` 和 `index-mfH4pgq9.js`，构建保留原有大 chunk 提示，无 `cleanupError`、`fixtureError` 或 `proxyError`。 |

测试使用合成凭据、隔离资料和本机回环服务，真实账号、公网网关和计费未验证。已存密钥复制经过实际 UI、preload、IPC 和主进程处理，但原生剪贴板写入用合成匹配回执（本机留存）替代，原生系统剪贴板尚未完成验证。125%、150% 为渲染模拟，Windows 原生 DPI 和实体触控未验证。以上边界不阻断源码交付，不代表正式程序已生效。

早期 `card-ui-1` 因取消编辑后未展开卡片而失败，`card-built-ui` 因焦点断言早于下一帧恢复而失败。均调整测试动作或等待条件后通过，原失败报告保留。最终清理回查无本轮指定临时目录残留，未重试历史被审批拒绝的删除。

验收汇总与统计口径（本机留存） · 增量审查及哈希（本机留存） · 清理回执（本机留存） · 写前基线及更正说明（本机留存）

<a id="chatgpt-redesign-1-3-223"></a>
## ChatGPT 参考界面改造 1.3.223 验收（2026-12-18）

Windows x64 10.0.26300、Node 24.11.0、Electron 45.0.0。实包使用 `delivery/win-unpacked/Scodex工作台.exe`，应用版本 `1.3.223`，Windows 产品版本 `1.3.223.0`。产品、设置和连接验收采用独立资料目录、合成项目及本机回环模型服务。

| 验收对象与方法 | 结果 |
| --- | --- |
| 源码定向模块 | 模型、外观、快捷键、会话、输入框、设置、新聊天及提问草稿等 82 项通过。设置存储、启动与包完整性另有 16 项通过。两批均为 0 失败、0 跳过。82 项结果（本机留存） · 16 项结果（本机留存） |
| 源码 Electron 实际操作 | 最终 18 项通过，正常退出。单层气泡断言先在重复背景上失败，修复后同流程通过。验收驱动连接 Electron 后启用焦点模拟，再实测键盘入口。气泡复现（本机留存） · 源码复验（本机留存） |
| 候选聊天与布局 | 18 项通过并退出 0。覆盖侧栏、摘要、消息交互、提问失败保留输入、重复提交、跳过、取消、发送、普通独立窗口和迷你窗口同步。六种视口与 100%、125%、150% 渲染缩放组成 18 组布局检查，发送按钮均可达。深色提问错误文字对比度为 14.26。桌面报告（本机留存） · 候选截图（本机留存） |
| 候选设置 | 9 组通过。首次保存、旧配置、损坏文件保留、文件占用后恢复、集成保存回读、截图批注、审批均走实际程序。实际打开 22 类设置与 12 个主视图。说明文字 16 个样本的最低对比度为 5.45。设置报告（本机留存） |
| 候选模型与连接 | 30 组通过并退出 0。覆盖模型切换、账号和密钥隔离、协议、代理、路由、诊断、用量、安全约束及退出重开。模型报告（本机留存） |
| 候选角色与文件 | 10 组角色协作通过并退出 0。单独的 1 组落盘检验中，主控实际写入隔离项目，两名只读复核角色收到同一文件指纹。测试直接从磁盘回读核对。协作报告（本机留存） · 文件复核（本机留存） |
| 候选普通启动 | 未传资料路径参数，通过旁侧配置定位独立资料和工作区。无保存的模型凭据，中文输入回读后已清空，提交次数 0，退出码 0。启动报告（本机留存） |
| Windows 包和正式基线 | 捕获助手、Vite、Electron x64 解包构建均退出 0。包完整性函数复验通过。1,601 个程序文件、191 个目录和 3 个解包原生组件可查。正式 1.3.222.0 的 EXE 和 ASAR 与基线哈希一致。组件清单（本机留存） |

真实账号、公网网关、计费、Windows 原生 DPI 和多屏交互尚未验证。独立候选使用不同于正式资料的预览目录。设置入口清单中未逐一执行的业务动作需满足报告中的前置条件。正式替换及第 18 步实测见下节。

[项目交接](HANDOFF.md#chatgpt-redesign-1-3-223) · 验收汇总（本机留存） · 清理记录（本机留存）

### 第 18 步正式安装与复验

Windows x64 10.0.26300。正式 EXE 的产品版本为 1.3.223.0。用开始菜单快捷方式副本附加隔离参数，从 Windows Shell 启动正式 EXE。聊天和模型验收调用本机回环服务。

| 核对对象 | 结果 |
| --- | --- |
| 安装包和回滚 | 解包 1,601 个文件与 191 个目录逐项校验，预览资料配置未入包。回滚副本还原到隔离路径后实际启动 1.3.222，中文草稿可输入和清空，零发送，退出码 0。包完整性（本机留存） · 回滚演练（本机留存） · 实启报告（本机留存） |
| 正式程序与资料 | 安装器执行一次，退出码 0，1,603 个正式文件和 191 个目录均匹配。3,842 个正式资料文件和 3 个工作区文件的哈希与文件集合均保持一致。安装终态（本机留存） · 最终核验（本机留存） |
| 正式聊天 | 18 项通过，退出码 0。涵盖导航、发送与回复、待答提问、摘要及独立窗口，检查了 6 种视口与 3 种渲染缩放的 18 组组合。聊天报告（本机留存） · 正式界面截图（本机留存） |
| 正式模型与连接 | 30 组通过，退出码 0。涵盖连接保存与回读、模型切换、账号及代理隔离、协议、失败恢复、路由和用量。模型报告（本机留存） |
| 正式入口 | 安装后和归集后各通过 1 次。确认正式 EXE、1.3.223、独立资料和工作区。中文草稿输入、回读和清空均通过，零发送，两次退出码均为 0。安装后（本机留存） · 归集后（本机留存） |

真实账号、公网网关、计费、Windows 原生 DPI 和多屏仍未验证。正式资料只做安装前后只读比较，未用于提交测试消息。安装包和正式 EXE 未签名。正式验收汇总（本机留存）

<a id="settings-reliability-1-3-222"></a>
## 设置入口与说明文字 1.3.222 验收（2026-12-18）

先在 Windows x64 以最终候选 `1.3.222.0` 实测，正式替换及正式入口复测记录在下节。早先同版本号的中间构建采用不同路径，不能作为最终候选证据。入口、版本映射和保留范围见[项目交接](HANDOFF.md#settings-reliability-1-3-222)。一步启动、桌面测试和模块测试的范围及状态见验收汇总（本机留存）。

| 范围 | 实际结果与证据 |
| --- | --- |
| 正式基线 | 用正式 `1.3.221.0` 和独立空资料，点击设置 → 外观 → 独立明暗主题，出现操作未完成及 `Cannot read properties of undefined (reading 'themePalettes')`。未生成设置文件。复现未使用正式资料。正式版复现（本机留存） |
| 保存与错误恢复 | 最终候选在不存在设置文件和旧资料无 `preferences` 时均可首次保存并重启回读。损坏文件保持原字节。Windows 文件占用时准确提示，解除占用后重试成功，原字段保留。最终桌面报告（本机留存） |
| 集成与截图 | 用合成配置验证浏览器、电脑参考设置写入实际文件、重启回读、来源原字节不变和路径重合处理。模拟第二阶段失败时明确显示集成已保存及功能开关未保存。设置页按钮对本机网页打开原有截图批注，无网页时将焦点移至地址栏。最终桌面报告（本机留存） |
| 浏览器实际审批 | 同一明确的浏览器请求，隔离项目权限为完整访问、项目策略为无需询问。本次「每次询问」在服务器收请求前暂停，选择允许后才访问。「遵循项目权限」省去额外询问并到达同一回环服务。两组均收到 `browser_open` 工具定义。首轮请求未明确浏览器意图，最终用相同请求定向复测并通过。审批报告（本机留存） |
| 设置和菜单清单 | 实际打开 22 个设置分类与 12 个主视图，登记 254 条设置行、54 个菜单项和 42 个快捷键。实测编辑进入设置、关于、临时聊天、`Ctrl+,` 及底部面板按钮和编辑器状态栏的独立控制与回读。首轮用例序列化 DOM 对象失败，修正断言后在同一个候选通过。其余项目的实测按下面两项及未覆盖范围判断。入口覆盖（本机留存） |
| 浏览器菜单 | 3 组通过。实际使用地址、后退、前进、刷新和新建标签。检查键盘导航、第二项目重启及 550×460 CSS 像素窄窗。诊断确认早期断言在菜单定位完成前点击，按可见且在窗口内的实际位置等待后通过。菜单操作（本机留存） |
| 快捷键 | 5 组通过。核对搜索、修改与移除、菜单提示更新、项目和面板切换、导入、插件、定时任务、侧边聊天及重启后自定义按键。新聊天在现有项目打开未发送草稿，历史保持不变。诊断及测试调整覆盖同名行、实际返回入口和项目切换落盘时序。快捷键操作（本机留存） |
| 字色 | 浅色、深色、近黑自定义背景场景实测 16 处说明文字，计算色均为 `rgb(0, 0, 0)`，样本中最低对比度为 18.59。目视核对示例文字所在行的浅底和长中文。截图（本机留存） |
| 直启与包 | 不传资料路径，以侧置配置实际启动，显示 `1.3.222`，无模型凭据，可点开「常规」，退出码 0。Vite、Windows x64 解包构建和捕获助手编译通过。清单含 1,601 个文件、191 个目录和 3 个 ASAR 解包文件。包内 9 项主进程源码及渲染资源与工作区一致。候选验收时，上一正式版的 EXE 和 ASAR 哈希与当时基线一致。直启（本机留存） · 组件（本机留存） |
| 定向模块 | 偏好、存储、配置和入口等 62 项通过、0 失败、0 跳过。TAP（本机留存） |
| 广泛模块 | 首轮默认 CLI 路径不存在，已结束停滞测试。用本机 Codex CLI `0.162.1` 重新运行，1,536 通过、2 失败、5 跳过。两项失败为聊天历史最终答复分段断言及启动数据根源码锚点。分段相关文件早于本轮，启动锚点在本轮前后都缺失。跳过项依赖不同沙箱状态、Windows 符号链接或旧启动器。复测 TAP（本机留存） · 基线对照（本机留存） |

尚未完成的验证包括其余只登记的控件、菜单和按键的逐项执行，以及需要外部账号、站点、系统状态或真实凭据的功能分支。补验用隔离账号与合成输入，确认实际响应以及重开后的状态，不能将入口显示视为业务通过。正式版的已验范围见下节。增量比对和受保护项见审查记录（本机留存）及清理记录（本机留存）。

### 正式替换续办验收（第 2、3 项，2026-12-18）

环境为 Windows x64 `10.0.26300`、Node.js `24.11.0`。全量模块测试显式使用本机 Codex CLI `0.162.1`。正式工作台、包内程序和回滚程序在各自的独立资料下实测。正式界面使用合成配置与本机回环服务，真实外部账号、站点及在用资料的写入未纳入本次验证。路径与恢复条件见[项目交接](HANDOFF.md#settings-reliability-1-3-222)。

| 范围 | 结果与证据 |
| --- | --- |
| 第 2 项 · 原两项失败 | 写前同批复现两项。写后 6 个测试文件共 50 项通过、0 失败。验证普通与旧历史、无独立最终答复、无效偏移、流式与失败状态、独立资料目录、旧规则目录和 CLI 临时目录。定向 TAP（本机留存） |
| 第 2 项 · 全量复跑 | 最终 169 个测试文件共 1,545 项，1,540 通过、0 失败、5 跳过。跳过 1 项缺少相反的原生沙箱条件、2 项本机无法创建文件符号链接、2 项缺少旧启动器。首轮两项旧失败已通过，另有原生沙箱用例在清理时遇到 EBUSY，单项隔离复测与最终全量均通过，未改此用例。最终 TAP（本机留存） · 首轮 TAP（本机留存） · 独立复测（本机留存） |
| 第 3 项 · 安装包和回滚 | 1.3.222.0 安装包解包 1,601 个文件和 191 个目录，逐项对照候选，已排除候选配置并核对 NSIS 附带帮助程序。1.3.221.0 回滚副本与正式基线逐文件一致。实启回滚 EXE、录入并回读隔离草稿，未发送，退出码 0。包完整性（本机留存） · 回滚完整性（本机留存） · 实启报告（本机留存） |
| 第 3 项 · 隔离包内实测 | 从安装包解出的实际 EXE 运行。新资料和旧资料首次保存并重启回读、损坏保护、文件占用后重试、集成引用写入回读、说明字色共 6 项通过。浅色、深色及近黑背景共 16 处说明文字为纯黑。包内实测报告（本机留存） |
| 第 3 项 · 安装和保护 | 正式安装器退出码 0。正式产品版本 `1.3.222.0`，应用内与唯一卸载登记为 `1.3.222`。安装后校验 1,603 个文件和 191 个目录。安装前后对比了 3,836 个资料文件和 1 个工作区文件及各自目录清单，指纹均一致。安装退出记录（本机留存） · 安装后校验（本机留存） |
| 第 3 项 · 正式入口 | Windows Shell 从已核验的开始菜单链接副本添加隔离参数启动正式 EXE。应用报告 `1.3.222`、使用隔离资料且无凭据，草稿输入及回读一致，未发送，退出码 0。归集临时产物后再次通过同一入口，桌面和开始菜单静态目标均为正式 EXE。入口报告（本机留存） · 归集后复验（本机留存） |
| 第 3 项 · 正式界面 | 实际正式 EXE 共 9 项通过、0 失败。覆盖新资料及缺少 `preferences` 的旧资料首次保存、重启回读、损坏保留、解除占用后重试、集成引用写入和回读、截图批注入口、代表性菜单和按键、说明字色及两种浏览器审批行为。只登记的入口不计为通过。正式界面报告（本机留存） |
| 第 3 项 · 说明文字 | 浅色、深色、近黑自定义背景和深色放大共测量 16 处说明文字，均为 `rgb(0, 0, 0)`，最低测量对比度 18.59。已目视核对用户截图所示句子的深色浅底呈现。正式版截图（本机留存） |
| 第 3 项 · 最终核验 | 归集后复核正式程序清单、两个快捷方式、卸载登记、安装缓存、完整回滚副本和正式资料指纹，全部通过。保留正式验收截图和报告。归集记录（本机留存） · 最终核验（本机留存） |

<a id="chatgpt-fonts-1-3-221"></a>
## ChatGPT 字体统一 1.3.221 验收（2026-12-18）

验收对象为字体候选 EXE（本机留存），应用 `1.3.221`，Windows 产品版本 `1.3.221.0`。Windows x64 `10.0.26300`、Electron `45.0.0`、Node.js `24.11.0`。桌面使用独立资料及合成数据，需要模型的场景接本地回环服务。

| 对象与步骤 | 预期、实际与证据 |
| --- | --- |
| ChatGPT 网页参考 | 未登录中文页，CSS 视口为 1280×720，设备像素比为 1。读到界面字体顺序和代码样式顺序，中文标题、输入提示实际报 Microsoft YaHei UI。测量记录（本机留存） |
| 定向测试 | 外观解析、主题覆盖、设置保留、办公预览、启动、浮条生命周期和包校验共 30 项通过、0 失败、0 跳过。首次新增断言使用了错误的预设代码字体键，定向修正后通过。最终 TAP（本机留存） · 首轮 TAP（本机留存） |
| 实际字体与偏好 | `node tests/appearance-parity-ui.cjs --typography`，8 项通过。默认中文实渲染为 Microsoft YaHei UI，代码为 Consolas。核对正文、输入、表格、行内代码和代码块。两个项目的用户自选样式、CodeMirror、PowerShell 实际输出、Git 差异、主题导入导出、迷你窗口、重启和仅恢复字体全部通过。1064×660 下设置无横向溢出。首轮旧终端按钮定位失效，按真实「视图 → 打开终端」入口复测通过。最终报告（本机留存） · 首轮报告（本机留存） |
| 交付界面 | `node tests/delivery-ui.cjs <候选 EXE> <报告目录> 1.3.221`，11 项通过。保留六段报告、复制、文件、续接、重开及独立窗口。20 组折叠侧栏和 17 组展开侧栏通过，覆盖 360–1420 CSS 像素、深浅主题、模拟显示密度、长中文和发送操作。1.3.220.0 曾有的 360 像素展开溢出在本候选的深浅主题复测中均未复现。交付报告（本机留存） |
| 办公预览 | `SCODEX_RESULTS_SCOPE=office-edit` 运行 `tests/task-results-ui.cjs`，4 项通过。DOCX 与 PPTX 在任务产物中预览、编辑、保存并重开，内容与磁盘回读一致。办公结果（本机留存） |
| 直启与补充窗口 | 凭侧置配置直接启动候选，1 项通过。点击新聊天后输入框获焦，资料为 `candidate/preview-data`，无凭据，退出码 0。直启报告（本机留存）。另用同版 Electron 打开候选 ASAR 的实际启动页和浮条，打印内容版 PDF，3 项通过。浮条实测主题和自选字体切换及停止 IPC，使用替代 Esc 监听器，不调用电脑操控工具。PDF 包含 Microsoft YaHei UI 常规和粗体内嵌子集。补充报告（本机留存） |
| 构建、组件与正式基线 | Vite 和 Electron Windows x64 解包构建退出码 0，保留原有大分块提示。1,601 个文件和 191 个目录，3 个解包原生文件通过校验。9 个运行源文件与构建资源逐项比对哈希。清单记录候选和正式 EXE、ASAR，正式 `1.3.220.0` 仍符合已发布哈希。组件清单（本机留存） |
| 清理 | 字体与办公预览脚本的合成资料已清理。浮条验证的无凭据资料因自动审批拒绝直接删除，已移入「手动删除」并核对原、新路径。保留候选直启资料和有效证据。归集记录（本机留存） |

### Windows 正式版 1.3.221.0 验收

对象为正式 `<正式安装目录>\Scodex工作台.exe`，Windows x64 `10.0.26300`，应用 `1.3.221`，Electron `45.0.0`，测试 Node.js `24.11.0`。真实 Electron 界面、IPC 和隔离文件参与验收，模型响应由本地回环提供。正式回退及版本映射见[项目交接](HANDOFF.md#chatgpt-fonts-1-3-221)。

| 对象 | 结果与证据 |
| --- | --- |
| 安装包、正式目录与回退 | NSIS 封装和解包成功。解包 1,601 个文件和 191 个目录与预期一致，排除候选资料配置。安装执行一次，退出码 0，正式目录 1,603 个文件和 191 个目录通过逐项校验。完整回滚副本逐文件校验并隔离实启，退出码 0。用户资料 3,836 个文件及工作区配置 1 个文件与安装前哈希一致。包完整性（本机留存） · 安装终态（本机留存） · 最终完整性（本机留存） |
| 开始菜单 | 核对实际开始菜单快捷方式目标、工作目录、启动参数和原哈希。Windows Shell 启动该链接的隔离副本，实际进程为正式 EXE。界面显示 `1.3.221`，新聊天的中英文输入回读一致，零提交，退出码 0。清理后按同路径复验通过。首次（本机留存） · 清理后（本机留存） |
| 字体和保存恢复 | 8 项通过，覆盖中文 Microsoft YaHei UI、代码 Consolas、表格、编辑器、终端、迷你窗口、主题导入导出、重启恢复及只恢复字体。两轮即时读取曾测得默认字重。定向采样在页面启动后的 187 毫秒读取 400 字重，此时配置已是 700。292 毫秒时界面实际显示 700。复验等到样式应用再断言，正式应用文件未修改。正式报告（本机留存） · 首次读取（本机留存） · 诊断首轮（本机留存） |
| 自动选路与界面 | 11 项通过。覆盖自动选路、文件写入回读、交付报告、复制、独立窗口、停止与续接。侧栏折叠 20 组、展开 17 组均通过。360 CSS 像素展开侧栏在深浅主题无横向溢出，发送控件可用。显示密度、触控为模拟。正式报告（本机留存） |
| 规则与 Skill | 8 项通过，含发现、加载、嵌套规则写入前披露、禁用、仅对话、规则变化阻断、长等待与停止。另有项目外引用权限 2 项通过。工作区写入权限拒绝项目外引用并保持未写入，隔离的完整访问用例按预期写入并回读。独立回环流程 1 项通过，关联同一个 Skill 的 `applied` 和 `verified`，固定断言及六段报告核验通过。注册表（本机留存） · 引用权限（本机留存） · 独立验证（本机留存） |
| 失败处理和清理 | 安装准备阶段修正打包脚本的预期哈希拼写及回滚夹具未先创建聊天的问题，随后复验均通过。原始日志保留。直接删除临时目录被自动审批拒绝，7 处目录已归集并核对原路径、新路径及文件数量，正式入口随后复验通过。回滚首次（本机留存） · 归集记录（本机留存） |

未重新请求公网模型，前次公网 HTTP 403 仍待恢复访问。登录后 ChatGPT 的普通对话和代码逐项对照、其他操作系统、真实 Windows 显示缩放和多屏尚未验证。候选中办公预览、浮条和 PDF 继续引用上表已验收结果，对应的应用归档与正式版哈希一致。

<a id="handoff-merge-2026-12-18"></a>
<a id="agents-full-sync-2026-12-18"></a>
## AGENTS.md 与交接归并验收（2026-12-18）

[项目根规则](../AGENTS.md)与 Codex 确认稿一致。源码规则模块和正式安装版 `1.3.220.0` 包内模块均加载新版。目录与工作区重合时，源码归为项目规则，安装版归为 Scodex 个人规则。各入口的输入、哈希和本轮计数见规则维护测试交接（本机留存）。文档验收回读两份交接，核对旧界面检查点所对应的三节及归档。未改程序和用户配置，未重跑桌面交互、模型生成或构建。

## 1.3.220 规则与 Skill 注册表（2026-12-18，候选公网主流程及本机补验）

验收对象为 `release/rules-skills-1.3.220-20261218/candidate-final/win-unpacked/Scodex工作台.exe`，应用 `1.3.220`，Windows 产品版本 `1.3.220.0`。环境为 Windows x64 `10.0.26300`、测试脚本 Node `24.11.0`。桌面应用使用 App Server，测试资料和项目文件均隔离。正式安装为另一构建，正式入口结果见下一节。

| 对象、方法 | 预期与实际 |
| --- | --- |
| 上一阶段规则与 Skill 定向测试 | `npm run test:rules` 共 72 项通过，0 失败、0 跳过。覆盖规则上下文、规则文档存储、Skill 目录、上下文、请求、验证、来源扫描和注册表。该结果为沿用证据。 |
| 新增规则场景 | 覆盖 Scodex 根目录与工作区相同的项目规则分类，规则来源注册表的作用域、优先级和上下文指纹。 |
| 新增 Skill 场景 | 覆盖来源 ID、来源范围、可用、阻塞、加载、应用和验证状态，以及移除 Skill 后实时注册表清理。 |

### 隔离候选与公网复测

| 对象、方法 | 预期与实际 |
| --- | --- |
| 构建与组件 | 沿用上一阶段已完成的桌面捕获、Vite 和 Electron Windows x64 解包构建。候选 1,600 个文件和 191 个目录。EXE SHA-256 `0AF699F7836759ED654C6A7B7E861B9CAC029C304557A203EC3F1DC419400EFD`，ASAR SHA-256 `F4CE27BBC7B6DBDFE72FEFB2B4E01C2F06AB5F43746D905275408391FF174D81`。本阶段调用实际包校验器检查该目录，1 个 EXE、3 个 ASAR 解包文件和画布原生模块均通过。候选包证据（本机留存） |
| 回环桌面规则 | `node tests/instruction-skill-ui.cjs` 在同一候选运行，8 项通过、0 失败，程序退出码 0。覆盖自动发现、正文及引用读取、嵌套规则写入前先披露、单项与全局停用、仅对话、规则变更阻断、停止。长时用例经过 125.013 秒收到工具调用，共 3 个回环模型请求，真实文件只写入一次并回读。规则桌面证据（本机留存） |
| 续接、启动和包检查 | 定向测试（本机留存）使用 `response-continuation.test.mjs`、`workbench-startup.test.mjs`、`windows-package-integrity.test.mjs`，12 项通过、0 失败、0 跳过。同一候选的 `tests/delivery-ui.cjs` 使用回环模型，11 项通过，验证停止后保留文件、续接原路线、同一回复与文件未重复写、重启恢复和独立窗口。桌面交付报告（本机留存） |
| 公网规则与 Skill | 真实 `gpt-6.2-sol` 使用 HTTPS 网关和 Chat Completions。通过本机限域中转，仅提交 1 个合成项目回合，禁止重定向，连接自动重试设为 0。8 个模型请求均返回 HTTP 200，回合 50.135 秒，每请求配置最多 1,024 输出 token。客户端配置请求 `low`，中转未观察到实际请求携带推理强度字段。网关未在本报告中提供费用。 |
| 公网可观察结果 | 请求携带个人和项目规则。`skill_search`、`skill_open`、`skill_read`、`write_file`、`read_file` 均成功。项目 Skill 产生 `applied` 记录。独立磁盘读取与工具返回均命中从引用取得的合成标记。终态正文和实际界面六段报告包含两级规则标记和 Skill 名称。测试程序退出码 0，正式连接配置哈希未变，隔离目录已移除。脱敏公网回执（本机留存） |
| 公网试验与修正 | 初次预检判为只读，零公网请求。预检报告（本机留存）。明确写入意图后发出 4 个 HTTP 200，因引用位于隔离项目外导致读取失败。权限报告（本机留存）。移入项目授权范围后 6 个 HTTP 200，工具及回读成功，旧脚本只检查最后一个文本块。旧断言报告（本机留存）。整份答复取证先经 1 个本地替身回合验证再公网复验。采集器复验（本机留存） |
| 清理 | 公网隔离目录及交付桌面的隔离目录均已移除。物理删除另三处本地回归资料的命令被自动审批策略拒绝，未重试。三处试验目录已归集至「手动删除」并核对原、新路径。归集回执（本机留存） |

旧 `tests/chat-continuation-ui.cjs` 两次停在首个操作分组的界面断言，均无用例完整通过。首轮（本机留存） · 复测（本机留存）。现有交付桌面测试补足通用停止和续接结果。中止后重启再接续、输入「继续」及权限切换接续这些旧脚本的细分场景尚未完成验证。公网未验证外部 MCP、正式资料、工作区外 Skill 引用、需要独立命令的 Skill `verified` 状态或长时网关响应。本次验收没有部署该候选，正式入口无需变更即可继续使用。

## 自动选路与交付 1.3.220 正式验收（2026-12-18，完成）

环境为 Windows x64 10.0.26300。候选目录为 `release/automatic-delivery-1.3.220-20261218/candidate-final/win-unpacked`，正式入口为 `<正式安装目录>\Scodex工作台.exe`。两处应用版本为 `1.3.220`，Windows 产品版本为 `1.3.220.0`。正式 EXE SHA-256 为 `e723bdc5a6f94907d3362f90816114b77b5328264eac3b7837c6d5607cdbafd8`，ASAR SHA-256 为 `36d2c6ded9227e3638e190921b13b6e899b5376023c5c79b901f720e7327d481`，均与自动选路候选一致。

| 对象与方法 | 验收结果 |
| --- | --- |
| NSIS 构建与正式替换 | 生成未签名的 Windows x64 安装器，SHA-256 `651b350871a3870ea2d50218c473278ad474db6b076e0a24ae864342c88b501b`。解包 1,601 个文件、191 个目录通过校验。安装执行一次，退出码 0。正式安装 1,603 个文件、191 个目录与清单一致，唯一卸载登记版本为 `1.3.220`。安装包校验（本机留存） · 组件清单（本机留存） |
| 回滚与正式资料 | 完整 `1.3.219.0` 回滚副本共 1,603 个文件、191 个目录，逐项通过哈希校验，在独立资料下启动、检查输入框并正常退出。正式用户资料 3,836 个文件、工作区配置 1 个文件的 SHA-256 与安装前一致。回滚准备（本机留存） · 回滚副本启动（本机留存） |
| 公网 `gpt-6.2-sol` | 正式 EXE、隔离资料、只读权限、两份合成代码。提交 1 个回合，正式工作台记录 3 个 HTTP 200，请求约束为 low、每请求最多 1,024 输出 token、零自动重试。完整结果用时约 35.8 秒，两文件均读取且未改写，正式连接配置哈希不变。一次 `skill_search` 返回技能目录元数据，未打开 Skill 正文。脱敏回执（本机留存） |
| 正式 EXE 主流程与界面 | `tests/delivery-ui.cjs` 使用受控回环模型和隔离资料，11 项通过，覆盖自动路由、六段报告、复制、产物、停止和续接等。折叠侧栏 20 组和展开侧栏 8 组通过，覆盖深浅主题、模拟密度 100%–200%、键盘 Escape 和触控模拟。额外诊断发现 360px 展开侧栏发生 5px 溢出，收起后通过。真实系统缩放、多屏及实体触控设备尚未验证。界面报告（本机留存） · 窄视口诊断（本机留存） |
| 开始菜单正式入口 | 经用户授权备份原快捷方式，仅修改目标及工作目录。正式链接回读无额外参数，Windows Shell 启动隔离测试副本，核对实际进程、`1.3.220` 版本、资料路径和输入回读，零提交、退出码 0。首次检查脚本有语法错误，修复后在同一隔离实例复验通过。属性与哈希（本机留存） · 启动与输入复验（本机留存） |
| 清理和最终复核 | 临时封装、解包和隔离资料已移入「手动删除」目录。`release-transaction.ps1 -Stage Verify` 首次因独立候选运行而退出，候选任务结束后按原脚本复跑通过。两处快捷方式、正式和回滚文件、安装器缓存、唯一卸载登记及用户资料均通过。隔离启动夹具归集（本机留存） · 最终完整性记录（本机留存） |

公网回执仅覆盖本次隔离只读任务。后续修复 360px 展开侧栏布局时，复测该宽度及邻近宽度的深浅主题、长中文报告和发送按钮，并在具备设备时补测系统缩放及跨屏移动。

## 自动选路与交付 1.3.220 候选验收（2026-12-18，完成）

对象为 `<源码目录>\release\automatic-delivery-1.3.220-20261218\candidate-final\win-unpacked\Scodex工作台.exe`，应用 `1.3.220`、产品 `1.3.220.0`。环境为 Windows `10.0.26300`、Electron `45.0.0`、Node `24.11.0`。候选使用独立 `preview-data` 和受控回环模型，未读取正式资料或调用公网模型。

| 对象、方法 | 预期与实际 |
| --- | --- |
| 定向模块 | 执行 `node --test tests/architecture-routing.test.mjs tests/chat-policy.test.mjs tests/delivery.test.mjs tests/delivery-report.test.mjs tests/agent-runtime.test.mjs tests/conversations.test.mjs tests/message-progress.test.mjs tests/message-presentation.test.mjs tests/message-files.test.mjs tests/task-file-changes.test.mjs tests/task-results.test.mjs tests/model-center.test.mjs tests/model-routing-upgrade.test.mjs tests/permission-policy.test.mjs`。共 249 项，249 通过、0 失败、0 跳过，详见模块日志（本机留存）。 |
| 桌面主流程 | 执行 `node tests/delivery-ui.cjs <候选 EXE> <报告路径> 1.3.220`。11 项全部通过，覆盖自动入口、路线预览和真实写入回读、六段报告、折叠用时、最终复制、产物预览及范围切换、重启和独立窗口、窄视口深色 125% 模拟、文件变化与撤销、已验证图片路由、停止后续接、连接失败重试。桌面回归报告（本机留存） · 最终截图（本机留存） |
| 启动预览 | 使用新 profile 启动候选并检查旁侧资料路径、凭据隔离和正常退出，1 项通过。启动预览报告（本机留存） |
| 构建与组件 | Windows 捕获组件、Vite 和 Electron Windows x64 解包构建均退出 0。候选 1,601 个文件、191 个目录及 3 个解包原生组件通过校验。候选 EXE SHA-256 `e723bdc5a6f94907d3362f90816114b77b5328264eac3b7837c6d5607cdbafd8`，ASAR SHA-256 `36d2c6ded9227e3638e190921b13b6e899b5376023c5c79b901f720e7327d481`。组件校验日志（本机留存） |
| 正式版基线 | 正式安装 `1.3.219.0` 的 EXE SHA-256 `03728aeda0c672793f6c2614138c958efa988abf8c43d9237b8423b8b28f583b`、ASAR SHA-256 `0d0a1fc56be8316cb55d4fcbd244b45d568cf518a0f7c8e358346fc95a888b3a` 未变化。没有执行正式替换、安装器发布、回滚或公网试发。 |
| 配置恢复 | 本轮误加的个人配置 `agents.max_threads = 10` 已恢复，配置哈希和恢复动作见配置恢复记录（本机留存）。 |

| 未覆盖与复测条件 | 结论 |
| --- | --- |
| 公网和真实账号 | 未验证。需要明确账号、模型、用量范围和隔离资料后，才能补做真实服务验收。 |
| 正式入口 | 未验证 1.3.220 的正式安装行为，因为本轮明确保留正式 `1.3.219.0`。正式替换前需重新核对安装包、回滚副本、组件清单和正式入口。 |
| 视觉范围 | 窄视口、深色和 125% 模拟比例只覆盖报告记录的候选窗口和合成资料，其他显示器、多屏和系统缩放未覆盖。 |

本轮最终证据以 `candidate-final`、`desktop-rerun` 和 `preview-final` 为准。早期失败候选和中间回归副本已移入手动删除目录（本机留存），未删除正式程序、用户资料、回滚资料或必要证据。

<a id="scodex-formal-1-3-219"></a>
## 1.3.219 本机正式更新验收（2026-12-18，完成）

对象为 `<正式安装目录>\Scodex工作台.exe`，Windows x64 10.0.26300、Electron 45.0.0、Node 24.11.0，应用 `1.3.219`、产品 `1.3.219.0`。正式功能复测只使用回环模型和独立合成资料；复用候选阶段 87 项模块结果，不计为本次运行。

| 步骤、方法 | 预期与实际 |
| --- | --- |
| 1 · 目标基线（本机留存） | 旧版 `1.3.217.0` 组件逐项匹配，核实三个快捷方式及两处同标识的登记键，其中一处仅是安装位置、快捷方式辅助信息。 |
| 2 · 安装包（本机留存）、旧版回滚（本机留存） | NSIS 构建与解包均退出 0。1,600 个已验收程序文件逐项匹配，另有 1 个已核验的 NSIS 辅助组件；没有候选预览资料配置。安装包 SHA-256 `7C70F4759C4298BDD8A082B98CFE170BE301E50F9EFF5140A4C4DCC3D4016BDC`。旧程序 1,603 个文件、3 个快捷方式、2 个注册表导出及旧缓存备份均核验，旧版隔离入口退出 0。 |
| 2 · 安装器生命周期（本机留存）、占用保护（本机留存） | 同一模板与单登记配置，使用独立 GUID 和测试程序。双键升级后变为一键一入口；重装自动定位同路径；实际卸载移除安装目录、入口和登记，不删测试资料；恢复旧程序和登记后可再卸载。占用时安装器退出 2，原进程继续运行且未安装。最初 QA 封装失败是夹具缺少 `resources` 目录，初次日志（本机留存）；补齐后验收通过。 |
| 3 · 正式安装执行（本机留存）、组件（本机留存） | 指定原目录执行一次当前用户安装，退出 0；1,603 个文件、191 个目录逐项通过。安装增加卸载程序和图标；显示 `1.3.219` 的唯一登记同时保留安装位置、桌面快捷方式名称和有效卸载命令。安装器缓存与正式包哈希一致。 |
| 4 · 正式 EXE（本机留存）、复测日志（本机留存） | 实际运行 `node tests/skill-folder-source-ui.cjs <正式 EXE>`，退出 0。目录 Markdown/TXT 正文只进当前请求；权限或目录失效零请求；聊天落盘和重开只留标签，下一轮不回传正文；停止、混合附件澄清及回环 400 兼容通过。 |
| 4 · 桌面入口（本机留存）、最终结果（本机留存） | 两个开始菜单入口均不存在。Windows Shell 从桌面快捷方式的隔离副本启动并正常退出。最终核对只留一个桌面入口和一个卸载登记，1,603 个正式程序文件及 1,603 个旧版回滚文件完整，3,834 个原资料文件和 1 个工作区文件逐项哈希未变。13 项临时目标已归集（本机留存）。 |

不在正式资料上演练卸载、回滚或发送；未验证公网模型。原正式资料只做完整性读取。物理删除归集的临时件不是使用前置条件。

<a id="scodex-folder-b-1-3-219"></a>
## 文件夹附件 B 验收（2026-12-18，完成）

对象为 `release/folder-context-b-1.3.219-20261218/candidate/win-unpacked/Scodex工作台.exe`，应用 `1.3.219`、产品 `1.3.219.0`。使用 Windows 10.0.26300、Electron 45.0.0、Node.js 24.11.0；模型只接本地回环服务，资料为独立合成目录，不导入正式用户数据。

| 对象 | 预期、实际与证据 |
| --- | --- |
| 模块初测与修复 | 14 项初测 11 通过、3 失败，复现空白/无效正文计数、嵌套目录枚举顺序及解析后撤权中断问题。初测（本机留存） |
| 定向模块 | 7 个文件共 87 项通过、0 失败、0 跳过。包含真实 Markdown/TXT、UTF-16、硬链接和目录联接、排除目录、超大文件、深度、20/50 文件额度、300 条目、正文 20 Ki 字符、撤权与路径变动。命令及结果（本机留存） |
| 读取上限 | 每请求最多 10 个目录；每目录 300 个当前层级项、扫描 300 项及深度 3；每目录 20 个文本文件，每请求 50 个正文读取尝试；单文件 1 MiB、全请求正文 20 Ki 字符、目录与正文合计最多 64 Ki 字符。隐藏、排除目录及符号链接过滤；硬链接文件拒绝读取。 |
| 构建 | 捕获组件（本机留存）、Vite（本机留存）、解包构建（本机留存）均退出 0；资源与 3 个 ASAR 解包文件通过构建钩子检查。保留既有主分块偏大提示。 |
| 实际程序首次 | 运行 `node tests/skill-folder-source-ui.cjs <本候选 EXE>`；目录正文发送、落盘仅留名称、重开及下一轮隔离、失效目录零出站均通过。随后旧技能导航定位失败并退出 1；测试定位已按实际侧栏修复，程序行为未改。另存首次日志（本机留存）。 |
| 实际程序复验 | 同一候选脚本完整退出码 0。最终日志（本机留存）与回执（本机留存）：菜单和卡片说明正确，目录 Markdown/TXT 正文及两层路径仅进本轮请求，绝对路径不出站；聊天落盘、关闭重开仅保留文件夹名称；下一轮不再包含原文。缺失目录零出站，混合附件两次澄清不调用模型，随后明确任务只发送一条无工具文本请求。文件夹与聊天权限拒绝均无出站，停止及重开、正常文件读取兼容均通过。回环模型与合成资料；真实外部服务未测试。 |
| 直接启动与组件 | 新建 profile 的启动验收（本机留存）：版本 `1.3.219`、独立 `preview-data`、无凭据、ChatGPT 外观预设及跟随系统；退出码 0。应用初始焦点未自动落在输入框；实际验证点击“新聊天”后成功聚焦。候选1,601 个文件及 191 个目录（本机留存）逐项有 SHA-256，ASAR 与核心源码、渲染资源及运行时版本元数据一致；3 个解包原生文件经包校验。正式 EXE `1.3.217.0` SHA-256 保持 `9595BA1881C59E0647C1CC3B7C52AD227705553C6BD3531C2AC1AE740EED7E0F`。 |
| 界面证据 | 实际候选附件界面（本机留存），结论仅适用于记录的合成资料、窗口和操作状态。 |
| 复测与清理 | 捕获助手中间 `.obj` 已移除，实际候选运行产生的隔离系统临时目录由验收脚本清理；候选、profile、基线、日志与清单保留。清理记录（本机留存）。 |
| 最终复核 | 逐项哈希与验收复核（本机留存）重验 11 个写入基线、候选全部 1,601 个文件、191 个目录、extraResource、正式版哈希、测试计数、版本、编码和清理状态。 |

<a id="scodex-ui-rewrite-1-3-218"></a>
## ChatGPT 风格全界面重写验收（2026-12-18）

对象为同一份 Windows x64 候选 EXE（本机留存），应用 `1.3.218`，Windows 产品版本 `1.3.218.0`。环境 Windows 10.0.26300、Node.js 24.11.0、Electron 45.0.0。实际窗口经 CDP 驱动，模型与网站测试用 127.0.0.1 回环服务和合成资料。各行计数按报告独立统计。

| 对象 | 方法、终态与证据 |
| --- | --- |
| 候选直接启动 | 使用同目录 `scodex-local-profile.json` 决定资料位置，诊断端口仅用于观察。新聊天输入框获焦，默认 ChatGPT 跟随系统，无旧凭据，退出码 0。启动回执（本机留存） |
| 单侧栏和设置入口 | 12 项检查通过。覆盖 12 个导航、22 个设置分类、项目展开及更多、未读同步、历史位置、长中文展开和还原、拼写保存与实际输入框状态。1278×950、1080×700、1366×768、1920×1080 各做 100%、125%、150% 的 12 组渲染模拟。650×420、125% 下菜单在视口内。报告（本机留存） |
| 实际窗口续验（2026-12-18） | 候选 `1.3.218.0`、当前显示器 `2560×1440`；`GetDpiForWindow`、`GetDpiForSystem`、显示器有效 DPI 均为 96（100%），窗口 `1496×948`，未更改系统设置。实际打开文件与代码、版本控制、最近、定时任务、团队任务及电脑工作台；定时任务显示空状态，团队页仅查看空白成员凭据表单，未登录。设置中 22 个分类均在导航树可见，外观显示 ChatGPT 主题预设和跟随系统。候选空白输入框显示合成中文后清空，未发送。窗口树和即时截图在本轮查看，未另存截图。 |
| 聊天 | 12 项通过。覆盖会话标题菜单、摘要与来源、操作分组与失败、复制、图片、回到最新、390 像素窄视口弹层、重开读回。报告（本机留存） |
| 外观与窗口 | 7 项通过。旧主题、独立明暗、对比度、字体与代码字号、主题导入导出、设置持久化、项目切换及迷你窗口。报告（本机留存） |
| 模型和协作 | 模型入口 30 项、角色协作 10 项、文件双复核 1 项通过。包括选模、状态、切换和接续、权限、跨账号拒绝或一次发送、代理失败、历史与角色配置。模型（本机留存） · 角色（本机留存） · 产物（本机留存） |
| 草稿与专业工具 | 草稿界面 12 项通过，验证项目隔离、绘图、附件、首发、重启及真实文件读取。浏览器截图及回填 3 项、Excel 汇总及重开 3 项通过。草稿（本机留存） · 浏览器（本机留存） · 表格（本机留存） |
| 构建与组件 | `npm.cmd run build:desktop-capture`、Vite 7.3.7、electron-builder 26.15.3 Windows x64 解包构建成功。资源与 3 个 ASAR 解包文件已验证。检查 7 个运行时入口文件与 ASAR 相同。1,601 个文件、191 个目录（本机留存） |
| 模块回归 | 全量记录为 1,497 项中 1,490 通过、2 失败、5 跳过。会话助手原 `EBUSY` 失败在本轮按 `node --test --test-name-pattern='real Windows helper records missing executables and applies a retry delay' --test-reporter=tap tests/session-background.test.mjs` 单项复测通过（1/1，退出码 0）；不改写原全量计数。跳过项为 Windows ProcessContainer 分支当前可用、两项文件符号链接权限不足、两项旧启动器缺失。拖入文件夹失败的固定夹具只列出 `readme.md`，实际断言失败文本显示 `正文读取 0 个`，测试仍匹配不存在的 `不读取文件正文` 文案；该夹具未注入读取函数计数，因此此文案差异不足以证明读取了正文，也未覆盖真实文本读取行为。A/B 当时待选，后续已采用 B，见[1.3.219 候选验收](#scodex-folder-b-1-3-219)。全量日志（本机留存） |
| 未覆盖和恢复 | 本次原生 DPI 只验证当前 96 DPI 显示器；未变更 Windows 显示设置，其他 DPI 和多屏待验。真实账号和外部服务未验。用户录屏 `1.mp4` 因浏览器安全策略拒绝本地 `file:` 地址而未查看；不尝试其他方式绕过，需用会话内可查看的截图或时间点补充。候选仍可独立预览；正式 `1.3.217.0` 及哈希维持原状。 |
| 清理 | 两次隔离启动路线分别记录。自动审批只拒绝了早期独立后台 Vite 命令，后续使用仓库自带隔离入口验收。首轮旧候选及两份定位构建按哈希归集，测试占用夹具已单独移入同一个手动删除目录。归集清单（本机留存） |

源码阶段的隔离窗口验证了新增模型连接与暗色窄窗焦点。源码阶段回执（本机留存）。16 步的实施和恢复说明见[项目交接](HANDOFF.md#scodex-ui-rewrite-1-3-218)。

## 1.3.217 源码仓库同步验收（2026-12-18）

对象为 `song123-jian/-0:main` 的 `b9cd25c3582d54e2bc2c25527ce67b1f1c7dc150`。项目版本 `1.3.217`。工作树位于 `<Codex资料目录>/worktrees/source-sync-1.3.217-20261218/Scodex`。模块执行环境为 Windows x64 和 Node.js `v24.11.0`，未使用或修改正式数据。

| 对象 | 实际方法与结果 |
| --- | --- |
| 首批模块 · 通过 | 以首批冻结输入运行 27 个定向模块测试文件，273 通过、0 失败、0 跳过，退出 0。首批日志（本机留存）。覆盖范围不延伸至补充界面变更。 |
| 补充模块 · 1 项失败 | `node --test --test-reporter=tap tests/settings.test.mjs tests/navigation.test.mjs`，子进程 `NODE_PATH` 复用本机依赖。预期均通过，实际 13 通过、1 失败、0 跳过，退出 1。`tests/settings.test.mjs:29` 预期 `Microsoft YaHei`，实际 `system`。补充日志（本机留存）。首次因缺少 `@iarna/toml` 未进入断言，未纳入 14 项结果。 |
| 补充语法 · 通过 | esbuild `0.28.2` 检查 3 个 JSX 与 1 个 CSS 的转换，无警告。`tests/chat-reference-parity-ui.cjs` 的 `node --check` 通过。未运行桌面界面，也未生成构建产物。结果（本机留存）。 |
| 文档与远端 · 通过 | 按明确清单验收 9 个补充变更。检查 Markdown 相对引用、UTF-8 无 BOM、中文及原始换行。读取远端 `main`、抓取对应提交，逐个比对 775 个文件的路径、模式、大小和 SHA-256，全部一致。逐文件核验（本机留存）。 |
| 范围外或尚未验证 | 补充快照的实际 Electron 界面、从零构建和安装更新均未验证，本轮未发送公网模型请求。界面改造阶段需要核对默认字体约定，复测设置、导航和受影响的真实桌面流程。 |

## 1.3.217 本机正式版验收（2026-12-17）

对象为 Windows x64 正式程序 `<正式安装目录>\Scodex工作台.exe`。安装登记和应用为 `1.3.217`，产品版本为 `1.3.217.0`。系统内核 `10.0.26300`，Electron `45.0.0`，Node.js `v24.11.0`。模型与代理均使用回环服务及合成资料。正常用户配置未载入测试进程。

| 步骤 | 实际方法和结果 |
| --- | --- |
| 1 · 标准构建 | `npm.cmd run dist:installer` 在冻结目录退出 0。1,496 项 Node 测试中 1,491 通过、0 失败、5 跳过。跳过 5 项涉及环境具备 ProcessContainer 而无法测缺失分支、无文件符号链接权限 2 项、旧启动器缺失 2 项。 隔离源码桌面回归、捕获助手、Vite 与 NSIS 成功。已签名的 Codex CLI `0.162.1`仅用于本轮 App Server 测试。构建日志（本机留存）。 |
| 2 · 候选 | 解包完整性（本机留存）确认1,601 个文件和 191 个目录与构建输出逐项一致。捕获助手、Windows 沙盒、翻译资源、本地模型运行时和工作区工具包已纳入清单。实际 EXE 跑角色协作 10 项（本机留存）和文件双复核 1 项（本机留存），均退出 0。 |
| 3 · 正式安装 | 安装执行（本机留存）及入口登记（本机留存）通过。正式目录1,603 个文件和 191 个目录，含两个卸载组件。旧版备份核对 1,606 个文件、三个快捷方式和两个登记项。回退副本启动（本机留存）为 1.3.216，退出 0。 |
| 4 · 正式流程 | 对正式 EXE 执行 `node tests/model-center-ui.cjs <正式 EXE> 1.3.217 <证据目录> --roles-only`，再用 `--role-artifact-only`复验落盘。角色 10 项（本机留存）和文件 1 项（本机留存）全部通过。覆盖六档、勾选角色与必需项、跨账号确认、附件摘录、自动档、去重、取消与重开、切换主控、项目与全局默认。两位复核收到同一产物指纹。560 × 660、125% 下检查角色面板。 |
| 4 · 清理后 | 完整性复核（本机留存）确认安装组件、三个入口及11 个受保护业务与配置文件哈希未变。Windows Shell 从桌面快捷方式隔离副本启动，版本正确，显示自动档与 1 至 6 档，切换六模型后结果复核已勾选，程序退出 0。回执（本机留存）。 |
| 4 · 复测诊断 | 首次入口检查（本机留存）因空资料无连接目录未显示角色入口。合成配置初测（本机留存）只填主控绑定，经加载规则复现（本机留存）确认必须包含六模式绑定。修正临时夹具后在同一正式程序复验通过。无需修改正式程序。 |
| 5 · 待验证 | 尚未做本轮公网网关试发或计费验证。需两个已保存的连接名称及明确的各自试发范围。正式版的回环验收已完成。 |

发布与恢复记录（本机留存）包含安装包、组件与 SHA-256、备份、清理清单（本机留存）和复验。两处编译、解包副本共 31,903 个文件 已移入项目的「手动删除」。候选、正式和快捷方式的隔离资料均已正常清理。

## 1.3.217 多模型角色协作验收（2026-12-17）

Windows x64 `10.0.26300`、Node.js `24.11.0`、Electron `45.0.0`、Vite `7.3.7`。对象为 `8d78d3b` 基线上的当前源码和[桌面脚本](../tests/model-center-ui.cjs)，两组连接及独立代理均指向 `127.0.0.1`。应用使用真实 Electron 窗口、渲染、IPC 和隔离资料。服务返回合成结果，未加载正式凭据。

| 对应步骤及证据 | 方法、预期与实际 |
| --- | --- |
| 1 至 4 · 模块日志（本机留存） | 日志首行是 18 个文件的定向命令。实际 234 通过、0 失败、0 跳过。覆盖角色启用组合、模型去重、旧选路、权限与预算、必需角色、停止与超时、续接防重放及历史。 |
| 1 至 5 · 开发入口 10 项（本机留存） | `node tests/model-center-ui.cjs --source-dev 1.3.217 <新证据目录> --roles-only`。真实 Vite 开发服务和 Electron。各档无工具任务发出预期的 1 至 6 次请求。跨账号取消零请求，允许后用正确账号和代理。附件作用域、自动档、去重、真实取消、切换主控、退出续接以及默认回读全部通过。560 × 660 和 125% 下角色面板无横向溢出。 |
| 3、5 · 实际文件 1 项（本机留存） | `node tests/model-center-ui.cjs --source 1.3.217 <新证据目录> --role-artifact-only`。主控在隔离项目写入一份文件。对落盘字节算 SHA-256，两位无工具复核收到的文件数、回复版本和产物指纹一致。主控因工具来回发出 3 次请求，属于同一模型。 |
| 4、5 · 旧入口 30 项（本机留存） | `node tests/model-center-ui.cjs --source 1.3.217 <新证据目录>`。导航、模型与连接、账号与协议、旧快捷协作、修复和用量通过。生产预览再次构建成功，生成的资源文件名与旧入口回归一致。 |
| 已处理的早期失败 | 初始报告（本机留存）未打开连接编辑器。扩展中间轮（本机留存）的取消断言未观察到服务端断开。增加指针目标稳定检查、可信点击回读和连接编辑器等待后，生产预览角色 10 项（本机留存）及最终开发入口均通过，回环确认在超时前取消。实际文件首轮误用固定回复匹配来识别复核，改按回执字段复验通过。 |
| 开发入口修正 | 修正前探测（本机留存）显示 Vite 开发入口把角色模块作为原始 CommonJS 返回。[Vite 配置](../vite.config.js)补上角色模块及组件路径的导入转换，最终开发入口跑通。生产预览构建仍提示主包偏大。 |
| 清理和未覆盖 | 最终三个桌面脚本和 Electron 均正常退出。隔离资料、临时项目及开发缓存已清理，保留回执和日志。本节为源码验收。后续安装与正式入口见上方正式版本记录。公网模型行为、供应商别名及服务账单仍需在明确范围后验证。 |

## 1.3.217 模型与连接验收（源码）

2026-12-17，Windows x64、Node.js 24.11.0、Electron 45.0.0、Vite 7.3.7。[桌面入口](../tests/model-center-ui.cjs)通过独立资料启动工作台，主窗口与窄窗口均使用 `index-CrzddCIc.js` 和 `index-DU2ib59D.css`。界面操作使用 127.0.0.1 合成账号、回环代理和模型，公网验证单列。

| 场景 | 预期与实际 |
| --- | --- |
| 模块日志（本机留存） | 首行是可复用的 21 文件定向命令。240 通过、0 失败、0 跳过。覆盖旧会话、空配置、服务身份、拒绝推理强度时禁止二次试发、备用模型、冲突与过期响应。 |
| 主窗口 22 项（本机留存） | `node tests/model-center-ui.cjs --source 1.3.217 <新目录>`。指针实测选模 2 次、更换默认 2 次、添加连接 4 次按钮操作（不计文本录入）、从错误直达修复 1 次。四次切换均恢复焦点。搜索、键盘、草稿与附件保留、失败不保存、重复提交只试发一次、账号隔离、代理拒绝不绕行、四用途三协议和退出重开均通过。 |
| 接续与诊断 | 选模后旧请求保持，点击接续才改走所选模型。回环代理转发取消，旧请求在超时前关闭，目标模型完成回复。工具、图片与压缩三种筛选命中相同模型，切换筛选额外请求为 0。验证了重测、测速、用量和导入导出。 |
| 窄窗口 2 项（本机留存） | 上述命令另选新目录并追加 `--entry-layout-only`。目录 404 后手填模型，弹窗移除时输入框已聚焦，原草稿保留，可直接继续输入中文。520 × 620、深色、125% 下 60 字别名分 3 行无横向溢出。主窗口另验 960 × 700、减少动效和 650 × 420 菜单。两个进程均正常退出并清理隔离资料。 |
| 默认连接单次试发（本机留存） | 首次独立资料未绑定原 Windows 加密上下文，发送前停止。按现有隔离用例载入系统保护信息并离线自检后，通过 `modelConnection.test` 短试发入口验证已保存默认连接。2026-12-17 12:22:02 UTC，仅 1 个 POST，`gpt-6.2-sol`、Chat Completions、仅“你好”，HTTP 200，6,307 ms 收到有效正文。无附件、历史、工具、重试、重定向或保存。正式配置 SHA-256 前后一致，临时资料已清除。此单次授权已使用。 |
| 定位与修复 | 已修复旧资料无密钥时的预置占位、快速 Esc 重开残留搜索、压缩筛选漏项（本机留存）和保存后失焦（本机留存）。附件断言等待加载完成。测试代理原先未转发取消，现明确校验旧请求已取消并检查代理异常。最终报告无代理、服务或清理错误。 |
| 并行修改后的复测 | 会话与选模 60 项（本机留存）通过，包含在前述 240 项范围内。复测出现手填后失焦（本机留存），关闭瞬间检查（本机留存）复现。弹窗清理和焦点恢复改到同一次界面更新，仅返回原会话。主题切换曾读到浅色背景（本机留存），现先确认浅色，再等深色背景和减少动效生效后核对实际颜色。最终默认按钮对比度 12.84∶1。 |
| 范围与清理 | `node tests/skill-folder-source-ui.cjs` 另验附件和权限兼容。Vite 构建通过，保留主包体积提示。公网未覆盖工具、图片、压缩或完整聊天。正式 1.3.216.0 和并行便携件不属于本轮源码验收。旧回归副本因自动审批限制已转至手动删除（本机留存），7 个目录、11 个文件待手工清理。 |
| 五组隔离验证（本机留存） | 2026-12-17 12:41:59 至 12:43:21 UTC。离线预检覆盖 5 组模拟账号，以及目录拒绝、重定向、无匹配、限流和空回复。随后从独立内存配置用 `modelConnection.models` 查目录，选同系列文本模型，经 `modelConnection.test` 和 `requestConnectionSample` 从 Node 直连网关。目录 5 次 GET 均返回 200，5 次 POST 均用 Chat Completions，仅“你好”，输出上限 256。禁用切换线路、重定向、重试和额外能力探测。 |
| 有效回复 | GPT `gpt-6.2-sol` 返回 200，耗时 3,031 ms。Grok `grok-4.7` 返回 200，耗时 6,439 ms。 |
| 未收到有效回复 | Claude Kiro `claude-sonnet-4-6` 返回 503，耗时 20,712 ms。聚合国模 `glm-5.3-flash` 返回 502，耗时 6,480 ms。Gemini `gemini-4-carbon` 返回 404，耗时 694 ms。未确认上游原因、其他模型和其他协议的可用性。 |
| 证据与复测 | 只保留脱敏结果，未写配置或保存回复正文，无历史、附件或工具。验证前后正式配置 SHA-256 一致，回执 SHA-256 为 `319a97aa6fcf7ad3bf884474a679291be5900df4dbe02138196e7c6aee3a01c2`。本次 5 组与此前默认连接单次试发分开计数。单次授权均已用完，再发需另行授权。 |

### 本轮执行（1.3.217 隔离候选，2026-12-17）

候选入口（本机留存）为 Windows x64 已打包程序，应用 `1.3.217`、Windows 产品版本 `1.3.217.0`、Electron 45.0.0，桌面报告的 Windows 内核版本为 `10.0.26300`。使用回环模型服务、合成账号、代理和隔离资料操作实际界面。上下文用例通过实际 EXE、界面、进程间通信及本地持久化执行，模型响应由回环服务提供。测试计数按各套报告单列。

| 对象及证据 | 经过与终态 |
| --- | --- |
| 定向模块（本机留存） | 15 个测试文件，209 通过、0 失败、0 跳过。首行保留命令，覆盖路由、连接、代理、推理、压缩、用量、只读协作及 Windows 包完整性。 |
| 隔离候选桌面（本机留存） | `node tests/model-center-ui.cjs <候选 EXE> 1.3.217 <新证据目录>`。30 项通过，退出码 0。普通发送无额外点击，主调用一次。跨账号历史拒绝时零出站，授权后发一次。分别验证独立代理拒绝时保持隔离、失败直达原连接、回复与本轮用量相符、改价保留历史、协作失败或取消保留主回复以及重开后读回结果。深色、窄窗口、键盘与减少动效的相关检查通过。 |
| 断线恢复（本机留存） | `node tests/model-network-recovery-ui.cjs <候选 EXE> <新报告路径> 1.3.217`。流中断、响应头前断开、重试耗尽、关闭重试、取消、文件记录覆盖不全 6 项通过。确认未知交付结果不自动重发，已完成操作保留，适用场景可手动接续，覆盖不全禁用整批撤销。报告内 ASAR 哈希与候选一致。 |
| 原生压缩（本机留存）及 Responses 压缩（本机留存） | 两组各 3 项通过。原生手动压缩保留完整聊天，重开可恢复，失败或停止不覆盖聊天。Responses 自动压缩后携带实际工具结果继续，手动及自动检查点重开可复用。复测用 `tests/context-compaction-ui.cjs`，`SCODEX_COMPACTION_SCOPE` 分别设 `native-context`、`responses-context`，并将 `SCODEX_COMPACTION_EXE` 和 `SCODEX_COMPACTION_OUTPUT` 指向候选及新证据目录。 |
| Electron 传输（本机留存） | Electron 45.0.0 独立传输实测 6 项通过。覆盖保留显式认证、隔离浏览器会话 Cookie、拒绝重定向、取消、注入系统传输错误后使用实际 Node 回环路径，以及 HTTP/1.1 与 HTTP/2 下未知是否已交付时禁止重发。 |
| 独立入口（本机留存） | 不传资料参数直接从候选 EXE 启动，检查 1 项通过。应用报告 `1.3.217`，使用旁侧 `preview-data`，未发现生产凭据，正常退出。 |
| 构建日志（本机留存）及候选清单（本机留存） | Vite 构建通过，提示部分分块偏大。electron-builder 26.15.3 构建 Windows x64 候选，发行资源校验通过，含 3 个 ASAR 解包文件。收尾核对 1,603 个候选文件及 22 份证据，ASAR SHA-256 为 `ac40a158f826e4447ee579ce15dc28129bfd987c00c7972a9054e446510ce30c`。 |
| 早期未通过的运行 | 保留首次流中断报告（本机留存）、复测报告（本机留存）及响应头场景报告（本机留存）。断言和中断用例当时尚未通过，未纳入成功计数，以上最终候选报告覆盖对应场景。 |
| 归集与正式版本（本机留存） | 归集 10 个目录及两个独立测试文件，清单为 `closed`，所有原位置无残留，保留最终候选、隔离资料、基线及定位证据。因自动审批拒绝永久删除，待手工处理的内容集中在项目「手动删除」对应子目录。正式产品版本 `1.3.216.0`，EXE SHA-256 为 `7c67252bd976aead1f40aba98f87c2d8a883df87ee2156887ca70c4adbc04a10`，与归集前一致。 |
| 证据边界与补验 | 打包输入（本机留存）与收尾期间的工作区核对时，发现源码和 `tests/model-center-ui.cjs` 均有变化。验收结论只适用于固定候选和已记录的运行结果。复用上表命令前先核对测试脚本，若交付新源码则用新候选验受影响流程。本轮无公网请求、正式安装替换或配置更改。公网能力、真实容量及首字耗时未补验，需适用账号和明确用量范围后另行验证。 |

## 1.3.217 ChatGPT 对标最终验收（2026-12-17）

Windows x64，系统 10.0.26300，Node.js 24.11.0、Electron 45.0.0。模块测试使用本机签名有效的 Codex CLI 0.162.1。操作真实 Electron、Windows 窗口、IPC、沙盒和项目文件，模型使用隔离回环响应。成品界面验收使用 `release/competitor-1.3.217-final/win-unpacked`，与便携 EXE 解出内容逐项匹配。验收后该副本已移入手动删除目录。每行计数按该行报告统计，未跨轮累加。

| 范围 | 方法、终态与证据 |
| --- | --- |
| 构建前置 | 首次冻结目录缺少本机资源，7 项沙盒用例失败，另有 1 项测速夹具缺少已保存的服务。挂接本机资源，测速先保存隔离服务。定向 24 通过、1 跳过。第二轮冻结 736 项，执行 `npm run test` 共 1,464 项，1,459 通过、0 失败、5 跳过。本机已有 ProcessContainer 跳过缺失分支 1 项，Windows 文件符号链接权限不足 2 项，缺旧启动器 2 项。初次日志（本机留存） · 定向复测（本机留存） · 最终模块（本机留存） |
| 构建及成品 | 本机源码快照（本机留存）内运行 `npm run build`，保留主包体积提示。通过 `local-portable.cjs` 的 final 阶段调用本机 Electron、NSIS、7-Zip。解包核验 1,603 个文件，额外文件 0。未签名 Windows x64 EXE（本机留存） 版本 1.3.217，SHA-256 `62f24e69f03f10cb0153d57025d59c30b8c718c898e6a09279aea9ad47527ca7`。内层运行时版本 Electron 45.0.0，应用归档 SHA-256 `9742b7e077665ad9f522a88aeed533b25077e00ce7ebddaf9f9d4c6b8aa0e1bf`。Vite（本机留存） · 打包（本机留存） · 组件清单（本机留存） |
| 1–3 | 草稿与输入 12 项（本机留存）通过。资源管理器原生混合拖放（本机留存）通过，覆盖文件夹和 Markdown 系统顺序、移除恢复焦点、760 × 690 窄窗、960 × 752 卡片、只读澄清、回环 400、停止重开和权限拒绝。早期遮挡在当前交互桌面复验通过。 |
| 4 | 模型中心 22 项（本机留存）通过。实际选模、独立代理、各服务保存与切换、协议、图片和压缩重测、焦点、深色及短窗可用。模块用例另核对路径与模型 404、401、403、429 及超时。 |
| 5 | DOCX 5 项（本机留存）通过，含隔离入口、带附件执行与回读、拒绝授权、保留同名文件、停止重开续接。 |
| 6 | 包内 MXC 1.1.0 四项（本机留存）通过。项目内可写、项目外拒绝、只读可读禁写，随包 Node 执行相对路径测试成功。便携入口（本机留存）启动后检查加载的归档、首条带附件消息、单次生成、提示栏移除及顶栏预览，正常退出。 |
| 7–9 | Excel 3 项（本机留存）、项目资料和记忆 5 项（本机留存）、插件和应用快照 3 项（本机留存）均通过。核对十进制汇总、两项目隔离、停用及重开、窗口裁剪像素和三种不可用状态。 |
| 10–11 | 项目研究 3 项（本机留存）及持续目标和定时任务 4 项（本机留存）均通过。两份 IANA 正文、一个 404、本地 Markdown 与引用逐条核对。暂停、重开和产物冲突拦截、HTTP 503 留档及防重通过。成品总记录（本机留存） |
| 桌面切换 | 1.3.216.0 原安装版位于 `<正式安装目录>\Scodex工作台.exe`，已核对原安装组件清单（本机留存）及程序哈希。原链接备份（本机留存） SHA-256 `dbd45d26174e6a31aed4fee48e0f230d72f9a8ab3fb836b185ebf7fcc21cd91e`。恢复时先正常退出，再将备份按原名恢复到桌面。切换记录（本机留存）确认新链接 SHA-256 `8ff6c72deb1b5b526705fe37ea4b73c3f3d45b5fb09d1476d6b1241d54a0d677`，快捷方式隔离复验（本机留存）前后检查的 4 个业务文件哈希一致。 |
| 源码启动 | 旧参数转义错误已改为 Node 参数数组。清理后隔离复验（本机留存）通过。并行更新期间启动曾超时（本机留存），发现附件模块默认导出错误及路由预构建缓存过旧。`scripts/dev.mjs` 现在启动时刷新和预热，SHA-256 `6ed1d9df1534beb2536b3af21e52ce69f276a0a5a9e18b999bd0c774449079c4`。桌面链接的隔离副本复测（本机留存）通过双模型切换、首条附件、一次写入和顶栏预览，退出码 0。后续源码定向 73 项（本机留存）通过。冻结后的差异（本机留存）保留并行工作，当前源码未重新全测或打入该 EXE。 |
| 正常入口 | 额外的临时参数探针被自动审批拒绝。旧主窗口退出后，Windows Shell 直接打开已更新的 `<用户目录>\Desktop\Scodex工作台.lnk`，目标 `<源码目录>\start-scodex.cmd --local-only`。使用原资料，7,692 ms 观察到「工作台可操作」，PID 28436，窗口有响应。首次控件树尚未加载，回查确认新聊天、搜索、输入框和模型菜单可用，原「查看步骤」「跳过」均已移除。真实资料只验证启动和控件，功能数据在隔离会话验证。正常启动（本机留存） · 窗口控件（本机留存） |
| 清理与限制 | 自动审批以 `blocked by policy` 拒绝递归删除。构建及测试副本（本机留存） 14,955 个文件及隔离复测副本（本机留存） 3,774 个文件已核对移入手动删除（本机留存）。共 5,140,706,858 字节，目录联接保留在原快照目录。真实线上模型端到端和外部 MCP 尚未完成验证，需相应服务可用及试发授权。 |

## 1.3.217 Excel 分组汇总（源码）

| 对象 | 结果 |
| --- | --- |
| Electron 界面 | 使用隔离项目、Vite 构建及 Electron 45，从「搜索工具与聊天 → 文件与代码」打开合成 XLSX，选「十二月」的 B2:D7、B 分组、D 汇总及两位小数。760 × 690 检查弹窗边界。反向范围被阻止，双击后只形成一份汇总。4 行中 3 行含金额，1 行金额为空；合计 1.10。两张结果表、原文件哈希、口径与重新打开均通过。界面证据（本机留存） |
| 文件边界 | 同名文件哈希不变。源工作簿变化时拒绝生成，重开应用仍能读取已保存文件。首轮测试无法定位隐藏的工具按钮，改走搜索后通过。 |
| 模块、构建及覆盖 | 定向模块 20 项通过（本机留存），Vite 构建通过。随后在最终成品复验（本机留存）通过 3 项。 |

## 1.3.217 项目资料、配置与记忆（源码）

| 对象 | 结果 |
| --- | --- |
| 实际入口 | 隔离 Electron 45 与回环模型。从「文件与代码」登记 Markdown，从任务产物预览登记哈希一致的文件，从聊天加号选用。核对真实请求、落盘和项目外读取拒绝。 |
| 项目隔离 | 甲、乙项目分别显示各自的配置值和来源。已发送的记忆在请求、聊天记录、设置页三处核对。乙项目的请求与设置页未包含甲项目记忆。 |
| 重开与错误 | 停用资料、移除登记、删除记忆后退出重开，原文件内容保持一致。早期验收发现设置页错误过滤了带运行标记的正式回复，修正后同一流程通过。 |
| 模块与构建 | 定向模块 99 项通过，Vite 通过。界面 5 项（本机留存） · 模块日志（本机留存）。最终成品复验（本机留存）通过 5 项，真实线上模型全流程尚未完成验证。 |

## 1.3.217 插件状态与应用快照（源码）

| 对象 | 结果 |
| --- | --- |
| 插件中心 | 隔离 Electron 与真实本机 `node --test`。合成插件先显示已安装、已发现、可用、暂无验证，实际通过一项测试后显示记录。停用并重开后仍能核对验证记录，聊天中不可选。通过完整技能页选择样本，快捷菜单只显示前八项。 |
| 应用快照 | 调用 Windows 原生捕获读取受控窗口。预览时没有产生模型请求，使用方向键选取 40 × 40 像素区域后加入草稿，检查了图像像素。真实窗口最小化、禁止捕获和关闭时分别反馈，均未加入附件。早期测试窗口缺少显式可见状态，增加独立原生窗口检查后通过。 |
| 模块与覆盖 | 51 项模块与 Vite 通过。见源码窗口证据（本机留存）和模块日志（本机留存）。线上模型和外部 MCP 服务尚未验证。 |

## 1.3.217 项目研究（源码）

| 对象 | 结果 |
| --- | --- |
| 审阅与读源 | 实际 Electron 从聊天加号启动，用一个合成 Markdown 和三个 IANA 网页验证。先选项目资料和允许域名，编辑并确认计划后才读取。两个网页有可读正文，一个返回 HTTP 404。 |
| 停止和续接 | 在生成报告时停止。关闭重开后，原研究标识、两个网页和一个本地文件的正文、404 记录均保留。接续后逐条点击引用核对原文，404 未进入结论。 |
| 覆盖 | 回环模型、真实项目文件和公开页面。定向模块 46 项通过，Vite 构建通过。实际窗口（本机留存） · 模块日志（本机留存）。最终候选同时复验项目资料的共享读取路径。 |

## 1.3.217 持续目标与定时任务（源码）

| 对象 | 结果 |
| --- | --- |
| 持续目标 | Electron 在 760 × 690 视口操作实际项目目标。暂停时核对项目和待处理步骤。产物被修改后，继续被拦截，模型请求数不变。恢复产物后继续原运行。 |
| 停止和重开 | 核对落盘的产物记录。退出重开后保留暂停状态。再次修改产物，核验在模型请求前拦截。恢复文件后在原运行和答复记录接续，重复写入被拦截，只保留一次写入并完成真实回读。 |
| 定时任务 | 新建、暂停、启用和手动运行均通过。项目、下次执行、上次成功结果可见。隔离资料注入到期时间，实际调度收到回环 HTTP 503，失败记录和待处理事项可回看，重开不再发起该次运行。 |
| 模块及入口 | 定向模块 103 项通过，Vite 通过。现有重叠测试补验手动抢占到期时点后再轮询和重开均未重跑。实际窗口（本机留存） · 模块日志（本机留存）。源码使用本地合成模型响应。 |

## 1.3.217 视频附件验收（源码）

入口：`node tests/video-attachments-ui.cjs`。Windows x64、Node.js 24.11.0、Electron 45.0.0。用 Vite 构建本轮源码并启动隔离 Electron，使用合成媒体和 127.0.0.1 假模型，不读取用户视频或使用已保存的模型连接。正式版未替换。

| 场景 | 结果与证据 |
| --- | --- |
| 入口、拖放、撤销 | 工作台菜单触发视频选择控件，CDP 选择本机文件、拖入 WebM；草稿卡显示时长、缩略图和帧数。移除后输入框恢复焦点，760 × 690 视口的卡片、名称和移除按钮未重叠。 |
| 真实解码与发送 | WebM 四张 JPEG 的采样位置为 0.500、1.500、2.500、3.500 秒，色值对应红、绿、蓝、黄；混合普通图片后，视频映射仍准确指向第 2 至第 5 张。SRT 正文一起送达。合成 MP4 的首尾分别解码出红、蓝画面，视频单独发送走默认画面概述。网络中无原视频、文件路径或音轨。 |
| 持久化、取消与坏文件 | 重启保留视频标签、时长和帧，后续请求发送相同的帧。取消等待元数据的任务会释放对象 URL；损坏 MP4 显示解码失败且不留下有效附件。 |
| 离线与仅对话 | 首轮不能通过首选项选用不存在的本机权重，改走正式的 `--scodex-offline` 入口后，视频发送明确拒绝、保留草稿且回环请求数不变。仅对话禁用选择、拒绝拖入，后续纯文本请求不携带历史画面或字幕。 |
| 模块与清理 | 定向模块测试通过，包含 [视频模块](../tests/chat-videos.test.mjs) 的采样边界、原始字段剥离、SRT/VTT、混合附件历史和两条运行中补充路径。桌面进程正常退出，两次测试的隔离目录均已清理。 |
| 未覆盖 | 未验证公网视觉推理、其他视频编码或发行安装包。桌面请求是回环传输验收；两条补充路径为模块验收。需要真实模型复测时单独使用隔离资料和明确授权的视觉连接。 |

## 1.3.216 正式安装与实机验收（2026-12-17）

环境为 Windows 11 x64、Node.js 24.11.0、Electron 45.0.0 与已签名的 Codex CLI 0.162.1。通过 `npm run dist:installer` 打包，原 1.3.214 登记更新为 1.3.216。正式应用元数据中的产品版本为 1.3.216.0，界面显示 1.3.216。本机证据和恢复记录（本机留存）包含组件清单、执行记录、哈希、备份和清理位置。

| 对象 | 实际预期与结果 |
| --- | --- |
| 构建门禁 | 1,443 项模块测试中 1,438 通过、0 失败、5 跳过。跳过项为本机已有 ProcessContainer，从而无法覆盖缺失分支，无法创建文件符号链接的两项，以及旧启动器缺失的两项。源码 Electron 隔离桌面回归通过，捕获助手编译、Vite 和 NSIS 均成功。 |
| CLI 差异 | 初次使用桌面附带的 0.178.0-alpha.5，8 项 App Server 测试失败。换用本机签名有效的 0.162.1 后，原 8 项定向复测及完整构建均通过。切换限于构建测试，未更改工作台、本机 Codex 桌面或其配置。 |
| 安装包与候选 | 正式安装包（本机留存） SHA-256 `9E7A14CB8BB2B6F1D10F6689B5C5764A813240302F9F1BCA0F20037C2DA2B8DB`。NSIS 解出的 `Scodex工作台.exe` 在独立资料下通过附件、回环 400、停止和重开。1,604 个文件和 191 个目录逐项等于构建输出。 |
| 正式入口与组件 | `<正式安装目录>\Scodex工作台.exe` 从无额外参数的桌面快捷方式启动并上报可操作。安装后的 1,606 个文件包括全部候选组件、卸载程序和图标。桌面、两个开始菜单快捷方式和卸载登记均回查正确。 |
| 正式程序交互 | 同一正式 EXE 使用隔离资料。Windows 资源管理器原生拖入文件夹和 Markdown，验证可信事件、卡片顺序、移除保留文字、权限拒绝、两次本地澄清、回环 400 切换一次、停止和重开。首轮因资源管理器未取得前台而中断，修正验收脚本的前台操作后通过。截图仅覆盖 960 × 752、浅色、100% 缩放及草稿状态。 |
| 保留、回退与清理 | 9 个现有业务文件和工作区工具生效记录哈希未变。原入口和登记已备份，1.3.215 便携件隔离启动退出通过。5 个临时目录已移至项目「手动删除」。清理后正式组件复查和开始菜单隔离启动通过，正式窗口仍正常响应。 |
| 未覆盖 | 本轮未发起线上模型调用。此前真实网关仅验证原生工具成功，HTTP 400 兼容切换仍为回环证据。未对正式资料运行卸载或回退操作。安装包无 Authenticode 签名。 |

## 1.3.216 附件对话验收（2026-12-17）

环境为 Windows 11 x64、Node.js 24.11.0、Electron 45.0.0。桌面通过[源码界面验收](../tests/skill-folder-source-ui.cjs)启动，使用隔离聊天资料和合成文件。回环服务模拟模型响应，界面、IPC、Windows 拖放和文件读取由实际程序执行。

| 场景 | 终态与证据 |
| --- | --- |
| 原生拖放与卡片 | 通过。资源管理器用系统鼠标输入同时拖入目录和带校验文字的 Markdown。Electron 确认事件可信、两类附件识别正确，卡片与系统顺序一致。移除再加保留文字与输入焦点，发送后逐项展示。760 × 690 检查无横向溢出，发送控件在视口内。 |
| 同尺寸对照 | 通过附件区核验。960 × 752、浅色、100% 缩放，文件夹卡约 40 像素高，文件卡为 92 × 91 像素，两卡底部对齐。首次复测定位到文件夹卡行高偏高，修正后同流程复测通过。最终截图仅覆盖该设备、尺寸和草稿状态，应用外壳仍为 Scodex，未做整窗像素级验收。 |
| 澄清、权限与文本 | 通过。仅发附件及仅发「以这个为准」都在本地澄清，模型请求和任务工具均为零。补充明确只读任务后发出一次无工具文本请求，返回 Markdown 校验内容。仅对话权限拒绝拖入，历史不保存目录路径或所读清单。 |
| 回环协议拒绝 | 通过。用原 HTTP 400 文本复现，保持 Chat Completions 端点，原生拒绝后兼容切换一次。只读工具执行一次，校验内容正确，合成文件未改动。 |
| 停止、重开和重试 | 通过。等待读取完成并开始流式正文，再点停止。顶部显示「你已停止，已用时」及实际耗时，重开后与停止时一致。正文、操作和目录标签均保留。重试提示重新附加文件夹且未访问模型。 |
| 真实网关 | 通过原生路线。源码 Electron 运行时使用已保存的 gpt-6.2-sol 连接，两次原生链路请求均为 HTTP 200，只读一次，最终回复命中合成 Markdown 的校验内容。文件和保存的连接配置未改动。当次网关未返回 400，线上兼容切换尚未完成验证。 |
| 模块复测与交付边界 | 最终源码定向模块 163 项通过，0 失败、0 跳过。源码界面复测已退出，隔离目录已清理。该阶段只验证源码，正式安装包及入口验收见上节。 |

## 既有 1.3.215 验收摘要（2026-12-17）

既有验收环境：Windows 11 x64、Node.js 24.17.0、Electron 45.0.0。源码同步复用同一版本的构建和可定位证据；不重建安装包、不重新调用模型。

| 场景 | 结论与边界 |
| --- | --- |
| 源码一致性与定向测试 | 本机源码覆盖时逐一校验 741 个版本管理文件；定向模块 29 项通过、0 失败、0 跳过，覆盖启动、中文附件错误、技能选择、经验存储、模型配置及回环传输。远端提交只更换两份脱敏交接，其他源码、测试与构建配置不变。 |
| 既有全量构建 | 1,430 项中 1,422 通过、0 失败、8 跳过。跳过项为缺 Windows 原生进程隔离（6 项）和旧启动器（2 项）。构建退出成功。 |
| 规则、技能和附件界面 | 在源码和便携程序的隔离资料中验收了规则持久化、技能自动选用、附件与中文提示。目录使用 Chromium 拖放事件；未覆盖从资源管理器用物理鼠标拖入。 |
| 长会话与回环替身 | 用隔离资料验证压缩阈值、重试、摘要失败和重启后历史保留，9 项通过。未用在线模型完成真实推理验收。 |
| 真实随附模型长规则 | 既有实际界面测试在 10 分 8 秒后发生流空闲超时，无有效输出，验收未通过；后续分支隔离、外部路线拒绝续接与零请求检查未执行。正式切换未重跑该模型场景。 |
| 本机正式版与回退 | 1.3.214 → 1.3.215。1,608 个组件文件、196 个目录与候选清单一致；桌面普通入口、窗口响应及原资料只读检查通过。使用同一正式应用的隔离资料验证启动、搜索获焦和打开合成对话 3 项，未在正式资料中点开旧对话。旧版回退副本已核验。 |

## 定向复测入口

- 构建依赖与程序输入：[构建输入](BUILD_INPUTS.md)、[包完整性测试](../tests/windows-package-integrity.test.mjs)和[工作台启动测试](../tests/workbench-startup.test.mjs)。
- 附件桌面复测运行 `node tests/skill-folder-source-ui.cjs`。在 Windows 设置 `SCODEX_TEST_EXPLORER_DRAG=1` 可加入资源管理器步骤，需要可交互桌面。`SCODEX_ATTACHMENT_ACCEPTANCE_SCREENSHOT` 可指定未占用的本地 PNG 路径。
- 定向模块见[附件意图](../tests/chat-attachment-intent.test.mjs)、[拖放分类](../tests/chat-drop.test.mjs)、[模型适配](../tests/model-adapter.test.mjs)、[协议配置](../tests/model-api-channel.test.mjs)、[消息进度](../tests/message-progress.test.mjs)。长会话沿用[隔离界面回归](../tests/context-compaction-ui.cjs)。
- 本机传输：[回环模型传输测试](../tests/local-model-transport.test.mjs)。真实模型复测需先满足整组进程隔离和脱敏采集约束，再以独立资料运行；自动化替身不替代真实模型验收。

本机原始日志、资料与回退证据不在远端。项目范围及便携包版本见[项目交接](HANDOFF.md)。

## 本机规则与 Skill 来源替换（2026-12-21）

- 本节仅记录用户确认的规则与 Skill 文件维护，不更改本项目程序发布、版本、模型、账号或原有验收结论；其他阶段的最新状态仍以前文对应章节为准。
- 独立规则基准：C:/Users/宋建建/Downloads/AGENTS (1).md；三份规则文件已统一，SHA-256：68c505cd790a9c5ee93b1e5d8c99af64ffe37e8110504dddc8dd5dd548eb2e31。
- 指定 ZIP 全部96项Skills共473文件与三份规则合计476目标，47新建、26替换、403相同未写入。本次接续只读复核476/476仍匹配，不重装、不升级宿主。
- 上轮桌面App Server0.163.0-alpha.10.2实际强制刷新96/96发现启用；Scodex1.3.228未修改源码模块在隔离偏好下96/96正文匹配、96/96停用拒绝。源码测试不等同正式UI或真实模型业务验收。
- 通用结构94/96、独立YAML96/96；Presentations/Spreadsheets保留插件原有大写契约。19脚本仅静态语法通过，没有全部业务成功结论。
- computer-use来源26.1215.41732映射本机26.1013.31256，visualize来源1.1.0映射本机1.0.50；未升级宿主，跨版本API兼容、旧会话自动重载、原生自动正文注入与未执行的业务仍未验证。
- 前次因并发变更停止写入；本次在同时独占两份交接、再次核对最新基线后仅追加本节，原文字节全部保留。恢复时只移除已核实属于本节的追加字节，禁止整份恢复历史快照。
- 主任务交接与证据根：C:/Users/宋建建/Documents/Codex/2026-12-21/yi。后续加载定向验证以其HANDOFF.md、TEST_HANDOFF.md及outputs/next-steps-20261221为准；安装与恢复证据在outputs。
- 物理删除被策略拒绝后未重试；362临时文件已隔离于主任务“手动删除”，未释放空间。不在本项目清理或删除文件。


## 续接恢复补充验收（2026-12-23，步骤 6 / P2-P11）

- `node --test tests/resume-progress.test.mjs`：17/17 通过。新增覆盖：文本“继续实施／接着做”复用中断任务且拒绝普通“继续检查一下”误接管；跨进程重启后持久化 claim 拒绝旧进程保存和删除，新进程可保存并回读最新断点。
- `node --test tests/model-recovery-policy.test.mjs tests/chat-policy.test.mjs`：38/38 通过，包含最多 5 次可安全重连、成功后不第 6 次、结果未知不自动重发和取消收尾。
- `node --check electron/main.cjs electron/task-continuation.cjs electron/chat-continuation.cjs`：通过（分开执行）。
- `tests/chat-continuation-ui.cjs`：失败，最早断言为“Expected formal executable and report path”，原因是当前环境未提供该 UI 用例要求的正式可执行文件／报告路径；未将此失败计作源码续接逻辑失败，也未构建或替换正式程序。

尚未覆盖：包含本轮改动的真实 Workbench-ready UI、真实 App Server/CLI、进程重启后的完整“保存失败→重开→手动续接”链，以及步骤 11 的正式版本验收。历史回环或源码模块通过不能替代上述真实入口验收。

## 步骤 7 备用线路与熔断补充验收（2026-12-23）

- `tests/failover-policy.test.mjs`：5/5 通过，覆盖默认关闭、显式顺序、兼容协议字段、阈值、冷却、探测成功次数以及错误分类。
- `tests/model-recovery-policy.test.mjs`：新增“确认未发送后在共享预算内切换备用线路”场景通过；全文件 14/14 通过。
- `tests/model-connection.test.mjs`：既有 30/30 通过；`npm run build`（Vite）通过。
- 未覆盖：正式 `.232` 重建替换、真实 App Server/CLI 线路切换、完整 UI 交互和 T01—T16 全矩阵。上述源码通过不等于正式发布验收。

<a id="release-1-3-233-matrix"></a>
## 1.3.233 正式入口与矩阵验收记录（2026-12-24）

版本、正式目录、单文件与候选哈希以及清理见[项目交接](HANDOFF.md#release-1-3-233)。Win11 x64、Node `v24.17.0`；矩阵的模型侧采用 `127.0.0.1` 夹具和隔离会话/工作区，未读取正式用户资料、未发公网模型请求。正式目录的产品版本 `1.3.233.0`，本次回读的正式 ASAR 仍为 `94E37C…6DC0`；原单文件同 ASAR；合并候选为不同的 `DE715F…9623`，不可混用结论。

### U1｜真实入口及回滚

- [正式版本组件与单文件哈希][u233-components]和[隔离便携启动／组件对照][u233-launch]：便携 1,603/1,603 对应，启动和退出 0；[实机冒烟][u233-smoke]通过迁移、会话、设置保存、终端和真实回环页面等，不含公网模型。初次隔离恢复用例的字号断言失败保留，随后[重开及回读][u233-rollback]通过；隔离回滚的 1,605/1,605 组件与 1.3.232 基线一致，未对正式目录实际回滚。
- 既有正式 UI 证据：模型中心 34/34、续接、推理强度 2/2、网络恢复六场景、进程执行通过；仅对相应当时输入／构建有效，不代替下表的新故障触发条件。

### U2｜逐项核对（按原 T01—T16 标准）

| 编号 | 实际入口、输入及预期 | 实际结果与证据 |
| --- | --- | --- |
| T01 | 1.3.233 单文件；持续发送可恢复失败，首次之外应恰好恢复五次 | 通过：共 6 次请求，显示 1–5，未出现第 7 次；[矩阵][u233-matrix]。 |
| T02 | 同单文件；第 3 次恢复返回成功，应立即停止重试 | 通过：第 3 次恢复接回，后续无请求；[矩阵][u233-matrix]。 |
| T03 | 同单文件／in-process App Server；写入后断线，从同一任务接续 | 通过：已有追加保留且计数 1，未重复写入，只完成剩余变更；[续接][u233-resume]。 |
| T04 | 同单文件／普通 API；已通过 A 后断流、退出、重开 | 通过：同一回复保留 A 的通过证据，重开后执行 B，末尾状态成功；[测试续接][u233-t04]。 |
| T05 | 同单文件；分别按按钮和键入“继续” | 通过：均回到同一原始任务和原回复，无重复用户消息；[续接][u233-resume]。 |
| T06 | 同单文件；停止后关闭并重开 | 通过：原任务、断点及未完成内容恢复；[续接][u233-resume]。 |
| T07 | 同单文件；回退等待中点击停止 | 通过：显示停止并保存，停止后没有新增请求；[矩阵][u233-matrix]。 |
| T08 | 同单文件；入口快速连续点击 | 通过：只产生一套续接请求，原回复 ID 不变、文件追加数为 1；[续接][u233-resume]。 |
| T09 | 同单文件；更改恢复次数和响应头超时，保存后重开 | 通过：重开参数一致，实际回退与超时按配置触发；[矩阵][u233-matrix]。 |
| T10 | 同单文件；持续送入有效 SSE 增量 | 通过：跨过单个空闲时限仍正常结束；[矩阵][u233-matrix]。 |
| T11 | 合并候选；主线路明确未发送故障、拒绝/允许、第二备用及冷却 | 通过（候选）：拒绝时备用零请求；B 优先，B 故障时 C 另行批准，B 恢复监听但仍在冷却中时跳过。不等于正式版或半开探测通过；[实机候选][u233-t11]。 |
| T12 | 单文件普通 API 与本机真实 CLI App Server 分别复测恢复 | 本地分路通过：普通 API 可核对五次预算/中断保护；原生 CLI 独立回环套件 **79/79**，保留原请求历史/实际工具结果且不重放。桌面续接的 `appServerKind: in-process` 不是原生 CLI；正式单文件＋外部服务组合未验；[矩阵][u233-matrix]、[续接][u233-resume]、[CLI 日志][u233-cli]。 |
| T13 | 原单文件＋隔离合成资料；真实修改源码和生成物、回读并执行文件测试，再点撤销 | 通过（隔离）：两轮真实命令 exit 0、分类源码 1/生成物 1；正常恢复原源码并移除新生成物；发现用户后续编辑则停止，保留修改、生成物及无关文件。受限 PSEC runner 未验，成功轮只在该隔离 profile 选择 `danger-full-access`；[实机][u233-t13]。 |
| T14 | 合并候选；先真实请求 Max 产生不完整能力记录，再用键盘选“高”并故障注入 | 通过（候选）：界面选高、出站 `high`；明确拒绝后一次改为省略参数，界面显示「所选 高 · 发送 未带参数 · 已按明确拒绝调整一次」，未修改已保存连接强度；[实机候选][u233-t14]。 |
| T15 | 原单文件；1480×942 单屏，长中文历史及持续输出 | 通过：停留位置无跳动，58 条消息无重复、输入区无遮挡；[补充报告中的 T15 子项][u233-layout]。该报告总体失败，不据此签收其他子项。 |
| T16 | 原单文件；副作用后检查点保存受阻，再重开继续 | 通过：锁释放，先只读回读，阻止重复写入，没有虚报成功，追加数仍为 1；[失败恢复实测][u233-t16]。 |

### 失败证据、定向回归与待签收边界

- [脱敏根因证据][u233-errors]保留旧正式包 T11 的实际会话错误、T13 的 PSEC 终态、T14 的非完整能力记录。T11 初次地址绑定失败和其后审批前失败均已用有修复的候选取代；T13 旧路径的两次夹具失败、受限 runner 拒绝均不计为成功；T14 之前 Max 出站及第 2 档缺失不是通过。三项在各自上表入口完成后停止原路线，不反复运行旧失败用例。
- 模块定向：T11 备用／恢复／连接 **50/50**，[日志][u233-t11-mod]；T14 [红基线][u233-t14-red]后能力／探测／设置 **27/27**，[日志][u233-t14-mod]。合并候选 Vite、Windows x64 打包及 ASAR 内容对照通过；用同一候选真实 UI 串行重跑 T14、T11，均正常退出并清理当轮 profile。
- [既有全量日志][u233-full]仍是 1,694 项／1,683 通过／2 失败／1 取消／8 跳过。历史失败包括超时字段旧预期、503 恢复次数旧预期（6 对当前 5）以及 1 个 SSE 时序用例超时取消；历史定向 `model-execution-limits` 11/11 不代表重新完成全量。本次未重跑全量。
- 步骤 11—12 仍未签收组合：T11/T14 未进入正式 1.3.233 单文件与正式安装入口；真实外部 6.2Sol 未请求；半开探测与本机 PSEC 受限命令路径不以冷却跳过或隔离 full-access 替代。恢复条件和顺序见[项目交接](HANDOFF.md#release-1-3-233)。

[u233-components]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/release-components-and-portable.json
[u233-launch]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/u1-portable-and-restored-entry.json
[u233-smoke]: ../release/verification/reliability-release-20261223/formal-1.3.233/portable-store-smoke.log
[u233-rollback]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/u1-rollback-reopen.json
[u233-matrix]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/portable-reliability-matrix.json
[u233-resume]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/portable-continuation.json
[u233-t04]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/portable-t04-retest.json
[u233-cli]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/app-server-real-cli.log
[u233-t11]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/t11-t14-fixed-candidate/t11-ui.json
[u233-t13]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/portable-t13-isolated-verify.json
[u233-t14]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/t11-t14-fixed-candidate/t14-ui.json
[u233-layout]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/portable-reliability-supplement.json
[u233-t16]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/t16-checkpoint-failure.json
[u233-errors]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/u2-root-causes.json
[u233-t11-mod]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/t11-isolated-module-regression.log
[u233-t14-red]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/t14-red-regression.log
[u233-t14-mod]: ../release/verification/reliability-release-20261223/formal-1.3.233/resume-u1-u2-20261224/t14-capabilities-regression.log
[u233-full]: ../release/verification/reliability-release-20261223/formal-1.3.233/npm-test-final.log

<a id="release-1-3-234-matrix"></a>
## 1.3.234 正式入口与受影响矩阵（2026-12-24）

版本、两条入口及回滚见[项目交接](HANDOFF.md#release-1-3-234)。Win11 x64、Node `v24.17.0`、Electron `45.0.0`；所有主动模型输入均为隔离 profile、工作区和 127.0.0.1 合成夹具。候选、正式及清理后单文件运行记录匹配 ASAR `803BEE60…B7F9`，不同于首次未签收候选 `F84F809F…5EA4`。

| 验收对象 | 入口、动作、预期及实际终态 |
| --- | --- |
| U1 构建、替换、回滚与唯一入口 | 本机 Electron＋独立 Vite，`--prepackaged`/`store` 构建成功。同一负载 1,606/1,606 对应；配套正式安装和上一版回滚各 1,606/1,606。隔离回滚入口 `1.3.233` T02 通过；清理后从唯一公开 `1.3.234` EXE 启动、在第 3 次恢复成功、持久化回读并正常退出。详见 [构建负载][u234-components]、[正式安装][u234-formal]、[公开入口][u234-public]。 |
| T01、T02、T07 | 1.3.234 便携实体：持续可恢复错误共 6 次请求（首次＋5 次），不出现第 7 次；第 3 次恢复成功后停止；退避中停止后不再请求，均核对终态和持久化。[便携重连][u234-recovery]。 |
| T03、T05、T06、T08 直接相关续接 | 正式 EXE 隔离主窗、独立窗、文字“继续”、停止重开、两种权限交接 6/6；保持原任务和原回复，已完成追加计数为 1，只做剩余操作。桌面使用内置进程 App Server 路径，不是外部原生 CLI。[正式续接][u234-continue]。 |
| T10 | 真实便携和正式两入口均分别采用 5 秒首段／2 秒后续空闲。正式首段约 3,024 ms 后仍正常输出；随后另一请求在有效正文后只送心跳，约 2,005 ms 停止，已输出正文保留，无重发。[正式 T10][u234-t10]。 |
| T11 | 便携及正式两入口均通过：拒绝后备用零请求；先 B，B 不可用时 C 单独审批，共用五次恢复预算；B 恢复监听但仍在冷却中时跳过。半开探测未验收。[正式 T11][u234-t11]。 |
| T12 | 首次全量已通过真实 CLI 测试入口预检，修复后的 559/559 目标回归含本机 `codex-cli 0.163.0-alpha.10.2` 的真实 App Server 回环；桌面内置 App Server 和独立原生 CLI 已分别核验，正式桌面＋Catbee 链路未请求。[模块及 CLI][u234-cli]。 |
| T14 | 便携及正式两入口均通过：先产生 Max 非完整能力观测，再在 UI 选“高”，实际出站 `high`；明确参数拒绝仅一次重试并省略该参数，详情一致且保存项不被覆盖。[正式 T14][u234-t14]。 |
| T16 | 正式 EXE；Windows 文件共享锁阻止加密检查点提交，重开显示待确认、先读取实际文件，阻止重做，追加次数仍为 1；未虚报成功。[正式 T16][u234-t16]。 |
| 附件发布门禁 | 1.3.234 便携 UI：真实项目选择、两级 Skill、附件解析及持久化、一次 400 的工具兼容、停止重开、目录未重附时不给重放入口，输入“继续”只提示重加并保持零请求；仅对话权限仍拒绝拖入。最初的项目菜单焦点竞争及陈旧“重试”按钮断言已分别处理。[最终门禁][u234-skill]。 |

- 首次全量（未签收候选）**1,696 项：1,686 通过、2 失败、0 取消、8 跳过**，失败为普通 API 首段时限无效。恢复首段时限后 54/54 窄回归和 559/559 受影响模块＋真实 CLI 回环均通过，重新构建候选及实机测试通过；未重跑最终版全量，不能写作 1,696 项全部通过。跳过项中 PSEC 与旧 CLI 条件不变。5 次上限测试同时保留旧底层直传兼容断言。
- 最终便携首轮 45 秒内未就绪；回查证实本任务隔离实例稍后正常载入并经应用命令退出。停止同时做负载解包并给便携启动夹具独立 120 秒上限后复验通过，未改变模型限时和业务验收。失败实例与对照解包目录均已清理。
- T04、T09、T13、T15 等未重复全矩阵，沿用[1.3.233 对应场景记录](#release-1-3-233-matrix)，不当作本版同条件重测。T11 半开、T13 Windows PSEC 和 T12 公网组合未签收；补验条件见[项目交接](HANDOFF.md#release-1-3-234)。

[u234-components]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/portable-components.json
[u234-formal]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/formal-installation.json
[u234-public]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/public-t02.json
[u234-recovery]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/portable-recovery.json
[u234-continue]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/formal-continuation.json
[u234-t10]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/formal-t10.json
[u234-t11]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/formal-t11.json
[u234-cli]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/affected-modules-and-cli.log
[u234-t14]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/formal-t14.json
[u234-t16]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/formal-t16.json
[u234-skill]: ../release/verification/reliability-release-20261223/formal-1.3.234/watchdog-verified/portable-skill-folder.log
<a id="release-1-3-235-candidate-checkpoint"></a>

## 1.3.235 候选验证与正式候选路线检查点（2026-12-24）

关联项目检查点：[1.3.235 阶段与路线调整](HANDOFF.md#release-1-3-235-candidate-checkpoint)。环境为 Windows 11 x64、Node v24.17.0、Electron 45.0.0；截至步骤 8 的该批测试使用隔离 profile/workspace 与 127.0.0.1 合成模型夹具；步骤 9 的已授权 Catbee 实测另行记录。

| 验收对象 | 入口、输入、预期和实际结果 |
| --- | --- |
| 公开构建 | `npm run dist:public-portable`，版本 1.3.235，electron-builder 26.15.3。退出码 0；Node 全量测试 1,699 项：1,691 通过、0 失败、8 跳过；打包后 Skill UI 用例 `status=passed`。项目缓存中的 `7za.exe` 完成压缩。 |
| 公开 EXE 组件 | `release/public-portable-1.3.235/Scodex-Workbench-1.3.235-x64.exe`，254,922,602 字节；SHA-256 `EB5175BB228C970D7D157B4332FE9973D50EB8AC77E6BE6838865CC75E847057`；`resources/app.asar` SHA-256 `c81b761c49aa7bd863d22a113b660a452076b095ddb5f70222578c8a34dd27dc`；`win-unpacked` 1,604 文件、864,886,271 字节；打包前 Windows 资源完整性校验成功。 |
| T02｜真实公开入口恢复 | 实际执行 `node tests/reliability-matrix-ui.cjs <EXE> <new report> 1.3.235 <ASAR SHA256> T02`。预期本地隔离请求到达成功恢复终态，进程和测试 fixture 收尾；实际 `status=passed`、case T02 passed、runtime 退出码为 0、fixtureRemoved=true。 |
| T11｜半开探测与恢复 | 同一公开 EXE 单独执行 T11。预期按隔离回环状态验证审批、冷却期跳过、半开探测成功/失败与恢复边界；实际 `status=passed`、case T11 passed、runtime 退出码为 0、fixtureRemoved=true。仅限此候选与脚本定义场景，不代表 T01—T16 全矩阵通过。 |
| 完整正式候选组件预检 | 公开展开目录 1,604 文件；正式安装在排除顶层受保护 `models/` 与 `scodex-local-profile.json` 后 1,606 项。候选缺 `resources/default_app.asar`、`version` 两项；这两项当前在正式程序内、且正式组件版本为 Electron 45.0.0。公开展开目录不直接替换正式组件。 |
| 完整正式候选第二路线 | 显式 `electronDist=node_modules/electron/dist`（本地 Electron 45.0.0），沿用 `offline-builder.cjs --win dir --x64`。退出码 0，Windows x64 资源完整性校验通过，生成 `app/win-unpacked`；组件 1,605/1,606，只有 `resources/elevate.exe` 缺失，4 个路径内容变化。尚未把候选判为完整通过，正式程序未改。[本地 Electron 候选][u235-formal-build-attempt2]。 |
| 完整候选组件与组成 | helper 按 [组成回执][u235-composition] 补入验证候选后，`formal-candidate-components-complete.json` 记录 1,606 项；路径集与正式 1.3.234 基线 1,606/1,606 一致，四项内容差异为主 EXE、ASAR、desktop-capture 和离线清单。其他组件包括 `resources/elevate.exe`、`resources/default_app.asar`、`version` 哈希匹配。 |
| 完整正式候选 T02/T11 | `app/win-unpacked/Scodex.exe`，ProductVersion 1.3.235.0，EXE SHA-256 `7CFF18E6683520DFFE3B6750978668F5015EE044420E7B5B98ADEADF7353312A`，ASAR SHA-256 `d77a58d0daf568f49a4f4c77a0a569d778c99cb289f3f31c402fe5f9b852e378`。T02 与 T11 单独运行均 `status=passed`、runtime exitCode=0、fixtureRemoved=true。[候选 T02][u235-candidate-t02]、[候选 T11][u235-candidate-t11]。 |
| 完整候选 T01/T04/T07/T09/T10/T14/T15 | `formal-candidate-matrix-remaining.json`：七项 `passed`，完整候选 EXE/ASAR 绑定；三次隔离 Electron runtime exitCode=0，零 server errors、fixtureRemoved=true。覆盖用例彼此独立，不扩大到未列场景。证据[完整候选补充矩阵][u235-candidate-matrix]。 |
| 完整候选 T03/T05/T06/T08 | `chat-continuation-ui.cjs` 在同一完整候选运行：main/detached/typed、重启、权限交接及权限交接重启共 6 子场景通过；同一回复/单次追加；测试临时 fixture 已清理。报告[候选接续][u235-candidate-continuation]。 |
| T13 本地合成宿主 | `reliability-matrix-ui.cjs ... T13`，`SCODEX_MATRIX_T13_LOCAL_COMMANDS=1`，隔离 synthetic workspace 通过并清理；运行选择 `danger-full-access`，**不是 PSEC 限制宿主**，故正式原要求仍尚未验。[本地候选 T13][u235-candidate-t13-local]。 |
| T16 完整候选真实重开 | `checkpoint-failure-ui.cjs` 报告 `passed`；Windows 真实 SafeStorage 检查点锁阻止新检查点提交，释放锁后重启候选，先实际只读回读并拒绝重放，文件最终追加次数 1；两次 runtime exitCode=0，服务端错误 0。报告[候选 T16][u235-candidate-t16]。 |
| T12 独立真实 CLI/App Server 引擎 | 指定真实 `codex-cli 0.163.0-alpha.10.2` 原生 `codex.exe`，`node --test` 精选七项 **7/7**：六路由真实进程、520 可恢复但不自动重放、isolated App Server home 释放、停止后 paired tool evidence 接续、native→JSON checkpoint 恢复、网关重试保留 tool result、五次共享 reconnect budget；provider 全为 `127.0.0.1` 合成响应。候选 ASAR 中 `electron/app-server-engine.cjs` 与测试源码逐字节相同。此证据来自源码集成入口，不是打包桌面入口端到端。[原生 CLI 集成][u235-native-cli-t12]。 |
| T12 打包候选桌面＋CLI 入口 | 报告 `formal-candidate-app-server-real.json` 为 `status=未测试`、`requests=[]`、`fixtureRemoved=true`；测试入口在已过时的 `.composer-model-mode` composer selector 等待处失败，模型/App Server 尚未请求。这是入口测试与当前 UI selector 不匹配，**既不能算 App Server 功能失败，也不能算通过**；调整到现行 composer 模型选择操作后仍需单独补验。[未完成入口记录][u235-candidate-app-server-real]。 |
| 公开便携 EXE 同版本补充矩阵 | 公开候选 SHA-256 `EB5175BB228C970D7D157B4332FE9973D50EB8AC77E6BE6838865CC75E847057`、ASAR `c81b761c49aa7bd863d22a113b660a452076b095ddb5f70222578c8a34dd27dc`；T01/T04/T07/T09/T10/T14/T15 均通过，三次 runtime exitCode=0、fixtureRemoved=true。公开便携 ASAR 和完整安装候选 ASAR 不同，按各自报告验收、不互相替代。[公开补充矩阵][u235-public-matrix]。 |
| T16 测试 fixture 清理 | 测试报告记录本轮创建的 `C:\Users\宋建建\AppData\Local\Temp\scodex-checkpoint-ui-XSnxnH`；验收后确认归属在系统临时目录、无重解析点、无活跃进程引用，文件内容仍为 fixture 预期。清理调用被执行策略阻止，目录保持原位；未换工具重试或移动。仅待环境允许安全清理或人工删除。 |
| helper 及 Electron 默认组件预检 | `resources/elevate.exe` 在 1.3.235 公开候选与 1.3.234 正式基线均为 107,520 字节、SHA-256 `9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37`；`resources/default_app.asar`（110,835 字节）与 `version`（6 字节）也与基线一致。只记录预检，未复制文件；证据 [helper 哈希预检][u235-elevate-precheck]。 |
| 完整正式候选首条路线 | 运行 `electron-builder --config <formal-candidate-builder.cjs> --win dir --x64`；日志停在 Electron 下载进度 100%，未生成 `app/win-unpacked`，进程低活动且长时间无后续日志，已正常 Ctrl+C 取消并回读确认无 builder 进程。此为未完成候选构建，不是源码或运行逻辑失败；正式程序未改。 |
| 正式替换前回读 | 重新逐文件核对正式基线、唯一回滚副本和 1.3.235 完整候选，各 1,606 项；缺失/额外/哈希差异均为 0。模型、sidecar、用户资料、快捷方式指纹全匹配；正式入口无占用。[写前核验][u235-prewrite]。 |
| 开始菜单入口恢复 | 接续预检发现开始菜单链接指向候选测试目录。保存偏移链接后，使用原 SHA-256 `1d622b529e17c1a236aa9d58de9c4253418ecff752b21acb937b03c068ea12bb` 的备份恢复并回读，目标、工作目录和参数符合保护快照。证据 `start-menu-formal-restored.json`。 |
| 正式组件替换 | 原子替换调用被执行策略在 PowerShell 启动前拒绝；没有文件写入，按最新规则计“策略阻塞，未执行”，实际替换失败次数为 0。随后回读的四个正式组件仍为 1.3.234 基线哈希，ProductVersion 仍为 1.3.234.0，暂存文件 0、正式进程 0。[策略阻止回执][u235-replacement-blocked]。 |
| 正式入口 T02/T11 | 正式目录 ProductVersion=1.3.235.0，1,606 项组件哈希匹配完整候选。分别执行 `reliability-matrix-ui.cjs` 的 T02、T11，均 passed、runtime exitCode=0、fixtureRemoved=true、serverErrors=[]，实际 ASAR SHA-256 `d77a58d0daf568f49a4f4c77a0a569d778c99cb289f3f31c402fe5f9b852e378`。证据 `formal-installed-t02.json`、`formal-installed-t11.json`、`formal-installation-1.3.235.json`。 |
| 第 8 步归档与清理后复验 | 旧公开 1.3.234 EXE、1.3.235 展开目录已归档，公开目录 EXE 数为 1；归档前后所有文件哈希匹配。正式四个临时 swap backup 已核对唯一回滚后清理，1,606 项正式组件与完整候选零差异，模型、sidecar、用户资料、两个快捷方式哈希全匹配。公开归档后 T02、正式清理后 T02 均 passed、exitCode=0、fixtureRemoved=true。证据 `public-archive-1.3.235/archive-verification.json`、`formal-temporary-backup-cleanup.json`、`post-archive-component-protection-check.json`、`public-post-archive-t02.json`、`formal-post-cleanup-t02.json`。 |
| 第 9 步验收入口修复 | 启动回查确认旧失败发生于请求发送前，上游 0 次。`reliability-bound-gateway.cjs` 同步提前设置 Electron、使用独占 journal 并支持本地预检。首次本地预检到达 ready 后出现 ASAR 原始流读取 `EISDIR`，`packaged-electron-evidence.cjs` 已按 Electron/Node 运行时选择 `original-fs`/`node:fs`。修复后的实际单文件本地预检通过，合成响应，上游 0 次，持久化、重载和退出均符合预期。证据[启动回查][u235-bound-recovery]、[首次预检失败][u235-bound-preflight-failed]、[修复后本地预检][u235-bound-preflight]。 |
| T12｜公开单文件 UI Low | 实际公开 1.3.235 EXE 中选择“轻度”，出站 `reasoning_effort=low`，Catbee `gpt-6.2-sol` 返回 HTTP 200，回复完成、持久化，页面重载后可见。上游请求 1 次，场景 `ui-low` 为 passed。证据[真实 Catbee 三场景][u235-bound-t12]。 |
| T12｜公开单文件 UI Max 恢复 | 同一单文件界面选择 Max，先在本地注入一次 429，再转发真实 Catbee。429 前后请求及消息 SHA-256 一致，出站 `reasoning_effort=max`，`retryIndex=1`、`retryLimit=5`，随后 HTTP 200，回复完成并持久化，重载后可见。上游 1 次，场景 `ui-max-recovery` 为 passed。 |
| T12｜正式 ASAR 原生 CLI 工具恢复 | 从正式 ASAR 加载原生 App Server 引擎，使用 `codex-cli 0.163.0-alpha.10.2`。本地注入一次 429 后，同一消息哈希恢复成功，`connection_probe` 工具执行恰好 1 次并返回约定 token，共享恢复预算 1/5。上游 2 次，场景 `native-tool-recovery` 为 passed，原生临时 homes 清理完成。 |
| T12｜真实调用终态与保护 | `catbee-bound-t12.json` 为 passed，三个场景共 4 次上游调用、限额 6 次、每次输出上限 1024，`upstreamUnknown=false`、`serverErrors=[]`，实际公开程序退出码 0。公开 EXE、正式 ASAR、CLI、配置和 Local State 保护哈希均匹配。两种入口的 EXE/ASAR 绑定及脱敏请求 journal 均保留于报告。 |
| T13｜正式隔离组件宿主探测 | 当前 Windows 11 专业版 25H2 x64，build `26200.8655`。正式 `resources/windows-command-sandbox/wxc-exec.exe --probe`，组件 SHA-256 `6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a`。预期宿主具备 ProcessContainer。实际探测退出码 0，`baseContainerApiPresent=false`、`isolationSessionAvailable=false`，错误为 `Windows ProcessContainer is unavailable: PSEC is not enabled`。微软 MXC 支持表 blob SHA `86dadf4ac76eeba7ca197bba32339ec9e25cb14a` 已回读匹配，25H2 Process Isolation 起始版本 `26200.9278`、Session Isolation 起始版本 `26200.9550`。当前宿主低于 Process Isolation 门槛，分类为前置条件未满足。受限命令执行数 0，本轮新增实施失败 0，沿用历史两次夹具未达标及原宿主阻塞记录。尚未完成真实 `workspace-write` 验证。证据[原探测][u235-psec-probe]、[宿主补查][u235-psec-probe-followup]。 |
| 第 9 步清理终态 | 两个启动失败夹具及修复后本地预检夹具已清理。真实 T12 夹具 `bound-gateway-fixture-wOnKmg` 历史 `EBUSY` 实际清理失败 1 次。本轮核实相关测试进程 0、无重解析点，数据库可独占读取。删除命令随后在进程创建前被执行环境策略拒绝，`processStarted=false`、`writeOccurred=false`、`existsAfter=true`，沿用实际失败 1 次。旧 T16 夹具 `C:/Users/宋建建/AppData/Local/Temp/scodex-checkpoint-ui-XSnxnH` 沿用此前策略阻塞，条件未变，本轮尝试 0。两处原位保留，正式入口继续可用。证据[原清理记录][u235-step9-cleanup]、[清理补查][u235-step9-cleanup-followup]。 |

候选完整组件、T01—T11/T14—T16 指定场景及公开同版本补充矩阵已按各自报告验收。正式版本为 1.3.235.0，1,606 项组件与完整候选匹配，正式 T02/T11、公开归档后 T02 与正式清理后 T02 均通过。旧公开 EXE 与 1.3.235 展开目录已归档且逐文件哈希匹配，`public-portable-*` 范围实查 EXE 数为 1。第 9 步真实 T12 三个场景已通过，两个非关键测试夹具的清理状态见上表与清理回执。

T12 已按原矩阵“单文件普通 API 与真实 CLI App Server 分别复测恢复”的标准取得 Catbee 实测证据。公开单文件 UI 覆盖 Low、Max、一次 429 恢复、回复持久化和页面重载，正式 ASAR 原生引擎通过真实 CLI 覆盖一次 429 恢复与单次工具执行。报告分别绑定公开 ASAR 与正式 ASAR 的实际哈希。旧 selector 失败、启动回查与 ASAR 读取预检失败作为历史证据保留，后续成功结果完成 T12 结项。T13 的本地合成宿主证据沿用，真实受限验收恢复条件为授权隔离 Windows 宿主达到相应 Process Isolation 版本要求且正式组件 `--probe` 返回 `baseContainerApiPresent=true`。满足后接续原 `workspace-write` 的源文件修改、生成文件、回读、分类、正常撤销及后续用户修改冲突保护验收。宿主探测新增实施失败计数为 0。历史两次夹具未达标继续保留。两处非关键残留的清理待执行环境明确放行或本机人工处理后补查，计数及原路径见清理补查。

本轮接续核对公开 EXE、正式 ASAR、CLI 的当前哈希与 T12 报告绑定值匹配，公开 EXE 数为 1、正式 ProductVersion 为 `1.3.235.0`，复用 T12 三个已完成场景。宿主补查 SHA-256 `46eadb505ebbadda5fbd90216a169fe82fdc53f011b4532214752b83c538c0a4`。清理补查 SHA-256 `33cdf005f25a1a8d24b588f10543044963259658d0d51475132b40bd4786c05e`，两份 JSON 均已解析及核对。项目接续步骤见[项目交接](HANDOFF.md#u2-接续待办与检查点)。

[u235-build]: ../release/verification/reliability-release-20261224/formal-1.3.235/public-portable-build.log
[u235-public-t02]: ../release/verification/reliability-release-20261224/formal-1.3.235/public-t02.json
[u235-public-t11]: ../release/verification/reliability-release-20261224/formal-1.3.235/public-t11.json
[u235-formal-build-attempt1]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-build.log

[u235-formal-build-attempt2]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-build-local-electron.log
[u235-elevate-precheck]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-elevate-precheck.json

[u235-composition]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-composition.json
[u235-candidate-components]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-components-complete.json
[u235-candidate-t02]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-t02.json
[u235-candidate-t11]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-t11.json
[u235-prewrite]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-prewrite-validation.json
[u235-replacement-blocked]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-replacement-blocked.json
[u235-public-matrix]: ../release/verification/reliability-release-20261224/formal-1.3.235/public-matrix-remaining.json
[u235-candidate-matrix]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-matrix-remaining.json
[u235-candidate-continuation]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-continuation-t03-t05-t06-t08.json
[u235-candidate-t13-local]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-t13-local.json
[u235-candidate-t16]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-t16.json
[u235-native-cli-t12]: ../release/verification/reliability-release-20261224/formal-1.3.235/native-cli-t12-loopback.json
[u235-candidate-app-server-real]: ../release/verification/reliability-release-20261224/formal-1.3.235/formal-candidate-app-server-real.json

[u235-bound-recovery]: ../release/verification/reliability-release-20261224/formal-1.3.235/catbee-bound-attempt1-recovery.json
[u235-bound-preflight-failed]: ../release/verification/reliability-release-20261224/formal-1.3.235/catbee-local-preflight.json
[u235-bound-preflight]: ../release/verification/reliability-release-20261224/formal-1.3.235/catbee-local-preflight-asar-fix.json
[u235-bound-t12]: ../release/verification/reliability-release-20261224/formal-1.3.235/catbee-bound-t12.json
[u235-psec-probe]: ../release/verification/reliability-release-20261224/formal-1.3.235/psec-host-probe.json
[u235-step9-cleanup]: ../release/verification/reliability-release-20261224/formal-1.3.235/step9-cleanup.json
[u235-psec-probe-followup]: ../release/verification/reliability-release-20261224/formal-1.3.235/psec-host-probe-followup.json
[u235-step9-cleanup-followup]: ../release/verification/reliability-release-20261224/formal-1.3.235/step9-cleanup-followup.json
