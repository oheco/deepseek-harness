import common from '@ohos.app.ability.common';
import systemDateTime from '@ohos.systemDateTime';
import util from '@ohos.util';
import webview from '@ohos.web.webview';
import { ConnectionMode, ConnectionProfile, connectionUrl, validConnection } from './ConnectionProfile';
import { connectionDiagnostic, connectionDiagnosticFailure } from './ConnectionDiagnostics';
import { revealLocalPath } from './PathActions';

const INPUT_MS = 1200;
const REQUEST_MS = 5000;

function now(): number {
  return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
}

function closePort(port: webview.WebMessagePort): void {
  try {
    port.close();
  } catch (_detached) {
    // The owner has already revoked this endpoint, including queued callbacks.
  }
}

/** Run before page code. Neither the transferred port nor its request key is a window property. */
function bootstrap(origin: string, name: string, key: string): string {
  return `(() => {
    'use strict';
    const root = document;
    const local = () => window === window.top && window.document === root &&
      location.origin === ${JSON.stringify(origin)} && location.pathname === '/';
    if (!local()) return;
    const listen = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    const dispatch = window.dispatchEvent.bind(window);
    const ready = new Event('oheco-dsh-files-ready');
    const define = Object.defineProperty;
    const freeze = Object.freeze;
    const Result = Promise;
    const send = Function.call.bind(MessagePort.prototype.postMessage);
    const close = Function.call.bind(MessagePort.prototype.close);
    const stop = Function.call.bind(Event.prototype.stopImmediatePropagation);
    const phase = Function.call.bind(Object.getOwnPropertyDescriptor(Event.prototype, 'eventPhase').get);
    const active = navigator.userActivation;
    if (!active) return;
    const activated = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(active), 'isActive').get.bind(active);
    const focused = root.hasFocus.bind(root);
    const later = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    const log = console.info.bind(console);
    function rejected(reason) {
      log('__DSH_CONNECTION_DIAGNOSTIC_V1__{"kind":15,"reason":' + reason + '}');
      return false;
    }
    let port, gesture, pending, timer, serial = 0;
    function input(event) {
      if (!event.isTrusted) return;
      const key = event.type === 'keydown' && !event.repeat && (event.key === 'Enter' || event.key === ' ');
      gesture = key || (event.type === 'click' && event.button === 0) ? event : undefined;
    }
    function finish(value) {
      cancel(timer);
      const resolve = pending;
      pending = undefined;
      if (resolve) resolve(value);
    }
    function dispose() {
      remove('message', connect, true);
      remove('click', input, true);
      remove('keydown', input, true);
      remove('pagehide', dispose, true);
      gesture = undefined;
      finish(false);
      const endpoint = port;
      port = undefined;
      if (endpoint) close(endpoint);
    }
    async function open(action, path) {
      try {
        const event = gesture;
        gesture = undefined;
        if (!port || pending || !local() || serial >= 2147483647) return rejected(1);
        if (root.hidden || !focused() || !activated()) return rejected(2);
        if (!event || !event.isTrusted || !phase(event)) return rejected(3);
        if ((action !== 'open' && action !== 'reveal') || typeof path !== 'string' ||
            path[0] !== '/' || path.length > 4096) return rejected(4);
        const id = ++serial;
        return await new Result(resolve => {
          pending = resolve;
          timer = later(() => finish(rejected(5)), ${REQUEST_MS});
          send(port, ${JSON.stringify(key)} + ':' + id + (action === 'open' ? ':open' : ':reveal:' + path));
        });
      } catch (error) {
        dispose();
        return rejected(6);
      }
    }
    function connect(event) {
      if (!event.isTrusted || event.source !== null || event.data !== ${JSON.stringify(name)} ||
          event.ports.length !== 1 || !local()) return;
      stop(event);
      remove('message', connect, true);
      port = event.ports[0];
      port.onmessageerror = dispose;
      port.onmessage = ({ data }) => {
        if (!port || !local() || data === 'closed') return dispose();
        if (data === 'ready') {
          try {
            define(window, 'ohecoDshFilesV1', { value: freeze({ open }), writable: false, configurable: false });
            listen('click', input, true);
            listen('keydown', input, true);
            dispatch(ready);
          } catch (error) { dispose(); }
        } else if (pending && (data === serial + ':0' || data === serial + ':1')) {
          finish(data === serial + ':1');
        }
      };
      send(port, ${JSON.stringify(key)});
    }
    listen('pagehide', dispose, true);
    listen('message', connect, true);
  })();`;
}

