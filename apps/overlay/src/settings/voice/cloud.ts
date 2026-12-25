import { block, field, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { cloudOf, canHear, connectedServices, hearWith, serviceLabel, textGoesTo, voiceGoesTo } from "./cloud-choice.js";
import { neededModels, listed } from "./choices.js";
import { cloudVoices, openCloudVoices } from "./cloud-voices.js";
import type { Screen } from "./live.js";
import { isReady } from "./load.js";
import { loadControl, loadFor } from "./load-control.js";
import { menuItem, popover, tile } from "./menu.js";
import { labelOf } from "./models-text.js";
import { services } from "./services.js";
import { speakerRows } from "./speaker.js";
import { helperIds } from "./stage.js";

const state = (text: string): HTMLElement => h("span", { className: "v-state", text });

function helpersLoad(s: Screen, key: string): HTMLElement {
  const ids = helperIds(s);
  return s.island(
    () => String(isReady(loadFor(s, { ids: [], helpers: ids }))),
    () => (isReady(loadFor(s, { ids: [], helpers: ids })) ? h("span", { attrs: { hidden: "" } }) : loadControl(s, { key: `${key}-helpers`, look: "tile", what: "what Engine needs to hear when you talk", ids: [], helpers: ids })),
  );
}

function hearRow(s: Screen): HTMLElement {
  const key = "cloud-hear";
  const name = nameOf("listens-with");
  const now = cloudOf(s.voice).hear?.service;
  const offers = connectedServices(s).filter((x) => canHear(s.voice, x));
  const own = neededModels({ ...s.voice, cloud: { services: [] } }, "cloud").hear;
  const local = listed(own.map((id) => labelOf(s, id)));
  const pick = (service: string | null) => (): void => {
    s.edit((voice) => hearWith(voice, service), `menu ${key}`);
    s.fetch([...(service === null ? own : []), ...helperIds(s)]);
  };
  const menu = (): HTMLElement => popover(s, key, name, [
    offers.length === 0 ? h("p", { className: "hint v-pop-note", text: "Connect a service below to choose it here." }) : null,
    ...offers.map((x) => menuItem({ id: x.id, title: x.label, note: voiceGoesTo(x.label), on: x.id === now, ...(x.id === now ? { mark: "In use" } : {}), pick: pick(x.id) })),
    h("div", { className: "v-pop-foot" }, [menuItem({ id: "local", title: local, note: "On this Mac, free. Your voice stays here.", on: now === undefined, ...(now === undefined ? { mark: "In use" } : {}), pick: pick(null) })]),
  ]);
  const box = tile(s, {
    key, label: name, title: now === undefined ? local : serviceLabel(s, now), lead: "mic", menu,
    state: now === undefined ? [loadControl(s, { key, look: "tile", what: local, ids: own, helpers: helperIds(s) })] : [state("Cloud"), helpersLoad(s, key)],
  });
  return setting("listens-with", field(name, box, now === undefined ? "Your voice stays on this Mac." : voiceGoesTo(serviceLabel(s, now))));
}

function speakRows(s: Screen): HTMLElement[] {
  const key = "cloud-speak";
  const name = nameOf("speaks-with");
  const now = cloudOf(s.voice).speak;
  const { speak: ids } = neededModels(s.voice, "cloud");
  const what = listed(ids.map((id) => labelOf(s, id)));
  const box = tile(s, {
    key, label: name, title: now?.name ?? what, lead: "wave",
    state: [now === undefined ? loadControl(s, { key, look: "tile", what, ids }) : state(serviceLabel(s, now.service))],
    menu: () => cloudVoices(s, key, name),
    onOpen: () => openCloudVoices(s),
  });
  return [
    setting("speaks-with", field(name, box, now === undefined ? "Answers are spoken on this Mac." : textGoesTo(serviceLabel(s, now.service)))),
    ...speakerRows(s, ids, "cloud"),
  ];
}

function approveNote(s: Screen): HTMLElement | null {
  if (cloudOf(s.voice).hear === undefined) return null;
  return h("p", { className: "hint", attrs: { "data-note": "approve" }, text: "To approve something, press the button on its card. A spoken yes is not enough while a service hears you." });
}

export function cloud(s: Screen): (Node | null)[] {
  return [block("For every language", [hearRow(s), approveNote(s), ...speakRows(s)]), services(s)];
}
