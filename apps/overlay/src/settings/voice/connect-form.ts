import type { CustomVoiceService, VoiceServiceView } from "@agentic/contracts";
import { isHttpUrl, openLink } from "../../connectors/connectors-api.js";
import { background } from "../../lifecycle/background.js";
import { button, textField } from "../../ui/index.js";
import { storeKey } from "../api.js";
import { isLoopbackUrl } from "../custom-server.js";
import { h } from "../dom.js";
import { cloudOf, connect, isConnected } from "./cloud-choice.js";
import type { ConnectForm, Screen } from "./live.js";

export const KEY_NOTE = "Engine keeps the key in the macOS Keychain.";

type TextField = "key" | "baseUrl" | "hearModel" | "speakModel" | "voice";

export function takesNoKey(address: string): boolean {
  return isLoopbackUrl(address) && new URL(address).hostname !== "localhost";
}

function savedFields(s: Screen, service: VoiceServiceView): Record<TextField, string> {
  const custom = service.custom === true ? cloudOf(s.voice).custom : undefined;
  return { key: "", baseUrl: custom?.baseUrl ?? "", hearModel: custom?.hearModel ?? "", speakModel: custom?.speakModel ?? "", voice: custom?.voice ?? "" };
}

export function startForm(s: Screen, service: VoiceServiceView): ConnectForm {
  return { service: service.id, note: "", saving: false, ...savedFields(s, service) };
}

export function privacyWords({ label, hears, speaks }: VoiceServiceView): string {
  const what = hears && speaks ? "your voice or the text of answers" : hears ? "your voice" : "the text of answers";
  return `Nothing leaves this Mac yet. When you pick ${label} above, ${what} goes to ${label}.`;
}

export function formProblem(form: ConnectForm, service: VoiceServiceView): string | null {
  const key = form.key.trim();
  if (service.custom !== true) return key === "" ? "Paste the key first." : null;
  const local = takesNoKey(form.baseUrl);
  if (isLoopbackUrl(form.baseUrl) && !local) return "For a server on this Mac write 127.0.0.1 instead of localhost.";
  if (!isHttpUrl(form.baseUrl, { httpsOnly: !local })) return "The address must start with https://.";
  const hears = form.hearModel.trim() !== "";
  const speaks = form.speakModel.trim() !== "";
  if (!hears && !speaks) return "Write a model that hears you or a model that speaks.";
  if (speaks && form.voice.trim() === "") return "Write which voice the speaking model uses.";
  return local && key !== "" ? "A server on this Mac gets no key. Leave the key empty." : null;
}

function customOf(form: ConnectForm): CustomVoiceService {
  const filled = (name: "hearModel" | "speakModel" | "voice"): Partial<CustomVoiceService> => (form[name].trim() === "" ? {} : { [name]: form[name].trim() });
  return { baseUrl: form.baseUrl.trim(), ...filled("hearModel"), ...filled("speakModel"), ...filled("voice") };
}

async function save(s: Screen, service: VoiceServiceView, form: ConnectForm): Promise<void> {
  const say = (note: string, saving = false): void => s.set({ connecting: { ...form, note, saving } }, saving ? undefined : "service-save");
  const problem = formProblem(form, service);
  if (problem !== null) return say(problem);
  say("Saving…", true);
  if (service.custom === true) {
    const before = s.voice.cloud;
    s.edit((voice) => { voice.cloud = { ...cloudOf(voice), custom: customOf(form) }; });
    if (!(await s.flush())) {
      s.edit((voice) => {
        if (before === undefined) delete voice.cloud;
        else voice.cloud = before;
      });
      return say("Not saved: Engine did not take this address.");
    }
  }
  if (form.key.trim() !== "") {
    const r = await storeKey(s.api, `speech:${service.id}`, form.key.trim());
    if (r.kind === "not-stored") return say(`Not saved: ${r.detail}`);
    if (r.kind !== "ok") return say("Not saved: the engine is not reachable.");
  }
  await s.services.refresh();
  s.set({ connecting: null });
  s.edit((voice) => connect(voice, service.id), `service ${service.id}`);
}

export function connectForm(s: Screen, service: VoiceServiceView, form: ConnectForm): HTMLElement {
  const saved = savedFields(s, service);
  const input = (label: string, field: TextField, name: string, placeholder: string): HTMLElement => {
    const i = textField({
      name, placeholder,
      type: field === "key" ? "password" : "text",
      value: form[field],
      saved: saved[field],
      disabled: form.saving,
      onInput: (v) => { form[field] = v; },
      attrs: { autocomplete: "off", spellcheck: "false" },
    });
    return h("label", { className: "v-form-field" }, [h("span", { className: "hint", text: label }), i]);
  };
  const custom = service.custom === true ? [
    input("Address", "baseUrl", "service-address", "https:// address"),
    input("Model that hears you", "hearModel", "service-hear-model", "Model name, or empty"),
    input("Model that speaks", "speakModel", "service-speak-model", "Model name, or empty"),
    input("Its voice", "voice", "service-voice", "Voice name"),
  ] : [];
  const page = service.keyPage;
  const link = page === undefined || !isHttpUrl(page, { httpsOnly: true }) ? null : button("Get a key", { kind: "plain", onClick: () => background(openLink(s.api, page), "settings/voice/connect-form") });
  const submit = button("Save key", { kind: "primary" });
  submit.type = "submit";
  submit.name = "service-save";
  submit.disabled = form.saving;
  const cancel = button("Cancel", { onClick: () => s.set({ connecting: null }, `service ${service.id}`) });
  const box = h("form", { className: "v-connect", attrs: { "aria-label": `Connect ${service.label}` } }, [
    ...custom,
    input("Key", "key", "service-key", service.custom === true ? "Only if the server asks for one" : "Paste your API key"),
    isConnected(s.voice, service) ? null : h("p", { className: "hint", attrs: { "data-note": "leaves-mac" }, text: privacyWords(service) }),
    h("p", { className: "hint", text: KEY_NOTE }),
    h("p", { className: "v-form-note", attrs: { role: "status", "data-note": "connect" }, text: form.note }),
    h("div", { className: "v-form-actions" }, [submit, cancel, link]),
  ]);
  box.addEventListener("submit", (e) => {
    e.preventDefault();
    background(save(s, service, form), "settings/voice/connect-form");
  });
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    s.set({ connecting: null }, `service ${service.id}`);
  });
  return box;
}
