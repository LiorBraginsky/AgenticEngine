import { SECTIONS } from "../memory/sections.js";

export const TABS = [
  { id: "general", label: "General", icon: "gear" },
  { id: "look", label: "Look", icon: "palette" },
  { id: "voice", label: "Voice and language", icon: "mic" },
  { id: "memory", label: "Memory", icon: "book" },
  { id: "permissions", label: "Permissions", icon: "checklist" },
  { id: "connectors", label: "Connectors", icon: "plug" },
  { id: "models", label: "Models", icon: "brain" },
  { id: "spending", label: "Spending", icon: "chart" },
] as const;
export type TabId = (typeof TABS)[number]["id"];

const INNER = [
  { id: "presence", label: "How Engine appears", inside: "look" },
  { id: "languages", label: "Languages", inside: "voice" },
  { id: "speaks-first", label: "When Engine speaks first", inside: "voice" },
  { id: "activity-log", label: "Activity log", inside: "general" },
  { id: "licences", label: "Licences", inside: "general" },
  { id: "thinks", label: "Thinks", inside: "models" },
  { id: "model-tasks", label: "Tasks", inside: "models" },
  { id: "add-for-tasks", label: "Add a model for tasks", inside: "models", alsoFrom: ["model-tasks"] },
  { id: "get-models", label: "Get more models", inside: "models", alsoFrom: ["thinks", "service"] },
  { id: "listens", label: "Listens", inside: "models", alsoFrom: ["voice"] },
  { id: "speaks", label: "Speaks", inside: "models", alsoFrom: ["voice"] },
  { id: "get-voice", label: "Get more voice models", inside: "models", alsoFrom: ["listens", "speaks", "service", "voice", "languages"] },
  { id: "connect", label: "Connect a service", inside: "models", alsoFrom: ["voice"] },
  { id: "service", label: "Service", inside: "models", alsoFrom: ["connect", "listens", "speaks", "voice"] },
  { id: "service-key", label: "Change key", inside: "models", alsoFrom: ["service"] },
  { id: "service-data", label: "What is sent", inside: "models", alsoFrom: ["service", "listens", "speaks"] },
  { id: "connector", label: "Connector", inside: "connectors", alsoFrom: ["add-connector"] },
  { id: "add-connector", label: "Add a connector", inside: "connectors" },
  { id: "new-connector", label: "New connector", inside: "connectors", alsoFrom: ["add-connector"] },
  { id: "own-connector", label: "Your own connector", inside: "connectors", alsoFrom: ["add-connector"] },
  { id: "limits", label: "Limits for each kind of work", inside: "spending" },
  ...SECTIONS.map(({ id, title }) => ({ id, label: title, inside: "memory" as const })),
] as const satisfies readonly { id: string; label: string; inside: TabId; alsoFrom?: readonly string[] }[];
export type InnerId = (typeof INNER)[number]["id"];
export type PageId = TabId | InnerId;

export interface PageInfo {
  id: PageId;
  label: string;
  inside?: TabId;
  alsoFrom?: readonly PageId[];
}

const INFO = Object.fromEntries([...TABS.map(({ id, label }) => ({ id, label })), ...INNER].map((p) => [p.id, p])) as Readonly<Record<PageId, PageInfo>>;

export const PAGE_IDS: readonly PageId[] = [...TABS, ...INNER].map((p) => p.id);
export const pageInfo = (id: PageId): PageInfo => INFO[id];
export const isInner = (id: PageId): id is InnerId => INNER.some((p) => p.id === id);
export const tabOf = (id: PageId): TabId => TABS.find((t) => t.id === id)?.id ?? INFO[id].inside ?? "general";

export function whereIs(id: PageId): string {
  const { label, inside } = INFO[id];
  return inside === undefined ? label : `${INFO[inside].label}, ${label}`;
}
