import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalCredentialProvider } from '../src/index.ts'

const disk = vi.hoisted(() => ({
  lstat: vi.fn(), realpath: vi.fn(), statfs: vi.fn(), readFile: vi.fn(), stat: vi.fn(),
}))
vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:fs/promises')>(), ...disk }))

const root = '/storage/Users/currentUser'
const home = `${root}/.dsh-fixture`
const file = `${home}/.credentials.yaml`
const identity = { uid: 20001006, gid: 1006, dev: 0 }
const directory = { ...identity, mode: 0o2771, isDirectory: () => true }
const document = { ...identity, mode: 0o660, isFile: () => true, nlink: 1 }

describe.skipIf(String(process.platform) !== 'openharmony')('HMDFS credential checks', () => {
  beforeEach(() => {
    vi.stubEnv('DSH_HOME', home)
    disk.lstat.mockImplementation((path: string) => path === file ? document : directory)
    disk.statfs.mockResolvedValue({ type: 0x20200302 })
    disk.realpath.mockResolvedValue(home)
    disk.readFile.mockResolvedValue('version: 1\nrefs: {}\n')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetAllMocks()
  })
  it('accepts only the managed document in the selected shared home', async () => {
    const ctx = new Context()
    const plugin = await ctx.plugin(LocalCredentialProvider, { path: file, watch: false })
    try { expect(disk.readFile).toHaveBeenCalledWith(file, 'utf8') } finally { await plugin.dispose() }
  })
  it.each([
    ['another owner', { uid: 123 }], ['another group', { gid: 123 }], ['another device', { dev: 123 }],
    ['world-readable mode', { mode: 0o664 }], ['a symlink', { isFile: () => false }], ['a hardlink', { nlink: 2 }],
  ] as const)('rejects %s before reading', async (_label, change) => {
    disk.lstat.mockImplementation((path: string) => path === file ? { ...document, ...change } : directory)
    await expect(new Context().plugin(LocalCredentialProvider, { path: file, watch: false })).rejects.toThrow(/HMDFS/)
    expect(disk.readFile).not.toHaveBeenCalled()
  })
  it.each(['redirect', 'other-fs', 'unselected', 'other-file'])('rejects %s', async (scenario) => {
    if (scenario === 'redirect') disk.realpath.mockResolvedValue(`${root}/another`)
    if (scenario === 'other-fs') disk.statfs.mockResolvedValue({ type: 1 })
    if (scenario === 'unselected') vi.stubEnv('DSH_HOME', undefined)
    const path = scenario === 'other-file' ? `${home}/custom.yml` : file
    await expect(new Context().plugin(LocalCredentialProvider, { path, watch: false })).rejects.toThrow(/HMDFS/)
    expect(disk.readFile).not.toHaveBeenCalled()
  })
  it('does not waive the POSIX check on private storage', async () => {
    disk.stat.mockResolvedValue(document)
    await expect(new Context().plugin(LocalCredentialProvider, { path: '/private/.credentials.yaml', watch: false }))
      .rejects.toThrow(/readable beyond its owner/)
    expect(disk.readFile).not.toHaveBeenCalled()
  })
})
