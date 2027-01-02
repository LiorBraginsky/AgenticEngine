import type { ModelActivity, UsageDaysReply, UsageReply, UsageRow } from "@agentic/contracts";
import type { Database } from "@agentic/kernel";
import { billingOf, estimateUsd } from "./cost.js";
import { UNKNOWN_USAGE, type ModelClient, type ModelRef, type ModelUsage } from "./types.js";

export type { ModelActivity } from "@agentic/contracts";

export interface ModelCaller {
  activity: ModelActivity;
  taskId?: string;
}

const KNOWN_FORMAT = 1;
const LOCK_WAIT_MS = 2000;

const LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS model_calls (
  id                 INTEGER PRIMARY KEY,
  started_at         INTEGER NOT NULL,
  ended_at           INTEGER,
  state              TEXT NOT NULL CHECK (state IN ('open','done','broken')),
  activity           TEXT NOT NULL CHECK (activity IN ('conversation','task','memory','ritual')),
  task_id            TEXT,
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  endpoint           TEXT,
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  cache_read_tokens  INTEGER,
  cache_write_tokens INTEGER,
  searches           INTEGER,
  est_usd            REAL,
  billing            TEXT NOT NULL CHECK (billing IN ('metered','plan','local'))
);
CREATE INDEX IF NOT EXISTS idx_model_calls_time ON model_calls(started_at);
CREATE INDEX IF NOT EXISTS idx_model_calls_task ON model_calls(task_id) WHERE task_id IS NOT NULL;
`;

const LOCAL_DAY = "date(started_at / 1000, 'unixepoch', 'localtime')";
const USAGE_KEYS = "provider, model, endpoint, activity, billing";

const usageSql = (keys: string, columns = keys): string => `
SELECT ${columns},
  count(*) AS calls,
  sum(input_tokens) AS input,
  sum(output_tokens) AS output,
  sum(cache_read_tokens) AS cacheRead,
  sum(cache_write_tokens) AS cacheWrite,
  sum(input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL) AS unknownTokens,
  sum(est_usd) AS usd,
  sum(est_usd IS NULL AND billing = 'metered') AS unknownCost
FROM model_calls
WHERE started_at >= ?
GROUP BY ${keys}
ORDER BY ${keys}
`;
const USAGE_SQL = usageSql(USAGE_KEYS);
const USAGE_BY_DAY_SQL = usageSql(`day, ${USAGE_KEYS}`, `${LOCAL_DAY} AS day, ${USAGE_KEYS}`);

type UsageSums = Pick<UsageRow, "provider" | "model" | "endpoint" | "activity" | "billing" | "calls"> & {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  unknownTokens: number;
  usd: number | null;
  unknownCost: number;
};

const usageRow = <T extends UsageSums>({ input, output, cacheRead, cacheWrite, unknownTokens, usd, unknownCost, ...of }: T) => ({
  ...of,
  tokens: { input, output, cacheRead, cacheWrite, unknownCalls: unknownTokens },
  cost: { usd, unknownCalls: unknownCost },
});

function prepare(db: Database): boolean {
  return db
    .transaction(() => {
      const { user_version: format } = db.query("PRAGMA user_version").get() as { user_version: number };
      if (format > KNOWN_FORMAT) return false;
      db.exec(LEDGER_DDL);
      return true;
    })
    .immediate();
}

function start(db: Database): boolean {
  try {
    db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS}`);
    if (prepare(db)) return true;
    console.error("[model-ledger] off: a newer version of Engine wrote this database");
  } catch (err) {
    console.error("[model-ledger] off:", err instanceof Error ? err.message : "non-Error thrown");
  }
  return false;
}

function refusing(client: ModelClient, detail: string): ModelClient {
  return {
    ref: client.ref,
    capabilities: client.capabilities,
    taskRefusal: detail,
    async *stream() {
      yield { type: "error", kind: "bad_request", detail };
    },
  };
}

export class ModelLedger {
  private readonly on: boolean;
  private counted: (() => void) | undefined;

  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {
    this.on = start(db);
  }

  onCounted(listener: () => void): void {
    this.counted = listener;
  }

