/** Checks shared by the independent Web runtime and the companion DevEco project. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('the real session export is an HTTP anchor download after HEAD validation', () => {
  const controller = source('../packages/session-query/session-log-export/src/client/controller.ts')
  assert.match(controller, /method: 'HEAD'/u)
  assert.match(controller, /anchor\.href = url/u)
  assert.match(controller, /anchor\.download = filename/u)
  assert.match(controller, /this\.save\(route, sessionLogZipFilename\(sessionId\)\)/u)
})

test('App and Web agree on file handoffs and leave file menus to the Web page', () => {
  const web = source('../packages/client/ui-open-in-app/src/client/local-files.ts')
  const app = source('app/entry/src/main/ets/launcher/WebFileBridge.ets')
  for (const key of ['ohecoDshFilesV1', 'oheco-dsh-files-ready']) {
    assert.ok(web.includes(`'${key}'`) && app.includes(`'${key}'`))
  }
  const page = source('app/entry/src/main/ets/pages/Index.ets')
  assert.doesNotMatch(page, /CONTEXT_CAPTURE_SCRIPT|getLinkUrl|contextTarget|pasteboard/u)
  assert.match(page, /onContextMenuShow\(.*offerSelection/u)
  assert.match(page, /result\.copy\(\)/u)
})

test('the App documents process tokens, not the removed fixed-token CLI option', () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const instructions = source(`app/${name}`)
    assert.doesNotMatch(instructions, /--token\b/u)
    assert.match(instructions, /\?token=/u)
  }
})
