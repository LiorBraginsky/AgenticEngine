/**
 * Settings → About → Reset Engine (spec reset-engine.md). Two steps: "Reset Engine…" shows what
 * goes and what stays, then "Erase and restart" asks the app shell (`reset_engine`, no arguments)
 * to wipe and restart. Nothing is deleted from here: the shell decides what is deleted.
 * DOM via createElement + textContent only.
 */
import { button, group, row } from "../ui/ds.js";

export interface ResetDeps {
  /** invoke("reset_engine"): resolves when the shell restarts (or reports what failed). */
  reset: () => Promise<unknown>;
  /** localStorage.clear(). */
  clearLocal: () => void;
}

export const GOES = "Settings, memory, conversations, connectors and their sign-ins, onboarding, logs.";
export const STAYS = "API keys in the Keychain and downloaded models stay.";

/** Why the shell refused, in words. */
export function refusalText(err: unknown): string {
  const code = typeof err === "string" ? err : "";
  if (code === "foreign-daemon") return "A developer Engine (bun run dev) is running. Stop it, then try again.";
  if (code === "no-data-dir") return "Engine's data folder could not be found safely; nothing was deleted.";
  if (code === "not allowed") return "Only the Settings window can reset Engine.";
  return "The reset did not run. Nothing was deleted.";
}

export function mountReset(host: HTMLElement, deps: ResetDeps): void {
  const note = document.createElement("p");
  note.className = "hint";
  note.dataset["resetNote"] = "";

  const idle = (): void => {
    const start = button("Reset Engine…", { kind: "danger", onClick: confirm });
    start.dataset["action"] = "reset-start";
    host.replaceChildren(group({ title: "Start over" }, [row({ label: "Reset Engine", sub: `${GOES} ${STAYS}`, control: start })]), note);
  };

  function confirm(): void {
    note.textContent = "";
    const go = button("Erase and restart", { kind: "danger", onClick: () => void erase(go, cancel) });
    go.dataset["action"] = "reset-confirm";
    const cancel = button("Cancel", { onClick: idle });
    cancel.dataset["action"] = "reset-cancel";
    const box = document.createElement("div");
    box.className = "row";
    box.append(go, cancel);
    const warn = document.createElement("p");
    warn.className = "warn";
    warn.textContent = `This erases everything Engine knows about you on this Mac: ${GOES} ${STAYS} Engine restarts with onboarding.`;
    host.replaceChildren(group({ title: "Start over" }, [warn, box]), note);
    cancel.focus();
  }

  async function erase(go: HTMLButtonElement, cancel: HTMLButtonElement): Promise<void> {
    go.disabled = true;
    cancel.disabled = true;
    note.textContent = "Erasing…";
    try {
      // localStorage is shared by every window of the app. Clear it here, synchronously, so the
      // onboarding flag is gone even if the shell's browsing-data clear has not finished when
      // the app restarts.
      deps.clearLocal();
      const r = await deps.reset();
      // On success the app restarts; if we are still here, say what could not be removed.
      const failed = typeof r === "object" && r !== null && Array.isArray((r as { failed?: unknown }).failed)
        ? (r as { failed: unknown[] }).failed.filter((x): x is string => typeof x === "string")
        : [];
      note.textContent = failed.length > 0 ? `Restarting. Could not remove: ${failed.join(", ")}.` : "Restarting…";
    } catch (e: unknown) {
      // A refusal deleted nothing in the shell; the local copies (theme, tab) are rebuilt from
      // the Engine's settings on the next load.
      idle();
      note.className = "hint error";
      note.textContent = refusalText(e);
    }
  }

  idle();
}
