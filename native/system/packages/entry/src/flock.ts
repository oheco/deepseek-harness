/** Lazy POSIX flock and HarmonyOS no-replace operations; importing does not load an addon. */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSystemErrorName } from 'node:util'

interface FlockBinding {
  tryLock(fd: number, callback: (errno: number) => void): void
}

interface OpenHarmonyBinding extends FlockBinding {
  renameNoReplace(source: string, target: string, callback: (errno: number) => void): void
}

const host = `${process.platform}-${process.arch}`
let binding: FlockBinding | undefined

function loadOpenHarmonyBinding(): OpenHarmonyBinding {
  const require = createRequire(import.meta.url)
  const file = fileURLToPath(new URL('../bin/openharmony-arm64/system.node', import.meta.url))
  // CommonJS resolution also tries system.node.js when the native payload is absent.
  if (require.resolve(file) !== file) throw new Error(`Expected the native addon at ${file}`)
  const addon = require(file) as OpenHarmonyBinding
  if (typeof addon.tryLock !== 'function' || typeof addon.renameNoReplace !== 'function') {
    throw new Error(`Incompatible system.node for ${host}`)
  }
  return addon
}

function loadBinding(): FlockBinding {
  if (binding) return binding
  if (host === 'openharmony-arm64') {
    binding = loadOpenHarmonyBinding()
    return binding
  }
  const { platform, arch } = process
  if (platform !== 'linux' && platform !== 'darwin') {
    throw Object.assign(new Error(`flock is not supported on ${platform}-${arch}`), {
      code: 'ERR_FLOCK_UNSUPPORTED_PLATFORM',
      syscall: 'flock',
    })
  }

  let filename = 'system.node'
  if (platform === 'linux') {
    // Node's report types omit the libc field supplied by Linux reports.
    const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } }
    filename = join(report.header.glibcVersionRuntime ? 'glibc' : 'musl', filename)
  }
  const require = createRequire(import.meta.url)
  const manifest = require.resolve(`@deepseek-ai/node-addon-system-${platform}-${arch}/package.json`)
  binding = require(join(dirname(manifest), 'bin', filename)) as FlockBinding
  return binding
}

function checkErrno(errno: number, syscall: 'flock' | 'renameat2'): void {
  if (errno === 0) return
  const code = getSystemErrorName(-errno)
  throw Object.assign(new Error(`${code}: ${syscall} failed`), { code, errno, syscall })
}

/**
 * Attempt an exclusive, nonblocking POSIX flock on the caller's descriptor.
 * The syscall runs in asynchronous work, so acquisition can occur after this
 * call returns. Keep fd open until the promise settles; the binding never
 * opens, duplicates, or closes it. Closing the locked descriptor releases the
 * lock once all descriptors for its open file description are closed.
 * @param fd - Open file descriptor to lock; ownership remains with the caller.
 * @returns A promise resolving to void on acquisition. Contention rejects with
 *   EAGAIN/EWOULDBLOCK; other syscall failures also reject. Syscall errors carry
 *   code, positive errno, and syscall='flock'. Native setup errors, unsupported
 *   platforms, and addon loading failures reject; importing alone does not load it.
 */
export async function tryLockExclusive(fd: number): Promise<void> {
  const errno = await new Promise<number>((resolve) => {
    loadBinding().tryLock(fd, resolve)
  })
  checkErrno(errno, 'flock')
}

/**
 * Atomically rename a path on HarmonyOS ARM64 without replacing any destination entry.
 * @param source - Existing source path without embedded NULs.
 * @param target - New path on the same filesystem without embedded NULs.
 * @returns Resolves after renameat2 succeeds. An existing target rejects with EEXIST;
 *   unsupported hosts, missing bindings and syscall errors reject without a fallback.
 */
export async function renameNoReplace(source: string, target: string): Promise<void> {
  if (host !== 'openharmony-arm64') {
    throw Object.assign(new Error(`renameat2 is not supported on ${host}`), {
      code: 'ERR_RENAME_UNSUPPORTED_PLATFORM',
      syscall: 'renameat2',
    })
  }
  const errno = await new Promise<number>((resolve) => {
    loadOpenHarmonyBinding().renameNoReplace(source, target, resolve)
  })
  checkErrno(errno, 'renameat2')
}
