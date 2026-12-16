/** Execute the injected script with separate DOM and ArkUI input sources, without a Web server. */
import vm from 'node:vm';

class TestEvent {
  constructor(type, properties = {}) {
    this.type = type;
    this.isTrusted = false;
    Object.assign(this, properties);
  }
  stopImmediatePropagation() { this.stopped = true; }
  get eventPhase() { return this.dispatching ? 1 : 0; }
}

class Activation {
  enabled = true;
  get isActive() { return this.enabled; }
}

class MessagePort {
  messages = [];
  closed = false;
  postMessage(data) {
    this.messages.push(data);
    if (!this.closed) this.peer.receive(data);
  }
  close() { this.closed = true; }
}

/** Independent document instance and manually advanced request timeout. */
export function fileDocument(script, url, child = false) {
  const activation = new Activation();
  const listeners = new Map(), timers = new Map(), events = [];
  const document = { hasFocus: () => true, hidden: false };
  let serial = 0;
  const window = {
    document,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatchEvent(event) {
      event.dispatching = true;
      events.push(event);
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event);
        if (event.stopped) break;
      }
      event.dispatching = false;
    },
    setTimeout(callback, ms) { timers.set(++serial, { callback, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); }
  };
  window.top = child ? {} : window;
  const location = new URL(url);
  vm.runInNewContext(script, { window, document, location, navigator: { userActivation: activation },
    Event: TestEvent, MessagePort });
  function fire(type, properties) { window.dispatchEvent(new TestEvent(type, properties)); }
  function gesture(run, overrides = {}) {
    const type = overrides.type ?? 'click';
    let result;
    const click = () => { result = run(); };
    window.addEventListener(type, click);
    fire(type, { isTrusted: true, button: 0, ...overrides });
    window.removeEventListener(type, click);
    return result;
  }
  return { window, events, document, listeners, timers, activation, fire, gesture, location };
}

/** ArkWeb-owned and transferred endpoints. Retain the native callback to exercise queued messages after close. */
export function connectController(controller, deliver) {
  const web = new MessagePort();
  const native = {
    messages: [], closed: false,
    onMessageEvent(callback) { this.receive = callback; },
    postMessageEvent(data) { this.messages.push(data); web.onmessage?.({ data }); },
    close() { this.closed = true; }
  };
  web.peer = native;
  const calls = [];
  controller.createWebMessagePorts = () => [native, web];
  controller.postMessage = (data, ports, origin) => {
    calls.push({ data, ports, origin });
    deliver?.({ data, ports, isTrusted: true, source: null });
  };
  return { native, web, calls };
}
