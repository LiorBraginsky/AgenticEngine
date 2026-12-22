import type { ProactivityPort } from "../proactivity/index.js";

export const NO_PROACTIVITY: ProactivityPort = {
  offer: () => Promise.resolve({ delivered: "dropped", reason: "no_proactivity" }),
};
