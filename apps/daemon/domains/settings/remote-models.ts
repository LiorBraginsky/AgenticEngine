import type { RemoteModelEntry } from "@agentic/contracts";
import { readCapped, type FetchFn } from "@agentic/kernel";
import { z } from "zod";
import { PROVIDERS } from "./catalog.js";

export type RemoteModelsResult =
  | { reachable: true; models: RemoteModelEntry[] }
  | { reachable: false; reason: "unknown_endpoint" | "unreachable" | "bad_reply" };

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const ID = /^[A-Za-z0-9._/:-]{1,200}$/;

const Reply = z.object({
  data: z
    .array(
      z
        .object({
          id: z.string(),
          name: z.string().max(300).optional(),
          pricing: z.object({ prompt: z.string().optional(), completion: z.string().optional() }).passthrough().optional(),
          context_length: z.number().nullish().catch(undefined),
          created: z.number().nullish().catch(undefined),
          architecture: z.object({ input_modalities: z.array(z.string()).optional() }).passthrough().nullish().catch(undefined),
          endpoints: z.array(z.string()).nullish().catch(undefined),
        })
        .passthrough(),
    )
    .max(5000),
});

type Listed = z.infer<typeof Reply>["data"][number];

const perMillion = (perToken: string | undefined): number | undefined => {
  const n = perToken === undefined || perToken.trim() === "" ? NaN : Number(perToken);
  return Number.isFinite(n) && n >= 0 ? Number((n * 1e6).toFixed(4)) : undefined;
};

const canChat = (m: Listed): boolean => !Array.isArray(m.endpoints) || m.endpoints.length === 0 || m.endpoints.some((e) => e.endsWith("/chat/completions"));

function entry(m: Listed): RemoteModelEntry {
  const [, maker, short] = /^([^:]{1,60}): (.+)$/.exec(m.name ?? "") ?? [];
  const inPrice = perMillion(m.pricing?.prompt);
  const outPrice = perMillion(m.pricing?.completion);
  return {
    id: m.id,
    name: short ?? m.name ?? m.id,
    free: inPrice === 0 && outPrice === 0,
    ...(maker !== undefined ? { maker } : {}),
    ...(typeof m.context_length === "number" && m.context_length > 0 ? { contextTokens: m.context_length } : {}),
    ...(inPrice !== undefined ? { inPrice } : {}),
    ...(outPrice !== undefined ? { outPrice } : {}),
    ...(m.architecture?.input_modalities?.includes("image") === true ? { images: true } : {}),
    ...(typeof m.created === "number" ? { created: m.created } : {}),
  };
}

export function remoteServer(endpoint: string): { baseUrl: string } | undefined {
  const e = PROVIDERS.find((p) => p.endpoint?.name === endpoint)?.endpoint;
  return e !== undefined && e.baseUrl.startsWith("https://") ? e : undefined;
}

export async function listRemoteModels(endpoint: string, fetchFn: FetchFn = (u, i) => fetch(u, i)): Promise<RemoteModelsResult> {
  const server = remoteServer(endpoint);
  if (!server) return { reachable: false, reason: "unknown_endpoint" };
  let text: string | null;
  try {
    const res = await fetchFn(`${server.baseUrl}/models?supported_parameters=tools`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!res.ok) return { reachable: false, reason: "unreachable" };
    text = await readCapped(res, MAX_BYTES);
  } catch {
    return { reachable: false, reason: "unreachable" };
  }
  if (text === null) return { reachable: false, reason: "bad_reply" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { reachable: false, reason: "bad_reply" };
  }
  const parsed = Reply.safeParse(body);
  if (!parsed.success) return { reachable: false, reason: "bad_reply" };
  const seen = new Set<string>();
  const models = parsed.data.data.flatMap((m) => {
    if (!ID.test(m.id) || seen.has(m.id) || !canChat(m)) return [];
    seen.add(m.id);
    return [entry(m)];
  });
  return { reachable: true, models };
}
