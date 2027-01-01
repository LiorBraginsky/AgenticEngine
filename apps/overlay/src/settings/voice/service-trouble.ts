import type { VoiceServiceView } from "@agentic/contracts";
import { isLoopbackUrl } from "../custom-server.js";
import type { VoiceSettings } from "./choices.js";
import { cloudOf, isConnected } from "./cloud-choice.js";

export function takesNoKey(address: string): boolean {
  return isLoopbackUrl(address) && new URL(address).hostname !== "localhost";
}

const KEY_TROUBLES: Readonly<Record<VoiceServiceView["key"], string>> = { present: "", missing: "Its key is missing", denied: "macOS won't share its key", unavailable: "Can't read the Keychain" };

export function troubleOf(voice: VoiceSettings, service: VoiceServiceView): string {
  if (service.custom !== true) return KEY_TROUBLES[service.key];
  if (!isConnected(voice, service)) return "It is not connected";
  return service.key === "missing" || takesNoKey(cloudOf(voice).custom?.baseUrl ?? "") ? "" : KEY_TROUBLES[service.key];
}
