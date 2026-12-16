/** Prepare and build a committed DSH source tree on HarmonyOS PC. Only fetch uses the network. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  chmodSync, constants, copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

const root = dirname(import.meta.dirname)
const [action, name, ...args] = process.argv.slice(2)
const upstream = '0.3.0-rc.2'
const revision = `${upstream}-ohos.1`
const inputs = JSON.parse(readFileSync(join(import.meta.dirname, 'inputs.json')))
const cache = join(realpathSync(process.env.XDG_CACHE_HOME), `dsh-${revision}`)
const temp = realpathSync(process.env.TMPDIR)
const downloads = join(cache, 'downloads')
assert.match(name ?? '', /^[a-z][a-z0-9-]{0,40}$/, 'expected a build id, e.g. release-1')
assert.ok(['fetch', 'prepare', 'build', 'check', 'deploy', 'run'].includes(action), 'unknown build step')
assert.ok(action === 'run' || args.length === 0, 'unexpected arguments')
const build = join(cache, 'builds', name)
const src = join(build, 'src')
const node = join(build, 'node')
const pnpm = join(build, 'pnpm')
const store = join(cache, 'pnpm-store')
const home = join(build, 'home')
const online = action === 'fetch'
const proxy = 'http://127.0.0.1:10808'
const env = {
  HOME: home, TMPDIR: temp, XDG_CACHE_HOME: join(cache, 'pnpm-cache'),
  PATH: `${node}/bin:${build}/bin:${process.env.PATH}:/bin`, PNPM_HOME: join(build, 'bin'),
  pnpm_config_store_dir: store, pnpm_config_package_import_method: 'copy',
  COREPACK_ENABLE_NETWORK: '0', CI: '1', DSH_TELEMETRY_DISABLED: '1',
  ...online ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, pnpm_config_https_proxy: proxy }
    : { pnpm_config_offline: 'true', npm_config_offline: 'true' },
}

function run(command, argv, cwd = src) {
  execFileSync(command, argv, { cwd, env, stdio: 'inherit' })
}

function directory(path) {
  mkdirSync(path, { mode: 0o700, recursive: true })
  assert.equal(realpathSync(path), path, `unexpected directory link: ${path}`)
}

function scratch(callback) {
  const dir = mkdtempSync(join(temp, 'dsh-build-'))
  try { return callback(dir) } finally {
    assert.ok(dirname(dir) === temp && basename(dir).startsWith('dsh-build-') && realpathSync(dir) === dir)
    rmSync(dir, { recursive: true })
  }
}

function verify(file, expected) {
  assert.equal(hash('sha256', readFileSync(file)), expected, `unexpected SHA-256: ${file}`)
}

function prepareArchives() {
  directory(downloads)
  for (const [file, { url, sha256 }] of Object.entries(inputs)) {
    const target = join(downloads, file)
    if (online && !existsSync(target)) scratch((dir) => {
      const archive = join(dir, file)
      run('curl', ['--proxy', 'socks5h://127.0.0.1:10808', '--proto', '=https', '--proto-redir', '=https',
        '--fail', '--location', '--retry', '2', '--output', archive, url], dir)
      verify(archive, sha256)
      copyFileSync(archive, target, constants.COPYFILE_EXCL)
    })
    verify(target, sha256)
  }
}

function unpack(file, target) {
  assert.ok(Object.hasOwn(inputs, file) && !existsSync(target))
  directory(target)
  run('tar', ['-xf', join(downloads, file), '--strip-components=1', '-C', target], build)
}

function stageSource() {
  const git = { cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }
  const commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { ...git, encoding: 'utf8' }).trim()
  assert.match(commit, /^[0-9a-f]{40}$/)
  directory(src)
  scratch((dir) => {
    const archive = join(dir, 'source.tar')
    execFileSync('git', ['archive', '--format=tar', `--output=${archive}`, commit, '--', '.', ':(exclude)ohos/app'],
      { ...git, stdio: 'inherit' })
    run('tar', ['-xf', archive])
  })
  assert.equal(JSON.parse(readFileSync(join(src, 'package.json'))).version, upstream)
  for (const file of ['build.mjs', 'inputs.json']) {
    assert.ok(readFileSync(join(src, 'ohos', file)).equals(readFileSync(join(import.meta.dirname, file))),
      `commit ${file} before building`)
  }
  writeFileSync(join(build, 'commit'), `${commit}\n`, { flag: 'wx' })
}

const installFlags = [
  '--ignore-scripts', '--store-dir', store, '--config.package-import-method=copy',
  '--reporter=append-only', ...online ? [] : ['--offline'],
]

function deploy(destination) {
  assert.ok(!existsSync(destination), `use a new deployment directory: ${destination}`)
  run('pnpm', ['--filter', 'dsh-python-runtime-closure', 'deploy', '--prod', ...installFlags,
    '--config.allow-unused-patches=true', '--config.node-linker=hoisted',
    `--config.pnpmfile=${src}/scripts/python-runtime-deploy.pnpmfile.mjs`,
    '--config.link-workspace-packages=true', '--config.hoist-workspace-packages=false', destination])
}

// Deploy lockfiles include absolute file: URLs. A new build must verify the registry entries again.
// Online pnpm can use registry attestations for recent changes, but offline it needs the full time map.
function warmPublicationTimes(destination) {
  const { load, dump } = createRequire(join(src, 'package.json'))('js-yaml')
  const lock = load(readFileSync(join(destination, 'pnpm-lock.yaml'), 'utf8'))
  const policy = load(readFileSync(join(src, 'pnpm-workspace.yaml'), 'utf8'))
  const excluded = new Set(policy.minimumReleaseAgeExclude)
  const cutoff = Date.now() - 2 * (policy.minimumReleaseAge ?? 1440) * 60_000
  const mirror = (kind, pkg) => join(env.XDG_CACHE_HOME, 'pnpm/v12', kind, 'https%3A+registry.npmjs.org', `${pkg}.jsonl`)
  const pending = new Map()
  for (const [id, row] of Object.entries(lock.packages)) {
    if (!row.resolution.integrity || excluded.has(id)) continue
    const pkg = id.slice(0, id.lastIndexOf('@'))
    const version = id.slice(pkg.length + 1)
    assert.match(pkg, /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu)
    const file = mirror('metadata', pkg)
    // Read pnpm 11.28's mirror headers, never modify its records or verification cache.
    if (existsSync(file)) {
      const bytes = readFileSync(file)
      const start = bytes.indexOf(10) + 1
      const header = /^pnpm-meta-v1 (\d+) \d+$/u.exec(bytes.subarray(0, start - 1).toString())
      if (header && Date.parse(JSON.parse(bytes.subarray(start, start + Number(header[1]))).modified) < cutoff) continue
    }
    pending.set(pkg, version)
  }
  if (!pending.size) return
  scratch(cwd => {
    const dependencies = Object.fromEntries(pending)
    const specs = Object.fromEntries(Array.from(pending, ([pkg, version]) => [pkg, { specifier: version, version }]))
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, name: 'dsh-metadata', dependencies }))
    writeFileSync(join(cwd, 'pnpm-lock.yaml'), dump({ ...lock, importers: { '.': { dependencies: specs } } }))
    // `outdated` fetches metadata only. It also exits 1 when newer releases exist; never select them.
    const result = spawnSync('pnpm', ['outdated', '--format', 'json', '--config.full-metadata=true'], { cwd, env, encoding: 'utf8' })
    if (result.error) throw result.error
    assert.ok(result.status === 0 || (result.status === 1 && Object.keys(JSON.parse(result.stdout)).some(pkg => pending.has(pkg))), result.stderr)
    for (const pkg of pending.keys()) assert.ok(existsSync(mirror('metadata-full', pkg)), `missing full metadata for ${pkg}`)
    console.log(`Cached full release metadata for ${pending.size} production dependencies.`)
  })
}

function install() {
  directory(dirname(build))
  mkdirSync(build, { mode: 0o700 })
  directory(home)
  directory(env.PNPM_HOME)
  prepareArchives()
  stageSource()
  unpack('node-v24.24.0-ohos.1-arm64.tar.gz', node)
  unpack('pnpm-11.28.5.tgz', pnpm)
  symlinkSync('../pnpm/bin/pnpm.mjs', join(env.PNPM_HOME, 'pnpm'))
  run('node', ['-e', `require('node:assert/strict').equal(process.platform + '-' + process.arch + '-' + process.version, 'openharmony-arm64-v24.24.0')`])
  run('pnpm', ['install', '--frozen-lockfile', ...installFlags])
}

const expectedTools = {
  '@oxc-resolver+binding-openharmony-arm64@11.20.0': 'fbbf4225aabb0b49a84ec00ba8ff655bfa7560afb925f96f9782d937b0a6595e',
  '@oxlint+binding-openharmony-arm64@1.81.0': '0fed7ded3465c6cdb81816a332dce11f43abe37f89b9e583f5299e246b10cbb9',
  '@rolldown+binding-openharmony-arm64@1.1.1': 'ad451bd9aefa520812020289abcfaea30e6e95e6a1c7bcdb37ab6a85432d7a9a',
  '@rolldown+binding-openharmony-arm64@1.2.7': 'd94655c39b6b195d9441a2495f632ef40cbc3635f2daf0f507d634b609c866ad',
  '@rollup+rollup-openharmony-arm64@4.62.2': '501ed1d6286be422e1b4a60e26a9f145f7a717d718a8d4ccc78d0752a0b1580d',
}
const virtual = join(src, 'node_modules/.pnpm')

function signTools() {
  for (const [pkg, sha256] of Object.entries(expectedTools)) {
    const [file, ...others] = globSync(`${pkg}/node_modules/*/*/*.openharmony-arm64.node`, { cwd: virtual })
    assert.ok(file && others.length === 0, `expected a single binding in ${pkg}`)
    const binary = join(virtual, file)
    assert.equal(realpathSync(binary), binary)
    verify(binary, sha256)
    scratch((dir) => {
      const signed = join(dir, basename(file))
      run('binary-sign-tool', ['sign', '-inFile', binary, '-outFile', signed, '-selfSign', '1'])
      chmodSync(signed, 0o755)
      assert.equal(realpathSync(signed), signed)
      renameSync(signed, binary)
    })
    run('node', ['-e', 'require(process.argv[1])', binary])
  }
  // The upstream loader asks for this module by name; the WASM package exports the same Node API.
  const css = join(virtual, 'lightningcss@1.33.0/node_modules/lightningcss-openharmony-arm64')
  unpack('lightningcss-wasm-1.33.0.tgz', css)
  assert.equal(JSON.parse(readFileSync(join(css, 'node_modules/napi-wasm/package.json'))).version, '1.1.3')
}

function buildLoader() {
  const source = join(build, 'require-builtin')
  const api = join(build, 'node-addon-api')
  unpack('dsh-node-addon-require-builtin-a58d3599.tar.gz', source)
  unpack('node-addon-api-8.9.0.tgz', api)
  const cwd = join(source, 'packages/native')
  const [target] = JSON.parse(readFileSync(join(cwd, 'binding.gyp'))).targets
  const [backend, product] = target.conditions
  assert.equal(backend[0], "narb_backend=='nodeabi'")
  assert.equal(product[0], "narb_product=='require-builtin'")
  const defines = [...target.defines, ...backend[2].defines, ...product[1].defines]
  const output = join(virtual, 'node-addon-require-builtin@0.1.10/node_modules/node-addon-require-builtin',
    'build/napi/napi-v9-openharmony-arm64/require_builtin.node')
  directory(dirname(output))
  run(join(node, 'lib/node_modules/npm/node_modules/node-gyp/ohos/clang++'), [
    ...backend[2].cflags_cc, ...defines.map(define => `-D${define}`), '-fPIC', '-fno-exceptions', '-fvisibility=hidden',
    '-O2', '-I', join(node, 'include/node'), '-I', api, '-shared', ...target.sources, ...backend[2].sources, '-o', output,
  ], cwd)
  run('node', ['-e', `const b = require('node-addon-require-builtin');
    const assert = require('node:assert/strict'); assert.equal(b.getBindingInfo().bindingSource, 'local-build');
    assert.equal(typeof b.requireBuiltin('internal/bootstrap/realm').internalBinding, 'function');
    assert.equal(typeof b.requireBuiltin('internal/modules/esm/loader').getOrInitializeCascadedLoader, 'function')`],
  join(src, 'apps/cli'))
}

function installRuntimeInputs() {
  const backup = join(build, 'originals')
  directory(backup)
  for (const [archive, row] of Object.entries(inputs)) {
    if (!row.package || row.transitive) continue
    const pkg = row.package
    const version = row.version.split('-ohos.')[0]
    const found = globSync(`${pkg.replace('/', '+')}@${version}*/node_modules/${pkg}`, { cwd: virtual })
    assert.equal(found.length, 1, `ambiguous ${pkg} workspace install`)
    const target = join(virtual, found[0])
    const manifest = JSON.parse(readFileSync(join(target, 'package.json')))
    assert.equal(manifest.name, pkg)
    assert.equal(manifest.version, version)
    const saved = join(backup, pkg.replace('/', '+'))
    assert.ok(realpathSync(target) === target && target.startsWith(`${virtual}/`) && !existsSync(saved))
    renameSync(target, saved)
    unpack(archive, target)
    if (pkg === '@vscode/ripgrep') {
      unpack('vscode-ripgrep-openharmony-arm64-1.18.0-ohos.2.tgz', join(dirname(target), 'ripgrep-openharmony-arm64'))
    }
  }
  unpack('libreoffice-kit-wasm-0.2.4.tgz',
    join(virtual, '@deepseek-ai+libreoffice-kit@0.2.5/node_modules/@deepseek-ai/libreoffice-kit-wasm'))
}

assert.ok(isAbsolute(cache) && isAbsolute(temp))
if (online || action === 'prepare') {
  install()
  if (online) {
    // Warm pnpm's separate deployment lock policy metadata. No binaries from this tree are shipped.
    scratch(dir => {
      const destination = join(dir, 'warm')
      deploy(destination)
      warmPublicationTimes(destination)
    })
  } else {
    signTools()
    buildLoader()
    installRuntimeInputs()
    writeFileSync(join(build, 'ready'), revision, { flag: 'wx' })
  }
} else {
  assert.equal(realpathSync(build), build)
  assert.equal(readFileSync(join(build, 'ready'), 'utf8'), revision)
  if (action === 'build') {
    env.DSH_CLIENT_COMMIT_HASH = readFileSync(join(build, 'commit'), 'utf8').trim()
    run('pnpm', ['run', 'build:artifacts', '--stage-dsh-docs'])
  }
  if (action === 'check') run('pnpm', ['run', 'build:check'])
  if (action === 'deploy') deploy(join(build, 'runtime'))
  if (action === 'run') run(args[0], args.slice(1))
}
