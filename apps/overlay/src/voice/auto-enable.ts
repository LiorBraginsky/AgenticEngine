import { loadTurns, type SettingsApiDeps } from "../settings/api.js";

export const VOICE_DISABLED = "voice_disabled";

export async function engineVoiceOn(api: SettingsApiDeps): Promise<boolean | undefined> {
  const r = await loadTurns(api);
  return r.kind === "ok" ? r.view.voice.enabled : undefined;
}

export interface VoiceStartCheckDeps {
  voiceOn(): Promise<boolean | undefined>;
  connect(): void;
  off(): void;
}

export interface VoiceStartCheck {
  readonly pending: boolean;
  userStarted(): void;
  cancel(): void;
}

export function createVoiceStartCheck(deps: VoiceStartCheckDeps): VoiceStartCheck {
  let run = 0;
  let pending = false;
  return {
    get pending() {
      return pending;
    },
    userStarted() {
      pending = true;
      const mine = ++run;
      const done = (on: boolean | undefined): void => {
        if (mine !== run) return;
        pending = false;
        if (on === false) deps.off();
        else deps.connect();
      };
      deps.voiceOn().then(done, () => done(undefined));
    },
    cancel() {
      run += 1;
      pending = false;
    },
  };
}
