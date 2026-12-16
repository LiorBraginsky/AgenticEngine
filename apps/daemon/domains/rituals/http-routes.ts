/**
 * Rituals HTTP surface (spec rituals-and-commitments §6). GET and POST only.
 *
 * Gates, in order (CLAUDE.md: every endpoint checks the token and the Origin allowlist):
 *   1. Host header is the loopback address and bound port (DNS-rebinding guard).
 *   2. An Origin, when present, is on the overlay allowlist.
 *   3. Bearer per-install token on every route (commitments are private user content).
 * Bodies are at most 16 KB and parsed with zod.
 */
import { z } from "zod";
import { isOriginAllowed } from "../../src/origin.js";
import type { TokenStore } from "../memory/token-store.js";
import { LIMITS, RUN_ACTIVE_MS, type Commitment, type Ritual, type RitualRun, type RitualStore } from "./store.js";
import { parseDue } from "./tools.js";

const MAX_BODY_BYTES = 16 * 1024;
const CLOSED_WINDOW_MS = 24 * 60 * 60_000;

export interface RitualsHttpDeps {
  store: RitualStore;
  tokenStore: TokenStore;
  /** A prep job may have been queued or unblocked. */
  onChange?: () => void;
  now?: () => number;
}

export function isRitualsPath(pathname: string): boolean {
  return pathname === "/rituals" || pathname.startsWith("/rituals/") || pathname.startsWith("/commitments/");
}

function corsHeaders(origin: string | null): Record<string, string> {
  return isOriginAllowed(origin) ? { "access-control-allow-origin": origin as string, vary: "Origin" } : {};
}

async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const tooLarge = { ok: false as const, res: Response.json({ error: "too_large" }, { status: 413 }) };
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return tooLarge;
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return tooLarge;
      }
      chunks.push(value);
    }
  }
  if (total === 0) return { ok: true, body: {} };
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, res: Response.json({ error: "bad_json" }, { status: 400 }) };
  }
}

const RitualBody = z.object({
  name: z.string().max(LIMITS.nameMax).optional(),
  purpose: z.string().max(LIMITS.purposeMax).optional(),
  times: z.array(z.string().max(5)).max(LIMITS.timesPerRitual).optional(),
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  enabled: z.boolean().optional(),
});
const StartBody = z.object({ threadId: z.string().min(8).max(64) });
const CommitmentBody = z.object({
  status: z.enum(["open", "done", "dropped"]).optional(),
  seen: z.literal(true).optional(),
  due: z.string().max(40).nullable().optional(),
});

/** The overlay's view: one GET has everything the "Rituals & commitments" view shows. */
export interface RitualsView {
  rituals: Ritual[];
  /** Runs the user can still start (due, not older than a day), newest first. */
  due: Array<RitualRun & { ritualName: string }>;
  /** Open commitments plus those closed in the last 24 h, with their drafts. */
  commitments: Commitment[];
  /** Run in progress (started ≤ 30 min ago), if any. */
  active: (RitualRun & { ritualName: string }) | null;
}

export function ritualsView(store: RitualStore, now: number): RitualsView {
  const rituals = store.listRituals();
  const nameOf = (id: string): string => rituals.find((r) => r.id === id)?.name ?? "";
  const due = store
    .listRuns(["due"], 20)
    .filter((r) => now - r.scheduledFor <= CLOSED_WINDOW_MS && nameOf(r.ritualId) !== "")
    .map((r) => ({ ...r, ritualName: nameOf(r.ritualId) }));
  const started = store.listRuns(["started"], 1)[0];
  const active =
    started && started.startedAt !== null && now - started.startedAt <= RUN_ACTIVE_MS
      ? { ...started, ritualName: nameOf(started.ritualId) }
      : null;
  return { rituals, due, commitments: store.listCommitments(now - CLOSED_WINDOW_MS), active };
}

