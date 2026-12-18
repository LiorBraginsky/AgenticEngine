/** The proactivity domain's door: everything code outside the domain may import from it. */
export { proactiveRoutes } from "./http.js";
export { Proactivity } from "./service.js";
export { defaultSignalSource } from "./signals.js";
export type { SignalSource } from "./signals.js";
export type { ProactiveOffer, ProactivityPort } from "./types.js";
export { speakFirstVoice } from "./voice-port.js";
