import type { IconName, PickContent, PickRow } from "../../ui/index.js";
import type { Screen } from "./live.js";

export interface TileOptions {
  key: string;
  label: string;
  title: string;
  lead: IconName;
  state: readonly (Node | null)[];
  content(): PickContent;
  find?: { label: string; onInput(query: string): void } | undefined;
  onOpen?(): void;
}

export const inUse = (isChosen: boolean): Pick<PickRow, "isChosen" | "aside"> => ({ isChosen, ...(isChosen ? { aside: "In use" } : {}) });

export function tile(s: Screen, { key, label, title, lead, state, ...list }: TileOptions): HTMLElement {
  const box = s.list({ ...list, name: `menu ${key}`, label, look: "tile", trigger: { text: title, about: `${label}: ${title}. Change`, lead, state } });
  box.classList.add("v-tile");
  box.dataset["tile"] = key;
  return box;
}
