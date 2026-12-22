import { dirname, join } from "node:path";
import { ensureDir, moveFile, pathExists, readText, writeFileAtomic } from "@agentic/kernel";
import { z } from "zod";

export const MAX_NOTES = 500;
export const MAX_NOTE_CHARS = 2000;
export const MAX_NOTE_TITLE = 120;

export const Note = z.object({
  id: z.string().uuid(),
  title: z.string().max(MAX_NOTE_TITLE).optional(),
  text: z.string().min(1).max(MAX_NOTE_CHARS),
  created_at: z.string().datetime(),
});
export type Note = z.infer<typeof Note>;

const NotesFile = z.object({ version: z.literal(1), notes: z.array(Note).max(MAX_NOTES) });

export function defaultNotesPath(env: Record<string, string | undefined> = process.env): string {
  const dataDir = env["AGENTIC_DATA_DIR"] || join(env["HOME"] || ".", ".agentic-engine");
  return join(dataDir, "examples", "notes.json");
}

export class NotesFullError extends Error {}

export class NotesStore {
  constructor(private readonly path: string) {}

  list(): Note[] {
    if (!pathExists(this.path)) return [];
    let raw: string;
    try {
      raw = readText(this.path);
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT") return [];
      throw err;
    }
    try {
      const parsed = NotesFile.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data.notes;
    } catch {
    }
    const bad = `${this.path}.bad-${Date.now()}`;
    try {
      moveFile(this.path, bad);
    } catch (err: unknown) {
      console.error("[engine-examples] could not move a bad notes.json aside:", err instanceof Error ? err.message : String(err));
    }
    console.error(`[engine-examples] notes.json failed to parse; moved to ${bad}; starting with no notes`);
    return [];
  }

  add(input: { text: string; title?: string }, now: Date = new Date()): Note {
    const notes = this.list();
    if (notes.length >= MAX_NOTES) throw new NotesFullError(`There are already ${MAX_NOTES} notes, the most this example keeps. Delete some first.`);
    const note: Note = Note.parse({
      id: crypto.randomUUID(),
      ...(input.title ? { title: input.title } : {}),
      text: input.text,
      created_at: now.toISOString(),
    });
    this.save([...notes, note]);
    return note;
  }

  delete(id: string): boolean {
    const notes = this.list();
    const kept = notes.filter((n) => n.id !== id);
    if (kept.length === notes.length) return false;
    this.save(kept);
    return true;
  }

  private save(notes: Note[]): void {
    const dir = dirname(this.path);
    ensureDir(dir, { mode: 0o700, enforceMode: true });
    writeFileAtomic(this.path, JSON.stringify({ version: 1, notes }, null, 2), { mode: 0o600, temp: "unique" });
  }
}
