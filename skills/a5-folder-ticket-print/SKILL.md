---
name: a5-folder-ticket-print
description: "在 Windows 上预检或批量打印指定目录的 A5 PDF 票据。排除 ZIP，按铁路电子票和普通票据核算份数，明确要求打印时才提交并核对队列。"
---

# A5 票据批量打印

先识别目标目录、打印机、票种和份数。保留同名文件的独立路径，排除 ZIP，不自动解压。

## 关键判断

先看预览清单，铁路电子票两份、普通 PDF 一份，除非用户另有明确要求。核实横竖向、纸型和可打印范围。

**完成判据**　分别记录计划份数、提交数、队列观测和实物确认。未明确要求实际打印时只生成清单，队列已空不自动重打。

## 操作约定

Use this skill for the established Windows folder-printing workflow. It is specific to A5 local printing and does not apply to ordinary PDF editing or print-layout design.

## Defaults

- Include PDF files only; report and exclude ZIP archives without extracting them.
- Use Canon Generic Plus PCL6 unless the user names another installed printer.
- Print railway electronic tickets twice and other PDFs once.
- Treat duplicate files as separate print inputs unless the user explicitly requests deduplication.
- Render at 600 DPI for execution.
- Use A5, simplex, automatic portrait or landscape orientation, proportional fit to the printable area, and horizontal and vertical centering.
- Never open WPS or use a shell print verb that launches a document application.

## Authorization boundary

Analysis is read-only. Run the helper without --execute first.

Only add --execute after the user explicitly asks to print the resolved folder. Printing a sample is still an external action and requires an explicit request such as “打印一张我看下”.

Do not retry a submitted job merely because it quickly leaves the queue or a receipt is unavailable. Report submitted jobs, jobs observed in the queue, current queue state, and whether physical output was independently verified.

## Workflow

1. Resolve the exact folder and printer. Read current printer status and queue count.
2. Run a dry preflight:

       python scripts/batch_print_a5.py "C:\path\to\folder" --printer "Canon Generic Plus PCL6"

3. Review the manifest:
   - PDF and excluded ZIP counts;
   - railway-ticket classification and reason;
   - page and expected-job counts;
   - duplicate SHA-256 groups;
   - blank-page or extraction warnings.
4. If the user requests a layout sample, print exactly one page:

       python scripts/batch_print_a5.py "C:\path\to\folder" --printer "Canon Generic Plus PCL6" --execute --sample-first-rail

5. For the authorized full batch:

       python scripts/batch_print_a5.py "C:\path\to\folder" --printer "Canon Generic Plus PCL6" --execute

6. Read the returned JSON and verify counts, layout metrics, queue observations, printer status, and cleanup state. Do not infer physical paper output solely from API completion.

## Layout invariant

Some Canon drivers report portrait printable dimensions even when Landscape is true. If a landscape page receives a printable area whose height is greater than its width, swap X and Y and swap width and height before fitting:

- raw driver area example: 544 by 787;
- corrected landscape area: 787 by 544;
- scale with the minimum of area width divided by image width and area height divided by image height;
- center within the corrected area;
- preserve aspect ratio, with no stretching or cropping.

This correction is mandatory. The uncorrected calculation produces a small ticket with excessive whitespace.

## Helper

Use scripts/batch_print_a5.py. It uses pypdf, pypdfium2, Pillow, Windows PowerShell System.Drawing.Printing, and native queue queries. Prefer the bundled workspace Python runtime when the system Python lacks these packages.

## 经验复用

经验标识 `personal/a5-folder-ticket-print`。满足本包前置条件后，按 `skill-learning-memory` 的项目协议核实最多五条相关经验。只读任务不写入。仅保存有证据且获授权的脱敏新结论，写后回读；存储不可用时不声称已记住。
