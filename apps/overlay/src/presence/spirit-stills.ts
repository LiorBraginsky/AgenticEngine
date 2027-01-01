import type { Activity } from "./avatar/index.js";

const still = {
  idle: new URL("./vendored/spirit/stills/idle.webp", import.meta.url).href,
  listening: new URL("./vendored/spirit/stills/listening.webp", import.meta.url).href,
  thinking: new URL("./vendored/spirit/stills/thinking.webp", import.meta.url).href,
  working: new URL("./vendored/spirit/stills/working.webp", import.meta.url).href,
  speaking: new URL("./vendored/spirit/stills/speaking.webp", import.meta.url).href,
};

export const STILLS: Readonly<Record<Activity, string>> = { ...still, attention: still.idle };
