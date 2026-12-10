/**
 * A stand-in for the Tauri shell inside a plain browser page (e2e only, never shipped).
 *
 * The overlay talks to the shell through `window.__TAURI_INTERNALS__` (what @tauri-apps/api
 * calls). This init script installs that object before any page script runs:
 *   - app commands (`invoke("read_auth_token")`, `reset_engine`, ...) go to the test through the
 *     exposed binding `__e2eInvoke`, so a test both answers them and sees that they were called;
 *   - events (`listen` / `emit` / `emitTo`) are kept per page, and every emit goes to the test
 *     (`__e2eEmit`), which delivers it to each window it addresses (cross-window events work).
 * Shaped after @tauri-apps/api/mocks (mockIPC with shouldMockEvents), which does the same for one
 * window only.
 *
 * Written as a string: it runs in the page, not in Bun, and must not be bundled.
 */
export function tauriShim(label: string): string {
  return `(() => {
  const label = ${JSON.stringify(label)};
  const callbacks = new Map();
  const listeners = new Map();
  let nextId = 1;
  const transformCallback = (cb, once = false) => {
    const id = nextId++;
    callbacks.set(id, (data) => { if (once) callbacks.delete(id); return cb && cb(data); });
    return id;
  };
  const runCallback = (id, data) => { const cb = callbacks.get(id); if (cb) cb(data); };
  window.__e2eDeliver = (event, payload) => {
    for (const id of [...(listeners.get(event) || [])]) runCallback(id, { event, payload, id });
  };
  const invoke = async (cmd, args = {}) => {
    if (cmd === "plugin:event|listen") {
      if (!listeners.has(args.event)) listeners.set(args.event, []);
      listeners.get(args.event).push(args.handler);
      return args.handler;
    }
    if (cmd === "plugin:event|unlisten") {
      const list = listeners.get(args.event) || [];
      const i = list.indexOf(args.eventId);
      if (i !== -1) list.splice(i, 1);
      return null;
    }
    if (cmd === "plugin:event|emit" || cmd === "plugin:event|emit_to") {
      await window.__e2eEmit({ from: label, cmd, args: JSON.parse(JSON.stringify(args)) });
      return null;
    }
    const r = await window.__e2eInvoke({ from: label, cmd, args: JSON.parse(JSON.stringify(args ?? {})) });
    if (r && typeof r === "object" && "__e2eError" in r) throw r.__e2eError;
    return r === undefined ? null : r;
  };
  window.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback,
    unregisterCallback: (id) => callbacks.delete(id),
    runCallback,
    callbacks,
    convertFileSrc: (p) => p,
    metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
    plugins: {},
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event, id) => callbacks.delete(id) };
})();`;
}
