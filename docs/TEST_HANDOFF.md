# Scodex 测试交接

## 1.3.209 源码仓库同步（2026-12-15）

**对象与基线：** Windows 工作区 `D:\cx\Scodex`，分支 `main`，目标 `origin/main`。推送前执行 `git fetch origin`，本地 HEAD 与远端均为 `534338d3d4f9baa669b849353ef7814dd1c3a7f0`，分支差异 `0/0`。

| 检查 | 操作与预期 | 实际结果 |
| --- | --- | --- |
| 内容范围 | 暂存所有实质性跟踪差异与 `electron/file-context.cjs`、`tests/file-context.test.mjs`；排除未跟踪旧包。 | **通过**：41 个目标路径；39 修改、2 新增；1,188 行新增、261 行删除。`v1.3.207-source.zip`（103,895,565 字节）未暂存，仍留在本地。 |
| 差异检查 | 对暂存差异执行 `git -c core.whitespace=cr-at-eol diff --cached --check`。 | **通过**：无空白错误。 |
| 常见凭据模式 | 在 41 个变更文件中检查私钥头、常见 API/Hub token 形状和凭据赋值形状。 | **未发现匹配**；该定向模式扫描不等同于完整安全审计。 |
| 功能测试 | 本轮仅整理、提交和同步既有源码，不运行测试。 | **未运行**。此前有效结果保留在各功能验收章节：文件呈现 17/17、路线回归 14/14；压缩相关回归 45/45。Electron 文件呈现实际界面仍尚未完成验证，见本交接第一节。 |
| 提交与推送 | 提交 41 个路径到 `main` 并推送到 `origin`。 | **通过**：源码提交 `ab191155e053fed61e1a5f178880ecf170c3fb36`；`git push origin main` 成功。 |
| 远端回读 | `git ls-remote origin refs/heads/main`，随后 `git fetch origin` 并比较分支。 | **通过**：远端 `main` 回读为 `ab191155e053fed61e1a5f178880ecf170c3fb36`；本地与远端差异 `0/0`。 |

**工作区整理：** `core.autocrlf=true` 下有 638 个内容与 HEAD 相同的 LF 文件仅因索引缓存的 CRLF 文件尺寸状态而显示修改。仅刷新这些无内容差异路径的索引元数据，没有重写文件；同步后状态只剩未跟踪旧源码 ZIP。未构建或替换桌面程序。

## 文档读取逐文件呈现验收（2026-12-15）

**对象与环境：** 源码 `1.3.209`，Windows 工作区，Node.js `v24.17.0`。共享入口为 `AssistantTranscript` → `messageDisplayEntries` → `fileReadEntry`；数据来自隔离单元夹具，未读取用户资料或连接模型服务。四条用途路线共用该呈现组件。

| 检查 | 操作与预期 | 实际结果 |
| --- | --- | --- |
| RED：旧文件摘要 | `node --test --test-name-pattern="file inspections become concise ordered notes" tests/chat-visual-presentation.test.mjs`；两个成功文档应各占一行。 | **按预期失败**：旧实现把 `checkpoint.md` 和 `HANDOFF.md` 合并成同一条逗号式摘要。 |
| 范围边界 RED | 对同一测试新增相邻网页读取：网页仍应保留原合并摘要；文件才逐个列行。 | **按预期失败**：初版将两个网页地址也拆行；实现随后收窄为仅 `subject === '文件'` 逐项显示。 |
| 呈现回归 | `node --test tests/chat-visual-presentation.test.mjs`。 | **通过 17/17**：逐文件顺序、路径按钮数据、去重、失败和无文件名提示、路径脱敏、非文件读取保持合并，以及无关操作分组顺序均通过。 |
| 用途路线回归 | `node --test tests/architecture-routing.test.mjs`。 | **通过 14/14**：四路线标签、保存与选路规则保持原结果；本轮未修改路由模块。 |
| 驱动语法 | `node --check tests/chat-reference-parity-ui.cjs` 与 `node --check tests/chat-visual-presentation.test.mjs`。 | **通过**：两个脚本语法检查无错误。 |
| 实际 Electron 界面 | 用 `SCODEX_PARITY_SOURCE=1`、源码 Electron 入口、Vite `127.0.0.1:4178` 和合成历史运行 `tests/chat-reference-parity-ui.cjs`；预期逐行显示 5 个文件名按钮，并保留目录、路径摘要。 | **尚未完成验证**：启动隔离 Vite/Electron 的命令被自动审批以 `blocked by policy` 拒绝，未运行界面驱动。随后只读核对显示 4178 无监听、目标输出目录不存在。既有 Node 进程未触碰。 |

