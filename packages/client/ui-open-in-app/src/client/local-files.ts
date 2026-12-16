/** HarmonyOS supplies a frozen file opener to the authenticated top-level page of its local WebView. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { OpenInAppPathAction } from './open-path.ts'

const READY = 'oheco-dsh-files-ready'

interface FileBridge {
  open(action: OpenInAppPathAction, path: string): Promise<boolean>
}

function localPage(page: Window): boolean {
  const { protocol, hostname, port, pathname, search } = page.location
  return page.top === page && protocol === 'http:' && hostname === '127.0.0.1'
    && Number(port) > 0 && pathname === '/' && search === ''
}

function bridgeOf(page: Window): FileBridge | undefined {
  const slot = Object.getOwnPropertyDescriptor(page, 'ohecoDshFilesV1')
  if (slot === undefined || slot.configurable || slot.writable) return undefined
  const bridge: unknown = slot.value
  if (typeof bridge !== 'object' || bridge === null || !Object.isFrozen(bridge)
    || !('open' in bridge) || typeof bridge.open !== 'function') return undefined
  return bridge as FileBridge
}

/**
 * @param path - Host metadata path or captured workspace directory.
 * @returns whether this is an absolute POSIX path without traversal or URI authority syntax.
 */
export function isLocalPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\0')
    && !path.split('/').some(part => part === '.' || part === '..')
}

/** Only live consumers waiting for injection listen for readiness. The window owns the bridge, not this plugin. */
export class LocalFiles implements ObservableSnapshot<boolean> {
  private readonly page = typeof window === 'undefined' ? undefined : window

  constructor(private readonly signal: AbortSignal) {}

  /** A rejected App operation must never turn into a remote desktop request. */
  get provided(): boolean {
    return this.page !== undefined && Object.hasOwn(this.page, 'ohecoDshFilesV1')
  }

  /** @returns whether the App offers default open and reveal, independently of Host associations. */
  readonly getSnapshot = (): boolean => this.page !== undefined && localPage(this.page) && bridgeOf(this.page) !== undefined

  /**
   * @param notify - invalidate the pending menu or preview when the bridge becomes available.
   * @returns unsubscribe; readiness and plugin disposal also release the listener.
   */
  readonly subscribe = (notify: () => void): (() => void) => {
    const page = this.page
    if (page === undefined || !localPage(page) || this.getSnapshot() || this.signal.aborted) return () => {}
    const ready = (): void => {
      if (!this.getSnapshot()) return
      page.removeEventListener(READY, ready)
      notify()
    }
    page.addEventListener(READY, ready, { signal: this.signal })
    ready()
    return () => { page.removeEventListener(READY, ready) }
  }

  /**
   * @param action - file open or file-manager reveal.
   * @param path - absolute path verified by the target owner.
   * @returns the App's acknowledgement; refusal never falls back to the Host.
   */
  async open(action: OpenInAppPathAction, path: string): Promise<boolean> {
    const page = this.page
    if (this.signal.aborted || page === undefined || !localPage(page) || !isLocalPath(path)
      || page.navigator.userActivation?.isActive !== true || page.event?.isTrusted === false) return false
    return await bridgeOf(page)?.open(action, path) === true
  }
}
