/**
 * Settings as a config layer under the environment (architecture §5:
 * defaults → user settings file → environment).
 *
 * The model layer reads env names (models/config.ts). Rather than teach every reader a
 * second source, the daemon fills those names from settings at boot, only where the
 * environment leaves them unset: a developer's env still wins.
 */
import { endpointBaseUrlVar, endpointProfileVar } from "../models/config.js";
import type { EngineSettings } from "./schema.js";

const ROLE_VARS = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
} as const;

/** The env names and values these settings stand for. Pure. */
export function settingsToEnv(s: EngineSettings): Record<string, string> {
  const out: Record<string, string> = {};
  if (s.agent !== "default") out["LLM_PROVIDER"] = s.agent;
  for (const [role, name] of Object.entries(ROLE_VARS) as [keyof typeof ROLE_VARS, string][]) {
    const ref = s.models[role];
    if (ref !== null) out[name] = ref;
  }
  if (s.voice.enabled) out["AGENTIC_VOICE"] = "1";
  for (const [name, ep] of Object.entries(s.endpoints)) {
    out[endpointBaseUrlVar(name)] = ep.baseUrl;
    out[endpointProfileVar(name)] = ep.profile;
  }
  return out;
}

export interface LayerResult {
  /** Names this call set from settings. */
  applied: string[];
  /** Names settings wanted to set but the environment already had (env wins). */
  overriddenByEnv: string[];
}

/** Fill unset env names from settings. Mutates `env` (normally `Bun.env`). */
export function applySettingsUnderEnv(s: EngineSettings, env: Record<string, string | undefined>): LayerResult {
  const applied: string[] = [];
  const overriddenByEnv: string[] = [];
  const isSet = (k: string): boolean => env[k] !== undefined && env[k] !== "";
  // An endpoint is one unit: if the env sets its URL or its profile, settings fill neither,
  // so an env URL is never paired with a settings profile (or the reverse).
  const envOwned = new Set<string>();
  for (const name of Object.keys(s.endpoints)) {
    const pair = [endpointBaseUrlVar(name), endpointProfileVar(name)];
    if (pair.some(isSet)) for (const k of pair) envOwned.add(k);
  }
  for (const [k, v] of Object.entries(settingsToEnv(s))) {
    const cur = env[k];
    if (envOwned.has(k)) {
      if (cur !== v) overriddenByEnv.push(k);
    } else if (cur === undefined || cur === "") {
      env[k] = v;
      applied.push(k);
    } else if (cur !== v) {
      overriddenByEnv.push(k);
    }
  }
  return { applied, overriddenByEnv };
}
