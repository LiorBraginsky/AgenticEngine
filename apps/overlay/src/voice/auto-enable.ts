/**
 * Voice never turns itself on (owner's decision after the live run of 2026-12-15). While settings
 * `voice.enabled` is off the daemon has no `/voice` socket at all, so a start the user makes (mic
 * button, Alt+V, the palette's voice command, the Talk shortcut) first reads whether voice is on
 * (one GET, as a start made before) and only then connects. With voice off it connects nothing,
 * writes nothing and shows that voice is off, with the way to turn it on.
 *
 * Only explicit choices turn voice on: the switch in Settings → Voice, the "Turn voice on" button
 * in Settings → Shortcuts, and picking Talk as the main way in onboarding (usage.ts withChoice).
 * Picking Talk in Settings does not (usage.ts withMainWay).
 *
 * Runtime state read (gate 2): whether the daemon's /voice gate is open (voiceHub.enabled: the
 * Settings switch, or AGENTIC_VOICE=1). GET /settings/turns reports exactly that; GET /settings
 * reports only the stored switch.
 *
 * DOM-free and Tauri-free.
 */
import { loadTurns, type SettingsApiDeps } from "../settings/api.js";

/** The overlay's "voice is off" detail: shown as "turn voice on in Settings" (voice/mount.ts, quick-voice.ts). */
export const VOICE_DISABLED = "voice_disabled";

/** Whether voice is on in the Engine (its /voice accepts a socket); undefined when it could not be asked. Reads only. */
export async function engineVoiceOn(api: SettingsApiDeps): Promise<boolean | undefined> {
  const r = await loadTurns(api);
  return r.kind === "ok" ? r.view.voice.enabled : undefined;
}

export interface VoiceStartCheckDeps {
  /** Whether voice is on in the Engine (engineVoiceOn). Must not throw (a rejection counts as unknown). */
  voiceOn(): Promise<boolean | undefined>;
  /** Voice is on, or the Engine could not say: start the session (it connects now; a refusal shows as its own error). */
  connect(): void;
  /** Voice is off: show it. Nothing connects. */
  off(): void;
}

export interface VoiceStartCheck {
  /** A start is being checked: the session counts as on (the pill stays, the same key cancels). */
  readonly pending: boolean;
  /** The user asked for voice (button, shortcut, Talk): connect if voice is on, else say it is off. */
  userStarted(): void;
  /** The user stopped voice: a pending start no longer connects. */
  cancel(): void;
}

export function createVoiceStartCheck(deps: VoiceStartCheckDeps): VoiceStartCheck {
  // Bumped by every start and cancel: an older check must not act for a newer one.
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
        if (mine !== run) return; // stopped or started again meanwhile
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
