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
  const hears = (target, only) => only === undefined || !target || target.kind === "Any" || target.label === only;
  window.__e2eDeliver = (event, payload, only) => {
    for (const { id, target } of [...(listeners.get(event) || [])]) if (hears(target, only)) runCallback(id, { event, payload, id });
  };
  const invoke = async (cmd, args = {}) => {
    if (cmd === "plugin:event|listen") {
      if (!listeners.has(args.event)) listeners.set(args.event, []);
      listeners.get(args.event).push({ id: args.handler, target: args.target });
      return args.handler;
    }
    if (cmd === "plugin:event|unlisten") {
      const list = listeners.get(args.event) || [];
      const i = list.findIndex((l) => l.id === args.eventId);
      if (i !== -1) list.splice(i, 1);
      return null;
    }
    if (cmd === "plugin:event|emit" || cmd === "plugin:event|emit_to") {
      await window.__e2eEmit({ from: label, cmd, args: JSON.parse(JSON.stringify(args)) });
      return null;
    }
    const r = await window.__e2eInvoke({ from: label, cmd, args: JSON.parse(JSON.stringify(args ?? {})) });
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

export const UNPAINTED_ORB = `(() => {
  for (const gl of [WebGLRenderingContext, WebGL2RenderingContext]) {
    for (const draw of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) if (draw in gl.prototype) gl.prototype[draw] = () => {};
  }
})();`;
