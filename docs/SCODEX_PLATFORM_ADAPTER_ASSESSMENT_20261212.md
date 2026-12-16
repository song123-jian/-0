# Scodex 平台适配与兼容性评估

评估日期为 2026 年 12 月 12 日，源码基线为 1.3.190，正式入口基线为 1.3.189.0。评估依据为总体规划 1.3 第 5.4、5.5 节、当前源码和项目/测试交接记录。

## 结论

本轮采用“总体规划 P0/M0 与 M1/D03 契约，融合现有实现”的方案。

现有 App Server、SQLite 会话、权限策略、MCP、Claude Code JSONL 导入、Supabase 快照、定时任务、Plan/Goal 和文件办公执行器已经承担稳定运行路径。直接替换这些模块会破坏已验收的回退链路和用户数据边界。规划要求的平台差异显式声明，未知权限与未验证能力按拒绝处理，因此本轮先建立独立 PlatformAdapter、SourceAdapter、统一能力网关和运行契约，再把现有执行器作为 Scodex/Codex 兼容后端。

本轮桌面端落地增加“电脑工作台”入口。该入口集中展示本机能力契约、外部产品的桌面内容参考映射、运行中任务、审批、Goal、定时任务和最近运行记录，并直接复用现有聊天、权限、定时任务和项目入口完成操作。

## 能力匹配矩阵

| 对象 | 当前可复用实现 | 本轮状态 | 兼容性判定 |
| --- | --- | --- | --- |
| Scodex 本机执行 | App Server、SQLite、MCP、权限、文件/办公、定时任务、Plan/Goal | 已验证 | 原路径保留，作为 native adapter |
| OpenAI Codex | 本机 Codex CLI、App Server、Skills、MCP、工作区工具、Plan/Goal | 本机兼容能力可声明，官方 Codex App/Remote 未连接 | 采用兼容适配器，禁止把本机能力外推为官方远端能力 |
| Claude Cowork | Claude Code JSONL 本地导入和轮询同步 | 本地来源兼容，Cowork 账号/连接器未配置 | 不声明 Cowork 官方会话、工具或云端计划已接入 |
| OpenAI ChatGPT Work | 现有模型通道、MCP 和本机工具可作为未来后端 | Work/Workspace Agents/Connected Apps 未授权 | 不声明工作区 Agent、Connected Apps、File Search 或事件任务已接入 |
| 腾讯 WorkBuddy | 当前没有稳定公开适配入口 | 未配置、未验证 | 仅登记能力边界和授权缺口，运行时返回稳定错误 |

## 本轮冻结的契约

- PlatformAdapter 使用 `scodex.platform-adapter.v1`，显式登记平台、API 版本、会话、上下文、工具、知识、流式事件、批准、取消、Plan、Goal 和自动化能力。
- SourceAdapter 使用 `scodex.source-adapter.v1`，显式登记认证、变化列表、对象、ACL、全量扫描、删除和重新授权能力。
- 来源变更使用 `scodex.source-change.v1`，包含 `sourceId`、`objectId`、`operation`、`sourceRevision`、内容摘要、ACL 修订、观察时间和幂等键。
- 统一运行契约使用 `scodex.run.v1`，包含稳定 `taskId`、`revision`、`runId`、幂等键、输入快照、权限快照、预算、状态和事件。
- 稳定错误码包含 `unsupported`、`authorization_required`、`permission_denied`、`rate_limited`、`provider_unavailable`、`schema_unsupported`、`version_conflict` 和 `invalid_cursor`。未验证能力不会静默降级为已支持。

## 明确不在本轮伪造的内容

本轮不写入供应商令牌，不模拟 WorkBuddy、Claude Cowork 或 ChatGPT Work 的账号授权，不把公开网页或一次公网请求当作平台接入，不实现未取得租户权限的 Workspace Agents、Managed Agents、Cowork 云连接、Connected Apps、File Search 或 WorkBuddy 任务控制。取得真实租户和版本证据后，可在同一契约下新增版本化适配器。

## 回退与验收

现有 `chat:send`、文件、MCP、定时任务、Goal 和设置主路径保持原入口。平台网关通过主进程和 preload 暴露只读能力矩阵、运行契约准备和来源变更规范化入口，电脑工作台只对本机 `scodex` 能力生成契约记录。未配置外部平台时返回稳定错误，不改变既有 Scodex/Codex 本机路径。验收覆盖契约单测、电脑工作台实际入口、定时任务和运行控制回归、构建包核对及正式入口复验。
