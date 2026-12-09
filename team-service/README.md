# Scodex 团队协作服务 0.1.0

负责人可以为项目添加成员、指派任务、退回修改和审批。指派成员从任务列表查看待办，提交文件并继续处理退回的工作。双方可以查看任务历史和下载历次提交。

桌面候选版 1.3.188 的「团队任务」和本机 CLI 共用 `E:\GDP\Scodex\data\team-collaboration\team.sqlite`。CLI 的 HTTP 服务默认监听 `127.0.0.1:4186`。桌面可直接使用 SQLite，HTTP 服务仅需在 CLI 调用时启动。SQLite 日志保存在同一 E 盘资料目录。通过 Windows 文件权限管理此目录，具备目录写权限的操作员可以签发凭据。

## 桌面操作

1. 从 Scodex 1.3.188 桌面候选程序的左栏打开「团队任务」，输入管理员签发的个人成员凭据。负责人创建项目、添加成员并指派任务。
2. 成员按状态筛选或重新打开任务。点「在聊天中处理」生成可编辑草稿，由成员核对并决定何时发送。已有未发送草稿时，先处理原草稿。执行期间会重新核对当前指派，任务在写入前被重新指派时，原执行会停止且不会写入文件。
3. 工作完成后回到团队任务，点「提交成果」选择文件。负责人在「变更与成果」查看记录并下载指定版本，可填写意见后「退回修改」，也可点「通过审批」。退回后成员从原任务提交新版。

