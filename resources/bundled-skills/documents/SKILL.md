---
name: documents
description: 在 Scodex 中生成、编辑和回读 Word 文档与 PDF，保留原文并标注资料出处。
---

# 文档处理

1. 从当前任务和已选资料提取必要事实。数字、待办和出处分别核对。用户要求引用时，写明对应文件及已核实的页码或行号。
2. 用 artifact_write 写文档。新文件使用 expected_hash 为 new。编辑已有文档时，先用 artifact_read 取得内容、结构和 SHA-256，沿用原章节并明确所改部分。外部模板采用 artifact_patch 精确替换。
3. 最后用 artifact_read 核对实际文件、原文和新增内容。交付文件路径与实际核对结果。
