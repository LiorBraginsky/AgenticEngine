/**
 * First-run steps only the webview sees (microphone, onboarding), noted in the Engine's log by
 * the shell (sidecar.rs note_event). Fixed names, never text: the shell refuses any other.
 * Keep in step with sidecar.rs EVENT_NAMES.
 */
export const NOTE_EVENTS = [
  "mic-opened",
  "mic-unavailable",
  "voice-turned-on",
  "onboarding-done-talk",
  "onboarding-done-type",
  "onboarding-picks-not-saved",
] as const;
export type NoteEvent = (typeof NOTE_EVENTS)[number];

export type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Best effort: an older shell, or no shell (the dev gallery), is not an error. */
export function noteEvent(invoke: Invoke, name: NoteEvent): void {
  try {
    invoke("note_event", { name }).catch(() => {/* best effort */});
  } catch {
    /* best effort */
  }
}

/** A mic capture that notes, once per opening, whether the microphone opened. */
export function notingCapture<C extends { start(onFrame: (frame: Int16Array) => void): Promise<void>; stop(): void }>(
  capture: C,
  note: (name: "mic-opened" | "mic-unavailable") => void,
): { start: C["start"]; stop: C["stop"] } {
  return {
    start: (onFrame) =>
      capture.start(onFrame).then(
        () => note("mic-opened"),
        (err: unknown) => {
          note("mic-unavailable");
          throw err;
        },
      ),
    stop: () => capture.stop(),
  };
}
