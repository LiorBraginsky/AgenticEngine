import { h } from "./dom.js";
import type { SettingsView } from "./types.js";

export const CUSTOM_ENDPOINT = "custom";
export const TOOLS_WARNING =
  "This model will get Engine's tools. Memory it asks for and connector results are sent to this server. Risky actions still ask you first.";

export interface CustomForm {
  baseUrl: string;
  model: string;
  tools: boolean;
}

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
  form: CustomForm | undefined;
  error: string | undefined;
  keySaved: boolean;
  savedModel: string;
  onResize: (() => void) | undefined;
}

export function customServerForm(d: CustomFormState, submitTo: (form: CustomForm, key: HTMLInputElement) => void, actions: (submit: () => void) => Node | null): Node[] {
  const ep = d.view?.settings.endpoints[CUSTOM_ENDPOINT];
  const start: CustomForm = d.form ?? { baseUrl: ep?.baseUrl ?? "", model: d.savedModel, tools: ep?.tools === true };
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
    h("p", { className: "hint", text: "Any model server with a /v1 chat API, on this Mac or online. A key is stored in your macOS Keychain, never in a file." }),
    field("Server address", url),
    field("Model", model),
    field("Key", key),
    h("label", { className: "check" }, [tools, h("span", { text: "This model can use tools" })]),
    warning,
    ...(d.error !== undefined ? [h("p", { className: "error", attrs: { "data-note": "custom" }, text: d.error })] : []),
    ...[actions(submit)].filter((n) => n !== null),
  ];
}
