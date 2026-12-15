/**
 * Voice turns itself on when the user starts it while it is off (live test 2026-12-12: the mic
 * button asked for the microphone, then said "turn voice on in Settings"; the Talk shortcut did
 * the same in the pill). While settings `voice.enabled` is off the daemon has no `/voice` socket
 * at all, so the order matters: a start the user just made (button, shortcut, onboarding's Talk)
 * first makes sure voice is on in the Engine, storing it if it is off (using voice is the user's
 * yes), and only then connects.
 *
 * Only that start turns voice on. Nothing the daemon does afterwards (a session it ends because
 * voice was switched off in Settings) can turn it back on: this module never sees it.
 *
 * Runtime state shared (gate 2): settings.voice.enabled in the daemon (it applies a save at
 * once: hub.setEnabled before PUT /settings answers) and the shell's bound Talk shortcut (the
 * caller's `ensureOn` asks the shell to re-read the hotkeys when it turned voice on).
 *
 * DOM-free and Tauri-free.
 */

/** The overlay's "voice is off" detail: shown as "turn voice on in Settings" (voice/mount.ts). */
export const VOICE_DISABLED = "voice_disabled";

export interface VoiceAutoEnableDeps {
  /**
   * Make sure voice is on in the Engine, turning it on if it is off; true once it is on. Must
   * not throw (a rejection counts as false).
   */
  ensureOn(): Promise<boolean>;
  /** Voice is on: start the session (it connects now). */
  connect(): void;
  /** Voice could not be turned on: show the "voice is off" error. */
  failed(): void;
}

export interface VoiceAutoEnable {
  /** Voice is being checked or turned on for a start: the session counts as on (the pill stays, the same key cancels). */
  readonly pending: boolean;
  /** The user asked for voice (button, shortcut, Talk): make sure it is on, then connect. */
  userStarted(): void;
  /** The user stopped voice: a pending start no longer connects. */
  cancel(): void;
}

export function createVoiceAutoEnable(deps: VoiceAutoEnableDeps): VoiceAutoEnable {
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
      const done = (ok: boolean): void => {
        if (mine !== run) return; // stopped or started again meanwhile
        pending = false;
        if (ok) deps.connect();
        else deps.failed();
      };
      deps.ensureOn().then(done, () => done(false));
    },
    cancel() {
      run += 1;
      pending = false;
    },
  };
}
