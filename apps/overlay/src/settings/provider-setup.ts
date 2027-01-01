import { mountEngineModelsPanel, type EngineModelsPanel } from "./engine-models-panel.js";
import { addressOf, addServer, checkOf, listOf, SERVER_TAKEN, serverOf } from "./setup-servers.js";
import { fetchServiceModels, remoteModelPicker, type KeyTrouble, type ServiceModels } from "./remote-models.js";
import { ENGINE_LOCAL_SERVER, findLocalModels, localModelPicker, localProblem, USABLE_MODEL_ID, type LocalFound } from "./local-servers.js";
import { isChosen, modelUnchosen, setServer, useModels } from "./my-models.js";
import { failure, modelInUse, nameInUse, notStored, suggestedModels } from "./setup-models.js";
import { loadSettings, storeKey, updateSettings, type SettingsApiDeps } from "./api.js";
import { accountOf, refusedText, savedNotice, typedNotice } from "./data-notice.js";
import { h } from "./dom.js";
import { setupFields, type SetupButton } from "./setup-fields.js";
import { icon } from "../ui/index.js";
import { CUSTOM_ENDPOINT, customServerForm, isLoopbackUrl, type CustomForm } from "./custom-server.js";
import type { EngineSettings, LocalServerEntry, ProviderEntry, SettingsView } from "./types.js";
import { background } from "../lifecycle/background.js";

export type SetupChoice = string;
export { CUSTOM_ENDPOINT } from "./custom-server.js";

export interface SetupResult {
  choice: SetupChoice;
  brain: string | null;
  restartRequired: boolean;
}

export interface ProviderSetupDeps {
  api: SettingsApiDeps;
  onDone?: (r: SetupResult) => void;
  onRender?: () => void;
  embedded?: boolean;
  onScreen?: () => void;
  onView?: (view: SettingsView) => void;
  onKeyChanged?: (provider: string) => void;
  offersDownloads?: () => boolean;
}

export interface SetupOption {
  choice: SetupChoice;
  name: string;
  note: string;
  disabled: boolean;
  inUse: boolean;
  logo?: string;
  ways?: readonly SetupWay[];
}

export type SetupWay = Omit<SetupOption, "logo" | "ways">;

const OPTION_TEXT: Record<string, { name: string; note: string }> = {
  local: { name: "On this Mac", note: "Free · private" },
  chatgpt: { name: "ChatGPT", note: "Subscription or API key" },
  anthropic: { name: "Claude", note: "API key" },
  custom: { name: "Other…", note: "Any OpenAI-compatible server" },
};

export function setupOptions(view: SettingsView | null): SetupOption[] {
  const signIn = view?.catalog.providers.find((p) => p.connection === "sign-in");
  const keyed = (choice: SetupChoice): ProviderEntry | undefined => view?.catalog.providers.find((p) => p.keyProvider === choice);
  const current = usedChoice(view);
  const soon = !signIn || signIn.comingSoon === true;
  const ways: SetupWay[] = [
    { choice: "chatgpt", name: "Subscription", note: !soon ? "Sign in with your ChatGPT plan" : current === "chatgpt" ? "Your ChatGPT plan" : "Soon", disabled: soon, inUse: current === "chatgpt" },
    { choice: "openai", name: "API key", note: "Pay per use with a key from OpenAI", disabled: false, inUse: current === "openai" },
  ];
  const fixed = (choice: SetupChoice, logo?: string, inside?: readonly SetupWay[]): SetupOption => ({
    choice, name: OPTION_TEXT[choice]?.name ?? choice, note: OPTION_TEXT[choice]?.note ?? "", disabled: false,
    inUse: inside?.some((w) => w.inUse) ?? current === choice, ...(logo !== undefined ? { logo } : {}), ...(inside !== undefined ? { ways: inside } : {}),
  });
  const more = otherKeyProviders(view).map((p) => ({ choice: p.keyProvider, name: p.name ?? p.label, note: "API key", disabled: false, inUse: current === p.keyProvider, ...(p.logo !== undefined ? { logo: p.logo } : {}) }));
  return [fixed("anthropic", keyed("anthropic")?.logo), fixed("chatgpt", signIn?.logo ?? keyed("openai")?.logo, ways), ...more, fixed("local"), fixed(CUSTOM_ENDPOINT)];
}

