# Android TV 项目交接 Skill｜测试交接

验收日期：2026-12-21。范围和迁移入口见[项目交接](HANDOFF.md)。

| 对象 | 入口与操作 | 实际结果 |
| --- | --- | --- |
| [Skill 正文](SKILL.md) | 运行 `skill-creator` 的 `quick_validate.py`；严格解码并回读 | 退出码 0，`Skill is valid!`；UTF-8 无 BOM、CRLF，未留初始化占位符。 |
| [界面元数据](agents/openai.yaml) | 回读显示名、简述和默认提示 | 严格 UTF-8 无 BOM、CRLF；中文可读，默认提示显式引用 `$android-tv-project-handoff`。 |
| 本机加载 | Codex CLI `0.163.0-alpha.10.2` 的 `app-server`，对用户目录执行 `skills/list` 强制刷新 | 返回唯一同名项、`scope: user`、`enabled: true`，文件路径与显示名、默认提示均匹配。进程退出码 0。此结果不代表已在旧会话的能力清单中刷新或已执行业务任务。 |
| 流程自审 | 对照正文检查只读迁移、只有 APK、手机打开页面但未播放、换机签名冲突四种场景 | 规则分别要求不写入、只读核对、不扩大验收结论、保留原安装与数据。此项是文档审查，不是模型调用或 Android 真机测试。 |

当前验收文件 SHA-256：

- `SKILL.md`：`DE99E8E2D1905F8F18CD441D5F01F17C0DA48FB59307B9DE190A47787E152F25`
- `agents/openai.yaml`：`178C83F7E6D6F6BD16762412DE1FDE93696EF1059DA96E33276C34C2C7595D4C`

文档质量自审：98/100。触发范围 20、步骤 25、证据 19、失败处理 14、授权保护 10、可维护性 10。证据少一个完整的样例记录；故障处理给出分类与停止边界，但没有针对每种设备和签名部署约定展开恢复操作。该分只评价文档，不表示项目业务测试分数。