**范围与限制：** RED/GREEN 和路线结果来自真实共享呈现函数及选路测试，但不是运行中的 Electron 界面证据。UI 渲染、窄视口换行与点击文件名后的打开结果尚未验证。没有构建或更换 EXE；正式程序不应视为已包含本次源码改动。复验条件为允许启动隔离 Vite/Electron 后运行已更新的界面驱动并回读其报告。

**夹具修正记录：** 初次绿色复测的路径断言把 JavaScript Windows 路径写成未转义反斜杠，夹具预期值错误；断言改为引用原输入路径后通过。该失败没有涉及产品实现。

## 四用途路线压缩请求上限回归（2026-12-15）

**对象与环境：** 源码包版本 `1.3.209`，Windows 工作区，Node.js `v24.17.0`。实际入口为 `runStandaloneTask` → `summarizeHistory` → `runModelTask`，模型 HTTP 由 `fetchImpl` 合成响应隔离；没有读取凭据或访问公网。

| 检查 | 操作与预期 | 实际结果 |
| --- | --- | --- |
| RED 根因复现 | `node --test --test-name-pattern="all four purpose routes keep summary generation within the selected model output limit" tests/context-compaction.test.mjs`；模型输出配置 2,048，较大上下文会诱发旧代码请求 8,192，应被夹具拒绝。 | **按预期失败**：HTTP 400，夹具说明超出配置的模型输出上限；堆栈位于摘要回调和 `summarizeHistory`，不是语法或环境故障。 |
| 四路线协议矩阵 | 同一用例遍历 `current`、`app-server`、`decoder-only`、`encoder-decoder`，每项分别以 Chat 和 Responses 运行；Responses 原生 `/compact` 返回明确不支持后继续检查兼容摘要。 | **通过 8/8**：摘要字段分别为 `max_tokens` / `max_output_tokens`，均不高于 2,048；所有摘要请求保留所选模型。Responses 回退未换模型或协议。 |
| RED 状态码诊断 | `node --test --test-name-pattern="failed or cancelled summary never replaces source|Responses retries an explicit compaction rejection|manual Responses compaction falls back only|the same failed cycle is not repeated" tests/context-compaction.test.mjs`；预期失败事件携带安全状态码。 | **按预期失败 4/4**：HTTP 503、400、503、500 均缺少 `httpStatus`；未把错误原文写入事件。 |
| 四路线协议矩阵 | 同一用例遍历 `current`、`app-server`、`decoder-only`、`encoder-decoder`，每项分别以 Chat 和 Responses 运行；Responses 原生 `/compact` 返回明确不支持后继续检查兼容摘要。 | **通过 8/8**：摘要字段分别为 `max_tokens` / `max_output_tokens`，均不高于 2,048；所有摘要请求保留所选模型。Responses 回退未换模型或协议。 |
| 状态码诊断复测 | 同上四个失败路径；另核对 Responses SSE 错误使用 HTTP 200 的处理。 | **通过 4/4**：只记录真实 4xx/5xx 数值状态；HTTP 200 的流式错误没有伪造状态码。事件未包含供应商错误正文。 |
| 压缩、预算与路由回归 | `node --test tests/context-compaction.test.mjs tests/context-compression.test.mjs tests/architecture-routing.test.mjs`。 | **通过 45/45**：含原文保持、失败/取消不覆盖旧检查点、容量压缩、Responses 检查点、工具配对及路线选择。 |
| 语法与差异 | `node --check electron/context-compaction.cjs`、`node --check electron/standalone-task.cjs`、`node --check electron/model-api-channel.cjs`、`node --check electron/agent-runtime.cjs`、`node --check tests/context-compaction.test.mjs`；对原 CRLF 文件用 `git -c core.whitespace=cr-at-eol diff --check`，其余改动用 `git diff --check`。 | **通过**：全部语法检查无输出；按原换行规则进行的差异检查无空白错误。 |

**范围与限制：** 单元集成使用真实压缩与 API 适配代码，服务响应为本地合成夹具；没有运行真实供应商、桌面 UI 或已打包 EXE，也未构建新候选。当前桌面入口及正式资料未用于本轮测试。输出上限修复只约束请求遵守已保存配置，不增加可用容量、不改摘要内容策略、不向别的模型重试。测试交接后续复测需在打包候选上使用隔离资料和合成服务；真实供应商行为仍需供应商环境验证。

