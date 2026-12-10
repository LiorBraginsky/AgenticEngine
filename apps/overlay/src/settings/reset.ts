/**
 * Settings → About → Reset Engine (spec reset-engine.md). Two steps: "Reset Engine…" shows what
 * goes and what stays, then "Erase and restart" asks the app shell (`reset_engine`, no arguments)
 * to wipe. Only when it did does this page clear localStorage (shared by every window: the
 * onboarding flag, presence, appearance) and ask the shell to restart (`finish_reset`). Nothing
 * else is deleted from here: the shell decides what is deleted.
 * DOM via createElement + textContent only.
 */
import { button, group, row } from "../ui/ds.js";

export interface ResetDeps {
  /** invoke("reset_engine"): the shell stopped the daemon and wiped; resolves with what failed. */
  reset: () => Promise<unknown>;
  /** localStorage.clear(). */
  clearLocal: () => void;
  /** invoke("finish_reset"): restart the app. */
  restart: () => Promise<unknown>;
}

export const GOES = "Settings, memory, conversations, connectors and their sign-ins, onboarding, logs.";
export const STAYS = "API keys in the Keychain and downloaded models stay.";

/** Why the shell refused, in words. */
export function refusalText(err: unknown): string {
  const code = typeof err === "string" ? err : "";
  if (code === "foreign-daemon") return "A developer Engine (bun run dev) is running. Stop it, then try again.";
  if (code === "no-data-dir") return "Engine's data folder is not the usual ~/.agentic-engine, so nothing was deleted.";
  if (code === "not allowed") return "Only the Settings window can reset Engine.";
  if (code === "failed") return "The reset stopped partway. Engine restarts now; if anything is left, reset again.";
  if (code === "keychain-locked") return "The Keychain is locked, so nothing was deleted. Unlock it and try again.";
  if (code === "still-running") return "Engine did not stop in time, so nothing was deleted. Engine restarts now.";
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
    note.className = "hint";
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
    note.className = "hint";
    note.textContent = "Erasing…";
    let r: unknown;
    try {
      r = await deps.reset();
    } catch (e: unknown) {
      note.className = "hint error";
      note.textContent = refusalText(e);
      // "failed" / "still-running": the shell restarts the app itself; no retry from here.
      // A partway wipe also drops this page's data, so onboarding runs again.
      if (e === "failed") deps.clearLocal();
      if (e === "failed" || e === "still-running") return;
      // A refusal before anything was stopped: this page's own data stays too; try again later.
      const text = note.textContent;
      idle();
      note.className = "hint error";
      note.textContent = text;
      return;
    }
    // The shell wiped. Clear the windows' shared localStorage now, then restart.
    deps.clearLocal();
    const failed = typeof r === "object" && r !== null && Array.isArray((r as { failed?: unknown }).failed)
      ? (r as { failed: unknown[] }).failed.filter((x): x is string => typeof x === "string")
      : [];
    note.textContent = failed.length > 0 ? `Restarting. Could not remove: ${failed.join(", ")}.` : "Restarting…";
    await deps.restart().catch(() => {
      note.textContent = "Erased. Quit Engine from the menu bar and open it again.";
    });
  }

  idle();
}
