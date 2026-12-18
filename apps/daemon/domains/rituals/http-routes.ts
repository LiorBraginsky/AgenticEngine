/**
 * Rituals HTTP surface (spec rituals-and-commitments §6). GET and POST only.
 *
 * The kernel router checks access before any handler here runs (route table in
 * @agentic/contracts): Host is the loopback address and bound port, an Origin, when present, is
 * on the overlay allowlist, and the bearer per-install token is required on every route
 * (commitments are private user content). Bodies are at most 16 KB and parsed with zod; every
 * POST reads its body before anything else.
 */
import { z } from "zod";
import type { StartedRunView } from "@agentic/contracts";
import type { Handler, HttpSurfaceBinding } from "@agentic/kernel";
import { LIMITS, RUN_ACTIVE_MS, type Commitment, type Ritual, type RitualRun, type RitualStore } from "./store.js";
import { parseDue } from "./tools.js";

const MAX_BODY_BYTES = 16 * 1024;
const CLOSED_WINDOW_MS = 24 * 60 * 60_000;

export interface RitualsHttpDeps {
  store: RitualStore;
  /** A prep job may have been queued or unblocked. */
  onChange?: () => void;
  now?: () => number;
  /** The one conversation's thread id, made when there is none yet: a started run is bound to it. */
  conversation: () => string;
  /** The one conversation's thread id, or null when there is none; makes nothing. */
  currentConversation: () => string | null;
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
// An older overlay still sends a thread id: accepted and ignored (the daemon owns the conversation).
const StartBody = z.object({ threadId: z.string().max(64).optional() });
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
  /** When runs were started, newest first (labels in the conversation); no thread ids. */
  started: StartedRunView[];
}

/** How many past starts the view carries. */
export const STARTED_RUNS_MAX = 200;

export function ritualsView(store: RitualStore, now: number): RitualsView {
  const rituals = store.listRituals();
  const nameOf = (id: string): string => rituals.find((r) => r.id === id)?.name ?? "";
  const due = store
    .listRuns(["due"], 20)
    .filter((r) => now - r.scheduledFor <= CLOSED_WINDOW_MS && nameOf(r.ritualId) !== "")
    .map((r) => ({ ...r, ritualName: nameOf(r.ritualId) }));
  const current = store.listRuns(["started"], 1)[0];
  const active =
    current && current.startedAt !== null && now - current.startedAt <= RUN_ACTIVE_MS
      ? { ...current, ritualName: nameOf(current.ritualId) }
      : null;
  const started = store
    .listRuns(["started", "done"], STARTED_RUNS_MAX)
    .flatMap((r) => (r.startedAt !== null && nameOf(r.ritualId) !== "" ? [{ id: r.id, ritualName: nameOf(r.ritualId), startedAt: r.startedAt }] : []))
    .sort((a, b) => b.startedAt - a.startedAt);
  return { rituals, due, commitments: store.listCommitments(now - CLOSED_WINDOW_MS), active, started };
}

const notFound = (): Response => Response.json({ error: "not_found" }, { status: 404 });
const bad = (error: string): Response => Response.json({ error }, { status: 400 });

/** A POST route: the clock is read first, then the body (at most 16 KB), then `fn` answers. */
function post(deps: RitualsHttpDeps, fn: (body: unknown, id: string, now: number) => Response): Handler {
  return async (req, { params }) => {
    const now = (deps.now ?? Date.now)();
    const read = await readJson(req);
    if (!read.ok) return read.res;
    return fn(read.body, params.id ?? "", now);
  };
}

/** The rituals and commitments routes, bound to the route table's ids. */
export function ritualsRoutes(deps: RitualsHttpDeps): HttpSurfaceBinding<"rituals"> {
  const { store } = deps;
  return {
    routes: {
      "rituals.view": () => Response.json(ritualsView(store, (deps.now ?? Date.now)())),
      "rituals.create": post(deps, (body, _id, now) => {
        const p = RitualBody.safeParse(body);
        if (!p.success || p.data.name === undefined || p.data.times === undefined) return bad("bad_body");
        const r = store.createRitual({ ...p.data, name: p.data.name, times: p.data.times }, now);
        return r.ok ? Response.json({ ok: true, ritual: r.value }) : bad(r.error);
      }),
      "rituals.run-start": post(deps, (body, id, now) => {
        if (!StartBody.safeParse(body).success) return bad("bad_body");
        const known = store.getRun(id);
        if (!known) return notFound();
        // Bound to the one conversation. A Start on a started run is a retry (lost reply) only while
        // the run is in progress on the current conversation. A run that cannot start makes no thread.
        const startable = known.status === "due" || known.status === "missed" || known.status === "skipped";
        const retry =
          known.status === "started" &&
          known.startedAt !== null &&
          now - known.startedAt <= RUN_ACTIVE_MS &&
          known.threadId !== null &&
          known.threadId === deps.currentConversation();
        const threadId = retry ? known.threadId : startable ? deps.conversation() : null;
        const run = threadId === null ? undefined : store.startRun(id, threadId, now);
        if (!run) return store.getRun(id) ? Response.json({ error: "not_startable" }, { status: 409 }) : notFound();
        const ritual = store.getRitual(run.ritualId);
        if (!ritual) return notFound();
        return Response.json({ ok: true, ritual: { id: ritual.id, name: ritual.name }, opening: `▶ ${ritual.name}` });
      }),
      "rituals.run-skip": post(deps, (_body, id) => {
        const run = store.getRun(id);
        if (!run) return notFound();
        if (run.status !== "due" && run.status !== "missed") return Response.json({ error: "not_skippable" }, { status: 409 });
        store.setRunStatus(id, "skipped");
        return Response.json({ ok: true });
      }),
      "rituals.delete": post(deps, (_body, id) => (store.deleteRitual(id) ? Response.json({ ok: true }) : notFound())),
      "rituals.update": post(deps, (body, id, now) => {
        const p = RitualBody.safeParse(body);
        if (!p.success) return bad("bad_body");
        const patch = Object.fromEntries(Object.entries(p.data).filter(([, v]) => v !== undefined));
        const r = store.updateRitual(id, patch, now);
        if (!r.ok) return r.error === "not_found" ? notFound() : bad(r.error);
        return Response.json({ ok: true, ritual: r.value });
      }),
      "commitments.delete": post(deps, (_body, id) => (store.deleteCommitment(id) ? Response.json({ ok: true }) : notFound())),
      "commitments.update": post(deps, (body, id, now) => {
        const p = CommitmentBody.safeParse(body);
        if (!p.success) return bad("bad_body");
        let dueAt: number | null | undefined;
        if (p.data.due === null) dueAt = null;
        else if (p.data.due !== undefined) {
          dueAt = parseDue(p.data.due);
          if (dueAt === undefined) return bad("bad_due");
        }
        const next = store.updateCommitment(
          id,
          { ...(p.data.status ? { status: p.data.status } : {}), ...(p.data.seen ? { prepSeen: true } : {}), ...(dueAt !== undefined ? { dueAt } : {}) },
          now,
        );
        if (!next) return notFound();
        deps.onChange?.();
        return Response.json({ ok: true, commitment: next });
      }),
    },
    // No route for the path and method. Quirk: a GET is 404, any other method but POST 405, and a
    // POST reads its body (limit and JSON) before its 404.
    fallback: async (req) => {
      if (req.method === "GET") return notFound();
      if (req.method !== "POST") return Response.json({ error: "method_not_allowed" }, { status: 405 });
      const read = await readJson(req);
      return read.ok ? notFound() : read.res;
    },
  };
}