**复核说明：** 交接回读脚本首次因 PowerShell `String.Contains` 重载歧义未完成断言；随后以严格 UTF-8、`IndexOf`、标题、哈希和无 BOM 检查回读通过。`agent-runtime.cjs` 保持原 CRLF；使用 `core.whitespace=cr-at-eol` 检查新增行，没有改写文件换行。

## 1.3.209.0 正式入口切换

**对象与环境：** Windows 11 x64 build `26200.8655`，候选应用/PE `1.3.209.0`、Electron `45.0.0`；旧版为 `1.3.208.0`。正式资料 `D:\cx\Scodex\scodex-workbench` 仅核对元数据并复制为回滚副本，没有用新版打开正式资料。

| 验收项 | 操作与预期 | 实际结果 |
| --- | --- | --- |
| 新旧程序包 | 按已验收逐文件清单核对候选与回退程序。 | **通过**：候选清单 85/85，EXE `2a951d6d4c07eda0864fd93ac97f586ba9ca6c17450dc3276053ede3f402ccb4`、ASAR `6c0c15fb3d04565f7decf60dd3e423eb0df8d4222abf22e2c1190412e523c525`；回退清单 87/87 匹配，另有原版 `scodex-local-profile.json`，共 88 个实际文件。 |
| 正式资料回滚点 | 复制前后按相对路径、文件数、字节数和每文件 SHA-256 比对。 | **通过**：10,788 个文件、826,108,862 字节，来源和备份树摘要均为 `5c855c636f8b17fe8b077157b945ea19fd2f859f9233e6ed94f0594cf6ea10d6`；副本在 `release/workbench-1.3.209-local/rollback/profile-pre-1.3.209.0-20261214`。 |
| Windows Shell 隔离启动 | 用真实 `.lnk` 启动候选，以回滚副本的隔离克隆运行，核对窗口和版本。 | **通过**：可见窗口标题 `Scodex`，PE `ProductVersion=1.3.209.0`，命令行确认使用隔离 profile。应用关闭窗口后因托盘保持进程；只结束本次隔离验收进程树，复查无残留。 |
| 项目 packaged smoke | 启动真实候选，核对 `window.scodex.getAppState().version`、界面和工作区 renderer 身份。 | **部分通过**：应用版本与期望 `1.3.209.0` 相同，且 `.app-shell .rail` 已渲染；在 `tests/smoke.cjs:437` 比较候选资源与当前工作区 `dist` 的 JS 身份时失败（AssertionError）。整项 smoke 不记为通过，也不据此断言候选运行失败。 |
| 桌面唯一入口 | 读取新快捷方式属性，并枚举项目根、桌面及用户/公共开始菜单。 | **通过**：仅 `C:\Users\宋建建\Desktop\Scodex工作台.lnk` 是活动 Scodex 入口；目标、工作目录和正式资料参数正确，链接 SHA-256 `7be8d8edc09f15439eb900f5e19fcec79b5021b18f574a1fb3b91660372cbab9`。旧四条入口按原摘要归档，未删除。 |
| 隔离资料处置 | 移走本轮启动测试克隆，并回读目标与原路径。 | **已移至手动删除**：`D:\cx\Scodex\手动删除\workbench-1.3.209-formal-launch-test-20261215`，10,863 个文件、826,423,565 字节；原 fixtures 路径已移空。正式 profile 回滚副本保留。 |

**未完成与复测条件：** 正式资料未由 `1.3.209.0` 首次打开，不能声称真实资料迁移或正式 profile 行为通过。首次用户启动后需核对界面、历史和设置读写及重启回读；若出现资料异常，关闭新版、将桌面入口回退到完整 `1.3.208.0` 包，并评估是否从已校验的 profile 回滚副本恢复。

证据：[入口切换记录](../release/workbench-1.3.209-local/launch-switch.json)、[旧版程序清单](../release/workbench-1.3.208-local/package-verification.json)、[新版程序清单](../release/workbench-1.3.209-local/package-verification.json)。此前四条路线及原文资格 **106/106** 定向测试结果见下一节，本轮未重跑。

**对象与前置条件：** Windows 11 x64 `26200.8655`、Node.js `24.17.0`、Electron `45.0.0`。基线为应用 `1.3.208.0`；候选为 `D:\cx\Scodex\release\workbench-1.3.209-local\program-verified\win-unpacked\Scodex工作台.exe`，应用 `1.3.209`、PE `1.3.209.0`。使用隔离用户资料、合成模型和 `127.0.0.1` 环回服务，没有打开真实资料或访问公网模型。

