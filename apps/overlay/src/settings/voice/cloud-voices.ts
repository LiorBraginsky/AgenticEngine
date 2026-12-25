import type { VoiceServiceView } from "@agentic/contracts";
import { icon } from "../../ui/ds.js";
import { h } from "../dom.js";
import { listed, neededModels } from "./choices.js";
import { canSpeak, cloudOf, connectedServices, speakWith, textGoesTo } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { menuItem, popover } from "./menu.js";
import { labelOf } from "./models-text.js";
import { REASON_WORDS } from "./player.js";
import { listenButton } from "./speaker.js";

const speaking = (s: Screen): VoiceServiceView[] => connectedServices(s).filter((x) => canSpeak(s.voice, x));
const searchable = (s: Screen): string[] => speaking(s).filter((x) => x.listsVoices).map((x) => x.id);

export const openCloudVoices = (s: Screen): void => s.services.search(searchable(s), "");

function voiceItem(s: Screen, key: string, service: VoiceServiceView, v: { id: string; name: string; note?: string | undefined; sample: boolean }): HTMLElement {
  const now = cloudOf(s.voice).speak;
  const on = now?.service === service.id && now.voice === v.id;
  return menuItem({
    id: `${service.id} ${v.id}`,
    title: v.name,
    lead: "wave",
    note: v.note === undefined || v.note === "" ? service.label : `${service.label}, ${v.note}`,
    on,
    ...(on ? { mark: "In use" } : {}),
    aside: v.sample ? listenButton(s, { service: service.id, voice: v.id }, v.name) : null,
    pick: () => s.edit((voice) => speakWith(voice, { service: service.id, voice: v.id, name: v.name }), `menu ${key}`),
  });
}

function ownVoice(s: Screen, key: string, service: VoiceServiceView): HTMLElement {
  const id = service.custom === true ? cloudOf(s.voice).custom?.voice : undefined;
  return id === undefined
    ? h("p", { className: "hint v-pop-note", text: `${service.label} does not list its voices.` })
    : voiceItem(s, key, service, { id, name: id, sample: false });
}

function voicesOf(s: Screen, key: string, service: VoiceServiceView): (Node | null)[] {
  const head = h("p", { className: "hint v-pop-note", attrs: { "data-note": "text-leaves" }, text: textGoesTo(service.label) });
  if (!service.listsVoices) return [head, ownVoice(s, key, service)];
  const page = s.services.voices(service.id);
  const more = h("button", { className: "v-item v-more", text: page.loading ? "Loading…" : `More voices from ${service.label}`, attrs: { type: "button", name: `more ${service.id}` } });
  more.disabled = page.loading;
  more.addEventListener("click", () => s.services.more(service.id));
  return [
    head,
    ...page.rows.map((v) => voiceItem(s, key, service, v)),
    page.problem === undefined ? null : h("p", { className: "error v-pop-note", attrs: { role: "status" }, text: REASON_WORDS[page.problem] }),
    page.loading && page.rows.length === 0 ? h("p", { className: "hint v-pop-note", attrs: { role: "status" }, text: "Loading voices…" }) : null,
    !page.loading && page.rows.length === 0 && page.problem === undefined ? h("p", { className: "hint v-pop-note", attrs: { role: "status" }, text: "No voices found." }) : null,
    page.next === undefined ? null : more,
  ];
}

function searchField(s: Screen): HTMLElement {
  const input = h("input", { attrs: { type: "text", name: "find-voice", placeholder: "Find a voice", "aria-label": "Find a voice", autocomplete: "off", spellcheck: "false" } });
  input.value = s.services.query();
  input.addEventListener("input", () => s.services.search(searchable(s), input.value, true));
  return h("div", { className: "v-find-field" }, [icon("search", 16), input]);
}

export function cloudVoices(s: Screen, key: string, label: string): HTMLElement {
  const offers = speaking(s);
  const isLocal = cloudOf(s.voice).speak === undefined;
  const local = neededModels({ ...s.voice, cloud: { services: [] } }, "cloud").speak;
  const box = popover(s, key, label, [
    searchable(s).length === 0 ? null : searchField(s),
    offers.length === 0
      ? h("p", { className: "hint v-pop-note", text: "No connected service speaks yet. Connect one below to choose its voices here." })
      : h("div", { className: "v-scroll", attrs: { "data-scroll": "" } }, offers.flatMap((x) => voicesOf(s, key, x)).filter((n): n is Node => n !== null)),
    h("div", { className: "v-pop-foot" }, [menuItem({
      id: "local",
      title: listed(local.map((id) => labelOf(s, id))),
      note: "On this Mac, free",
      lead: "laptop",
      on: isLocal,
      ...(isLocal ? { mark: "In use" } : {}),
      pick: () => {
        s.edit((voice) => speakWith(voice, null), `menu ${key}`);
        s.fetch(local);
      },
    })]),
  ]);
  box.classList.add("v-pop-wide");
  return box;
}
