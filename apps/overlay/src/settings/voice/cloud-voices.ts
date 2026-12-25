import type { VoiceServiceView } from "@agentic/contracts";
import type { PickGroup, PickRow } from "../../ui/index.js";
import { listed, neededModels } from "./choices.js";
import { canSpeak, cloudOf, connectedServices, speakWith, textGoesTo } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { inUse, type TileOptions } from "./menu.js";
import { labelOf } from "./models-text.js";
import { REASON_WORDS } from "./player.js";
import type { VoicePage } from "./services-store.js";
import { listenButton } from "./speaker.js";

const speaking = (s: Screen): VoiceServiceView[] => connectedServices(s).filter((x) => canSpeak(s.voice, x));
const searchable = (s: Screen): string[] => speaking(s).filter((x) => x.listsVoices).map((x) => x.id);

function voiceRow(s: Screen, key: string, service: VoiceServiceView, v: { id: string; name: string; note?: string | undefined; sample: boolean }): PickRow {
  const now = cloudOf(s.voice).speak;
  return {
    id: `${service.id} ${v.id}`,
    label: v.name,
    lead: "wave",
    note: v.note === undefined || v.note === "" ? service.label : `${service.label}, ${v.note}`,
    ...inUse(now?.service === service.id && now.voice === v.id),
    ...(v.sample ? { side: listenButton(s, { service: service.id, voice: v.id }, v.name) } : {}),
    pick: () => s.edit((voice) => speakWith(voice, { service: service.id, voice: v.id, name: v.name }), `menu ${key}`),
  };
}

function ownVoice(s: Screen, key: string, service: VoiceServiceView): PickGroup {
  const id = service.custom === true ? cloudOf(s.voice).custom?.voice : undefined;
  return id === undefined
    ? { rows: [], status: `${service.label} does not list its voices.` }
    : { rows: [voiceRow(s, key, service, { id, name: id, sample: false })], isUnfiltered: true };
}

function statusOf(page: VoicePage): Pick<PickGroup, "status" | "isProblem"> {
  if (page.loading) return page.rows.length === 0 ? { status: "Loading voices…" } : {};
  if (page.problem !== undefined) return { status: REASON_WORDS[page.problem], isProblem: true };
  return page.rows.length === 0 ? { status: "No voices found." } : {};
}

function voicesOf(s: Screen, key: string, service: VoiceServiceView): PickGroup {
  const name = textGoesTo(service.label);
  if (!service.listsVoices) return { name, ...ownVoice(s, key, service) };
  const page = s.services.voices(service.id);
  const more: PickRow = {
    id: `more ${service.id}`,
    label: page.loading ? "Loading…" : `More voices from ${service.label}`,
    isDisabled: page.loading,
    staysOpen: true,
    pick: () => s.services.more(service.id),
  };
  return { name, rows: [...page.rows.map((v) => voiceRow(s, key, service, v)), ...(page.next === undefined ? [] : [more])], ...statusOf(page) };
}

export function cloudVoices(s: Screen, key: string): Pick<TileOptions, "content" | "find" | "onOpen"> {
  const lists = searchable(s);
  return {
    onOpen: () => s.services.search(lists, ""),
    find: lists.length === 0 ? undefined : { label: "Find a voice", onInput: (q) => s.services.search(lists, q, true) },
    content: () => {
      const offers = speaking(s);
      const local = neededModels({ ...s.voice, cloud: { services: [] } }, "cloud").speak;
      return {
        isWaiting: lists.some((id) => s.services.voices(id).loading),
        groups: offers.length === 0
          ? [{ rows: [], status: "No connected service speaks yet. Connect one below to choose its voices here." }]
          : offers.map((x) => voicesOf(s, key, x)),
        pinned: [{
          id: "local",
          label: listed(local.map((id) => labelOf(s, id))),
          note: "On this Mac, free",
          lead: "laptop",
          ...inUse(cloudOf(s.voice).speak === undefined),
          pick: () => {
            s.edit((voice) => speakWith(voice, null), `menu ${key}`);
            s.fetch(local);
          },
        }],
      };
    },
  };
}
