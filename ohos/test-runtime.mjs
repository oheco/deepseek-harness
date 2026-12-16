/** Probe native dependencies from the installed packages that actually load them. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'

const root = realpathSync(resolve(process.argv[2]))
const modules = join(root, 'runtime/node_modules')
const consumer = pkg => {
  const file = join(modules, '@deepseek-ai', pkg, 'package.json')
  assert.equal(JSON.parse(readFileSync(file)).name, `@deepseek-ai/${pkg}`)
  return createRequire(file)
}
assert.equal(`${process.platform}-${process.arch}`, 'openharmony-arm64')
const metadata = JSON.parse(readFileSync(join(root, 'build.json')))
assert.equal(metadata.version, '0.3.0-rc.2-ohos.1')
assert.equal(Object.keys(metadata.addons).length, 2)
for (const [file, digest] of Object.entries(metadata.addons)) {
  assert.equal(hash('sha256', readFileSync(join(modules, file))), digest)
}
const tmp = realpathSync(process.env.TMPDIR)
const cwd = mkdtempSync(join(tmp, 'dsh runtime-'))
try {
  const builtin = consumer('dsh-app-boot')('node-addon-require-builtin')
  assert.equal(builtin.getBindingInfo().bindingSource, 'local-build')
  assert.equal(typeof builtin.requireBuiltin('internal/bootstrap/realm').internalBinding, 'function')
  for (const id of ['internal/modules/esm/loader', 'internal/modules/cjs/loader', 'internal/modules/helpers',
    'internal/modules/esm/utils', 'internal/modules/esm/resolve', 'internal/modules/package_json_reader',
    'internal/modules/esm/module_map']) assert.equal(builtin.requireBuiltin(id), builtin.requireBuiltin(id))
  const { tryLockExclusive, renameNoReplace } = consumer('dsh-fs-local')('@deepseek-ai/node-addon-system/flock')
  const source = join(cwd, 'source.txt')
  const target = join(cwd, 'target.txt')
  writeFileSync(source, 'one complete file\n')
  const first = openSync(source, 'r')
  const second = openSync(source, 'r')
  try {
    await tryLockExclusive(first)
    await assert.rejects(tryLockExclusive(second), { code: 'EAGAIN' })
  } finally { closeSync(first); closeSync(second) }
  await renameNoReplace(source, target)
  writeFileSync(source, 'second')
  await assert.rejects(renameNoReplace(source, target), { code: 'EEXIST' })
  assert.equal(readFileSync(target, 'utf8'), 'one complete file\n')
  const { rgPath } = consumer('dsh-util-ripgrep')('@vscode/ripgrep')
  assert.equal(execFileSync(rgPath, ['-l', 'complete', '.'], { cwd, encoding: 'utf8' }).trim(), './target.txt')
  const sharp = consumer('dsh-attachment-local')('sharp')
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#126ac5' } }).resize(32).png().toBuffer()
  const image = await sharp(png).metadata()
  assert.deepEqual([image.format, image.width, image.height], ['png', 32, 24])
  const fromProcess = consumer('dsh-subprocess-local')
  assert.equal(fromProcess('koffi').load(null).func('int getpid(void)')(), process.pid)
  const terminal = fromProcess('node-pty').spawn('/usr/bin/zsh', ['-f', '-c', 'print -r dsh-pty; exit 23'], {
    cwd, env: { HOME: cwd, PATH: '/usr/bin:/bin' }, cols: 80, rows: 24,
  })
  let text = ''
  const reader = terminal.onData(chunk => { text += chunk })
  const exit = Promise.withResolvers()
  const listener = terminal.onExit(exit.resolve)
  const timer = setTimeout(() => { terminal.kill('SIGKILL'); exit.reject(new Error('PTY timed out')) }, 20_000)
  try {
    assert.equal((await exit.promise).exitCode, 23)
    assert.match(text, /dsh-pty/u)
  } finally { clearTimeout(timer); listener.dispose(); reader.dispose() }
  console.log('PASS signed modules, builtin loader, lock, exclusive publish, search, PNG resize, FFI and PTY')

  const kit = await import(consumer('dsh-office-kit').resolve('@deepseek-ai/libreoffice-kit'))
  const runtime = await kit.discoverRuntime()
  assert.equal(runtime.backend, 'wasm')
  assert.equal(runtime.nativePreview, false)
  const converter = await kit.createConverter({ fontDirectories: ['/system/fonts'], timeoutMs: 120_000 })
  try {
    for (const format of ['docx', 'pptx', 'xlsx']) {
      const inputPath = resolve(import.meta.dirname, `../scripts/fixtures/office-render/color-blocks.${format}`)
      const outputPath = join(cwd, `${format}.pdf`)
      const result = await converter.render({ inputPath, outputPath })
      assert.equal(result.backend, 'wasm')
      assert.ok(result.pageCount > 0)
      assert.equal(readFileSync(outputPath).subarray(0, 5).toString(), '%PDF-')
      console.log('PASS', format, 'to PDF:', result.pageCount, 'pages, missing fonts:', result.missingFonts)
    }
  } finally { await converter.dispose() }
  const pnpmVersion = execFileSync(process.execPath, [join(root, 'pnpm/bin/pnpm.mjs'), '--version'], { cwd, encoding: 'utf8' })
  assert.equal(pnpmVersion.trim(), '11.28.5')
  console.log('PASS bundled pnpm')
} finally {
  assert.ok(realpathSync(cwd) === cwd && dirname(cwd) === tmp && basename(cwd).startsWith('dsh runtime-'))
  rmSync(cwd, { recursive: true })
}
