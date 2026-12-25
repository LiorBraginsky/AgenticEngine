import { createHash } from "node:crypto";
import type { Database } from "@agentic/kernel";
import { dedupConnectorKey, normalizeFactText } from "./normalize-fact-text.js";
import { REDACTION_MARKER } from "./schema.js";

interface OldRow {
  normalized_text: string;
  canonical?: string | null;
  created_at: number;
}

interface Fingerprint {
  text: string;
  canonical: string | null;
}

export class ForgottenFacts {
  constructor(private readonly db: Database) {
    this.replaceOldTexts();
  }

  record(text: string, canonical?: string | null): void {
    this.insert(text, canonical, Date.now());
  }

  has(text: string, canonical?: string): boolean {
    const print = fingerprint(text, canonical);
    return print !== undefined && this.db.query("SELECT 1 FROM forgotten_fingerprints WHERE text_print = ? OR canonical_print = ?").get(print.text, print.canonical) !== null;
  }

  clear(text: string, canonical?: string): number {
    const print = fingerprint(text, canonical);
    if (print === undefined) return 0;
    return this.db.query("DELETE FROM forgotten_fingerprints WHERE text_print = ? OR canonical_print = ? RETURNING id").all(print.text, print.canonical).length;
  }

  count(): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM forgotten_fingerprints").get() as { n: number }).n;
  }

  eraseTraces(factId: string, text: string): void {
    const earlier = this.db.query("DELETE FROM replaced_facts WHERE fact_id = ? RETURNING replaced_text").all(factId) as { replaced_text: string }[];
    this.eraseEventTexts([text, ...earlier.map((r) => r.replaced_text)]);
  }

  private eraseEventTexts(texts: readonly string[]): void {
    const keys = new Set(texts.map(matchKey));
    for (const live of this.db.query("SELECT fact FROM distilled_facts").all() as { fact: string }[]) keys.delete(matchKey(live.fact));
    const events = this.db.query("SELECT id, fact_text FROM memory_action_events WHERE fact_text NOT IN ('', ?)").all(REDACTION_MARKER) as { id: string; fact_text: string }[];
    const erase = this.db.query("UPDATE memory_action_events SET fact_text = ? WHERE id = ?");
    for (const e of events) if (keys.has(matchKey(e.fact_text))) erase.run(REDACTION_MARKER, e.id);
  }

  private insert(text: string, canonical: string | null | undefined, at: number): void {
    const print = fingerprint(text, canonical);
    if (print === undefined) return;
    this.db.query("INSERT INTO forgotten_fingerprints (id, text_print, canonical_print, created_at) VALUES (?, ?, ?, ?)").run(crypto.randomUUID(), print.text, print.canonical, at);
  }

  private replaceOldTexts(): void {
    if (this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'forgotten_facts'").get() === null) return;
    this.db.transaction(() => {
      const old = this.db.query("SELECT * FROM forgotten_facts").all() as OldRow[];
      for (const row of old) this.insert(row.normalized_text, row.canonical, row.created_at);
      const earlier = this.db.query("DELETE FROM replaced_facts WHERE fact_id NOT IN (SELECT id FROM distilled_facts) RETURNING replaced_text").all() as { replaced_text: string }[];
      this.eraseEventTexts([...old.map((row) => row.normalized_text), ...earlier.map((row) => row.replaced_text)]);
      this.db.query("UPDATE memory_action_events SET fact_text = ? WHERE action = 'forget' AND fact_text <> ''").run(REDACTION_MARKER);
      this.db.exec("DROP TABLE forgotten_facts;");
    })();
  }
}

function fingerprint(text: string, canonical: string | null | undefined): Fingerprint | undefined {
  const key = matchKey(text);
  if (key === "") return undefined;
  const canonicalKey = matchKey(canonical ?? "");
  return { text: hash(key), canonical: canonicalKey === "" ? null : hash(canonicalKey) };
}

function matchKey(text: string): string {
  const once = normalizeFactText(text);
  return once === text ? dedupConnectorKey(once) || once : matchKey(once);
}

function hash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}
