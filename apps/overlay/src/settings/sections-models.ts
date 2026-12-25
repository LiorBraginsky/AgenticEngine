import { button } from "../ui/ds.js";
import { choice, field, h, row, section, select, setting, textInput, yesNo, type Option } from "./dom.js";
import { TOOLS_WARNING } from "./provider-setup.js";
import { forgetTools, renameServer, setTools, toolsLocked } from "./my-models.js";
import { buildRef, needsEndpoint, parseRef } from "./refs.js";
import type { AgentChoice, EndpointProfile, EngineSettings, KeyState, Role, SettingsView } from "./types.js";
import { ROLES } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";
import { nameOf } from "./index-of-settings.js";

const AGENT_LABELS: Record<AgentChoice, string> = {
  default: "Engine default",
  llm: "Real model",
  mock: "Test agent",
};

const ROLE_LABELS: Record<Role, { title: string; hint: string }> = {
  brain: { title: "Conversation", hint: "Answers you and uses tools." },
  memory: { title: "Memory", hint: "Remembers in the background, if you turned that on. Uses the conversation model unless you pick another." },
  fast: { title: "Fast", hint: "Quick small jobs. Not used yet." },
};

export function assistantSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const agent = choice(
    "agent",
    nameOf("test-agent"),
    (Object.keys(AGENT_LABELS) as AgentChoice[]).map((a) => ({ value: a, label: AGENT_LABELS[a] })),
    draft.agent,
    (v) => cb.edit((d) => { d.agent = v; }),
  );
  const running = h("ul", { className: "running" }, [
    h("li", { text: `Running now: ${view.status.runningAgent === "mock" ? "offline test agent" : "real model"}` }),
    ...ROLES.map((role) => {
      const r = view.status.running[role];
      return h("li", { className: r.error ? "error" : "", text: `${ROLE_LABELS[role].title}: ${r.error ?? r.ref ?? "—"}` });
    }),
  ]);
  return section("assistant", "Developer", [row("test-agent", agent, "Works offline and calls no model. Engine default is the real model."), running]);
}

function roleRow(role: Role, view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const parts = parseRef(draft.models[role]);
  const endpoints = Object.keys(draft.endpoints);
  const providerOptions: Option[] = [
    { value: "", label: role === "memory" ? "Same as conversation" : "Engine default" },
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
  const { title, hint } = ROLE_LABELS[role];
  provider.setAttribute("aria-label", `${title}: provider`);
  const children: (Node | null)[] = [field(title, provider, hint)];
  if (parts) {
    const listId = `models-${role}`;
    const model = textInput(`model-${role}`, parts.model, (v) =>
      cb.edit((d) => { const cur = parseRef(d.models[role]) ?? parts; d.models[role] = buildRef({ ...cur, model: v }); }, false),
    );
    model.setAttribute("list", listId);
    model.setAttribute("aria-label", `${title}: model`);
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
      ep.setAttribute("aria-label", `${title}: server`);
      children.push(field("Server", ep, endpoints.length ? undefined : "Add a server below first."));
    }
  }
  return h("div", { className: "role", attrs: { "data-role": role } }, children);
}

export function modelsSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  return setting("role-models", section("models", nameOf("role-models"), [
    h("p", { className: "hint", text: "Engine uses one model for everything unless you pick one for a job here." }),
    ...ROLES.map((r) => roleRow(r, view, draft, cb)),
  ]));
}

function renameEndpoint(d: EngineSettings, from: string, to: string): string {
  if (from === to || to === "" || to in d.endpoints) return from;
  const next: EngineSettings["endpoints"] = {};
  for (const [k, v] of Object.entries(d.endpoints)) next[k === from ? to : k] = v;
  d.endpoints = next;
  renameServer(d, from, to);
  for (const role of ROLES) {
    const p = parseRef(d.models[role]);
    if (p && needsEndpoint(p.vendor) && p.endpoint === from) d.models[role] = buildRef({ ...p, endpoint: to });
  }
  return to;
}

