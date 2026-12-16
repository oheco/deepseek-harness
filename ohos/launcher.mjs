#!/usr/bin/env node
/** Installed npm entry. Establish the data root before importing any profile or plugin. */
import { lstatSync, mkdirSync, realpathSync, statfsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [major, minor] = process.versions.node.split('.').map(Number)
if (process.platform !== 'openharmony' || process.arch !== 'arm64' || major !== 24 || minor < 24) {
  console.error('dsh: this build requires oheco Node.js 24.24 or later in the 24.x line on HarmonyOS PC ARM64.')
  process.exit(1)
}

const userRoot = '/storage/Users/currentUser'

function dataHome() {
  const config = process.env.XDG_CONFIG_HOME
  const configured = process.env.DSH_HOME?.trim()
  if (!configured && (!config || !isAbsolute(config))) throw new Error('dsh: set XDG_CONFIG_HOME to the private App files directory')
  const home = configured ? resolve(configured) : join(config, 'deepseek-harness')
  if (home === '/storage/Users' || home.startsWith('/storage/Users/')) {
    // HMDFS reports a shared identity and fixed modes, not the terminal process's uid.
    if (!configured || !isAbsolute(configured) || !home.startsWith(`${userRoot}/`)) {
      throw new Error('dsh: DSH_HOME must name a dedicated directory under the current user home or a private directory.')
    }
    const root = lstatSync(userRoot)
    if (!root.isDirectory() || statfsSync(userRoot).type !== 0x20200302) throw new Error('dsh: DSH_HOME is not on HMDFS.')
    let path = userRoot
    for (const part of home.slice(userRoot.length + 1).split('/')) {
      path = join(path, part)
      if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
      const info = lstatSync(path)
      if (!info.isDirectory() || info.uid !== root.uid || info.gid !== root.gid || info.dev !== root.dev ||
          ![0o770, 0o771].includes(info.mode & 0o777)) throw new Error('dsh: DSH_HOME has an unexpected HMDFS directory or link.')
    }
    if (realpathSync(home) !== home || statfsSync(home).type !== 0x20200302) throw new Error('dsh: DSH_HOME must be a real HMDFS path.')
    console.error('dsh: using shared HMDFS storage. File modes cannot make credentials private; use a private DSH_HOME for isolation.')
    return home
  }
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const info = lstatSync(home)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || realpathSync(home) !== home) {
    throw new Error('dsh: DSH_HOME must be a private, user-owned directory without symbolic links (mode 0700).')
  }
  return home
}

if (!['--version', '-V', '--help', '-h'].includes(process.argv[2])) process.env.DSH_HOME = dataHome()
// Directory-installed plugins may use the host entry as their createRequire anchor.
const entry = new URL('../runtime/node_modules/@deepseek-ai/dsh/lib/bin.js', import.meta.url)
process.argv[1] = fileURLToPath(entry)
const { runCli } = await import(entry.href)
await runCli({
  packageManager: {
    command: process.execPath,
    args: [fileURLToPath(new URL('../pnpm/bin/pnpm.mjs', import.meta.url))],
    env: { pnpm_config_package_import_method: 'copy' },
  },
})
