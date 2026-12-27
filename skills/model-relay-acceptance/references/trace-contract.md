# 接力 trace 契约（schemaVersion 1）

检查器面向 Python 3.11+，无第三方依赖。它读取规范化证据，不是事件采集器。适配程序时读取现有实际日志和持久化状态；原始证据、适配方法、版本与 case 必须可对应。不要凭模型答复文案臆造执行事件。

## 顶层结构

~~~json
{
  "schemaVersion": 1,
  "execution": {"kind": "checker-fixture"},
  "models": [{"id": "mode1", "level": 1, "configured": true}],
  "cases": [{
    "id": "disabled", "scenario": "disabled", "taskId": "t1", "chatId": "c1",
    "baseModel": "mode1", "enabled": false, "failureThreshold": 2,
    "events": [
      {"seq": 1, "generation": 0, "taskId": "t1", "chatId": "c1", "type": "task_started", "model": "mode1"},
      {"seq": 2, "generation": 0, "taskId": "t1", "chatId": "c1", "type": "base_verified", "model": "mode1"},
      {"seq": 3, "generation": 0, "taskId": "t1", "chatId": "c1", "type": "task_completed"},
      {"seq": 4, "generation": 0, "taskId": "t1", "chatId": "c1", "type": "resources_released", "activeCalls": 0, "queueSlots": 0, "childTasks": 0}
    ]
  }]
}
~~~

真实运行的 execution.kind 为 `actual-app-controlled-model` 或 `actual-app-live-model`，另需 `runId`、`profilePath` 和 `executable: {path, sha256}`。每个真实 case 需要非空 `evidence: [{path, sha256}]` 原始记录清单；case 完成事件还需要 `persistedOutput: {path, sha256}` 与一致的 `finalTextSha256`。真实 EXE 和证据文件逐个回读摘要。相对路径以 trace 所在目录为基准。不要将配置密钥、认证头或整段聊天放入 trace。

## 事件语义

每个事件有严格递增 seq、相同 taskId/chatId 和整数 generation。任务从 generation 0 开始；relay_started、base_resumed、manual_switch、cancelled 各使代次加一，其他当前事件保持原代次。代次可从原生日志的请求标识映射，映射需说明；不能用当前代次重新标注迟到结果。

| type | 关键字段与可核对行为 |
| --- | --- |
| task_started | model 为 baseModel；一次开始 |
| execution_failed | failureClass 为 model/external；模型失败有非空 signature；外部失败清空模型连续失败计数 |
| assistance_requested | source=tool、requestId；需真实专用工具请求 |
| relay_started | model 已配置且高于当前等级；reason=assistance 或 consecutive-failures，后者达到 failureThreshold；允许继续升级，不设固定次数上限 |
| relay_answer / relay_failed | model 匹配当前接手者；随后 base_resumed 回到 baseModel |
| base_verified | model 为模式一；作为回交后核验的观测点 |
| tool_succeeded | operationId 是业务操作标识；同一成功操作再次执行判为重放。effects 可列真实文件 path/sha256。只重新展示旧工具结果时不生成新执行事件 |
| output_committed | model、generation 必须属于当前仍有效运行，取消中不能提交 |
| manual_switch | model 已配置；代次加一，自动接力暂停，直到 source=user 的 manual_released。若程序允许用户重新开启自动接力，在那个实际动作映射 manual_released |
| late_result_ignored | generation 小于当前，记录旧回调被丢弃；不能包含副作用提交 |
| relay_unavailable | reason=no-stronger-model；配置中确实不存在更高等级 |
| cancel_requested → cancelled | 先停止中再确认取消；之后仅允许资源收尾及迟到结果忽略 |
| task_completed | 正常接力须由模式一核验后完成；用户手动选定模型时遵循用户控制，不强行回切 |
| resources_released | 已完成/已取消之后，activeCalls/queueSlots/childTasks 都为 0；从实际运行证据取值 |

## 场景与边界

scenario 可选 upgrade-return、cancel、manual-priority、external-failure、relay-failure、no-stronger-model、disabled、repeated-relay。按本次改动选择所需集合，不能以任意一个通过场景冒充整项验收。manual-priority 需包含切换和旧结果忽略；repeated-relay 至少两次有效升级。模型配置按单次运行输入固定；不同配置用不同 trace。

检查器无法独立证明原始日志没有漏项、operationId 关联正确、工具实际未执行两次，或资源计数可信。真实验收还需用实际文件、服务记录、进程/请求状态和最终 UI 交叉核对。报告记录输入 SHA-256、执行类型和逐 case 结果；不把一轮中的失败 case 隐去。
