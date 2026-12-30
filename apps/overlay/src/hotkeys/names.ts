import type { PresenceMode } from "../presence/presets.js";
import type { HotkeyId } from "../settings/types.js";

export function hotkeyName(id: HotkeyId, look: PresenceMode): string {
  if (id === "palette") return "Open the palette";
  return look === "voice-only" ? "Talk to me" : "Call the orb";
}
