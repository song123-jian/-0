---
name: document-conversion-audit
description: "对照 PDF 或图片原件验收已有 DOC/DOCX 转换结果，定位内容、表格和关键字段差异并保存页图证据。不负责执行转换或自动修改原件。"
---

# 文档转换结果验收

用于“检查这些 Word 和原 PDF 有没有漏内容、错金额或表格错位”，包括其他工具生成的结果。不把普通文件转换请求引到此 Skill；转换分别使用现有 file-to-doc 或 ocr-file-converter。

## 输入与执行

取得原件与对应的已有 Word 文件。首版只支持 PDF/PNG/JPEG/TIFF/BMP/WEBP 原件和真实 DOC/DOCX 结果；不猜测同名文件的对应关系。多对文件使用明确清单，清单相对路径以清单所在目录为基准。

通过 load_workspace_dependencies 获取 Python，使用本 Skill 的 scripts/audit.py：

```powershell
& '<bundled-python>' -X utf8 '<this-skill>/scripts/audit.py' '<original.pdf>' '<converted.docx>' --output-dir '<reports-folder>'
& '<bundled-python>' -X utf8 '<this-skill>/scripts/audit.py' --pairs '<pairs.json>' --output-dir '<reports-folder>'
```

清单结构：

```json
{"pairs": [{"source": "original.pdf", "converted": "converted.docx"}]}
```

工具依赖同级 ocr-file-converter 的提取/OCR 函数和 file-to-doc 的本地 Word helper。缺少配套文件、Word、OCR 引擎或语言包时明确失败；不自动安装或上传。Word 只读打开已有文件并在独立证据目录导出检查用 PDF，不生成替代的交付 Word，也不关闭用户的办公进程。

## 检查与判断

1. 确认配对、目标真实格式及原件/结果哈希，生成独占运行目录。比较整篇可见文字，保留标点、大小写和前导零，仅忽略排版空白与 Word 单元格控制符。
2. 查看内容差异、数字/日期/型号字符串及检测到的表格单元格差异。Word 重排分页不直接判漏页；按内容匹配块给出原页到结果页的映射。
3. 阅读 audit-report.json 和 audit-report.md，打开问题所指原页、结果页及局部图。差异是提取结果的差异，不自动证明原图事实被改错。页眉页脚、域、分栏和跨页/合并表格尤其需核实。
4. 对 OCR 页逐项回看关键字段原图。即便再次 OCR 完全一致也不算独立正确性证据；没有引擎置信度时保留 null，不制造准确率。无法读清的内容留作复核，不猜改金额、日期或编号。
5. 分别汇报确定性检查、观察到的差异、OCR 不确定项及实际可视复核范围。扫描表格只是几何候选；图片、签章、字体和位置不能靠文字相等判定保真。

## 状态与边界

- automated_status=passed 仅表示所列自动比较未发现差异，不表示全文正确。
- status=differences_found 表示非 OCR 提取结果存在差异；needs_review 表示仍需 OCR/可视或结构复核；failed 表示技术检查失败。工具不会自行颁发最终视觉验收通过。
- 退出码：0=检查已完成但仍可能待复核，1=发现非 OCR 差异，2=技术失败。不能只凭退出码或文件存在交付。
- 报告始终保留 visual_review=pending；完成实际看图后，在交付说明中写明已核对的页码、字段和结论，不把未看的页面称为已通过。
- 每次运行保留输入与依赖哈希、Word 检查记录和页图；输入发生变化时该次验收失败。只清理本任务确认不再需要的临时文件，不能清理原件和证据。

参数、报告解释、格式限制与定向复验方法见 [复核指南](references/review-guide.md)。