export async function handleRitualsHttp(req: Request, port: number, deps: RitualsHttpDeps): Promise<Response> {
  const host = req.headers.get("host") ?? "";
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return new Response("forbidden host", { status: 403 });
  const origin = req.headers.get("origin");
  if (origin !== null && !isOriginAllowed(origin)) return new Response("Forbidden origin", { status: 403 });
  const cors = corsHeaders(origin);
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "600" },
    });
  }
  const res = await route(req, deps);
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

const notFound = (): Response => Response.json({ error: "not_found" }, { status: 404 });
const bad = (error: string): Response => Response.json({ error }, { status: 400 });

async function route(req: Request, deps: RitualsHttpDeps): Promise<Response> {
  if (!deps.tokenStore.verify(req.headers.get("authorization"))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const now = (deps.now ?? Date.now)();
  const { store } = deps;
  const parts = new URL(req.url).pathname.split("/").filter((p) => p !== "");
  if (req.method === "GET") {
    return parts.length === 1 && parts[0] === "rituals" ? Response.json(ritualsView(store, now)) : notFound();
  }
  if (req.method !== "POST") return Response.json({ error: "method_not_allowed" }, { status: 405 });
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const body = read.body;
  const [a, b, c, d] = parts;

  if (a === "rituals" && b === undefined) {
    const p = RitualBody.safeParse(body);
    if (!p.success || p.data.name === undefined || p.data.times === undefined) return bad("bad_body");
    const r = store.createRitual({ ...p.data, name: p.data.name, times: p.data.times }, now);
    return r.ok ? Response.json({ ok: true, ritual: r.value }) : bad(r.error);
  }
  if (a === "rituals" && b === "runs" && c !== undefined && (d === "start" || d === "skip")) {
    if (d === "skip") {
      const run = store.getRun(c);
      if (!run) return notFound();
      if (run.status !== "due" && run.status !== "missed") return Response.json({ error: "not_skippable" }, { status: 409 });
      store.setRunStatus(c, "skipped");
      return Response.json({ ok: true });
    }
    const p = StartBody.safeParse(body);
    if (!p.success) return bad("thread_id_required");
    const run = store.startRun(c, p.data.threadId, now);
    if (!run) return store.getRun(c) ? Response.json({ error: "not_startable" }, { status: 409 }) : notFound();
    const ritual = store.getRitual(run.ritualId);
    if (!ritual) return notFound();
    return Response.json({ ok: true, ritual: { id: ritual.id, name: ritual.name }, opening: `▶ ${ritual.name}` });
  }
  if (a === "rituals" && b !== undefined && c === "delete" && d === undefined) {
    return store.deleteRitual(b) ? Response.json({ ok: true }) : notFound();
  }
  if (a === "rituals" && b !== undefined && c === undefined) {
    const p = RitualBody.safeParse(body);
    if (!p.success) return bad("bad_body");
    const patch = Object.fromEntries(Object.entries(p.data).filter(([, v]) => v !== undefined));
    const r = store.updateRitual(b, patch, now);
    if (!r.ok) return r.error === "not_found" ? notFound() : bad(r.error);
    return Response.json({ ok: true, ritual: r.value });
  }
  if (a === "commitments" && b !== undefined && c === "delete" && d === undefined) {
    return store.deleteCommitment(b) ? Response.json({ ok: true }) : notFound();
  }
  if (a === "commitments" && b !== undefined && c === undefined) {
    const p = CommitmentBody.safeParse(body);
    if (!p.success) return bad("bad_body");
    let dueAt: number | null | undefined;
    if (p.data.due === null) dueAt = null;
    else if (p.data.due !== undefined) {
      dueAt = parseDue(p.data.due);
      if (dueAt === undefined) return bad("bad_due");
    }
    const next = store.updateCommitment(
      b,
      { ...(p.data.status ? { status: p.data.status } : {}), ...(p.data.seen ? { prepSeen: true } : {}), ...(dueAt !== undefined ? { dueAt } : {}) },
      now,
    );
    if (!next) return notFound();
    deps.onChange?.();
    return Response.json({ ok: true, commitment: next });
  }
  return notFound();
}
