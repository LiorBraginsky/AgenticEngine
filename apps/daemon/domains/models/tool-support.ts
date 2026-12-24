import { readCapped, type FetchFn } from "@agentic/kernel";
import { z } from "zod";
import { detectedToolSupport, roleTarget, setDetectedToolSupport, toolsOverride, type EndpointConfig } from "./config.js";

export type ToolSupport = "yes" | "no" | "unknown";

const ShowReply = z.object({ capabilities: z.array(z.string().max(64)).max(64).optional() }).passthrough();

const MAX_REPLY_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 2000;

export function canAskToolSupport(ep: EndpointConfig): boolean {
  return ep.loopback && ep.profile === "ollama";
}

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
    return "unknown";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export interface BrainToolDetectorDeps {
  env: Record<string, string | undefined>;
  onSupported: () => void;
  fetchFn?: FetchFn;
  now?: () => number;
  retryMs?: number;
  log?: (line: string) => void;
}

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
    if ((env["LLM_PROVIDER"] ?? "mock") === "mock") return;
    if (toolsOverride(env) !== undefined) return;
    const target = roleTarget("brain", env);
    const ep = target.endpoint;
    if (target.configError !== undefined || !ep || target.tools || !canAskToolSupport(ep)) return;
    const model = target.ref.model;
    if (detectedToolSupport(ep, model) !== undefined) return;
    const now = (this.deps.now ?? Date.now)();
    const key = `${ep.baseUrl}\u0000${model}`;
    if (this.lastAsked?.key === key && now - this.lastAsked.at < (this.deps.retryMs ?? 15_000)) return;
    this.lastAsked = { key, at: now };
    this.running = askToolSupport(ep, model, this.deps.fetchFn, this.stopCtrl.signal)
      .then((answer) => {
        if (answer !== "unknown") this.learned(ep, model, answer);
      })
      .finally(() => {
        this.running = undefined;
        this.kick();
      });
  }

  async supportOf(env: Record<string, string | undefined>): Promise<ToolSupport> {
    const { tools, endpoint: ep, ref, configError } = roleTarget("brain", env);
    if (tools) return "yes";
    if (configError !== undefined || !ep || !canAskToolSupport(ep) || toolsOverride(env) !== undefined) return "no";
    if (detectedToolSupport(ep, ref.model) !== undefined) return "no";
    const { fetchFn = (u, i) => fetch(u, i) } = this.deps;
    let answered = false;
    const noting: FetchFn = async (url, init) => {
      const res = await fetchFn(url, init);
      if (!res.ok) {
        answered = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        return res;
      }
      const body = await readCapped(res, MAX_REPLY_BYTES);
      answered = true;
      return new Response(body ?? "", { status: res.status });
    };
    const answer = await askToolSupport(ep, ref.model, noting, this.stopCtrl.signal);
    if (answer === "unknown") return answered ? "no" : "unknown";
    this.learned(ep, ref.model, answer);
    return answer;
  }

  private learned(ep: EndpointConfig, model: string, answer: "yes" | "no"): void {
    if (this.stopCtrl.signal.aborted || detectedToolSupport(ep, model) !== undefined) return;
    setDetectedToolSupport(ep, model, answer === "yes");
    (this.deps.log ?? console.log)(
      `[models] ${ep.name} says ${model} ${answer === "yes" ? "can call tools: tools on" : "cannot call tools: tools stay off"}`,
    );
    const brain = roleTarget("brain", this.deps.env);
    if (answer === "yes" && brain.endpoint?.baseUrl === ep.baseUrl && brain.ref.model === model) this.rebuild();
  }

  private rebuild(): void {
    this.rebuildOwed = true;
    try {
      this.deps.onSupported();
      this.rebuildOwed = false;
    } catch (err) {
      console.error("[models] rebuild after tool detection failed:", err instanceof Error ? err.message : "non-Error thrown");
    }
  }

  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  stop(): void {
    this.stopCtrl.abort();
  }
}