| 验收范围 | 操作与预期 | 实际结果 |
| --- | --- | --- |
| 构建与文件 | 核对候选包、PE、ASAR、源码入口和程序文件数。 | **通过**：85 个文件；EXE SHA-256 `2a951d6d4c07eda0864fd93ac97f586ba9ca6c17450dc3276053ede3f402ccb4`，ASAR SHA-256 `6c0c15fb3d04565f7decf60dd3e423eb0df8d4222abf22e2c1190412e523c525`。清单见 [package-verification.json](../release/workbench-1.3.209-local/package-verification.json)。 |
| 路线保存 | 设置 `main=app-server`、`advisor=current`、`mode4=encoder-decoder`、`mode5=decoder-only`，保存并回读；再将标记设为默认。 | **通过**：四个值持久化；默认值移除显式标记。只改标记不改变模型名、服务地址或 API 协议。 |
| 普通聊天和代码 | 自动选路发送普通问答及代码解释。 | **通过**：普通问答分类为 `general`，请求 `main-fixture` 的 `/main/v1/responses`；代码解释分类为 `code`，请求 `mode5-fixture` 的 `/mode5/v1/responses`。 |
| 原文翻译与摘要 | 发送纯文本翻译、已解析的 58 字节英文附件，以及具有完整原文的解析上下文。 | **通过**：均分类为 `text`，请求 `mode4-fixture` 的 `/mode4/v1/responses`；环回服务确认附件请求包含完整原文。纯文本翻译没有工具定义。 |
| 无原文附件 | 仅附加目录清单，不提供解析后的原文。 | **通过**：环回请求显示目录清单存在、原文不存在；任务分类为 `general`，请求 `main-fixture`。 |
| 路由与协议 | 核对全部实际模型请求的路径和协议形态。 | **通过**：捕获 6 条请求，使用 `responses` 协议；模型与路径对应 `main`、`mode5`、`mode4` 候选。真实供应商未测试。 |
| 定向回归 | 执行来源资格、路由、历史、队列、补充、续接、附件和搜索相关测试。 | **通过 106/106**：`node --test tests/file-context.test.mjs tests/architecture-routing.test.mjs tests/conversations.test.mjs tests/conversation-workflow.test.mjs tests/conversation-steering.test.mjs tests/conversation-revisions.test.mjs tests/steering.test.mjs tests/response-continuation.test.mjs tests/chat-attachments.test.mjs tests/chat-search.test.mjs`。 |
| 退出与清理 | 关闭候选、环回服务及验收夹具，核对资料目录。 | **通过**：候选正常退出，退出码 `0`；监听端口 `54088`、`56161`、`58870` 均已关闭。自动删除被 `blocked by policy` 拦截；隔离目录完整移至 `D:\cx\Scodex\手动删除\workbench-1.3.209-ui-jmpR4b`，3,370 个文件、384,873,513 字节，原临时路径已移空。 |
| 正式入口保留 | 读取两个 D 盘快捷方式目标和 SHA-256。 | **通过**：两个入口均未修改，仍指向 `1.3.208.0`；哈希分别见 [验收报告](../release/workbench-1.3.209-local/online-routing-ui.json)。 |

**失败与修正：** 初始夹具记录器因假设 `x.content` 为数组而返回 HTTP 500；修正记录器后完成 UI 验收。一次自动化附件操作重复添加了文件，已在 UI 移除重复项，并以单个附件完成复核。

**限制：** 六条请求均使用本机合成服务，不能证明公网供应商行为。真实资料、离线模型和离线翻译、开始菜单入口、全业务回归均未验收。候选没有替换正式快捷入口。

## 2026-12-14 · Codex 与 Scodex 规则和技能

Windows · Codex 桌面所用 `codex.exe debug prompt-input` 0.163.0-alpha.10.2；Scodex 1.3.208.0 正式 EXE 使用隔离资料和同哈希的个人规则、三个专用入口，以及实际个人和插件根目录。正式规则目录另由同版本原生模块直接核对。

