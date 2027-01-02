import type { Activity } from "./avatar/index.js";

const still = {
  idle: new URL("./vendored/chibi/stills/idle.webp", import.meta.url).href,
  listening: new URL("./vendored/chibi/stills/listening.webp", import.meta.url).href,
  thinking: new URL("./vendored/chibi/stills/thinking.webp", import.meta.url).href,
  working: new URL("./vendored/chibi/stills/working.webp", import.meta.url).href,
  speaking: new URL("./vendored/chibi/stills/speaking.webp", import.meta.url).href,
};

export const STILLS: Readonly<Record<Activity, string>> = { ...still, attention: still.idle };
