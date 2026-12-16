/** Prepare a local preview alongside an existing installation without switching Node or npm. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const version = '0.3.0-rc.2-ohos.1'
const cache = join(realpathSync(process.env.XDG_CACHE_HOME), `dsh-${version}`)
const [id] = process.argv.slice(2)
assert.match(id ?? '', /^[a-z][a-z0-9-]{0,40}$/u)
const dist = join(cache, 'builds', id, 'dist')
const root = join(cache, `preview-${id}`)
const tar = createRequire(import.meta.url)(join(cache, 'builds', id, 'node/lib/node_modules/npm/node_modules/tar'))
const inputs = JSON.parse(readFileSync(join(import.meta.dirname, 'inputs.json')))
const filename = `deepseek-harness-${version}.tgz`
const archive = join(dist, filename)
const checksum = hash('sha256', readFileSync(archive))
assert.equal(readFileSync(join(dist, 'SHA256SUMS'), 'utf8'), `${checksum}  ${filename}\n`)
assert.equal(realpathSync(cache), cache)
mkdirSync(root, { mode: 0o700 })

async function extract(file, target) {
  mkdirSync(target, { mode: 0o700, recursive: true })
  assert.ok(realpathSync(target) === target && target.startsWith(`${root}/`))
  const files = []
  await tar.extract({ file, cwd: target, strip: 1, strict: true, preserveOwner: false,
    filter(path, entry) {
      if (entry.type === 'File') files.push([path.split('/').slice(1).join('/'), entry.size])
      return true
    },
  })
  assert.ok(files.length > 0)
  for (const [path, size] of files) assert.equal(statSync(join(target, path)).size, size, path)
  console.log('Verified', files.length, 'files in', target)
}

const cli = join(root, 'cli')
await extract(archive, cli)
const manifest = JSON.parse(readFileSync(join(cli, 'package.json')))
assert.equal(manifest.name, '@deepseek-ai/dsh')
assert.equal(manifest.version, version)
for (const [file, row] of Object.entries(inputs)) {
  const node = file === 'node-v24.24.0-ohos.1-arm64.tar.gz'
  if (!node && !row.package) continue
  const source = join(cache, 'downloads', file)
  assert.equal(hash('sha256', readFileSync(source)), row.sha256, file)
  const target = node ? join(root, 'node') : join(cli, 'node_modules', row.package)
  await extract(source, target)
  if (!node) {
    const installed = JSON.parse(readFileSync(join(target, 'package.json')))
    assert.equal(installed.name, row.package)
    assert.equal(installed.version, row.version)
    if (!row.transitive) assert.equal(manifest.dependencies[row.package], row.version)
  }
}
const entry = join(root, 'dsh')
copyFileSync(join(import.meta.dirname, 'trial.zsh'), entry)
chmodSync(entry, 0o755)
assert.equal(execFileSync(entry, ['--version'], { encoding: 'utf8' }).trim(), '0.3.0-rc.2')
console.log(`Trial ${checksum}: ${entry}`)
console.log('Run the trial from a trusted directory. It listens only on loopback by default.')
