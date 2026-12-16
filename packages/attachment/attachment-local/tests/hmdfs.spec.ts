import { constants } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { saveFileVerbatim, storedFilePath } from '../src/file-store.ts'

// Keep every write in a private fixture, including the native rename operation.
const disk = vi.hoisted(() => ({
  root: '/storage/Users/currentUser', temp: '', synced: [] as string[],
  map(path: string) {
    if (path === this.root || path.startsWith(`${this.root}/`)) return this.temp + path.slice(this.root.length)
    if (path === '/' || path === '/storage' || path === '/storage/Users') throw new Error('inaccessible system ancestor')
    return path
  },
}))

vi.mock('@deepseek-ai/node-addon-system/flock', async importOriginal => {
  const native = await importOriginal<typeof import('@deepseek-ai/node-addon-system/flock')>()
  return { ...native, renameNoReplace: (a: string, b: string) => native.renameNoReplace(disk.map(a), disk.map(b)) }
})

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    mkdir: (path: string) => fs.mkdir(disk.map(path), { recursive: true }),
    chmod: () => { throw new Error('unexpected chmod') },
    unlink: (path: string) => fs.unlink(disk.map(path)),
    realpath: async (path: string) => (await fs.realpath(disk.map(path))).replace(disk.temp, disk.root),
    statfs: () => fs.statfs(disk.root),
    async open(path: string, flags: number, mode?: number) {
      const handle = await fs.open(disk.map(path), flags, mode)
      if (flags === constants.O_RDONLY) disk.synced.push(path)
      const stat = handle.stat.bind(handle)
      const owner = await fs.lstat(disk.root)
      vi.spyOn(handle, 'chmod').mockRejectedValue(new Error('unexpected fchmod'))
      vi.spyOn(handle, 'stat').mockImplementation(async () => Object.assign(await stat(), {
        uid: owner.uid, gid: owner.gid, dev: owner.dev, mode: 0o100660,
      }))
      return handle
    },
  }
})

it.skipIf(String(process.platform) !== 'openharmony')('syncs up to the user root and checks the content of 0660 duplicates', async () => {
  const home = join(disk.root, '.dsh-fixture')
  const root = join(home, 'attachments/v1')
  const input = { name: 'fixture.txt', data: Buffer.from('same bytes') }
  disk.temp = await mkdtemp(join(tmpdir(), 'dsh-hmdfs-'))
  vi.stubEnv('DSH_HOME', home)
  try {
    const ref = await saveFileVerbatim(root, input)
    expect(disk.synced).toContain(disk.root)
    expect(await saveFileVerbatim(root, input)).toEqual(ref)
    await writeFile(disk.map(storedFilePath(root, ref)), 'other bytes')
    await expect(saveFileVerbatim(root, input)).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' })
  } finally {
    vi.unstubAllEnvs()
    await rm(disk.temp, { recursive: true, force: true })
  }
})
