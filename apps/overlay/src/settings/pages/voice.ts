import { LANGUAGE_PACKS, parseVoiceLanguage } from "../../onboarding/language.js";
import { createFallbackSlots } from "../../voice/fallback.js";
import { createVoiceLive } from "../voice/live.js";
import { VOICE_PARTS } from "../voice/page.js";
import { createStageOrb } from "../voice/stage-orb.js";
import type { SettingsPage } from "./page.js";

function languageOf(lang: string): string {
  const known = parseVoiceLanguage(lang);
  return known === undefined ? lang : LANGUAGE_PACKS[known].english;
}

export const voice: SettingsPage = {
  cards: (view, draft, _ui, cb) => [cb.voice?.show("main", view, draft, cb) ?? null],
  mount(_host, ctx) {
    const orb = createStageOrb();
    const live = createVoiceLive({
      api: ctx.api,
      draw: VOICE_PARTS,
      fallbacks: createFallbackSlots((model) => live.retry(model), languageOf),
      orb,
      openLibrary: () => ctx.open("voice-models"),
      flush: async () => {
        await ctx.controller().flush();
        return !ctx.controller().unsaved();
      },
    });
    live.refresh();
    return { controls: { voice: live }, onSaved: live.refresh, onFocus: live.refresh, onOpen: () => { orb.wake(); live.refresh(); }, onLeave: live.hush };
  },
};
