import { hostEnv } from "@agentic/kernel";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { SmartDistillerProvider } from "./providers/smart-distiller-provider.js";
import type { MemoryProvider } from "./memory-provider.js";
import type { ResolveOpts } from "../secrets/index.js";
import { roleCredential, roleIsSet, roleTarget, type ModelLedger, type ModelRole, type RoleCredential } from "../models/index.js";

const REGISTRY = new Map<string, MemoryProvider>([["dumb-tail", new DumbTailProvider()]]);

export interface BuildMemoryProviderOpts {
  resolveKey?: () => RoleCredential;
  env?: Record<string, string | undefined>;
  fetch?: typeof globalThis.fetch;
  ledger?: ModelLedger;
}

export function resolveMemoryRoleKey(env?: Record<string, string | undefined>, opts?: ResolveOpts): RoleCredential {
  return roleCredential("memory", env, opts);
}

export interface DistillConnection {
  connection: ModelRole;
  apiKey?: string;
}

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
  return sameVendor ? onMemory() : { connection: "brain" };
}

export function buildMemoryProvider(opts?: BuildMemoryProviderOpts): MemoryProvider {
  const id = hostEnv()["MEMORY_PROVIDER"] ?? "smart";
  const named = id === "smart" ? undefined : REGISTRY.get(id);
  if (named) return named;
  if (id !== "smart") console.error(`[memory] Unknown MEMORY_PROVIDER="${id}"; using the smart distiller`);
  const env = opts?.env;
  const picked = distillConnection(env ?? hostEnv(), opts?.resolveKey ?? (() => resolveMemoryRoleKey(env)));
  return new SmartDistillerProvider({ ...picked, ...(env ? { env } : {}), ...(opts?.fetch ? { fetch: opts.fetch } : {}), ...(opts?.ledger ? { ledger: opts.ledger } : {}) });
}
