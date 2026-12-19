/**
 * Which tool-calling models a remote server of the catalogue offers (OpenRouter today):
 * GET <baseUrl>/models?supported_parameters=tools. Only servers the catalogue itself names
 * (never one from the screen or the settings), https only, no key sent: the list is public.
 * The reply is capped, time-limited and parsed with a schema; ids are shown with textContent.
 */
import { readCapped, type FetchFn } from "@agentic/kernel";
import { z } from "zod";
import { PROVIDERS } from "./catalog.js";

export type RemoteModelsResult =
  | { reachable: true; models: { id: string; name: string; free: boolean }[] }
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
        })
        .passthrough(),
    )
    .max(5000),
});

/** The catalogue's remote server by endpoint name, when it is one. */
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
    if (!ID.test(m.id) || seen.has(m.id)) return [];
    seen.add(m.id);
    const free = m.pricing?.prompt === "0" && m.pricing.completion === "0";
    return [{ id: m.id, name: m.name ?? m.id, free }];
  });
  return { reachable: true, models };
}
