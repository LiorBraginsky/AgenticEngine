export const TABS = [
  { id: "general", label: "General", icon: "gear" },
  { id: "look", label: "Look", icon: "palette" },
  { id: "voice", label: "Voice", icon: "mic" },
  { id: "models", label: "Models", icon: "brain" },
  { id: "connectors", label: "Connectors", icon: "plug" },
  { id: "memory", label: "Memory", icon: "book" },
  { id: "tasks", label: "Tasks", icon: "checklist" },
  { id: "usage", label: "Usage", icon: "chart" },
  { id: "limits", label: "Limits", icon: "gauge" },
] as const;
export type TabId = (typeof TABS)[number]["id"];

const INNER = [
  { id: "advanced", label: "Advanced", inside: "general" },
  { id: "voice-models", label: "All voice models", inside: "voice", alsoFrom: "models" },
] as const satisfies readonly { id: string; label: string; inside: TabId; alsoFrom?: TabId }[];
export type PageId = TabId | (typeof INNER)[number]["id"];

export interface PageInfo {
  id: PageId;
  label: string;
  inside?: TabId;
  alsoFrom?: TabId;
}

const INFO = Object.fromEntries([...TABS.map(({ id, label }) => ({ id, label })), ...INNER].map((p) => [p.id, p])) as Readonly<Record<PageId, PageInfo>>;

export const PAGE_IDS: readonly PageId[] = [...TABS, ...INNER].map((p) => p.id);
export const pageInfo = (id: PageId): PageInfo => INFO[id];
export const tabOf = (id: PageId): TabId => TABS.find((t) => t.id === id)?.id ?? INFO[id].inside ?? "general";

export function whereIs(id: PageId): string {
  const { label, inside } = INFO[id];
  return inside === undefined ? label : `${INFO[inside].label}, ${label}`;
}
