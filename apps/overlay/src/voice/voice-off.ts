import { withVoiceOn } from "../onboarding/usage.js";
import { updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { button } from "../ui/index.js";
import { VOICE_DISABLED } from "./auto-enable.js";
import { pillLabel } from "./quick-voice.js";

export const OFFER_LINGER_MS = 10_000;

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
  startVoice(): void;
}

export interface Linger {
  start(ms: number): void;
  offer(surface: OfferSurface): void;
  dropOffer(): void;
  end(): void;
}

export function createLinger(deps: LingerDeps): Linger {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let up: { surface: OfferSurface } | undefined;
  const start = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(deps.over, ms);
  };
  const dropOffer = (): void => {
    const was = up;
    up = undefined;
    was?.surface.setOffer(null);
  };
  return {
    start,
    offer(surface) {
      if (up !== undefined) return;
      const mine = { surface };
      const failed = (): void => {
        if (up !== mine) return;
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
      up = mine;
      surface.setOffer({ text: pillLabel("error", VOICE_DISABLED), button: act });
      start(OFFER_LINGER_MS);
    },
    dropOffer,
    end() {
      clearTimeout(timer);
      dropOffer();
    },
  };
}
