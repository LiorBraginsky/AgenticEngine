/**
 * Quick setup's "Other…" choice: any OpenAI-compatible server by its address, a model id and,
 * for a server outside this Mac, a key. Tools stay off unless the user ticks the box, which
 * shows what that sends (owner, 2026-12-19). The writes live in provider-setup.ts.
 * DOM via createElement + textContent only.
 */
import { h } from "./dom.js";
import type { SettingsView } from "./types.js";

/** The server the "Other…" choice writes. */
export const CUSTOM_ENDPOINT = "custom";
/** Shown when the user says a server's models may call tools (owner's text, 2026-12-19). */
export const TOOLS_WARNING =
  "This model will get Engine's tools. Memory it asks for and connector results are sent to this server. Risky actions still ask you first.";

/** What the form keeps across a redraw (never the key). */
export interface CustomForm {
  baseUrl: string;
  model: string;
  tools: boolean;
}

/** A server on this Mac: the Engine needs no key for it. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

export interface CustomFormState {
  view: SettingsView | null;
  /** What was typed before a redraw; undefined: filled from the saved server. */
  form: CustomForm | undefined;
  error: string | undefined;
  /** The Keychain holds this server's key. */
  keySaved: boolean;
  /** The warning appeared or went: the window may need another height. */
  onResize: (() => void) | undefined;
}

/**
 * The form, filled from the settings when a server was saved before. `submit` gets the typed
 * fields and the key's input (to read and clear); `actions` is the caller's buttons row.
 */
export function customServerForm(d: CustomFormState, submitTo: (form: CustomForm, key: HTMLInputElement) => void, actions: (submit: () => void) => Node): Node[] {
  const ep = d.view?.settings.endpoints[CUSTOM_ENDPOINT];
  const brain = d.view?.settings.models.brain ?? null;
  const was = brain !== null && brain.startsWith("openai-compat:") && brain.endsWith(`@${CUSTOM_ENDPOINT}`) ? brain.slice("openai-compat:".length, brain.lastIndexOf("@")) : "";
  const start: CustomForm = d.form ?? { baseUrl: ep?.baseUrl ?? "", model: was, tools: ep?.tools === true };
  const input = (name: string, type: string, value: string, placeholder: string): HTMLInputElement => {
    const i = h("input", { attrs: { type, name, autocomplete: "off", spellcheck: "false", placeholder } });
    i.value = value;
    return i;
  };
  const url = input("custom-url", "url", start.baseUrl, "https://… or http://127.0.0.1:1234/v1");
  const model = input("custom-model", "text", start.model, "Model id, as the server names it");
  const key = input("custom-key", "password", "", d.keySaved ? "Key saved. Paste a new one to replace it" : "API key (not needed on this Mac)");
  const tools = h("input", { attrs: { type: "checkbox", name: "custom-tools" } });
  tools.checked = start.tools;
  const warning = h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING });
  warning.hidden = !tools.checked;
  tools.addEventListener("change", () => {
    warning.hidden = !tools.checked;
    d.onResize?.();
  });
  const submit = (): void => submitTo({ baseUrl: url.value.trim(), model: model.value.trim(), tools: tools.checked }, key);
  for (const i of [url, model, key]) i.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  const field = (label: string, control: Node): HTMLElement => h("label", { className: "field" }, [h("span", { className: "field-label", text: label }), control]);
  return [
    h("p", { className: "hint", text: "Any server that speaks the OpenAI API, on this Mac or online. A key is stored in your macOS Keychain, never in a file." }),
    field("Server address", url),
    field("Model", model),
    field("Key", key),
    h("label", { className: "check" }, [tools, h("span", { text: "This model can use tools" })]),
    warning,
    ...(d.error !== undefined ? [h("p", { className: "error", attrs: { "data-note": "custom" }, text: d.error })] : []),
    actions(submit),
  ];
}