/** One authenticated local Web controller may give only its first main document a file port. */
export class WebFileBridge {
  private readonly origin: string;
  private readonly initialUrl: string;
  private readonly controller: webview.WebviewController;
  private readonly context: common.UIAbilityContext;
  private readonly current: () => boolean;
  private readonly unsupported: () => void;
  private readonly name: string = 'oheco-dsh-files-' + util.generateRandomUUID(false);
  private readonly key: string = util.generateRandomUUID(false);
  private phase: 'initial' | 'committed' | 'connecting' | 'ready' | 'closed' = 'initial';
  private port: webview.WebMessagePort | undefined = undefined;
  private handshakeTimer: number = -1;
  private inputAt: number = -1;
  private epoch: number = 0;
  private serial: number = 0;
  private busy: boolean = false;

  private constructor(origin: string, initialUrl: string, controller: webview.WebviewController,
    context: common.UIAbilityContext, current: () => boolean, unsupported: () => void) {
    this.origin = origin;
    this.initialUrl = initialUrl;
    this.controller = controller;
    this.context = context;
    this.current = current;
    this.unsupported = unsupported;
  }

  /** A broker URL is also loopback. Only a validated local profile and its own token exchange qualify. */
  static create(profile: ConnectionProfile, remote: boolean, address: string, controller: webview.WebviewController,
    context: common.UIAbilityContext, current: () => boolean, unsupported: () => void): WebFileBridge | undefined {
    if (remote !== false || profile.mode !== ConnectionMode.Local || !validConnection(profile)) { return undefined; }
    const origin = 'http://127.0.0.1:' + profile.port.toString();
    if (address !== connectionUrl(origin, profile.token) && address !== origin + '/' &&
      !address.startsWith(origin + '/#')) { return undefined; }
    try {
      return new WebFileBridge(origin, address, controller, context, current, unsupported);
    } catch (_noRandomness) {
      return undefined;
    }
  }

  /** Only the exact origin receives the listener. The listener also excludes child frames. */
  script(): ScriptItem {
    return { script: bootstrap(this.origin, this.name, this.key), scriptRules: [this.origin] };
  }

  private page(address: string): boolean {
    return address === this.initialUrl || address === this.origin + '/' || address.startsWith(this.origin + '/#');
  }

  /** Retire the document before a subsequent navigation can reuse its address. */
  navigating(): void {
    if (this.phase === 'connecting' || this.phase === 'ready') { this.close(); }
  }

  /** Ignore subframes and allow only in-document history within the DSH homepage. */
  committed(details: LoadCommittedDetails): void {
    if (!details.isMainFrame || this.phase === 'closed') { return; }
    if (!this.page(details.url) || (this.phase !== 'initial' && !details.isSameDocument)) {
      this.close();
    } else if (!details.isSameDocument) {
      this.phase = 'committed';
    }
  }

  /** Check both ArkWeb's main-frame completion and its current URL, never a URL supplied in a message. */
  loaded(address: string): void {
    if (this.phase !== 'committed' || !this.page(address)) { return; }
    let ports: webview.WebMessagePort[] = [];
    try {
      if (!this.page(this.controller.getUrl())) { this.close(); return; }
      ports = this.controller.createWebMessagePorts();
      if (ports.length !== 2) {
        ports.forEach((port: webview.WebMessagePort) => closePort(port));
        this.close();
        return;
      }
      this.port = ports[0];
      this.phase = 'connecting';
      this.handshakeTimer = setTimeout(() => this.close(), REQUEST_MS);
      this.port.onMessageEvent((message: webview.WebMessage) => this.receive(message));
      this.controller.postMessage(this.name, [ports[1]], this.origin);
    } catch (_detached) {
      if (ports.length === 2) { closePort(ports[1]); }
      this.close();
    }
  }

