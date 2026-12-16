/** Use the upstream multilingual fixtures and the exact libraries selected by the workspace lock. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkSidebarPdf, checkSidebarSheet } from './sidebar-preview.mjs'

const source = process.cwd()
const from = directory => createRequire(join(source, directory, 'package.json'))
const preview = 'packages/client/ui-sidebar-documentpreview'
const { realOfficeBytes } = await import(pathToFileURL(resolve(source, 'apps/web/tests/office-fixture.ts')))
const { pdfFixture } = await import(pathToFileURL(resolve(source, preview, 'tests/pdf-fixture.ts')))
const kit = await import(pathToFileURL(from('packages/document/office-kit').resolve('@deepseek-ai/libreoffice-kit')))
const sharp = from('packages/attachment/attachment-local')('sharp')
const excel = from(preview)('exceljs')
const api = from(preview).resolve('pdfjs-dist/legacy/build/pdf.mjs')
// Node supplies neither DOMMatrix nor a native Canvas on HarmonyOS. Use the existing geometry
// implementation for text extraction; the independent PDFium raster checks below exercise pixels.
Object.assign(globalThis, createRequire(api)('@napi-rs/canvas/geometry.js'))
const pdfjs = await import(pathToFileURL(api))
const tmp = await realpath(process.env.TMPDIR)
const cwd = await mkdtemp(join(tmp, 'dsh-documents-'))

async function checkText(file, expectedPages) {
  const task = pdfjs.getDocument({ data: Uint8Array.from(await readFile(file)), isEvalSupported: false, useSystemFonts: false })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, expectedPages)
    const page = await pdf.getPage(1)
    const content = await page.getTextContent()
    assert.match(content.items.map(item => item.str).join('').replaceAll(/\s/gu, ''), /中文文档/u)
  } finally { await task.destroy() }
}

async function inspectImages(converter, inputPath, id) {
  const result = await converter.renderImages({ inputPath, outputDir: join(cwd, `images-${id}`), dpi: 96, maxPages: 8 })
  assert.equal(result.backend, 'wasm')
  assert.equal(result.rasterEngine, inputPath.endsWith('.pdf') ? 'pdfium' : 'libreoffice')
  assert.ok(result.images.length > 0)
  if (id === 'pdf') assert.equal(result.images.length, 2)
  for (const [index, image] of result.images.entries()) {
    const { data, info } = await sharp(image.path).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    assert.equal(info.channels, 3)
    assert.ok(data.some(value => value < 180), 'blank page')
    if (id !== 'pdf') continue
    const center = 3 * (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2))
    const redMinusBlue = data[center] - data[center + 2]
    assert.ok(index === 0 ? redMinusBlue > 150 : redMinusBlue < -150, 'unexpected page color')
  }
  console.log('PASS', id, result.rasterEngine, result.images.length, 'images')
}

try {
  const converter = await kit.createConverter({ fontDirectories: ['/system/fonts'], timeoutMs: 120_000 })
  try {
    for (const ext of ['docx', 'pptx', 'xlsx', 'pdf', 'doc', 'ppt', 'xls']) {
      const inputPath = join(cwd, `中文样例.${ext}`)
      const bytes = ext === 'pdf' ? pdfFixture() : realOfficeBytes(ext)
      await writeFile(inputPath, bytes)
      if (ext === 'pdf') await checkSidebarPdf(bytes, ext)
      if (ext === 'xls' || ext === 'xlsx') await checkSidebarSheet(bytes, ext)
      if (ext === 'xlsx') {
        const workbook = new excel.Workbook()
        await workbook.xlsx.readFile(inputPath)
        assert.equal(workbook.getWorksheet(1).getCell('A1').text, 'Office preview 中文文档')
      }
      if (ext !== 'pdf') {
        const outputPath = join(cwd, `${ext}.pdf`)
        const result = await converter.render({ inputPath, outputPath })
        assert.equal(result.backend, 'wasm')
        assert.ok(result.pageCount > 0)
        if (ext.endsWith('x')) await checkText(outputPath, ext === 'xlsx' ? 1 : 2)
        if (ext !== 'xls' && ext !== 'xlsx') await checkSidebarPdf(await readFile(outputPath), ext)
        console.log('PASS PDF export', ext, result.pageCount, result.missingFonts)
        if (ext === 'docx') await inspectImages(converter, outputPath, 'export')
      }
      await inspectImages(converter, inputPath, ext)
    }
  } finally { await converter.dispose() }
} finally {
  assert.ok(dirname(cwd) === tmp && basename(cwd).startsWith('dsh-documents-') && await realpath(cwd) === cwd)
  await rm(cwd, { recursive: true })
}