export function optionFor(view: SettingsView | null, choice: SetupChoice | null | undefined): SetupOption | undefined {
  return setupOptions(view).find((o) => o.choice === choice || o.ways?.some((w) => w.choice === choice) === true);
}

function usedChoice(view: SettingsView | null): SetupChoice | null {
  if (view === null || modelUnchosen(view)) return null;
  const current = currentChoice(view.settings, view.catalog.providers, view.catalog.localServers);
  return view.status.keys.some((k) => k.provider === current && k.state === "missing") ? null : current;
}

const FIXED_CHOICES: readonly string[] = ["local", "chatgpt", "anthropic", "openai"];

function otherKeyProviders(view: SettingsView | null): (ProviderEntry & { keyProvider: string })[] {
  return (view?.catalog.providers ?? []).filter(
    (p): p is ProviderEntry & { keyProvider: string } =>
      p.connection === "api-key" && p.keyProvider !== undefined && p.comingSoon !== true && !FIXED_CHOICES.includes(p.keyProvider),
  );
}

export interface ProviderSetup {
  reset(): void;
  back(): boolean;
  open(choice: SetupChoice): boolean;
  screen(): ScreenKind;
  submit(): boolean;
  canSubmit(): boolean;
  busy(): boolean;
  unchecked(): SetupChoice | null;
  troubleOf(choice: SetupChoice): KeyTrouble["kind"] | undefined;
  modelName(): string;
  refresh(): void;
  see(view: SettingsView): void;
  destroy(): void;
}

