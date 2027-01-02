import { brandOf, connectRows, LOCAL, macServers, modelRows, serviceItem, serviceRows } from "./model-service.js";
import type { BrowseModels } from "./one-key-row.js";
import type { Known } from "./one-key.js";
import { whereIs, type PageId } from "./page-list.js";
import type { Place } from "./reveal.js";
import type { Found } from "./search.js";
import { serviceIn, voiceServices } from "./service-offer.js";
import type { PageItem } from "./tabs.js";
import type { EngineModelsView } from "./types.js";
import { isListed, voicePageId } from "./voice/cloud-choice.js";
import { isOffered } from "./voice/load.js";

export interface FindsDeps {
  known: Known;
  thinking: EngineModelsView | undefined;
  go(page: PageId, item?: PageItem, at?: Place): void;
  browse: BrowseModels | undefined;
}

const SERVICE = "service provider connect api key";
const MODEL = "model ai llm";
const VOICE = { stt: "voice model listens hears speech", tts: "voice model speaks speech" } as const;

export function findsOf({ known, thinking, go, browse }: FindsDeps): Found[] {
  const { view, models } = known;
  const mac = serviceItem(view, LOCAL);
  const onMac = `Models, ${mac.label}`;
  const openMac = (id: string) => (): void => go("service", mac, { item: `mac ${id}` });
  const isHere = (state: { state: string } | undefined): boolean => state !== undefined && !["missing", "builtin"].includes(state.state);

  const services = [
    ...serviceRows(view).map(({ id, name }) => ({ id, name, where: "Models, Services" })),
    ...connectRows(view).map(({ id, name }) => ({ id, name, where: whereIs("connect") })),
    ...macServers(view).map(({ id, name }) => ({ id, name, where: onMac })),
  ].map(({ id, name, where }): Found => ({
    id: `service ${id}`, name, where, words: SERVICE, open: () => go("service", serviceItem(view, id)),
  }));
  const forVoice = voiceServices(known).map((s): Found => {
    const id = voicePageId(s.id);
    return { id: `service ${id}`, name: s.label, where: isListed(view.settings.voice, s.id) ? "Models, Services" : whereIs("connect"), words: `${SERVICE} voice`, open: () => go("service", serviceItem(view, id, serviceIn(known, id))) };
  });
  const mine = modelRows(view).map((m): Found => ({ id: `model ${m.ref}`, name: m.name, where: whereIs("thinks"), words: `${MODEL} ${brandOf(m.service.name)}`, open: () => go("thinks", undefined, { item: m.ref }) }));
  const downloads = (thinking?.canDownload === true ? thinking.models : []).map((m): Found => {
    const here = isHere(thinking?.states[m.id]);
    return { id: `download ${m.id}`, name: m.name, where: here ? onMac : whereIs("get-models"), words: MODEL, open: here ? openMac(m.id) : (): void => go("get-models", undefined, { item: `mac ${m.id}` }) };
  });
  const voices = view.catalog.voiceModels.filter((m) => isOffered(models, m.id)).map((m): Found => {
    const here = isHere(models?.states[m.id]);
    if (m.sizeMb === 0) {
      const page = m.stage === "stt" ? "listens" : "speaks";
      return { id: `voice ${m.id}`, name: m.label, where: whereIs(page), words: VOICE[m.stage], open: () => go(page, undefined, { item: `voice ${m.id}` }) };
    }
    return { id: `voice ${m.id}`, name: m.label, where: here ? onMac : whereIs("get-voice"), words: VOICE[m.stage], open: here ? openMac(m.id) : (): void => { browse?.(m.stage); go("get-voice", undefined, { item: `voice ${m.id}` }); } };
  });
  return [...services, ...forVoice, ...mine, ...downloads, ...voices];
}
