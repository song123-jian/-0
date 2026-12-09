const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { Document, Header, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun } = require('docx');
const PptxGenJS = require('pptxgenjs');

const prompt = '请在这两个办公模板原位精确替换指定文案，保留图片、表格、图表和原版式。';
const oldText = '季度初稿';
const newText = '季度定稿';
const templates = [
  { name: '经营模板.docx', part: 'word/document.xml' },
  { name: '演示模板.pptx', part: 'ppt/slides/slide1.xml' },
];
const plan = templates.flatMap(({ name }) => [
  ['artifact_read', { path: name }],
  ['artifact_patch', { path: name, replacements: [{ old_text: oldText, new_text: newText, expected_count: 1 }] }],
  ['artifact_read', { path: name }],
]);

async function seed(project, output, png) {
  const word = new Document({
    sections: [{
      headers: { default: new Header({ children: [new Paragraph('保留页眉')] }) },
      children: [
        new Paragraph({ children: [new TextRun({ text: '季度', bold: true }), new TextRun({ text: '初稿', color: '35627A' })] }),
        new Paragraph({ children: [new ImageRun({ type: 'png', data: png, transformation: { width: 80, height: 50 } })] }),
        new Table({ rows: [new TableRow({ children: [
          new TableCell({ children: [new Paragraph('保留表格')] }),
          new TableCell({ children: [new Paragraph('7')] }),
        ] })] }),
        new Paragraph({ text: '保留第二页', pageBreakBefore: true }),
      ],
    }],
  });
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  const slide = pptx.addSlide();
  slide.addText([
    { text: '季度', options: { bold: true, color: '182438' } },
    { text: '初稿', options: { bold: false, color: '35627A' } },
  ], { x: 0.8, y: 0.45, w: 4, h: 0.5, fontSize: 22 });
  slide.addImage({ data: 'image/png;base64,' + png.toString('base64'), x: 0.8, y: 1.6, w: 1.6, h: 1 });
  slide.addChart(pptx.ChartType.bar, [{ name: '保留数据', labels: ['甲', '乙'], values: [2, 5] }], {
    x: 3.0, y: 1.4, w: 7, h: 4, showLegend: false,
  });
  pptx.addSlide().addText('保留第二页', { x: 0.8, y: 0.45, w: 4, h: 0.5, fontSize: 22 });

  const inputs = [await Packer.toBuffer(word), await pptx.write({ outputType: 'nodebuffer' })];
  for (const [index, { name }] of templates.entries()) {
    await fs.writeFile(path.join(project, name), inputs[index], { flag: 'wx' });
    await fs.writeFile(path.join(output, 'before-' + name), inputs[index], { flag: 'wx' });
  }
}

async function describeParts(bytes) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const result = {};
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir) result[name] = createHash('sha256').update(await entry.async('nodebuffer')).digest('hex');
  }
  return result;
}

async function verify(project, output, template) {
  const before = await fs.readFile(path.join(output, 'before-' + template.name));
  const after = await fs.readFile(path.join(project, template.name));
  const beforeParts = await describeParts(before);
  const afterParts = await describeParts(after);
  const partNames = Object.keys(beforeParts).sort();
  assert.deepEqual(Object.keys(afterParts).sort(), partNames);
  const changed = partNames.filter(part => beforeParts[part] !== afterParts[part]);
  assert.deepEqual(changed, [template.part]);
  const required = template.name.endsWith('.docx')
    ? [/^word\/media\//, /^word\/header\d+\.xml$/, /^word\/styles\.xml$/]
    : [/^ppt\/media\//, /^ppt\/charts\/chart\d+\.xml$/, /^ppt\/embeddings\//, /^ppt\/slides\/slide2\.xml$/];
  for (const pattern of required) assert.ok(partNames.some(part => pattern.test(part)), String(pattern));

  await fs.writeFile(path.join(output, 'after-' + template.name), after, { flag: 'wx' });
  return {
    file: template.name,
    changedParts: changed,
    unchangedParts: partNames.length - changed.length,
    beforeSha256: createHash('sha256').update(before).digest('hex'),
    afterSha256: createHash('sha256').update(after).digest('hex'),
  };
}

module.exports = { prompt, oldText, newText, templates, plan, seed, verify };
