# github-release-publisher 测试交接

## 本轮对象与环境

2026-12-20 的对象为 SKILL.md 和 references/github-workflow.md。Windows、Python 3.12、桌面 codex-cli 0.179.0-alpha.5.1，以及 Node.js 24.11.0 调用的 Scodex 现存源码加载器。共享测试过程、失败记录、覆盖边界和评分集中在[主测试交接](../../AGENTS-配套/TEST_HANDOFF.md#skill-experience-2026-12-20)。

| 对象 | 写前 SHA-256 | 写后 SHA-256 |
| --- | --- | --- |
| SKILL.md | E88A1BFE23B09D5D0A829C1C11D79C27BF9BA7F663B876B2832CA2B5F4F0E006 | C59C7769920B057A5F31D8AFF83469D54D6112ED035CEF896BB0C6F77E6781CE |
| references/github-workflow.md | DA9CD0EB53771B487C50B432EB33DEF7FCEBD1BE0FA3717167C36492AEF1543D | 8729FE0B801627F4F33FAA64719168BEB7F281469E1F4D5E0597FA4DE2674592 |

## 场景、结果与有效证据

| 场景与操作 | 预期 | 实际 |
| --- | --- | --- |
| 官方 quick_validate.py 对本目录校验 | 名称和 frontmatter 有效 | 通过，输出 Skill is valid! |
| 内容和引用审阅 | 逐资产字段与身份对应，既有仅上传和验收复用条件保留，编码可读 | 通过，2/2 入口相对链接有效，UTF-8 无 BOM，CRLF 保留 |
| Codex 实际发现 | 刷新后按完整路径识别本目录 | 通过，唯一 user 来源、enabled=true，详情见共享发现回执 |
| Scodex 源码读取 | 选择本目录后正文和参考文档哈希匹配，停用时拒绝选择 | 通过，直接调用现存加载模块，来源为本轮临时只读目录 |
| Codex 原生显式正文装配 | 调试输入中出现指定 Skill 全文 | 尚未完成验证，prompt-input 请求成功但正文匹配为 0，失败断言保存在共享回执 |

## 历史、范围与复测条件

2026-12-13 的文档校验只对应当时 E88A1BFE23B09D5D0A829C1C11D79C27BF9BA7F663B876B2832CA2B5F4F0E006 的正文。原始副本与此前替换失败、索引修正记录保存在[本轮写前原件](../../AGENTS-配套/Skill-经验更新-20261220/originals/codex-personal/github-release-publisher/TEST_HANDOFF.md)和[历史回退索引](../../AGENTS-配套/Skill-经验更新-20261213-1900/restore-index.json)。

本轮证据覆盖文档、发现和源码加载器读取。真实 GitHub 资产上传下载、桌面 UI 和模型业务的验收待对应任务执行。内容、入口、引用、元数据或加载器变更时，只补验受影响范围。原件和证据为保留材料，本轮临时测试文件数为 0。