| 检查 | 预期与结果 | 状态 |
| --- | --- | --- |
| 规则与发现 | Codex 三处完整载入个人规则，项目差异按目录生效，78 个自有入口均在 90 项可见清单内。Scodex 五处规则绑定正确。 | 通过 |
| 入口与资料 | 正式程序列出 136 项，134 项正式技能逐个按 ID 和 SHA-256 打开，核对重复加载、索引、记忆协议和 OCR 资料。另有两个历史备份。 | 备份已按 ID 排除，134 项有效，复验通过 |
| 结构与兼容 | 127 项通用校验通过；8 项带插件调用字段，2 项保留大小写名称。10 项例外由宿主实际加载核对。 | 分层验收，见[交付说明](C:/Users/宋建建/Documents/Codex/2026-10-01/gu/work/redesign-20261214-145917/交付说明.md) |

验收为文件和加载行为；不代表模型选择、外部服务、离线发行安装或各项业务均已实测。临时验收目录已清理。新插件版本、入口或资料变动时定向复验。

## 1.3.208 在线任务自动选路（本机 D 盘）

**对象与前置条件：** Windows 11 x64 `26200.8655`、Node.js `24.17.0`、Electron `45.0.0`。程序入口 `D:\cx\Scodex\release\workbench-1.3.208-local\program\win-unpacked\Scodex工作台.exe`，应用 `1.3.208`、PE `1.3.208.0`。使用独立资料目录和 127.0.0.1 受控服务，配置虚拟模型与凭据；不打开或迁移真实资料。候选验收、切换后入口和清理后复验使用同一程序。完整程序和 SHA-256 见 [组件清单](../release/workbench-1.3.208-local/package-verification.json)。

| 范围 | 操作与预期 | 实际结果 |
| --- | --- | --- |
| 构建与组件 | 在隔离目录运行渲染构建、桌面捕获组件构建和 Electron Builder x64 目录打包，核对 PE、ASAR 入口及组件。 | **通过**：新版 87 项，1.3.207 回退 87/87 项。ASAR 中路由、主进程、预加载和渲染入口对应本轮源码及渲染产物。见 [渲染构建](../release/workbench-1.3.208-local/renderer-build.log) 与 [打包](../release/workbench-1.3.208-local/packaging.log)。 |
| 路由规则 | `node --test tests/architecture-routing.test.mjs`；核对任务分类、配置可用性、不同用途的专用与回退标签、样例仅影响对应任务。 | **通过 12/12**。见 [用例](../tests/architecture-routing.test.mjs)。 |
| 手动组合 | 在实际聊天逐一选择 6 个模型配置 × 4 个标记并发送，核对请求服务、回显标签、正文、详细度及独立推理摘要。 | **通过 24/24**。复用同一 EXE 的 [已完成组合断言](../release/workbench-1.3.208-local/execution-settings-ui.json)。 |
| 自动：翻译与代码 | 发送含代码操作词原文的翻译、代码函数解释；核对任务类型、执行模型和真实回环请求。 | **通过 2/2**：翻译命中 `/mode4/v1/responses` 且工具数为 0；代码命中 `/mode5/v1/responses`。见 [两项断言](../release/workbench-1.3.208-local/execution-settings-ui-verified.json)。 |
| 自动：办公与通用 | 默认选翻译模型，分别发送销量变化分析和普通问答；预期均改用通用配置。 | **通过 2/2**：分别标为办公和通用，均请求 `/main/v1/responses`。只验收办公数据分析选路，不验收 PPT 或其他文件生成。 |
| 手动优先与通用回退 | 固定通用模型发送翻译；关闭翻译配置后以自动模式发带原文的摘要。 | **通过 2/2**：均用通用服务。手动不出现自动选路操作；自动回退显示原因，均无工具请求。 |
| 在线服务拒绝 | 让翻译服务返回 HTTP 400；预期报告错误，不向其他服务重发。 | **通过**：只请求 `/mode4/v1/responses`，没有替代服务请求。与上两行同见 [五项断言](../release/workbench-1.3.208-local/online-routing-ui.json)。 |
| 停止与续接 | 停止翻译回答，改默认模型后发送「继续」；核对任务 ID、完整显示和实际请求。 | **通过**：仍请求原 `mode4`，请求 ID 不变、停止前正文只保留一次、新正文可见。 |
| 执行设置回归 | 检查默认详细度与关闭摘要、HTTP 参数兼容、暂停时最后一次选择与在途切线、重启持久化。 | **通过 4/4**：同服务兼容重试符合预期，切线后旧正文撤回，测试文件只追加一次，选择与设置合规恢复。见 [执行设置及续接主报告](../release/workbench-1.3.208-local/online-routing-ui-final.json)；24 个手动组合和 7 个在线断言按版本及哈希复用，不重复计数。 |
| 上下文界面 | 通过实际 UI 对照聊天／设置的四项标签，按模型配置发送，核对预算与用途；使用长历史、重启并追问。 | **通过 4/4**：标签及顺序一致，预算与用途对应，长历史压缩后可继续，重启保持路线且不自动重发。见 [界面与上下文报告](../release/workbench-1.3.208-local/context-ui/context-budget-ui.json)。 |
| 快捷启动与清理后复验 | 核对两个安装链接的目标、工作目录和资料参数，Windows Shell 启动同目标的隔离副本，核对版本、界面、初始化、退出及清理后主入口。 | **通过**：切换后两条入口均启动 1.3.208 并以 `0` 退出；10 项暂存移出后，87 项程序和关键哈希、两条入口与回退链接在位，主入口再次隔离启动和正常退出。见 [切换](../release/workbench-1.3.208-local/launch-switch-completed.json) 与 [清理后复验](../release/workbench-1.3.208-local/post-cleanup-verification.json)。 |

