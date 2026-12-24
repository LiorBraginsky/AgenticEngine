import { field, h, section, select, textInput, type Option } from "./dom.js";
import { TOOLS_WARNING } from "./provider-setup.js";
import { forgetTools, renameServer, setTools, toolsLocked } from "./my-models.js";
import { buildRef, needsEndpoint, parseRef } from "./refs.js";
import type { AgentChoice, EndpointProfile, EngineSettings, KeyState, Role, SettingsView } from "./types.js";
import { ROLES } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

const AGENT_LABELS: Record<AgentChoice, string> = {
  default: "Engine default (the real model)",
  llm: "Real model (the brain role below)",
  mock: "Offline test agent (no model calls)",
};

const ROLE_LABELS: Record<Role, { title: string; hint: string }> = {
  brain: { title: "Brain", hint: "Answers you and uses tools." },
  memory: { title: "Memory", hint: "Remembers in the background, if you turned that on. Uses the Brain unless you pick another." },
  fast: { title: "Fast", hint: "Quick small jobs. Not used yet." },
};

export function assistantSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const agent = select(
    "agent",
    (Object.keys(AGENT_LABELS) as AgentChoice[]).map((a) => ({ value: a, label: AGENT_LABELS[a] })),
    draft.agent,
    (v) => cb.edit((d) => { d.agent = v as AgentChoice; }),
  );
  const running = h("ul", { className: "running" }, [
    h("li", { text: `Running now: ${view.status.runningAgent === "mock" ? "offline test agent" : "real model"}` }),
    ...ROLES.map((role) => {
      const r = view.status.running[role];
      return h("li", { className: r.error ? "error" : "", text: `${ROLE_LABELS[role].title}: ${r.error ?? r.ref ?? "—"}` });
    }),
  ]);
  return section("assistant", "Developer", [field("Who answers", agent, "The offline test agent makes no model calls."), running]);
}

function roleRow(role: Role, view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const parts = parseRef(draft.models[role]);
  const endpoints = Object.keys(draft.endpoints);
  const providerOptions: Option[] = [
    { value: "", label: role === "memory" ? "Same as Brain" : "Engine default" },
    ...view.catalog.providers.map((p) => ({
      value: p.vendor,
      label: p.comingSoon ? `${p.label} (soon)` : p.label,
      disabled: p.comingSoon === true,
    })),
  ];
  const provider = select(`provider-${role}`, providerOptions, parts?.vendor ?? "", (vendor) =>
    cb.edit((d) => {
      if (vendor === "") {
        d.models[role] = null;
        return;
      }
      const entry = view.catalog.providers.find((p) => p.vendor === vendor);
      const keep = parts && parts.vendor === vendor ? parts.model : "";
      d.models[role] = buildRef({ vendor, model: keep || entry?.suggestedModels[0] || "", endpoint: endpoints[0] ?? "" });
    }),
  );
  const children: (Node | null)[] = [field("Provider", provider)];
  if (parts) {
    const listId = `models-${role}`;
    const model = textInput(`model-${role}`, parts.model, (v) =>
      cb.edit((d) => { const cur = parseRef(d.models[role]) ?? parts; d.models[role] = buildRef({ ...cur, model: v }); }, false),
    );
    model.setAttribute("list", listId);
    const suggestions = view.catalog.providers.find((p) => p.vendor === parts.vendor)?.suggestedModels ?? [];
    const datalist = h("datalist", { attrs: { id: listId } }, suggestions.map((m) => {
      const o = h("option");
      o.value = m;
      return o;
    }));
    children.push(field("Model", model), datalist);
    if (needsEndpoint(parts.vendor)) {
      const ep = select(
        `endpoint-${role}`,
        endpoints.map((e) => ({ value: e, label: e })),
        parts.endpoint,
        (v) => cb.edit((d) => { const cur = parseRef(d.models[role]) ?? parts; d.models[role] = buildRef({ ...cur, endpoint: v }); }),
      );
      children.push(field("Endpoint", ep, endpoints.length ? undefined : "Add an endpoint below first."));
    }
  }
  return h("div", { className: "role", attrs: { "data-role": role } }, [
    h("h3", { text: ROLE_LABELS[role].title }),
    h("p", { className: "hint", text: ROLE_LABELS[role].hint }),
    ...children,
  ]);
}

export function modelsSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  return section("models", "Model per role", [
    h("p", { className: "hint", text: "Engine uses one model for everything unless you pick one for a role here." }),
    ...ROLES.map((r) => roleRow(r, view, draft, cb)),
  ]);
}

function renameEndpoint(d: EngineSettings, from: string, to: string): void {
  if (from === to || to === "" || to in d.endpoints) return;
  const next: EngineSettings["endpoints"] = {};
  for (const [k, v] of Object.entries(d.endpoints)) next[k === from ? to : k] = v;
  d.endpoints = next;
  renameServer(d, from, to);
  for (const role of ROLES) {
    const p = parseRef(d.models[role]);
    if (p && needsEndpoint(p.vendor) && p.endpoint === from) d.models[role] = buildRef({ ...p, endpoint: to });
  }
}

