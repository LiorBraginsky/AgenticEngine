/**
 * Settings as a config layer under the environment (architecture §5:
 * defaults → user settings file → environment).
 *
 * The model layer reads env names (models/config.ts). Rather than teach every reader a
 * second source, the daemon fills those names from settings at boot, only where the
 * environment leaves them unset: a developer's env still wins.
 */
import { endpointBaseUrlVar, endpointProfileVar, endpointToolsVar } from "../models/index.js";
import type { EngineSettings } from "./schema.js";

const ROLE_VARS = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
} as const;

/** The env names and values these settings stand for. Pure. */
export function settingsToEnv(s: EngineSettings): Record<string, string> {
  const out: Record<string, string> = {};
  // "default" is the real model: the offline test agent (mock) answers only when it is chosen by
  // name, here or in the environment. Live test 2026-12-10: a default that meant the mock put its
  // colour picker into real voice turns and left them waiting for a pick that never came.
  out["LLM_PROVIDER"] = s.agent === "mock" ? "mock" : "llm";
  for (const [role, name] of Object.entries(ROLE_VARS) as [keyof typeof ROLE_VARS, string][]) {
    const ref = s.models[role];
    if (ref !== null) out[name] = ref;
  }
  if (s.voice.enabled) out["AGENTIC_VOICE"] = "1";
  for (const [name, ep] of Object.entries(s.endpoints)) {
    out[endpointBaseUrlVar(name)] = ep.baseUrl;
    out[endpointProfileVar(name)] = ep.profile;
    if (ep.tools === true) out[endpointToolsVar(name)] = "1";
  }
  return out;
}

export interface LayerResult {
  /** Names this call set from settings. */
  applied: string[];
  /** Names settings wanted to set but the environment already had, same value or not (env wins). */
  overriddenByEnv: string[];
}

/** Fill unset env names from settings. Mutates `env` (normally `Bun.env`). */
export function applySettingsUnderEnv(s: EngineSettings, env: Record<string, string | undefined>): LayerResult {
  const applied: string[] = [];
  const overriddenByEnv: string[] = [];
  const isSet = (k: string): boolean => env[k] !== undefined && env[k] !== "";
  // An endpoint is one unit: if the env sets its URL, profile or tools switch, settings fill none,
  // so an env URL is never paired with a settings profile or switch (or the reverse).
  const envOwned = new Set<string>();
  for (const name of Object.keys(s.endpoints)) {
    const pair = [endpointBaseUrlVar(name), endpointProfileVar(name), endpointToolsVar(name)];
    if (pair.some(isSet)) for (const k of pair) envOwned.add(k);
  }
  for (const [k, v] of Object.entries(settingsToEnv(s))) {
    const cur = env[k];
    if (envOwned.has(k)) {
      overriddenByEnv.push(k);
    } else if (cur === undefined || cur === "") {
      env[k] = v;
      applied.push(k);
    } else {
      // Env-owned even when equal today: a later save must not report it as settings-driven.
      overriddenByEnv.push(k);
    }
  }
  return { applied, overriddenByEnv };
}

/** The env as it was before the boot layer: `env` without the names settings filled. */
export function envBeforeSettings(env: Record<string, string | undefined>, boot: LayerResult): Record<string, string | undefined> {
  const base = { ...env };
  for (const k of boot.applied) delete base[k];
  return base;
}

/**
 * Apply saved settings to the running env (no restart). Names the environment set itself
 * (`base`, the env before the boot layer) keep winning; every other name the old or new
 * settings stand for follows `next`, and a name `next` no longer sets is removed.
 * Mutates `env`; returns the names whose value changed.
 */
export function relayerSettings(
  next: EngineSettings,
  prev: EngineSettings,
  base: Record<string, string | undefined>,
  env: Record<string, string | undefined>,
): string[] {
  const target = { ...base };
  applySettingsUnderEnv(next, target);
  const names = new Set([...Object.keys(settingsToEnv(prev)), ...Object.keys(settingsToEnv(next))]);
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
