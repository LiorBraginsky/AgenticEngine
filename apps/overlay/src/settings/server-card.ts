import { button, segments, textField } from "../ui/index.js";
import { block, field, h, keeper, put, setting, yesNo } from "./dom.js";
import { CUSTOM_ENDPOINT, isLoopbackUrl, TOOLS_WARNING } from "./custom-server.js";
import { forgetTools, renameServer, setTools, toolsLocked } from "./my-models.js";
import { buildRef, needsEndpoint, parseRef } from "./refs.js";
import { asServerName, serverNameProblem, serviceWithName } from "./server-name.js";
import { SERVER_TYPES } from "./sections-models.js";
import { ROLES, type EndpointProfile, type EngineSettings, type ProviderEntry } from "./types.js";
import type { Callbacks } from "./ui-types.js";

function renameEndpoint(d: EngineSettings, from: string, to: string): void {
  const next: EngineSettings["endpoints"] = {};
  for (const [k, v] of Object.entries(d.endpoints)) next[k === from ? to : k] = v;
  d.endpoints = next;
  renameServer(d, from, to);
  for (const role of ROLES) {
    const p = parseRef(d.models[role]);
    if (p && needsEndpoint(p.vendor) && p.endpoint === from) d.models[role] = buildRef({ ...p, endpoint: to });
  }
}

const KEY_NOTE = "A new name or address asks for the key again and leaves the old key in the Keychain. Remove deletes the key of the name and address shown here.";

export interface ServerCardDeps {
  edit: Callbacks["edit"];
  providers?(): readonly ProviderEntry[];
  onRename?(from: string, to: string): void;
  onRemove(name: string): void;
  isRemoving?(name: string): boolean;
}

export function takeOut(s: EngineSettings, name: string): void {
  delete s.endpoints[name];
  forgetTools(s, name);
  if (parseRef(s.models.fast)?.endpoint === name) s.models.fast = null;
}

interface Card {
  name: string;
  draw(draft: EngineSettings): HTMLElement | null;
}

export function createServerCard(deps: ServerCardDeps): (name: string, draft: EngineSettings) => HTMLElement | null {
  const cards = new Map<string, Card>();
  const onRename = (from: string, to: string): void => {
    const card = cards.get(from);
    if (card !== undefined) cards.set(to, card);
    deps.onRename?.(from, to);
  };
  return (name, draft) => {
    const card = cards.get(name) ?? oneServer(name, { ...deps, onRename });
    cards.set(name, card);
    card.name = name;
    return card.draw(draft);
  };
}

function oneServer(first: string, { edit, providers = () => [], onRename, onRemove, isRemoving }: ServerCardDeps): Card {
  const once = keeper();
  const body = h("div");
  const problem = h("span", { className: "error", attrs: { role: "status", "data-note": "name" } });
  const nameInput = textField({ name: "endpoint-name", value: first, attrs: { autocomplete: "off", spellcheck: "false" } });
  const remove = button("Remove", { kind: "danger", className: "secondary", attrs: { name: "endpoint-remove" }, onClick: () => onRemove(card.name) });
  const nameRow = field("Name", h("span", { className: "row" }, [nameInput, remove]));
  nameRow.querySelector(".field-text")?.append(problem);
  const address = textField({ name: "endpoint-url", value: "", onInput: (v) => {
    address.defaultValue = v;
    edit((d) => { const e = d.endpoints[card.name]; if (e) e.baseUrl = v; forgetTools(d, card.name); }, false);
  } });
  const addressRow = field("Server address", address);
  const say = (text: string): void => {
    problem.textContent = text;
    problem.hidden = text === "";
  };
  say("");

  nameInput.addEventListener("change", () => edit((d) => {
    const from = card.name;
    const to = asServerName(nameInput.value);
    const why = to === from ? undefined : serverNameProblem(to, d.endpoints, providers());
    say(why ?? "");
    nameInput.value = why === undefined ? to : from;
    if (to === from || why !== undefined) return;
    renameEndpoint(d, from, to);
    onRename?.(from, to);
  }));

  const typeRow = (profile: EndpointProfile): HTMLElement => once("type", profile, () => {
    const types = segments<EndpointProfile>("Server type", SERVER_TYPES, (v) => edit((d) => { const e = d.endpoints[card.name]; if (e) e.profile = v; }), "endpoint-profile");
    types.show(profile);
    return field("Server type", types.el);
  });

  const toolsRow = (isOn: boolean, isLocked: boolean): HTMLElement => once("tools", [isOn, isLocked], () => {
    const tools = yesNo("endpoint-tools", isOn, (on) => edit((d) => setTools(d, card.name, on)));
    tools.disabled = isLocked;
    if (isLocked) tools.title = "Pick a model on this server first.";
    return field("Tools", tools, "The model in use can use tools");
  });

  function nameControls(name: string): void {
    for (const el of body.querySelectorAll("[name^=endpoint-]")) {
      const of = el.getAttribute("name")?.split("-")[1] ?? "";
      if (el.getAttribute("name") !== `endpoint-${of}-${name}`) el.setAttribute("name", `endpoint-${of}-${name}`);
    }
    if (body.dataset["endpoint"] === name) return;
    body.dataset["endpoint"] = name;
    remove.setAttribute("aria-label", `Remove ${name}`);
    nameInput.value = nameInput.defaultValue = name;
  }

  const clash = (name: string, { baseUrl }: EngineSettings["endpoints"][string]): string | undefined =>
    isLoopbackUrl(baseUrl) || providers().some((p) => p.endpoint?.name === name && p.endpoint.baseUrl === baseUrl) ? undefined : serviceWithName(name, providers());

  const box = setting("services", block("Server", [body]));
  const card: Card = {
    name: first,
    draw(draft) {
      const { name } = card;
      const ep = draft.endpoints[name];
      if (ep === undefined) return null;
      const isInForm = name === CUSTOM_ENDPOINT;
      if (!box.isConnected) say("");
      if (address.value !== ep.baseUrl) address.value = address.defaultValue = ep.baseUrl;
      const service = clash(name, ep);
      put(body, [
        nameRow,
        isInForm ? null : addressRow,
        typeRow(ep.profile),
        isInForm ? null : toolsRow(ep.tools === true, toolsLocked(draft, name)),
        isInForm || ep.tools !== true ? null : once("warning", "", () => h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING })),
        service === undefined ? null : once("clash", [name, service], () => h("p", { className: "warn", attrs: { "data-note": "clash" }, text: `${service} uses the name ${name}. Rename this server to add its key.` })),
        service !== undefined || isLoopbackUrl(ep.baseUrl) ? null : once("key-note", "", () => h("p", { className: "hint", attrs: { "data-note": "key-stays" }, text: KEY_NOTE })),
      ].filter((n) => n !== null));
      nameControls(name);
      const isBusy = isRemoving?.(name) === true;
      remove.disabled = isBusy;
      remove.textContent = isBusy ? "Removing…" : "Remove";
      return box;
    },
  };
  return card;
}
