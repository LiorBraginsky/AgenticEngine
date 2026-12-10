/**
 * Background prep (spec rituals-and-commitments §5).
 *
 * One job at a time. The brain model gets the commitment text (and the ritual's purpose) only:
 * no tools, so nothing can leave the device or act, and no memory facts, so forgetting a memory
 * never leaves a copy here. The result is a draft the user copies. Never retried in a loop.
 */
import type { ModelClient } from "../models/types.js";
import { complete } from "../models/complete.js";
import type { ProactivityPort } from "../proactivity/types.js";
import type { Commitment, RitualStore } from "./store.js";

export const PREP_SYSTEM_PROMPT =
  "You prepare work for the user ahead of time. You get one thing the user promised to do. " +
  "Write the most useful ready-to-use draft for it (a message, an email, a short plan or a checklist), " +
  "in the same language as the promise. You cannot send, post, book or do anything: only write the draft. " +
  "Never claim that something was done. Use placeholders like [date] for facts you do not have. " +
  "Reply with the draft only, no preface.";

export type PrepPermission = "never" | "once" | "armed";

export interface PrepWorkerOptions {
  store: RitualStore;
  /** The brain model for one prep (built per job, so a Settings change applies). */
  model: () => ModelClient | undefined;
  /** settings proactivity.prepare */
  permission: () => PrepPermission;
  proactivity: () => ProactivityPort;
  now?: () => number;
  maxTokens?: number;
}

export class PrepWorker {
  private running: Promise<void> | undefined;
  private stopped = false;
  private readonly now: () => number;

  constructor(private readonly opts: PrepWorkerOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Start draining the queue if not already; resolves when the queue is empty (tests await it). */
  kick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.running ??= this.drain().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** No new job starts; resolves when the one in flight (if any) has written its end state. */
  stop(): Promise<void> {
    this.stopped = true;
    return this.running ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    const { store } = this.opts;
    for (;;) {
      if (this.stopped || this.opts.permission() === "never") return;
      const job = store.nextQueuedPrep();
      if (!job) return;
      store.setPrep(job.id, "running", null, this.now());
      const result = await this.runOne(job);
      // Always an end state. Closed meanwhile: the draft is dropped (a reopen shows no stale "preparing").
      const cur = store.getCommitment(job.id);
      if (cur) {
        if (cur.status !== "open") store.setPrep(job.id, "none", null, this.now());
        else store.setPrep(job.id, result.ok ? "ready" : "failed", result.ok ? result.text : null, this.now());
      }
      if (job.runId) await this.maybeHandoff(job.runId);
    }
  }

  private async runOne(job: Commitment): Promise<{ ok: true; text: string } | { ok: false }> {
    const model = this.opts.model();
    if (!model) return { ok: false };
    const run = job.runId ? this.opts.store.getRun(job.runId) : undefined;
    const ritual = run ? this.opts.store.getRitual(run.ritualId) : undefined;
    const context = ritual?.purpose ? `\nContext (the user's ritual "${ritual.name}"): ${ritual.purpose}` : "";
    try {
      const r = await complete(model, {
        system: PREP_SYSTEM_PROMPT,
        messages: [{ role: "user", content: `The promise:\n"""\n${job.text}\n"""${context}` }],
        maxTokens: this.opts.maxTokens ?? 1200,
      });
      if (!r.ok || r.text.trim() === "") {
        if (!r.ok) console.error(`[rituals] prep failed: ${r.kind}`);
        return { ok: false };
      }
      return { ok: true, text: r.text.trim() };
    } catch (err) {
      console.error("[rituals] prep threw:", err instanceof Error ? err.name : "non-Error thrown");
      return { ok: false };
    }
  }

  private async maybeHandoff(runId: string): Promise<void> {
    const { store } = this.opts;
    const run = store.getRun(runId);
    if (!run || run.handoffSent || store.pendingPrepCount(runId) > 0) return;
    const ready = store.listCommitments(0).filter((c) => c.runId === runId && c.prepStatus === "ready").length;
    if (ready === 0) return;
    store.markHandoffSent(runId);
    const ritual = store.getRitual(run.ritualId);
    try {
      await this.opts.proactivity().offer({
        trigger: { kind: "handoff", id: run.id, label: ritual?.name ?? "Ritual", muteKey: run.ritualId },
        text: ready === 1 ? "1 draft is ready." : `${ready} drafts are ready.`,
        action: { kind: "open_commitments" },
      });
    } catch (err) {
      console.error("[rituals] handoff offer failed (non-fatal):", err instanceof Error ? err.message : "non-Error thrown");
    }
  }
}
