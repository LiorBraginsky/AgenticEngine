import { createDaemonClient, type Sent } from "@agentic/daemon-client";
import { RitualStartReply as StartReply, RitualsViewSchema, type RitualsView, type RitualView } from "@agentic/contracts";

export { RitualsViewSchema } from "@agentic/contracts";
export type { CommitmentView, RitualsView, RitualView } from "@agentic/contracts";

export interface RitualsApiDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  token: () => string;
}

export interface RitualsApi {
  view(): Promise<RitualsView>;
  start(runId: string): Promise<string | undefined>;
  skip(runId: string): Promise<boolean>;
  setRitualEnabled(id: string, enabled: boolean): Promise<boolean>;
  deleteRitual(id: string): Promise<boolean>;
  setCommitment(id: string, patch: { status?: "open" | "done" | "dropped"; seen?: true }): Promise<boolean>;
  deleteCommitment(id: string): Promise<boolean>;
}

export function createRitualsApi(deps: RitualsApiDeps): RitualsApi {
  const client = createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token, authHeader: "authorization" });
  const ok = async (p: () => Promise<Sent>): Promise<boolean> => {
    try {
      const sent = await p();
      return sent.kind === "response" && sent.ok;
    } catch {
      return false;
    }
  };
  return {
    async view() {
      const sent = await client.send("rituals.view", undefined, { headers: { "content-type": "application/json" } });
      if (sent.kind !== "response") throw new Error("rituals: unreachable");
      if (!sent.ok) throw new Error(`rituals: HTTP ${sent.status}`);
      return RitualsViewSchema.parse(await sent.response.json());
    },
    async start(runId) {
      try {
        const sent = await client.send("rituals.run-start", { params: { id: runId }, body: {} });
        if (sent.kind !== "response" || !sent.ok) return undefined;
        const p = StartReply.safeParse(await sent.response.json());
        return p.success ? p.data.opening : undefined;
      } catch {
        return undefined;
      }
    },
    skip: (runId) => ok(() => client.send("rituals.run-skip", { params: { id: runId }, body: {} })),
    setRitualEnabled: (id, enabled) => ok(() => client.send("rituals.update", { params: { id }, body: { enabled } })),
    deleteRitual: (id) => ok(() => client.send("rituals.delete", { params: { id }, body: {} })),
    setCommitment: (id, patch) => ok(() => client.send("commitments.update", { params: { id }, body: patch })),
    deleteCommitment: (id) => ok(() => client.send("commitments.delete", { params: { id }, body: {} })),
  };
}

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function describeSchedule(r: Pick<RitualView, "times" | "days">): string {
  const days = r.days.length === 0 || r.days.length === 7 ? "Every day" : r.days.map((d) => DAY[d] ?? "?").join(", ");
  return `${days} · ${r.times.join(", ")}`;
}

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
