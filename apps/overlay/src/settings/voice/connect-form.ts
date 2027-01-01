import type { CustomVoiceService, VoiceServiceView } from "@agentic/contracts";
import { isHttpUrl, openLink } from "../../connectors/connectors-api.js";
import { background } from "../../lifecycle/background.js";
import { button, textField } from "../../ui/index.js";
import { storeKey, type SettingsApiDeps } from "../api.js";
import { isLoopbackUrl } from "../custom-server.js";
import { field, h } from "../dom.js";
import type { VoiceSettings } from "./choices.js";
import { cloudOf, connect, voicePageId } from "./cloud-choice.js";
import { takesNoKey } from "./service-trouble.js";

const KEY_NOTE = "Engine keeps the key in the macOS Keychain.";
type FieldId = "baseUrl" | "hearModel" | "speakModel" | "voice" | "key";
type Typed = Readonly<Record<FieldId, string>>;

const CUSTOM_FIELDS: readonly { id: Exclude<FieldId, "key">; label: string; name: string; placeholder: string }[] = [
  { id: "baseUrl", label: "Address", name: "service-address", placeholder: "https:// address" },
  { id: "hearModel", label: "Model that hears you", name: "service-hear-model", placeholder: "Model name, or empty" },
  { id: "speakModel", label: "Model that speaks", name: "service-speak-model", placeholder: "Model name, or empty" },
  { id: "voice", label: "Its voice", name: "service-voice", placeholder: "Voice name" },
];

export interface ConnectFormDeps {
  api: SettingsApiDeps;
  service: VoiceServiceView;
  isChange: boolean;
  custom: CustomVoiceService | undefined;
  edit(change: (voice: VoiceSettings) => void): void;
  flush(): Promise<boolean>;
  reload(): Promise<void>;
  onDone(): void;
}

function privacyWords({ label, hears, speaks }: VoiceServiceView): string {
  const what = hears && speaks ? "your voice or the text of answers" : hears ? "your voice" : "the text of answers";
  return `Nothing leaves this Mac yet. When you switch on a job of ${label}, ${what} goes to ${label}.`;
}

export const beforeConnect = (service: VoiceServiceView): HTMLElement => h("p", { className: "hint", attrs: { "data-note": "leaves-mac" }, text: privacyWords(service) });

function formProblem(typed: Typed, service: VoiceServiceView): string | null {
  if (service.custom !== true) return typed.key === "" ? "Paste the key first." : null;
  const local = takesNoKey(typed.baseUrl);
  if (isLoopbackUrl(typed.baseUrl) && !local) return "For a server on this Mac write 127.0.0.1 instead of localhost.";
  if (!isHttpUrl(typed.baseUrl, { httpsOnly: !local })) return "The address must start with https://.";
  if (typed.hearModel === "" && typed.speakModel === "") return "Write a model that hears you or a model that speaks.";
  if (typed.speakModel !== "" && typed.voice === "") return "Write which voice the speaking model uses.";
  return local && typed.key !== "" ? "A server on this Mac gets no key. Leave the key empty." : null;
}

function customOf({ baseUrl, hearModel, speakModel, voice }: Typed): CustomVoiceService {
  return { baseUrl, ...(hearModel === "" ? {} : { hearModel }), ...(speakModel === "" ? {} : { speakModel }), ...(voice === "" ? {} : { voice }) };
}

async function save({ api, service, edit, flush, reload }: ConnectFormDeps, typed: Typed): Promise<string | undefined> {
  if (service.custom === true) {
    let before: VoiceSettings["cloud"];
    edit((next) => {
      before = next.cloud;
      next.cloud = { ...cloudOf(next), custom: customOf(typed) };
    });
    if (!(await flush())) {
      edit((next) => {
        if (before === undefined) delete next.cloud;
        else next.cloud = before;
      });
      return "Not saved: Engine did not take this address.";
    }
  }
  if (typed.key !== "") {
    const r = await storeKey(api, voicePageId(service.id), typed.key);
    const unsaved = service.custom === true ? "The address is saved, but the key is not" : "Not saved";
    if (r.kind === "not-stored") return `${unsaved}: ${r.detail}`;
    if (r.kind !== "ok") return `${unsaved}: the engine is not reachable.`;
  }
  await reload();
  edit((next) => connect(next, service.id));
  await flush();
  return undefined;
}

export function connectForm(deps: ConnectFormDeps): HTMLElement {
  const { api, service, isChange } = deps;
  const isCustom = service.custom === true;
  const input = (type: "text" | "password", name: string, value: string, placeholder: string): HTMLInputElement =>
    textField({ type, name, value, placeholder, attrs: { autocomplete: "off", spellcheck: "false" } });
  const key = input("password", "service-key", "", isCustom ? "Only if the server asks for one" : "Paste your API key");
  const inputs = isCustom ? CUSTOM_FIELDS.map((f) => ({ ...f, input: input("text", f.name, deps.custom?.[f.id] ?? "", f.placeholder) })) : [];
  const typed = (): Typed => {
    const of = (id: FieldId): string => (id === "key" ? key : inputs.find((f) => f.id === id)?.input)?.value.trim() ?? "";
    return { baseUrl: of("baseUrl"), hearModel: of("hearModel"), speakModel: of("speakModel"), voice: of("voice"), key: of("key") };
  };
  const submit = button(isCustom ? "Save" : isChange ? "Save key" : "Connect", { kind: isCustom || isChange ? "primary" : "connect", attrs: { name: "service-save" } });
  submit.type = "submit";
  const page = service.keyPage;
  const link = page === undefined || !isHttpUrl(page, { httpsOnly: true }) ? null : button("Get a key", { kind: "link", onClick: () => background(openLink(api, page), "settings/voice/connect-form") });
  const note = h("p", { attrs: { role: "status", "data-note": "connect" } });
  const say = (text: string, isProblem = true): void => {
    note.className = isProblem ? "error" : "hint";
    note.textContent = text;
    note.hidden = text === "";
  };
  say("");
  const lock = (on: boolean): void => { for (const el of [key, submit, ...inputs.map((f) => f.input)]) el.disabled = on; };
  const box = h("form", { className: "card sp-form", attrs: { "aria-label": `Connect ${service.label}` } }, [
    h("p", { className: "hint", text: KEY_NOTE }),
    ...inputs.map((f) => field(f.label, f.input, undefined, true)),
    field("API key", h("div", { className: "key-entry" }, [key, submit]), undefined, true),
    note,
    isChange ? null : beforeConnect(service),
    link === null ? null : h("div", { className: "row" }, [link]),
  ]);
  const run = async (): Promise<void> => {
    const now = typed();
    const problem = formProblem(now, service);
    if (problem !== null) return say(problem);
    say("Saving…", false);
    lock(true);
    const failed = await save(deps, now).finally(() => lock(false));
    if (failed !== undefined) {
      say(failed);
      return submit.focus();
    }
    say("");
    key.value = "";
    for (const f of inputs) f.input.defaultValue = f.input.value;
    deps.onDone();
  };
  box.addEventListener("submit", (e) => {
    e.preventDefault();
    background(run(), "settings/voice/connect-form");
  });
  return box;
}
