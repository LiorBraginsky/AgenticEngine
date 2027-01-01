import type { DropdownOption, Segment } from "../ui/index.js";
import { choice, field, h, row, section, select, setting, textInput } from "./dom.js";
import { buildRef, needsEndpoint, parseRef } from "./refs.js";
import type { AgentChoice, EndpointProfile, EngineSettings, Role, SettingsView } from "./types.js";
import { ROLES } from "./types.js";
import type { Callbacks } from "./ui-types.js";
import { nameOf } from "./index-of-settings.js";

const AGENT_LABELS: Record<AgentChoice, string> = {
  default: "Engine default",
  llm: "Real model",
  mock: "Test agent",
};

export const SERVER_TYPES: readonly Segment<EndpointProfile>[] = [{ value: "ollama", label: "Ollama" }, { value: "generic", label: "OpenAI-compatible" }];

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
  const providerOptions: DropdownOption[] = [
    { value: "", label: role === "memory" ? "Same as conversation" : "Engine default" },
    ...view.catalog.providers.map((p) => ({
      value: p.vendor,
      label: p.comingSoon ? `${p.label} (soon)` : p.label,
      disabled: p.comingSoon === true,
    })),
  ];
  const { title, hint } = ROLE_LABELS[role];
  const provider = select({
    label: `${title}: provider`,
    name: `provider-${role}`,
    options: providerOptions,
    value: parts?.vendor ?? "",
    onChange: (vendor) => cb.edit((d) => {
      if (vendor === "") {
        d.models[role] = null;
        return;
      }
      const entry = view.catalog.providers.find((p) => p.vendor === vendor);
      const keep = parts && parts.vendor === vendor ? parts.model : "";
      d.models[role] = buildRef({ vendor, model: keep || entry?.suggestedModels[0] || "", endpoint: endpoints[0] ?? "" });
    }),
  });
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
      const ep = select({
        label: `${title}: server`,
        name: `endpoint-${role}`,
        options: endpoints.map((e) => ({ value: e, label: e })),
        value: parts.endpoint,
        onChange: (v) => cb.edit((d) => { const cur = parseRef(d.models[role]) ?? parts; d.models[role] = buildRef({ ...cur, endpoint: v }); }),
      });
      children.push(field("Server", ep, endpoints.length ? undefined : "Add a server in Models first."));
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
