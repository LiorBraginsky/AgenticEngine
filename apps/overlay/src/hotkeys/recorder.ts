import { acceleratorFromKey } from "./accelerator.js";

export const RECORDING_TEXT = "Press the new shortcut… (Esc to cancel)";

export interface RecorderOptions {
  allowBare: boolean;
  recordingText?: string;
  onRecorded: (accelerator: string) => void;
  onInvalid: (reason: string) => void;
  onStart?: () => void;
  onCancel?: () => void;
}

let activeStop: (() => void) | null = null;
let activeButton: HTMLButtonElement | null = null;
let waiting: (() => void) | null = null;
let pressing = false;
let clickPending = false;

export function whenNotRecording(repaint: () => void): void {
  waiting = null;
  if (clickPending || (activeStop && activeButton?.isConnected)) waiting = repaint;
  else repaint();
}

function repaintWaiting(): void {
  if (waiting) whenNotRecording(waiting);
}

const onPress = (e: PointerEvent): void => {
  if (e.button !== 0) return;
  pressing = true;
  setTimeout(() => { pressing = false; });
};

function letClickLand(doc: Document): void {
  clickPending = true;
  const released = new AbortController();
  const onRelease = (): void => {
    released.abort();
    setTimeout(() => {
      clickPending = false;
      repaintWaiting();
    });
  };
  for (const type of ["pointerup", "pointercancel"]) doc.addEventListener(type, onRelease, { capture: true, signal: released.signal });
}

export function attachRecorder(b: HTMLButtonElement, opts: RecorderOptions): void {
  let recording = false;
  let idle: Node[] = [];
  const onKey = (e: KeyboardEvent): void => {
    if (!recording) return;
    if (!b.isConnected) return stop();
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
    if (activeStop === stop) {
      activeStop = null;
      queueMicrotask(repaintWaiting);
    }
    b.ownerDocument.removeEventListener("keydown", onKey, true);
    b.ownerDocument.removeEventListener("pointerdown", onPress, true);
    b.classList.remove("recording");
    b.replaceChildren(...idle);
  };
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    if (recording) return;
    activeStop?.();
    activeStop = stop;
    activeButton = b;
    recording = true;
    idle = [...b.childNodes];
    opts.onStart?.();
    b.classList.add("recording");
    b.textContent = opts.recordingText ?? RECORDING_TEXT;
    b.focus();
    b.ownerDocument.addEventListener("keydown", onKey, true);
    b.ownerDocument.addEventListener("pointerdown", onPress, true);
  });
  const cancel = (): void => {
    stop();
    opts.onCancel?.();
  };
  b.addEventListener("blur", () => {
    if (!recording) return;
    if (pressing) letClickLand(b.ownerDocument);
    cancel();
  });
}
