import { defaultSettings, parseSettingsFile, type EngineSettings } from "./schema.js";

type Json = Record<string, unknown>;

export interface SettingsRead {
  settings: EngineSettings;
  issues: string[];
  dropped: string[];
}

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export const nothingRead = (issues: string[]): SettingsRead => ({
  settings: { ...defaultSettings(), tasks: { mode: "manual" } },
  issues,
  dropped: Object.keys(defaultSettings()),
});

export function readSections(file: unknown): SettingsRead {
  let r = parseSettingsFile(file);
  if (r.ok) return { settings: r.value, issues: [], dropped: [] };
  if (!isObject(file)) return nothingRead(r.issues);
  const left: Json = { tasks: { mode: "manual" }, ...file };
  const issues: string[] = [];
  const dropped = new Set<string>();
  while (!r.ok) {
    const bad = r.sections.filter((s) => s in left);
    issues.push(...r.issues);
    if (bad.length === 0) return nothingRead(issues);
    for (const section of bad) {
      delete left[section];
      dropped.add(section);
    }
    r = parseSettingsFile(left);
  }
  return { settings: r.value, issues, dropped: [...dropped] };
}
