import type { NowReply, PageSection } from "@agentic/contracts";
import { freeText, group, row } from "../ui/ds.js";
import { buildForgetControl } from "./actions.js";
import { renderState } from "./render.js";

export const NOW_OFF = "Nothing is kept here while “Summarise my days” is off. You can turn it on in Settings, on the Memory page.";
export const NOW_EMPTY = "Nothing here yet. When a conversation gets long, Engine writes down what matters.";
const NOW_INTRO = "What Engine keeps in mind from this conversation. It updates this page as the conversation grows.";
const TITLES: Record<PageSection, string> = {
  topic: "Working on",
  decided: "Decided",
  open: "Open questions",
  details: "Details",
  earlier: "Earlier topics",
};

function dayOf(day: string, locale?: string | readonly string[]): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString(locale as string | string[] | undefined, { day: "numeric", month: "short" });
}

export function renderNow(el: HTMLElement, reply: NowReply, onRemove: (lineId: string, text: string) => void, locale?: string | readonly string[]): void {
  if (reply.lines.length === 0) { renderState(el, reply.on ? NOW_EMPTY : NOW_OFF); return; }
  const intro = document.createElement("p");
  intro.className = "mem-banner";
  intro.textContent = NOW_INTRO;
  const groups = Object.entries(TITLES).flatMap(([section, title]) => {
    const rows = reply.lines.filter((l) => l.section === section).map((l) => {
      const control = buildForgetControl(() => onRemove(l.id, l.text), { ask: "Delete", confirm: "Delete this line?", working: "Deleting…" });
      const line = row({ label: l.text, sub: dayOf(l.day, locale), control });
      const label = line.querySelector<HTMLElement>(".ds-row-label")!;
      freeText(label);
      control.setAttribute("aria-describedby", label.id);
      line.dataset.lineId = l.id;
      return line;
    });
    return rows.length === 0 ? [] : [group({ title }, rows)];
  });
  const list = document.createElement("div");
  list.className = "mem-now-groups";
  list.append(...groups);
  el.replaceChildren(intro, list);
}
