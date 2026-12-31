import { row, section, yesNo } from "./dom.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const HINT = "When you ask about it, and while you go on talking about it, Engine reads the window in front as text, never as a picture. Password apps are never read. Control this Mac is separate: while it works, it reads the windows it works in.";

export function screenSection(draft: EngineSettings, cb: Callbacks): HTMLElement {
  const seeing = yesNo("see-screen", draft.seeScreen !== false, (on) => cb.edit((d) => void (d.seeScreen = on)));
  return section("screen", "Your screen", [row("see-screen", seeing, HINT)]);
}
