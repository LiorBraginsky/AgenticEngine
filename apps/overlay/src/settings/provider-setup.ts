/**
 * Quick setup: "How should Engine think?" in three clicks. One of:
 *   - On this Mac (Ollama): asks the daemon which models the local server has pulled
 *     (GET /settings/local-models) and uses the picked one for every role.
 *   - Claude or OpenAI with an API key: the key goes to the Keychain (POST /settings/key),
 *     then the roles point at that vendor.
 *   - Sign in with ChatGPT (your plan): sign-in runs in Terminal (S2c `chatgpt-sign-in` opens
 *     the browser); the card shows the command, then points the roles at `chatgpt:<model>`.
 * Every write is the daemon's own validation path (PUT /settings on the latest copy), so the
 * card cannot store anything the full form could not. Model changes apply at once.
 *
 * Self-contained: Settings mounts it at the top ("Quick setup"). Onboarding mounts it `embedded`
 * under its own grid of choices (onboarding/model-step.ts): no title, no first screen, no Back;
 * the grid opens a choice with `open`. DOM via createElement + textContent only.
 */
import { mountEngineModelsPanel, type EngineModelsPanel } from "./engine-models-panel.js";
import { addServer, SERVER_TAKEN, serverOf } from "./setup-servers.js";
import { fetchRemoteModels, remoteModelPicker, type RemoteModel } from "./remote-models.js";
import { ENGINE_LOCAL_SERVER, findLocalModels, localModelPicker, localProblem, USABLE_MODEL_ID, type LocalFound } from "./local-servers.js";
import { loadSettings, storeKey, updateSettings, type SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import { icon } from "../ui/ds.js";
import { CUSTOM_ENDPOINT, customServerForm, isLoopbackUrl, type CustomForm } from "./custom-server.js";
import type { EngineSettings, LocalServerEntry, ProviderEntry, SettingsView } from "./types.js";

/**
 * A way to think: on this Mac, the sign-in, or a key provider named by its `keyProvider` in the
 * Engine's catalogue (the two the card always shows, plus any other the catalogue lists).
 */
export type SetupChoice = string;

export { CUSTOM_ENDPOINT, TOOLS_WARNING } from "./custom-server.js";

export interface SetupResult {
  choice: SetupChoice;
  /** The model the brain role uses now (null: the vendor's default). */
  brain: string | null;
  restartRequired: boolean;
}

export interface ProviderSetupDeps {
  api: SettingsApiDeps;
  /** Called after settings were saved (e.g. to reload the full form). */
  onDone?: (r: SetupResult) => void;
  onRender?: () => void;
  /** The caller draws the choices itself and opens one with `open`: no title, first screen or Back. */
  embedded?: boolean;
  /** The Engine's settings arrived or changed here: the caller's choices can be redrawn. */
  onView?: (view: SettingsView) => void;
}

/** One way to think, as a caller's own list of choices shows it. */
export interface SetupOption {
  choice: SetupChoice;
  name: string;
  note: string;
  /** Offered by the Engine but not usable yet. */
  disabled: boolean;
  /** The settings amount to this choice now. */
  inUse: boolean;
  /** The provider's mark from the Engine's catalogue (SVG path data, 24 × 24); absent until it arrives or when it has none. */
  logo?: string;
}

const OPTION_TEXT: Record<string, { name: string; note: string }> = {
  local: { name: "On this Mac", note: "Free · private" },
  chatgpt: { name: "ChatGPT", note: "Your subscription" },
  anthropic: { name: "Claude", note: "API key" },
  openai: { name: "OpenAI", note: "API key" },
  custom: { name: "Other…", note: "Any OpenAI-compatible server" },
};

/** The choices in the order shown; before the Engine's settings arrive nothing is in use and sign-in waits. */
export function setupOptions(view: SettingsView | null): SetupOption[] {
  const signIn = view?.catalog.providers.find((p) => p.connection === "sign-in");
  const current = view ? currentChoice(view.settings, view.catalog.providers, view.catalog.localServers) : null;
  const fixed = FIXED_CHOICES.map((choice) => {
    const soon = choice === "chatgpt" && (!signIn || signIn.comingSoon === true);
    const text = OPTION_TEXT[choice];
    const logo = (choice === "chatgpt" ? signIn : view?.catalog.providers.find((p) => p.keyProvider === choice))?.logo;
    return { choice, name: text?.name ?? choice, note: soon ? "Soon" : (text?.note ?? ""), disabled: soon, inUse: current === choice, ...(logo !== undefined ? { logo } : {}) };
  });
  const more = otherKeyProviders(view).map((p) => ({ choice: p.keyProvider, name: p.name ?? p.label, note: "API key", disabled: false, inUse: current === p.keyProvider, ...(p.logo !== undefined ? { logo: p.logo } : {}) }));
  const other = OPTION_TEXT[CUSTOM_ENDPOINT];
  const custom = { choice: CUSTOM_ENDPOINT, name: other?.name ?? CUSTOM_ENDPOINT, note: other?.note ?? "", disabled: false, inUse: current === CUSTOM_ENDPOINT };
  return [...fixed, ...more, custom];
}

const FIXED_CHOICES = ["local", "chatgpt", "anthropic", "openai"] as const;

/** Key providers the Engine's catalogue lists beyond the two the card always shows. */
function otherKeyProviders(view: SettingsView | null): (ProviderEntry & { keyProvider: string })[] {
  return (view?.catalog.providers ?? []).filter(
    (p): p is ProviderEntry & { keyProvider: string } =>
      p.connection === "api-key" && p.keyProvider !== undefined && p.comingSoon !== true && !(FIXED_CHOICES as readonly string[]).includes(p.keyProvider),
  );
}

export interface ProviderSetup {
  /** Back to the first screen (e.g. when opened from onboarding). */
  reset(): void;
  /** Go straight to a choice's screen. False while a write runs or the choice is not offered. */
  open(choice: SetupChoice): boolean;
  /** Ask the Engine for its settings again (it may not have been listening at mount). */
  refresh(): void;
  /** The settings were saved elsewhere (the form): re-check the row in use. */
  sync(settings: EngineSettings): void;
  destroy(): void;
}

/** The local endpoint first-run setup uses; it exists in the default settings. */
export const LOCAL_ENDPOINT = "ollama";
/** The model servers on this Mac to look for: the catalogue's, or only Ollama from an older Engine. */
export function localServersOf(view: SettingsView | null): readonly LocalServerEntry[] {
  return view?.catalog.localServers ?? [{ name: LOCAL_ENDPOINT, label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" }];
}
export const LOCAL_SUGGESTED_PULL = "ollama pull gemma4:e4b";
export const CHATGPT_SIGN_IN = "bun run --cwd apps/daemon chatgpt-sign-in";

/**
 * Which quick-setup choice the settings amount to, so its row can be checked; null when none
 * does (the offline test agent, a custom server or another vendor).
 * Mirrors rolesFor: Claude is written as brain null (the engine's default) with agent "llm".
 * Agent "default" is the real model too (env-layer.ts), so it reads the same.
 */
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

/** A check on the row in use, a "go on" chevron on the others. */
function chevron(on: boolean): SVGSVGElement {
  const i = icon(on ? "check" : "back", 15);
  i.classList.add(on ? "qs-check" : "qs-chev");
  return i;
}

/** The row key (`data-choice`) for a choice. */
function choiceKey(c: SetupChoice | null): string | null {
  return c === "chatgpt" ? "sign-in" : c;
}

type Screen =
  | { kind: "choose" }
  | { kind: "local-checking" }
  | { kind: "local"; found: LocalFound[] }
  | { kind: "key"; vendor: string; error?: string; replace?: boolean }
  | { kind: "sign-in" }
  | { kind: "custom"; form?: CustomForm; error?: string }
  | { kind: "working"; text: string }
  | { kind: "done"; result: SetupResult }
  | { kind: "remote"; vendor: string; models: RemoteModel[] }
  | { kind: "error"; text: string };

/** The roles a choice sets. Local and Other: the typed or picked model for all roles. Vendors: their first suggestion. */
export function rolesFor(choice: SetupChoice, providers: readonly ProviderEntry[], localModel?: string, localServer = LOCAL_ENDPOINT): EngineSettings["models"] {
  if (choice === "local" || choice === CUSTOM_ENDPOINT) {
    const ref = `openai-compat:${localModel ?? ""}@${choice === "local" ? localServer : CUSTOM_ENDPOINT}`;
    return { brain: ref, fast: ref, memory: ref };
  }
  if (choice === "anthropic") return { brain: null, fast: null, memory: null }; // the engine's defaults are Claude
  const provider = providers.find((p) => (p.keyProvider ?? p.vendor) === choice);
  // A server's model picked from its list wins over the first suggestion.
  const first = provider?.endpoint !== undefined && localModel !== undefined ? localModel : provider?.suggestedModels[0];
  const ref = provider && first ? `${provider.vendor}:${first}${provider.endpoint ? `@${provider.endpoint.name}` : ""}` : null;
  return { brain: ref, fast: ref, memory: ref };
}

const modelOn = (ref: string | null | undefined, server: string): string => (ref?.startsWith("openai-compat:") === true && ref.endsWith(`@${server}`) ? ref.slice(14, ref.lastIndexOf("@")) : "");
const VENDOR_LABEL: Record<string, string> = { anthropic: "Claude (Anthropic)", openai: "OpenAI", chatgpt: "ChatGPT (your plan)", custom: "your server" };
const KEY_HINT: Record<string, string> = {
  anthropic: "Create a key at console.anthropic.com → API keys. It is stored in your macOS Keychain, never in a file.",
  openai: "Create a key at platform.openai.com → API keys. It is stored in your macOS Keychain, never in a file.",
};

export function mountProviderSetup(el: HTMLElement, deps: ProviderSetupDeps): ProviderSetup {
  let screen: Screen = { kind: "choose" };
  let destroyed = false;
  let view: SettingsView | null = null;
  /** Bumped by every new flow and by reset(): a reply from an older flow is dropped. */
  let run = 0;
  let busy = false;
  /** Engine's own models: made once, kept across redraws so a running download survives them. */
  let engineModels: EngineModelsPanel | null = null;
  const setView = (v: SettingsView): void => {
    view = v;
    deps.onView?.(v);
  };

  const go = (s: Screen): void => {
    if (destroyed) return;
    screen = s;
    draw();
  };

  function button(text: string, onClick: () => void, cls = "", attrs: Record<string, string> = {}): HTMLButtonElement {
    const b = h("button", { className: cls, text, attrs: { type: "button", ...attrs } });
    b.addEventListener("click", onClick);
    return b;
  }

  /** Back to the choices; embedded has none of its own, so no button. */
  const backButton = (): HTMLButtonElement | null => (deps.embedded === true ? null : button("Back", () => go({ kind: "choose" }), "secondary"));
  const present = (nodes: readonly (Node | null)[]): Node[] => nodes.filter((n): n is Node => n !== null);

  /** Latest settings → change the roles → PUT. Never writes a stale copy over the form's edits. */
  async function apply(choice: SetupChoice, localModel?: string, localServer?: string, tools?: boolean): Promise<void> {
    const mine = ++run;
    busy = true;
    try {
      go({ kind: "working", text: "Saving…" });
      // The roles are chosen on each copy the Engine sends (also after a refused stale write),
      // so another window's change made meanwhile is kept.
      let models: EngineSettings["models"] | undefined;
      let noModel = false;
      let taken = false;
      const saved = await updateSettings(deps.api, (latest) => {
        if (mine === run) setView(latest);
        models = rolesFor(choice, latest.catalog.providers, localModel, localServer);
        // Every vendor but Claude must name a model: all-null would silently mean Claude.
        noModel = choice !== "anthropic" && models.brain === null;
        if (noModel || mine !== run) return null;
        const next: EngineSettings = structuredClone(latest.settings);
        // A server on this Mac the settings do not name yet is saved with the model picked on it.
        const local = choice === "local" && localServer !== undefined && !Object.hasOwn(next.endpoints, localServer) ? localServersOf(latest).find((l) => l.name === localServer) : undefined;
        const server = serverOf(choice, latest) ?? local;
        taken = !addServer(next, server);
        if (taken) return null;
        const ep = server !== undefined ? next.endpoints[server.name] : undefined;
        if (ep !== undefined && tools !== undefined) ep.tools = tools;
        next.agent = "llm";
        next.models = models;
        return next;
      });
      if (mine !== run) return;
      if (taken) return go({ kind: "error", text: SERVER_TAKEN });
      if (noModel) return go({ kind: "error", text: "The engine offers no model for this choice. Pick one in Advanced → Model per role." });
      if (saved.kind === "ok") setView(saved.view);
      if (saved.kind === "invalid") return go({ kind: "error", text: saved.issues.join("; ") });
      if (saved.kind === "conflict") return go({ kind: "error", text: "Settings kept changing elsewhere. Try again." });
      if (saved.kind !== "ok" || models === undefined) return go({ kind: "error", text: "Engine unreachable — is it running?" });
      const result: SetupResult = { choice, brain: models.brain, restartRequired: saved.view.status.restartRequired };
      go({ kind: "done", result });
      deps.onDone?.(result);
    } finally {
      if (mine === run) busy = false;
    }
  }

  async function checkLocal(): Promise<void> {
    const mine = ++run;
    go({ kind: "local-checking" });
    engineModels ??= mountEngineModelsPanel({ api: deps.api, onInstalled: () => void checkLocal(), ...(deps.onRender ? { onResize: deps.onRender } : {}) });
    engineModels.refresh();
    const found = await findLocalModels(deps.api, localServersOf(view));
    if (mine === run) go({ kind: "local", found });
  }

  async function saveKey(vendor: string, input: HTMLInputElement): Promise<void> {
    const value = input.value.trim();
    input.value = ""; // the key never stays in the DOM
    if (!value) return go({ kind: "key", vendor, error: "Paste a key first.", replace: true });
    const mine = ++run;
    busy = true;
    go({ kind: "working", text: "Storing the key in the Keychain…" });
    let r: Awaited<ReturnType<typeof storeKey>>;
    try {
      // The Engine takes a server's key only once the server is in its settings.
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
        else if (added.kind !== "unchanged") return go({ kind: "key", vendor, error: "Engine unreachable — is it running?", replace: true });
      }
      r = await storeKey(deps.api, vendor, value);
    } finally {
      if (mine === run) busy = false;
    }
    if (mine !== run) return;
    if (r.kind === "not-stored") return go({ kind: "key", vendor, error: r.detail, replace: true });
    if (r.kind !== "ok") return go({ kind: "key", vendor, error: r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable — is it running?", replace: true });
    await useVendor(vendor);
  }

  /** A remote server of the catalogue: pick from its list first. Its list unreachable: the first suggestion. */
  async function useVendor(vendor: string): Promise<void> {
    const server = view !== null ? serverOf(vendor, view) : undefined;
    if (server === undefined) return apply(vendor);
    const mine = ++run;
    go({ kind: "working", text: "Getting the list of models…" });
    const models = await fetchRemoteModels(deps.api, server.name);
    if (mine === run) return models === null || models.length === 0 ? apply(vendor) : go({ kind: "remote", vendor, models });
  }

  /** "Other…": the server first, then its key (the Engine takes it only for a server it knows), then the roles. */
  async function saveCustom(form: CustomForm, keyInput: HTMLInputElement): Promise<void> {
    const key = keyInput.value.trim();
    keyInput.value = ""; // the key never stays in the DOM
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
        next.endpoints[CUSTOM_ENDPOINT] = { baseUrl: form.baseUrl, profile: "generic", tools: form.tools };
        return JSON.stringify(next.endpoints) === JSON.stringify(latest.settings.endpoints) ? null : next;
      });
      if (mine !== run) return;
      if (added.kind === "invalid") return again(added.issues.join("; "));
      if (added.kind !== "ok" && added.kind !== "unchanged") return again("Engine unreachable — is it running?");
      if (added.kind === "ok") setView(added.view);
      if (key !== "") {
        go({ kind: "working", text: "Storing the key in the Keychain…" });
        const r = await storeKey(deps.api, `compat:${CUSTOM_ENDPOINT}`, key);
        if (mine !== run) return;
        if (r.kind !== "ok") return again(r.kind === "not-stored" ? r.detail : r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable — is it running?");
      }
    } finally {
      if (mine === run) busy = false;
    }
    await apply(CUSTOM_ENDPOINT, form.model);
  }

  function chooseScreen(): Node[] {
    const signIn = view?.catalog.providers.find((p) => p.connection === "sign-in");
    const current = view ? currentChoice(view.settings, view.catalog.providers, view.catalog.localServers) : null;
    // One row per way to think (board R-SET Model): the one in use carries a check mark.
    const opt = (key: string, title: string, blurb: string, onClick: () => void, disabled = false): HTMLElement => {
      const on = choiceKey(current) === key;
      const b = h("button", { className: "qs-choice", attrs: { type: "button", "data-choice": key } }, [
        h("span", { className: "qs-choice-text" }, [
          h("span", { className: "qs-choice-title", text: title }),
          h("span", { className: "hint", text: blurb }),
        ]),
        on ? h("span", { className: "qs-choice-now", text: "In use" }) : null,
        chevron(on),
      ]);
      if (on) b.setAttribute("aria-current", "true");
      b.disabled = disabled;
      b.addEventListener("click", onClick);
      return b;
    };
    return [
      h("div", { className: "qs-choices" }, [
        opt("local", "On this Mac", "Free and private. Uses the models of a model app on this Mac.", () => void checkLocal()),
        opt("anthropic", "Claude (API key)", "Best answers. Pay per use with your Anthropic key.", () => go({ kind: "key", vendor: "anthropic" })),
        opt("openai", "OpenAI (API key)", "Pay per use with your OpenAI key.", () => go({ kind: "key", vendor: "openai" })),
        ...otherKeyProviders(view).map((p) =>
          opt(p.keyProvider, `${p.name ?? p.label} (API key)`, "Pay per use with your own key.", () => go({ kind: "key", vendor: p.keyProvider })),
        ),
        opt(
          "sign-in",
          signIn?.label ?? "Sign in with ChatGPT (your plan)",
          signIn && !signIn.comingSoon ? "Uses your ChatGPT subscription; no API key." : "Coming soon.",
          () => go({ kind: "sign-in" }),
          !signIn || signIn.comingSoon === true,
        ),
        opt(CUSTOM_ENDPOINT, "Another server", "Any OpenAI-compatible server, on this Mac or online.", () => go({ kind: "custom" })),
      ]),
    ];
  }

  function localScreen(all: LocalFound[]): Node[] {
    const back = backButton();
    const again = button("Check again", () => void checkLocal(), "secondary", { "data-action": "recheck" });
    const panel = engineModels?.el ?? null;
    const retry = (text: string, extra: Node | null = null): Node[] =>
      present([h("p", { className: "warn", attrs: { "data-note": "local" }, text }), extra, h("div", { className: "row" }, present([again, back])), panel]);
    // Engine's own server without models is not a problem to report: its panel offers them.
    const engineEmpty = all.some((f) => f.server.name === ENGINE_LOCAL_SERVER && !(f.result.reachable && f.result.models.length > 0));
    const found = engineEmpty ? all.filter((f) => f.server.name !== ENGINE_LOCAL_SERVER) : all;
    const only = found.length === 1 ? found[0]?.result : undefined;
    if (only?.reachable === true && only.models.length === 0 && only.skipped > 0) return retry("Ollama's models have names Engine can't use. Pick a model in Advanced → Model per role.");
    const problem = localProblem(found, (r) =>
      r.reason === "unreachable"
        ? "Ollama is not running. Install it from ollama.com, open it, then check again."
        : r.reason === "not_loopback" || r.reason === "unknown_endpoint"
          ? `The "${LOCAL_ENDPOINT}" server in Advanced → Custom model servers is missing or not on this Mac.`
          : r.reason === "bad_reply"
            ? "Something answered on Ollama's port, but not like Ollama."
            : "Engine unreachable — is it running?",
    );
    // Ollama up with nothing pulled: the one server whose models a command can fetch.
    const pull = found.some((f) => f.server.name === LOCAL_ENDPOINT && f.result.reachable && f.result.models.length === 0 && f.result.skipped === 0);
    if (problem !== null) return retry(pull ? `${problem.replace(/\.$/, "")}. In Terminal, run:` : problem, pull ? h("code", { text: LOCAL_SUGGESTED_PULL }) : null);
    const { select, picked } = localModelPicker(found);
    const running = found.filter((f) => f.result.reachable && f.result.models.length > 0).map((f) => f.server.label);
    const use = (): void => {
      const p = picked();
      void apply("local", p.model, p.server);
    };
    return [
      h("p", { className: "hint", text: `${running.join(" and ")} ${running.length > 1 ? "are" : "is"} running. Pick a model; Engine uses it for everything.` }),
      select,
      h("div", { className: "row" }, present([button("Use this model", use, "", { "data-action": "use-local" }), back])),
      ...present([panel]),
    ];
  }


  /**
   * One path per state (owner, 2026-12-10: the old card showed "use the saved key", "or paste a
   * new key" and a second Keys list at once). Key saved: one button uses it; "Use a different
   * key" opens the field. No key: the field and one button.
   */
  function keyScreen(vendor: string, error?: string, replace = false): Node[] {
    const back = backButton();
    if (saved(vendor) && !replace) {
      return [
        h("p", { className: "vm-ok", attrs: { "data-note": "key-saved" }, text: `✓ Your ${labelOf(vendor)} key is in the Keychain.` }),
        h("div", { className: "row" }, present([
          button(`Use ${labelOf(vendor)}`, () => void useVendor(vendor), "", { "data-action": "use-saved-key" }),
          button("Use a different key", () => go({ kind: "key", vendor, replace: true }), "secondary", { "data-action": "replace-key" }),
          back,
        ])),
      ];
    }
    const input = h("input", { attrs: { type: "password", name: "setup-key", autocomplete: "off", placeholder: "Paste your API key" } });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void saveKey(vendor, input);
    });
    return [
      h("p", { className: "hint", text: keyHint(vendor) }),
      input,
      error ? h("p", { className: "error", attrs: { "data-note": "key" }, text: error }) : null,
      h("div", { className: "row" }, present([
        button(`Save and use ${labelOf(vendor)}`, () => void saveKey(vendor, input), "", { "data-action": "save-key" }),
        back,
      ])),
    ].filter((n): n is NonNullable<typeof n> => n !== null);
  }

  /** A choice's name in a sentence: the card's own for its fixed choices, else the catalogue's. */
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
    return [
      h("p", { className: "hint", text: "Sign in once in Terminal. It opens your browser; your login stays in the macOS Keychain. Run:" }),
      h("code", { text: CHATGPT_SIGN_IN }),
      h("div", { className: "row" }, present([
        button("I signed in, use ChatGPT", () => void apply("chatgpt"), "", { "data-action": "use-chatgpt" }),
        backButton(),
      ])),
    ];
  }

  function doneScreen(r: SetupResult): Node[] {
    const model = r.brain?.replace(/^openai-compat:/, "").replace(/@[^@]*$/, "") ?? "";
    const what = r.choice === "local" ? `On this Mac: ${model}` : r.choice === CUSTOM_ENDPOINT ? `${model} on your server` : labelOf(r.choice);
    return [
      h("p", { className: "vm-ok", attrs: { "data-note": "done" }, text: `✓ Engine thinks with ${what}.` }),
      r.restartRequired
        ? h("p", { className: "warn", text: "Engine could not switch yet: quit it from the menu bar icon and open it again." })
        : h("p", { className: "hint", attrs: { "data-note": "live" }, text: "In use now, no restart needed." }),
      deps.embedded === true ? null : button("Change", () => go({ kind: "choose" }), "secondary"),
    ].filter((n): n is NonNullable<typeof n> => n !== null);
  }

  function draw(): void {
    let body: Node[];
    switch (screen.kind) {
      case "choose":
        body = deps.embedded === true ? [] : chooseScreen();
        break;
      case "local-checking":
        body = [h("p", { className: "hint", text: "Looking for Ollama on this Mac…" })];
        break;
      case "local":
        body = localScreen(screen.found);
        break;
      case "key":
        body = keyScreen(screen.vendor, screen.error, screen.replace === true);
        break;
      case "sign-in":
        body = signInScreen();
        break;
      case "custom":
        body = customServerForm({ view, form: screen.form, error: screen.error, keySaved: saved(`compat:${CUSTOM_ENDPOINT}`), savedModel: modelOn(view?.settings.models.brain, CUSTOM_ENDPOINT), onResize: deps.onRender }, (form, key) => void saveCustom(form, key), (submit) =>
          h("div", { className: "row" }, present([button("Save and use", submit, "", { "data-action": "use-custom" }), backButton()])));
        break;
      case "remote": {
        const v = screen.vendor;
        body = remoteModelPicker(screen.models, view?.catalog.providers.find((p) => p.keyProvider === v)?.suggestedModels ?? [], (model, tools) => void apply(v, model, undefined, tools), (submit) =>
          h("div", { className: "row" }, present([button("Use this model", submit, "", { "data-action": "use-remote" }), backButton()])));
        break;
      }
      case "working":
        body = [h("p", { className: "hint", text: screen.text })];
        break;
      case "done":
        body = doneScreen(screen.result);
        break;
      case "error":
        body = present([h("p", { className: "error", text: screen.text }), backButton()]);
        break;
    }
    if (deps.embedded === true) {
      el.replaceChildren(...body);
    } else {
      const foot = h("p", { className: "hint qs-foot", text: "Everything runs through one model. Roles and custom servers are in Advanced." });
      el.replaceChildren(h("h2", { className: "card-title", text: "How Engine thinks" }), h("div", { className: "card-body" }, body));
      if (screen.kind === "choose") el.appendChild(foot);
    }
    el.dataset["screen"] = screen.kind;
    deps.onRender?.();
  }

  draw();
  // The catalogue labels (e.g. the sign-in option) come from the engine; refresh them once.
  const refresh = (): void => {
    void loadSettings(deps.api).then((r) => {
      if (r.kind === "ok" && !destroyed) {
        setView(r.view);
        if (screen.kind === "choose") draw();
      }
    });
  };
  refresh();
  return {
    refresh,
    open(choice) {
      if (busy || destroyed) return false;
      if (choice === "local") void checkLocal();
      else if (choice === CUSTOM_ENDPOINT) {
        run++;
        go({ kind: "custom" });
      } else if (choice === "chatgpt") {
        if (setupOptions(view).find((o) => o.choice === "chatgpt")?.disabled !== false) return false;
        run++;
        go({ kind: "sign-in" });
      } else {
        if (setupOptions(view).every((o) => o.choice !== choice)) return false;
        run++;
        go({ kind: "key", vendor: choice });
      }
      return true;
    },
    // While a key or settings write runs, keep showing it: a reset would let a second one start.
    reset: () => {
      if (busy) return;
      run++;
      go({ kind: "choose" });
    },
    sync(settings) {
      if (!view) return;
      view = { ...view, settings };
      if (screen.kind === "choose") draw();
    },
    destroy() {
      destroyed = true;
      engineModels?.destroy();
      el.replaceChildren();
    },
  };
}
