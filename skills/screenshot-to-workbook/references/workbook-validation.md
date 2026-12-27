# 工作簿验证

本文件用于写入后的结构、目标软件和视觉验收。静态库能够证明 OOXML 和数据结构，但不能替代 Microsoft Excel 的实际打开和版式检查。

## 验证层次

| 层次 | 检查对象 | 关键证据 |
| --- | --- | --- |
| 文件 | 原件与成品 | 路径、大小、SHA256、原件哈希未变 |
| 容器 | XLSX ZIP | `testzip()` 无损坏成员，必要 OOXML 部件存在 |
| 结构 | 工作表与表格 | 表头、行列数、表格范围、冻结窗格、打印区域、命名区域 |
| 数据 | 业务记录 | 重复行、空值、公式、文本格式、唯一键回填和修正规则统计 |
| 兼容 | 目标 Excel | 原生只读打开成功，无修复提示、登录页或保护异常 |
| 视觉 | PDF/图片 | 首尾页、长文本页、重复表头、字体、截断、重叠、分页和页脚 |

## Excel 表格兼容要点

- 同一 Excel 表格内的列名必须唯一。
- Excel 表格已经包含筛选时，不要给重叠区域另设工作表级 `auto_filter`。
- 电话、编号和前导零字段使用文本格式。
- 表格范围必须覆盖完整表头和数据，不应包含无关空白尾行。
- 表格名在工作簿内必须唯一，并符合 Excel 名称限制。
- 条件格式公式应以应用区域左上角为相对基准。
- 长名称优先对必要单元格使用缩小字体、换行或调整列宽，不要缩小整张表。

## `validate_workbook.py`

基础调用：

```powershell
python scripts/validate_workbook.py "D:\data\output.xlsx"
```

严格模式示例：

```powershell
python scripts/validate_workbook.py "D:\data\output.xlsx" --fail-on-duplicates --forbid-formulas --forbid-external-links --json-out "D:\data\validation.json"
```

脚本会把损坏容器、重复表头、重复表格名和表格/工作表筛选重叠判为错误；重复数据、公式和外链是否阻断由参数决定。

## `render_workbook_check.ps1`

保留渲染产物供视觉检查：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/render_workbook_check.ps1 -WorkbookPath "D:\data\output.xlsx" -OutputDirectory "D:\data\render-check"
```

不提供输出目录时，脚本在临时目录完成 Excel 打开、PDF 导出和可用时的首尾页渲染，输出 JSON 摘要后自动清理临时产物。指定输出目录时保留 PDF 和 PNG。

## 视觉检查清单

- 中文字体是否正常，是否出现方框、乱码或字体回退导致的错位。
- 表头是否重复打印，筛选按钮是否存在且不遮挡文字。
- 长客户名称、供应商名称、电话和编号是否完整可见。
- 行高、列宽、换行和缩小字体是否只影响必要单元格。
- 首尾页是否存在大面积空白、孤立表头、分页断裂或内容跨页截断。
- 页眉页脚、页码和打印方向是否符合交付要求。

结论只覆盖实际检查的工作表、页码、数据和目标软件版本。没有实际打开或渲染证据时，明确写“尚未完成验证”。