export function endpointsSection(draft: EngineSettings, cb: Callbacks, opened = new Set<string>()): HTMLElement {
  const rows = Object.entries(draft.endpoints).map(([name, ep]) => {
    const nameInput = h("input", { attrs: { name: `endpoint-name-${name}`, type: "text" } });
    nameInput.value = name;
    nameInput.addEventListener("change", () => cb.edit((d) => {
      const to = renameEndpoint(d, name, nameInput.value.trim());
      if (opened.delete(name)) opened.add(to);
    }));
    const url = textInput(`endpoint-url-${name}`, ep.baseUrl, (v) =>
      cb.edit((d) => { const e = d.endpoints[name]; if (e) e.baseUrl = v; forgetTools(d, name); }, false),
    );
    const profile = choice<EndpointProfile>(
      `endpoint-profile-${name}`,
      "Server type",
      [{ value: "ollama", label: "Ollama" }, { value: "generic", label: "OpenAI-compatible" }],
      ep.profile,
      (v) => cb.edit((d) => { const e = d.endpoints[name]; if (e) e.profile = v; }),
    );
    const tools = yesNo(`endpoint-tools-${name}`, ep.tools === true, (on) => cb.edit((d) => setTools(d, name, on)));
    tools.disabled = toolsLocked(draft, name);
    if (tools.disabled) tools.title = "Pick a model on this server first.";
    const toolsRow = field("Tools", tools, "The model in use on this server can use tools.");
    const warning = ep.tools === true ? h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING }) : null;
    const remove = h("button", { className: "secondary", text: "Remove", attrs: { type: "button", "aria-label": `Remove ${name}` } });
    remove.addEventListener("click", () => cb.edit((d) => { delete d.endpoints[name]; forgetTools(d, name); }));
    const details = h("div", { className: "endpoint-details" }, [
      field("Name", h("span", { className: "row" }, [nameInput, remove])), field("Base URL", url), field("Server type", profile), toolsRow, warning,
    ]);
    const edit = button("Edit", { onClick: () => {
      if (!opened.delete(name)) opened.add(name);
      show(opened.has(name));
    } });
    edit.name = `endpoint-edit-${name}`;
    const show = (on: boolean): void => {
      details.hidden = !on;
      edit.textContent = on ? "Done" : "Edit";
      edit.setAttribute("aria-label", `${on ? "Done" : "Edit"}: ${name}`);
      edit.setAttribute("aria-expanded", String(on));
    };
    show(opened.has(name));
    return h("div", { className: "endpoint", attrs: { "data-endpoint": name } }, [field(name, edit, ep.baseUrl), details]);
  });
  const add = h("button", { className: "plain", text: "Add a server", attrs: { type: "button", name: "add-endpoint", "data-action": "add-endpoint" } });
  add.addEventListener("click", () =>
    cb.edit((d) => {
      let n = 1;
      while (`endpoint-${n}` in d.endpoints) n++;
      opened.add(`endpoint-${n}`);
      d.endpoints[`endpoint-${n}`] = { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" };
    }),
  );
  return setting("servers", section("endpoints", nameOf("servers"), [
    h("p", { className: "hint", text: "A server on this Mac (http://127.0.0.1) needs no key and costs nothing. Any other server needs https:// and a key." }),
    ...rows,
  ], add));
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
      h("span", { className: "field-label key-label", text: k.label }),
      h("span", { className: `key-state ${k.state}`, text: KEY_STATE_LABELS[k.state] }),
    ];
    if (view.keyEntry) {
      const input = h("input", { attrs: { type: "password", name: `key-${k.name}`, "aria-label": `${k.label} key`, autocomplete: "off", spellcheck: "false", placeholder: k.state === "present" ? "Replace key" : "Paste key" } });
      const store = h("button", { text: "Save key", attrs: { type: "button", "data-action": "store-key", "aria-label": `Save key: ${k.label}` } });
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
  return setting("api-keys", section("keys", "Keys", [
    h("p", {
      className: "hint",
      text: view.keyEntry
        ? "Keys go straight to the macOS Keychain, never to a file, and are used at once."
        : "Keys are stored in the macOS Keychain, never in files. Run the command in Terminal to add one, then restart the engine.",
    }),
    ...rows,
  ]));
}
