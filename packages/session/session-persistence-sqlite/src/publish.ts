/** Exclusive publication of SQLite routing records and cold archives. @module */
import { link } from 'node:fs/promises'
import { publishNewFileWin32 } from './win32.ts'

/**
 * Publish a complete file without replacing an existing entry. POSIX callers sync the parent directory.
 * @param staged - synced temporary file in the destination directory.
 * @param target - final path, which must not exist.
 * @returns whether publication consumed the staging name or left a redundant link.
 */
export async function publishNewFile(staged: string, target: string): Promise<'moved' | 'linked'> {
  if (process.platform === 'win32') {
    await publishNewFileWin32(staged, target)
    return 'moved'
  }
  if (String(process.platform) === 'openharmony') {
    const { renameNoReplace } = await import('@deepseek-ai/node-addon-system/flock')
    await renameNoReplace(staged, target)
    return 'moved'
  }
  await link(staged, target)
  return 'linked'
}