[候选桌面验收](../docs/TEST_HANDOFF.md#scodex-1-3-188-desktop-candidate)

## 启动服务

在 PowerShell 中定位 E 盘已安装的 Node.js 24.11.0，再进入维护源码目录。

```powershell
$workbench = 'E:\GDP\Scodex'
$toolRoot = Join-Path $workbench 'workspace-tools'
$runtime = Get-Content -LiteralPath (Join-Path $toolRoot 'active.json') -Raw | ConvertFrom-Json
$teamNode = Join-Path (Join-Path $toolRoot $runtime.directory) 'node-v24.11.0-win-x64\node.exe'
Set-Location (Join-Path $workbench 'Scodex-source-app-server-1.3.115')
& $teamNode team-service/server.cjs serve
```

启动成功后输出版本、实际地址和资料目录名。使用 `serve <端口>` 更换端口时，在客户端终端设同一个 `SCODEX_TEAM_PORT`。用 `Ctrl+C` 停止服务。执行样例时可在各个终端先设 `$env:SCODEX_TEAM_PROFILE = 'team-collaboration-demo'`，以启用独立的 E 盘演示资料。服务和凭据签发命令应使用同一资料目录。

## 领取成员凭据

本机操作员在另一个 PowerShell 准备相同的 `$teamNode` 和工作目录，再签发两个成员凭据。以下命令将凭据保留在当前终端变量中。

```powershell
$leadToken = & $teamNode team-service/server.cjs issue project-lead
$memberToken = & $teamNode team-service/server.cjs issue project-analyst
```

账号使用 3 至 40 位小写字母、数字、连字符或下划线，并以字母或数字开头。凭据有效期为七天，再次 `issue` 会替换该账号当前的凭据。`revoke <账号>` 让当前凭据失效。数据库保存凭据的 SHA-256 摘要。个人终端使用 `$env:SCODEX_TEAM_TOKEN` 提供当前凭据，退出后可用 `Remove-Item Env:SCODEX_TEAM_TOKEN` 清除该会话变量。

## 从指派到交付

负责人创建项目、加入成员和指派任务。在各自终端操作时，用项目及任务命令输出中的 ID 替换下例变量。

```powershell
$project = [guid]::NewGuid().ToString()
$task = [guid]::NewGuid().ToString()
$env:SCODEX_TEAM_TOKEN = $leadToken
& $teamNode team-service/client.cjs me
& $teamNode team-service/client.cjs create-project $project '运营复盘'
& $teamNode team-service/client.cjs add-member $project project-analyst
& $teamNode team-service/client.cjs create-task $project $task project-analyst '库存盘点' '核对总数并提交工作簿。'
```

指派成员切换至自己的凭据，从项目及任务列表找到待办，读取当前 `version`，然后提交实际工作簿。每次新提交使用一个产物 ID。遇到传输中断而需要重试时，复用同一 ID、提交时的任务版本和文件。

```powershell
$env:SCODEX_TEAM_TOKEN = $memberToken
& $teamNode team-service/client.cjs projects
& $teamNode team-service/client.cjs tasks $project open
$current = & $teamNode team-service/client.cjs task $project $task | ConvertFrom-Json
$artifact = [guid]::NewGuid().ToString()
& $teamNode team-service/client.cjs submit $project $task $current.version $artifact 'E:\GDP\Scodex\data\盘点.xlsx'
```

负责人读取历史和最新任务版本，再审核当前提交。`approve` 完成任务。使用 `return` 并给出修改意见可重新打开任务，下一次提交会保留为新版本。发生版本冲突时先重新读取任务。

```powershell
$env:SCODEX_TEAM_TOKEN = $leadToken
$current = & $teamNode team-service/client.cjs task $project $task | ConvertFrom-Json
& $teamNode team-service/client.cjs review $project $task $current.version approve '总数核对通过。'
& $teamNode team-service/client.cjs download $project $task $artifact 'E:\GDP\Scodex\data\盘点-已审批.xlsx'
```

`remove-member <项目> <账号>` 撤销成员对该项目的访问。移交未完成任务时，负责人先将接手人加入项目，再用 `reassign <项目> <任务> <当前版本> <接手账号>` 指派。已提交但仍待审批的任务先退回再移交。产物提交上限为 8 MiB。下载校验 SHA-256，目标目录需已存在并支持硬链接（E 盘 NTFS 支持），目标文件名应可用。

## 命令索引

| 命令 | 参数 | 输出或操作 |
| --- | --- | --- |
| `me` | 无 | 当前账号与凭据过期时间。 |
| `projects` | `[after]` | 仅列可访问项目，每页最多 50 项。 |
| `create-project` | `<项目ID> <名称>` | 建立当前账号负责的项目。 |
| `project` | `<项目ID>` | 查看项目信息、身份和成员。 |
| `add-member`、`remove-member` | `<项目ID> <账号>` | 变更项目访问权限。 |
| `tasks` | `<项目ID> [状态] [after]` | 按 `open`、`submitted`、`approved` 筛选，每页最多 50 项。 |
| `create-task` | `<项目ID> <任务ID> <执行账号> <标题> [要求]` | 负责人向已加入项目的成员指派任务。 |
| `task` | `<项目ID> <任务ID> [before]` | 读取任务与最近 50 条历史，可用 `nextBefore` 继续查看。 |
| `reassign` | `<项目ID> <任务ID> <版本> <执行账号>` | 重新指派待处理任务。 |
| `submit` | `<项目ID> <任务ID> <版本> <产物ID> <文件>` | 指派成员提交文件。 |
| `review` | `<项目ID> <任务ID> <版本> <approve或return> [意见]` | 负责人审批或退回。退回必须填写意见。 |
| `download` | `<项目ID> <任务ID> <产物ID> <目标文件>` | 下载并校验选定成果版本。 |

项目和任务列表通过返回值中的 `nextCursor` 继续翻页。项目、任务和产物 ID 使用小写 UUID。服务的 HTTP 入口由 [server.cjs](server.cjs) 定义，CLI 从 [client.cjs](client.cjs) 调用。

## 运行验证与范围

在维护源码目录执行 `& $teamNode --test tests/team-service-http.test.mjs`。用例会启动实际回环服务、签发独立的测试凭据、从命令行提交并下载合成 XLSX、重启服务并检查 E 盘数据库。用例仅使用新建测试目录，运行后清理。备份资料前停止服务和操作员命令，再完整备份 `team-collaboration` 目录。团队 CLI/HTTP、成果审批和 SQLite 持久化已于 1.3.186 验收，服务实现沿用该版本。本轮 1.3.188 候选桌面回归 7/7，通过任务管理、协作草稿、两版成果和重启检查。跨设备登录、组织隔离和与 App Server 执行器联动在后续阶段验收。[路线图](../../Scodex迁移与产品迭代.md#迭代阶段) · [测试](../tests/team-service-http.test.mjs)
