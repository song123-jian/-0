# 按任务选择技能

按当前宿主已暴露的标识选用。下表是本次本机安装快照，包含未必已启用的插件与离线版内置来源。脚本、账号或服务是否可用需要单独核实。插件列使用“插件目录名:技能名”帮助区分来源；以会话返回的实际 ID 为准。

## 容易混淆的任务

| 目标 | 选择依据 |
| --- | --- |
| 理解需求与规则 | `requirement-understanding` 梳理目标与方案。遇到指代、纠正或授权边界时用 `requirement-rule-alignment` 对照生效规则。正式需求规格用 `requirements-doc`。 |
| 改代码或只读评审 | 实施时用 `code-write-review`，只读差异选 `pr-reviewer`。旧数据兼容补 `data-migration-validation`。 |
| 故障排查 | 缺操作路径用 `bug-repro-plan`，解释现有报错用 `error-message-explainer`，定位运行状态用 `runtime-diagnostics`，已有复现再用 `systematic-debugging`。 |
| 表格与文档 | 文件制作、实时应用和工作台内置工具分别选择。个人 `pdf` 与插件 `pdf:pdf` 按运行环境择一。Scodex 正式版优先 `scodex-` 入口，离线包使用 `bundled:` 来源。 |
| 技能管理 | 单包创建更新看 `skill-creator`，批量治理、打包和恢复看 `skill-library-maintenance`，经验管理看 `skill-learning-memory`。 |
| MCP 业务操作 | 按服务和任务对象检索，先查真实连接及字段，服务名相似不等于账号或授权相同。 |

## 本地制作与操作

- `a5-folder-ticket-print`：A5 票据批量打印。
- `complete-workflow`：研究报告与内容交付。
- `file-to-doc`：批量转 Word 97–2003。
- `image2`：Image2 指定服务制图。
- `ocr-file-converter`：扫描件识别与转换。
- `pdf`：本地 PDF 内容与版面。
- `playwright`：浏览器真实流程验收。

## 移动应用资料与安全工程

- `android-crypto-parameter-audit`：Android 加密设计资料核对。
- `android-dex-decompile`：Android 构建产物对照。
- `android-drm-info-audit`：Android 播放许可资料。
- `android-manifest-exported-audit`：Android 组件声明核对。
- `android-toolchain-check`：Android 构建环境核对。
- `apk-analysis-pipeline`：APK 交付清单复核。
- `apk-static-security-review`：Android 发布资料审阅。
- `mobile-reverse-report`：移动应用证据报告。
- `security-best-practices`：安全设计与防护约定。

## 工程与协作

- `api-design`：接口契约与兼容。
- `bug-repro-plan`：缺陷复现与移交。
- `code-generation`：项目内代码实现。
- `codebase-orientation`：代码库定向导航。
- `debugging-checklist`：证据化排障清单。
- `dependency-install-helper`：依赖安装与环境修复。
- `dependency-upgrade-plan`：依赖升级与回退。
- `error-message-explainer`：错误消息与调用栈解释。
- `git-basic-helper`：Git 分支与变更管理。
- `performance-optimization`：实测性能优化。
- `pr-reviewer`：变更缺陷评审。
- `runtime-diagnostics`：实际运行诊断。
- `sql-database`：SQL 查询与数据核对。
- `unit-testing`：行为单元测试。

## 写作与资料

- `business-email`：商务邮件起草。
- `contract-and-proposal-writer`：合同与商务提案。
- `customer-service-replies`：客服答复与升级。
- `information-retrieval`：可追溯信息检索。
- `knowledge-summary`：材料归纳与摘要。
- `meeting-minutes`：会议纪要与行动项。
- `official-notice`：通知与公告。
- `pattern-analysis`：图案规律与重复单元。
- `prompt-optimization`：提示词改写与验证。
- `seo-writing`：搜索意图与文章写作。
- `text-rewriting`：保真改写与润色。
- `translation-localization`：翻译与本地化。

## 数据与报表

- `dashboard-review`：经营看板审查。
- `data-analysis`：业务数据分析。
- `data-visualization`：指标图表设计。
- `excel-automation`：Excel 批处理自动化。
- `excel-workbook`：Excel 文件与公式。
- `number-analysis`：数值与序列核对。
- `table-cleaning`：表格清洗与对账。

## 界面与呈现

- `form-table-audit`：表单与数据表审查。
- `frontend-implementation`：前端流程实现。
- `ppt-beautify`：演示文稿版式打磨。
- `ppt-logic-restructure`：汇报逻辑与页序。
- `responsive-grid-check`：断点与响应式布局。
- `screenshot-regression-check`：截图差异与回归。
- `typography-tuning`：字体层级与中文排版。
- `ui-polish`：界面细节打磨。

## 需求与交付

- `project-plan`：项目计划与里程碑。
- `requirements-doc`：需求规格与验收。
- `task-breakdown`：任务拆解与依赖。
- `task-tracking`：进度跟踪与交接。

## 工作流程

