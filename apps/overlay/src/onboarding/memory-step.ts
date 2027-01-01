import type { EngineSettings, MemorySwitches } from "../settings/types.js";
import { group, row, toggle } from "../ui/ds.js";
import type { TooltipPoint } from "../ui/index.js";

interface MemorySwitch {
  key: keyof MemorySwitches;
  label: string;
  line: Readonly<Record<"on" | "off", string>>;
  points: readonly TooltipPoint[];
}

export const MEMORY_SWITCHES = [
  {
    key: "facts",
    label: "Remember facts about me",
    line: { off: "Like your name or your plans", on: "Like your name or your plans" },
    points: [{ title: "What it does", text: "Engine notices things like your name or your plans and uses them later." }],
  },
  {
    key: "summaries",
    label: "Summarise my days",
    line: { off: "Your AI reads your conversations", on: "Turning off erases the current page" },
    points: [
      { title: "Why", text: "A long conversation keeps its thread, and you can ask “What did I do last Tuesday?”" },
      { title: "Who reads what", text: "Your AI gets your conversations to write the summaries and a short page of what matters now, and reads that page with every message." },
      { title: "Where they are kept", text: "Both are saved on this Mac. If you turn this off, the page is erased." },
    ],
  },
] as const satisfies readonly MemorySwitch[];

export type MemoryAnswer = Partial<Record<keyof MemorySwitches, "on" | "off">> & { confirmed?: true };

export function parseMemoryAnswer(raw: unknown): MemoryAnswer | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const out: MemoryAnswer = {};
  for (const { key } of MEMORY_SWITCHES) {
    const v = (raw as Record<string, unknown>)[key];
    if (v === "on" || v === "off") out[key] = v;
  }
  if ((raw as Record<string, unknown>)["confirmed"] === true) out.confirmed = true;
  return Object.keys(out).length === 0 ? undefined : out;
}

export function withMemoryAnswer(stored: EngineSettings["memory"], a: MemoryAnswer): NonNullable<EngineSettings["memory"]> {
  const rest = a.confirmed === true ? "off" : null;
  return {
    facts: a.facts ?? stored?.facts ?? rest,
    summaries: a.summaries ?? stored?.summaries ?? rest,
    since: stored?.since ?? null,
  };
}

export function memoryUnanswered(m: MemorySwitches | undefined): boolean {
  return m?.facts === null && m.summaries === null;
}

export interface MemoryStep {
  render(body: HTMLElement): void;
  confirm(): void;
  setStored(stored: MemorySwitches): void;
  answer(): MemoryAnswer | undefined;
}

export function createMemoryStep(): MemoryStep {
  let stored: MemorySwitches = { facts: null, summaries: null };
  let picked: MemoryAnswer = {};
  const shown = (key: keyof MemorySwitches): "on" | "off" => picked[key] ?? stored[key] ?? "off";
  return {
    render(body): void {
      const title = document.createElement("h1");
      title.className = "ob-title";
      title.textContent = "What should Engine remember?";
      const text = document.createElement("p");
      text.className = "ob-text";
      text.textContent = "Both use your AI in the background, so your provider may charge you. You can change this in Settings.";
      const rows = MEMORY_SWITCHES.map(({ key, label, line }) => {
        const control = toggle({ checked: shown(key) === "on", onChange: (on) => {
          picked = { ...picked, [key]: on ? "on" : "off" };
          if (sub) sub.textContent = line[shown(key)];
        } });
        control.name = `memory-${key}`;
        const el = row({ label, sub: line[shown(key)], control });
        const sub = el.querySelector(".ds-row-sub");
        return el;
      });
      const details = document.createElement("div");
      details.append(...MEMORY_SWITCHES.map(({ label, points }) => {
        const p = document.createElement("p");
        p.className = "ob-fine";
        const name = document.createElement("strong");
        name.textContent = `${label}. `;
        p.append(name, points.map(({ text: said }) => said).join(" "));
        return p;
      }));
      body.append(title, text, group({ foot: "With both off, your conversation is still kept, but Engine saves no facts, even if you ask." }, rows), details);
    },
    confirm(): void {
      picked = { ...picked, confirmed: true };
    },
    setStored(s): void {
      stored = s;
    },
    answer: () => (Object.keys(picked).length === 0 ? undefined : { ...picked }),
  };
}
