import { pathOf } from "@agentic/contracts";
import { createMemoryLiveness, type MemoryLiveness, type ShellState } from "../../memory-liveness.js";
import { background } from "../../lifecycle/background.js";
import { createLiveSections, type LiveSections } from "../../memory/live-sections.js";
import { sectionHosts } from "../../memory/section-list.js";
import { SECTIONS, type SectionDescriptor, type SectionId } from "../../memory/sections.js";
import { createRitualsApi } from "../../rituals/api.js";
import { ritualMarkers } from "../../rituals/feed-markers.js";
import { setting } from "../dom.js";
import type { SettingId } from "../index-of-settings.js";
import { lead, panelRoot, type PageContext, type SettingsPage } from "./page.js";

interface Memory {
  hosts: Readonly<Record<SectionId, HTMLElement>>;
  sections: LiveSections;
  liveness: MemoryLiveness;
}

const INSIDE = { now: "now-lines", history: "said", facts: "known-facts", rules: "rule-list" } as const satisfies Record<SectionId, SettingId>;
const windows = new WeakMap<PageContext, Memory>();

function createMemory(ctx: PageContext): Memory {
  const { api } = ctx;
  const fallback = document.getElementById("settings-back");
  if (fallback === null) throw new Error("the Settings page has no way back");
  const hosts = sectionHosts();
  const rituals = createRitualsApi({ fetchFn: api.fetchFn, baseUrl: api.baseUrl, token: () => api.token });
  const sections = createLiveSections({ api, els: hosts, fallback, go: ctx.open, markers: ritualMarkers(() => rituals.view()) });
  let seen: ShellState = "connected";
  const liveness = createMemoryLiveness({
    fetchFn: api.fetchFn,
    url: `${api.baseUrl}${pathOf("memory.threads")}`,
    token: api.token,
    onState: (state) => {
      if (state !== seen) background(ctx.controller().follow(), "settings");
      seen = state;
      sections.onLivenessState(state);
    },
    isHidden: () => document.hidden,
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) sections.dropQuestions(); });
  return { hosts, sections, liveness };
}

function memoryOf(ctx: PageContext): Memory {
  const made = windows.get(ctx) ?? createMemory(ctx);
  windows.set(ctx, made);
  return made;
}

const pageOf = (section: SectionDescriptor): SettingsPage => ({
  mount(host, ctx) {
    const { id, title } = section;
    const { hosts, sections, liveness } = memoryOf(ctx);
    const box = setting(INSIDE[id], panelRoot(`${id}-root`, title, "mem-root"));
    box.append(hosts[id]);
    host.append(...("lead" in section ? [lead(section.lead)] : []), box);
    return {
      onOpen(): void {
        if (sections.current() === id) {
          liveness.checkNow();
          sections.onShown();
          return;
        }
        sections.open(id);
        liveness.start();
      },
      onLeave(): void {
        if (sections.current() !== id) return;
        liveness.stop();
        sections.dropQuestions();
        sections.leave();
      },
    };
  },
});

export const memorySections = Object.fromEntries(SECTIONS.map((s) => [s.id, pageOf(s)])) as Readonly<Record<SectionId, SettingsPage>>;
