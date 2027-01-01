import type { VoiceServiceView } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, status } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { block, field, h, keeper, setting } from "./dom.js";
import { KEY_PROBLEMS, keyItem, serviceItem } from "./model-service.js";
import type { BrowseModels, OneKey } from "./one-key-row.js";
import type { PageId } from "./page-list.js";
import type { ServicePart } from "./service-page.js";
import { voiceServiceAt, voiceServiceOf } from "./service-offer.js";
import type { PageItem } from "./tabs.js";
import type { SettingsView } from "./types.js";
import type { VoiceSettings } from "./voice/choices.js";
import { abilitiesOf, cloudOf, connect, disconnect, isListed, serviceIdOf } from "./voice/cloud-choice.js";
import { beforeConnect, connectForm } from "./voice/connect-form.js";
import { takesNoKey } from "./voice/service-trouble.js";

export interface VoiceServicePageDeps {
  api: SettingsApiDeps;
  oneKey: Pick<OneKey, "draw" | "known" | "hasServices" | "reload" | "ask">;
  open(page: PageId, item?: PageItem): void;
  edit(change: (voice: VoiceSettings) => void): void;
  flush(): Promise<boolean>;
  isHere(part: ServicePart, id: string): boolean;
  draw(): void;
}

export interface VoiceServicePage {
  open(id: string): void;
  leave(part: ServicePart): void;
  parts(v: SettingsView, part: ServicePart, id: string, data: HTMLElement | null, browse: BrowseModels | undefined): (HTMLElement | null)[];
}

const KEY_STAYS = "The key stays in your Keychain";
const NOT_IN_ENGINE = "Not available in this version of Engine.";
const inServices = (el: HTMLElement): HTMLElement => setting("services", el);

export function createVoiceServicePage({ api, oneKey, open, edit, flush, isHere, draw }: VoiceServicePageDeps): VoiceServicePage {
  const once = keeper();
  let visit = 0;
  let typing: { id: string; form: HTMLElement } | undefined;
  let seen: SettingsView | undefined;
  let done: { id: string; isChange: boolean } | undefined;

  const change = (mutate: (voice: VoiceSettings) => void): void => {
    done = undefined;
    edit(mutate);
    background(flush(), "settings/voice-service-page");
  };
  const itemOf = (v: SettingsView, id: string): PageItem => serviceItem(v, id, voiceServiceOf(oneKey.known(v), id));

  function onDone(part: ServicePart, id: string): void {
    if (seen === undefined || !isHere(part, id)) return;
    done = { id, isChange: part === "service-key" };
    if (part === "service-key") open("service", itemOf(seen, id));
    else {
      oneKey.ask(id);
      draw();
    }
    document.querySelector<HTMLElement>("[data-voice-done]")?.focus();
  }

  const form = (v: SettingsView, part: ServicePart, id: string, service: VoiceServiceView): HTMLElement => once("form", [part, id, visit], () => {
    const made = inServices(connectForm({
      api, service, isChange: part === "service-key", custom: cloudOf(v.settings.voice).custom, edit, flush, reload: oneKey.reload, onDone: () => onDone(part, id),
    }));
    typing = { id, form: made };
    return made;
  });
  const isHalfTyped = (id: string): boolean => typing?.id === id && [...typing.form.querySelectorAll("input")].some((i) => i.value !== i.defaultValue);

  const doneNote = (id: string): HTMLElement | null => (done?.id !== id ? null : once("done", done, () =>
    h("p", { className: "vm-ok", attrs: { role: "status", tabindex: "-1", "data-note": "connected", "data-voice-done": "" }, text: done?.isChange === true ? "✓ New key saved." : "✓ Connected. Now choose what it does for you." })));

  const leaveRow = (service: string, label: string, hint: string): HTMLElement => field(
    "Disconnect", button("Disconnect", { kind: "danger", onClick: () => change((voice) => disconnect(voice, service)), attrs: { name: `service ${service}`, "aria-label": `Disconnect ${label}` } }), hint, false,
    [{ title: "What changes", text: `Engine stops using ${label}. What it did goes back to the models on this Mac.` }],
  );

  const gone = (v: SettingsView, service: string): HTMLElement => once("gone", [service, isListed(v.settings.voice, service)], () => inServices(block("Connection", [
    h("p", { className: "hint", text: NOT_IN_ENGINE }), isListed(v.settings.voice, service) ? leaveRow(service, service, KEY_STAYS) : null,
  ])));

  function keyBlock(v: SettingsView, id: string, service: VoiceServiceView): HTMLElement {
    const custom = service.custom === true ? cloudOf(v.settings.voice).custom : undefined;
    return once("key", [service, custom], () => {
      const isServer = service.custom === true;
      const noKey = isServer && (service.key === "missing" || takesNoKey(custom?.baseUrl ?? ""));
      const problem = noKey ? undefined : KEY_PROBLEMS[service.key];
      const name = isServer ? "Change server" : "Change key";
      const press = button(name, { onClick: () => open("service-key", { ...keyItem(v, id, voiceServiceOf(oneKey.known(v), id)), label: name }), attrs: { name: `change ${service.id}`, "data-item": id } });
      const said = problem === undefined ? h("span", { className: "hint", text: isServer ? custom?.baseUrl ?? "" : "In the macOS Keychain" }) : status(problem, "warn");
      return inServices(block(isServer ? "Server" : "Key", [
        h("div", { className: "field" }, [h("span", { className: "field-text" }, [h("span", { className: "field-label", text: isServer ? "Address" : "API key" }), said]), press]),
        leaveRow(service.id, service.label, noKey ? "Its address stays saved" : KEY_STAYS),
      ]));
    });
  }

  const readyToConnect = (service: VoiceServiceView): HTMLElement => once("ready", service, () => inServices(block("Key", [
    field("API key", button("Connect", { kind: "connect", onClick: () => change((voice) => connect(voice, service.id)), attrs: { name: `service ${service.id}`, "aria-label": `Connect ${service.label}` } }), "In the macOS Keychain"),
    beforeConnect(service),
  ])));

  const about = (service: VoiceServiceView): HTMLElement => once("about", service, () => h("p", { className: "hint", attrs: { "data-note": "about" }, text: [`${abilitiesOf(service)}.`, service.note].filter(Boolean).join(" ") }));

  return {
    open(id) { if (!isHalfTyped(id)) visit += 1; },
    leave(part) { if (part === "service") done = undefined; },
    parts(v, part, id, data, browse) {
      seen = v;
      if (!oneKey.hasServices()) return [once("reading", id, () => h("p", { className: "hint", attrs: { role: "status" }, text: "Reading this service…" }))];
      const service = voiceServiceAt(oneKey.known(v), id);
      if (service === undefined) return [gone(v, serviceIdOf(id))];
      if (part === "service-key") return [form(v, part, id, service)];
      const { voice } = v.settings;
      const isIn = isListed(voice, service.id);
      if (isIn && (service.custom === true || service.key !== "missing")) return [doneNote(id), data, oneKey.draw(v, id, browse), keyBlock(v, id, service)];
      const isReady = service.custom !== true && service.key === "present";
      return [about(service), data, isReady ? readyToConnect(service) : form(v, part, id, service), isIn ? once("lost", service, () => inServices(block("Connection", [leaveRow(service.id, service.label, KEY_STAYS)]))) : null];
    },
  };
}
