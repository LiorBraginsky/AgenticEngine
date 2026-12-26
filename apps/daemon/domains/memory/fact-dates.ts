import { localDate } from "./local-day.js";
import type { MemoryStore } from "./store.js";

const SAVED_MARK = /\s*\[saved \d{4}-\d{2}\][\s.!?;,"']*$/i;

const here = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const savedMark = (month: string): string => ` [saved ${month}]`;

export const withoutSavedMark = (text: string): string => text.replace(SAVED_MARK, "");

export function savedMonths(store: MemoryStore, timeZone = here()): Map<string, string> {
  const rows = store.rawDb().query("SELECT id, derived_at AS at FROM distilled_facts").all() as { id: string; at: number }[];
  return new Map(rows.map((r) => [r.id, localDate(r.at, timeZone).slice(0, 7)]));
}

export function messageDays(store: MemoryStore, threadId: string, timeZone = here()): Map<string, string> {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
  const rows = store.rawDb().query("SELECT id, created_at AS at FROM messages WHERE thread_id = ?").all(threadId) as { id: string; at: number }[];
  return new Map(rows.map((r) => [r.id, `${localDate(r.at, timeZone)} ${weekday.format(r.at)}`]));
}
