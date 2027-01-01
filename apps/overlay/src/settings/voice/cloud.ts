import type { PickContent } from "../../ui/index.js";
import { block, field, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { cloudOf, canHear, connectedServices, hearWith, serviceLabel, textGoesTo, voiceGoesTo } from "./cloud-choice.js";
import { neededModels, listed } from "./choices.js";
import { cloudLanguages } from "./cloud-languages.js";
import { cloudVoices } from "./cloud-voices.js";
import type { Screen } from "./live.js";
import { isReady } from "./load.js";
import { loadControl, loadFor } from "./load-control.js";
import { inUse, tile } from "./menu.js";
import { labelOf } from "./models-text.js";
import { services } from "./services.js";
import { speakerRows } from "./speaker-rows.js";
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
  const content = (): PickContent => ({
    groups: [{
      rows: offers.map((x) => ({ id: x.id, label: x.label, note: voiceGoesTo(x.label), ...inUse(x.id === now), pick: pick(x.id) })),
      ...(offers.length === 0 ? { status: "Connect a service below to choose it here." } : {}),
    }],
    pinned: [{ id: "local", label: local, note: "On this Mac, free. Your voice stays here.", ...inUse(now === undefined), pick: pick(null) }],
  });
  const box = tile(s, {
    key, label: name, title: now === undefined ? local : serviceLabel(s, now), lead: "mic", content,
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
    ...cloudVoices(s, key),
  });
  return [
    setting("speaks-with", field(name, box, now === undefined ? "Answers are spoken on this Mac." : textGoesTo(serviceLabel(s, now.service)))),
    ...cloudLanguages(s),
    ...speakerRows(s, ids, "cloud", now !== undefined),
  ];
}

export function cloud(s: Screen): (Node | null)[] {
  return [block("For every language", [hearRow(s), ...speakRows(s)]), services(s)];
}