  spentOnTask(taskId: string): { usd: number | null; unknown: number } {
    if (!this.on) return { usd: null, unknown: 0 };
    return this.db
      .query(
        "SELECT sum(est_usd) AS usd, coalesce(sum(est_usd IS NULL AND billing = 'metered'), 0) AS unknown FROM model_calls WHERE task_id = ?",
      )
      .get(taskId) as { usd: number | null; unknown: number };
  }

  usage(from: number): UsageReply | undefined {
    if (!this.on) return undefined;
    return { since: this.since(), rows: (this.db.query(USAGE_SQL).all(from) as UsageSums[]).map(usageRow) };
  }

  usageByDay(from: number): UsageDaysReply | undefined {
    if (!this.on) return undefined;
    return { since: this.since(), rows: (this.db.query(USAGE_BY_DAY_SQL).all(from) as (UsageSums & { day: string })[]).map(usageRow) };
  }

  private since(): number | null {
    return (this.db.query("SELECT min(started_at) AS since FROM model_calls").get() as { since: number | null }).since;
  }

  record(client: ModelClient, caller: ModelCaller): ModelClient {
    if (caller.activity === "task" && client.taskRefusal) return refusing(client, client.taskRefusal);
    if (!this.on) return client;
    const now = this.now;
    const open = (startedAt: number): number | undefined => this.open(client.ref, caller, startedAt);
    const close = (id: number, startedAt: number, usage: ModelUsage | undefined): void => this.close(id, client.ref, startedAt, usage);
    return {
      ref: client.ref,
      capabilities: client.capabilities,
      ...(client.webSearch ? { webSearch: true } : {}),
      ...(client.taskRefusal ? { taskRefusal: client.taskRefusal } : {}),
      ...(client.taskPlan ? { taskPlan: client.taskPlan } : {}),
      ...(client.thinkingChoice ? { thinkingChoice: client.thinkingChoice } : {}),
      async *stream(req, signal) {
        const startedAt = now();
        const id = open(startedAt);
        let usage: ModelUsage | undefined;
        try {
          for await (const ev of client.stream(req, signal)) {
            if (ev.type === "done") usage = ev.usage;
            yield ev;
          }
        } finally {
          if (id !== undefined) close(id, startedAt, usage);
        }
      },
    };
  }

  async recordSpeech<T>(ref: ModelRef, run: () => Promise<T>): Promise<T> {
    if (!this.on) return run();
    const startedAt = this.now();
    const id = this.open(ref, { activity: "conversation" }, startedAt);
    let usage: ModelUsage | undefined;
    try {
      const result = await run();
      usage = UNKNOWN_USAGE;
      return result;
    } finally {
      if (id !== undefined) this.close(id, ref, startedAt, usage);
    }
  }

  private open(ref: ModelRef, caller: ModelCaller, startedAt: number): number | undefined {
    try {
      const row = this.db
        .query(
          "INSERT INTO model_calls (started_at, state, activity, task_id, provider, model, endpoint, est_usd, billing) VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        )
        .get(startedAt, caller.activity, caller.taskId ?? null, ref.provider, ref.model, ref.endpoint ?? null, ref.local ? 0 : null, billingOf(ref)) as { id: number };
      return row.id;
    } catch (err) {
      console.error("[model-ledger] a call was not saved:", err instanceof Error ? err.message : "non-Error thrown");
      return undefined;
    }
  }

  private close(id: number, ref: ModelRef, startedAt: number, usage: ModelUsage | undefined): void {
    try {
      if (!usage) {
        this.db.query("UPDATE model_calls SET state = 'broken', ended_at = ? WHERE id = ?").run(this.now(), id);
        return;
      }
      this.db
        .query(
          "UPDATE model_calls SET state = 'done', ended_at = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, searches = ?, est_usd = ? WHERE id = ?",
        )
        .run(this.now(), usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens, usage.searches === undefined ? 0 : usage.searches, estimateUsd(ref, usage, startedAt), id);
      this.counted?.();
    } catch (err) {
      console.error("[model-ledger] the end of a call was not saved:", err instanceof Error ? err.message : "non-Error thrown");
    }
  }
}
