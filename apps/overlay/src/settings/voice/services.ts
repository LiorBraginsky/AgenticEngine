import type { VoiceServiceView } from "@agentic/contracts";
import { button, icon } from "../../ui/ds.js";
import { block, h, setting } from "../dom.js";
import type { VoiceSettings } from "./choices.js";
import { cloudOf, connect, disconnect, isConnected } from "./cloud-choice.js";
import { connectForm, startForm, takesNoKey } from "./connect-form.js";
import type { Screen } from "./live.js";

const KEY_WORDS: Readonly<Record<VoiceServiceView["key"], string>> = {
  present: "",
  missing: "Its key is missing.",
  denied: "macOS did not let Engine read its key.",
  unavailable: "Engine can't read the Keychain now.",
};

export const NOT_IN_ENGINE = "Not available in this version of Engine.";

export function keyProblem(voice: VoiceSettings, service: VoiceServiceView): string {
  if (service.custom !== true) return KEY_WORDS[service.key];
  if (!isConnected(voice, service)) return "It is not connected.";
  return service.key === "missing" || takesNoKey(cloudOf(voice).custom?.baseUrl ?? "") ? "" : KEY_WORDS[service.key];
}

function abilities(service: VoiceServiceView): string {
  const can = service.hears && service.speaks ? "Hears and speaks" : service.hears ? "Hears only" : "Speaks only";
  return [`${can}.`, service.note, service.terms?.text].filter(Boolean).join(" ");
}

function connectedWords(s: Screen, service: VoiceServiceView): string {
  if (service.custom === true && takesNoKey(cloudOf(s.voice).custom?.baseUrl ?? "")) return "Connected. It runs on this Mac and gets no key.";
  if (service.key !== "present") return service.key === "missing" ? "Connected without a key." : `Connected. ${KEY_WORDS[service.key]}`;
  return "Connected. The key stays in your Keychain if you disconnect.";
}

function about(s: Screen, service: VoiceServiceView): string {
  if (isConnected(s.voice, service)) return `${abilities(service)} ${connectedWords(s, service)}`;
  if (cloudOf(s.voice).services.includes(service.id)) return `${abilities(service)} ${KEY_WORDS[service.key]}`;
  return abilities(service);
}

function serviceRow(s: Screen, service: VoiceServiceView): HTMLElement {
  const connected = isConnected(s.voice, service);
  const form = s.ui.connecting?.service === service.id ? s.ui.connecting : null;
  const openForm = (): void => s.set({ connecting: startForm(s, service) }, service.custom === true ? "service-address" : "service-key");
  const press = (): void => {
    if (connected) s.edit((voice) => disconnect(voice, service.id), `service ${service.id}`);
    else if (service.key === "present" && service.custom !== true) s.edit((voice) => connect(voice, service.id), `service ${service.id}`);
    else openForm();
  };
  const act = button(connected ? "Disconnect" : "Connect", { onClick: press });
  act.name = `service ${service.id}`;
  act.setAttribute("aria-label", `${connected ? "Disconnect" : "Connect"} ${service.label}`);
  const change = button(service.custom === true ? "Change" : "Change key", { onClick: openForm });
  change.name = `change ${service.id}`;
  change.setAttribute("aria-label", `${change.textContent}: ${service.label}`);
  return h("li", { className: "v-service", attrs: { "data-service": service.id, "data-connected": String(connected) } }, [
    h("div", { className: "v-service-head" }, [
      h("span", { className: "v-lead" }, [icon(service.custom === true ? "plus" : "wave", 18)]),
      h("div", { className: "v-row-text" }, [h("span", { className: "field-label", text: service.label }), h("span", { className: "hint", text: about(s, service) })]),
      ...(form === null ? [connected ? change : null, act] : []),
    ]),
    form === null ? null : connectForm(s, service, form),
  ]);
}

function unknownRow(s: Screen, id: string): HTMLElement {
  return h("li", { className: "v-service", attrs: { "data-service": id } }, [h("div", { className: "v-service-head" }, [
    h("span", { className: "v-lead" }, [icon("wave", 18)]),
    h("div", { className: "v-row-text" }, [h("span", { className: "field-label", text: id }), h("span", { className: "hint", text: NOT_IN_ENGINE })]),
    button("Disconnect", { onClick: () => s.edit((voice) => disconnect(voice, id)) }),
  ])]);
}

export function services(s: Screen): HTMLElement {
  const known = s.services.list();
  const unknown = s.services.loaded() ? cloudOf(s.voice).services.filter((id) => !known.some((x) => x.id === id)) : [];
  const none = s.services.loaded() && known.length === 0 && unknown.length === 0;
  return setting("voice-setup", block("Services", [
    none ? h("p", { className: "hint", text: "This version of Engine has no cloud services yet." }) : null,
    h("ul", { className: "v-services" }, [...known.map((x) => serviceRow(s, x)), ...unknown.map((id) => unknownRow(s, id))]),
  ]));
}
