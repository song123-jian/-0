---
name: ocr-file-converter
description: "对扫描件、图片或混合 PDF 逐页 OCR，导出可编辑 Word、Excel、文本或可搜索 PDF，核对关键字段。"
---

# 扫描件识别与转换

先抽查文字层和页面方向，给每页选择直接提取、图像识别或混合模式。核实目标是可编辑内容还是可搜索页面。

## 关键判断

按页记录原页码和目标位置。对票据金额、日期、编号、跨页表头及置信度低的文字回看原图。

**完成判据**　核对页数、文字可搜索性、表格对齐和实际格式。无法确认的字段保留复核标记，识别失败不输出伪造文本。

## 操作约定

使用文字层优先、逐页 OCR 兜底的本地流程。Windows 内置 OCR 在本机可用；也支持已安装的 Tesseract。默认不上传文件、不安装云端服务，原文件保留。

## 选择输入与目标

查看 [支持格式与验证边界](references/formats.md)，只读取本次输入和目标相关部分。用户未指定目标且任务沿用转 Word 的上下文时用 `doc`；否则按需求选择目标，不把所有文件强制转换为同一种不适用格式。

用 `load_workspace_dependencies` 返回的 Python 执行：

```powershell
& '<bundled-python>' -X utf8 '<this-skill>/scripts/convert.py' '<input-file-or-folder>' --format doc
& '<bundled-python>' -X utf8 '<this-skill>/scripts/convert.py' '<scan.pdf>' --format docx --ocr always --language zh-Hans-CN
& '<bundled-python>' -X utf8 '<this-skill>/scripts/convert.py' '<input-folder>' --format xlsx --output-dir '<output-folder>'
& '<bundled-python>' -X utf8 '<this-skill>/scripts/convert.py' '<scan.pdf>' --format searchable-pdf
```

可用参数：`--ocr auto|always|never`、`--engine auto|windows|tesseract`、`--language`、`--rotation 0|90|180|270`、`--recursive`、`--timeout`。默认 OCR=`auto`，引擎=`auto`，超时=120秒每页或每次 Office 调用。Windows OCR 使用已安装的语言包；识别引擎缺失时报告所需条件，不假装识别成功。

## 识别与重建

- 对每一页分别判断是否存在可用文字层；扫描页按约 300 DPI 渲染，必要时缩放、旋转、纠正 EXIF 方向并使用本地 OCR。
- 数字 PDF 使用检测到的表格边界和单元格；扫描表格只做几何列推断，不能等同经过复核的表格。原图保留在证据目录用于核对，不在生成内容中写入实施说明。
- DOCX 正文和表格可编辑。DOC 由配套 `file-to-doc/scripts/office.ps1` 调用 Word 保存，再重新打开验证；若配套 Skill 或 Word 缺失，只标记该目标失败。
- XLSX/CSV 仅提取可检测表格。没有可靠表格时不编造表格数据，扫描几何表格记录为待复核。数值保留源字符串，避免静默修改前导零、型号、单价、日期。
- 可搜索 PDF 保留原始页面并添加 OCR 文本层，不擅自改画面或页数。图片输入先转换为页面。原 PDF 中已有签名时，任何生成的新文件均不能宣称保留签名有效性。

## 结果门禁

每批生成唯一 JSON 报告及 `.conversion-evidence/<run-id>`。报告区分：`passed` 为文字/格式回读等确定性检查通过；`needs_review` 为 OCR 或版面还需要核对；`failed` 为转换/回读失败。报告也单独标记 OCR 内容和可视版面审核状态。

OCR 引擎不提供置信度时写 `null`，不要制造百分比。命令退出 0 表示任务执行和输出回读成功，不能证明 OCR 全文正确或版面审核已完成。打印出来的页图、可编辑内容和搜索文本必须对照原件确认；重点核对金额、数量、税率、型号、日期、单位、勾选与签章。

交付前读取报告和最终输出、检查所需页面 PNG；修正有证据的问题后只复验受影响内容。若采用整页图保真，它是图像文档，必须明确说明，不能称为可编辑转换。手写、复杂多栏、跨页合并表格等未覆盖部分应明确列出。

## 经验复用

经验标识 `personal/ocr-file-converter`。满足本包前置条件后，按 `skill-learning-memory` 的项目协议核实最多五条相关经验。只读任务不写入。仅保存有证据且获授权的脱敏新结论，写后回读；存储不可用时不声称已记住。
