import type { EngineSettings, HotkeyId } from "../settings/types.js";

export function hotkeyName(id: HotkeyId, look: EngineSettings["presence"]["mode"]): string {
  if (id === "palette") return "Open the palette";
  return look === "voice-only" ? "Talk to me" : "Call the orb";
}
