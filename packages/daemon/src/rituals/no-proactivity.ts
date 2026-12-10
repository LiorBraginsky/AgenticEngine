import type { ProactivityPort } from "../proactivity/types.js";

/** Until the speak-first module is wired: offers are dropped; due runs still show in GET /rituals. */
export const NO_PROACTIVITY: ProactivityPort = {
  offer: () => Promise.resolve({ delivered: "dropped", reason: "no_proactivity" }),
};
