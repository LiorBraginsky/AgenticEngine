import { LANGUAGE_PACKS, parseVoiceLanguage } from "../../onboarding/language.js";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "../../proactive/api.js";
import { createFallbackSlots } from "../../voice/fallback.js";
import { sentItem, serviceItem } from "../model-service.js";
import { pageInfo } from "../page-list.js";
import { listeningSection, proactivitySection } from "../sections-voice.js";
import { hasChat } from "../service-offer.js";
import { createVoiceLive } from "../voice/live.js";
import { VOICE_PARTS } from "../voice/page.js";
import { createStageOrb } from "../voice/stage-orb.js";
import type { SettingsPage } from "./page.js";

function languageOf(lang: string): string {
  const known = parseVoiceLanguage(lang);
  return known === undefined ? lang : LANGUAGE_PACKS[known].english;
}

export const voice: SettingsPage = {
  cards: (view, draft, _ui, cb) => [cb.voice?.show("main", view, draft, cb) ?? null, listeningSection(draft, cb), proactivitySection(view, draft, cb)],
  mount(_host, ctx) {
    const { api } = ctx;
    const orb = createStageOrb();
    const live = createVoiceLive({
      api,
      draw: VOICE_PARTS,
      fallbacks: createFallbackSlots((model) => live.retry(model), languageOf),
      orb,
      openLibrary: (from) => ctx.open("get-voice", { id: from, label: pageInfo("get-voice").label }),
      openVoice: () => ctx.open("voice"),
      openService: (view, service) => {
        if (hasChat(view, service) && service.keyProvider !== undefined) ctx.open("service", serviceItem(view, service.keyProvider));
        else ctx.open("voice");
      },
      openSent: (view, id) => ctx.open("service-data", sentItem(view, id)),
      flush: async () => {
        await ctx.controller().flush();
        return !ctx.controller().unsaved();
      },
    });
    live.refresh();
    return {
      controls: { voice: live, proactive: { status: () => fetchProactiveStatus(api), unmute: () => unmuteToday(api), restore: (key) => restoreTrigger(api, key) } },
      inner: {
        listens: { onOpen: () => { live.opened("listens"); live.refresh(); }, onLeave: live.left },
        speaks: { onOpen: () => { live.opened("speaks"); live.refresh(); }, onLeave: live.left },
        "get-voice": { onOpen: () => { live.opened("library"); live.refresh(); }, onLeave: live.left },
      },
      onSaved: (settings) => { live.saved(settings); live.refresh(); },
      onFocus: live.refresh,
      onOpen: () => { orb.wake(); live.refresh(); },
      onLeave: live.hush,
    };
  },
};
