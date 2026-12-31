import type { RulesReply } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import type { SettingsApiDeps } from "../settings/api.js";
import { h } from "../settings/dom.js";
import { button, textField } from "../ui/ds.js";
import { editRule, loadRules, REFUSAL_TEXT, type RulesResult } from "./api.js";

export interface RulesPanel {
  refresh(): Promise<void>;
  leave(): void;
}

export function mountRulesPanel(root: HTMLElement, api: SettingsApiDeps): RulesPanel {
  const list = h("ul", { className: "rules-list" });
  const note = h("p", { className: "hint rules-note", attrs: { role: "status" } });
  root.replaceChildren(list, note);
  let editing = false;
  let latest = 0;

  const say = (text: string): void => {
    note.textContent = text;
    note.hidden = text === "";
  };

  function draw(view: RulesReply): void {
    editing = false;
    list.replaceChildren(...view.rules.map(row));
    list.hidden = view.rules.length === 0;
    const unused = view.unused === 0 ? "" : `${view.unused} more ${view.unused === 1 ? "line" : "lines"} in rules.md ${view.unused === 1 ? "is" : "are"} not used: there can be up to 50 rules of up to 200 characters.`;
    say(view.rules.length === 0 && unused === "" ? "No rules yet. Say “Always include prices when you compare apps.”" : unused);
  }

  function failed(text: string): void {
    list.hidden = true;
    say(text);
    note.append(" ", button("Try again", { onClick: () => background(refresh(), "rules/settings-panel") }));
  }

  async function change(rule: string, text: string | null, controls: readonly (HTMLButtonElement | HTMLInputElement)[]): Promise<void> {
    for (const c of controls) c.disabled = true;
    const mine = ++latest;
    const r: RulesResult = await editRule(api, { rule, text });
    if (mine !== latest) return;
    if (r.kind === "ok") return draw(r.view);
    for (const c of controls) c.disabled = false;
    if (r.reason === "gone") await refresh(true);
    say(REFUSAL_TEXT[r.reason]);
  }

  function row(rule: string): HTMLLIElement {
    const li = h("li", { className: "rules-row" });
    const edit = button("Edit", { onClick: () => openEditor(li, rule) });
    edit.setAttribute("aria-label", `Edit: ${rule}`);
    const remove = button("Remove", { onClick: () => background(change(rule, null, [edit, remove]), "rules/settings-panel") });
    remove.setAttribute("aria-label", `Remove: ${rule}`);
    li.append(h("span", { className: "rules-text", text: rule }), edit, remove);
    return li;
  }

  function openEditor(li: HTMLLIElement, rule: string): void {
    if (editing) return;
    editing = true;
    const field = textField({ value: rule, label: "Rule" });
    field.maxLength = 200;
    const save = button("Save", { kind: "primary", onClick: () => submit() });
    const cancel = button("Cancel", { onClick: () => close() });
    const submit = (): void => {
      if (field.value.trim() === rule) close();
      else background(change(rule, field.value, [field, save, cancel]), "rules/settings-panel");
    };
    const close = (): void => {
      editing = false;
      const back = row(rule);
      li.replaceWith(back);
      back.querySelector("button")?.focus();
      say("");
    };
    field.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") submit();
      else if (e.key === "Escape") close();
    });
    li.replaceChildren(field, save, cancel);
    field.focus();
  }

  async function refresh(evenWhileEditing = false): Promise<void> {
    if (editing && !evenWhileEditing) return;
    const mine = ++latest;
    const r = await loadRules(api);
    if (mine !== latest || (editing && !evenWhileEditing)) return;
    root.hidden = false;
    if (r.kind === "ok") draw(r.view);
    else failed("I couldn't read your rules.");
  }

  function leave(): void {
    latest++;
    editing = false;
    list.replaceChildren();
    say("");
    root.hidden = true;
  }

  return { refresh: () => refresh(), leave };
}
