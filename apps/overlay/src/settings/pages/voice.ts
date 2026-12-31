import { LANGUAGE_PACKS, parseVoiceLanguage } from "../../onboarding/language.js";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "../../proactive/api.js";
import { createFallbackSlots } from "../../voice/fallback.js";
import { pageInfo } from "../page-list.js";
import { listeningSection, proactivitySection } from "../sections-voice.js";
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
      openLibrary: (from) => ctx.open("voice-models", { id: from, label: pageInfo("voice-models").label }),
      flush: async () => {
        await ctx.controller().flush();
        return !ctx.controller().unsaved();
      },
    });
    live.refresh();
    return {
      controls: { voice: live, proactive: { status: () => fetchProactiveStatus(api), unmute: () => unmuteToday(api), restore: (key) => restoreTrigger(api, key) } },
      onSaved: live.refresh,
      onFocus: live.refresh,
      onOpen: () => { orb.wake(); live.refresh(); },
      onLeave: live.hush,
    };
  },
};
