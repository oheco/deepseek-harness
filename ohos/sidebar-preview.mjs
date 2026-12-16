/** Check the packaged sidebar code in a separate page realm and its actual embedded Workers. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const root = createRequire(resolve('package.json'))
const preview = resolve('packages/client/ui-sidebar-documentpreview')
const require = createRequire(resolve(preview, 'package.json'))
const { JSDOM } = root('jsdom')
const ts = root('typescript')
const core = require('@fortune-sheet/core')
const { EXCEL_DEFAULTS } = await import(pathToFileURL(resolve(preview, 'src/defaults.ts')))
const geometry = createRequire(require.resolve('pdfjs-dist/package.json'))('@napi-rs/canvas/geometry.js')

function chunk(name) {
  const file = resolve(preview, `lib/client.${name}.js`)
  const source = readFileSync(file, 'utf8')
  // Extract the Worker literal from the shipped script, not a separately resolved npm entry.
  const workers = []
  function visit(node) {
    if (ts.isStringLiteralLike(node) && node.text.includes(name === 'pdf' ? 'WorkerMessageHandler' : 'globalThis.onmessage')) {
      workers.push(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest))
  assert.equal(workers.length, 1, `${name} Worker`)
  return { source, worker: workers[0] }
}

const pdf = chunk('pdf')
const excel = chunk('excel')

/** Use the same Worker port adapter as the upstream thread smoke, but load the built browser engine. */
export async function checkSidebarPdf(bytes, id) {
  const { window } = new JSDOM('', { runScripts: 'outside-only', url: 'http://127.0.0.1/', pretendToBeVisual: true })
  const thread = new Worker(pathToFileURL(resolve(preview, 'tests/pdf-worker.fixture.mjs')), {
    execArgv: [],
    workerData: { workerUrl: `data:text/javascript;base64,${Buffer.from(pdf.worker).toString('base64')}` },
  })
  const ready = once(thread, 'message', { signal: AbortSignal.timeout(15000) })
  let loading, bridge
  try {
    Object.assign(window, geometry, { ReadableStream, Response, Request, TextDecoder, TextEncoder, TransformStream, structuredClone })
    for (const map of [window.Map, window.WeakMap]) delete map.prototype.getOrInsertComputed
    window.__ModuleLoader__ = { load({ factory }) {
      const body = factory(name => name === '@deepseek-ai/dsh-client-ui-primitives/client' ? {} : require(name))
      assert.equal(typeof body.PdfBody, 'function')
    } }
    window.eval(pdf.source)
    await ready
    const listeners = new Map()
    const port = {
      postMessage(message, transfers) { thread.postMessage(message, transfers) },
      addEventListener(_type, listener) {
        const forward = data => listener({ data })
        listeners.set(listener, forward)
        thread.on('message', forward)
      },
      removeEventListener(_type, listener) {
        thread.off('message', listeners.get(listener))
        listeners.delete(listener)
      },
    }
    const { PDFWorker, getDocument } = window.pdfjsLib
    bridge = PDFWorker.create({ port })
    loading = getDocument({ data: window.Uint8Array.from(bytes), worker: bridge, useWorkerFetch: false,
      useSystemFonts: false, disableFontFace: true, stopAtErrors: true })
    const document = await loading.promise
    // This is the first method used during page rendering that needs Map.getOrInsertComputed.
    await document.getOptionalContentConfig()
    assert.ok(document.numPages > 0)
    if (id === 'pdf' || id.endsWith('x')) assert.equal(document.numPages, 2)
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n)
      const text = (await page.getTextContent()).items.map(item => item.str).join('').replaceAll(/\s/gu, '')
      if (id === 'pdf') assert.match(text, /SelectablePDFtext/u)
      if (id.endsWith('x')) assert.match(text, /中文文档/u)
      assert.ok((await page.getOperatorList()).fnArray.length > 0)
      page.cleanup()
    }
    console.log('PASS sidebar PDF', id, document.numPages, 'pages')
  } finally {
    try { await loading?.destroy() } finally {
      bridge?.destroy()
      await thread.terminate()
      window.close()
    }
  }
}

/** Test the grid coordinates too: a parsed cell may still occupy an invalid row. */
export async function checkSidebarSheet(bytes, format) {
  const thread = new Worker(`
    const { parentPort } = require('node:worker_threads');
    globalThis.self = globalThis;
    globalThis.postMessage = data => parentPort.postMessage(data);
    ${excel.worker}
    parentPort.once('message', data => globalThis.onmessage({ data }));
  `, { eval: true, execArgv: [] })
  try {
    const result = once(thread, 'message', { signal: AbortSignal.timeout(EXCEL_DEFAULTS.timeoutMs) })
    thread.postMessage({ bytes: Uint8Array.from(bytes), format, limits: EXCEL_DEFAULTS })
    const [message] = await result
    assert.ok(message.ok, message.code)
    const [sheet] = message.value.sheets
    assert.match(sheet.celldata.find(cell => cell.r === 0 && cell.c === 0).v.m, /Office preview/u)
    const ctx = core.defaultContext()
    ctx.defaultrowlen = sheet.defaultRowHeight ?? ctx.defaultrowlen
    const [bottom] = core.computeRowlenArr(ctx, sheet.row, sheet.config)
    assert.ok(Number.isFinite(bottom) && bottom > 0)
    console.log('PASS sidebar sheet', format, 'A1 bottom', bottom)
  } finally { await thread.terminate() }
}
