import type { Database } from "@agentic/kernel";

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 60_000;
export const FORMAT = 1;
const BUSY_WAIT_MS = 1_000;

export class ErasedText {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryMs = FIRST_RETRY_MS;

  constructor(private readonly db: Database) {
    db.exec(`PRAGMA busy_timeout = ${BUSY_WAIT_MS};`);
    db.exec("PRAGMA secure_delete = ON;");
  }

  cleanOldFile(): void {
    const { user_version: format } = this.db.query("PRAGMA user_version").get() as { user_version: number };
    if (format < FORMAT) {
      try {
        this.db.exec("INSERT INTO message_fts(message_fts) VALUES ('optimize');");
        this.db.exec("VACUUM;");
        this.db.exec(`PRAGMA user_version = ${FORMAT};`);
      } catch (err) {
        report("the one-time cleaning failed", err);
      }
    }
    this.purge();
  }

  purgeSoon(): void {
    if (this.db.inTransaction) this.schedule(0);
    else this.purge();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private purge(): void {
    this.stop();
    this.db.exec("PRAGMA busy_timeout = 0;");
    try {
      this.db.exec("INSERT INTO fact_fts(fact_fts) VALUES ('optimize');");
      const { busy } = this.db.query("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
      if (busy === 0) {
        this.retryMs = FIRST_RETRY_MS;
        return;
      }
    } catch (err) {
      report("will try again", err);
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_WAIT_MS};`);
    }
    this.schedule(this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS);
  }

  private schedule(ms: number): void {
    this.stop();
    this.timer = setTimeout(() => this.purge(), ms);
    this.timer.unref();
  }
}

function report(what: string, err: unknown): void {
  console.error(`[memory] deleted text is not off the disk yet, ${what}: ${(err as { code?: unknown }).code ?? "unknown error"}`);
}
