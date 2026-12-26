import type { RemoteModelEntry } from "@agentic/contracts";
import type { FetchFn } from "@agentic/kernel";
import { z } from "zod";
import { askForList, listVendorModels, usableModels, type ListedModels } from "../models/index.js";
import type { ResolveOpts } from "../secrets/index.js";
import { PROVIDERS } from "./catalog.js";

export type RemoteModelsResult = ListedModels | { reachable: false; reason: "unknown_endpoint" };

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

export async function listRemoteModels(endpoint: string, fetchFn?: FetchFn): Promise<RemoteModelsResult> {
  const server = remoteServer(endpoint);
  if (!server) return { reachable: false, reason: "unknown_endpoint" };
  const reply = await askForList(`${server.baseUrl}/models?supported_parameters=tools`, {}, fetchFn);
  if (!reply.ok) return { reachable: false, reason: reply.reason };
  const parsed = Reply.safeParse(reply.body);
  if (!parsed.success) return { reachable: false, reason: "bad_reply" };
  return { reachable: true, models: usableModels(parsed.data.data.filter(canChat)).map(entry) };
}

export async function listProviderModels(provider: string, fetchFn?: FetchFn, resolverOpts?: ResolveOpts): Promise<RemoteModelsResult> {
  const listed = await listVendorModels(provider, { fetch: fetchFn, ...(resolverOpts ? { resolverOpts } : {}) });
  if (!listed.reachable) return listed;
  const names = PROVIDERS.find((p) => p.vendor === provider)?.modelNames ?? {};
  return { reachable: true, models: listed.models.map((m) => ({ ...m, name: names[m.id] ?? m.name })) };
}
