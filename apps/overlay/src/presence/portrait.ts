import { withLook, type LookId } from "./presets.js";
import { mountPresence } from "./render.js";

const BARS = [10, 18, 26, 16, 22, 12, 20, 8];

function voicePicture(): HTMLElement {
  const el = document.createElement("span");
  el.className = "presence-voice";
  for (const height of BARS) {
    const bar = document.createElement("i");
    bar.style.height = `${height}px`;
    el.append(bar);
  }
  return el;
}

export function portrait(look: LookId): HTMLElement {
  if (look === "voice-only") return voicePicture();
  const el = document.createElement("span");
  el.className = "presence-portrait";
  mountPresence(el, { ...withLook({ mode: "orb", character: "ember" }, look) }, "lg", "idle", { mountAvatar: () => null }).destroy();
  return el;
}
