import type { TaskStepLine, TaskViewReply } from "@agentic/contracts";
import { button, el, freeText } from "../ui/ds.js";
import type { FoldedGroups } from "./list.js";
import { blockText, helpText, lineText, stepText } from "./words.js";

interface Part {
  said: string | null;
  refused: boolean;
  tools: TaskStepLine[];
  answer: string | null;
}

export function partsOf(steps: readonly TaskStepLine[]): Part[] {
  const parts: Part[] = [];
  let spoken: string | null = null;
  for (const step of steps) {
    const last = parts.at(-1);
    if (step.kind === "user" || last === undefined) {
      if (last !== undefined) last.answer = spoken;
      parts.push({ said: step.kind === "user" ? step.text : null, refused: step.kind === "user" && step.notDone !== undefined, tools: step.kind === "tool" ? [step] : [], answer: null });
      spoken = null;
    } else if (step.kind === "tool") {
      last.tools.push(step);
      spoken = null;
    } else spoken = step.text;
  }
  return parts;
}

function parsed(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

export function httpsSources(urls: readonly string[]): URL[] {
  const seen = new Map<string, URL>();
  for (const raw of urls) {
    const url = parsed(raw);
    if (url?.protocol === "https:" && url.username === "" && url.password === "") seen.set(url.href, url);
  }
  return [...seen.values()];
}

export interface ThreadOptions {
  reply: TaskViewReply;
  ai?: HTMLElement | undefined;
  box: HTMLElement | undefined;
  folded: FoldedGroups;
  openLink(url: string): void;
}

function stepsBox(tools: readonly TaskStepLine[], n: number, folded: FoldedGroups): HTMLElement | null {
  const last = tools.at(-1);
  if (last === undefined) return null;
  const summary = el("summary", "tk-group", [el("span", "tk-when-open", ["Hide steps"]), el("span", "tk-when-folded", [`${stepText(last)} · show steps`])]);
  summary.dataset["do"] = `steps-${n}`;
  summary.dataset["noDrag"] = "";
  const box = el("details", "tk-steps", [summary, el("ol", undefined, tools.map((step) => {
    const item = el("li", undefined, [stepText(step)]);
    item.dataset["status"] = step.notDone ?? step.status;
    return item;
  }))]);
  box.open = !folded.has("steps");
  box.addEventListener("toggle", () => folded.set("steps", !box.open));
  return box;
}

function sourcesLine(urls: readonly string[], openLink: (url: string) => void): HTMLElement | null {
  const sources = httpsSources(urls);
  if (sources.length === 0) return null;
  return el("p", "tk-sources", [el("span", "tk-note", ["Sources"]), ...sources.map((url) => {
    const path = url.pathname === "/" ? "" : lineText(url.pathname);
    const link = button(`${url.hostname}${path}`, { kind: "plain", onClick: () => openLink(url.href) });
    link.title = url.href;
    return link;
  })]);
}

function selectable(look: string, text: string): HTMLElement {
  const box = freeText(el("div", look, [blockText(text)]));
  box.dataset["noDrag"] = "";
  return box;
}

function engineText(text: string): HTMLElement {
  return selectable("tk-result", text.replace(/(`{2,}|~{3,})[^]*?(?:\1|$)|`([^`\n]+)`/g, (code: string, _fence?: string, inline?: string) => inline ?? code));
}

export function renderThread({ reply: { task, result, steps, sources }, ai, box, folded, openLink }: ThreadOptions): (HTMLElement | null)[] {
  const parts = partsOf(steps);
  const done = task.status === "done" ? result : null;
  const help = helpText(task);
  return [
    freeText(el("h2", "tk-title", [lineText(task.title)])),
    ai ?? null,
    ...parts.flatMap(({ said, refused, tools, answer }, i) => [
      said === null ? null : selectable("tk-you", said),
      refused ? el("p", "tk-note tk-not-added", ["Not added: you didn’t allow it."]) : null,
      stepsBox(tools, i, folded),
      answer === null ? null : engineText(answer),
    ]),
    done === null ? null : engineText(done),
    sourcesLine(sources ?? [], openLink),
    help === undefined ? null : el("p", "tk-line", [help]),
    box ?? null,
  ];
}
