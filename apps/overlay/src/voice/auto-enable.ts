/**
 * Voice turns itself on when it is used while off (live test 2026-12-12: the mic button asked for
 * the microphone, then said "turn voice on in Settings"; the Talk shortcut did the same in the
 * pill). The daemon refuses a session with "voice_disabled" while settings `voice.enabled` is
 * off; using voice is the user's yes, so the overlay stores `voice.enabled: true` and starts the
 * session again, once.
 *
 * Runtime state shared (gate 2): settings.voice.enabled in the daemon (it applies a save at
 * once: hub.setEnabled before PUT /settings answers) and the shell's bound Talk shortcut (the
 * caller's `enable` asks the shell to re-read the hotkeys).
 *
 * DOM-free and Tauri-free. One try per start the user asked for: a second "voice_disabled"
 * (the environment keeps voice off, the save was refused) is shown as the error it is.
 */

/** The daemon's code for "voice is off" (voice hub, VoiceWorkerError "voice_disabled"). */
export const VOICE_DISABLED = "voice_disabled";

export interface VoiceAutoEnableDeps {
  /** Store voice on in the Engine; true once it is on. Must not throw (a rejection counts as false). */
  enable(): Promise<boolean>;
  /** Start the voice session again. */
  restart(): void;
  /** Voice could not be turned on: show the "voice is off" error after all. */
  failed(): void;
}

export interface VoiceAutoEnable {
  /** Voice is being turned on: the session counts as on (the pill stays, the same key cancels). */
  readonly pending: boolean;
  /** A "voice is off" refusal of the session now starting would be fixed here, not shown. */
  readonly armed: boolean;
  /** The user asked for voice (button, shortcut): the next "voice is off" may be fixed once. */
  userStarted(): void;
  /**
   * A session ended with this error. True when it is being fixed here (the caller shows
   * "starting" instead of the error); false when the caller should show it.
   */
  sessionFailed(detail: string | undefined): boolean;
  /** The user stopped voice: a pending turn-on no longer starts a session. */
  cancel(): void;
}

export function createVoiceAutoEnable(deps: VoiceAutoEnableDeps): VoiceAutoEnable {
  let mayTry = false;
  // Bumped by every start and cancel: an older turn-on must not act for a newer one.
  let run = 0;
  let pending = false;
  return {
    get pending() {
      return pending;
    },
    get armed() {
      return mayTry;
    },
    userStarted() {
      run += 1;
      pending = false;
      mayTry = true;
    },
    sessionFailed(detail) {
      if (detail !== VOICE_DISABLED || !mayTry) return false;
      mayTry = false;
      pending = true;
      const mine = ++run;
      const done = (ok: boolean): void => {
        if (mine !== run) return; // stopped or started again meanwhile
        pending = false;
        if (ok) deps.restart();
        else deps.failed();
      };
      deps.enable().then(done, () => done(false));
      return true;
    },
    cancel() {
      run += 1;
      pending = false;
      mayTry = false;
    },
  };
}