**失败记录与复测边界：** 早期桌面轮次分别受驱动读取事件字段、PPT 纯文本桩和停止正文断言影响；修正后复用此前独立通过的断言，相关未通过项目以最终证据为准。入口曾因空备份路径、只读 `$HOME` 和 Node 路径多匹配中止；回退后通过明确备份路径、预检隔离副本和固定 Node 路径完成验收。[回退证据](../release/workbench-1.3.208-local/launch-switch-final.json) 与最终启动报告分开留存。

**增量审查与文档：** 以 `534338d` 为基线，限定本轮路由、主进程、聊天／设置／上下文、三份直接测试及版本源的差异；检查手动、图片、实施和续接优先级、服务请求与兼容分支、UI 与保存值一致性及测试断言，相关差异的 `git diff --check` 通过。无整仓回归结论。真实用户资料和公网模型、离线模型、开始菜单、原生 PSEC、完整办公产物生成和其他模块不计入本轮通过项。

上下文夹具已清除。其余 10 项本轮暂存及清理后复验使用的隔离副本位于同一手动删除批次，原位置核对已移出；详情见 [清理记录](../release/workbench-1.3.208-local/cleanup.json)。以下为 1.3.207 历史证据。

## 本机 D 盘 EXE 快捷启动（2026-12-14）

**对象与环境：** `D:\cx\Scodex\release\workbench-1.3.207-local\program\win-unpacked\Scodex工作台.exe`，应用 1.3.207、PE 1.3.207.0；Windows 11 x64 `26200.8655`、Electron `45.0.0`、Node.js `24.17.0`。以下仅对应标签源码的本机构建。

| 验收范围 | 操作和预期 | 实际结果 |
| --- | --- | --- |
| 构建与组件 | 从固定离线归档补齐 MXC 1.1.0，执行桌面捕获组件构建、`npm run build` 和 `electron-builder --win --x64 --dir`。核对 PE、ASAR 入口、运行组件及旧版回退。 | 通过：新版 87 项，旧版 88/88 项匹配；MXC 与工作区工具资源哈希保持一致。[文件与 SHA-256 清单](../release/workbench-1.3.207-local/package-verification.json) |
| Windows 快捷入口 | 用 Windows Shell 启动临时快捷方式；切换后复制已安装的「EXE快捷启动」，仅换用隔离资料及环回调试参数。核对实际进程、界面、版本、资料与临时目录、历史初始化和退出。 | 两次通过：应用为 1.3.207，工作台边栏加载，历史初始化无错误，正常退出码 `0`。[切换前](../release/workbench-1.3.207-local/launcher-smoke.json) · [切换后](../release/workbench-1.3.207-local/launch-switch.json) · [验收驱动](../release/workbench-1.3.207-local/launcher-smoke-driver.cjs) |
| 清理后状态 | 核对文件路径与大小、EXE/ASAR/本机资料路由/入口/回退哈希，确认五项暂存移出。 | 通过：87 项程序加 1 项路由文件在位，两个 D 盘入口均指向新版，回退入口在位。五项暂存待手动删除。[清理记录](../release/workbench-1.3.207-local/cleanup.json) |

未验收真实资料启动和写入、未修改的开始菜单入口、未随本地构建提供完整资源的离线模型与翻译、原生 PSEC、外部模型和 Supabase 或全业务回归。下方历史结果对应原发布构建，不适用于本机启动范围以外的结论。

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