  private available(): boolean {
    try {
      if (this.phase !== 'ready' || !this.current()) {
        connectionDiagnostic('file.inactive');
        return false;
      }
      if (!this.context.windowStage.getMainWindowSync().isFocused()) {
        connectionDiagnostic('file.unfocused');
        return false;
      }
      if (this.page(this.controller.getUrl())) { return true; }
      connectionDiagnostic('file.navigation');
      return false;
    } catch (error) {
      connectionDiagnosticFailure('file.window', error as Error);
      return false;
    }
  }

  /** Only an ArkUI input on the owning Web component can authorize one request. */
  input(): void {
    if (this.phase === 'ready' && !this.busy && this.current()) { this.inputAt = now(); }
  }

  /** Hiding a retained page cancels unlaunched work but does not replace its document or port. */
  suspend(): void {
    this.inputAt = -1;
    this.epoch++;
  }

  /** Synchronously revoke old callbacks even when the renderer can no longer receive a close message. */
  close(): void {
    if (this.phase === 'closed') { return; }
    if (this.phase === 'ready') { connectionDiagnostic('file.closed'); }
    this.phase = 'closed';
    this.suspend();
    clearTimeout(this.handshakeTimer);
    const port = this.port;
    this.post('closed');
    this.port = undefined;
    if (port) { closePort(port); }
  }

  private post(message: string): void {
    try {
      this.port?.postMessageEvent(message);
    } catch (_detached) {
      this.close();
    }
  }

  private receive(message: webview.WebMessage): void {
    if (this.phase === 'closed') { return; }
    if (this.phase === 'connecting' && message === this.key) {
      try {
        if (!this.page(this.controller.getUrl())) { this.close(); return; }
      } catch (_detached) {
        this.close();
        return;
      }
      clearTimeout(this.handshakeTimer);
      this.phase = 'ready';
      connectionDiagnostic('file.ready');
      this.post('ready');
      return;
    }
    if (this.phase !== 'ready' || typeof message !== 'string' || message.length > 4160 ||
      !message.startsWith(this.key + ':')) { return; }
    // Only reveal carries a path. Keep rejected literal paths in sequence for the next request.
    const request = /^([1-9][0-9]{0,9}):(open|reveal:(\/[\s\S]*))$/.exec(message.slice(this.key.length + 1));
    if (!request || Number(request[1]) !== this.serial + 1 || this.serial >= 2147483647) { return; }
    const id = ++this.serial;
    const inputAt = this.inputAt;
    this.inputAt = -1;
    const start = now();
    if (!this.available()) {
      this.post(id + ':0');
      return;
    }
    if (this.busy || inputAt < 0 || start < inputAt || start - inputAt > INPUT_MS) {
      connectionDiagnostic('file.input', { reason: this.busy ? 1 : inputAt < 0 ? 2 : 3,
        ageMs: inputAt < 0 ? -1 : start - inputAt });
      this.post(id + ':0');
      return;
    }
    if (request[2] === 'open') {
      this.unsupported();
      // V1 acknowledges a handled gesture so DSH does not add a second, generic error toast.
      this.post(id + ':1');
      return;
    }
    const epoch = this.epoch;
    this.busy = true;
    const current = (): boolean => epoch === this.epoch && this.available() && now() - start < REQUEST_MS - INPUT_MS;
    revealLocalPath(this.context, request[3], current).then((opened: boolean) => {
      this.busy = false;
      this.post(id + (opened ? ':1' : ':0'));
    }, () => {
      this.busy = false;
      this.post(id + ':0');
    });
  }
}
