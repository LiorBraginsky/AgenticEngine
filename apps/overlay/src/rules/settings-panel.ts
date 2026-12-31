import { RULES_MAX_CHARS, type RulesReply } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import type { SettingsApiDeps } from "../settings/api.js";
import { h } from "../settings/dom.js";
import { button, longText } from "../ui/index.js";
import { editRules, loadRules } from "./api.js";

export interface RulesPanel {
  refresh(): Promise<void>;
  leave(): void;
}

type State = "read" | "unread" | "unread-draft" | "draft" | "too-long" | "changed" | "saving" | "saved" | "failed";

const SAYS: Record<State, string> = {
  read: "",
  unread: "I couldn't read your rules.",
  "unread-draft": "I couldn't read your rules. Your text is not saved yet.",
  draft: "Not saved yet.",
  "too-long": "Not saved yet. The text is too long.",
  changed: "Rules changed meanwhile. Your text is not saved yet.",
  saving: "Saving…",
  saved: "Saved.",
  failed: "That didn't work. Your text is not saved yet.",
};

const notUsed = (n: number): string => `Engine does not use the last ${n.toLocaleString("en-US")} ${n === 1 ? "character" : "characters"}. Make the text shorter.`;

export function mountRulesPanel(root: HTMLElement, api: SettingsApiDeps): RulesPanel {
  const text = longText({
    label: "Rules",
    limit: RULES_MAX_CHARS,
    placeholder: "No rules yet. For example: Always include prices when you compare apps.",
    onInput: () => {
      if (outcome !== "saving") outcome = undefined;
      render();
    },
    onSubmit: () => save(),
  });
  const note = h("p", { className: "rules-note", attrs: { role: "status" } });
  const actions = h("div", { className: "rules-actions" });
  const about = h("p", { className: "rules-note rules-about", text: "Write or paste your rules, even a whole file. When you tell Engine a rule, it adds a line here." });
  const foot = h("div", { className: "rules-foot" }, [note, actions]);
  const cost = h("p", { className: "rules-note", text: "Sent with every request, so a long text costs more." });
  root.classList.add("rules-panel");
  root.replaceChildren(about, text.el, foot, cost);

  let latest: RulesReply | undefined;
  let base = "";
  let outcome: "unread" | "saving" | "saved" | "failed" | undefined;
  let drawn: State | undefined;
  let loads = 0;

  const dirty = (): boolean => text.value() !== base;

  function state(): State {
    if (outcome === "saving") return "saving";
    if (outcome === "unread") return dirty() ? "unread-draft" : "unread";
    if (!dirty()) return outcome === "saved" ? "saved" : "read";
    if (latest !== undefined && latest.text !== base) return "changed";
    if (text.over() > 0) return "too-long";
    return outcome === "failed" ? "failed" : "draft";
  }

  function buttonsOf(now: State): HTMLButtonElement[] {
    const act = (label: string, run: () => void, primary = false): HTMLButtonElement =>
      button(label, { ...(primary ? { kind: "primary" as const } : {}), onClick: () => { text.focus(); run(); } });
    switch (now) {
      case "read": case "saved": case "saving": return [];
      case "unread": case "unread-draft": return [act("Try again", () => background(refresh(), "rules/settings-panel"))];
      case "changed": return [act("Use the newer text", takeLatest), act("Save mine", saveOverLatest, true)];
      case "draft": case "too-long": case "failed": {
        const saves = act("Save", save, true);
        saves.disabled = now === "too-long";
        return [act("Cancel", takeLatest), saves];
      }
    }
  }

  function render(): void {
    const now = state();
    const says = now === "read" && latest !== undefined && latest.unused > 0 ? notUsed(latest.unused) : SAYS[now];
    if (note.textContent !== says) note.textContent = says;
    for (const part of [about, text.el, cost]) part.hidden = now === "unread";
    if (now === drawn) return;
    drawn = now;
    actions.replaceChildren(...buttonsOf(now));
  }

  function saveOverLatest(): void {
    base = latest?.text ?? base;
    render();
    save();
  }

  function takeLatest(): void {
    base = latest?.text ?? "";
    outcome = undefined;
    text.show(base);
    render();
  }

  function arrived(view: RulesReply): void {
    const follow = !dirty() || text.value() === view.text;
    latest = view;
    if (!follow) return;
    if (outcome === "saved" && view.text !== base) outcome = undefined;
    base = view.text;
    text.show(base);
  }

  function save(): void {
    if (outcome === "saving" || !dirty() || text.over() > 0) return;
    background(send(text.value()), "rules/settings-panel");
  }

  async function send(mine: string): Promise<void> {
    outcome = "saving";
    render();
    const r = await editRules(api, { before: base, text: mine });
    loads++;
    if (r.kind === "ok") {
      if (text.value() === mine) text.show(r.view.text);
      latest = r.view;
      base = r.view.text;
      outcome = "saved";
    } else if (r.reason === "changed") {
      outcome = undefined;
      await refresh();
    } else outcome = "failed";
    render();
  }

  async function refresh(): Promise<void> {
    if (outcome === "saving") {
      root.hidden = false;
      return;
    }
    const mine = ++loads;
    const r = await loadRules(api);
    if (mine !== loads) return;
    if (r.kind === "ok") {
      arrived(r.view);
      if (outcome === "unread") outcome = undefined;
    } else outcome = "unread";
    root.hidden = false;
    render();
  }

  function leave(): void {
    loads++;
    if (outcome === "saved") outcome = undefined;
    root.hidden = true;
  }

  return { refresh, leave };
}
