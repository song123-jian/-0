---
name: ticket-folder-series-print
description: "在 Windows 上预检或批量打印多个目录的 A5 PDF 票据；排除 ZIP，按铁路票份数核算，记录批次状态并防止重复提交。"
---

# 多目录 A5 票据批次

用于用户一次给出多个票据目录，或在已建立的票据打印上下文中明确要求“继续打印”时。普通 PDF 编辑、单文件排版和未授权的实际打印不适用。

## 目标与边界

- 只处理每个目录顶层的 `.pdf`；报告并排除 `.zip`，不解压、不移动、不删除源文件。
- 复用 `a5-folder-ticket-print/scripts/batch_print_a5.py` 完成 PDF 分类、600 DPI 渲染和 Windows A5 打印；不要复制其打印逻辑，也不要打开 WPS。
- 铁路电子客票两份，其他 PDF 一份；同内容但不同路径的文件默认仍分别打印。
- 默认打印机为 `Canon Generic Plus PCL6`；用户指定其他已安装打印机时按指定值执行。
- 所有目录必须先完成整批预检；任何目录阻断时不得提交整批任务。

## 授权门禁

默认只做预检，不产生打印外部写入：

```powershell
python scripts/series_print.py "C:\path\to\folder-a" "C:\path\to\folder-b" --printer "Canon Generic Plus PCL6"
```

只有用户明确要求实际打印时才加入 `--execute`：

```powershell
python scripts/series_print.py "C:\path\to\folder-a" "C:\path\to\folder-b" `
  --printer "Canon Generic Plus PCL6" --execute
```

打印样张同样需要明确授权。开发、预检和回归测试不得调用 `--execute`，除非用户在当前任务中明确授权实际打印。

## 批次状态与防重复提交

- 默认状态目录是 `%USERPROFILE%\.codex\ticket-folder-series-print`，可用 `--state` 指定隔离路径。
- 批次 ID 由目录路径、每个 PDF 的 SHA-256、打印机和份数规则共同生成；目录顺序变化不应改变批次 ID。
- ledger 先原子 claim 再准备渲染；同一批次有活动记录时拒绝并发执行，已有终态记录时默认拒绝重打。
- 只有用户明确要求重打时才加 `--allow-reprint`。不要以“队列已经为空”“脚本超时”或“回执缺失”为理由自动重投。
- 提交回执缺失、部分提交、任务未被队列观察到或队列查询失败时，状态必须是 `unconfirmed`，先回查状态，不得标记完成或重投。

## 队列验收

1. 提交前查询打印机和当前队列，记录基线。
2. 用批次标识生成唯一文档名，并通过原 A5 助手提交合并清单。
3. 只有所有预期任务均已提交、均被队列观察到、相关任务最终离开队列且没有错误状态时，才标记 `queue_drained`。
4. `queue_drained` 只证明队列终态，不证明纸张已经实际输出；最终答复必须保留 `physical_output_verified: false`，除非用户或现场证据独立确认。

## 输出

预检输出计划、每个目录的 PDF/ZIP/铁路票/普通票/预计任务数、重复哈希组和警告。执行后额外输出批次 ID、提交数、队列观察数、出队数、打印机状态、未确认原因和状态文件位置。每个批次在 ledger 中保存 `manifest.json` 和 `summary.md`。

## 失败处理

- 源 PDF 在预检后发生变化：停止提交并要求重新预检。
- 任一目录不存在、没有顶层 PDF、解析失败、打印机不可查询或 A5 入口缺失：整批不提交。
- 单次提交已经发生但结果不明：保留 `unconfirmed` 记录，等待权威队列或打印系统状态；禁止同一批次静默重试。
- 保留原目录和 ZIP，不为“清理”而删除用户文件。
