import { hostEnv } from "@agentic/kernel";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { SmartDistillerProvider } from "./providers/smart-distiller-provider.js";
import type { MemoryProvider } from "./memory-provider.js";
import type { ResolveOpts } from "../secrets/index.js";
import { createRoleBaseClient, roleCredential, roleIsSet, roleTarget, type ModelClient, type ModelLedger, type ModelRole, type RoleCredential, withCostRecording } from "../models/index.js";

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
  if (!roleIsSet("memory", env)) return { connection: "brain" };
  if (roleTarget("memory", env).configError !== undefined) return { connection: "memory" };
  const cred = resolveKey();
  if (cred.ok) return { connection: "memory", ...(cred.apiKey ? { apiKey: cred.apiKey } : {}) };
  console.error(`[memory] the memory model's credential is missing; distilling on the brain's connection. ${cred.fixHint}`);
  return { connection: "brain" };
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

export function createSummaryModel(env: Record<string, string | undefined>): ModelClient {
  const { connection, apiKey } = distillConnection(env);
  return withCostRecording(createRoleBaseClient(connection, { env, ...(apiKey !== undefined ? { apiKey } : {}) }), "memory");
}
