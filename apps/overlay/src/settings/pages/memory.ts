import { sectionRow } from "../../memory/section-list.js";
import { SECTIONS } from "../../memory/sections.js";
import { setting } from "../dom.js";
import { memorySection } from "../sections-memory.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const memory: SettingsPage = {
  cards: (view, draft, _ui, cb) => [memorySection(view, draft, cb)],
  mount(host, { open }) {
    const ways = panelRoot("memory-sections", "What is in memory", "mem-ways");
    ways.append(...SECTIONS.map((s) => setting(s.id, sectionRow(s, open))));
    host.prepend(ways);
    return {};
  },
};
