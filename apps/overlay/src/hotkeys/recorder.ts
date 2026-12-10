/**
 * Click a shortcut, press the new keys: the one recorder used by Settings and onboarding.
 * Escape cancels; a key that can't be a shortcut reports why and keeps listening.
 *
 * WebKit (the macOS webview) does not focus a button on click, so its own keydown never fires
 * (live test 2026-12-10: "record new hotkey" did nothing). While recording, keys are read on the
 * whole document, in the capture phase, before the window's own shortcuts (⌘1…⌘8) see them.
 */
import { acceleratorFromKey } from "./accelerator.js";

export const RECORDING_TEXT = "Press the new shortcut… (Esc to cancel)";

export interface RecorderOptions {
  /** PageUp / PageDown / F-keys alone are fine (the voice hotkey; never the palette). */
  allowBare: boolean;
  /** What the button shows while recording (default RECORDING_TEXT). */
  recordingText?: string;
  /** Called with the button's idle text restored. */
  onRecorded: (accelerator: string) => void;
  onInvalid: (reason: string) => void;
  /** Recording began (e.g. clear an old problem). */
  onStart?: () => void;
  /** Ended with no new shortcut (Escape, or focus left). */
  onCancel?: () => void;
}

/** The one recorder that is listening, if any: starting another stops it (WebKit never blurs it). */
let activeStop: (() => void) | null = null;

/** Make `b` a recorder. Its idle text is whatever it shows when clicked, put back on stop. */
export function attachRecorder(b: HTMLButtonElement, opts: RecorderOptions): void {
  let recording = false;
  let idle: Node[] = [];
  const onKey = (e: KeyboardEvent): void => {
    if (!recording) return;
    if (!b.isConnected) return stop(); // re-rendered under us
    e.preventDefault();
    e.stopImmediatePropagation();
    const r = acceleratorFromKey(e, opts.allowBare);
    if (r.kind === "pending") return;
    if (r.kind === "cancel") return cancel();
    if (r.kind === "invalid") return opts.onInvalid(r.reason);
    stop();
    opts.onRecorded(r.accelerator);
  };
  const stop = (): void => {
    recording = false;
    if (activeStop === stop) activeStop = null;
    b.ownerDocument.removeEventListener("keydown", onKey, true);
    b.classList.remove("recording");
    b.replaceChildren(...idle);
  };
  b.addEventListener("click", (e) => {
    e.stopPropagation(); // never also picks a surrounding card
    if (recording) return;
    activeStop?.();
    activeStop = stop;
    recording = true;
    idle = [...b.childNodes];
    opts.onStart?.();
    b.classList.add("recording");
    b.textContent = opts.recordingText ?? RECORDING_TEXT;
    b.focus();
    b.ownerDocument.addEventListener("keydown", onKey, true);
  });
  const cancel = (): void => {
    stop();
    opts.onCancel?.();
  };
  b.addEventListener("blur", () => { if (recording) cancel(); });
}
