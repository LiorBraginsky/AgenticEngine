import type { DataRetention, KeyProblem, RemoteModelEntry } from "@agentic/contracts";
import { readCapped, type FetchFn } from "@agentic/kernel";
import { forgetResolved, resolveSecret, type ResolveOpts } from "../secrets/index.js";
import { chatConnection } from "./adapters/chat/index.js";
import { priceOf } from "./cost.js";

export type ListFault = "unreachable" | "bad_reply";
export type ListedModels = { reachable: true; models: RemoteModelEntry[]; retention?: DataRetention } | { reachable: false; reason: ListFault | KeyProblem | "unknown_provider" | "no_key"; otherKey?: string };

const MAX_BYTES = 8 * 1024 * 1024;
const REFUSAL_MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;
const ID = /^[A-Za-z0-9._/:-]{1,200}$/;

export async function askForList(url: string, headers: Record<string, string>, fetchFn: FetchFn = (u, i) => fetch(u, i)): Promise<{ ok: true; body: unknown; headers: Headers } | { ok: false; reason: ListFault; refused?: { status: number; body: string } }> {
  let text: string | null;
  let replied: Headers;
  try {
    const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!res.ok) {
      const refused = { status: res.status, body: (await readCapped(res, REFUSAL_MAX_BYTES).catch(() => null)) ?? "" };
      return { ok: false, reason: "unreachable", refused };
    }
    replied = res.headers;
    text = await readCapped(res, MAX_BYTES);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  try {
    return text === null ? { ok: false, reason: "bad_reply" } : { ok: true, body: JSON.parse(text), headers: replied };
  } catch {
    return { ok: false, reason: "bad_reply" };
  }
}

export function usableModels<T extends { id: string }>(models: readonly T[]): T[] {
  const seen = new Set<string>();
  return models.filter((m) => ID.test(m.id) && !seen.has(m.id) && seen.add(m.id));
}

export async function listVendorModels(provider: string, opts: { fetch?: FetchFn | undefined; resolverOpts?: ResolveOpts } = {}): Promise<ListedModels> {
  const { access, list } = chatConnection(provider) ?? {};
  if (!list || access?.kind !== "key") return { reachable: false, reason: "unknown_provider" };
  const secret = resolveSecret(access.secret, opts.resolverOpts);
  if (!secret.ok || !secret.key.trim()) return { reachable: false, reason: "no_key" };
  const reply = await askForList(list.url, list.headers(secret.key), opts.fetch);
  if (!reply.ok) {
    const problem = reply.refused && list.refusal(reply.refused.status, reply.refused.body);
    if (problem === "key_refused") forgetResolved(access.secret);
    const otherKey = problem === "key_refused" ? Object.entries(list.otherKeys ?? {}).find(([start]) => secret.key.startsWith(start))?.[1] : undefined;
    return { reachable: false, reason: problem ?? reply.reason, ...(otherKey !== undefined ? { otherKey } : {}) };
  }
  const models = list.read(reply.body);
  if (!models) return { reachable: false, reason: "bad_reply" };
  const retention = list.retention?.(reply.headers);
  return {
    reachable: true,
    models: usableModels(models).map((m) => ({ ...priceOf(provider, m.id), ...m, free: false })),
    ...(retention !== undefined ? { retention } : {}),
  };
}