export const LOCAL_ENDPOINT = "ollama";
export function localServersOf(view: SettingsView | null): readonly LocalServerEntry[] {
  return view?.catalog.localServers ?? [{ name: LOCAL_ENDPOINT, label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" }];
}
export const LOCAL_SUGGESTED_PULL = "ollama pull gemma4:e4b";
export const CHATGPT_SIGN_IN = "bun run --cwd apps/daemon chatgpt-sign-in";

export function currentChoice(s: Pick<EngineSettings, "agent" | "models">, providers: readonly ProviderEntry[] = [], local: readonly LocalServerEntry[] = []): SetupChoice | null {
  if (s.agent === "mock") return null;
  const brain = s.models.brain;
  if (brain === null) return "anthropic";
  const vendor = brain.slice(0, brain.indexOf(":"));
  if (vendor === "openai-compat") {
    const server = brain.slice(brain.lastIndexOf("@") + 1);
    if (server === LOCAL_ENDPOINT || local.some((l) => l.name === server)) return "local";
    if (server === CUSTOM_ENDPOINT) return CUSTOM_ENDPOINT;
    return providers.find((p) => p.connection === "api-key" && p.endpoint?.name === server)?.keyProvider ?? null;
  }
  if (vendor === "anthropic" || vendor === "openai" || vendor === "chatgpt") return vendor;
  return providers.find((p) => p.connection === "api-key" && p.endpoint === undefined && p.vendor === vendor)?.keyProvider ?? null;
}

function chevron(on: boolean): SVGSVGElement {
  const i = icon(on ? "check" : "back", 15);
  i.classList.add(on ? "qs-check" : "qs-chev");
  return i;
}

type Screen =
  | { kind: "choose" }
  | { kind: "ways"; choice: SetupChoice }
  | { kind: "local-checking" }
  | { kind: "local"; found: LocalFound[]; error?: string; selected?: string }
  | { kind: "key"; vendor: string; error?: string }
  | { kind: "sign-in" }
  | { kind: "custom"; form?: CustomForm; error?: string }
  | { kind: "working"; text: string }
  | { kind: "done"; result: SetupResult }
  | ServiceModels & { kind: "remote"; vendor: string; whole: boolean; error?: string; selected?: string; tools?: boolean }
  | { kind: "error"; text: string; retry?: () => void };
export type ScreenKind = Screen["kind"];

export function rolesFor(choice: SetupChoice, providers: readonly ProviderEntry[], localModel?: string, localServer = LOCAL_ENDPOINT): EngineSettings["models"] {
  if (choice === "local" || choice === CUSTOM_ENDPOINT) {
    const ref = `openai-compat:${localModel ?? ""}@${choice === "local" ? localServer : CUSTOM_ENDPOINT}`;
    return { brain: ref, fast: ref, memory: null };
  }
  const provider = providers.find((p) => (p.keyProvider ?? p.vendor) === choice);
  if (choice === "anthropic" && (localModel === undefined || localModel === provider?.suggestedModels[0])) return { brain: null, fast: null, memory: null };
  const first = localModel ?? provider?.suggestedModels[0];
  const ref = provider && first ? `${provider.vendor}:${first}${provider.endpoint ? `@${provider.endpoint.name}` : ""}` : null;
  return { brain: ref, fast: ref, memory: null };
}

const modelOn = (ref: string | null | undefined, server: string): string => (ref?.startsWith("openai-compat:") === true && ref.endsWith(`@${server}`) ? ref.slice(14, ref.lastIndexOf("@")) : "");
const VENDOR_LABEL: Record<string, string> = { anthropic: "Claude (Anthropic)", openai: "ChatGPT", chatgpt: "ChatGPT (your plan)", custom: "your server" };
const KEY_HINT: Record<string, string> = {
  anthropic: "Create a key at console.anthropic.com → API keys. It is stored in your macOS Keychain, never in a file.",
  openai: "Create a key at platform.openai.com → API keys. It is stored in your macOS Keychain, never in a file.",
};

export function mountProviderSetup(el: HTMLElement, deps: ProviderSetupDeps): ProviderSetup {
  const fields = setupFields(deps.embedded === true);
  let screen: Screen = { kind: "choose" };
  let destroyed = false;
  let view: SettingsView | null = null;
  let run = 0;
  let busy = false;
  let engineModels: EngineModelsPanel | null = null;
  let main: (() => void) | null = null;
  let inside: SetupChoice | null = null;
  let unchecked: SetupChoice | null = null;
  let troubled: { choice: SetupChoice; kind: KeyTrouble["kind"] } | null = null;
  const names = new Map<string, string>();
  const setView = (v: SettingsView): void => {
    view = v;
    deps.onView?.(v);
  };

  const go = (s: Screen): void => {
    if (destroyed) return;
    if (s.kind === "choose" || s.kind === "done") inside = null;
    else if (s.kind === "ways") inside = s.choice;
    screen = s;
    draw();
  };

  const button = (text: string, onClick: () => void, kind: SetupButton["kind"] = "primary", attrs: Record<string, string> = {}): HTMLButtonElement => fields.button(text, { kind, onClick, attrs });

  function mainButton(text: string, onClick: () => void, action: string, kind: "primary" | "connect" = "primary"): HTMLButtonElement | null {
    main = onClick;
    return deps.embedded === true ? null : button(text, onClick, kind, { "data-action": action });
  }
  const row = (nodes: readonly (Node | null)[]): HTMLElement | null => (nodes.some((n) => n !== null) ? h("div", { className: "row" }, [...nodes]) : null);
  const idle = (mine: number): void => {
    if (mine !== run || !busy) return;
    busy = false;
    deps.onScreen?.();
  };
  const present = (nodes: readonly (Node | null)[]): Node[] => nodes.filter((n): n is Node => n !== null);

  async function apply(choice: SetupChoice, localModel?: string, localServer?: string, tools?: boolean): Promise<void> {
    const mine = ++run;
    busy = true;
    const from = screen;
    const fail = (text: string): void => {
      busy = false;
      if (from.kind === "local") return go({ ...from, error: text, selected: `${localModel ?? ""}@${localServer ?? ""}` });
      if (from.kind === "remote") return go({ ...from, error: text, ...(localModel !== undefined ? { selected: localModel } : {}), ...(tools !== undefined ? { tools } : {}) });
      go({ kind: "error", text, retry: () => background(apply(choice, localModel, localServer, tools), "settings/provider-setup") });
    };
    try {
      go({ kind: "working", text: "Saving…" });
      let models: EngineSettings["models"] | undefined;
      let noModel = false;
      let refused: string | undefined;
      const saved = await updateSettings(deps.api, (latest) => {
        if (mine === run) setView(latest);
        models = rolesFor(choice, latest.catalog.providers, localModel, localServer);
        noModel = choice !== "anthropic" && models.brain === null;
        if (noModel || mine !== run) return null;
        const next: EngineSettings = structuredClone(latest.settings);
        const local = choice === "local" && localServer !== undefined && !Object.hasOwn(next.endpoints, localServer) ? localServersOf(latest).find((l) => l.name === localServer) : undefined;
        const server = serverOf(choice, latest) ?? local;
        refused = addServer(next, server) ? undefined : SERVER_TAKEN;
        if (refused !== undefined) return null;
        const ep = next.endpoints[server?.name ?? (choice === CUSTOM_ENDPOINT ? CUSTOM_ENDPOINT : "")];
        if (ep !== undefined && tools !== undefined) ep.tools = tools;
        next.agent = "llm";
        refused = useModels(next, deps.embedded === true ? models : { ...models, memory: next.models.memory }, latest, names);
        return refused === undefined ? next : null;
      });
      if (mine !== run) return;
      if (refused !== undefined) return fail(refused);
      if (noModel) return fail("The engine offers no model for this choice. Pick one in General → Advanced → A model for each job.");
      if (saved.kind === "ok") setView(saved.view);
      if (saved.kind === "invalid") return fail(saved.issues.join("; "));
      if (saved.kind === "conflict") return fail("Settings kept changing elsewhere. Try again.");
      if (saved.kind !== "ok" || models === undefined) return fail("Engine unreachable — is it running?");
      busy = false;
      const result: SetupResult = { choice, brain: models.brain, restartRequired: saved.view.status.restartRequired };
      go({ kind: "done", result });
      deps.onDone?.(result);
    } finally {
      idle(mine);
    }
  }

  async function checkLocal(): Promise<void> {
    const mine = ++run;
    go({ kind: "local-checking" });
    engineModels ??= mountEngineModelsPanel({ api: deps.api, fields, onInstalled: () => { if (!busy && screen.kind.startsWith("local")) background(checkLocal(), "settings/provider-setup"); }, ...(deps.onRender ? { onResize: deps.onRender } : {}) });
    engineModels.refresh();
    const found = await findLocalModels(deps.api, localServersOf(view));
    if (mine === run) go({ kind: "local", found });
  }

  async function saveKey(vendor: string, input: HTMLInputElement): Promise<void> {
    const value = input.value.trim();
    input.value = "";
    if (!value) return go({ kind: "key", vendor, error: "Paste a key first." });
    const address = view === null ? undefined : addressOf(vendor, view);
    const mine = ++run;
    const hadModel = view !== null && isChosen(view);
    busy = true;
    go({ kind: "working", text: "Storing the key in the Keychain…" });
    let r: Awaited<ReturnType<typeof storeKey>>;
    try {
      if (view && serverOf(vendor, view) !== undefined) {
        let taken = false;
        const added = await updateSettings(deps.api, (latest) => {
          const next: EngineSettings = structuredClone(latest.settings);
          taken = !addServer(next, serverOf(vendor, latest));
          return taken || JSON.stringify(next.endpoints) === JSON.stringify(latest.settings.endpoints) ? null : next;
        });
        if (mine !== run) return;
        if (taken) return go({ kind: "error", text: SERVER_TAKEN });
        if (added.kind === "ok") setView(added.view);
        else if (added.kind !== "unchanged") return go({ kind: "key", vendor, error: "Engine unreachable — is it running?" });
      }
      r = await storeKey(deps.api, vendor, value, address);
      if (r.kind !== "not-stored") deps.onKeyChanged?.(vendor);
    } finally {
      idle(mine);
    }
    if (mine !== run) return;
    if (r.kind !== "ok") return go({ kind: "key", vendor, error: notStored(r) });
    setView(r.view);
    await useVendor(vendor, deps.embedded !== true && hadModel);
  }

  function connected(vendor: string): void {
    go({ kind: "choose" });
    deps.onDone?.({ choice: vendor, brain: view?.settings.models.brain ?? null, restartRequired: false });
  }

  async function useVendor(vendor: string, keepsModel = false): Promise<void> {
    const list = view !== null ? listOf(vendor, view) : undefined;
    const check = view !== null ? checkOf(vendor, view) : undefined;
    const mine = ++run;
    let listed: ServiceModels | null = null;
    if (check !== undefined) {
      go({ kind: "working", text: list === undefined ? "Checking the key…" : "Getting the list of models…" });
      listed = await fetchServiceModels(deps.api, check);
      if (mine !== run) return;
    }
    unchecked = check !== undefined && listed === null ? vendor : null;
    troubled = listed?.trouble === undefined ? null : { choice: vendor, kind: listed.trouble.kind };
    if (listed?.trouble?.kind === "key_refused") return go({ kind: "key", vendor, error: refusedText(accountOf(view, vendor)?.company ?? labelOf(vendor), listed.trouble, "here") });
    if (keepsModel) return connected(vendor);
    const short = suggestedModels(view, vendor);
    const models = listed?.models ?? [];
    const first = short.find((m) => models.length === 0 || models.some((l) => l.id === m.id));
    if (deps.embedded !== true && first !== undefined) return apply(vendor, first.id);
    if (list !== undefined && listed !== null && models.length > 0) return go({ kind: "remote", vendor, ...listed, whole: true });
    if (deps.embedded !== true) return optionFor(view, vendor) === undefined ? connected(vendor) : apply(vendor);
    if (short.length === 0) return apply(vendor);
    go({ kind: "remote", vendor, models: short, retention: listed?.retention, trouble: listed?.trouble, whole: list === undefined });
  }

  const modelOf = (vendor: string): string | undefined => (usedChoice(view) === vendor ? modelInUse(view, vendor) : undefined);

  function remoteScreen(s: Extract<Screen, { kind: "remote" }>): Node[] {
    const { vendor } = s;
    for (const m of s.models) names.set(m.id, m.name);
    const server = view !== null ? serverOf(vendor, view) : undefined;
    const now = modelOf(vendor);
    const tools = server === undefined ? undefined : (s.tools ?? (s.models.some((m) => m.id === now) && view?.settings.endpoints[server.name]?.tools === true));
    const picker = remoteModelPicker({
      fields,
      models: s.models,
      suggested: suggestedModels(view, vendor).map((m) => m.id),
      selected: s.selected ?? now,
      inUse: now,
      tools,
      hint: !s.whole ? "The full list of models didn't load, so here are the suggested ones." : view !== null && listOf(vendor, view) !== undefined ? `Prices are per 1M tokens, as ${labelOf(vendor)} lists them.` : "You can change it any time in Settings.",
      ...(deps.onRender ? { onResize: deps.onRender } : {}),
    });
    const use = (): void => {
      const p = picker.picked();
      background(apply(vendor, p.model, undefined, p.tools), "settings/provider-setup");
    };
    return present([
      ...picker.nodes,
      deps.embedded === true ? savedNotice(view, vendor, s, deps.api) : null,
      failure(s.error),
      row([mainButton("Use this model", use, "use-remote")]),
      deps.embedded === true ? button("Use a different key", () => go({ kind: "key", vendor }), "link", { "data-action": "replace-key" }) : null,
    ]);
  }

  async function saveCustom(form: CustomForm, keyInput: HTMLInputElement): Promise<void> {
    const key = keyInput.value.trim();
    keyInput.value = "";
    const again = (error: string): void => go({ kind: "custom", form, error });
    if (form.baseUrl === "") return again("Type the server's address.");
    if (!USABLE_MODEL_ID.test(form.model)) return again("Type the model's id as the server names it (letters, digits and . _ / : -).");
    const hasKey = saved(`compat:${CUSTOM_ENDPOINT}`) && view?.settings.endpoints[CUSTOM_ENDPOINT]?.baseUrl === form.baseUrl;
    if (key === "" && !hasKey && !isLoopbackUrl(form.baseUrl)) return again("A server outside this Mac needs a key.");
    const mine = ++run;
    busy = true;
    try {
      go({ kind: "working", text: "Saving the server…" });
      const added = await updateSettings(deps.api, (latest) => {
        const next: EngineSettings = structuredClone(latest.settings);
        setServer(next, latest, CUSTOM_ENDPOINT, { baseUrl: form.baseUrl, profile: "generic", tools: form.tools });
        return JSON.stringify(next.endpoints) === JSON.stringify(latest.settings.endpoints) ? null : next;
      });
      if (mine !== run) return;
      if (added.kind === "invalid") return again(added.issues.join("; "));
      if (added.kind !== "ok" && added.kind !== "unchanged") return again("Engine unreachable — is it running?");
      if (added.kind === "ok") setView(added.view);
      if (key !== "") {
        go({ kind: "working", text: "Storing the key in the Keychain…" });
        const r = await storeKey(deps.api, `compat:${CUSTOM_ENDPOINT}`, key, form.baseUrl);
        if (mine !== run) return;
        if (r.kind !== "ok") return again(r.kind === "not-stored" ? r.detail : r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable — is it running?");
      }
    } finally {
      idle(mine);
    }
    await apply(CUSTOM_ENDPOINT, form.model, undefined, form.tools);
  }

  function choices(list: readonly SetupWay[]): HTMLElement {
    return h("div", { className: "qs-choices" }, list.map((o) => {
      const b = h("button", { className: "qs-choice", attrs: { type: "button", "data-choice": o.choice } }, [
        h("span", { className: "qs-choice-text" }, [
          h("span", { className: "qs-choice-title", text: o.name }),
          h("span", { className: "hint", text: o.note }),
        ]),
        o.inUse ? h("span", { className: "qs-choice-now", text: "In use" }) : null,
        chevron(o.inUse),
      ]);
      if (o.inUse) b.setAttribute("aria-current", "true");
      b.disabled = o.disabled;
      b.addEventListener("click", () => enter(o.choice, screen.kind === "ways"));
      return b;
    }));
  }

  function enter(choice: SetupChoice, way: boolean): boolean {
    const option = optionFor(view, choice);
    const found = way ? (option?.ways?.find((w) => w.choice === choice) ?? option) : option;
    const isKnown = found === undefined ? way && view?.status.keys.some((k) => k.provider === choice) === true : !found.disabled;
    if (busy || destroyed || !isKnown) return false;
    if (choice === "local") background(checkLocal(), "settings/provider-setup");
    else {
      run++;
      if (choice === CUSTOM_ENDPOINT) go({ kind: "custom" });
      else if (!way && option?.ways !== undefined && choice === option.choice) go({ kind: "ways", choice });
      else if (choice === "chatgpt") go({ kind: "sign-in" });
      else if (deps.embedded === true && saved(choice)) background(useVendor(choice), "settings/provider-setup");
      else go({ kind: "key", vendor: choice });
    }
    return true;
  }

  function localScreen(all: LocalFound[], error?: string, selected?: string): Node[] {
    const again = button("Check again", () => background(checkLocal(), "settings/provider-setup"), "normal", { "data-action": "recheck" });
    const panel = deps.offersDownloads?.() === false ? null : (engineModels?.el ?? null);
    const retry = (text: string, extra: Node | null = null): Node[] =>
      present([h("p", { className: "warn", attrs: { "data-note": "local" }, text }), extra, h("div", { className: "row" }, [again]), panel]);
    const engineEmpty = all.some((f) => f.server.name === ENGINE_LOCAL_SERVER && !(f.result.reachable && f.result.models.length > 0));
    const found = engineEmpty ? all.filter((f) => f.server.name !== ENGINE_LOCAL_SERVER) : all;
    const only = found.length === 1 ? found[0]?.result : undefined;
    if (only?.reachable === true && only.models.length === 0 && only.skipped > 0) return retry("Ollama's models have names Engine can't use. Pick a model in General → Advanced → A model for each job.");
    const problem = localProblem(found, (r) =>
      r.reason === "unreachable"
        ? "Ollama is not running. Install it from ollama.com, open it, then check again."
        : r.reason === "not_loopback" || r.reason === "unknown_endpoint"
          ? `The "${LOCAL_ENDPOINT}" server is missing or not on this Mac. Fix its address in Models → Services, or add it in Models → Connect a service.`
          : r.reason === "bad_reply"
            ? "Something answered on Ollama's port, but not like Ollama."
            : "Engine unreachable — is it running?",
    );
    const pull = found.some((f) => f.server.name === LOCAL_ENDPOINT && f.result.reachable && f.result.models.length === 0 && f.result.skipped === 0);
    if (problem !== null) return retry(pull ? `${problem.replace(/\.$/, "")}. In Terminal, run:` : problem, pull ? h("code", { text: LOCAL_SUGGESTED_PULL }) : null);
    const brain = usedChoice(view) === "local" ? (view?.settings.models.brain ?? null) : null;
    const { nodes, picked } = localModelPicker(found, selected ?? brain?.replace(/^openai-compat:/, "") ?? null, fields, deps.onRender);
    const running = found.filter((f) => f.result.reachable && f.result.models.length > 0).map((f) => f.server.label);
    const use = (): void => {
      const p = picked();
      background(apply("local", p.model, p.server), "settings/provider-setup");
    };
    return present([
      h("p", { className: "hint", text: `${running.join(" and ")} ${running.length > 1 ? "are" : "is"} running. Pick a model; Engine uses it for everything.` }),
      ...nodes,
      failure(error),
      row([mainButton("Use this model", use, "use-local")]),
      panel,
    ]);
  }

  function keyScreen(vendor: string, error?: string): Node[] {
    const input = fields.input({ value: "", type: "password", name: "setup-key", placeholder: "Paste your API key", attrs: { autocomplete: "off" } });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") background(saveKey(vendor, input), "settings/provider-setup");
    });
    const save = mainButton(saved(vendor) ? "Save key" : "Connect", () => background(saveKey(vendor, input), "settings/provider-setup"), "save-key", saved(vendor) ? "primary" : "connect");
    const hint = h("p", { className: "hint", text: keyHint(vendor) });
    const problem = error === undefined ? null : h("p", { className: "error", attrs: { "data-note": "key", ...(deps.embedded === true ? {} : { role: "alert" }) }, text: error });
    const notice = typedNotice(view, vendor, deps.api);
    return present(deps.embedded === true ? [hint, fields.key(input, save), problem, notice] : [fields.key(input, save), problem, hint, notice]);
  }

  function labelOf(choice: SetupChoice): string {
    const p = view?.catalog.providers.find((e) => e.keyProvider === choice);
    return VENDOR_LABEL[choice] ?? p?.name ?? p?.label ?? choice;
  }

  function keyHint(vendor: string): string {
    const help = view?.catalog.providers.find((e) => e.keyProvider === vendor)?.keyHelp;
    return KEY_HINT[vendor] ?? `${help !== undefined ? `Create a key at ${help}. ` : ""}It is stored in your macOS Keychain, never in a file.`;
  }

  function saved(vendor: string): boolean {
    return view?.status.keys.some((k) => k.provider === vendor && k.state === "present") === true;
  }

  function signInScreen(): Node[] {
    return present([
      h("p", { className: "hint", text: "Sign in once in Terminal. It opens your browser; your login stays in the macOS Keychain. Run:" }),
      h("code", { text: CHATGPT_SIGN_IN }),
      deps.embedded === true ? h("p", { className: "hint", text: "Signed in? Press Continue." }) : null,
      row([mainButton("I signed in, use ChatGPT", () => background(apply("chatgpt"), "settings/provider-setup"), "use-chatgpt")]),
    ]);
  }

  function doneScreen(r: SetupResult): Node[] {
    const model = r.brain?.replace(/^openai-compat:/, "").replace(/@[^@]*$/, "") ?? "";
    const what = r.choice === "local" ? `On this Mac: ${model}` : r.choice === CUSTOM_ENDPOINT ? `${model} on your server` : labelOf(r.choice);
    return [
      h("p", { className: "vm-ok", attrs: { "data-note": "done" }, text: `✓ Engine thinks with ${what}.` }),
      r.restartRequired
        ? h("p", { className: "warn", text: "Engine could not switch yet: quit it from the menu bar icon and open it again." })
        : h("p", { className: "hint", attrs: { "data-note": "live" }, text: "In use now, no restart needed." }),
      deps.embedded === true ? null : button("Change", () => { enter(r.choice, true); }, "normal"),
    ].filter((n): n is NonNullable<typeof n> => n !== null);
  }

  function draw(): void {
    let body: Node[];
    main = null;
    switch (screen.kind) {
      case "choose":
        body = [];
        break;
      case "ways":
        body = [choices(optionFor(view, screen.choice)?.ways ?? [])];
        break;
      case "local-checking":
        body = [h("p", { className: "hint", text: "Looking for Ollama on this Mac…" })];
        break;
      case "local":
        body = localScreen(screen.found, screen.error, screen.selected);
        break;
      case "key":
        body = keyScreen(screen.vendor, screen.error);
        break;
      case "sign-in":
        body = signInScreen();
        break;
      case "custom":
        body = customServerForm({ fields, view, form: screen.form, error: screen.error, keySaved: saved(`compat:${CUSTOM_ENDPOINT}`), savedModel: modelOn(view?.settings.models.brain, CUSTOM_ENDPOINT), onResize: deps.onRender }, (form, key) => background(saveCustom(form, key), "settings/provider-setup"), (submit) =>
          row([mainButton("Save and use", submit, "use-custom")]));
        break;
      case "remote":
        body = remoteScreen(screen);
        break;
      case "working":
        body = [h("p", { className: "hint", text: screen.text })];
        break;
      case "done":
        body = doneScreen(screen.result);
        break;
      case "error":
        main = screen.retry ?? null;
        body = present([h("p", { className: "error", text: screen.text }), screen.retry === undefined || deps.embedded === true ? null : button("Try again", screen.retry, "normal", { "data-action": "retry" })]);
        break;
    }
    el.replaceChildren(...body);
    el.dataset["screen"] = screen.kind;
    deps.onScreen?.();
    deps.onRender?.();
  }

  draw();
  const refresh = (): void => {
    background(loadSettings(deps.api).then((r) => {
      if (r.kind !== "ok" || destroyed) return;
      const late = view === null && screen.kind === "key" && el.querySelector("input")?.value === "" ? screen.vendor : undefined;
      setView(r.view);
      if (screen.kind === "ways") draw();
      else if (late !== undefined && deps.embedded === true && saved(late)) background(useVendor(late), "settings/provider-setup");
    }), "settings/provider-setup");
  };
  refresh();
  return {
    refresh,
    open: (choice) => enter(choice, deps.embedded !== true),
    screen: () => screen.kind,
    submit() {
      if (main === null || busy || destroyed) return false;
      main();
      return true;
    },
    canSubmit: () => main !== null && !busy,
    busy: () => busy,
    unchecked: () => unchecked,
    troubleOf: (choice) => (troubled?.choice === choice ? troubled.kind : undefined),
    modelName: () => nameInUse(view, usedChoice(view), names),
    back() {
      if (busy || inside === null || screen.kind === "ways") return false;
      run++;
      go({ kind: "ways", choice: inside });
      return true;
    },
    reset: () => {
      if (busy) return;
      run++;
      go({ kind: "choose" });
    },
    see(next) {
      if (!busy) view = next;
    },
    destroy() {
      destroyed = true;
      engineModels?.destroy();
      el.replaceChildren();
    },
  };
}
