import { voiceMode, type VoiceChoices } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import type { VoiceModelsView } from "../settings/types.js";
import { listed, neededModels } from "../settings/voice/choices.js";
import { isGone, progressText } from "../settings/voice/load.js";
import { button } from "../ui/ds.js";
import { allHere, partOf, type Part, type VoiceLoad } from "./voice-load.js";
import { band, el, row } from "./voice-rows.js";

export interface VoiceStatusDeps {
  load: VoiceLoad | undefined;
  voice(): VoiceChoices;
  models(): string[];
  shortcut(): string | undefined;
}

export function voiceReady({ load, models }: Pick<VoiceStatusDeps, "load" | "models">): boolean {
  if (load === undefined) return true;
  const view = load.view();
  return view !== null && (!view.canDownload || allHere(view, models()));
}

interface Line {
  key: string;
  name: string;
  sub: string;
  ids: string[];
  part: Part;
}

function linesOf(deps: VoiceStatusDeps, load: VoiceLoad, view: VoiceModelsView): Line[] {
  const { hear, speak: voices } = neededModels(deps.voice(), voiceMode(deps.voice()));
  const speak = voices.filter((id) => !isGone(view, id));
  const names = (ids: readonly string[]): string => listed(ids.map((id) => view.models.find((m) => m.id === id)?.label ?? id));
  const line = (key: string, ids: string[], name: string, sub: string): Line[] =>
    ids.length === 0 ? [] : [{ key, ids, name, sub, part: partOf(view, ids, load.asked()) }];
  return [
    ...line("hear", hear, names(hear), hear.length === 1 ? "Hears you" : "Hear you"),
    ...line("speak", speak, names(speak), speak.length === 1 ? "Answers you" : "Answer you"),
    ...line("tools", view.helpers.map((x) => x.id), "Voice tools", "Run the models above"),
  ];
}

function headline(deps: VoiceStatusDeps, view: VoiceModelsView | null, lines: readonly Line[]): { title: string; sub: string } {
  const start = "You can start now";
  const shortcut = deps.shortcut();
  const press = shortcut === undefined ? start : `Press ${shortcut} and speak`;
  if (view === null && deps.load !== undefined) return { title: "Almost ready to talk", sub: "Waiting for Engine…" };
  if (view?.canDownload === false) return { title: press, sub: "Voice models download on macOS only." };
  if (voiceReady(deps)) return { title: press, sub: "My voice is on this Mac." };
  const failed = lines.find((l) => l.part.at === "failed")?.part.failed;
  if (failed !== undefined) {
    const label = [...(view?.models ?? []), ...(view?.helpers ?? [])].find((m) => m.id === failed.id)?.label ?? failed.id;
    return { title: "One part did not download", sub: `${label} stopped. Check the internet and free space, then try again.` };
  }
  if (lines.every((l) => ["missing", "here", "builtin"].includes(l.part.at))) {
    return { title: "My voice is not here yet", sub: "Download it to talk." };
  }
  return { title: start, sub: "Typing works already. My voice is on its way." };
}

function progress({ name, part }: Line, still: boolean): HTMLElement {
  const bar = el("progress", still ? "ob-bar ob-bar-still" : "ob-bar");
  bar.max = Math.max(part.total, 1);
  bar.value = part.have;
  bar.setAttribute("aria-label", `Downloading ${name}`);
  return bar;
}

function ending(load: VoiceLoad, view: VoiceModelsView, line: Line): HTMLElement[] {
  const { at, have, total } = line.part;
  const word = (text: string, cls = ""): HTMLElement => el("span", `ob-row-end ${cls}`.trim(), text);
  const get = (label: string): HTMLElement[] => {
    if (!view.canDownload) return [];
    const lacking = line.ids.filter((id) => ["missing", "failed"].includes(view.states[id]?.state ?? ""));
    const b = button(label, { onClick: () => background(load.download(lacking), "onboarding/voice-status") });
    b.classList.add("ob-get");
    b.dataset["part"] = line.key;
    b.setAttribute("aria-label", `${label}: ${line.name}`);
    return [b];
  };
  switch (at) {
    case "unknown": return [];
    case "here": return [word("✓ On this Mac", "ob-good")];
    case "builtin": return [word("Built into macOS", "ob-good")];
    case "going": return [progress(line, false), word(progressText(have, total))];
    case "installing": return [progress(line, true), word("Installing, a few minutes")];
    case "queued": return [word("Waiting its turn")];
    case "failed": {
      const failed = word("Failed", "ob-problem");
      failed.title = line.part.failed?.detail ?? "";
      return [failed, ...get("Try again")];
    }
    case "missing": return [word("Not on this Mac"), ...get("Download")];
  }
}

export interface VoiceStatus {
  render(body: HTMLElement, orb: HTMLElement): void;
  update(): void;
}

export function createVoiceStatus(deps: VoiceStatusDeps): VoiceStatus {
  let box: HTMLElement | undefined;
  let orbEl: HTMLElement | undefined;
  let shown = "";
  const said = el("p", "ob-said");
  said.setAttribute("role", "status");
  const parts = el("div", "ob-parts");

  function paint(): void {
    if (box === undefined || orbEl === undefined) return;
    const { load } = deps;
    const view = load?.view() ?? null;
    const lines = load === undefined || view === null ? [] : linesOf(deps, load, view);
    const head = headline(deps, view, lines);
    const key = JSON.stringify([head, lines, load?.problem()]);
    if (key === shown) return;
    shown = key;
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && box.contains(active) ? active.dataset["part"] : undefined;
    const summary = `${head.title}. ${head.sub}`;
    if (said.textContent !== summary) said.textContent = summary;
    const problem = el("p", "ob-hint ob-problem", load?.problem() ?? "");
    problem.setAttribute("role", "status");
    problem.hidden = problem.textContent === "";
    parts.replaceChildren(
      band(orbEl, head.title, head.sub),
      ...lines.map((line) => {
        const node = row(line.name, line.sub);
        node.dataset["part"] = line.key;
        node.dataset["at"] = line.part.at;
        if (load !== undefined && view !== null) node.append(...ending(load, view, line));
        return node;
      }),
      problem,
    );
    if (focused === undefined) return;
    const kept = parts.querySelector<HTMLElement>(`.ob-row[data-part="${focused}"]`);
    if (kept !== null) kept.tabIndex = -1;
    (kept?.querySelector<HTMLElement>(".ob-get") ?? kept)?.focus();
  }

  return {
    render(body, orb) {
      box = el("div", "ob-status");
      orbEl = orb;
      shown = "";
      box.append(said, parts);
      body.append(box);
      paint();
    },
    update: paint,
  };
}