- `code-write-review`：边写边审与实机复测。
- `data-migration-validation`：持久化数据迁移验收。
- `requirement-rule-alignment`：需求理解与规则对照。
- `requirement-understanding`：需求理解与实施范围。
- `skill-learning-memory`：经验检索与纠错。
- `skill-library-maintenance`：技能库维护与归档。
- `skill-router`：任务与技能分流。
- `systematic-debugging`：根因定位与定向修复。
- `test-driven-development`：行为回归与测试驱动。

## 服务连接

- `21risk-automation`：21risk 服务协作。
- `2chat-automation`：2Chat 服务协作。
- `ably-automation`：Ably 服务协作。
- `abstract-automation`：Abstract 服务协作。
- `abuselpdb-automation`：Abuselpdb 服务协作。
- `abyssale-automation`：Abyssale 服务协作。
- `accelo-automation`：Accelo 服务协作。
- `accredible-certificates-automation`：Accredible Certificates 服务协作。
- `acculynx-automation`：AccuLynx 服务协作。

## 系统能力

- `imagegen`：图像生成和编辑。
- `openai-docs`：OpenAI 官方资料核实。
- `review-agent`：受托只读代码审查。
- `skill-creator`：创建或更新单项技能。
- `skill-installer`：安装指定技能。

## 构建与协作插件

- `circleci:chunk`：CircleCI Chunk 协作。
- `circleci:circleci-builds`：CircleCI 构建诊断。
- `circleci:circleci-cli`：CircleCI 命令行。
- `circleci:circleci-config`：CircleCI 配置设计。
- `github:gh-address-comments`：GitHub 评审意见处理。
- `github:gh-fix-ci`：GitHub 检查失败修复。
- `github:github`：GitHub 事项与仓库定位。
- `github:yeet`：GitHub 变更发布。
- `glm53-bridge:glm53-delegation`：GLM5.3 明确委托。

## 设计插件

- `figma:figma-code-connect`：Figma 组件代码映射。
- `figma:figma-create-new-file`：Figma 新建文件。
- `figma:figma-generate-design`：Figma 页面设计。
- `figma:figma-generate-diagram`：Figma 图示。
- `figma:figma-generate-library`：Figma 设计系统。
- `figma:figma-use`：Figma 画布操作。
- `figma:figma-use-figjam`：FigJam 协作白板。
- `figma:figma-use-slides`：Figma Slides 编辑。

## 游戏制作插件

- `game-studio:game-playtest`：浏览器游戏试玩。
- `game-studio:game-studio`：游戏制作分流。
- `game-studio:game-ui-frontend`：游戏界面与反馈。
- `game-studio:phaser-2d-game`：Phaser 二维交互。
- `game-studio:react-three-fiber-game`：React 三维场景。
- `game-studio:sprite-pipeline`：二维精灵与序列帧。
- `game-studio:three-webgl-game`：Three.js 浏览器场景。
- `game-studio:web-3d-asset-pipeline`：三维资源导入与优化。
- `game-studio:web-game-foundations`：网页游戏基础架构。

## 动画与视频插件

- `hyperframes:gsap`：GSAP 动画时序。
- `hyperframes:hyperframes`：HyperFrames 视频构成。
- `hyperframes:hyperframes-cli`：HyperFrames 命令行。
- `hyperframes:hyperframes-registry`：HyperFrames 组件接入。
- `hyperframes:website-to-hyperframes`：网页内容转视频。
- `remotion:remotion-best-practices`：Remotion 合成与渲染。

## 数据与知识插件

- `mixpanel-headless:dashboard-expert`：Mixpanel 看板。
- `mixpanel-headless:mixpanel-auth`：Mixpanel 连接状态。
- `mixpanel-headless:mixpanel-headless-setup`：Mixpanel 环境准备。
- `mixpanel-headless:mixpanelyst`：Mixpanel 产品分析。
- `notion:notion-knowledge-capture`：Notion 知识沉淀。
- `notion:notion-meeting-intelligence`：Notion 会议准备。
- `notion:notion-research-documentation`：Notion 多源研究。
- `notion:notion-spec-to-implementation`：Notion 规格转任务。

## 工作台与文件插件

- `computer-use:computer-use`：Windows 界面操作。
- `documents:documents`：Word 文件编辑。
- `pdf:pdf`：PDF 插件排版核对。
- `presentations:Presentations`：演示文稿制作。
- `spreadsheets:Spreadsheets`：电子表格文件。
- `spreadsheets:excel-live-control`：实时 Excel 工作簿。
- `template-creator:template-creator`：可复用产物模板。
- `visualize:visualize`：对话交互可视化。

## Scodex 原生办公

- `bundled:documents`：Scodex 文档处理。
- `bundled:evidence-analysis`：Scodex 资料证据核对。
- `bundled:presentations`：Scodex 演示文稿。
- `scodex-documents`：Scodex 文档处理。
- `scodex-evidence-analysis`：Scodex 资料证据核对。
- `scodex-presentations`：Scodex 演示文稿。
