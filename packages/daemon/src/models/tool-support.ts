/**
 * Does the local model on the brain role call tools? Ask the server instead of keeping a list.
 *
 * Why: an OpenAI-compatible model runs without tools unless something says it can use them
 * (models/config.ts). Until now that was a hand-kept table or AGENTIC_MODEL_TOOLS=1, which an
 * app started from Finder cannot set, so every local brain ran with no memory tools, no
 * connectors and no Engine tools (Claude Code, rituals, end of conversation).
 *
 * How: Ollama reports each model's capabilities on its own API, POST <origin>/api/show
 * {"model": …} → {"capabilities": ["completion", "tools", …]}. Only for an endpoint that is
 * loopback AND has the `ollama` profile: the request goes to 127.0.0.1 / [::1] only and no
 * key is sent (with HTTP_PROXY set and no NO_PROXY, Bun routes loopback requests through the
 * proxy, the same as the model calls themselves; an app started from Finder has no proxy env). The reply is untrusted: capped, parsed with a schema, and only the one flag is kept.
 * Other servers (LM Studio, remote endpoints) have no such report; they stay on the table and
 * the AGENTIC_MODEL_TOOLS switch.
 *
 * The answer is stored in config.ts and read when a model client is built, so a client's
 * capability never changes while it lives (spec S2: no runtime degradation).
 */
import { z } from "zod";
import { detectedToolSupport, roleTarget, setDetectedToolSupport, toolsOverride, type EndpointConfig } from "./config.js";
import { readCapped, type FetchFn } from "../settings/local-models.js";

export type ToolSupport = "yes" | "no" | "unknown";

const ShowReply = z.object({ capabilities: z.array(z.string().max(64)).max(64).optional() }).passthrough();

/** /api/show carries the licence text and template too; a real reply is well under this. */
const MAX_REPLY_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 2000;

/** Can this endpoint be asked at all? Loopback Ollama only. */
export function canAskToolSupport(ep: EndpointConfig): boolean {
  return ep.loopback && ep.profile === "ollama";
}

/**
 * Ask Ollama whether `model` can call tools. "unknown" for anything but a clear answer: the
 * server is down, the model is not pulled, the reply is too big or malformed, or an older
 * Ollama that reports no capabilities. Never throws.
 */
export async function askToolSupport(
  ep: EndpointConfig,
  model: string,
  fetchFn: FetchFn = (u, i) => fetch(u, i),
  signal?: AbortSignal,
): Promise<ToolSupport> {
  if (!canAskToolSupport(ep)) return "unknown";
  const ctrl = new AbortController();
  const abort = (): void => ctrl.abort();
  const timer = setTimeout(abort, TIMEOUT_MS);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) return "unknown";
    // The base URL ends in /v1 (the OpenAI layer); Ollama's own API sits at the origin.
    const res = await fetchFn(new URL("/api/show", ep.baseUrl).href, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
      signal: ctrl.signal,
      redirect: "error",
    });
    if (!res.ok) {
      await res.body?.cancel();
      return "unknown";
    }
    if (Number(res.headers.get("content-length") ?? "0") > MAX_REPLY_BYTES) {
      await res.body?.cancel();
      return "unknown";
    }
    const text = await readCapped(res, MAX_REPLY_BYTES);
    if (text === null) return "unknown";
    const parsed = ShowReply.safeParse(JSON.parse(text));
    if (!parsed.success || parsed.data.capabilities === undefined) return "unknown";
    return parsed.data.capabilities.includes("tools") ? "yes" : "no";
  } catch {
    return "unknown"; // unreachable, timed out, aborted, or not JSON
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export interface BrainToolDetectorDeps {
  /** The env the model layer reads (the daemon's live one). */
  env: Record<string, string | undefined>;
  /** Called when the brain's model turned out to call tools: build the brain again. */
  onSupported: () => void;
  fetchFn?: FetchFn;
  now?: () => number;
  /** After an "unknown" answer, do not ask again sooner than this. Default 15 s. */
  retryMs?: number;
  log?: (line: string) => void;
}

/**
 * Keeps the brain's tool capability in step with what the local server says. `kick()` is cheap
 * and safe to call often (at start, after a settings save, at the start of each turn): it asks
 * only while the answer is still unknown, one request at a time, and not more often than
 * `retryMs`, so an Ollama started after the Engine is picked up by the next turn.
 */
export class BrainToolDetector {
  private running: Promise<void> | undefined;
  private lastAsked: { key: string; at: number } | undefined;
  private rebuildOwed = false;
  private readonly stopCtrl = new AbortController();

  constructor(private readonly deps: BrainToolDetectorDeps) {}

  kick(): void {
    if (this.running || this.stopCtrl.signal.aborted) return;
    if (this.rebuildOwed) {
      this.rebuild();
      return;
    }
    const { env } = this.deps;
    if ((env["LLM_PROVIDER"] ?? "mock") === "mock") return; // the offline agent calls no model
    if (toolsOverride(env) !== undefined) return; // the user decided
    const target = roleTarget("brain", env);
    const ep = target.endpoint;
    if (target.configError !== undefined || !ep || target.tools || !canAskToolSupport(ep)) return;
    const model = target.ref.model;
    if (detectedToolSupport(ep, model) !== undefined) return; // asked and answered
    const now = (this.deps.now ?? Date.now)();
    const key = `${ep.baseUrl}\u0000${model}`;
    if (this.lastAsked?.key === key && now - this.lastAsked.at < (this.deps.retryMs ?? 15_000)) return;
    this.lastAsked = { key, at: now };
    this.running = askToolSupport(ep, model, this.deps.fetchFn, this.stopCtrl.signal)
      .then((answer) => {
        if (answer === "unknown" || this.stopCtrl.signal.aborted) return;
        setDetectedToolSupport(ep, model, answer === "yes");
        (this.deps.log ?? console.log)(
          `[models] ${ep.name} says ${model} ${answer === "yes" ? "can call tools: tools on" : "cannot call tools: tools stay off"}`,
        );
        if (answer === "yes") this.rebuild();
      })
      .finally(() => {
        this.running = undefined;
        // The model may have changed while this request ran (a Settings save): look again.
        // No loop: an answered model is skipped and an unknown one waits out the retry gap.
        this.kick();
      });
  }

  /** Build the brain again; if that throws, the next kick tries once more. */
  private rebuild(): void {
    this.rebuildOwed = true;
    try {
      this.deps.onSupported();
      this.rebuildOwed = false;
    } catch (err) {
      console.error("[models] rebuild after tool detection failed:", err instanceof Error ? err.message : "non-Error thrown");
    }
  }

  /** The request in flight, if any (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.running) await this.running; // a finished request may have started the next one
  }

  stop(): void {
    this.stopCtrl.abort();
  }
}