export function endpointsSection(draft: EngineSettings, cb: Callbacks): HTMLElement {
  const rows = Object.entries(draft.endpoints).map(([name, ep]) => {
    const nameInput = h("input", { attrs: { name: `endpoint-name-${name}`, type: "text" } });
    nameInput.value = name;
    nameInput.addEventListener("change", () => cb.edit((d) => renameEndpoint(d, name, nameInput.value.trim())));
    const url = textInput(`endpoint-url-${name}`, ep.baseUrl, (v) =>
      cb.edit((d) => { const e = d.endpoints[name]; if (e) e.baseUrl = v; forgetTools(d, name); }, false),
    );
    const profile = select(
      `endpoint-profile-${name}`,
      [{ value: "ollama", label: "Ollama" }, { value: "generic", label: "Generic (OpenAI-compatible)" }],
      ep.profile,
      (v) => cb.edit((d) => { const e = d.endpoints[name]; if (e) e.profile = v as EndpointProfile; }),
    );
    const tools = h("input", { attrs: { type: "checkbox", name: `endpoint-tools-${name}` } });
    tools.checked = ep.tools === true;
    tools.disabled = toolsLocked(draft, name);
    if (tools.disabled) tools.title = "Pick a model on this server first.";
    tools.addEventListener("change", () => cb.edit((d) => setTools(d, name, tools.checked)));
    const toolsRow = h("label", { className: "check" }, [tools, h("span", { text: "The model in use on this server can use tools" })]);
    const warning = ep.tools === true ? h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING }) : null;
    const remove = h("button", { className: "secondary", text: "Remove", attrs: { type: "button" } });
    remove.addEventListener("click", () => cb.edit((d) => { delete d.endpoints[name]; forgetTools(d, name); }));
    return h("div", { className: "endpoint", attrs: { "data-endpoint": name } }, [
      field("Name", nameInput), field("Base URL", url), field("Server type", profile), toolsRow, warning, remove,
    ]);
  });
  const add = h("button", { className: "secondary", text: "Add endpoint", attrs: { type: "button", "data-action": "add-endpoint" } });
  add.addEventListener("click", () =>
    cb.edit((d) => {
      let n = 1;
      while (`endpoint-${n}` in d.endpoints) n++;
      d.endpoints[`endpoint-${n}`] = { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" };
    }),
  );
  return section("endpoints", "Custom model servers", [
    h("p", { className: "hint", text: "A server on this Mac (http://127.0.0.1) needs no key and costs nothing. Any other server needs https:// and a key." }),
    ...rows,
    add,
  ]);
}

const KEY_STATE_LABELS: Record<KeyState, string> = {
  present: "✓ Saved",
  missing: "Missing",
  denied: "Keychain denied access",
  unavailable: "Keychain unavailable",
};

export function keysSection(view: SettingsView, ui: UiState, cb: Callbacks): HTMLElement {
  const rows = view.status.keys.map((k) => {
    const children: (Node | null)[] = [
      h("span", { className: "key-label", text: k.label }),
      h("span", { className: `key-state ${k.state}`, text: KEY_STATE_LABELS[k.state] }),
    ];
    if (view.keyEntry) {
      const input = h("input", { attrs: { type: "password", name: `key-${k.name}`, autocomplete: "off", spellcheck: "false", placeholder: k.state === "present" ? "Replace key" : "Paste key" } });
      const store = h("button", { text: "Save key", attrs: { type: "button", "data-action": "store-key" } });
      const submit = (): void => {
        const v = input.value.trim();
        input.value = "";
        if (v) cb.storeKey(k.name, k.provider, v);
      };
      store.addEventListener("click", submit);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
      children.push(h("div", { className: "key-entry" }, [input, store]));
      const note = ui.keyNotes[k.name];
      if (note) children.push(h("p", { className: "hint key-note", text: note }));
    } else if (k.state !== "present") {
      const copy = h("button", { className: "secondary", text: "Copy", attrs: { type: "button" } });
      copy.addEventListener("click", () => cb.copy(k.setCommand));
      children.push(h("div", { className: "key-fix" }, [h("code", { text: k.setCommand }), copy]));
    }
    return h("div", { className: "key", attrs: { "data-key": k.name } }, children);
  });
  return section("keys", "Keys", [
    h("p", {
      className: "hint",
      text: view.keyEntry
        ? "Keys go straight to the macOS Keychain, never to a file, and are used at once."
        : "Keys are stored in the macOS Keychain, never in files. Run the command in Terminal to add one, then restart the engine.",
    }),
    ...rows,
  ]);
}
