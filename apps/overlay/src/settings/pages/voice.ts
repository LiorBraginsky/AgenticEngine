import { LANGUAGE_PACKS, parseVoiceLanguage } from "../../onboarding/language.js";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "../../proactive/api.js";
import { createFallbackSlots } from "../../voice/fallback.js";
import { itemOf, sentItem } from "../model-service.js";
import { pageInfo } from "../page-list.js";
import { listeningSection } from "../sections-voice.js";
import { createVoiceLive } from "../voice/live.js";
import { VOICE_PARTS } from "../voice/page.js";
import { createStageOrb } from "../voice/stage-orb.js";
import type { SettingsPage } from "./page.js";

const RECHECK_MS = 3000;

function languageOf(lang: string): string {
  const known = parseVoiceLanguage(lang);
  return known === undefined ? lang : LANGUAGE_PACKS[known].english;
}

export const voice: SettingsPage = {
  cards: (view, draft, _ui, cb) => [cb.voice?.show("main", view, draft, cb) ?? null, listeningSection(draft, cb)],
  mount(_host, ctx) {
    const { api } = ctx;
    const orb = createStageOrb();
    const live = createVoiceLive({
      api,
      draw: VOICE_PARTS,
      fallbacks: createFallbackSlots((model) => live.retry(model), languageOf),
      orb,
      open: (page) => ctx.open(page),
      openLibrary: (from) => ctx.open("get-voice", { id: from, label: pageInfo("get-voice").label }),
      openVoice: () => ctx.open("voice"),
      openConnect: () => ctx.open("connect"),
      openService: (page, service) => ctx.open("service", itemOf(page, service)),
      openSent: (view, id) => ctx.open("service-data", sentItem(view, id)),
    });
    live.refresh();
    let watch: ReturnType<typeof setInterval> | undefined;
    const unwatch = (): void => clearInterval(watch);
    return {
      controls: { voice: live, proactive: { status: () => fetchProactiveStatus(api), unmute: () => unmuteToday(api), restore: (key) => restoreTrigger(api, key) } },
      inner: {
        languages: { onOpen: () => { live.opened("languages"); live.refresh(); }, onLeave: live.left },
        listens: { onOpen: () => { live.opened("listens"); live.refresh(); }, onLeave: live.left },
        speaks: { onOpen: () => { live.opened("speaks"); live.refresh(); }, onLeave: live.left },
        "get-voice": { onOpen: () => { live.opened("library"); live.refresh(); }, onLeave: live.left },
      },
      onSaved: (settings) => { live.saved(settings); live.refresh(); },
      onFocus: live.refresh,
      onOpen: () => {
        orb.wake();
        live.refresh();
        unwatch();
        watch = setInterval(() => { if (!document.hidden) live.recheck(); }, RECHECK_MS);
      },
      onLeave: () => { unwatch(); live.hush(); },
    };
  },
};
