import { endpointBaseUrlVar, endpointKeyOriginVar, endpointProfileVar, endpointToolsVar, MODEL_CHOICE_UNREAD } from "../models/index.js";
import type { EngineSettings } from "./schema.js";
import { boundTo } from "./server-keys.js";

const ROLE_VARS = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
} as const;

export function settingsToEnv(s: EngineSettings, modelsUnread = false): Record<string, string> {
  const out: Record<string, string> = {};
  out["LLM_PROVIDER"] = s.agent === "mock" ? "mock" : "llm";
  for (const [role, name] of Object.entries(ROLE_VARS) as [keyof typeof ROLE_VARS, string][]) {
    const ref = s.models[role];
    if (ref !== null) out[name] = ref;
    else if (modelsUnread && role !== "memory") out[name] = MODEL_CHOICE_UNREAD;
  }
  if (s.voice.enabled) out["AGENTIC_VOICE"] = "1";
  for (const [name, ep] of Object.entries(s.endpoints)) {
    out[endpointBaseUrlVar(name)] = ep.baseUrl;
    out[endpointProfileVar(name)] = ep.profile;
    if (ep.tools === true) out[endpointToolsVar(name)] = "1";
    const keyOrigin = boundTo(s, name);
    if (keyOrigin !== undefined) out[endpointKeyOriginVar(name)] = keyOrigin;
  }
  return out;
}

export interface LayerResult {
  applied: string[];
  overriddenByEnv: string[];
}

export function applySettingsUnderEnv(s: EngineSettings, env: Record<string, string | undefined>, modelsUnread = false): LayerResult {
  const applied: string[] = [];
  const overriddenByEnv: string[] = [];
  const isSet = (k: string): boolean => env[k] !== undefined && env[k] !== "";
  const envOwned = new Set<string>();
  for (const name of Object.keys(s.endpoints)) {
    const unit = [endpointBaseUrlVar(name), endpointProfileVar(name), endpointToolsVar(name), endpointKeyOriginVar(name)];
    if (unit.some(isSet)) for (const k of unit) envOwned.add(k);
  }
  for (const [k, v] of Object.entries(settingsToEnv(s, modelsUnread))) {
    const cur = env[k];
    if (envOwned.has(k)) {
      overriddenByEnv.push(k);
    } else if (cur === undefined || cur === "") {
      env[k] = v;
      applied.push(k);
    } else {
      overriddenByEnv.push(k);
    }
  }
  return { applied, overriddenByEnv };
}

export function envBeforeSettings(env: Record<string, string | undefined>, boot: LayerResult): Record<string, string | undefined> {
  const base = { ...env };
  for (const k of boot.applied) delete base[k];
  return base;
}

export function relayerSettings(
  next: EngineSettings,
  prev: EngineSettings,
  base: Record<string, string | undefined>,
  env: Record<string, string | undefined>,
  modelsUnread = false,
): string[] {
  const target = { ...base };
  applySettingsUnderEnv(next, target, modelsUnread);
  const names = new Set([ROLE_VARS.brain, ROLE_VARS.fast, ...Object.keys(settingsToEnv(prev)), ...Object.keys(settingsToEnv(next))]);
  const changed: string[] = [];
  for (const k of names) {
    const v = target[k];
    if (env[k] === v) continue;
    if (v === undefined) delete env[k];
    else env[k] = v;
    changed.push(k);
  }
  return changed;
}
