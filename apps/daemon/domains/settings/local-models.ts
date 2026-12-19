/**
 * Which models a local OpenAI-compatible server (Ollama, LM Studio…) has: GET <baseUrl>/models.
 * The server is one in the settings or one of the catalogue's LOCAL_SERVERS.
 * Used by first-run setup to offer the models already pulled, instead of a free-text field.
 *
 * Loopback endpoints only: the daemon never makes a request to a remote host on the screen's
 * behalf here (no SSRF surface), and sends no key. The reply is parsed with a schema and
 * capped; ids are plain strings shown with textContent.
 */
import { MAX_REPLY_BYTES, readCapped, type FetchFn } from "@agentic/kernel";
import { z } from "zod";
import { parseBaseUrl } from "../models/index.js";
import { LOCAL_SERVERS } from "./catalog.js";
import type { EngineSettings } from "./schema.js";

export type LocalModelsResult =
  | { reachable: true; models: string[] }
  | { reachable: false; reason: "unknown_endpoint" | "not_loopback" | "unreachable" | "bad_reply" };

const ModelsReply = z.object({
  data: z.array(z.object({ id: z.string().min(1).max(200) }).passthrough()).max(500),
});

const TIMEOUT_MS = 2000;

export type { FetchFn };

export async function listLocalModels(
  settings: EngineSettings,
  endpoint: string,
  fetchFn: FetchFn = (u, i) => fetch(u, i),
): Promise<LocalModelsResult> {
  // A server in the settings, else one the catalogue knows on this Mac (not saved until it is used).
  const ep = Object.hasOwn(settings.endpoints, endpoint) ? settings.endpoints[endpoint] : LOCAL_SERVERS.find((s) => s.name === endpoint);
  if (!ep) return { reachable: false, reason: "unknown_endpoint" };
  const u = parseBaseUrl(ep.baseUrl);
  if (!u.ok || !u.value.loopback) return { reachable: false, reason: "not_loopback" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let text: string;
  try {
    const res = await fetchFn(`${u.value.url}/models`, { signal: ctrl.signal, redirect: "error" });
    if (!res.ok) return { reachable: false, reason: "unreachable" };
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > MAX_REPLY_BYTES) return { reachable: false, reason: "bad_reply" };
    const capped = await readCapped(res);
    if (capped === null) return { reachable: false, reason: "bad_reply" };
    text = capped;
  } catch {
    return { reachable: false, reason: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { reachable: false, reason: "bad_reply" };
  }
  const parsed = ModelsReply.safeParse(body);
  if (!parsed.success) return { reachable: false, reason: "bad_reply" };
  return { reachable: true, models: [...new Set(parsed.data.data.map((m) => m.id))].sort() };
}
