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

type Outcome = "unread" | "saving" | "saved" | "failed" | "too_long";
type Act = [label: string, run: () => void, look?: { primary?: boolean; disabled?: boolean }];

const inWords = (n: number): string => `${n.toLocaleString("en-US")} ${n === 1 ? "character" : "characters"}`;
const notUsed = (n: number): string => `Engine does not use the last ${inWords(n)}. Make the text shorter.`;

function newLines(from: string, to: string, typed: string): string[] {
  const old = new Map<string, number>();
  for (const line of from.split("\n")) old.set(line, (old.get(line) ?? 0) + 1);
  const has = new Set(typed.split("\n"));
  return to.split("\n").filter((line) => {
    const left = old.get(line) ?? 0;
    old.set(line, left - 1);
    return left <= 0 && line.trim() !== "" && !has.has(line);
  });
}

const withLines = (text: string, lines: readonly string[]): string =>
  lines.length === 0 ? text : `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${lines.join("\n")}\n`;

export function mountRulesPanel(root: HTMLElement, api: SettingsApiDeps): RulesPanel {
  const text = longText({
    label: "Rules",
    limit: RULES_MAX_CHARS,
    placeholder: "No rules yet. For example: Always include prices when you compare apps.",
    onInput: () => {
      if (outcome !== "saving") outcome = undefined;
      replaced = undefined;
      render();
    },
    onSubmit: () => {
      if (!movedOn()) save();
    },
  });
  const note = h("p", { className: "rules-note", attrs: { role: "status" } });
  const added = h("p", { className: "rules-new-text", attrs: { role: "group", "aria-label": "New in the rules", tabindex: "0" } });
  const news = h("div", { className: "rules-new" }, [h("p", { className: "rules-note", text: "New in the rules:" }), added]);
  const actions = h("div", { className: "rules-actions" });
  const about = h("p", { className: "rules-note rules-about", text: "Write or paste your rules, even a whole file. When you tell Engine a rule, it adds a line here." });
  const foot = h("div", { className: "rules-foot" }, [note, actions]);
  const cost = h("p", { className: "rules-note", text: "Sent with every request, so a long text costs more." });
  root.classList.add("rules-panel");
  root.replaceChildren(about, text.el, news, foot, cost);

  let latest: RulesReply | undefined;
  let base = "";
  let replaced: { text: string; base: string } | undefined;
  let outcome: Outcome | undefined;
  let drawn = "";
  let loads = 0;

  const dirty = (): boolean => text.value() !== base;
  const movedOn = (): boolean => dirty() && latest !== undefined && latest.text !== base;
  const missing = (): string[] => (movedOn() ? newLines(base, latest?.text ?? "", text.value()) : []);
  const tryAgain: Act = ["Try again", () => background(refresh(), "rules/settings-panel")];

  function look(): { says: string; acts: Act[]; lines?: string[] } {
    if (outcome === "saving") return { says: "Saving…", acts: [] };
    if (!dirty()) return lookUntouched();
    if (outcome === "unread") return { says: "I couldn't read your rules. Your text is not saved yet.", acts: [tryAgain] };
    if (movedOn()) return lookMovedOn();
    const long = text.over() > 0;
    const says = long ? "Not saved yet. The text is too long."
      : outcome === "too_long" ? "Not saved yet. The saved text is too long to change here. Make it shorter in the file rules.md first."
      : outcome === "failed" ? "That didn't work. Your text is not saved yet."
      : "Not saved yet.";
    return { says, acts: [["Cancel", cancel], ["Save", save, { primary: true, disabled: long }]] };
  }

  function lookUntouched(): { says: string; acts: Act[] } {
    const acts: Act[] = replaced === undefined ? [] : [["Put my text back", putBack]];
    if (outcome === "unread") return { says: latest === undefined ? "I couldn't read your rules." : "I couldn't read your rules. This is the text from before.", acts: [...acts, tryAgain] };
    if (outcome === "saved") return { says: "Saved.", acts };
    return { says: latest !== undefined && latest.unused > 0 ? notUsed(latest.unused) : "", acts };
  }

  function lookMovedOn(): { says: string; acts: Act[]; lines: string[] } {
    const lines = missing();
    const over = Math.max(0, withLines(text.value(), lines).length - RULES_MAX_CHARS);
    const both = lines.length > 0;
    const says = [
      "Rules changed meanwhile.",
      both ? "" : "No new line is missing in your text.",
      over === 0 ? "" : `${both ? "Both texts together are" : "Your text is"} ${inWords(over)} too long.`,
      "Your text is not saved yet.",
    ].filter((part) => part !== "").join(" ");
    return { says, lines, acts: [["Use the newer text", takeNewer], [both ? "Save both" : "Save my text", saveBoth, { primary: true, disabled: over > 0 }]] };
  }

  function render(): void {
    text.saved(base);
    const { says, acts, lines = [] } = look();
    if (note.textContent !== says) note.textContent = says;
    const nothingYet = outcome === "unread" && latest === undefined;
    for (const part of [about, text.el, cost]) part.hidden = nothingYet;
    news.hidden = lines.length === 0;
    const shown = lines.join("\n");
    if (added.textContent !== shown) added.textContent = shown;
    const next = JSON.stringify(acts);
    if (next === drawn) return;
    drawn = next;
    const hadKeys = actions.contains(document.activeElement);
    actions.replaceChildren(...acts.map(([label, run, { primary = false, disabled = false } = {}]) => {
      const b = button(label, { ...(primary ? { kind: "primary" as const } : {}), disabled, onClick: () => { b.focus(); run(); } });
      return b;
    }));
    if (hadKeys) text.focus();
  }

  function takeLatest(): void {
    base = latest?.text ?? "";
    outcome = undefined;
    text.show(base);
    render();
  }

  function cancel(): void {
    takeLatest();
    background(refresh(), "rules/settings-panel");
  }

  function takeNewer(): void {
    replaced = { text: text.value(), base };
    takeLatest();
  }

  function putBack(): void {
    if (replaced === undefined) return;
    text.show(replaced.text);
    base = replaced.base;
    replaced = undefined;
    outcome = undefined;
    render();
  }

  function saveBoth(): void {
    text.show(withLines(text.value(), missing()));
    base = latest?.text ?? base;
    render();
    save();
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
    loads++;
    render();
    const r = await editRules(api, { before: base, text: mine });
    if (r.kind === "ok") {
      if (text.value() === mine) text.show(r.view.text);
      latest = r.view;
      base = r.view.text;
      outcome = "saved";
    } else if (r.reason === "changed") {
      outcome = undefined;
      if (!root.hidden) await refresh();
    } else outcome = r.reason === "too_long" ? "too_long" : "failed";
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
