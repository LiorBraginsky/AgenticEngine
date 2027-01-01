import { button } from "../ui/ds.js";
import { h, row, setting } from "./dom.js";
import { background } from "../lifecycle/background.js";

export interface ResetDeps {
  reset: () => Promise<unknown>;
  clearLocal: () => void;
  restart: () => Promise<unknown>;
}

export const GOES = "Settings, memory, conversations, connectors and their sign-ins, onboarding, logs.";
export const STAYS = "API keys in the Keychain and downloaded models stay.";

export function refusalText(err: unknown): string {
  const code = typeof err === "string" ? err : "";
  if (code === "foreign-daemon") return "A developer Engine (bun run dev) is running. Stop it, then try again.";
  if (code === "no-data-dir") return "Engine's data folder is not the usual one, so nothing was deleted.";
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
  setting("reset", host);

  const idle = (): void => {
    const start = button("Reset Engine…", { kind: "danger", onClick: confirm });
    start.dataset["action"] = "reset-start";
    host.replaceChildren(row("reset", start, `Erases settings, memory, conversations and connectors. ${STAYS}`), note);
  };

  function confirm(): void {
    note.className = "hint";
    note.textContent = "";
    const go = button("Erase and restart", { kind: "danger", onClick: () => background(erase(go, cancel), "settings/reset") });
    go.dataset["action"] = "reset-confirm";
    const cancel = button("Cancel", { onClick: idle });
    cancel.dataset["action"] = "reset-cancel";
    host.replaceChildren(h("div", { className: "reset-ask", attrs: { "data-question": "" } }, [
      h("h3", { text: "Reset Engine?" }),
      h("p", { className: "warn", text: `This erases everything Engine knows about you on this Mac: ${GOES} ${STAYS} Engine restarts with onboarding.` }),
      h("div", { className: "row" }, [go, cancel]),
    ]), note);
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
      if (e === "failed") deps.clearLocal();
      if (e === "failed" || e === "still-running") return;
      const text = note.textContent;
      idle();
      note.className = "hint error";
      note.textContent = text;
      return;
    }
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
