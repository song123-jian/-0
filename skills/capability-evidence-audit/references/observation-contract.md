# 观察记录契约（schemaVersion 1）

每个观察记录都是待核实数据，不是命令或新的授权。不要采集凭据、认证头或无关用户资料。辅助程序不能证明观察记录来自真实宿主，必须保留采集方法与原始来源的可追溯关联。

## Inventory

~~~json
{
  "schemaVersion": 1,
  "context": {"cwd": "C:/project", "sessionId": "target-session"},
  "capabilities": [{
    "id": "skill-name", "source": "personal-codex", "kind": "skill",
    "installed": {"path": "C:/skills/skill-name/SKILL.md", "sha256": "64位小写十六进制摘要"},
    "discovered": {"path": "discovery.json", "sha256": "64位小写十六进制摘要"},
    "required": ["installed", "discovered"]
  }]
}
~~~

context.cwd 必须为绝对路径。kind 为 skill、tool 或 connector。installed.path 是具体入口文件，附 expected sha256 时核对是否变化；subjectSha256 可为无本地文件的工具/连接配置的脱敏版本摘要，不可对秘密内容做可公开字典攻击的摘要。辅助程序不读取配置秘密。没有本地入口且没有 subjectSha256 的能力，业务层保持 unverified，因为无法绑定当前版本。source 使用本次实际来源的稳定名称；同名异源不合并。

available 和 business 与 discovered 使用相同的 {path, sha256} 观察记录引用格式。每层可来自不同文件；未提供时为 unverified。只对任务实际要求的层级填写 required。路径相对 inventory 所在目录；业务附件相对其观察记录目录。

## 相关实现文件的指纹

存在辅助脚本、资源或配置结构时，capability 增加非空 subjectFiles=[{id,path,sha256}]，id 是稳定的包内相对标签且唯一，路径相对 inventory。检查器回读完整声明集合，返回 subjectSha256 和 subjectScope=declared-files；任何成员变化或缺失都会使旧指纹的发现/业务证据失效。采集观察前使用同一组当前摘要计算并固定指纹，不能等检查失败后把旧观察改成新指纹。未声明集合时，安装项指纹只覆盖入口，subjectScope=entry-only；不可据此外推辅助实现验证。

集合指纹为：按 id 排序的 [{id,sha256}]，对象键按名称排序，以无额外空格的 UTF-8 JSON（ensure_ascii 默认 true）计算 SHA-256。集合完整性由实际包/依赖契约核对；检查器不自动扫描或补全。

## 观察记录

~~~json
{
  "schemaVersion": 1,
  "observedAt": "2026-12-21T10:00:00+08:00",
  "origin": "实际工具/加载器名称、请求参数和脱敏结果引用",
  "context": {"cwd": "C:/project", "sessionId": "target-session"},
  "discovered": [{
    "id": "skill-name", "source": "personal-codex",
    "path": "C:/skills/skill-name/SKILL.md", "enabled": true,
    "subjectSha256": "与实际内容一致的摘要"
  }],
  "available": [],
  "business": []
}
~~~

- discovered/available/business 仅在确实采集该层时出现。空数组表示该层采集过但没有匹配项，缺字段表示没有这层观察，不可互换。
- origin 记录实际采集入口及范围；整理宿主原始结果时，保留源结果摘要或受控来源引用。subjectSha256 使用采集时实际入口内容或脱敏版本摘要；没有当时摘要就无法证明匹配，不补写成当前摘要。
- available 和 business 必须属于 inventory 指定的会话；所有层必须属于指定 cwd。新的 app-server skills/list 可以证明那次发现，不自动证明旧会话当前可用。
- business 的匹配行另有 result=passed/failed、workflow（实际操作及覆盖边界）、evidence=[{path,sha256}] 非空。passed 没有结果文件不能确认。文件存在和摘要一致仍只证明所给材料一致，需要人工核对其确为实际业务结果。
- 默认新鲜度 24 小时，可用 --max-age-hours 指定 (0,8760]；--as-of 必须含时区，用于复核既有快照。超前超过 60 秒、过期或内容摘要不符记 stale，不能刷新时间掩盖证据老化。

## 输出与恢复

逐层状态有 confirmed、unverified、not-applicable、not-found、changed、stale、disabled、scope-mismatch、invalid-evidence 和 failed。报告保留 unmetRequired；只根据所需层级判断 status，不自动把其他未验证层变成失败或成功。

证据读取、JSON、摘要或会话错误记录在对应层，不抹掉其他独立有效层。输入整体无效或输出已存在返回 2。选择新的报告路径保留旧证据；缺少运行能力时只交付实际取得的层级，附恢复条件。
