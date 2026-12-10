/**
 * Talking to Claude Code by voice: the folder the headless session works in (daemon settings
 * `claudeCode.folder`, spec claude-code-headless-voice). Empty means Engine's own workspace
 * (<dataDir>/claude-workspace). The engine checks the path (absolute, no ..) and refuses the disk
 * root or the home folder when a session starts. Read at each start, so no restart is needed.
 */
import { field, section, textInput } from "./dom.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

export const CLAUDE_CODE_HINT =
  "The project Claude Code works in when you talk to it by voice. A full path starting with / (not ~). Leave empty to use Engine's own workspace. Not your whole home folder.";

export function claudeCodeSection(draft: EngineSettings, cb: Callbacks): HTMLElement {
  const input = textInput("claude-code-folder", draft.claudeCode?.folder ?? "", (v) =>
    cb.edit((d) => {
      // Not trimmed: a re-render mid-typing ("/Users/me/My " on the way to "My Project") must not
      // eat the space. Only a blank field means "Engine's own workspace".
      d.claudeCode = { ...d.claudeCode, folder: v.trim() === "" ? null : v };
    }, false),
  );
  input.placeholder = "/Users/you/Projects/my-app";
  input.spellcheck = false;
  input.autocomplete = "off";
  return section("claude-code", "Claude Code", [field("Project folder", input, CLAUDE_CODE_HINT)]);
}
