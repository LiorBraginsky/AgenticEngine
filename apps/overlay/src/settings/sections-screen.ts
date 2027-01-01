import { row, section, yesNo } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const ABOUT = [
  { title: "When", text: "When you ask about the screen, and while you go on talking about it." },
  { title: "What", text: "The window in front, as text, never as a picture. Password apps are never read." },
  { title: "Control this Mac", text: "A separate switch. While it works, it reads the windows it works in." },
];

export function screenSection(draft: EngineSettings, cb: Callbacks): HTMLElement {
  const seeing = yesNo("see-screen", draft.seeScreen !== false, (on) => cb.edit((d) => void (d.seeScreen = on)));
  return section("screen", "Your screen", [row("see-screen", seeing, "Reads the front window when asked", nameOf("see-screen"), ABOUT)]);
}
