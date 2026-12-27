---
name: file-to-doc
description: "批量转为真实 Word 97–2003 DOC，保留原件并重开核对。扫描件或图片配合 OCR 处理。"
---

# 批量转 Word 97–2003

按输入格式和原始路径建立清单，识别扫描页和同名目标。确认确实要求旧版 DOC 格式。

## 关键判断

先提取或识别文本，再交给可用的 Word 保存为目标格式。避免重处理输出目录、覆盖原件或只改后缀。

**完成判据**　重开每个输出并抽查中文、表格与页序，汇总成功、跳过和失败。仅 DOCX 可用时说明差异。

## 操作约定

生成真正的 Word 97-2003 二进制 `.doc`，正文和识别出的表格可编辑。保留原件，不以改扩展名、整页截图或 HTML 冒充 DOC。

## 执行

1. 明确输入路径和目标文件夹。默认只处理指定文件夹直接包含的支持文件；用户要求包括子目录时才加 `--recursive`。默认输出到输入文件旁，已有同名结果自动编号。
2. 通过 `load_workspace_dependencies` 获取当前环境的 Python 路径。不要把某次会话的运行时版本或报价内容写成固定配置。
3. 使用下列入口。它复用本次同时安装的 `ocr-file-converter` 引擎，执行文字层提取、必要 OCR、DOCX 重建和本地 Word 保存：

```powershell
& '<bundled-python>' -X utf8 '<this-skill>/scripts/convert.py' '<input-file-or-folder>'
& '<bundled-python>' -X utf8 '<this-skill>/scripts/convert.py' '<input-folder>' --output-dir '<output-folder>' --recursive
```

扫描件可加 `--ocr always --language zh-Hans-CN`。指定 `--rotation 90|180|270` 处理明确横倒的图片。复杂版面流程详见配套 Skill 的 [格式说明](../ocr-file-converter/references/formats.md)。

## 本机 Word 与边界

- DOCX、DOC、RTF、ODT、HTML、TXT 等普通文档通过本地 Word COM 保存；强制关闭宏、避免更新链接，另存后重新打开核对。不能使用 Word 的原生 PDF 导入作为默认路径，它可能停在不可见对话框。
- PDF 或图片先提取/识别，再创建普通 DOCX 交给 Word；保留段落、可检测表格和图像。复杂多栏、合并单元格、印章、手写内容需要对照原件检查。
- XLSX 工作表可提取表值并重建 Word 表格，公式保留为文字；不保证原 Excel 布局。旧版 XLS、PowerPoint、ZIP、可执行文件不作为 DOC 输入。
- 此 Skill 的 `.doc` 输出需要 Microsoft Word。Word 不存在或超时，应报告失败；不能换成 RTF、DOCX 或整页图片而不说明。

## 验收

入口在目标文件夹生成唯一的 `conversion-report*.json`，报告包含源文件与输出哈希、所用后端、页数、OCR 页、输出格式、可定位预览与验证/复核状态。不得把 `needs_review` 或 `failed` 表述为全部验收通过。

对 DOC 检查 OLE 文件头、`SaveFormat=0`，并在 Word 重新打开后核对文字、表格和关键数值。打开报告所列最终 PNG 对照原稿检查，尤其是多页和表格。OCR 页数来自实际处理结果，不从“文件生成”推断识别正确。

保留原件和转换报告；只清理本次工具明确创建的临时文件。工具退出前会释放自己的 Word 实例，不结束用户已有办公程序。

## 经验复用

经验标识 `personal/file-to-doc`。满足本包前置条件后，按 `skill-learning-memory` 的项目协议核实最多五条相关经验。只读任务不写入。仅保存有证据且获授权的脱敏新结论，写后回读；存储不可用时不声称已记住。
