/**
 * Overlay client for the daemon's rituals surface (spec rituals-and-commitments §6).
 * Every reply is parsed with zod (CLAUDE.md: what crosses a trust boundary is schema-parsed).
 * The token rides the Authorization header only, never a URL, never a log.
 */
import { z } from "zod";

const Ritual = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  times: z.array(z.string()),
  days: z.array(z.number()),
  enabled: z.boolean(),
});
const Run = z.object({ id: z.string(), ritualId: z.string(), scheduledFor: z.number(), ritualName: z.string() });
const Commitment = z.object({
  id: z.string(),
  text: z.string(),
  dueAt: z.number().nullable(),
  status: z.enum(["open", "done", "dropped"]),
  prepStatus: z.enum(["none", "queued", "running", "ready", "failed"]),
  prepResult: z.string().nullable(),
  prepSeen: z.boolean(),
});
export const RitualsViewSchema = z.object({
  rituals: z.array(Ritual),
  due: z.array(Run),
  commitments: z.array(Commitment),
  active: Run.nullable(),
});
export type RitualsView = z.infer<typeof RitualsViewSchema>;
export type RitualView = z.infer<typeof Ritual>;
export type CommitmentView = z.infer<typeof Commitment>;

const StartReply = z.object({ ok: z.literal(true), opening: z.string().min(1).max(200) });

export interface RitualsApiDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  token: () => string;
}

export interface RitualsApi {
  view(): Promise<RitualsView>;
  /** Start a due run on a fresh thread; resolves to the opening to submit, or undefined. */
  start(runId: string, threadId: string): Promise<string | undefined>;
  skip(runId: string): Promise<boolean>;
  setRitualEnabled(id: string, enabled: boolean): Promise<boolean>;
  deleteRitual(id: string): Promise<boolean>;
  setCommitment(id: string, patch: { status?: "open" | "done" | "dropped"; seen?: true }): Promise<boolean>;
  deleteCommitment(id: string): Promise<boolean>;
}

export function createRitualsApi(deps: RitualsApiDeps): RitualsApi {
  const headers = (): Record<string, string> => ({ authorization: `Bearer ${deps.token()}`, "content-type": "application/json" });
  const post = async (path: string, body: unknown): Promise<Response> =>
    deps.fetchFn(`${deps.baseUrl}${path}`, { method: "POST", headers: headers(), body: JSON.stringify(body) });
  const ok = async (p: Promise<Response>): Promise<boolean> => {
    try {
      return (await p).ok;
    } catch {
      return false;
    }
  };
  const seg = encodeURIComponent;
  return {
    async view() {
      const res = await deps.fetchFn(`${deps.baseUrl}/rituals`, { headers: headers() });
      if (!res.ok) throw new Error(`rituals: HTTP ${res.status}`);
      return RitualsViewSchema.parse(await res.json());
    },
    async start(runId, threadId) {
      try {
        const res = await post(`/rituals/runs/${seg(runId)}/start`, { threadId });
        if (!res.ok) return undefined;
        const p = StartReply.safeParse(await res.json());
        return p.success ? p.data.opening : undefined;
      } catch {
        return undefined;
      }
    },
    skip: (runId) => ok(post(`/rituals/runs/${seg(runId)}/skip`, {})),
    setRitualEnabled: (id, enabled) => ok(post(`/rituals/${seg(id)}`, { enabled })),
    deleteRitual: (id) => ok(post(`/rituals/${seg(id)}/delete`, {})),
    setCommitment: (id, patch) => ok(post(`/commitments/${seg(id)}`, patch)),
    deleteCommitment: (id) => ok(post(`/commitments/${seg(id)}/delete`, {})),
  };
}

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Every day · 21:30" / "Mon, Tue · 08:00, 21:30". */
export function describeSchedule(r: Pick<RitualView, "times" | "days">): string {
  const days = r.days.length === 0 || r.days.length === 7 ? "Every day" : r.days.map((d) => DAY[d] ?? "?").join(", ");
  return `${days} · ${r.times.join(", ")}`;
}

/** Local "Thu 18:00" for a due time; "today 18:00" / "tomorrow 09:00" when close. */
export function describeDue(ms: number, now: number): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const startOf = (t: number): number => new Date(new Date(t).toDateString()).getTime();
  const days = Math.round((startOf(ms) - startOf(now)) / 86_400_000);
  if (days === 0) return `today ${hm}`;
  if (days === 1) return `tomorrow ${hm}`;
  if (days === -1) return `yesterday ${hm}`;
  return `${DAY[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1} ${hm}`;
}
