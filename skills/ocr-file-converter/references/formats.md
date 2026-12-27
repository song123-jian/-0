# 格式与复核边界

| 输入 | 支持输出 | 路径与边界 |
| --- | --- | --- |
| 文字 PDF | DOC、DOCX、TXT、MD、XLSX、CSV、searchable-pdf | 原文字层提取；检测表格。DOC/DOCX 尽量保留结构，不保证像素级复刻。 |
| 扫描 PDF、混合 PDF | 同上 | 逐页 OCR；扫描表格为几何推断，需要复核。 |
| PNG、JPG/JPEG、TIFF/TIF、BMP、WEBP | 同上 | 支持多帧 TIFF，保留页面顺序；手写、印章内弯曲文字不保证准确。 |
| DOC、DOCX、RTF、ODT、HTML/HTM、TXT | DOC、DOCX、PDF | 本机 Microsoft Word 转换，禁用宏，不通过原生 PDF 导入。 |
| TXT、MD、CSV、TSV | TXT、MD、DOCX、DOC | UTF-8 解码优先；非 UTF-8 只有显式 `--text-encoding` 才使用，不猜编码。CSV/TSV 转 Word 使用原字段表格。 |
| CSV、TSV | XLSX、CSV | 使用标准 CSV 解析器；字段保留字符串，不执行公式。 |
| XLSX | CSV、TXT、MD、DOCX、DOC | 默认读取有内容的工作表并保留表值，CSV 合并表时插入来源标题；不以 OCR 代替公式和原生数据。DOCX 使用工作表表格，不是原 Excel 布局。 |

普通 `pdf` 输出只适用于 Word 输入；PDF/图像的搜索文字层目标使用 `searchable-pdf`。不支持 ZIP、音视频、CAD、可执行文件、PPT/PPTX 或任意格式无损互转。必要时另选对应原生工具，不扩大此脚本的支持声明。

## 阅读顺序和表格

PDF 读取顺序由坐标推断，复杂多栏需检查。数字表格来自 PDF 实际线框；OCR 表格由至少连续三行的对齐列推断，无法判断合并单元格和真实语义。没有表格证据时 XLSX/CSV 目标失败，而不是输出空表并标记通过。

DOCX 重建保留数字 PDF 可提取的独立图像，但浮动签章、页眉页脚以及某些图形可能改变位置。扫描件的整页原图保留在证据目录，OCR 转 Word 不会自动复刻标志或印章；需要保留这些区域时，依据原图定向裁切和补入，并核对位置。最终应打开报告的渲染 PNG，对照原稿检查，不只看文件存在。若需要严格原样输出，先明确保真优先还是可编辑优先。

此环境的 DOC 和 DOCX 输出均调用本机 Microsoft Word 和配套 helper 完成保存及渲染验证；TXT、MD、XLSX、CSV、可搜索 PDF 不需要 Word。未安装 Word 时不能把待渲染的 DOCX 称为已经通过 Word 验收。

## 关键参数

- `--output-dir`：不指定时单文件在原目录输出，文件夹在其自身目录输出。目录批处理不会包含本轮刚生成的文件。
- 同名结果和报告通过独占创建自动编号，并发任务不覆盖已有文件；转换和回读先在本批证据目录完成，失败的中间输出留在证据目录。
- `--recursive`：仅用户要求子目录时使用；递归输出保持子目录结构，排除证据和默认缓存目录。
- `--ocr never`：没有文字层的页失败；`--ocr always`：所有视觉页 OCR，原文字层不作为识别内容。
- `--engine auto`：Windows 优先内置 OCR；失败不以空结果冒充成功。非 Windows 使用已安装 Tesseract。
- `--language`：Windows 例 `zh-Hans-CN`；Tesseract 例 `chi_sim+eng`。本机实际可用语言以引擎查询为准。
- `--rotation`：在页渲染和 OCR 前旋转，输出坐标与旋转后的页面一致。
- `--timeout`：每次外部调用的最大秒数。Office 超时只终止脚本记录的本次专属 Word PID，不终止所有 WINWORD 或 WPS。
- `--text-encoding`：默认 `utf-8-sig`，输出文本始终 UTF-8 无 BOM。

## 可搜索 PDF

OCR 文本层必须包含可复制的 Unicode 文本与对应位置，不能只添加 `/NeedAppearances` 或隐藏无坐标大段文字。回读确认输出页数、搜索文本和非空内容；仍需核对 OCR 错字。原数字 PDF 若无需 OCR，可复制为新结果保留现有文字层。旋转或修改有签名的 PDF 会产生新版本，不代表签名有效。

PDF OCR 以实际可见裁切区为坐标基准，隐藏文字层按页面旋转映射回 PDF 坐标。保留原页内容和旋转属性，避免为添加文字层重写原稿画面。
