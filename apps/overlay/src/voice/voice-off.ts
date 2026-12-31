import { withVoiceOn } from "../onboarding/usage.js";
import { formatSize } from "../onboarding/language.js";
import { updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { background } from "../lifecycle/background.js";
import { button } from "../ui/index.js";
import { VOICE_DISABLED } from "./auto-enable.js";
import { pillLabel } from "./quick-voice.js";
import type { DownloadSize } from "./voice-missing.js";

export const OFFER_LINGER_MS = 10_000;
export const SIZE_RECHECK_MS = 1_000;

export async function turnVoiceOn(api: SettingsApiDeps): Promise<boolean> {
  const { kind } = await updateSettings(api, ({ settings }) => (settings.voice.enabled ? null : withVoiceOn(settings)));
  return kind === "ok" || kind === "unchanged";
}

export interface VoiceOffer {
  text: string;
  button: HTMLButtonElement;
}

export interface OfferSurface {
  setOffer(offer: VoiceOffer | null): void;
}

export interface LingerDeps {
  over(): void;
  turnVoiceOn(): Promise<boolean>;
  downloadSize(): Promise<DownloadSize>;
  startVoice(): void;
}

export interface Linger {
  readonly asks: boolean;
  start(ms: number): void;
  offer(surface: OfferSurface): void;
  dropOffer(): void;
  end(): void;
}

export function createLinger(deps: LingerDeps): Linger {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let recheck: ReturnType<typeof setTimeout> | undefined;
  let up: { surface: OfferSurface; act: HTMLButtonElement } | undefined;
  const start = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(deps.over, ms);
  };
  const dropOffer = (): void => {
    const was = up;
    up = undefined;
    clearTimeout(recheck);
    was?.surface.setOffer(null);
  };
  return {
    get asks() {
      return up !== undefined && !up.act.disabled;
    },
    start,
    offer(surface) {
      if (up !== undefined) return;
      const off = pillLabel("error", VOICE_DISABLED);
      let first = true;
      const failed = (): void => {
        if (up !== mine) return;
        first = false;
        act.textContent = "Try again";
        act.disabled = false;
        surface.setOffer({ text: "Could not turn voice on.", button: act });
        start(OFFER_LINGER_MS);
      };
      const press = (): void => {
        act.disabled = true;
        clearTimeout(timer);
        deps.turnVoiceOn().then((on) => {
          if (!on) failed();
          else if (up !== undefined) deps.startVoice();
        }, failed);
      };
      const act = button("Turn voice on", { kind: "primary", onClick: press });
      const mine = { surface, act };
      up = mine;
      surface.setOffer({ text: off, button: act });
      start(OFFER_LINGER_MS);
      const nameSize = async (): Promise<void> => {
        const { mb, checking } = await deps.downloadSize();
        if (up !== mine || !first) return;
        if (mb > 0) surface.setOffer({ text: `${off} ${formatSize(mb)} download.`, button: act });
        if (checking) recheck = setTimeout(() => background(nameSize(), "voice/voice-off"), SIZE_RECHECK_MS);
      };
      background(nameSize(), "voice/voice-off");
    },
    dropOffer,
    end() {
      clearTimeout(timer);
      dropOffer();
    },
  };
}
