import { hostEnv } from "@agentic/kernel";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { SmartDistillerProvider } from "./providers/smart-distiller-provider.js";
import type { MemoryProvider } from "./memory-provider.js";
import type { ResolveOpts } from "../secrets/index.js";
import { roleCredential, roleIsSet, roleTarget, type ModelRole, type RoleCredential } from "../models/index.js";

/**
 * Providers chosen by name only. "dumb-tail" stores messages verbatim: it exists for tests and
 * development (MEMORY_PROVIDER=dumb-tail) and is never picked automatically.
 */
const REGISTRY = new Map<string, MemoryProvider>([["dumb-tail", new DumbTailProvider()]]);

/** Options accepted by buildMemoryProvider.
 *
 * resolveKey — test seam (Strike-4: no shell-out in unit tests): the credential of an
 * explicitly set memory role. Production callers pass nothing (resolveMemoryRoleKey). */
export interface BuildMemoryProviderOpts {
  resolveKey?: () => RoleCredential;
  /** Env the model roles are read from (tests). Default Bun.env. */
  env?: Record<string, string | undefined>;
  /** The network the distiller's client uses (tests: a fake endpoint). Default globalThis.fetch. */
  fetch?: typeof globalThis.fetch;
}

/** Phase 2 S2a/S2b: whether the memory role's vendor can run (see models/role-client.ts). */
export function resolveMemoryRoleKey(env?: Record<string, string | undefined>, opts?: ResolveOpts): RoleCredential {
  return roleCredential("memory", env, opts);
}

/** Which configured connection distills, and the key already resolved for it (if any). */
export interface DistillConnection {
  connection: ModelRole;
  apiKey?: string;
}

/**
 * The connection distillation runs on. Engine always has a configured model, so there is
 * always one; a missing memory-role credential alone never turns distillation off.
 *   - The memory role set to a syntactically broken value: stays on the memory role (a broken
 *     role is never moved to another vendor), so every run is skipped with a log line until fixed.
 *   - The memory role set and its credential resolves: the memory role.
 *   - The memory role set but its credential is missing: the fix hint is logged and distillation
 *     runs on the brain's connection.
 *   - The memory role unset: its default model when that model is on the brain's vendor (same
 *     credential as the brain), otherwise the brain's connection (local, sign-in or key).
 */
export function distillConnection(
  env: Record<string, string | undefined> = hostEnv(),
  resolveKey: () => RoleCredential = () => resolveMemoryRoleKey(env),
): DistillConnection {
  const memory = roleTarget("memory", env);
  const onMemory = (): DistillConnection => {
    const cred = resolveKey();
    return { connection: "memory", ...(cred.ok && cred.apiKey ? { apiKey: cred.apiKey } : {}) };
  };
  if (roleIsSet("memory", env)) {
    if (memory.configError !== undefined) return { connection: "memory" };
    const cred = resolveKey();
    if (cred.ok) return { connection: "memory", ...(cred.apiKey ? { apiKey: cred.apiKey } : {}) };
    console.error(`[memory] the memory model's credential is missing; distilling on the brain's connection. ${cred.fixHint}`);
    return { connection: "brain" };
  }
  const brain = roleTarget("brain", env);
  const sameVendor = brain.configError === undefined && brain.endpoint === undefined && brain.ref.provider === memory.ref.provider;
  // Same vendor, same credential as the brain: a missing one fails both, so stay (runs are skipped).
  return sameVendor ? onMemory() : { connection: "brain" };
}

/**
 * Select the active MemoryProvider by the MEMORY_PROVIDER env var. Unset or "smart": the smart
 * distiller on distillConnection(). A name from REGISTRY: that provider. An unknown name logs
 * and uses the smart distiller (never throws, ADR-0010 gotcha-#9 posture).
 */
export function buildMemoryProvider(opts?: BuildMemoryProviderOpts): MemoryProvider {
  const id = hostEnv()["MEMORY_PROVIDER"] ?? "smart";
  const named = id === "smart" ? undefined : REGISTRY.get(id);
  if (named) return named;
  if (id !== "smart") console.error(`[memory] Unknown MEMORY_PROVIDER="${id}"; using the smart distiller`);
  const env = opts?.env;
  const picked = distillConnection(env ?? hostEnv(), opts?.resolveKey ?? (() => resolveMemoryRoleKey(env)));
  return new SmartDistillerProvider({ ...picked, ...(env ? { env } : {}), ...(opts?.fetch ? { fetch: opts.fetch } : {}) });
}
